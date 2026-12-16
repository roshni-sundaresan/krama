import { BadRequestException, Body, Controller, ForbiddenException, Get, Global, HttpCode, Injectable, Module, NotFoundException, Param, Patch, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import type { ApprovalAction, Document as Doc, Prisma } from "@prisma/client";
import { z } from "zod";
import {
  APPROVAL_DOC_LABEL,
  APPROVAL_DOC_PAGE,
  APPROVAL_DOC_TYPES,
  APPROVER_ROLE,
  approvalRoute,
  approvalStatusLabel,
  can,
  isApprovalDocType,
  isSuperAdmin,
  ROLE_LABELS,
  type ApprovalDocType,
  type ApprovalRoute,
} from "@krama/shared";
import { PrismaService } from "../prisma/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { NotifyService } from "../notify/notify.module.js";
import { ProjectsService } from "../projects/projects.service.js";
import { ProjectsModule } from "../projects/projects.module.js";
import { CurrentUser, RequirePermission, type AuthUser } from "../common/auth-user.js";
import { ZodPipe } from "../common/zod.pipe.js";

const docLabel = (d: Pick<Doc, "type" | "version">) => `${APPROVAL_DOC_LABEL[d.type as ApprovalDocType] ?? d.type} v${d.version}`;

/**
 * The approval workflow for the BRD, FSD and UI/UX design (spec 11): the person sending a document chooses its
 * approver; only that approver decides (a BA Lead may choose themselves: self-approval), unless a Super Admin steps
 * in, which the organisation can switch off. Every step is written to an append-only history and emailed.
 * The document services keep their own gates (Deep Audit, rule checks) and call this service around them.
 */
@Injectable()
export class ApprovalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly projects: ProjectsService,
  ) {}

  async superAdminCanApprove(tenantId: string) {
    const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { superAdminCanApprove: true } });
    return t?.superAdminCanApprove ?? true;
  }

  /** People who may approve this kind of document: active users with the approver role, project members first. */
  async candidates(user: AuthUser, projectId: string, type: ApprovalDocType) {
    const role = APPROVER_ROLE[type];
    // A Super Admin can be chosen too when the organisation lets Super Admins approve.
    const withSuper = await this.superAdminCanApprove(user.tenantId);
    const [people, members] = await Promise.all([
      this.prisma.user.findMany({ where: { tenantId: user.tenantId, active: true, roles: { hasSome: withSuper ? [role, "SuperAdmin"] : [role] } }, select: { id: true, name: true, email: true, roles: true }, orderBy: { name: "asc" } }),
      this.prisma.projectMember.findMany({ where: { projectId }, select: { userId: true } }),
    ]);
    const onProject = new Set(members.map((m) => m.userId));
    return people
      .map(({ roles, ...p }) => ({ ...p, onProject: onProject.has(p.id), isMe: p.id === user.id, isSuperAdmin: roles.includes("SuperAdmin") && !roles.includes(role) }))
      .sort((a, b) => Number(b.onProject) - Number(a.onProject) || a.name.localeCompare(b.name));
  }

  /** Checks the chosen approver before a document is sent. With no choice and exactly one possible approver, that one is used. */
  async chooseApprover(user: AuthUser, doc: Doc, approverId?: string | null) {
    const type = doc.type;
    if (!isApprovalDocType(type)) return null;
    const list = await this.candidates(user, doc.projectId, type);
    if (!list.length) throw new BadRequestException(`There is no ${ROLE_LABELS[APPROVER_ROLE[type]]} in Krama to approve the ${APPROVAL_DOC_LABEL[type]}. Ask a Super Admin to add one.`);
    const id = approverId || (list.length === 1 ? list[0]!.id : null);
    if (!id) throw new BadRequestException(`Choose the ${ROLE_LABELS[APPROVER_ROLE[type]]} who approves the ${APPROVAL_DOC_LABEL[type]}`);
    if (!list.some((c) => c.id === id)) throw new BadRequestException(`That person is not a ${ROLE_LABELS[APPROVER_ROLE[type]]}, so they cannot approve the ${APPROVAL_DOC_LABEL[type]}`);
    return id;
  }

  private async event(user: AuthUser, doc: Doc, action: ApprovalAction, extra: { approverId?: string | null; route?: ApprovalRoute; note?: string | null; data?: Record<string, unknown> } = {}) {
    await this.prisma.approvalEvent.create({
      data: {
        tenantId: doc.tenantId, projectId: doc.projectId, documentId: doc.id, docType: doc.type, version: doc.version, action, actorId: user.id,
        approverId: extra.approverId ?? null, route: extra.route ?? null, note: extra.note?.trim() || null, data: (extra.data ?? {}) as Prisma.InputJsonValue,
      },
    });
  }

  /** The chosen approver must be able to open the project: they are tagged to it if they are not already. */
  private async ensureOnProject(actor: AuthUser, doc: Doc, userId: string) {
    const found = await this.prisma.projectMember.findUnique({ where: { projectId_userId: { projectId: doc.projectId, userId } } });
    if (found) return;
    await this.prisma.projectMember.create({ data: { tenantId: doc.tenantId, projectId: doc.projectId, userId, addedById: actor.id } });
    await this.audit.record({ tenantId: doc.tenantId, actorId: actor.id, action: "project.member_added", entityType: "project", entityId: doc.projectId, projectId: doc.projectId, data: { userId, reason: `approver of ${docLabel(doc)}` } });
  }

  private async names(ids: (string | null | undefined)[]) {
    const list = [...new Set(ids.filter((x): x is string => !!x))];
    const rows = list.length ? await this.prisma.user.findMany({ where: { id: { in: list } }, select: { id: true, name: true, email: true } }) : [];
    return new Map(rows.map((u) => [u.id, u]));
  }

  /** Checks the backup approvers: each must be an approver for this document type; duplicates and the main approver are dropped. */
  async chooseAlso(user: AuthUser, doc: Doc, primary: string | null, ids?: string[] | null) {
    const wanted = [...new Set((ids ?? []).filter((x) => x && x !== primary))];
    if (!wanted.length || !isApprovalDocType(doc.type)) return [];
    if (wanted.length > 5) throw new BadRequestException("Send to at most 5 backup approvers");
    const list = await this.candidates(user, doc.projectId, doc.type);
    const bad = wanted.find((id) => !list.some((c) => c.id === id));
    if (bad) throw new BadRequestException(`That person is not a ${ROLE_LABELS[APPROVER_ROLE[doc.type]]}, so they cannot approve the ${APPROVAL_DOC_LABEL[doc.type]}`);
    return wanted;
  }

  /** Called by the document service once it has moved the document to "in review" (pending approval). */
  async submitted(user: AuthUser, doc: Doc, approverId: string | null, also: string[] = []) {
    if (!approverId || !isApprovalDocType(doc.type)) return;
    // A resubmission answers rework asked on this deliverable (this version or the one it replaced).
    const lastRework = await this.prisma.approvalEvent.findFirst({ where: { projectId: doc.projectId, docType: doc.type, action: { in: ["REWORK_REQUESTED", "APPROVED", "SUBMITTED", "RESUBMITTED"] } }, orderBy: { createdAt: "desc" } });
    const action: ApprovalAction = lastRework?.action === "REWORK_REQUESTED" ? "RESUBMITTED" : "SUBMITTED";
    await this.prisma.document.update({ where: { id: doc.id }, data: { submittedById: user.id, approverId, alsoApproverIds: also } });
    await this.ensureOnProject(user, doc, approverId);
    for (const x of also) await this.ensureOnProject(user, doc, x);
    await this.event(user, doc, action, { approverId, data: also.length ? { also } : {} });
    await this.audit.record({ tenantId: doc.tenantId, actorId: user.id, action: `approval.${action.toLowerCase()}`, entityType: "document", entityId: doc.id, projectId: doc.projectId, data: { type: doc.type, version: doc.version, approverId, self: approverId === user.id ? "yes" : "no" } });
    const tell = [approverId, ...also].filter((x) => x !== user.id);
    if (!tell.length) return; // self-approval: nobody else to tell
    const people = await this.names([doc.createdById]);
    const creator = people.get(doc.createdById);
    const label = docLabel(doc);
    void this.notify.approvalNotice({
      actor: user, projectId: doc.projectId, toUserIds: tell, event: "approval_requested",
      subject: () => `${action === "RESUBMITTED" ? "resubmitted" : "approval requested"}: ${label}`,
      paragraphs: (p) => [
        `${user.name} (${user.email}) has ${action === "RESUBMITTED" ? "resubmitted" : "sent"} ${label} of ${p.name} (${p.code}, ${p.clientName}) for your approval.`,
        `Created by ${creator ? `${creator.name} (${creator.email})` : "Krama"}.`,
        ...(also.length ? [`It was sent to ${also.length + 1} approvers. Whichever of them is available first can decide; once it is decided, the others need do nothing.`] : []),
        `Action needed: review the ${APPROVAL_DOC_LABEL[doc.type as ApprovalDocType]}, then approve it or request rework with your comments.`,
      ],
    });
  }

  /**
   * Who may decide on a document in review, and by which route. The assigned approver always may (SELF when they
   * also sent it); a Super Admin may step in when the organisation allows it; documents sent before approvers were
   * chosen can be decided by anyone with the approver role.
   */
  async assertCanDecide(user: AuthUser, doc: Doc): Promise<ApprovalRoute> {
    if (!isApprovalDocType(doc.type)) return "LEAD";
    const role = APPROVER_ROLE[doc.type];
    const superAdmin = isSuperAdmin(user.roles);
    const assigned = doc.approverId === user.id || doc.alsoApproverIds.includes(user.id);
    const legacy = !doc.approverId && user.roles.includes(role);
    if (!assigned && !legacy) {
      if (superAdmin && (await this.superAdminCanApprove(user.tenantId))) return "SUPER_ADMIN";
      const waitingOn = await this.names([doc.approverId, ...doc.alsoApproverIds]);
      const who = { name: [doc.approverId, ...doc.alsoApproverIds].map((i) => waitingOn.get(i ?? "")?.name).filter(Boolean).join(" or ") };
      throw new ForbiddenException(
        superAdmin
          ? "Super Admin approval is switched off for this organisation (Access → Approval settings)."
          : `${docLabel(doc)} is waiting for ${who.name || "its assigned approver"}. Only they or a Super Admin can decide; they can also hand it to another approver.`,
      );
    }
    return approvalRoute({ deciderId: user.id, submittedById: doc.submittedById, approverId: assigned ? user.id : doc.approverId, deciderIsSuperAdmin: superAdmin, deciderHasApproverRole: user.roles.includes(role) });
  }

  /** Called by the document service after the decision is saved. */
  async decided(user: AuthUser, doc: Doc, decision: "APPROVE" | "CHANGES", route: ApprovalRoute, note?: string | null) {
    if (!isApprovalDocType(doc.type)) return;
    const action: ApprovalAction = decision === "APPROVE" ? "APPROVED" : "REWORK_REQUESTED";
    await this.event(user, doc, action, { approverId: doc.approverId, route, note });
    await this.audit.record({ tenantId: doc.tenantId, actorId: user.id, action: `approval.${action.toLowerCase()}`, entityType: "document", entityId: doc.id, projectId: doc.projectId, data: { type: doc.type, version: doc.version, route } });
    const label = docLabel(doc);
    const how = route === "SELF" ? " (self-approval)" : route === "SUPER_ADMIN" ? " as Super Admin" : "";
    if (decision === "APPROVE") {
      void this.notify.approvalNotice({
        actor: user, projectId: doc.projectId, toUserIds: [doc.createdById, doc.submittedById].filter((x) => x !== user.id), event: "approved",
        subject: () => `${label} approved`,
        paragraphs: (p) => [
          `${user.name} approved ${label} of ${p.name} (${p.code})${how}.`,
          ...(note?.trim() ? [`Comments: ${note.trim()}`] : []),
          doc.type === "TEST_CASES"
            ? "Next: start the testing rounds from the Testing tracker."
            : doc.type === "UIUX_DESIGN"
            ? "Next: client review or sign-off of the design, where the project needs it."
            : "Next: get the client's approval and ask the BA Lead to record it in Krama. Internal approval does not count as client approval.",
        ],
      });
    }
    // Rework requests are emailed to the whole project team by the document service (creator and BA included).
  }

  /** A document in review is handed to another approver: by its approver (delegation) or by a Super Admin. */
  async reassign(user: AuthUser, documentId: string, approverId: string, note?: string) {
    const doc = await this.prisma.document.findFirst({ where: { id: documentId, tenantId: user.tenantId } });
    if (!doc || !isApprovalDocType(doc.type)) throw new NotFoundException("Document not found");
    await this.projects.getOrThrow(user, doc.projectId);
    if (doc.status !== "IN_REVIEW") throw new BadRequestException(`${docLabel(doc)} is not waiting for approval`);
    const superAdmin = isSuperAdmin(user.roles) && (await this.superAdminCanApprove(user.tenantId));
    const isApprover = doc.approverId === user.id || doc.alsoApproverIds.includes(user.id) || (!doc.approverId && user.roles.includes(APPROVER_ROLE[doc.type]));
    if (!isApprover && !superAdmin) throw new ForbiddenException("Only the assigned approver or a Super Admin can change the approver");
    const target = await this.chooseApprover(user, doc, approverId);
    if (!target) throw new BadRequestException("Choose the new approver");
    if (target === doc.approverId) throw new BadRequestException("That person is already the approver");
    await this.prisma.document.update({ where: { id: doc.id }, data: { approverId: target, alsoApproverIds: doc.alsoApproverIds.filter((x) => x !== target) } });
    await this.ensureOnProject(user, doc, target);
    await this.event(user, doc, "REASSIGNED", { approverId: target, note, data: { from: doc.approverId, by: isApprover ? "approver" : "superAdmin" } });
    await this.audit.record({ tenantId: doc.tenantId, actorId: user.id, action: "approval.reassigned", entityType: "document", entityId: doc.id, projectId: doc.projectId, data: { from: doc.approverId, to: target } });
    const label = docLabel(doc);
    void this.notify.approvalNotice({
      actor: user, projectId: doc.projectId, toUserIds: [target], event: "approval_requested",
      subject: () => `approval handed to you: ${label}`,
      paragraphs: (p) => [
        `${user.name} has asked you to approve ${label} of ${p.name} (${p.code}, ${p.clientName}) in their place.`,
        ...(note?.trim() ? [`Note: ${note.trim()}`] : []),
        `Action needed: review the ${APPROVAL_DOC_LABEL[doc.type as ApprovalDocType]}, then approve it or request rework.`,
      ],
    });
    return { approverId: target };
  }

  /** Called when the client's approval (received outside Krama) is recorded, or withdrawn. */
  async clientApproval(user: AuthUser, doc: Doc, withdrawn: boolean, details: { signedByName?: string; signedByEmail?: string; signedOn?: string; note?: string | null; evidence?: boolean }) {
    if (!isApprovalDocType(doc.type)) return;
    await this.event(user, doc, withdrawn ? "CLIENT_APPROVAL_WITHDRAWN" : "CLIENT_APPROVED", { note: details.note, data: { signedByName: details.signedByName, signedByEmail: details.signedByEmail, signedOn: details.signedOn, evidence: details.evidence ?? false } });
    if (withdrawn) return;
    const label = docLabel(doc);
    void this.notify.approvalNotice({
      actor: user, projectId: doc.projectId, toUserIds: [doc.createdById, doc.submittedById].filter((x) => x !== user.id), event: "client_approved",
      subject: () => `client approval recorded: ${label}`,
      paragraphs: (p) => [
        `${user.name} recorded the client's approval of ${label} for ${p.name} (${p.code}): signed by ${details.signedByName ?? "the client"}${details.signedOn ? ` on ${details.signedOn}` : ""}.`,
        doc.type === "FSD" ? "UI/UX design can now start." : doc.type === "BRD" ? "The FSD can now be completed and sent for approval." : "The design is approved by the client.",
      ],
    });
  }

  /** The approval state of one project: each deliverable, its approver, what is pending, and the full history. */
  async projectStatus(user: AuthUser, projectId: string) {
    const project = await this.projects.getOrThrow(user, projectId);
    const superAdminRoute = isSuperAdmin(user.roles) && (await this.superAdminCanApprove(user.tenantId));
    const [docs, events, signoffs] = await Promise.all([
      this.prisma.document.findMany({ where: { projectId, type: { in: [...APPROVAL_DOC_TYPES] } }, orderBy: { version: "desc" } }),
      this.prisma.approvalEvent.findMany({ where: { projectId }, orderBy: { createdAt: "desc" } }),
      this.prisma.clientSignoff.findMany({ where: { projectId, withdrawnAt: null }, orderBy: { createdAt: "desc" } }),
    ]);
    const people = await this.names([...docs.flatMap((d) => [d.approverId, ...d.alsoApproverIds, d.submittedById, d.createdById, d.approvedById]), ...events.flatMap((e) => [e.actorId, e.approverId])]);
    const who = (id: string | null) => (id ? (people.get(id) ?? { id, name: "Unknown", email: "" }) : null);
    const items = await Promise.all(APPROVAL_DOC_TYPES.map(async (type) => {
      const all = docs.filter((d) => d.type === type);
      // The version that matters: the newest one that is not being written or superseded.
      const doc = all.find((d) => d.status !== "SUPERSEDED" && d.status !== "DRAFTING") ?? all[0] ?? null;
      const role = APPROVER_ROLE[type];
      const assigned = !!doc && (doc.approverId === user.id || doc.alsoApproverIds.includes(user.id));
      const legacyRole = !!doc && !doc.approverId && user.roles.includes(role);
      const inReview = doc?.status === "IN_REVIEW";
      const canDecide = inReview && (assigned || legacyRole || superAdminRoute);
      const signoff = doc ? signoffs.find((s) => s.documentId === doc.id) ?? null : null;
      const editPerm = type === "UIUX_DESIGN" ? "design.edit" : type === "FSD" ? "fsd.draft" : type === "TEST_CASES" ? "tests.edit" : "brd.submit";
      return {
        type,
        label: APPROVAL_DOC_LABEL[type],
        page: APPROVAL_DOC_PAGE[type],
        approverRole: ROLE_LABELS[role],
        document: doc && {
          id: doc.id, version: doc.version, status: doc.status, statusLabel: approvalStatusLabel(type, doc.status),
          createdBy: who(doc.createdById), submittedBy: who(doc.submittedById), approver: who(doc.approverId), alsoApprovers: doc.alsoApproverIds.map((i) => who(i)).filter((x) => x), approvedBy: who(doc.approvedById),
          submittedAt: doc.submittedAt, approvedAt: doc.approvedAt, reviewNote: doc.reviewNote,
        },
        signoff: signoff && { signedByName: signoff.signedByName, signedByEmail: signoff.signedByEmail, signedOn: signoff.signedOn, note: signoff.note, evidenceName: signoff.evidenceName, recordedAt: signoff.createdAt },
        can: {
          submit: !!doc && ["DRAFT", "CHANGES_REQUESTED"].includes(doc.status) && can(user.roles, editPerm),
          decide: canDecide,
          decideAs: canDecide ? (assigned || legacyRole ? (doc!.submittedById === user.id ? "SELF" : "LEAD") : "SUPER_ADMIN") : null,
          reassign: inReview && (assigned || legacyRole || superAdminRoute),
          recordClient: type !== "TEST_CASES" && !!doc && doc.status === "APPROVED" && (type === "UIUX_DESIGN" ? can(user.roles, "signoff.record") : can(user.roles, "client.approve")),
        },
        candidates: await this.candidates(user, projectId, type),
        history: events.filter((e) => e.docType === type).map((e) => ({ id: e.id, action: e.action, version: e.version, actor: who(e.actorId), approver: who(e.approverId), route: e.route, note: e.note, data: e.data, at: e.createdAt })),
      };
    }));
    return { project: { id: project.id, name: project.name, code: project.code, clientName: project.clientName }, superAdminRoute, items };
  }

  /** Everything waiting on this person across their projects: approvals assigned to them (or open to a Super Admin), client approvals to record, rework on what they sent. */
  async pending(user: AuthUser) {
    const role = new Set(user.roles);
    const superAdminRoute = isSuperAdmin(user.roles) && (await this.superAdminCanApprove(user.tenantId));
    const visible = this.projects.visibleWhere(user);
    const types = [...APPROVAL_DOC_TYPES];
    const legacyTypes = types.filter((t) => role.has(APPROVER_ROLE[t]));
    const [toApprove, toRecord, rework] = await Promise.all([
      this.prisma.document.findMany({
        where: { tenantId: user.tenantId, status: "IN_REVIEW", type: { in: types }, project: { deletedAt: null },
          OR: [{ approverId: user.id }, { alsoApproverIds: { has: user.id } }, ...(legacyTypes.length ? [{ approverId: null, type: { in: legacyTypes }, project: visible }] : []), ...(superAdminRoute ? [{}] : [])] },
        orderBy: { submittedAt: "asc" }, include: { project: { select: { id: true, name: true, code: true } } },
      }),
      this.prisma.document.findMany({
        where: { tenantId: user.tenantId, status: "APPROVED", project: { ...visible, deletedAt: null },
          type: { in: [...(can(user.roles, "client.approve") ? (["BRD", "FSD"] as const) : []), ...(can(user.roles, "signoff.record") ? (["UIUX_DESIGN"] as const) : [])] } },
        orderBy: { approvedAt: "asc" }, include: { project: { select: { id: true, name: true, code: true } } },
      }),
      this.prisma.document.findMany({
        where: { tenantId: user.tenantId, status: "CHANGES_REQUESTED", type: { in: types }, project: { deletedAt: null }, OR: [{ submittedById: user.id }, { createdById: user.id }] },
        orderBy: { updatedAt: "desc" }, include: { project: { select: { id: true, name: true, code: true } } },
      }),
    ]);
    const people = await this.names([...toApprove, ...toRecord, ...rework].flatMap((d) => [d.submittedById, d.approverId, ...d.alsoApproverIds, d.createdById]));
    const row = (d: (typeof toApprove)[number], kind: "approve" | "client" | "rework") => ({
      kind, id: d.id, type: d.type, label: docLabel(d), statusLabel: approvalStatusLabel(d.type, d.status), project: d.project,
      submittedBy: d.submittedById ? people.get(d.submittedById)?.name ?? null : null,
      approver: d.approverId ? [d.approverId, ...d.alsoApproverIds].map((i) => people.get(i)?.name).filter(Boolean).join(" or ") || null : null,
      assignedToMe: d.approverId === user.id || d.alsoApproverIds.includes(user.id),
      self: d.approverId === user.id && d.submittedById === user.id,
      since: d.submittedAt ?? d.approvedAt ?? d.updatedAt,
      note: d.reviewNote,
    });
    return {
      superAdminRoute,
      approve: toApprove.map((d) => row(d, "approve")),
      client: toRecord.map((d) => row(d, "client")),
      rework: rework.map((d) => row(d, "rework")),
    };
  }

  async settings(user: AuthUser) {
    return { superAdminCanApprove: await this.superAdminCanApprove(user.tenantId) };
  }

  async saveSettings(user: AuthUser, input: { superAdminCanApprove: boolean }) {
    await this.prisma.tenant.update({ where: { id: user.tenantId }, data: { superAdminCanApprove: input.superAdminCanApprove } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "approval.settings_saved", entityType: "tenant", entityId: user.tenantId, data: input });
    return this.settings(user);
  }
}

const ReassignSchema = z.object({ approverId: z.string().min(1, "Choose the new approver"), note: z.string().trim().max(2000).optional() });
const SettingsSchema = z.object({ superAdminCanApprove: z.boolean() });

@ApiTags("approvals")
@ApiBearerAuth()
@Controller()
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get("approvals/pending")
  pending(@CurrentUser() user: AuthUser) {
    return this.approvals.pending(user);
  }

  @Get("approvals/settings")
  settings(@CurrentUser() user: AuthUser) {
    return this.approvals.settings(user);
  }

  @Patch("approvals/settings")
  @RequirePermission("users.manage")
  saveSettings(@CurrentUser() user: AuthUser, @Body(new ZodPipe(SettingsSchema)) body: z.infer<typeof SettingsSchema>) {
    return this.approvals.saveSettings(user, body);
  }

  @Get("projects/:projectId/approvals")
  project(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string) {
    return this.approvals.projectStatus(user, projectId);
  }

  @Post("documents/:id/approver")
  @HttpCode(200)
  reassign(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body(new ZodPipe(ReassignSchema)) body: z.infer<typeof ReassignSchema>) {
    return this.approvals.reassign(user, id, body.approverId, body.note);
  }
}

@Global()
@Module({ imports: [ProjectsModule], controllers: [ApprovalsController], providers: [ApprovalsService], exports: [ApprovalsService] })
export class ApprovalsModule {}
