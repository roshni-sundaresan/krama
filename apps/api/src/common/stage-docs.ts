import { stageGuardrailCheck } from "@krama/shared";
import { NotifyService } from "../notify/notify.module.js";
import { ApprovalsService } from "../approvals/approvals.module.js";
import { ConflictException, HttpStatus, Injectable, NotFoundException } from "@nestjs/common";
import type { Document as Doc, DocumentType, Phase, Prisma } from "@prisma/client";
import { isApprovalDocType, pagesInScope, PROJECT_TYPE_LABELS, type FsdContent, type FsdFinding, type ProjectPage, type ProjectType, type SignoffInput } from "@krama/shared";
import { PrismaService } from "../prisma/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { ProjectsService } from "../projects/projects.service.js";
import { problem } from "./errors.js";
import type { AuthUser } from "./auth-user.js";

export const EDITABLE = new Set(["DRAFT", "CHANGES_REQUESTED"]);
const pad = (n: number) => String(n).padStart(3, "0");
export const nextId = (prefix: string, ids: string[]) => `${prefix}-${pad(Math.max(0, ...ids.map((i) => Number(i.split("-").pop()) || 0)) + 1)}`;
const lower = (s: string) => s.toLowerCase().replace(/_/g, " ");

/**
 * Shared lifecycle for the documents that follow the FSD (UI/UX design, API specification, test cases):
 * draft -> edit -> rule checks -> submit -> one approver decides -> (optional) client sign-off.
 */
@Injectable()
export class StageDocs {
  constructor(
    readonly prisma: PrismaService,
    readonly audit: AuditService,
    readonly projects: ProjectsService,
    private readonly notify: NotifyService,
    private readonly approvals: ApprovalsService,
  ) {}

  latest(projectId: string, type: DocumentType) {
    return this.prisma.document.findFirst({ where: { projectId, type }, orderBy: { version: "desc" } });
  }

  versions(projectId: string, type: DocumentType) {
    return this.prisma.document.findMany({ where: { projectId, type }, orderBy: { version: "desc" }, select: { id: true, version: true, status: true, createdAt: true } });
  }

  /** The FSD every later phase is built from. */
  signedOffFsd(projectId: string) {
    return this.prisma.document.findFirst({ where: { projectId, type: "FSD", status: "CLIENT_SIGNED_OFF" }, orderBy: { version: "desc" } });
  }

  /** Latest approved (or signed-off) version of a document type. */
  approved(projectId: string, type: DocumentType) {
    return this.prisma.document.findFirst({ where: { projectId, type, status: { in: ["APPROVED", "CLIENT_SIGNED_OFF"] } }, orderBy: { version: "desc" } });
  }

  async frCodes(projectId: string): Promise<string[]> {
    const brd = await this.prisma.document.findFirst({ where: { projectId, type: "BRD", status: "CLIENT_SIGNED_OFF" }, orderBy: { version: "desc" } });
    if (!brd) return [];
    return (await this.prisma.requirement.findMany({ where: { documentId: brd.id, type: "FUNCTIONAL" }, orderBy: { code: "asc" }, select: { code: true } })).map((r) => r.code);
  }

  fsdContent(doc: Doc): FsdContent {
    return doc.content as unknown as FsdContent;
  }

  async docForUser(user: AuthUser, documentId: string, type: DocumentType, label: string) {
    const doc = await this.prisma.document.findFirst({ where: { id: documentId, tenantId: user.tenantId, type } });
    if (!doc) throw new NotFoundException(`${label} not found`);
    await this.projects.getOrThrow(user, doc.projectId);
    return doc;
  }

  assertEditable(doc: Doc, label: string) {
    if (!EDITABLE.has(doc.status)) throw new ConflictException(`${label} v${doc.version} is ${lower(doc.status)} and cannot be edited`);
  }

  async save(user: AuthUser, doc: Doc, content: unknown, action: string, data: Record<string, string | number>) {
    await this.prisma.document.update({ where: { id: doc.id }, data: { content: content as Prisma.InputJsonValue } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action, entityType: "document", entityId: doc.id, projectId: doc.projectId, data });
    return { ok: true };
  }

  /** New version from a generator; an editable previous version is superseded. */
  /** Throws when a new version cannot start now. Checked before any model call so no tokens are spent for nothing. */
  async assertCanCreate(projectId: string, type: DocumentType, label: string, opts: { reviseApproved?: boolean } = {}) {
    const prev = await this.latest(projectId, type);
    const locked = opts.reviseApproved ? ["IN_REVIEW"] : ["IN_REVIEW", "APPROVED", "CLIENT_SIGNED_OFF"];
    if (prev && locked.includes(prev.status))
      throw new ConflictException(`${label} v${prev.version} is ${lower(prev.status)}; a new version cannot start now`);
    return prev;
  }

  /** Records the guardrail check that runs on every generated version (DES-Gxx, API-Gxx, TST-Gxx). */
  async recordCheck(documentId: string, findings: { ruleId: string; level: "BLOCK" | "WARN"; title: string; refs: string[] }[]) {
    const check = stageGuardrailCheck(findings);
    const doc = await this.prisma.document.findUniqueOrThrow({ where: { id: documentId }, select: { generation: true } });
    await this.prisma.document.update({ where: { id: documentId }, data: { generation: { ...((doc.generation ?? {}) as Record<string, unknown>), guardrailCheck: check } as unknown as Prisma.InputJsonValue } });
    return check;
  }

  async create(user: AuthUser, projectId: string, type: DocumentType, label: string, content: unknown, generation: Record<string, unknown>, phase: Phase | null, action: string, opts: { reviseApproved?: boolean } = {}) {
    const prev = await this.assertCanCreate(projectId, type, label, opts);
    const version = (prev?.version ?? 0) + 1;
    const doc = await this.prisma.$transaction(async (tx) => {
      // An approved version stays in force (rounds keep using it) until its revision is approved.
      if (prev && EDITABLE.has(prev.status)) await tx.document.update({ where: { id: prev.id }, data: { status: "SUPERSEDED" } });
      const d = await tx.document.create({
        data: { tenantId: user.tenantId, projectId, type, version, status: "DRAFT", createdById: user.id, content: content as Prisma.InputJsonValue, generation: { ...generation, generatedAt: new Date().toISOString(), startedBy: user.id } as Prisma.InputJsonValue },
      });
      if (phase) await tx.project.update({ where: { id: projectId }, data: { phase } });
      return d;
    });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action, entityType: "document", entityId: doc.id, projectId, data: { version } });
    return { documentId: doc.id, version };
  }

  /** Send for approval. For the UI/UX design the sender chooses the UI/UX Lead who approves it (spec 11). */
  async submit(user: AuthUser, doc: Doc, label: string, findings: FsdFinding[], code: string, action: string, approverId?: string, alsoIds?: string[]) {
    this.assertEditable(doc, label);
    const approver = isApprovalDocType(doc.type) ? await this.approvals.chooseApprover(user, doc, approverId) : null;
    const also = approver ? await this.approvals.chooseAlso(user, doc, approver, alsoIds) : [];
    const blocks = findings.filter((f) => f.level === "BLOCK");
    if (blocks.length) problem(`Fix the blocking rules first: ${blocks.map((b) => `${b.ruleId} (${b.refs.length})`).join(", ")}`, HttpStatus.CONFLICT, code);
    const sent = await this.prisma.document.update({ where: { id: doc.id }, data: { status: "IN_REVIEW", submittedAt: new Date() } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action, entityType: "document", entityId: doc.id, projectId: doc.projectId, data: { version: doc.version } });
    await this.approvals.submitted(user, sent, approver, also);
    return { submitted: true, approverId: approver };
  }

  async decide(user: AuthUser, doc: Doc, label: string, input: { decision: "APPROVE" | "CHANGES"; note?: string }, actionPrefix: string) {
    if (doc.status !== "IN_REVIEW") throw new ConflictException(`Only a ${label} in review can be decided`);
    if (input.decision === "CHANGES" && !input.note?.trim()) problem("Say what needs to change", HttpStatus.BAD_REQUEST, "NOTE-REQUIRED");
    const route = await this.approvals.assertCanDecide(user, doc);
    if (input.decision === "APPROVE")
      await this.prisma.document.updateMany({ where: { projectId: doc.projectId, type: doc.type, id: { not: doc.id }, status: { in: ["APPROVED", "CLIENT_SIGNED_OFF"] } }, data: { status: "SUPERSEDED" } });
    const updated = await this.prisma.document.update({
      where: { id: doc.id },
      data: input.decision === "APPROVE"
        ? { status: "APPROVED", approvedById: user.id, approvedAt: new Date(), reviewNote: input.note ?? null }
        : { status: "CHANGES_REQUESTED", reviewNote: input.note },
    });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: `${actionPrefix}.${input.decision === "APPROVE" ? "approved" : "changes_requested"}`, entityType: "document", entityId: doc.id, projectId: doc.projectId, data: { version: doc.version, note: input.note ?? "", route } });
    await this.approvals.decided(user, doc, input.decision, route, input.note);
    if (input.decision === "CHANGES") {
      const page = ({ BRAND_BRIEF: "brand-brief", UIUX_DESIGN: "design", API_SPEC: "api-spec", TEST_CASES: "test-cases" } as Record<string, string>)[doc.type] ?? "";
      void this.notify.changesRequested({ actor: user, projectId: doc.projectId, what: label, version: doc.version, note: input.note!, page });
    }
    return updated;
  }

  async recordSignoff(user: AuthUser, doc: Doc, label: string, input: SignoffInput, action: string) {
    if (doc.status !== "APPROVED") throw new ConflictException(`Client sign-off can be recorded only for an approved ${label}`);
    const s = await this.prisma.$transaction(async (tx) => {
      const row = await tx.clientSignoff.create({ data: { tenantId: user.tenantId, projectId: doc.projectId, documentId: doc.id, ...input, recordedById: user.id } });
      await tx.document.update({ where: { id: doc.id }, data: { status: "CLIENT_SIGNED_OFF" } });
      return row;
    });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action, entityType: "document", entityId: doc.id, projectId: doc.projectId, data: { signedBy: input.signedByEmail } });
    await this.approvals.clientApproval(user, doc, false, input);
    return s;
  }

  /**
   * The first step of every project type needs the intake documents (IN-G04: at least one uploaded or
   * imported document; IN-G01: personal data masked), as BRD drafting already does.
   */
  async intakeReady(projectId: string) {
    const items = await this.prisma.sourceItem.findMany({ where: { projectId }, select: { personalData: true, maskingConfirmedAt: true } });
    return items.length > 0 && items.every((i) => !i.personalData || !!i.maskingConfirmedAt);
  }

  async assertIntakeReady(projectId: string) {
    const items = await this.prisma.sourceItem.findMany({ where: { projectId }, select: { personalData: true, maskingConfirmedAt: true } });
    if (!items.length) problem("Upload the client's documents in the intake pack first (IN-G04)", HttpStatus.CONFLICT, "IN-G04");
    const unmasked = items.filter((i) => i.personalData && !i.maskingConfirmedAt).length;
    if (unmasked) problem(`Review the personal-data masking of ${unmasked} intake document${unmasked === 1 ? "" : "s"} first (IN-G01)`, HttpStatus.CONFLICT, "IN-G01");
  }

  signoffOf(documentId: string) {
    return this.prisma.clientSignoff.findFirst({ where: { documentId, withdrawnAt: null }, orderBy: { createdAt: "desc" } });
  }

  async userName(id: string | null | undefined) {
    if (!id) return null;
    return (await this.prisma.user.findUnique({ where: { id }, select: { name: true } }))?.name ?? null;
  }
}

/** Refuses work on a phase that is not part of the project's type (for example the FSD on a testing-only project). */
export function assertInScope(project: { projectType?: string | null; brandFlow?: string | null }, page: ProjectPage, label: string) {
  if (!pagesInScope(project).includes(page))
    throw new ConflictException(`${label} is not part of this project (${PROJECT_TYPE_LABELS[(project.projectType ?? "STANDARD") as ProjectType]})`);
}
