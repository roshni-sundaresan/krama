import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Injectable, Module, NotFoundException, Param, Patch, Post, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import type { Prisma, TestRound } from "@prisma/client";
import type { Response } from "express";
import { z } from "zod";
import {
  qcReadiness,
  RESULT_LABELS,
  RESULT_STATUSES,
  ROUND_KINDS,
  summarizeRound,
  VAPT_SEVERITIES,
  VAPT_STATUSES,
  type CaseResult,
  type RoundKind,
  type TestCaseContent,
  type VaptSeverity,
  type VaptStatus,
} from "@krama/shared";
import { CurrentUser, RequirePermission, type AuthUser } from "../common/auth-user.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { StageDocs } from "../common/stage-docs.js";
import { footerText, renderFile, type FileFormat } from "../common/render.js";
import { securityRulesFor } from "../testcases/testcases.module.js";

const RoundSchema = z.object({ kind: z.enum(ROUND_KINDS), build: z.string().trim().min(1).max(80), defectLink: z.string().trim().max(500).refine((v) => v === "" || /^https?:\/\//i.test(v), "The defect tool link must start with http(s)://").optional() });
const ResultsSchema = z.object({
  results: z.array(z.object({ tcId: z.string().max(20), status: z.enum(RESULT_STATUSES), note: z.string().max(1000).optional(), defectRef: z.string().max(200).optional() })).min(1).max(2000),
});
const VaptSchema = z.object({ title: z.string().trim().min(3).max(300), severity: z.enum(VAPT_SEVERITIES), status: z.enum(VAPT_STATUSES).default("OPEN"), reference: z.string().max(200).optional(), note: z.string().max(2000).optional() });
const VaptUpdateSchema = z.object({ status: z.enum(VAPT_STATUSES), note: z.string().max(2000).optional() });
const NoteSchema = z.object({ note: z.string().max(2000).optional() });
const RevokeSchema = z.object({ note: z.string().trim().min(3).max(2000) });

@Injectable()
export class TestingService {
  constructor(private readonly s: StageDocs) {}

  private async approvedCases(projectId: string) {
    const doc = await this.s.approved(projectId, "TEST_CASES");
    return doc ? { doc, c: doc.content as unknown as TestCaseContent } : null;
  }

  private async round(user: AuthUser, roundId: string) {
    const r = await this.s.prisma.testRound.findFirst({ where: { id: roundId, tenantId: user.tenantId } });
    if (!r) throw new NotFoundException("Test round not found");
    await this.s.projects.getOrThrow(user, r.projectId);
    return r;
  }

  private async caseIdsOf(r: TestRound) {
    const doc = await this.s.prisma.document.findUniqueOrThrow({ where: { id: r.documentId } });
    return (doc.content as unknown as TestCaseContent).cases;
  }

  private async readiness(projectId: string) {
    const [tc, rounds, vapt, project] = await Promise.all([
      this.approvedCases(projectId),
      this.s.prisma.testRound.findMany({ where: { projectId }, orderBy: { createdAt: "desc" }, take: 1 }),
      this.s.prisma.vaptFinding.findMany({ where: { projectId } }),
      this.s.prisma.project.findUniqueOrThrow({ where: { id: projectId } }),
    ]);
    const r = rounds[0] ?? null;
    const ids = r ? (await this.caseIdsOf(r)).map((c) => c.id) : (tc?.c.cases.map((c) => c.id) ?? []);
    const checks = qcReadiness({
      testCasesApproved: !!tc,
      caseIds: ids,
      round: r ? { name: r.name, kind: r.kind as RoundKind, closed: r.status === "CLOSED", results: r.results as unknown as Record<string, CaseResult> } : null,
      vapt: vapt.map((v) => ({ severity: v.severity as VaptSeverity, status: v.status as VaptStatus })),
      vaptRequired: securityRulesFor(project).vaptRequired,
    });
    return { checks, round: r, ids };
  }

  async workspace(user: AuthUser, projectId: string, roundId?: string) {
    const project = await this.s.projects.getOrThrow(user, projectId);
    const tc = await this.approvedCases(projectId);
    const rounds = await this.s.prisma.testRound.findMany({ where: { projectId }, orderBy: { createdAt: "desc" } });
    const selected = (roundId && rounds.find((r) => r.id === roundId)) || rounds[0] || null;
    const cases = selected ? await this.caseIdsOf(selected) : (tc?.c.cases ?? []);
    const summaries = await Promise.all(rounds.map(async (r) => ({ id: r.id, name: r.name, kind: r.kind, build: r.build, status: r.status, defectLink: r.defectLink, createdAt: r.createdAt, closedAt: r.closedAt, docVersion: r.docVersion, summary: summarizeRound((await this.caseIdsOf(r)).map((c) => c.id), r.results as unknown as Record<string, CaseResult>) })));
    const [vapt, qc, readiness] = await Promise.all([
      this.s.prisma.vaptFinding.findMany({ where: { projectId }, orderBy: [{ createdAt: "desc" }] }),
      this.s.prisma.qcSignoff.findMany({ where: { projectId }, orderBy: { createdAt: "desc" } }),
      this.readiness(projectId),
    ]);
    const names = new Map((await this.s.prisma.user.findMany({ where: { id: { in: [...qc.flatMap((q) => [q.signedById, q.revokedById ?? ""])] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    return {
      project,
      testCases: tc ? { id: tc.doc.id, version: tc.doc.version, count: tc.c.cases.length } : null,
      rounds: summaries,
      round: selected ? { ...summaries.find((x) => x.id === selected.id)!, results: selected.results as unknown as Record<string, CaseResult> } : null,
      cases: cases.map((c) => ({ id: c.id, title: c.title, type: c.type, priority: c.priority, traces: c.traces, steps: c.steps, expected: c.expected, preconditions: c.preconditions })),
      vapt,
      vaptRequired: securityRulesFor(project).vaptRequired,
      qc: qc.map((q) => ({ ...q, signedBy: names.get(q.signedById) ?? "Unknown", revokedBy: q.revokedById ? (names.get(q.revokedById) ?? "Unknown") : null })),
      readiness: readiness.checks,
    };
  }

  async createRound(user: AuthUser, projectId: string, input: { kind: RoundKind; build: string; defectLink?: string }) {
    await this.s.projects.getOrThrow(user, projectId);
    const tc = await this.approvedCases(projectId);
    if (!tc) throw new ConflictException("Rounds start once the Lead Tester has approved the test cases");
    const open = await this.s.prisma.testRound.findFirst({ where: { projectId, status: "OPEN" } });
    if (open) throw new ConflictException(`${open.name} is still open; close it before starting another round`);
    const number = input.kind === "HAPPY_FLOW" ? 0 : (await this.s.prisma.testRound.count({ where: { projectId, kind: "ROUND" } })) + 1;
    const name = input.kind === "HAPPY_FLOW" ? `Happy flow (build ${input.build})` : `Round ${number}`;
    const r = await this.s.prisma.testRound.create({ data: { tenantId: user.tenantId, projectId, documentId: tc.doc.id, docVersion: tc.doc.version, kind: input.kind, number, name, build: input.build, defectLink: input.defectLink || null, createdById: user.id } });
    await this.s.prisma.project.update({ where: { id: projectId }, data: { phase: "TESTING" } });
    await this.s.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "testing.round_started", entityType: "test_round", entityId: r.id, projectId, data: { name, build: input.build } });
    return r;
  }

  async recordResults(user: AuthUser, roundId: string, input: { results: { tcId: string; status: CaseResult["status"]; note?: string; defectRef?: string }[] }) {
    const r = await this.round(user, roundId);
    if (r.status !== "OPEN") throw new ConflictException(`${r.name} is closed`);
    const valid = new Set((await this.caseIdsOf(r)).map((c) => c.id));
    const bad = input.results.filter((x) => !valid.has(x.tcId)).map((x) => x.tcId);
    if (bad.length) throw new BadRequestException(`Not in this round's test cases: ${bad.join(", ")}`);
    const missingDefect = input.results.filter((x) => (x.status === "FAIL" || x.status === "BLOCKED") && !x.defectRef?.trim() && !x.note?.trim()).map((x) => x.tcId);
    if (missingDefect.length) throw new BadRequestException(`Give a defect ID or a note for each failed or blocked case: ${missingDefect.join(", ")}`);
    const results = { ...(r.results as unknown as Record<string, CaseResult>) };
    const at = new Date().toISOString();
    for (const x of input.results) results[x.tcId] = { status: x.status, ...(x.note ? { note: x.note } : {}), ...(x.defectRef ? { defectRef: x.defectRef } : {}), by: user.name ?? user.email, at };
    await this.s.prisma.testRound.update({ where: { id: r.id }, data: { results: results as unknown as Prisma.InputJsonValue } });
    await this.s.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "testing.results_recorded", entityType: "test_round", entityId: r.id, projectId: r.projectId, data: { count: input.results.length } });
    return { ok: true };
  }

  async closeRound(user: AuthUser, roundId: string) {
    const r = await this.round(user, roundId);
    if (r.status !== "OPEN") throw new ConflictException(`${r.name} is already closed`);
    await this.s.prisma.testRound.update({ where: { id: r.id }, data: { status: "CLOSED", closedAt: new Date() } });
    const sum = summarizeRound((await this.caseIdsOf(r)).map((c) => c.id), r.results as unknown as Record<string, CaseResult>);
    await this.s.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "testing.round_closed", entityType: "test_round", entityId: r.id, projectId: r.projectId, data: { pass: sum.PASS, fail: sum.FAIL, blocked: sum.BLOCKED, notRun: sum.NOT_RUN } });
    return { closed: true, summary: sum };
  }

  async addVapt(user: AuthUser, projectId: string, input: z.infer<typeof VaptSchema>) {
    await this.s.projects.getOrThrow(user, projectId);
    const v = await this.s.prisma.vaptFinding.create({ data: { tenantId: user.tenantId, projectId, ...input, createdById: user.id } });
    await this.s.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "testing.vapt_added", entityType: "vapt_finding", entityId: v.id, projectId, data: { severity: input.severity, title: input.title } });
    return v;
  }

  async updateVapt(user: AuthUser, id: string, input: { status: VaptStatus; note?: string }) {
    const v = await this.s.prisma.vaptFinding.findFirst({ where: { id, tenantId: user.tenantId } });
    if (!v) throw new NotFoundException("VAPT finding not found");
    await this.s.projects.getOrThrow(user, v.projectId);
    if (input.status === "ACCEPTED" && (v.severity === "CRITICAL" || v.severity === "HIGH") && !input.note?.trim()) throw new BadRequestException("Accepting a critical or high finding needs a reason");
    await this.s.prisma.vaptFinding.update({ where: { id }, data: { status: input.status, ...(input.note ? { note: input.note } : {}) } });
    await this.s.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "testing.vapt_updated", entityType: "vapt_finding", entityId: id, projectId: v.projectId, data: { status: input.status } });
    return { ok: true };
  }

  async qcSignoff(user: AuthUser, projectId: string, input: { note?: string }) {
    await this.s.projects.getOrThrow(user, projectId);
    const active = await this.s.prisma.qcSignoff.findFirst({ where: { projectId, revokedAt: null } });
    const { checks, round, ids } = await this.readiness(projectId);
    if (active && active.roundId === round?.id) throw new ConflictException("QC sign-off is already given for this round");
    const failing = checks.filter((c) => !c.ok);
    if (failing.length || !round) throw new ConflictException(`QC sign-off is not ready: ${failing.map((c) => `${c.label} (${c.detail})`).join("; ")}`);
    const summary = summarizeRound(ids, round.results as unknown as Record<string, CaseResult>);
    const q = await this.s.prisma.$transaction(async (tx) => {
      if (active) await tx.qcSignoff.update({ where: { id: active.id }, data: { revokedAt: new Date(), revokedById: user.id, revokeNote: `Replaced by sign-off on ${round.name}` } });
      return tx.qcSignoff.create({ data: { tenantId: user.tenantId, projectId, roundId: round.id, build: round.build, note: input.note ?? null, summary: summary as unknown as Prisma.InputJsonValue, signedById: user.id } });
    });
    await this.s.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "testing.qc_signed_off", entityType: "qc_signoff", entityId: q.id, projectId, data: { round: round.name, build: round.build } });
    return q;
  }

  async revoke(user: AuthUser, id: string, input: { note: string }) {
    const q = await this.s.prisma.qcSignoff.findFirst({ where: { id, tenantId: user.tenantId } });
    if (!q) throw new NotFoundException("QC sign-off not found");
    await this.s.projects.getOrThrow(user, q.projectId);
    if (q.revokedAt) throw new ConflictException("This QC sign-off is already revoked");
    await this.s.prisma.qcSignoff.update({ where: { id }, data: { revokedAt: new Date(), revokedById: user.id, revokeNote: input.note } });
    await this.s.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "testing.qc_revoked", entityType: "qc_signoff", entityId: id, projectId: q.projectId, data: { note: input.note } });
    return { revoked: true };
  }

  async exportRound(user: AuthUser, roundId: string, format: FileFormat | "csv") {
    const r = await this.round(user, roundId);
    const project = await this.s.prisma.project.findUniqueOrThrow({ where: { id: r.projectId } });
    const cases = await this.caseIdsOf(r);
    const res = r.results as unknown as Record<string, CaseResult>;
    const sum = summarizeRound(cases.map((c) => c.id), res);
    const vapt = await this.s.prisma.vaptFinding.findMany({ where: { projectId: r.projectId }, orderBy: { createdAt: "asc" } });
    await this.s.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "document.downloaded", entityType: "test_round", entityId: r.id, projectId: r.projectId, data: { format, type: "TEST_ROUND" } });
    const base = `${project.code}_${r.name.replace(/[^A-Za-z0-9]+/g, "_")}`;
    const rows = cases.map((c) => { const x = res[c.id]; return [c.id, c.title, c.type, RESULT_LABELS[x?.status ?? "NOT_RUN"], x?.defectRef ?? "", x?.note ?? "", x?.by ?? ""]; });
    if (format === "csv") {
      const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
      return { name: `${base}.csv`, type: "text/csv; charset=utf-8", body: Buffer.from(`\uFEFF${[["ID", "Title", "Type", "Result", "Defect", "Note", "Tested by"], ...rows].map((r2) => r2.map(q).join(",")).join("\r\n")}\r\n`) };
    }
    return renderFile(
      {
        title: `${project.name} — ${r.name} test report`,
        subtitle: `${project.clientName} · ${project.code} · Build ${r.build} · ${r.status === "OPEN" ? "Round open" : "Round closed"}`,
        meta: [["Test cases", `v${r.docVersion} (${sum.total})`], ["Executed", `${sum.executed} of ${sum.total}`], ["Pass rate", `${sum.passRate}%`], ["Defect tool", r.defectLink ?? "—"]],
        sections: [
          { heading: "1. Summary", blocks: [{ kind: "table", head: ["Pass", "Fail", "Blocked", "Not applicable", "Not run"], rows: [[sum.PASS, sum.FAIL, sum.BLOCKED, sum.NA, sum.NOT_RUN].map(String)] }] },
          { heading: "2. Results", blocks: [{ kind: "table", head: ["ID", "Title", "Type", "Result", "Defect", "Note", "By"], widths: [8, 30, 11, 10, 12, 19, 10], rows }] },
          { heading: "3. VAPT findings", blocks: vapt.length ? [{ kind: "table", head: ["Finding", "Severity", "Status", "Reference"], widths: [50, 15, 15, 20], rows: vapt.map((v) => [v.title, v.severity, v.status, v.reference ?? "—"]) }] : [{ kind: "p", text: "None recorded.", muted: true }] },
        ],
        footer: footerText({ project: project.code, version: r.name, user: user.email }),
      },
      base,
      format,
    );
  }
}

@ApiTags("testing")
@ApiBearerAuth()
@Controller()
export class TestingController {
  constructor(private readonly t: TestingService) {}

  @Get("projects/:projectId/testing")
  workspace(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Query("round") round?: string) { return this.t.workspace(u, p, round); }

  @Post("projects/:projectId/testing/rounds")
  @RequirePermission("testing.run")
  createRound(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Body(new ZodPipe(RoundSchema)) b: z.infer<typeof RoundSchema>) { return this.t.createRound(u, p, b); }

  @Patch("testing/rounds/:roundId/results")
  @RequirePermission("testing.run")
  results(@CurrentUser() u: AuthUser, @Param("roundId") r: string, @Body(new ZodPipe(ResultsSchema)) b: z.infer<typeof ResultsSchema>) { return this.t.recordResults(u, r, b); }

  @Post("testing/rounds/:roundId/close")
  @HttpCode(200)
  @RequirePermission("testing.run")
  close(@CurrentUser() u: AuthUser, @Param("roundId") r: string) { return this.t.closeRound(u, r); }

  @Get("testing/rounds/:roundId/export")
  async export(@CurrentUser() u: AuthUser, @Param("roundId") r: string, @Query("format") format: string | undefined, @Res() res: Response) {
    const f = await this.t.exportRound(u, r, format === "csv" || format === "pdf" || format === "md" ? format : "docx");
    res.setHeader("content-type", f.type);
    res.setHeader("content-disposition", `attachment; filename="${f.name}"`);
    res.send(f.body);
  }

  @Post("projects/:projectId/testing/vapt")
  @RequirePermission("testing.run")
  addVapt(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Body(new ZodPipe(VaptSchema)) b: z.infer<typeof VaptSchema>) { return this.t.addVapt(u, p, b); }

  @Patch("testing/vapt/:id")
  @RequirePermission("testing.run")
  updateVapt(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body(new ZodPipe(VaptUpdateSchema)) b: z.infer<typeof VaptUpdateSchema>) { return this.t.updateVapt(u, id, b); }

  @Post("projects/:projectId/testing/qc-signoff")
  @HttpCode(200)
  @RequirePermission("qc.signoff")
  qc(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Body(new ZodPipe(NoteSchema)) b: z.infer<typeof NoteSchema>) { return this.t.qcSignoff(u, p, b); }

  @Post("testing/qc/:id/revoke")
  @HttpCode(200)
  @RequirePermission("qc.signoff")
  revoke(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body(new ZodPipe(RevokeSchema)) b: z.infer<typeof RevokeSchema>) { return this.t.revoke(u, id, b); }
}

@Module({ controllers: [TestingController], providers: [TestingService, StageDocs] })
export class TestingModule {}
