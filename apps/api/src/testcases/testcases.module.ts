import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Injectable, Module, NotFoundException, Param, Patch, Post, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import type { Project } from "@prisma/client";
import type { Response } from "express";
import ExcelJS from "exceljs";
import { z } from "zod";
import {
  generateBrandTestCases,
  isBrandLight,
  runBrandTestChecks,
  type BrandBriefContent,
  composeRules,
  findStack,
  caseKey,
  EXEC_STATUSES,
  generateTestCases,
  mergeTestCases,
  normaliseAiTestCases,
  summariseValidation,
  TEST_SELECTION_KEYS,
  TEST_SEVERITIES,
  TEST_TYPE_LABEL,
  testCategoryLabel,
  typesForSelection,
  TEST_GROUPS,
  runTestCaseChecks,
  TEST_PRIORITIES,
  TEST_TYPES,
  testBasisLabel,
  testCasesCsv,
  type ApiSpecContent,
  type TestCase,
  type TestCaseContent,
} from "@krama/shared";
import { CurrentUser, RequirePermission, type AuthUser } from "../common/auth-user.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { assertInScope, nextId, StageDocs } from "../common/stage-docs.js";
import { footerText, renderFile, type FileFormat } from "../common/render.js";
import { projectFlags } from "../packs/packs.service.js";
import { AiRunService } from "../ai-run/ai-run.module.js";

const LABEL = "Test cases";
const lines = z.array(z.string().trim().min(1).max(1000)).max(40);
const CaseSchema = z.object({
  title: z.string().trim().min(3).max(300).optional(),
  type: z.enum(TEST_TYPES).optional(),
  priority: z.enum(TEST_PRIORITIES).optional(),
  traces: z.array(z.string().trim().max(30)).max(20).optional(),
  preconditions: z.string().max(1000).optional(),
  steps: lines.optional(),
  expected: z.string().max(2000).optional(),
  confirmed: z.boolean().optional(),
  testData: z.string().max(2000).optional(),
  severity: z.enum(TEST_SEVERITIES).optional(),
  actual: z.string().max(4000).optional(),
  execStatus: z.enum(EXEC_STATUSES).optional(),
  remarks: z.string().max(4000).optional(),
});
const ExecSchema = z.object({ actual: z.string().max(4000).optional(), execStatus: z.enum(EXEC_STATUSES).optional(), remarks: z.string().max(4000).optional() });
const GenerateSchema = z.object({
  confirmTokens: z.union([z.boolean(), z.string()]).optional(),
  types: z.array(z.string().max(30)).max(60).optional(),
  instructions: z.string().max(4000).optional(),
  mode: z.enum(["replace", "add"]).optional(),
});
const NewCaseSchema = z.object({
  title: z.string().trim().min(3).max(300),
  type: z.enum(TEST_TYPES),
  priority: z.enum(TEST_PRIORITIES),
  traces: z.array(z.string().trim().max(30)).max(20),
  preconditions: z.string().max(1000).default(""),
  steps: lines,
  expected: z.string().max(2000),
  testData: z.string().max(2000).optional(),
  severity: z.enum(TEST_SEVERITIES).optional(),
});
const DecideSchema = z.object({ decision: z.enum(["APPROVE", "CHANGES"]), note: z.string().max(4000).optional() });
const SECURITY_TOPICS = ["security", "owasp", "bfsi", "mutual-funds", "insurance", "fintech", "healthcare", "retail"];

/** Security and domain rules that apply to the project (TST-G04); VAPT applies when any vapt rule does. */
export function securityRulesFor(p: Project) {
  const ctx = { domain: p.domain, entityType: p.entityType, platforms: p.platforms, stackTopics: findStack(p.stackKey)?.topics ?? [], flags: projectFlags(p) };
  const all = composeRules(ctx);
  return { rules: all.filter((r) => SECURITY_TOPICS.includes(r.topic)).map((r) => ({ id: r.id, title: r.title })), vaptRequired: all.some((r) => r.topic === "vapt") };
}

@Injectable()
export class TestCasesService {
  constructor(private readonly s: StageDocs, private readonly ai: AiRunService) {}

  private async context(projectId: string, apiVersion?: number) {
    const [fsd, project, frCodes] = await Promise.all([this.s.signedOffFsd(projectId), this.s.prisma.project.findUniqueOrThrow({ where: { id: projectId } }), this.s.frCodes(projectId)]);
    const api = apiVersion ? await this.s.prisma.document.findFirst({ where: { projectId, type: "API_SPEC", version: apiVersion } }) : null;
    return { fsd, project, frCodes, api: api ? (api.content as unknown as ApiSpecContent) : null, security: securityRulesFor(project) };
  }

  private async brief(projectId: string) {
    return this.s.prisma.document.findFirst({ where: { projectId, type: "BRAND_BRIEF", status: "CLIENT_SIGNED_OFF" }, orderBy: { version: "desc" } });
  }

  private async checks(projectId: string, c: TestCaseContent) {
    const project = await this.s.prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    if (project.projectType === "TESTING_ONLY") {
      // Testing-only engagement: cases come from the client's own documents; check they exist, are traced and complete.
      const out = runTestCaseChecks(c, { frCodes: [], fsd: { functions: [], screens: [], validations: [], integrations: [], nonFunctional: [] } as never }).filter((f) => ["TST-G01", "TST-G08", "TST-G09"].includes(f.ruleId));
      if (!c.cases.length) out.unshift({ ruleId: "TST-G00", level: "BLOCK", title: "At least one test case", detail: "Add test cases", refs: ["none yet"] });
      return out;
    }
    if (isBrandLight(project)) {
      const b = await this.brief(projectId);
      return b ? runBrandTestChecks(c, b.content as unknown as BrandBriefContent) : [];
    }
    const x = await this.context(projectId, c.apiVersion);
    if (!x.fsd) return [];
    return runTestCaseChecks(c, { frCodes: x.frCodes, fsd: this.s.fsdContent(x.fsd), api: x.api, accessibilityRequired: x.project.accessibilityRequired || x.project.government, securityRuleIds: x.security.rules.map((r) => r.id) });
  }

  private async load(user: AuthUser, id: string) {
    const doc = await this.s.docForUser(user, id, "TEST_CASES", LABEL);
    return { doc, c: doc.content as unknown as TestCaseContent };
  }

  async workspace(user: AuthUser, projectId: string) {
    const project = await this.s.projects.getOrThrow(user, projectId);
    const [fsd, api, doc, versions, brief] = await Promise.all([this.s.signedOffFsd(projectId), this.s.approved(projectId, "API_SPEC"), this.s.latest(projectId, "TEST_CASES"), this.s.versions(projectId, "TEST_CASES"), this.brief(projectId)]);
    const basis = project.projectType === "TESTING_ONLY" ? { kind: "NONE" as const } : isBrandLight(project) ? (brief ? { kind: "BRIEF" as const, version: brief.version } : null) : fsd ? { kind: "FSD" as const, version: fsd.version } : null;
    const base = { project, basis, fsd: fsd ? { id: fsd.id, version: fsd.version } : null, api: api ? { id: api.id, version: api.version } : null, versions };
    if (!doc) return { ...base, document: null, findings: [], approvedBy: null, summary: null, history: [] };
    const c = doc.content as unknown as TestCaseContent;
    const findings = await this.checks(projectId, c);
    return { ...base, document: { ...doc, content: c }, findings, summary: summariseValidation(c, findings), history: await this.history(projectId), approvedBy: await this.s.userName(doc.approvedById) };
  }

  /** Every version with its size and what changed since the one before it (by title, type and trace). */
  private async history(projectId: string) {
    const docs = await this.s.prisma.document.findMany({ where: { projectId, type: "TEST_CASES" }, orderBy: { version: "asc" }, select: { id: true, version: true, status: true, createdAt: true, content: true, generation: true } });
    let prev = new Set<string>();
    const out = docs.map((d) => {
      const c = d.content as unknown as TestCaseContent;
      const keys = new Set((c.cases ?? []).map(caseKey));
      const added = [...keys].filter((k) => !prev.has(k)).length;
      const removed = [...prev].filter((k) => !keys.has(k)).length;
      prev = keys;
      const g = (d.generation ?? {}) as Record<string, unknown>;
      return { id: d.id, version: d.version, status: d.status, createdAt: d.createdAt, count: keys.size, added, removed, selection: c.selection ?? null, instructions: c.instructions ?? null, mode: (g.mode as string | undefined) ?? null };
    });
    return out.reverse();
  }

  /** Actual result, status and remarks are what the tester fills in while running a case; allowed on any non-superseded version. */
  async execute(user: AuthUser, id: string, tcId: string, input: z.infer<typeof ExecSchema>) {
    const { doc, c } = await this.load(user, id);
    if (doc.status === "SUPERSEDED") throw new BadRequestException("This version was replaced; record results on the latest version");
    const t = c.cases.find((x) => x.id === tcId);
    if (!t) throw new NotFoundException(`${tcId} not found`);
    Object.assign(t, Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)));
    return this.s.save(user, doc, c, "tests.case_executed", { tcId, status: t.execStatus ?? "NOT_RUN" });
  }

  async generate(user: AuthUser, projectId: string, consent?: unknown, opts: { types?: string[]; instructions?: string; mode?: "replace" | "add" } = {}) {
    const selection = (opts.types ?? []).filter((k) => TEST_SELECTION_KEYS.includes(k));
    const instructions = opts.instructions?.trim() || undefined;
    const feedback = instructions;
    const proj = await this.s.projects.getOrThrow(user, projectId);
    assertInScope(proj, "test-cases", "Testing");
    const a11y = proj.accessibilityRequired || proj.government;
    if (proj.projectType === "TESTING_ONLY") {
      await this.s.assertIntakeReady(projectId);
      return this.s.create(user, projectId, "TEST_CASES", LABEL, { fsdVersion: 0, cases: [] } satisfies TestCaseContent, { provider: "manual", model: "testing-only" }, "TESTING", "tests.started", { reviseApproved: true });
    }
    if (isBrandLight(proj)) {
      const b = await this.brief(projectId);
      if (!b) throw new BadRequestException("Test cases are generated once the client has signed off the brand brief");
      const content = generateBrandTestCases(b.content as unknown as BrandBriefContent, b.version, { accessibilityRequired: a11y });
      return this.s.create(user, projectId, "TEST_CASES", LABEL, content, { provider: "krama-rules", model: "tests-from-brand-brief", briefVersion: b.version }, "TESTING", "tests.generated", { reviseApproved: true });
    }
    const fsd = await this.s.signedOffFsd(projectId);
    if (!fsd) throw new BadRequestException("Test cases are generated once the client has signed off the FSD");
    const brd = await this.s.prisma.document.findFirst({ where: { projectId, type: "BRD", status: "CLIENT_SIGNED_OFF" }, orderBy: { version: "desc" } });
    const reqs = brd ? await this.s.prisma.requirement.findMany({ where: { documentId: brd.id }, orderBy: { code: "asc" } }) : [];
    const apiDoc = await this.s.approved(projectId, "API_SPEC");
    const project = await this.s.prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    await this.s.assertCanCreate(projectId, "TEST_CASES", LABEL, { reviseApproved: true });
    const requirements = reqs.map((r) => ({ code: r.code, title: r.title, description: r.description, type: r.type, acceptanceCriteria: r.acceptanceCriteria as unknown as { given: string; when: string; then: string }[] }));
    const fc = this.s.fsdContent(fsd);
    const api = apiDoc ? (apiDoc.content as unknown as ApiSpecContent) : null;
    const security = securityRulesFor(project).rules;
    const accessibilityRequired = project.accessibilityRequired || project.government;
    // The FSD sign-off, API spec and guardrails are checked first; only then does the tester agree to spend tokens.
    const engine = await this.ai.keys.assertConsent(user.id, "testcases", consent);
    const prevDoc = opts.mode === "add" ? await this.s.latest(projectId, "TEST_CASES") : null;
    const existing = prevDoc ? ((prevDoc.content as unknown as TestCaseContent).cases ?? []) : [];
    let content = generateTestCases({ requirements, fsd: fc, fsdVersion: fsd.version, api, apiVersion: apiDoc?.version, accessibilityRequired, securityRules: security, selection, instructions });
    let generation: Record<string, unknown> = { provider: "krama-rules", model: "tests-from-brd-fsd-api", fsdVersion: fsd.version, apiVersion: apiDoc?.version ?? null };
    let aiError: string | undefined;
    if (engine.provider !== "rules") {
      const wantedTypes = typesForSelection(selection);
      const covered = new Set(existing.flatMap((t) => t.traces));
      const r = await this.ai.run(user, project, "testcases", "draft_test_cases", {
        ...(feedback ? { feedback, instructions: feedback } : {}),
        ...(wantedTypes ? { testTypes: [...wantedTypes] } : {}),
        ...(existing.length ? { existingCases: existing.map((t) => ({ title: t.title, type: t.type, traces: t.traces })), gaps: requirements.map((x) => x.code).filter((x) => !covered.has(x)) } : {}),
        fsdVersion: fsd.version, requirements, fsd: fc, api, accessibilityRequired, securityRules: security,
      });
      const knownIds = new Set<string>([
        ...requirements.map((x) => x.code), ...fc.functions.map((x) => x.id), ...fc.screens.map((x) => x.id), ...fc.validations.flatMap((x) => [x.id, x.messageId]),
        ...fc.integrations.map((x) => x.id), ...(api?.endpoints.map((x) => x.id) ?? []), ...security.map((x) => x.id),
      ]);
      const ai = r.data ? normaliseAiTestCases(r.data, { fsdVersion: fsd.version, apiVersion: apiDoc?.version, knownIds, selection, instructions }) : null;
      if (ai) { content = ai; generation = { provider: engine.provider, model: engine.model, fsdVersion: fsd.version, apiVersion: apiDoc?.version ?? null }; }
      else aiError = r.error ?? "The model returned no usable test cases";
    }
    let added: number | undefined;
    if (prevDoc && existing.length) {
      // Regenerating to add: every existing case (with the tester's edits) stays; only new, non-duplicate cases are appended.
      const m = mergeTestCases(existing, content.cases);
      const prevSel = (prevDoc.content as unknown as TestCaseContent).selection;
      content = { ...content, cases: m.cases, selection: prevSel && selection.length ? [...new Set([...prevSel, ...selection])] : prevSel ?? (selection.length ? selection : undefined), instructions: [(prevDoc.content as unknown as TestCaseContent).instructions, instructions].filter(Boolean).join("\n") || undefined };
      added = m.added;
    }
    const doc = await this.s.create(user, projectId, "TEST_CASES", LABEL, content, { ...generation, mode: opts.mode ?? "replace", ...(added !== undefined ? { added } : {}), ...(aiError ? { aiError } : {}) }, "TESTING", "tests.generated", { reviseApproved: true });
    // Final step of every generation: the guardrail check, recorded with the version.
    const guardrailCheck = await this.s.recordCheck(doc.documentId, await this.checks(projectId, content));
    return { ...doc, aiError, guardrailCheck };
  }

  async updateCase(user: AuthUser, id: string, tcId: string, input: Partial<Omit<TestCase, "id" | "aiDrafted">>) {
    const { doc, c } = await this.load(user, id);
    this.s.assertEditable(doc, LABEL);
    const t = c.cases.find((x) => x.id === tcId);
    if (!t) throw new NotFoundException(`${tcId} not found`);
    Object.assign(t, Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)));
    return this.s.save(user, doc, c, input.confirmed ? "tests.case_confirmed" : "tests.case_saved", { tcId });
  }

  async addCase(user: AuthUser, id: string, input: Omit<TestCase, "id" | "aiDrafted" | "confirmed">) {
    const { doc, c } = await this.load(user, id);
    this.s.assertEditable(doc, LABEL);
    const tcId = nextId("TC", c.cases.map((x) => x.id));
    c.cases.push({ id: tcId, ...input, aiDrafted: false, confirmed: true });
    await this.s.save(user, doc, c, "tests.case_added", { tcId });
    return { id: tcId };
  }

  async removeCase(user: AuthUser, id: string, tcId: string) {
    const { doc, c } = await this.load(user, id);
    this.s.assertEditable(doc, LABEL);
    c.cases = c.cases.filter((x) => x.id !== tcId);
    return this.s.save(user, doc, c, "tests.case_removed", { tcId });
  }

  async confirmAll(user: AuthUser, id: string) {
    const { doc, c } = await this.load(user, id);
    this.s.assertEditable(doc, LABEL);
    c.cases.forEach((x) => (x.confirmed = true));
    return this.s.save(user, doc, c, "tests.cases_confirmed_all", { count: c.cases.length });
  }

  async submit(user: AuthUser, id: string) {
    const { doc, c } = await this.load(user, id);
    return this.s.submit(user, doc, LABEL, await this.checks(doc.projectId, c), "TESTS-BLOCKED", "tests.submitted");
  }

  async decide(user: AuthUser, id: string, input: { decision: "APPROVE" | "CHANGES"; note?: string }) {
    return this.s.decide(user, (await this.load(user, id)).doc, LABEL, input, "tests");
  }

  async export(user: AuthUser, id: string, format: FileFormat | "csv" | "xlsx") {
    const { doc, c } = await this.load(user, id);
    const project = await this.s.prisma.project.findUniqueOrThrow({ where: { id: doc.projectId } });
    await this.s.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "document.downloaded", entityType: "document", entityId: id, projectId: doc.projectId, data: { format, version: doc.version, type: "TEST_CASES" } });
    const base = `${project.code}_TestCases_v${doc.version}`;
    if (format === "csv") return { name: `${base}.csv`, type: "text/csv; charset=utf-8", body: Buffer.from(`\uFEFF${testCasesCsv(c)}`) };
    if (format === "xlsx") return { name: `${base}.xlsx`, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", body: await testCasesXlsx(c, `${project.name} — Test cases v${doc.version}`, footerText({ project: project.code, version: `Tests v${doc.version}`, user: user.email })) };
    return renderFile(
      {
        title: `${project.name} — Test cases v${doc.version}`,
        subtitle: `${project.clientName} · ${project.code} · Status: ${doc.status.replace(/_/g, " ").toLowerCase()}`,
        meta: [["Built from", testBasisLabel(c)], ["Test cases", String(c.cases.length)]],
        sections: [
          { heading: "1. Summary", blocks: [{ kind: "table", head: ["Type", "Cases"], widths: [60, 40], rows: TEST_TYPES.map((t) => [TEST_TYPE_LABEL[t], String(c.cases.filter((x) => x.type === t).length)]).filter((r) => r[1] !== "0") }] },
          { heading: "2. Test cases", blocks: [{ kind: "table", head: ["ID", "Title", "Type", "Traces", "Steps", "Expected"], widths: [8, 22, 11, 13, 24, 22], rows: c.cases.map((t) => [t.id, t.title, `${t.type} · ${t.priority}`, t.traces.join(", "), [t.preconditions, ...t.steps].filter(Boolean).join(" → "), t.expected]) }] },
        ],
        footer: footerText({ project: project.code, version: `Tests v${doc.version}`, user: user.email }),
      },
      base,
      format,
    );
  }
}

async function testCasesXlsx(c: TestCaseContent, title: string, footer: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Krama";
  const cols = [
    { header: "Test case ID", key: "id", width: 11 },
    { header: "Requirement / FSD reference", key: "traces", width: 24 },
    { header: "Testing category", key: "cat", width: 24 },
    { header: "Test type", key: "type", width: 16 },
    { header: "Test scenario", key: "title", width: 42 },
    { header: "Preconditions", key: "pre", width: 30 },
    { header: "Test steps", key: "steps", width: 50 },
    { header: "Test data", key: "data", width: 30 },
    { header: "Expected result", key: "expected", width: 44 },
    { header: "Actual result", key: "actual", width: 34 },
    { header: "Priority", key: "priority", width: 10 },
    { header: "Severity", key: "severity", width: 10 },
    { header: "Execution status", key: "status", width: 14 },
    { header: "Remarks", key: "remarks", width: 30 },
  ];
  const sheet = (name: string, cases: TestCase[]) => {
    const ws = wb.addWorksheet(name.slice(0, 31).replace(/[\\/?*[\]:]/g, "-"), { views: [{ state: "frozen", ySplit: 1 }] });
    ws.columns = cols;
    ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0E7C7B" } };
    ws.getRow(1).alignment = { vertical: "middle", wrapText: true };
    for (const t of cases) ws.addRow({ id: t.id, traces: t.traces.join(", "), cat: testCategoryLabel(t.type), type: TEST_TYPE_LABEL[t.type], title: t.title, pre: t.preconditions, steps: t.steps.map((x, i) => `${i + 1}. ${x}`).join("\n"), data: t.testData ?? "", expected: t.expected, actual: t.actual ?? "", priority: t.priority, severity: t.severity ?? "", status: (t.execStatus ?? "NOT_RUN").replace("_", " "), remarks: t.remarks ?? "" });
    ws.eachRow((r, n) => { if (n > 1) r.alignment = { wrapText: true, vertical: "top" }; });
    for (let n = 2; n <= cases.length + 1; n++) ws.getCell(`M${n}`).dataValidation = { type: "list", allowBlank: true, formulae: ['"NOT RUN,PASS,FAIL,BLOCKED,SKIPPED"'] };
    ws.autoFilter = { from: "A1", to: `N1` };
    ws.headerFooter.oddFooter = `&L${footer.replace(/&/g, "&&")}&RPage &P of &N`;
  };
  const info = wb.addWorksheet("Summary");
  info.columns = [{ width: 34 }, { width: 70 }];
  info.addRows([[title], [footer], [], ["Test cases", c.cases.length], ["Selected testing", c.selection?.length ? c.selection.join(", ") : "All types"], ["Instructions", c.instructions ?? ""], [], ["Category", "Cases"]]);
  info.getRow(1).font = { bold: true, size: 14 };
  for (const g of TEST_GROUPS) info.addRow([g.label, c.cases.filter((t) => TEST_CATEGORY_KEY(t) === g.key).length]);
  sheet("All test cases", c.cases);
  for (const g of TEST_GROUPS) {
    const part = c.cases.filter((t) => TEST_CATEGORY_KEY(t) === g.key);
    if (part.length) sheet(`${g.key} ${g.label}`, part);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const TEST_CATEGORY_KEY = (t: TestCase) => TEST_GROUPS.find((g) => testCategoryLabel(t.type) === g.label)?.key ?? "A";

@ApiTags("test-cases")
@ApiBearerAuth()
@Controller()
export class TestCasesController {
  constructor(private readonly t: TestCasesService) {}

  @Get("projects/:projectId/test-cases")
  workspace(@CurrentUser() u: AuthUser, @Param("projectId") p: string) { return this.t.workspace(u, p); }

  @Post("projects/:projectId/test-cases/generate")
  @RequirePermission("tests.edit")
  generate(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Body(new ZodPipe(GenerateSchema)) b: z.infer<typeof GenerateSchema>) { return this.t.generate(u, p, b?.confirmTokens, { types: b?.types, instructions: b?.instructions, mode: b?.mode }); }

  @Patch("test-cases/:id/cases/:tcId/execution")
  @RequirePermission("tests.edit")
  execute(@CurrentUser() u: AuthUser, @Param("id") id: string, @Param("tcId") tcId: string, @Body(new ZodPipe(ExecSchema)) b: z.infer<typeof ExecSchema>) { return this.t.execute(u, id, tcId, b); }

  @Patch("test-cases/:id/cases/:tcId")
  @RequirePermission("tests.edit")
  update(@CurrentUser() u: AuthUser, @Param("id") id: string, @Param("tcId") tcId: string, @Body(new ZodPipe(CaseSchema)) b: z.infer<typeof CaseSchema>) { return this.t.updateCase(u, id, tcId, b); }

  @Post("test-cases/:id/cases")
  @RequirePermission("tests.edit")
  add(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body(new ZodPipe(NewCaseSchema)) b: z.infer<typeof NewCaseSchema>) { return this.t.addCase(u, id, b); }

  @Delete("test-cases/:id/cases/:tcId")
  @RequirePermission("tests.edit")
  remove(@CurrentUser() u: AuthUser, @Param("id") id: string, @Param("tcId") tcId: string) { return this.t.removeCase(u, id, tcId); }

  @Post("test-cases/:id/cases/confirm-all")
  @HttpCode(200)
  @RequirePermission("tests.edit")
  confirmAll(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.t.confirmAll(u, id); }

  @Post("test-cases/:id/submit")
  @HttpCode(200)
  @RequirePermission("tests.edit")
  submit(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.t.submit(u, id); }

  @Post("test-cases/:id/decision")
  @HttpCode(200)
  @RequirePermission("tests.approve")
  decide(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body(new ZodPipe(DecideSchema)) b: z.infer<typeof DecideSchema>) { return this.t.decide(u, id, b); }

  @Get("test-cases/:id/export")
  async export(@CurrentUser() u: AuthUser, @Param("id") id: string, @Query("format") format: string | undefined, @Res() res: Response) {
    const f = await this.t.export(u, id, format === "csv" || format === "xlsx" || format === "pdf" || format === "md" ? format : "docx");
    res.setHeader("content-type", f.type);
    res.setHeader("content-disposition", `attachment; filename="${f.name}"`);
    res.send(f.body);
  }
}

@Module({ controllers: [TestCasesController], providers: [TestCasesService, StageDocs], exports: [TestCasesService] })
export class TestCasesModule {}
