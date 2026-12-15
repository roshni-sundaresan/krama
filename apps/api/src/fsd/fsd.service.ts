import { NotifyService } from "../notify/notify.module.js";
import { ApprovalsService } from "../approvals/approvals.module.js";
import { StorageService } from "../storage/storage.service.js";
import { randomUUID } from "node:crypto";
import { assertInScope } from "../common/stage-docs.js";
import { BadRequestException, ConflictException, ForbiddenException, HttpStatus, Injectable, NotFoundException } from "@nestjs/common";
import type { Document as Doc, Prisma } from "@prisma/client";
import {
  draftFsd,
  stageGuardrailCheck,
  normaliseAiFsd,
  fsdTraceability,
  FSD_REVIEW_LABELS,
  FSD_REVIEW_ROLES,
  runFsdRuleChecks,
  type FsdContent,
  type FsdFunction,
  type FsdIntegration,
  type FsdReviewRole,
  type FsdScreen,
  type SignoffInput,
} from "@krama/shared";
import { PrismaService } from "../prisma/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { AiRunService } from "../ai-run/ai-run.module.js";
import { ProjectsService } from "../projects/projects.service.js";
import { problem } from "../common/errors.js";
import { footerText, renderFile, type FileFormat, type RenderDoc } from "../common/render.js";
import type { AuthUser } from "../common/auth-user.js";

const EDITABLE = new Set(["DRAFT", "CHANGES_REQUESTED"]);
const pad = (n: number) => String(n).padStart(3, "0");
const nextId = (prefix: string, ids: string[]) => `${prefix}-${pad(Math.max(0, ...ids.map((i) => Number(i.split("-").pop()) || 0)) + 1)}`;

function fsdContent(doc: Doc): FsdContent {
  return doc.content as unknown as FsdContent;
}

/**
 * FSD phase: drafted from the client-signed-off BRD, edited and confirmed by the BA, checked against the
 * FSD rules, reviewed by the Lead Architect, UI/UX Lead and QA Lead, approved by the BA Lead, then the
 * client's sign-off is recorded before the UI/UX design and API specification phases open.
 */
@Injectable()
export class FsdService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly projects: ProjectsService,
    private readonly ai: AiRunService,
    private readonly notify: NotifyService,
    private readonly approvals: ApprovalsService,
    private readonly storage: StorageService,
  ) {}

  /**
   * The BRD the FSD is built from: the latest drafted BRD, whatever its approval status. The FSD is drafted
   * hand in hand with the BRD; only its approval waits for the BRD's approval, and its client sign-off for the
   * BRD's sign-off.
   */
  private signedOffBrd(projectId: string) {
    return this.prisma.document.findFirst({ where: { projectId, type: "BRD", status: { notIn: ["DRAFTING", "SUPERSEDED"] } }, orderBy: { version: "desc" } });
  }

  private latest(projectId: string) {
    return this.prisma.document.findFirst({ where: { projectId, type: "FSD" }, orderBy: { version: "desc" } });
  }

  private async frCodes(brdId: string): Promise<string[]> {
    const reqs = await this.prisma.requirement.findMany({ where: { documentId: brdId, type: "FUNCTIONAL" }, orderBy: { code: "asc" }, select: { code: true } });
    return reqs.map((r) => r.code);
  }

  private async docForUser(user: AuthUser, documentId: string) {
    const doc = await this.prisma.document.findFirst({ where: { id: documentId, tenantId: user.tenantId, type: "FSD" } });
    if (!doc) throw new NotFoundException("FSD not found");
    await this.projects.getOrThrow(user, doc.projectId);
    return doc;
  }

  private assertEditable(doc: Doc) {
    if (!EDITABLE.has(doc.status)) throw new ConflictException(`FSD v${doc.version} is ${doc.status.toLowerCase().replace(/_/g, " ")} and cannot be edited`);
  }

  private async save(user: AuthUser, doc: Doc, c: FsdContent, action: string, data: Record<string, string | number>) {
    await this.prisma.document.update({ where: { id: doc.id }, data: { content: c as unknown as Prisma.InputJsonValue } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action, entityType: "document", entityId: doc.id, projectId: doc.projectId, data });
    return { ok: true };
  }

  // ---------- workspace ----------

  async workspace(user: AuthUser, projectId: string) {
    const project = await this.projects.getOrThrow(user, projectId);
    const brd = await this.signedOffBrd(projectId);
    const doc = await this.latest(projectId);
    const versions = await this.prisma.document.findMany({ where: { projectId, type: "FSD" }, orderBy: { version: "desc" }, select: { id: true, version: true, status: true, createdAt: true, generation: true } });
    const engine = await this.ai.keys.engine(user.id, "fsd");
    const brdInfo = brd ? { id: brd.id, version: brd.version, status: brd.status } : null;
    if (!doc) return { engine, project, brd: brdInfo, document: null, findings: [], traceability: [], reviews: [], signoff: null, versions };
    const c = fsdContent(doc);
    const codes = brd ? await this.frCodes(brd.id) : [];
    const kramaDesigns = await this.kramaDesigns(doc.projectId, c);
    const [reviews, signoff] = await Promise.all([
      this.prisma.documentReview.findMany({ where: { documentId: doc.id, version: doc.version }, orderBy: { createdAt: "desc" } }),
      this.prisma.clientSignoff.findFirst({ where: { documentId: doc.id, withdrawnAt: null }, orderBy: { createdAt: "desc" } }),
    ]);
    const names = new Map((await this.prisma.user.findMany({ where: { id: { in: reviews.map((r) => r.reviewerId) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    const latestByRole = FSD_REVIEW_ROLES.map((role) => {
      const r = reviews.find((x) => x.role === role);
      return { role, label: FSD_REVIEW_LABELS[role], verdict: r?.verdict ?? null, note: r?.note ?? null, reviewer: r ? (names.get(r.reviewerId) ?? "Unknown") : null, at: r?.createdAt ?? null };
    });
    return {
      engine,
      project,
      brd: brdInfo,
      brdNewer: !!brd && brd.version > c.brdVersion,
      document: { ...doc, content: c },
      findings: runFsdRuleChecks(c, codes, { kramaDesigns: Object.keys(kramaDesigns) }),
      kramaDesigns,
      traceability: fsdTraceability(c, codes),
      reviews: latestByRole,
      signoff,
      versions,
    };
  }

  // ---------- draft ----------

  /**
   * Draft or redraft the FSD from the latest BRD. With an AI key the model writes it (applying the BA's change
   * request when one is given, and revising the current version); with the placeholder rules it is built from the
   * BRD's requirements. Each run makes a new version; earlier versions stay in the history.
   */
  async startDraft(user: AuthUser, projectId: string, consent?: unknown, feedback?: string) {
    const project = await this.projects.getOrThrow(user, projectId);
    assertInScope(project, "fsd", "The FSD");
    const brd = await this.signedOffBrd(projectId);
    if (!brd) throw new ConflictException("Draft the BRD first; the FSD is drafted from it");
    const prev = await this.latest(projectId);
    const change = feedback?.trim();
    const engine = await this.ai.keys.engine(user.id, "fsd");
    if (engine.provider === "rules") {
      if (change) throw new BadRequestException("Changing the FSD from written feedback needs an AI key (Profile → AI keys). Without one, edit the functions and screens directly, or add the change to the BRD and regenerate.");
      return this.draftFrom(projectId, user.tenantId, user.id, project);
    }
    await this.ai.keys.assertConsent(user.id, "fsd", consent);
    const reqs = await this.prisma.requirement.findMany({ where: { documentId: brd.id }, orderBy: { code: "asc" } });
    const r = await this.ai.run(user, project, "fsd", "draft_fsd", {
      brdVersion: brd.version,
      requirements: reqs.map((x) => ({ code: x.code, title: x.title, description: x.description, type: x.type, priority: x.priority, acceptanceCriteria: x.acceptanceCriteria })),
      document: brd.content,
      // The intake pack too (masked text only), so the FSD reflects the latest documents and notes.
      sources: (await this.prisma.sourceItem.findMany({ where: { projectId, excludedAt: null, maskedText: { not: null } }, orderBy: { createdAt: "asc" } }))
        .map((i) => ({ id: i.id, title: i.title, kind: i.kind, docType: i.docType, version: i.version, text: i.maskedText ?? "" })),
      ...(change ? { feedback: change } : {}),
      ...(prev?.content ? { previousFsd: prev.content } : {}),
    });
    const fsd = r.data?.fsd;
    if (!fsd || typeof fsd !== "object") {
      if (change) throw new BadRequestException(`The AI could not apply the change: ${r.error ?? "it returned no FSD"}. Nothing was changed.`);
      return { ...(await this.draftFrom(projectId, user.tenantId, user.id, project)), aiError: r.error ?? "The model returned no FSD" };
    }
    return this.draftFrom(projectId, user.tenantId, user.id, project, { content: fsd as Record<string, unknown>, model: engine.model ?? "unknown", provider: engine.provider }, change);
  }

  /** Drafts (or redrafts) the FSD from the latest BRD. Also called when the BRD draft finishes. */
  async draftFrom(
    projectId: string, tenantId: string, actorId: string, project: { name: string; integrations: string | null },
    ai?: { content: Record<string, unknown>; model: string; provider: string },
    feedback?: string,
  ) {
    const user = { tenantId, id: actorId };
    const brd = await this.signedOffBrd(projectId);
    if (!brd) throw new ConflictException("Draft the BRD first; the FSD is drafted from it");
    const prev = await this.latest(projectId);
    // Regenerating is always possible (FSD-02): a version in review is superseded; an approved or signed-off one stays
    // in force until the new version replaces it.
    const reqs = await this.prisma.requirement.findMany({ where: { documentId: brd.id }, orderBy: { code: "asc" } });
    const requirements = reqs.map((r) => ({ code: r.code, title: r.title, description: r.description, type: r.type, acceptanceCriteria: r.acceptanceCriteria as unknown as { given: string; when: string; then: string }[] }));
    // Prefer the FSD Claude wrote alongside the BRD; fall back to the rule-based draft from the BRD.
    const fromAi = ai ? normaliseAiFsd(ai.content, { projectName: project.name, brdVersion: brd.version, requirements }) : null;
    const content = fromAi ?? draftFsd({ projectName: project.name, brdVersion: brd.version, integrations: project.integrations, requirements });
    const version = (prev?.version ?? 0) + 1;
    const doc = await this.prisma.$transaction(async (tx) => {
      if (prev && (EDITABLE.has(prev.status) || prev.status === "IN_REVIEW")) await tx.document.update({ where: { id: prev.id }, data: { status: "SUPERSEDED" } });
      const d = await tx.document.create({
        data: {
          tenantId: user.tenantId, projectId, type: "FSD", version, status: "DRAFT", createdById: user.id,
          content: content as unknown as Prisma.InputJsonValue,
          generation: fromAi
            ? { provider: ai!.provider, model: ai!.model, brdVersion: brd.version, generatedAt: new Date().toISOString(), startedBy: user.id, ...(feedback ? { feedback } : {}) }
            : { provider: "krama-rules", model: "fsd-from-brd", brdVersion: brd.version, generatedAt: new Date().toISOString(), startedBy: user.id },
        },
      });
      return d;
    });
    // Every generated FSD gets a guardrail check (FSD-Gxx), recorded with the version.
    const check = stageGuardrailCheck(runFsdRuleChecks(content, await this.frCodes(brd.id), { kramaDesigns: Object.keys(await this.kramaDesigns(projectId, content)) }));
    await this.prisma.document.update({ where: { id: doc.id }, data: { generation: { ...(doc.generation as Record<string, unknown>), guardrailCheck: check } as unknown as Prisma.InputJsonValue } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "fsd.drafted", entityType: "document", entityId: doc.id, projectId, data: { version, brdVersion: brd.version, functions: content.functions.length, guardrailBlock: check.block, guardrailWarn: check.warn } });
    return { documentId: doc.id, version, guardrailCheck: check };
  }

  // ---------- edits ----------

  /**
   * The designs made in Krama, by FSD screen id: the latest UI/UX design's screen with the same FSD screen id (or, failing that,
   * the same title). Used to link each FSD screen to its Krama design wherever one exists.
   */
  async kramaDesigns(projectId: string, c: FsdContent): Promise<Record<string, { dsnId: string; drawn: boolean; version: number }>> {
    const d = await this.prisma.document.findFirst({ where: { projectId, type: "UIUX_DESIGN" }, orderBy: { version: "desc" }, select: { content: true, version: true } });
    const screens = ((d?.content as { screens?: { id: string; scrId: string; title: string; visual?: { html?: string } }[] } | null)?.screens ?? []);
    const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const out: Record<string, { dsnId: string; drawn: boolean; version: number }> = {};
    for (const s of c.screens) {
      const x = screens.find((g) => g.scrId === s.id) ?? screens.find((g) => norm(g.title) === norm(s.title));
      if (x) out[s.id] = { dsnId: x.id, drawn: !!x.visual?.html && /<body/i.test(x.visual.html), version: d!.version };
    }
    return out;
  }

  async updateFunction(user: AuthUser, documentId: string, fnId: string, input: Partial<Omit<FsdFunction, "id" | "aiDrafted">>) {
    const doc = await this.docForUser(user, documentId);
    this.assertEditable(doc);
    const c = fsdContent(doc);
    const f = c.functions.find((x) => x.id === fnId);
    if (!f) throw new NotFoundException(`${fnId} not found`);
    Object.assign(f, Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)));
    return this.save(user, doc, c, input.confirmed ? "fsd.function_confirmed" : "fsd.function_edited", { fnId });
  }

  async addFunction(user: AuthUser, documentId: string, input: { title: string; brdIds: string[]; technical?: boolean }) {
    const doc = await this.docForUser(user, documentId);
    this.assertEditable(doc);
    const c = fsdContent(doc);
    const id = nextId("FN", c.functions.map((f) => f.id));
    c.functions.push({ id, title: input.title, brdIds: input.brdIds, technical: input.technical, trigger: "", steps: [], rules: [], outcome: "", exceptions: [], roles: [], aiDrafted: false, confirmed: true });
    return this.save(user, doc, c, "fsd.function_added", { fnId: id });
  }

  async confirmAll(user: AuthUser, documentId: string) {
    const doc = await this.docForUser(user, documentId);
    this.assertEditable(doc);
    const c = fsdContent(doc);
    c.functions.forEach((f) => (f.confirmed = true));
    return this.save(user, doc, c, "fsd.functions_confirmed_all", { count: c.functions.length });
  }

  async updateScreen(user: AuthUser, documentId: string, scrId: string, input: Partial<Omit<FsdScreen, "id">>) {
    const doc = await this.docForUser(user, documentId);
    this.assertEditable(doc);
    const c = fsdContent(doc);
    const s = c.screens.find((x) => x.id === scrId);
    if (!s) throw new NotFoundException(`${scrId} not found`);
    if (input.designLink && !/^https?:\/\//i.test(input.designLink)) throw new BadRequestException("The design link must start with http:// or https://");
    if (input.designSource === "KRAMA" && !(scrId in (await this.kramaDesigns(doc.projectId, c)))) throw new BadRequestException("There is no Krama design for this screen yet: generate it on the Design page first, or use a Figma link.");
    if (input.designSource === "FIGMA" && !(input.designLink ?? s.designLink)?.trim()) throw new BadRequestException("Add the Figma link first.");
    Object.assign(s, Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)));
    return this.save(user, doc, c, "fsd.screen_edited", { scrId });
  }

  async addValidation(user: AuthUser, documentId: string, input: { field: string; rule: string; message: string }) {
    const doc = await this.docForUser(user, documentId);
    this.assertEditable(doc);
    const c = fsdContent(doc);
    const id = nextId("VAL", c.validations.map((v) => v.id));
    const messageId = nextId("MSG", c.validations.map((v) => v.messageId));
    c.validations.push({ id, messageId, ...input });
    await this.save(user, doc, c, "fsd.validation_added", { id });
    return { id, messageId };
  }

  async removeValidation(user: AuthUser, documentId: string, valId: string) {
    const doc = await this.docForUser(user, documentId);
    this.assertEditable(doc);
    const c = fsdContent(doc);
    c.validations = c.validations.filter((v) => v.id !== valId);
    return this.save(user, doc, c, "fsd.validation_removed", { id: valId });
  }

  async upsertIntegration(user: AuthUser, documentId: string, intId: string | null, input: Omit<FsdIntegration, "id">) {
    const doc = await this.docForUser(user, documentId);
    this.assertEditable(doc);
    const c = fsdContent(doc);
    if (intId) {
      const i = c.integrations.find((x) => x.id === intId);
      if (!i) throw new NotFoundException(`${intId} not found`);
      Object.assign(i, input);
    } else c.integrations.push({ id: nextId("INT", c.integrations.map((i) => i.id)), ...input });
    return this.save(user, doc, c, "fsd.integration_saved", { id: intId ?? "new" });
  }

  /**
   * Re-runs the FSD rules against the current content and records the result. The rule checks on the page are live;
   * this refreshes the guardrail note on the version after manual fixes, before approval.
   */
  async recheckGuardrails(user: AuthUser, documentId: string) {
    const doc = await this.docForUser(user, documentId);
    const brd = await this.signedOffBrd(doc.projectId);
    const check = stageGuardrailCheck(runFsdRuleChecks(fsdContent(doc), brd ? await this.frCodes(brd.id) : [], { kramaDesigns: Object.keys(await this.kramaDesigns(doc.projectId, fsdContent(doc))) }));
    await this.prisma.document.update({ where: { id: doc.id }, data: { generation: { ...(doc.generation as Record<string, unknown>), guardrailCheck: check } as unknown as Prisma.InputJsonValue } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "fsd.guardrails_rechecked", entityType: "document", entityId: doc.id, projectId: doc.projectId, data: { block: check.block, warn: check.warn } });
    return check;
  }

  // ---------- review and approval ----------

  /** Send for approval to the chosen BA Lead (the sender themselves when a BA Lead approves their own FSD). */
  async submit(user: AuthUser, documentId: string, approverId?: string, alsoIds?: string[]) {
    const doc = await this.docForUser(user, documentId);
    this.assertEditable(doc);
    const approver = await this.approvals.chooseApprover(user, doc, approverId);
    const also = await this.approvals.chooseAlso(user, doc, approver, alsoIds);
    const brd = await this.signedOffBrd(doc.projectId);
    const blocks = runFsdRuleChecks(fsdContent(doc), brd ? await this.frCodes(brd.id) : [], { kramaDesigns: Object.keys(await this.kramaDesigns(doc.projectId, fsdContent(doc))) }).filter((f) => f.level === "BLOCK");
    if (blocks.length) problem(`Fix the blocking rules first: ${blocks.map((b) => `${b.ruleId} (${b.refs.length})`).join(", ")}`, HttpStatus.CONFLICT, "FSD-BLOCKED");
    const sent = await this.prisma.document.update({ where: { id: documentId }, data: { status: "IN_REVIEW", submittedAt: new Date() } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "fsd.submitted", entityType: "document", entityId: documentId, projectId: doc.projectId, data: { version: doc.version } });
    await this.approvals.submitted(user, sent, approver, also);
    return { submitted: true, approverId: approver, self: approver === user.id };
  }

  async review(user: AuthUser, documentId: string, input: { verdict: "OK" | "CHANGES"; note?: string; role?: FsdReviewRole }) {
    const doc = await this.docForUser(user, documentId);
    if (doc.status !== "IN_REVIEW") throw new ConflictException("Only an FSD in review can be reviewed");
    // A Super Admin may review on behalf of any of the three reviewer roles; others review as their own role.
    const superAdmin = user.roles.includes("SuperAdmin");
    const role = input.role && (superAdmin || user.roles.includes(input.role)) ? input.role : FSD_REVIEW_ROLES.find((r) => user.roles.includes(r));
    if (!role && superAdmin) throw new BadRequestException("Choose which reviewer you are reviewing as");
    if (!role) throw new ForbiddenException("Only the Lead Architect, UI/UX Lead or QA Lead reviews an FSD");
    if (input.verdict === "CHANGES" && !input.note?.trim()) throw new BadRequestException("Say what needs to change");
    await this.prisma.documentReview.create({ data: { tenantId: user.tenantId, documentId, version: doc.version, role, reviewerId: user.id, verdict: input.verdict, note: input.note ?? null } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "fsd.reviewed", entityType: "document", entityId: documentId, projectId: doc.projectId, data: { role, verdict: input.verdict, ...(superAdmin && !user.roles.includes(role) ? { asSuperAdmin: "yes" } : {}) } });
    if (input.verdict === "CHANGES") void this.notify.changesRequested({ actor: user, projectId: doc.projectId, what: "FSD", version: doc.version, note: input.note!, page: "fsd", asRole: role });
    return { role, verdict: input.verdict };
  }

  /**
   * The approver's decision (the chosen BA Lead, the sender for self-approval, or a Super Admin). The three reviews
   * (Lead Architect, UI/UX Lead, QA Lead) are advice shown to the approver; they no longer hold up approval.
   */
  async decide(user: AuthUser, documentId: string, input: { decision: "APPROVE" | "CHANGES"; note?: string }) {
    const doc = await this.docForUser(user, documentId);
    if (doc.status !== "IN_REVIEW") throw new ConflictException("Only an FSD in review can be decided");
    if (input.decision === "CHANGES" && !input.note?.trim()) throw new BadRequestException("Say what needs to change");
    const route = await this.approvals.assertCanDecide(user, doc);
    let reviewsMissing: string[] = [];
    if (input.decision === "APPROVE") {
      const brd = await this.prisma.document.findFirst({ where: { projectId: doc.projectId, type: "BRD", status: { in: ["APPROVED", "CLIENT_SIGNED_OFF"] } } });
      if (!brd) throw new ConflictException("Approve the BRD first; the FSD is approved after the BRD it is built from");
      const reviews = await this.prisma.documentReview.findMany({ where: { documentId, version: doc.version }, orderBy: { createdAt: "desc" } });
      reviewsMissing = FSD_REVIEW_ROLES.filter((r: FsdReviewRole) => reviews.find((x) => x.role === r)?.verdict !== "OK").map((r) => FSD_REVIEW_LABELS[r].split(" (")[0]!);
    }
    const updated = await this.prisma.document.update({
      where: { id: documentId },
      data: input.decision === "APPROVE"
        ? { status: "APPROVED", approvedById: user.id, approvedAt: new Date(), reviewNote: input.note ?? null }
        : { status: "CHANGES_REQUESTED", reviewNote: input.note },
    });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: input.decision === "APPROVE" ? "fsd.approved" : "fsd.changes_requested", entityType: "document", entityId: documentId, projectId: doc.projectId, data: { version: doc.version, note: input.note ?? "", route, ...(reviewsMissing.length ? { approvedWithoutReviewOk: reviewsMissing.join(", ") } : {}) } });
    await this.approvals.decided(user, doc, input.decision, route, input.note);
    if (input.decision === "CHANGES") void this.notify.changesRequested({ actor: user, projectId: doc.projectId, what: "FSD", version: doc.version, note: input.note!, page: "fsd" });
    return updated;
  }

  async recordSignoff(user: AuthUser, documentId: string, input: SignoffInput, evidence?: Express.Multer.File) {
    const doc = await this.docForUser(user, documentId);
    if (doc.status !== "APPROVED") throw new ConflictException("Client sign-off can be recorded only for an approved FSD");
    const brdSigned = await this.prisma.document.findFirst({ where: { projectId: doc.projectId, type: "BRD", status: "CLIENT_SIGNED_OFF" } });
    if (!brdSigned) throw new ConflictException("Record the client's sign-off on the BRD first (they can sign both the same day)");
    let evidenceKey: string | undefined;
    if (evidence) {
      evidenceKey = `${user.tenantId}/${doc.projectId}/signoff/${randomUUID()}-${evidence.originalname.replace(/[^\w.-]/g, "_")}`;
      await this.storage.put(evidenceKey, evidence.buffer, evidence.mimetype);
    }
    const s = await this.prisma.$transaction(async (tx) => {
      const row = await tx.clientSignoff.create({ data: { tenantId: user.tenantId, projectId: doc.projectId, documentId, ...input, evidenceKey, evidenceName: evidence?.originalname, recordedById: user.id } });
      await tx.document.update({ where: { id: documentId }, data: { status: "CLIENT_SIGNED_OFF" } });
      await tx.project.update({ where: { id: doc.projectId }, data: { phase: "DESIGN" } });
      return row;
    });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "fsd.client_signoff_recorded", entityType: "document", entityId: documentId, projectId: doc.projectId, data: { signedBy: input.signedByEmail, evidence: Boolean(evidence) } });
    await this.approvals.clientApproval(user, doc, false, { ...input, evidence: Boolean(evidence) });
    return s;
  }

  // ---------- export ----------

  async export(user: AuthUser, documentId: string, format: FileFormat) {
    const doc = await this.docForUser(user, documentId);
    const project = await this.prisma.project.findUniqueOrThrow({ where: { id: doc.projectId } });
    const c = fsdContent(doc);
    const brd = await this.signedOffBrd(doc.projectId);
    const trace = fsdTraceability(c, brd ? await this.frCodes(brd.id) : []);
    const r: RenderDoc = {
      title: `${project.name} — Functional Specification v${doc.version}`,
      subtitle: `${project.clientName} · ${project.code} · Status: ${doc.status.replace(/_/g, " ").toLowerCase()}`,
      meta: [["Project", `${project.name} (${project.code})`], ["Client", project.clientName], ["Built from", `BRD v${c.brdVersion}`], ["Version", String(doc.version)]],
      sections: [
        { heading: "1. Overview", blocks: [{ kind: "p", text: c.overview }] },
        {
          heading: "2. Roles and permissions",
          blocks: [{ kind: "table", head: ["Function", "Roles"], widths: [40, 60], rows: c.functions.map((f) => [`${f.id} ${f.title}`, f.roles.join(", ") || "—"]) }],
        },
        ...c.functions.map((f, i) => ({
          heading: `${3}.${i + 1} ${f.id} ${f.title}`,
          blocks: [
            { kind: "p" as const, text: `Meets: ${f.brdIds.join(", ") || (f.technical ? "technical function" : "—")}. Trigger: ${f.trigger || "—"}.` },
            { kind: "bullets" as const, items: f.steps.length ? f.steps : ["Steps to be written"] },
            { kind: "p" as const, text: `Outcome: ${f.outcome || "—"}` },
            { kind: "bullets" as const, items: f.exceptions.length ? f.exceptions.map((e) => `Exception: ${e}`) : ["No exception paths recorded"] },
          ],
        })),
        {
          heading: "4. Screens",
          blocks: [{ kind: "table", head: ["ID", "Screen", "Functions", "Design", "Fields"], widths: [10, 26, 16, 24, 24], rows: c.screens.map((s) => [s.id, s.title, s.functionIds.join(", "), s.designLink ?? "—", s.fields.map((f) => `${f.name} (${f.type}${f.mandatory ? ", required" : ""}${f.validationId ? `, ${f.validationId}` : ""})`).join("; ") || "—"]) }],
        },
        {
          heading: "5. Validations and messages",
          blocks: c.validations.length
            ? [{ kind: "table", head: ["ID", "Field", "Rule", "Message"], widths: [12, 18, 30, 40], rows: c.validations.map((v) => [v.id, v.field, v.rule, `${v.messageId}: ${v.message}`]) }]
            : [{ kind: "p", text: "None recorded.", muted: true }],
        },
        {
          heading: "6. Integrations",
          blocks: c.integrations.length
            ? [{ kind: "table", head: ["ID", "System", "Purpose", "Direction", "Fallback"], widths: [10, 20, 30, 12, 28], rows: c.integrations.map((i) => [i.id, i.system, i.purpose, i.direction, i.fallback]) }]
            : [{ kind: "p", text: "None.", muted: true }],
        },
        {
          heading: "7. Non-functional behaviour",
          blocks: c.nonFunctional.length ? [{ kind: "bullets", items: c.nonFunctional.map((n) => `${n.nfrId}: ${n.behaviour}`) }] : [{ kind: "p", text: "None in the BRD.", muted: true }],
        },
        {
          heading: "8. Traceability",
          blocks: [{ kind: "table", head: ["BRD ID", "Functions", "Screens"], widths: [20, 40, 40], rows: trace.map((t) => [t.brdId, t.functions.join(", ") || "—", t.screens.join(", ") || "—"]) }],
        },
      ],
      footer: footerText({ project: project.code, version: `FSD v${doc.version}`, user: user.email }),
    };
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "document.downloaded", entityType: "document", entityId: documentId, projectId: doc.projectId, data: { format, version: doc.version, type: "FSD" } });
    return renderFile(r, `${project.code}_FSD_v${doc.version}`, format);
  }
}
