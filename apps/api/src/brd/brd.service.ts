import { NotifyService } from "../notify/notify.module.js";
import { ApprovalsService } from "../approvals/approvals.module.js";
import { FsdService } from "../fsd/fsd.service.js";
import { aiFailureMessage, AiRunService } from "../ai-run/ai-run.module.js";
import { AI_FIXABLE_RULES, guardrailFixPlan, pagesInScope } from "@krama/shared";
import { assertInScope } from "../common/stage-docs.js";
import { BadGatewayException, BadRequestException, ConflictException, HttpStatus, Injectable, NotFoundException } from "@nestjs/common";
import type { Document as Doc, Prisma, Project } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import {
  DocumentContentSchema,
  msg,
  overallAuditStatus,
  runBrdRuleChecks,
  brdGuardrailCheck,
  guardrailCheckLine,
  type GuardrailCheck,
  type AcceptanceCriterion,
  type Citation,
  type DocumentContent,
  type SignoffInput,
} from "@krama/shared";
import type { ProjectContext, RunEvent, SourceInput } from "@krama/workflows";
import { PrismaService } from "../prisma/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { TemporalService } from "../temporal/temporal.service.js";
import { StorageService } from "../storage/storage.service.js";
import { ProjectsService } from "../projects/projects.service.js";
import { SourcesService } from "../sources/sources.module.js";
import { fail } from "../common/errors.js";
import { footerText, renderFile, type FileFormat, type RenderDoc } from "../common/render.js";
import type { AuthUser } from "../common/auth-user.js";

const EDITABLE = new Set(["DRAFT", "CHANGES_REQUESTED"]);

/** Plain-language progress lines for the BRD run (shown live on the BRD page). */
const STAGE_TEXT: Record<string, string> = {
  EXTRACTING: "Reading the masked intake documents and extracting requirements with their sources",
  LENSES: "Checking the requirements through the six lenses (scope, actors, negative journeys, governance, data, defaults) for questions to the client",
  DRAFTING: "Writing the 20 BRD sections, applying the project's guardrails",
  DRAFTING_FSD: "Writing the FSD from the new BRD: functions, screens, validations and integrations",
  FIXING_REQUIREMENTS: "Fixing the requirements the guardrail check flagged (sources, Given / When / Then, measurable values, missing topics)",
  FIXING_SECTIONS: "Rewriting only the BRD sections the guardrail check flagged; every other section is kept",
};

export type DraftMode = "full" | "quick" | "fix";


export function projectContext(p: Project): ProjectContext {
  return {
    code: p.code, name: p.name, clientName: p.clientName, domain: p.domain, entityType: p.entityType, platforms: p.platforms,
    government: p.government, existingProduction: p.existingProduction, accessibilityRequired: p.accessibilityRequired,
    integrations: p.integrations, regulations: p.regulations,
  };
}

function content(doc: Doc): DocumentContent {
  const parsed = DocumentContentSchema.safeParse(doc.content);
  return parsed.success ? parsed.data : { title: `BRD v${doc.version}`, sections: [] };
}

function unconfirmedCount(c: DocumentContent): number {
  return c.sections.reduce((n, s) => n + s.statements.filter((st) => st.aiSuggested && !st.confirmed).length, 0);
}

@Injectable()
export class BrdService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly temporal: TemporalService,
    private readonly storage: StorageService,
    private readonly projects: ProjectsService,
    private readonly sources: SourcesService,
    private readonly fsd: FsdService,
    private readonly ai: AiRunService,
    private readonly notify: NotifyService,
    private readonly approvals: ApprovalsService,
  ) {}

  private async latest(projectId: string) {
    return this.prisma.document.findFirst({ where: { projectId, type: "BRD" }, orderBy: { version: "desc" } });
  }

  private async docForUser(user: AuthUser, documentId: string) {
    const doc = await this.prisma.document.findFirst({ where: { id: documentId, tenantId: user.tenantId } });
    if (!doc) throw new NotFoundException("Document not found");
    await this.projects.getOrThrow(user, doc.projectId);
    return doc;
  }

  private assertEditable(doc: Doc) {
    if (!EDITABLE.has(doc.status)) throw new ConflictException(`BRD v${doc.version} is ${doc.status.toLowerCase().replace(/_/g, " ")} and cannot be edited`);
  }

  // ---------- drafting ----------

  /**
   * Generates the BRD. full: requirements, client questions, the BRD and the FSD. quick: requirements and the BRD only
   * (no lens questions, no FSD), for a fast first read. fix: a new version that changes only what the last guardrail
   * check flagged, keeping everything else.
   */
  async startDraft(user: AuthUser, projectId: string, consent?: unknown, feedback?: string, mode: DraftMode = "full") {
    const project = await this.projects.getOrThrow(user, projectId);
    assertInScope(project, "brd", "The BRD");
    const readiness = await this.sources.readiness(user, projectId);
    const failing = readiness.rules.filter((r) => !r.passed && r.level !== "WARN");
    if (failing.length) {
      const first = failing[0]!;
      if (first.id === "IN-G01") {
        const item = await this.prisma.sourceItem.findFirst({ where: { projectId, personalData: true, maskingConfirmedAt: null } });
        fail("MSG-GEN-01", HttpStatus.CONFLICT, { file: item?.title ?? "a document" });
      }
      throw new ConflictException({ code: "READINESS", message: `Intake is not ready: ${failing.map((r) => `${r.id} ${r.title}`).join("; ")}` });
    }
    const prev = await this.latest(projectId);
    // Regenerating is always possible (BRD-02): only a draft still being written blocks it. A version in review is
    // withdrawn from review and superseded; an approved or signed-off version stays in force until the new one replaces it.
    if (prev?.status === "DRAFTING") throw new ConflictException(`BRD v${prev.version} is still being written; wait for it to finish`);
    const fixing = mode === "fix" ? await this.fixPlan(prev) : null;
    if (fixing) feedback = undefined; // the guardrail issues are the change request; nothing is added to the intake pack
    // Intake and guardrails are checked first; only then does the person agree to spend tokens.
    await this.ai.keys.assertConsent(user.id, "brd", consent);

    // Changes or extra requirements typed on the BRD page are kept in the intake pack (as a note), so later
    // versions keep them too, and they are given to the model as the change request for this version.
    const note = feedback?.trim() ? await this.sources.addNote(user, projectId, { title: `Changes requested for BRD v${(prev?.version ?? 0) + 1}`, text: feedback.trim() }) : null;
    if (note?.personalData)
      throw new ConflictException(`Your change request contains personal data. It was saved to the intake pack as "${note.title}": check its masked copy there, then generate again.`);
    const previous = prev && content(prev).sections.length ? content(prev) : undefined;

    const items = await this.prisma.sourceItem.findMany({ where: { projectId, excludedAt: null, maskedText: { not: null } }, orderBy: { createdAt: "asc" } });
    const sourceInputs: SourceInput[] = items.map((i) => ({
      id: i.id, title: i.title, kind: i.kind, docType: i.docType, version: i.version,
      text: i.maskedText ?? "", // masked text only (BRD-DG-02)
    }));
    // A draft whose run failed has no sections: retry it as the same version instead of superseding it.
    const retry = !fixing && prev && prev.status === "DRAFT" && content(prev).sections.length === 0 ? prev : null;
    const version = retry ? retry.version : (prev?.version ?? 0) + 1;
    const resume = fixing ? fixing.resume : retry && !note ? await this.resumable(retry.id, projectId, items.map((i) => i.id)) : null;
    const runId = randomUUID();
    const doc = await this.prisma.$transaction(async (tx) => {
      if (prev && !retry && (EDITABLE.has(prev.status) || prev.status === "IN_REVIEW")) await tx.document.update({ where: { id: prev.id }, data: { status: "SUPERSEDED" } });
      const d = retry
        ? await tx.document.update({ where: { id: retry.id }, data: { status: "DRAFTING" } })
        : await tx.document.create({ data: { tenantId: user.tenantId, projectId, type: "BRD", version, status: "DRAFTING", createdById: user.id } });
      await tx.workflowRun.create({
        data: { id: runId, tenantId: user.tenantId, projectId, workflowType: "brdDraft", startedById: user.id, input: { documentId: d.id, sourceIds: items.map((i) => i.id), mode, ...(note ? { feedback: feedback!.trim() } : {}), ...(fixing ? { feedback: fixing.feedback, fixedFrom: prev!.version } : {}) } },
      });
      return d;
    });
    try {
      const wfId = await this.temporal.startBrdDraft({
        tenantId: user.tenantId, projectId, runId, version, project: projectContext(project), sources: sourceInputs,
        requestedBy: user.id, guardrails: await this.ai.guardrailBrief(project, "brd"),
        ...(note ? { feedback: feedback!.trim() } : {}),
        ...(previous ? { previousDocument: previous, previousVersion: prev!.version } : {}),
        ...(resume ? { resume } : {}),
        mode,
        ...(fixing ? { feedback: fixing.feedback, fix: fixing.fix } : {}),
      });
      await this.prisma.workflowRun.update({ where: { id: runId }, data: { temporalWorkflowId: wfId } });
    } catch (err) {
      await this.prisma.workflowRun.update({ where: { id: runId }, data: { status: "FAILED", error: String(err) } });
      await this.prisma.document.update({ where: { id: doc.id }, data: { status: "DRAFT" } });
      throw err;
    }
    await this.prisma.project.update({ where: { id: projectId }, data: { phase: "BRD" } });
    const engine = await this.ai.keys.engine(user.id, "brd");
    if (resume)
      await this.log(runId, "ok", `Continuing from where the last run stopped: ${resume.requirements.length} requirements${resume.findings ? ` and ${resume.findings.length} client questions` : ""} already found are kept`);
    if (mode === "quick") await this.log(runId, "info", "Quick draft: requirements and the BRD only. Client questions come from the Deep Audit, and the FSD is generated from the FSD page.");
    if (fixing)
      await this.log(runId, "info", `Fixing BRD v${prev!.version}: ${fixing.fix.requirementCodes.length} requirement${fixing.fix.requirementCodes.length === 1 ? "" : "s"}${fixing.fix.sections.length ? ` and ${fixing.fix.sections.length} section${fixing.fix.sections.length === 1 ? "" : "s"} (${fixing.fix.sections.join(", ")})` : ""}; everything else is carried over unchanged`);
    await this.log(runId, "info", `Started by ${user.name} with ${engine.provider === "rules" ? "Krama's placeholder rules" : `${engine.providerLabel} · ${engine.model}`}: ${items.length} input${items.length === 1 ? "" : "s"} from the intake pack${note ? ", plus your change request" : ""}`);
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "brd.draft_started", entityType: "document", entityId: doc.id, projectId, data: { version, sources: items.length, engine: engine.provider, model: engine.model } });
    return { documentId: doc.id, runId, version, engine: engine.provider };
  }

  /**
   * What "Fix guardrail issues" sends to the AI: the issues it can fix from the BRD's guardrail check (re-run now),
   * the requirements and sections they touch, and the current requirements and client questions to carry over.
   */
  private async fixPlan(prev: Doc | null) {
    if (!prev || content(prev).sections.length === 0) throw new BadRequestException("Generate the BRD first; then fix what the guardrail check finds");
    const check = await this.recordGuardrailCheck(prev.id);
    const plan = guardrailFixPlan(check, content(prev));
    if (!plan.issues.length)
      throw new BadRequestException(plan.forPeople.length ? `Nothing for the AI to fix. The remaining guardrail items need a person: ${plan.forPeople.map((i) => i.rule).join(", ")}.` : "The BRD passes the guardrail check; nothing to fix");
    const [reqs, findings] = await Promise.all([
      this.prisma.requirement.findMany({ where: { documentId: prev.id }, orderBy: { code: "asc" } }),
      this.prisma.lensFinding.findMany({ where: { documentId: prev.id }, orderBy: { code: "asc" } }),
    ]);
    const feedback = `Fix these guardrail issues in BRD v${prev.version} and change nothing else:\n${plan.issues.map((i) => `- ${i.rule} (${AI_FIXABLE_RULES[i.rule]}): ${i.text}${i.refs.length ? ` [${i.refs.slice(0, 40).join(", ")}${i.refs.length > 40 ? ", …" : ""}]` : ""}`).join("\n")}`;
    return {
      feedback,
      fix: { issues: plan.issues, requirementCodes: plan.requirementCodes, sections: plan.sections },
      resume: {
        requirements: reqs.map((r) => ({ code: r.code, title: r.title, description: r.description, type: r.type, priority: r.priority, citations: r.citations as unknown as Citation[], acceptanceCriteria: r.acceptanceCriteria as unknown as AcceptanceCriterion[] })),
        findings: findings.map((f) => ({ lens: f.lens, category: f.category, description: f.description, severity: f.severity, question: f.question, proposedDefault: f.proposedDefault, relatedRequirementCodes: f.relatedRequirementCodes, blocking: f.blocking })),
      },
    };
  }

  /**
   * What a failed run already produced for this BRD version, when it can be reused: the inputs are the same and the
   * intake pack has not changed since. Then a retry skips extraction (and the lenses, when those finished too).
   */
  private async resumable(documentId: string, projectId: string, sourceIds: string[]) {
    const last = await this.prisma.workflowRun.findFirst({ where: { projectId, workflowType: "brdDraft", status: { in: ["FAILED", "PAUSED"] }, input: { path: ["documentId"], equals: documentId } }, orderBy: { startedAt: "desc" } });
    if (!last) return null;
    const lastIds = ((last.input as { sourceIds?: string[] }).sourceIds ?? []).slice().sort().join(",");
    const project = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { intakeChangedAt: true } });
    if (lastIds !== sourceIds.slice().sort().join(",") || (project.intakeChangedAt && project.intakeChangedAt > last.startedAt)) return null;
    const [reqs, findings] = await Promise.all([
      this.prisma.requirement.findMany({ where: { documentId }, orderBy: { code: "asc" } }),
      this.prisma.lensFinding.findMany({ where: { documentId }, orderBy: { code: "asc" } }),
    ]);
    if (!reqs.length) return null;
    const lensesDone = ((last.log as { text?: string }[] | null) ?? []).some((l) => /^(Raised \d+ question|No open questions)/.test(l.text ?? "")) || findings.length > 0;
    return {
      requirements: reqs.map((r) => ({ code: r.code, title: r.title, description: r.description, type: r.type, priority: r.priority, citations: r.citations as unknown as Citation[], acceptanceCriteria: r.acceptanceCriteria as unknown as AcceptanceCriterion[] })),
      ...(lensesDone ? { findings: findings.map((f) => ({ lens: f.lens, category: f.category, description: f.description, severity: f.severity, question: f.question, proposedDefault: f.proposedDefault, relatedRequirementCodes: f.relatedRequirementCodes, blocking: f.blocking })) } : {}),
    };
  }

  /**
   * Pauses BRD drafting: the run stops, what it already found (requirements, client questions) is kept, and the
   * BRD goes back to a draft. Resuming later — for example with another model — continues from that stage.
   */
  async pauseDraft(user: AuthUser, projectId: string) {
    await this.projects.getOrThrow(user, projectId);
    const run = await this.prisma.workflowRun.findFirst({ where: { projectId, workflowType: "brdDraft", status: "RUNNING" }, orderBy: { startedAt: "desc" } });
    if (!run) throw new ConflictException("No drafting is running for this project");
    const documentId = (run.input as { documentId?: string }).documentId;
    await this.prisma.workflowRun.update({ where: { id: run.id }, data: { status: "PAUSED", finishedAt: new Date(), error: null } });
    if (documentId) await this.prisma.document.updateMany({ where: { id: documentId, status: "DRAFTING" }, data: { status: "DRAFT" } });
    if (run.temporalWorkflowId) await this.temporal.cancel(run.temporalWorkflowId);
    const [reqs, qs, doc] = documentId
      ? await Promise.all([this.prisma.requirement.count({ where: { documentId } }), this.prisma.lensFinding.count({ where: { documentId } }), this.prisma.document.findUnique({ where: { id: documentId } })])
      : [0, 0, null];
    const brdDone = !!doc && content(doc).sections.length > 0;
    const kept = brdDone
      ? `. The BRD was already written and is kept; resuming drafts the FSD`
      : reqs
        ? `. Kept: ${reqs} requirements${qs ? ` and ${qs} client questions` : ""}; resuming continues from ${qs || run.stage === "DRAFTING" ? "writing the BRD" : "the client questions"}`
        : ". Nothing was extracted yet; resuming starts from the beginning";
    await this.log(run.id, "warn", `Paused by ${user.name}${kept}.`);
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "brd.draft_paused", entityType: "document", entityId: documentId ?? run.id, projectId, data: { stage: run.stage, requirements: reqs, questions: qs } });
    return { paused: true, kept: { requirements: reqs, questions: qs } };
  }

  /**
   * Stops BRD drafting for good: like a pause, but the run is marked stopped. What it found is kept; Try again
   * continues from there when the intake pack is unchanged.
   */
  async stopDraft(user: AuthUser, projectId: string) {
    await this.projects.getOrThrow(user, projectId);
    const run = await this.prisma.workflowRun.findFirst({ where: { projectId, workflowType: "brdDraft", status: { in: ["RUNNING", "PAUSED"] } }, orderBy: { startedAt: "desc" } });
    if (!run) throw new ConflictException("No drafting is running or paused for this project");
    const documentId = (run.input as { documentId?: string }).documentId;
    await this.prisma.workflowRun.update({ where: { id: run.id }, data: { status: "FAILED", error: `Stopped by ${user.name}`, finishedAt: run.finishedAt ?? new Date() } });
    if (documentId) await this.prisma.document.updateMany({ where: { id: documentId, status: "DRAFTING" }, data: { status: "DRAFT" } });
    if (run.temporalWorkflowId && run.status === "RUNNING") await this.temporal.cancel(run.temporalWorkflowId);
    await this.log(run.id, "error", `Stopped by ${user.name}.`);
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "brd.draft_stopped", entityType: "document", entityId: documentId ?? run.id, projectId, data: { stage: run.stage } });
    return { stopped: true };
  }

  /** Runs the BRD guardrail check (BA-Gxx) on a document and records it with that version. */
  async recordGuardrailCheck(documentId: string): Promise<GuardrailCheck> {
    const doc = await this.prisma.document.findUniqueOrThrow({ where: { id: documentId } });
    const [reqs, findings] = await Promise.all([
      this.prisma.requirement.findMany({ where: { documentId } }),
      this.prisma.lensFinding.findMany({ where: { documentId } }),
    ]);
    const check = brdGuardrailCheck(runBrdRuleChecks({
      requirements: reqs.map((r) => ({ code: r.code, description: r.description, type: r.type, citations: r.citations as unknown as Citation[], acceptanceCriteria: r.acceptanceCriteria as unknown as AcceptanceCriterion[], aiDrafted: r.aiDrafted, confirmed: r.confirmed })),
      findings: findings.map((f) => ({ code: f.code, lens: f.lens, severity: f.severity, blocking: f.blocking, status: f.status, question: f.question })),
      document: content(doc),
    }));
    // The first check of a version is kept as the baseline, so the BRD page can show what has been addressed since.
    const gen = (doc.generation ?? {}) as Record<string, unknown>;
    await this.prisma.document.update({ where: { id: documentId }, data: { generation: { ...gen, guardrailCheck: check, issueBaseline: gen.issueBaseline ?? { at: check.at, items: check.items } } as unknown as Prisma.InputJsonValue } });
    return check;
  }

  /** Adds one line to a run's progress log (atomic append, so concurrent events never overwrite each other). */
  private async log(runId: string, kind: "info" | "ok" | "warn" | "error", text: string) {
    const entry = JSON.stringify([{ at: new Date().toISOString(), kind, text }]);
    await this.prisma.$executeRaw`UPDATE "WorkflowRun" SET "log" = "log" || ${entry}::jsonb WHERE "id" = ${runId}`;
  }

  /** Persist workflow events (called by the TS worker with the internal token). */
  async recordRunEvent(runId: string, event: RunEvent) {
    const run = await this.prisma.workflowRun.findUnique({ where: { id: runId } });
    if (!run) throw new NotFoundException("Run not found");
    // A paused (or already finished) run ignores late events from the worker.
    if (run.status !== "RUNNING") return;
    const documentId = (run.input as { documentId?: string }).documentId;
    if (!documentId) throw new BadRequestException("Run has no document");
    const base = { tenantId: run.tenantId, projectId: run.projectId, userId: run.startedById };
    const usage = async (u: { provider: string; modelId: string; tier: string; task: string; inputTokens: number; outputTokens: number; costUsd: number }[]) => {
      if (u.length) await this.prisma.tokenUsage.createMany({ data: u.map((x) => ({ ...base, runId, ...x })) });
    };
    switch (event.type) {
      case "stage":
        await this.prisma.workflowRun.update({ where: { id: runId }, data: { stage: event.stage } });
        await this.log(runId, "info", STAGE_TEXT[event.stage] ?? `Stage: ${event.stage.toLowerCase().replace(/_/g, " ")}`);
        break;
      case "requirements":
        await this.prisma.requirement.deleteMany({ where: { documentId } });
        await this.prisma.requirement.createMany({
          data: event.requirements.map((r) => ({
            ...base, documentId, code: r.code, title: r.title, description: r.description, type: r.type, priority: r.priority,
            citations: r.citations as Prisma.InputJsonValue, acceptanceCriteria: (r.acceptanceCriteria ?? []) as Prisma.InputJsonValue, aiDrafted: true,
          })),
        });
        await usage(event.usage);
        {
          const n = (t: string) => event.requirements.filter((r) => r.type === t).length;
          const tok = event.usage.reduce((a, u) => a + u.inputTokens + u.outputTokens, 0);
          await this.log(runId, "ok", `Extracted ${event.requirements.length} requirements: ${n("FUNCTIONAL")} functional, ${n("NON_FUNCTIONAL")} non-functional, ${n("CONSTRAINT")} constraints${tok ? ` (${tok.toLocaleString("en-IN")} tokens)` : ""}`);
          if (event.requirements.length === 0) await this.log(runId, "warn", "No requirements were found in the documents. Add requirements or notes to the intake pack and regenerate.");
        }
        break;
      case "findings":
        await this.prisma.lensFinding.deleteMany({ where: { documentId } });
        await this.prisma.lensFinding.createMany({
          data: event.findings.map((f, i) => ({
            ...base, documentId, code: `Q-${String(i + 1).padStart(3, "0")}`, lens: f.lens, category: f.category, description: f.description,
            severity: f.severity, question: f.question, proposedDefault: f.proposedDefault, blocking: f.blocking, relatedRequirementCodes: f.relatedRequirementCodes,
          })),
        });
        await usage(event.usage);
        {
          const blocking = event.findings.filter((f) => f.blocking).length;
          await this.log(runId, event.findings.length ? "warn" : "ok", event.findings.length ? `Raised ${event.findings.length} question${event.findings.length === 1 ? "" : "s"} for the client${blocking ? ` (${blocking} blocking)` : ""}. They are listed below; you can answer them once the draft is ready.` : "No open questions for the client.");
        }
        break;
      case "brd": {
        // Saved as soon as it is written: pausing during the FSD stage keeps the BRD.
        const generation = { model: event.usage[0]?.modelId ?? "unknown", provider: event.usage[0]?.provider ?? "unknown", promptVersions: event.promptVersions, sourceIds: (run.input as { sourceIds?: string[] }).sourceIds ?? [], startedBy: run.startedById, generatedAt: new Date().toISOString(), ...((run.input as { feedback?: string }).feedback ? { feedback: (run.input as { feedback?: string }).feedback } : {}) };
        await this.prisma.document.update({ where: { id: documentId }, data: { content: event.document as unknown as Prisma.InputJsonValue, generation } });
        await usage(event.usage);
        await this.audit.record({ ...base, actorType: "worker", action: "brd.generated", entityType: "document", entityId: documentId, data: generation });
        await this.log(runId, "ok", `BRD written: ${event.document.sections.length} sections (saved)`);
        break;
      }
      case "document": {
        await this.prisma.document.update({ where: { id: documentId }, data: { content: event.document as unknown as Prisma.InputJsonValue, status: "DRAFT" } });
        if (event.usage.length) await usage(event.usage);
        if (event.fsdError) await this.log(runId, "warn", `The AI could not write the FSD (${event.fsdError}); it is drafted from the BRD by rule instead.`);
        if (event.fsdUsage?.length) await usage(event.fsdUsage);
        if (event.fsdError) console.warn(`AI FSD for run ${runId} failed, drafting it by rule: ${event.fsdError}`);
        const fsdNote = event.skipFsd ? null : await this.draftFsdAlongside(documentId, run.startedById, event.fsd ? { content: event.fsd, model: event.fsdUsage?.[0]?.modelId ?? "unknown", provider: event.fsdUsage?.[0]?.provider ?? "unknown" } : undefined);
        if (fsdNote) await this.log(runId, fsdNote.kind, fsdNote.text);
        // The final step of every generation: the guardrail check on the BRD (and on the FSD, logged above).
        const brdCheck = await this.recordGuardrailCheck(documentId);
        await this.log(runId, brdCheck.passed ? "ok" : "warn", guardrailCheckLine(`BRD v${(await this.prisma.document.findUniqueOrThrow({ where: { id: documentId }, select: { version: true } })).version}`, brdCheck));
        if (fsdNote?.check) await this.log(runId, fsdNote.check.passed ? "ok" : "warn", guardrailCheckLine(`FSD v${fsdNote.version}`, fsdNote.check));
        // Completed only once the FSD is in place, so the page shows both together.
        await this.prisma.workflowRun.update({ where: { id: runId }, data: { status: "COMPLETED", stage: "COMPLETED", finishedAt: new Date() } });
        await this.log(runId, "ok", event.skipFsd
          ? `Done. Read the BRD${brdCheck.passed ? "" : "; use Fix guardrail issues for what the AI can correct"}. Generate the FSD from the FSD page when the BRD is ready.`
          : "Done. Review the BRD and FSD, answer the client questions, then run the Deep Audit.");
        break;
      }
      case "failed":
        await this.prisma.workflowRun.update({ where: { id: runId }, data: { status: "FAILED", error: event.error, finishedAt: new Date() } });
        await this.log(runId, "error", `Stopped: ${event.error}`);
        await this.prisma.document.update({ where: { id: documentId }, data: { status: "DRAFT" } });
        break;
    }
  }

  /**
   * The FSD is drafted hand in hand with the BRD: when a BRD draft finishes, Krama drafts (or refreshes) the FSD
   * from it, unless the BA has already started confirming the current FSD. Never fails the BRD run.
   */
  private async draftFsdAlongside(brdId: string, actorId: string | null, ai?: { content: Record<string, unknown>; model: string; provider: string }): Promise<{ kind: "ok" | "warn"; text: string; check?: GuardrailCheck; version?: number } | null> {
    try {
      const brd = await this.prisma.document.findUniqueOrThrow({ where: { id: brdId } });
      const project = await this.prisma.project.findUniqueOrThrow({ where: { id: brd.projectId } });
      if (!pagesInScope(project).includes("fsd")) return null;
      const fsd = await this.prisma.document.findFirst({ where: { projectId: brd.projectId, type: "FSD" }, orderBy: { version: "desc" } });
      const c = fsd?.content as { brdVersion?: number; functions?: { confirmed?: boolean }[] } | undefined;
      const untouched = !!fsd && ["DRAFT", "CHANGES_REQUESTED"].includes(fsd.status) && !(c?.functions ?? []).some((f) => f.confirmed);
      if (fsd && !(untouched && (c?.brdVersion ?? 0) <= brd.version))
        return { kind: "warn", text: `FSD v${fsd.version} has confirmed work, so it was not replaced. Open the FSD and use Regenerate from BRD v${brd.version} when ready.` };
      const d = await this.fsd.draftFrom(brd.projectId, brd.tenantId, actorId ?? brd.createdById, project, ai);
      const made = await this.prisma.document.findUnique({ where: { id: d.documentId }, select: { content: true } });
      const n = ((made?.content as { functions?: unknown[]; screens?: unknown[] } | null) ?? {});
      return { kind: "ok", text: `FSD v${d.version} written: ${n.functions?.length ?? 0} functions, ${n.screens?.length ?? 0} screens${ai ? "" : " (from the BRD by rule)"}`, check: d.guardrailCheck, version: d.version };
    } catch (e) {
      console.warn(`FSD draft alongside BRD ${brdId} skipped: ${e instanceof Error ? e.message : String(e)}`);
      return { kind: "warn", text: `The FSD was not drafted: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  /**
   * Where the project stands across Intake → BRD → FSD: latest versions, when they were generated, whether a run is
   * going or failed, and whether they are older than the intake pack (WF-04) or, for the FSD, the BRD (FSD-08).
   */
  async summary(user: AuthUser, projectId: string) {
    const project = await this.projects.getOrThrow(user, projectId);
    const [brd, fsd, run, inputs] = await Promise.all([
      this.latest(projectId),
      this.prisma.document.findFirst({ where: { projectId, type: "FSD" }, orderBy: { version: "desc" } }),
      this.prisma.workflowRun.findFirst({ where: { projectId, workflowType: "brdDraft" }, orderBy: { startedAt: "desc" } }),
      this.prisma.sourceItem.count({ where: { projectId, excludedAt: null } }),
    ]);
    const changed = project.intakeChangedAt;
    const brdC = brd ? content(brd) : null;
    const brdState = !brd ? "NOT_STARTED" : brd.status === "DRAFTING" || run?.status === "RUNNING" ? "GENERATING" : brdC && brdC.sections.length === 0 ? (run?.status === "FAILED" ? "FAILED" : run?.status === "PAUSED" ? "PAUSED" : "NOT_STARTED") : "COMPLETE";
    const fsdBrdVersion = (fsd?.content as { brdVersion?: number } | null)?.brdVersion ?? null;
    const doc = (d: Doc | null) => d && { id: d.id, version: d.version, status: d.status, createdAt: d.createdAt, generation: d.generation };
    return {
      project: { id: project.id, name: project.name, intakeChangedAt: changed, inputs, fsdInScope: pagesInScope(project).includes("fsd") },
      brd: brd && brdState === "COMPLETE" ? { ...doc(brd), outdated: !!changed && changed > brd.createdAt } : null,
      brdState,
      brdError: brdState === "FAILED" ? run?.error ?? "The last generation failed" : null,
      fsd: fsd ? { ...doc(fsd), brdVersion: fsdBrdVersion, functions: ((fsd.content as { functions?: unknown[] } | null)?.functions ?? []).length, outdated: (!!brd && brdState === "COMPLETE" && fsdBrdVersion !== null && fsdBrdVersion < brd.version) || (!!changed && changed > fsd.createdAt) } : null,
    };
  }

  // ---------- workspace ----------

  async workspace(user: AuthUser, projectId: string) {
    const project = await this.projects.getOrThrow(user, projectId);
    const doc = await this.latest(projectId);
    // Which engine a Generate by this person would use: Claude with their own key, or the placeholder rules.
    const engine = await this.ai.keys.engine(user.id, "brd");
    const sources = await this.prisma.sourceItem.findMany({ where: { projectId }, select: { id: true, title: true, kind: true, docType: true, version: true } });
    if (!doc) return { engine, runUsage: null, project, document: null, requirements: [], findings: [], sources, run: null, audit: null, signoff: null, versions: [] };
    const [requirements, findings, run, audit, signoff, versions] = await Promise.all([
      this.prisma.requirement.findMany({ where: { documentId: doc.id }, orderBy: { code: "asc" } }),
      this.prisma.lensFinding.findMany({ where: { documentId: doc.id }, orderBy: { code: "asc" } }),
      this.prisma.workflowRun.findFirst({ where: { projectId, workflowType: "brdDraft" }, orderBy: { startedAt: "desc" } }),
      this.prisma.deepAudit.findFirst({ where: { documentId: doc.id }, orderBy: { createdAt: "desc" } }),
      this.prisma.clientSignoff.findFirst({ where: { documentId: doc.id, withdrawnAt: null }, orderBy: { createdAt: "desc" } }),
      this.prisma.document.findMany({ where: { projectId, type: "BRD" }, orderBy: { version: "desc" }, select: { id: true, version: true, status: true, createdAt: true, generation: true } }),
    ]);
    // Tokens used so far by the latest run (shown while it works and after).
    const sum = run ? await this.prisma.tokenUsage.aggregate({ where: { runId: run.id }, _sum: { inputTokens: true, outputTokens: true, costUsd: true } }) : null;
    const runUsage = sum ? { inputTokens: sum._sum.inputTokens ?? 0, outputTokens: sum._sum.outputTokens ?? 0, costUsd: Number(sum._sum.costUsd ?? 0) } : null;
    const c = content(doc);
    // A failed first draft has no sections yet: show the run's status (and "Try again"), not an empty BRD.
    if (doc.status !== "DRAFTING" && c.sections.length === 0) return { engine, runUsage, project, document: null, requirements, findings, sources, run, audit, signoff, versions };
    return { engine, runUsage, project, document: { ...doc, content: c, unconfirmed: unconfirmedCount(c) }, requirements, findings, sources, run, audit, signoff, versions };
  }

  async updateRequirement(user: AuthUser, requirementId: string, input: { description?: string; acceptanceCriteria?: AcceptanceCriterion[]; confirmed?: boolean }) {
    const req = await this.prisma.requirement.findFirst({ where: { id: requirementId, tenantId: user.tenantId } });
    if (!req?.documentId) throw new NotFoundException("Requirement not found");
    const doc = await this.docForUser(user, req.documentId);
    this.assertEditable(doc);
    const updated = await this.prisma.requirement.update({
      where: { id: requirementId },
      data: {
        description: input.description,
        acceptanceCriteria: input.acceptanceCriteria as Prisma.InputJsonValue | undefined,
        confirmed: input.confirmed,
        confirmedById: input.confirmed ? user.id : input.confirmed === false ? null : undefined,
      },
    });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: input.confirmed ? "brd.requirement_confirmed" : "brd.requirement_edited", entityType: "requirement", entityId: requirementId, projectId: doc.projectId, data: { code: req.code } });
    return updated;
  }

  async confirmAllRequirements(user: AuthUser, documentId: string) {
    const doc = await this.docForUser(user, documentId);
    this.assertEditable(doc);
    const r = await this.prisma.requirement.updateMany({ where: { documentId, confirmed: false }, data: { confirmed: true, confirmedById: user.id } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "brd.requirements_confirmed", entityType: "document", entityId: documentId, projectId: doc.projectId, data: { count: r.count } });
    return { confirmed: r.count };
  }

  /** One step for everything AI-drafted: confirms every unconfirmed statement in the BRD text and every unconfirmed requirement (the BA has read them). */
  async confirmDrafts(user: AuthUser, documentId: string) {
    const doc = await this.docForUser(user, documentId);
    this.assertEditable(doc);
    const c = content(doc);
    let statements = 0;
    for (const sec of c.sections) for (const s of sec.statements) if (s.aiSuggested && !s.confirmed) { s.confirmed = true; statements++; }
    if (statements) await this.prisma.document.update({ where: { id: documentId }, data: { content: c as unknown as Prisma.InputJsonValue } });
    const r = await this.prisma.requirement.updateMany({ where: { documentId, confirmed: false }, data: { confirmed: true, confirmedById: user.id } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "brd.drafts_confirmed", entityType: "document", entityId: documentId, projectId: doc.projectId, data: { statements, requirements: r.count } });
    return { statements, requirements: r.count };
  }

  // ---------- Resolving Deep Audit findings ----------

  private async currentAudit(doc: Doc) {
    const audit = await this.prisma.deepAudit.findFirst({ where: { documentId: doc.id }, orderBy: { createdAt: "desc" } });
    if (!audit) throw new ConflictException("The Deep Audit has not run yet.");
    if (audit.documentVersion !== doc.version) throw new ConflictException("This audit ran on an older BRD version. Run the Deep Audit again first.");
    const report = (audit.aiReport ?? {}) as unknown as { adversarial_gap_matrix?: { gap_id: string; brd_ref: string; severity: string; recommended_default_assumption: string }[]; resolutions?: Record<string, unknown>; assignments?: Record<string, unknown> };
    return { audit, report };
  }

  /** The section a decision belongs in: the one citing the same requirement, else a heading match, else assumptions. */
  private sectionFor(c: { sections: { heading: string; statements: { requirementCodes?: string[] }[] }[] }, ref: string) {
    const codes: string[] = ref.match(/[A-Z]{2,5}-[A-Z]*-?\d+/g) ?? [];
    let i = codes.length ? c.sections.findIndex((s) => s.statements.some((st) => (st.requirementCodes ?? []).some((x) => codes.includes(x)))) : -1;
    const r = ref.toLowerCase();
    if (i < 0) i = c.sections.findIndex((s) => r.length > 3 && (s.heading.toLowerCase().includes(r) || r.includes(s.heading.toLowerCase())));
    if (i < 0) i = c.sections.findIndex((s) => /assumption|constraint|decision|open/i.test(s.heading));
    return i < 0 ? c.sections.length - 1 : i;
  }

  private addDecision(c: ReturnType<typeof content>, gap: { gap_id: string; brd_ref: string }, text: string) {
    const at = this.sectionFor(c as never, gap.brd_ref);
    const sec = c.sections[at];
    if (!sec) throw new BadRequestException("The BRD has no sections to record the decision in");
    sec.statements.push({ text: `Decision on ${gap.gap_id} (${gap.brd_ref}): ${text}`, citations: [], requirementCodes: [], aiSuggested: false, confirmed: true } as never);
    return sec.heading;
  }

  /** Record the BA's decision for one critical finding as a confirmed statement in the BRD. */
  async resolveGap(user: AuthUser, documentId: string, input: { gapId: string; resolution: string }) {
    const doc = await this.docForUser(user, documentId);
    this.assertEditable(doc);
    const { audit, report } = await this.currentAudit(doc);
    const gap = (report.adversarial_gap_matrix ?? []).find((g) => g.gap_id === input.gapId);
    if (!gap) throw new NotFoundException("That finding is not in the latest audit");
    const text = input.resolution.trim();
    if (text.length < 3) throw new BadRequestException("Write the decision first");
    const c = content(doc);
    const section = this.addDecision(c, gap, text);
    await this.prisma.document.update({ where: { id: documentId }, data: { content: c as unknown as Prisma.InputJsonValue } });
    report.resolutions = { ...(report.resolutions ?? {}), [gap.gap_id]: { text, by: user.name ?? user.id, byId: user.id, at: new Date().toISOString(), section } };
    await this.prisma.deepAudit.update({ where: { id: audit.id }, data: { aiReport: report as unknown as Prisma.InputJsonValue } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "brd.gap_resolved", entityType: "document", entityId: documentId, projectId: doc.projectId, data: { gap: gap.gap_id, section } });
    return { resolved: 1 };
  }

  /** Accept Krama's proposed default for every critical finding that is not yet decided. */
  async resolveAllGaps(user: AuthUser, documentId: string) {
    const doc = await this.docForUser(user, documentId);
    this.assertEditable(doc);
    const { audit, report } = await this.currentAudit(doc);
    const done = report.resolutions ?? {};
    const todo = (report.adversarial_gap_matrix ?? []).filter((g) => g.severity === "CRITICAL_BLOCKER" && !done[g.gap_id] && g.recommended_default_assumption?.trim());
    if (!todo.length) return { resolved: 0 };
    const c = content(doc);
    const res: Record<string, unknown> = { ...done };
    for (const g of todo) {
      const section = this.addDecision(c, g, g.recommended_default_assumption.trim());
      res[g.gap_id] = { text: g.recommended_default_assumption.trim(), by: user.name ?? user.id, byId: user.id, at: new Date().toISOString(), section, defaulted: true };
    }
    await this.prisma.document.update({ where: { id: documentId }, data: { content: c as unknown as Prisma.InputJsonValue } });
    report.resolutions = res;
    await this.prisma.deepAudit.update({ where: { id: audit.id }, data: { aiReport: report as unknown as Prisma.InputJsonValue } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "brd.gaps_defaulted", entityType: "document", entityId: documentId, projectId: doc.projectId, data: { count: todo.length } });
    return { resolved: todo.length };
  }

  /** Hand one finding to a BA on the project, who is emailed a link to this page. */
  async assignGap(user: AuthUser, documentId: string, input: { gapId: string; assigneeId: string; note?: string }) {
    const doc = await this.docForUser(user, documentId);
    const { audit, report } = await this.currentAudit(doc);
    const gap = (report.adversarial_gap_matrix ?? []).find((g) => g.gap_id === input.gapId);
    if (!gap) throw new NotFoundException("That finding is not in the latest audit");
    const m = await this.prisma.projectMember.findFirst({ where: { projectId: doc.projectId, userId: input.assigneeId }, include: { user: true } });
    if (!m || !m.user.active || !(m.user.roles as string[]).some((r) => r === "BA" || r === "BALead")) throw new BadRequestException("Pick a BA or BA Lead who is a member of this project");
    const note = input.note?.trim() || undefined;
    report.assignments = { ...(report.assignments ?? {}), [gap.gap_id]: { toId: m.userId, to: m.user.name, by: user.name ?? user.id, at: new Date().toISOString(), note } };
    await this.prisma.deepAudit.update({ where: { id: audit.id }, data: { aiReport: report as unknown as Prisma.InputJsonValue } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "brd.gap_assigned", entityType: "document", entityId: documentId, projectId: doc.projectId, data: { gap: gap.gap_id, to: m.userId } });
    void this.notify.approvalNotice({
      actor: user, projectId: doc.projectId, toUserIds: [m.userId], page: "audit", label: "Open the Deep Audit", event: "gap_assigned",
      subject: () => `Finding ${gap.gap_id} assigned to you`,
      paragraphs: (p) => [`${user.name ?? "A colleague"} asked you to resolve a critical Deep Audit finding on ${p.name} (BRD v${doc.version}).`, `Finding ${gap.gap_id} at ${gap.brd_ref}.`, ...(note ? [`Note: ${note}`] : [])],
    });
    return { assigned: m.user.name };
  }

  /** Confirm, edit or remove AI-drafted statements (BA-G10, BRD-DG-06). */
  async editStatement(user: AuthUser, documentId: string, input: { section: number; statement?: number; action: "confirm" | "remove" | "edit" | "confirmSection"; text?: string }) {
    const doc = await this.docForUser(user, documentId);
    this.assertEditable(doc);
    const c = content(doc);
    const sec = c.sections[input.section];
    if (!sec) throw new BadRequestException("No such section");
    if (input.action === "confirmSection") sec.statements.forEach((s) => (s.confirmed = true));
    else {
      const st = input.statement === undefined ? undefined : sec.statements[input.statement];
      if (!st) throw new BadRequestException("No such statement");
      if (input.action === "confirm") st.confirmed = true;
      if (input.action === "edit") {
        if (!input.text?.trim()) throw new BadRequestException("Text is required");
        st.text = input.text.trim();
        st.confirmed = true;
      }
      if (input.action === "remove") sec.statements.splice(input.statement!, 1);
    }
    await this.prisma.document.update({ where: { id: documentId }, data: { content: c as unknown as Prisma.InputJsonValue } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: `brd.statement_${input.action}`, entityType: "document", entityId: documentId, projectId: doc.projectId, data: { section: sec.heading } });
    return { unconfirmed: unconfirmedCount(c) };
  }

  async resolveFinding(user: AuthUser, findingId: string, input: { action: "answer" | "acceptDefault" | "reopen"; answer?: string }) {
    const f = await this.prisma.lensFinding.findFirst({ where: { id: findingId, tenantId: user.tenantId } });
    if (!f?.documentId) throw new NotFoundException("Finding not found");
    const doc = await this.docForUser(user, f.documentId);
    this.assertEditable(doc);
    if (input.action === "answer" && !input.answer?.trim()) throw new BadRequestException("Answer is required");
    const updated = await this.prisma.lensFinding.update({
      where: { id: findingId },
      data:
        input.action === "reopen"
          ? { status: "OPEN", answer: null, resolvedById: null }
          : { status: input.action === "answer" ? "ANSWERED" : "DEFAULT_ACCEPTED", answer: input.action === "answer" ? input.answer!.trim() : f.proposedDefault, resolvedById: user.id },
    });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: `brd.question_${input.action}`, entityType: "lens_finding", entityId: findingId, projectId: doc.projectId, data: { code: f.code } });
    return updated;
  }

  // ---------- Deep Audit and submission ----------

  /**
   * Runs the Deep Audit. With `reuse` (used when sending for approval) the AI part is skipped, and no tokens are
   * spent, when nothing the AI reads has changed since the last audit of this version; the free rule checks are
   * always recomputed, so confirmed drafts or fixed rule findings are reflected.
   */
  async runAudit(user: AuthUser, documentId: string, consent?: unknown, reuse = false) {
    const doc = await this.docForUser(user, documentId);
    const project = await this.prisma.project.findUniqueOrThrow({ where: { id: doc.projectId } });
    const [reqs, findings] = await Promise.all([
      this.prisma.requirement.findMany({ where: { documentId } }),
      this.prisma.lensFinding.findMany({ where: { documentId } }),
    ]);
    const c = content(doc);
    const ruleFindings = runBrdRuleChecks({
      requirements: reqs.map((r) => ({ code: r.code, description: r.description, type: r.type, citations: r.citations as unknown as Citation[], acceptanceCriteria: r.acceptanceCriteria as unknown as AcceptanceCriterion[], aiDrafted: r.aiDrafted, confirmed: r.confirmed })),
      findings: findings.map((f) => ({ code: f.code, lens: f.lens, severity: f.severity, blocking: f.blocking, status: f.status, question: f.question })),
      document: doc.status === "DRAFTING" ? null : c,
    });
    // What the AI reads: the BRD text (not the confirmed flags), the requirements and the open questions.
    const inputHash = createHash("sha256").update(JSON.stringify({
      v: doc.version,
      s: c.sections.map((x) => ({ h: x.heading, t: x.statements.map((t) => [t.text, t.citations, t.requirementCodes, t.aiSuggested]) })),
      r: [...reqs].sort((a, b) => a.code.localeCompare(b.code)).map((r) => [r.code, r.title, r.description, r.type, r.priority, r.citations, r.acceptanceCriteria]),
      f: [...findings].sort((a, b) => a.code.localeCompare(b.code)).map((f) => [f.code, f.status, f.blocking, f.question, f.proposedDefault]),
    })).digest("hex");
    if (reuse) {
      const last = await this.prisma.deepAudit.findFirst({ where: { documentId }, orderBy: { createdAt: "desc" } });
      const lastReport = (last?.aiReport ?? null) as unknown as (Awaited<ReturnType<TemporalService["runDeepAudit"]>>["report"] & { _inputHash?: string }) | null;
      if (last && lastReport?._inputHash === inputHash && last.documentVersion === doc.version) {
        const aiCritical = (lastReport.adversarial_gap_matrix ?? []).filter((g) => g.severity === "CRITICAL_BLOCKER").length;
        const status = overallAuditStatus(ruleFindings, lastReport.readiness_assessment.status, aiCritical);
        const criticalCount = aiCritical + ruleFindings.filter((r) => r.severity === "CRITICAL_BLOCKER").length;
        const reused = await this.prisma.deepAudit.update({ where: { id: last.id }, data: { status, criticalCount, ruleFindings: ruleFindings as unknown as Prisma.InputJsonValue } });
        await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "brd.deep_audit_reused", entityType: "document", entityId: documentId, projectId: doc.projectId, data: { status, criticalCount, version: doc.version } });
        return reused;
      }
    }
    await this.ai.keys.assertConsent(user.id, "audit", consent);
    const runId = randomUUID();
    let report: Awaited<ReturnType<TemporalService["runDeepAudit"]>>["report"];
    try {
      ({ report } = await this.temporal.runDeepAudit({
      runId, tenantId: user.tenantId, projectId: doc.projectId, project: projectContext(project), version: doc.version, document: c,
      requestedBy: user.id, guardrails: await this.ai.guardrailBrief(project, "audit"),
      requirements: reqs.map((r) => ({ code: r.code, title: r.title, description: r.description, type: r.type, priority: r.priority, citations: r.citations as unknown as Citation[], acceptanceCriteria: r.acceptanceCriteria as unknown as AcceptanceCriterion[], confirmed: r.confirmed })),
      findings: findings.map((f) => ({ code: f.code, lens: f.lens, category: f.category, description: f.description, severity: f.severity, question: f.question, proposedDefault: f.proposedDefault, relatedRequirementCodes: f.relatedRequirementCodes, blocking: f.blocking, status: f.status, answer: f.answer })),
    }));
    } catch (e) {
      // Show the real reason (rejected key, model refused, timeout) instead of a bare 500.
      throw new BadGatewayException(`The Deep Audit could not finish: ${aiFailureMessage(e).replace(/\.$/, "")}. Nothing was changed; try again.`);
    }
    const aiCritical = report.adversarial_gap_matrix.filter((g) => g.severity === "CRITICAL_BLOCKER").length;
    const status = overallAuditStatus(ruleFindings, report.readiness_assessment.status, aiCritical);
    const criticalCount = aiCritical + ruleFindings.filter((r) => r.severity === "CRITICAL_BLOCKER").length;
    const audit = await this.prisma.deepAudit.create({
      data: { tenantId: user.tenantId, projectId: doc.projectId, documentId, documentVersion: doc.version, status, criticalCount, ruleFindings: ruleFindings as unknown as Prisma.InputJsonValue, aiReport: { ...report, _inputHash: inputHash } as unknown as Prisma.InputJsonValue, createdById: user.id },
    });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "brd.deep_audit", entityType: "document", entityId: documentId, projectId: doc.projectId, data: { status, criticalCount, version: doc.version } });
    return audit;
  }

  /** Send for approval: the Deep Audit runs first (BRD-G11); the chosen BA Lead (possibly the sender) then decides. */
  async submit(user: AuthUser, documentId: string, consent?: unknown, approverId?: string, alsoIds?: string[]) {
    const doc = await this.docForUser(user, documentId);
    this.assertEditable(doc);
    const n = unconfirmedCount(content(doc));
    if (n > 0) fail("MSG-GEN-03", HttpStatus.CONFLICT, { n });
    // Checked before the Deep Audit, so no tokens are spent when the approver is missing.
    const approver = await this.approvals.chooseApprover(user, doc, approverId);
    const also = await this.approvals.chooseAlso(user, doc, approver, alsoIds);
    const audit = await this.runAudit(user, documentId, consent, true); // reuses the last audit when nothing it reads has changed
    if (audit.status === "BLOCKED_HIGH_RISK") {
      return { submitted: false, audit, ...msg("MSG-DOC-01", { n: audit.criticalCount }) };
    }
    const sent = await this.prisma.document.update({ where: { id: documentId }, data: { status: "IN_REVIEW", submittedAt: new Date() } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "brd.submitted", entityType: "document", entityId: documentId, projectId: doc.projectId, data: { auditStatus: audit.status } });
    await this.approvals.submitted(user, sent, approver, also);
    return { submitted: true, audit, approverId: approver, self: approver === user.id };
  }

  /** BA Lead decision (blueprint 5.2). Approval needs a non-blocked Deep Audit of this version. */
  async decide(user: AuthUser, documentId: string, input: { decision: "APPROVE" | "CHANGES"; note?: string }) {
    const doc = await this.docForUser(user, documentId);
    if (doc.status !== "IN_REVIEW") throw new ConflictException("Only a BRD in review can be decided");
    if (input.decision === "CHANGES" && !input.note?.trim()) throw new BadRequestException("Say what needs to change");
    const route = await this.approvals.assertCanDecide(user, doc);
    if (input.decision === "APPROVE") {
      const audit = await this.prisma.deepAudit.findFirst({ where: { documentId, documentVersion: doc.version }, orderBy: { createdAt: "desc" } });
      if (!audit || audit.status === "BLOCKED_HIGH_RISK") throw new ConflictException("The latest Deep Audit blocks approval (BRD-G11)");
    }
    const updated = await this.prisma.document.update({
      where: { id: documentId },
      data: input.decision === "APPROVE"
        ? { status: "APPROVED", approvedById: user.id, approvedAt: new Date(), reviewNote: input.note ?? null }
        : { status: "CHANGES_REQUESTED", reviewNote: input.note },
    });
    if (input.decision === "APPROVE") await this.prisma.project.update({ where: { id: doc.projectId }, data: { phase: "CLIENT_SIGNOFF" } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: input.decision === "APPROVE" ? "brd.approved" : "brd.changes_requested", entityType: "document", entityId: documentId, projectId: doc.projectId, data: { version: doc.version, note: input.note ?? "", route } });
    await this.approvals.decided(user, doc, input.decision, route, input.note);
    if (input.decision === "CHANGES") void this.notify.changesRequested({ actor: user, projectId: doc.projectId, what: "BRD", version: doc.version, note: input.note!, page: "brd" });
    return updated;
  }

  // ---------- client sign-off (BA-G03: a Krama check, not part of BA drafting) ----------

  async recordSignoff(user: AuthUser, documentId: string, input: SignoffInput, evidence?: Express.Multer.File) {
    const doc = await this.docForUser(user, documentId);
    if (doc.status !== "APPROVED") throw new ConflictException("Client sign-off can be recorded only for an approved BRD");
    const project = await this.prisma.project.findUniqueOrThrow({ where: { id: doc.projectId } });
    let evidenceKey: string | undefined;
    if (evidence) {
      evidenceKey = `${user.tenantId}/${doc.projectId}/signoff/${randomUUID()}-${evidence.originalname.replace(/[^\w.-]/g, "_")}`;
      await this.storage.put(evidenceKey, evidence.buffer, evidence.mimetype);
    }
    const owner = project.clientSignoffOwner.toLowerCase();
    const matchesOwner = owner.includes(input.signedByEmail.toLowerCase()) || owner.includes(input.signedByName.toLowerCase());
    const s = await this.prisma.$transaction(async (tx) => {
      const row = await tx.clientSignoff.create({
        data: { tenantId: user.tenantId, projectId: doc.projectId, documentId, ...input, evidenceKey, evidenceName: evidence?.originalname, recordedById: user.id },
      });
      await tx.document.update({ where: { id: documentId }, data: { status: "CLIENT_SIGNED_OFF" } });
      await tx.project.update({ where: { id: doc.projectId }, data: { phase: "FSD" } });
      return row;
    });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "brd.client_signoff_recorded", entityType: "document", entityId: documentId, projectId: doc.projectId, data: { signedBy: input.signedByEmail, matchesNamedOwner: matchesOwner, evidence: Boolean(evidence) } });
    await this.approvals.clientApproval(user, doc, false, { ...input, evidence: Boolean(evidence) });
    return { ...s, matchesNamedOwner: matchesOwner };
  }

  async withdrawSignoff(user: AuthUser, documentId: string, note: string) {
    const doc = await this.docForUser(user, documentId);
    const s = await this.prisma.clientSignoff.findFirst({ where: { documentId, withdrawnAt: null } });
    if (!s) throw new NotFoundException("No active sign-off");
    await this.prisma.$transaction([
      this.prisma.clientSignoff.update({ where: { id: s.id }, data: { withdrawnAt: new Date(), withdrawnNote: note } }),
      this.prisma.document.update({ where: { id: documentId }, data: { status: "APPROVED" } }),
      this.prisma.project.update({ where: { id: doc.projectId }, data: { phase: "CLIENT_SIGNOFF" } }),
    ]);
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "brd.client_signoff_withdrawn", entityType: "document", entityId: documentId, projectId: doc.projectId, data: { note } });
    await this.approvals.clientApproval(user, doc, true, { note });
    return { withdrawn: true };
  }

  // ---------- export ----------

  async export(user: AuthUser, documentId: string, format: FileFormat) {
    const doc = await this.docForUser(user, documentId);
    const project = await this.prisma.project.findUniqueOrThrow({ where: { id: doc.projectId } });
    const [reqs, findings] = await Promise.all([
      this.prisma.requirement.findMany({ where: { documentId }, orderBy: { code: "asc" } }),
      this.prisma.lensFinding.findMany({ where: { documentId }, orderBy: { code: "asc" } }),
    ]);
    const c = content(doc);
    const r: RenderDoc = {
      title: `${project.name} — Business Requirements Document v${doc.version}`,
      subtitle: `${project.clientName} · ${project.code} · Status: ${doc.status.replace(/_/g, " ").toLowerCase()}`,
      meta: [
        ["Project", `${project.name} (${project.code})`],
        ["Client", project.clientName],
        ["Domain", project.domain],
        ["Version", String(doc.version)],
        ["Client sign-off owner", project.clientSignoffOwner],
        ["Generated with", `${(doc.generation as { model?: string }).model ?? "n/a"}; AI-drafted statements are marked`],
      ],
      sections: [
        ...c.sections.map((s, i) => ({
          heading: `${i + 1}. ${s.heading}`,
          blocks: s.statements.length
            ? [{ kind: "bullets" as const, items: s.statements.map((st) => `${st.text}${st.citations.length ? ` [source: ${st.citations[0]!.location ?? "document"}]` : st.confirmed ? " [confirmed by BA]" : " [AI-drafted, unconfirmed]"}`) }]
            : [{ kind: "p" as const, text: "Not applicable.", muted: true }],
        })),
        {
          heading: "Appendix A. Requirement register",
          blocks: [{ kind: "table" as const, head: ["ID", "Requirement", "Priority", "Acceptance criteria"], widths: [10, 45, 10, 35], rows: reqs.map((q) => [q.code, q.description, q.priority, (q.acceptanceCriteria as unknown as AcceptanceCriterion[]).map((a) => `Given ${a.given}, when ${a.when}, then ${a.then}`).join(" ") || "—"]) }],
        },
        {
          heading: "Appendix B. Questions for the client",
          blocks: [{ kind: "table" as const, head: ["ID", "Lens", "Question", "Proposed default", "Status"], widths: [8, 8, 34, 34, 16], rows: findings.map((f) => [f.code, f.lens, f.question, f.answer ?? f.proposedDefault, f.status.replace(/_/g, " ").toLowerCase()]) }],
        },
      ],
      footer: footerText({ project: project.code, version: `BRD v${doc.version}`, user: user.email }),
    };
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "document.downloaded", entityType: "document", entityId: documentId, projectId: doc.projectId, data: { format, version: doc.version } });
    const name = `${project.code}_BRD_v${doc.version}`;
    return renderFile(r, name, format);
  }
}
