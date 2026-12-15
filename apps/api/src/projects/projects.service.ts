import { ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma, Project } from "@prisma/client";
import { can, developmentGate, gateDocumentNames, FSD_REVIEW_ROLES, hasEntityType, isSuperAdmin, type Role, pagesInScope, PHASE_LABELS, type CreateProjectInput, type Phase } from "@krama/shared";
import { PrismaService } from "../prisma/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import type { AuthUser } from "../common/auth-user.js";

export type StepState = "done" | "active" | "waiting" | "locked" | "later";
export interface PipelineStep {
  phase: Phase;
  label: string;
  state: StepState;
  status: string;
}

type ProjectWithState = Project & {
  documents: { type: string; status: string; version: number }[];
  signoffs: { withdrawnAt: Date | null; document?: { type: string } | null }[];
  packs: { status: string; version: number }[];
  sourceItems: { personalData: boolean; maskingConfirmedAt: Date | null }[];
};

const latest = <T extends { version: number }>(xs: T[]) => xs.reduce<T | undefined>((a, b) => (!a || b.version > a.version ? b : a), undefined);

/** The page a phase lives on, for "continue" links; falls back to intake when the phase is not in scope. */
export function pageForPhase(phase: Phase, p: { projectType?: string | null; brandFlow?: string | null }): string {
  const map: Record<Phase, string> = { INTAKE: "intake", BRD: "brd", CLIENT_SIGNOFF: "audit", FSD: "fsd", DESIGN: "design", API_SPEC: "api-spec", STACK: "stack", DEVELOPMENT: "development", TESTING: "testing" };
  const scope = pagesInScope(p) as string[];
  let page = map[phase];
  if (page === "brd" && scope.includes("brand-brief")) page = "brand-brief";
  if (page === "audit" && !scope.includes("audit")) page = scope.includes("brand-brief") ? "brand-brief" : "intake";
  return scope.includes(page) ? page : "intake";
}

/** A brand refresh is always an existing client production system; its flow defaults to LIGHT. */
export function withTypeRules<T extends Pick<CreateProjectInput, "projectType" | "brandFlow" | "existingProduction">>(i: T): T {
  if (i.projectType === "BRAND_REFRESH") return { ...i, existingProduction: true, brandFlow: i.brandFlow ?? "LIGHT" };
  return { ...i, projectType: i.projectType ?? "STANDARD", brandFlow: null };
}
const pickType = (i: Pick<CreateProjectInput, "projectType" | "brandFlow" | "existingProduction">) => ({ projectType: i.projectType, brandFlow: i.brandFlow, existingProduction: i.existingProduction });

/** Gate state per phase, computed from records (projects overview, FSD section 4). */
export function pipelineOf(p: ProjectWithState): PipelineStep[] {
  const brd = latest(p.documents.filter((d) => d.type === "BRD"));
  const signedOff = brd?.status === "CLIENT_SIGNED_OFF" || p.signoffs.some((x) => !x.withdrawnAt && x.document?.type === "BRD");
  const brdApproved = brd?.status === "APPROVED" || brd?.status === "CLIENT_SIGNED_OFF";
  const pack = latest(p.packs);
  const packApproved = p.packs.some((x) => x.status === "APPROVED");
  const s = (phase: Phase, state: StepState, status: string): PipelineStep => ({ phase, label: PHASE_LABELS[phase], state, status });
  const of = (type: string) => latest(p.documents.filter((d) => d.type === type && d.status !== "SUPERSEDED"));
  const [fsd, design, api, tests, brief] = [of("FSD"), of("UIUX_DESIGN"), of("API_SPEC"), of("TEST_CASES"), of("BRAND_BRIEF")];
  const fsdSigned = fsd?.status === "CLIENT_SIGNED_OFF";
  // The intake pack is the only input UI/UX needs to begin; it never waits for the BRD/FSD to be approved.
  const intakeReady = p.sourceItems.length > 0 && p.sourceItems.every((i) => !i.personalData || !!i.maskingConfirmedAt);
  const dev = developmentGate(p, p.documents);
  const devStep = (): PipelineStep =>
    !packApproved
      ? s("DEVELOPMENT", "locked", "Locked")
      : !dev.ready
        ? s("DEVELOPMENT", "locked", `Waiting for ${gateDocumentNames(dev)} approval`)
        : s("DEVELOPMENT", "active", "In progress");
  const docStep = (phase: Phase, d: { status: string } | undefined, open: boolean, reviewLabel: string, startLabel: string): PipelineStep => {
    if (!open) return s(phase, "locked", "Locked");
    if (!d) return s(phase, "active", startLabel);
    if (d.status === "APPROVED") return s(phase, "done", "Approved");
    if (d.status === "CLIENT_SIGNED_OFF") return s(phase, "done", "Signed off");
    if (d.status === "IN_REVIEW") return s(phase, "waiting", reviewLabel);
    return s(phase, "active", d.status === "CHANGES_REQUESTED" ? "Changes requested" : "Draft");
  };
  const brdStatus: Record<string, [StepState, string]> = {
    DRAFTING: ["active", "Drafting"],
    DRAFT: ["active", "Draft"],
    IN_REVIEW: ["waiting", "BA Lead review"],
    CHANGES_REQUESTED: ["active", "Changes requested"],
    APPROVED: ["done", "Approved"],
    CLIENT_SIGNED_OFF: ["done", "Signed off"],
  };
  const outOfScope = (phase: Phase): PipelineStep => s(phase, "later", "Not in scope");
  if (p.projectType === "UIUX_ONLY")
    return [s("INTAKE", design ? "done" : "active", design ? "Done" : "In progress"), outOfScope("BRD"), outOfScope("CLIENT_SIGNOFF"), outOfScope("FSD"), docStep("DESIGN", design, intakeReady, "UI/UX Lead approval", "Start design"), outOfScope("API_SPEC"), outOfScope("STACK"), outOfScope("DEVELOPMENT"), outOfScope("TESTING")];
  if (p.projectType === "DEVELOPMENT_ONLY")
    return [s("INTAKE", p.stackKey ? "done" : "active", p.stackKey ? "Done" : "In progress"), outOfScope("BRD"), outOfScope("CLIENT_SIGNOFF"), outOfScope("FSD"), outOfScope("DESIGN"), outOfScope("API_SPEC"),
      packApproved ? s("STACK", "done", "Pack approved") : pack?.status === "SUBMITTED" ? s("STACK", "waiting", "Pack approval") : s("STACK", "active", p.stackKey ? "Stack selected" : "Select stack"),
      devStep(), outOfScope("TESTING")];
  if (p.projectType === "TESTING_ONLY")
    return [s("INTAKE", tests ? "done" : "active", tests ? "Done" : "In progress"), outOfScope("BRD"), outOfScope("CLIENT_SIGNOFF"), outOfScope("FSD"), outOfScope("DESIGN"), outOfScope("API_SPEC"), outOfScope("STACK"), outOfScope("DEVELOPMENT"), tests?.status === "APPROVED" ? s("TESTING", "active", "Rounds and QC") : docStep("TESTING", tests, true, "Lead Tester approval", "Write test cases")];
  if (p.projectType === "BRAND_REFRESH" && p.brandFlow !== "FULL") {
    const briefSigned = brief?.status === "CLIENT_SIGNED_OFF";
    const briefStep = docStep("BRD", brief, true, "BA Lead approval", "Write brand brief");
    const notNeeded = (phase: Phase): PipelineStep => ({ ...s(phase, "later", "Not needed"), label: PHASE_LABELS[phase] });
    return [
      s("INTAKE", brief ? "done" : "active", brief ? "Done" : "In progress"),
      { ...briefStep, label: "Brand brief" },
      briefSigned ? s("CLIENT_SIGNOFF", "done", "Signed off") : brief?.status === "APPROVED" ? s("CLIENT_SIGNOFF", "waiting", "Sign-off check") : s("CLIENT_SIGNOFF", "locked", "Locked"),
      notNeeded("FSD"),
      docStep("DESIGN", design, intakeReady, "UI/UX Lead approval", "Start design"),
      notNeeded("API_SPEC"),
      packApproved ? s("STACK", "done", "Pack approved") : pack?.status === "SUBMITTED" ? s("STACK", "waiting", "Pack approval") : briefSigned ? s("STACK", "active", p.stackKey ? "Stack selected" : "Existing stack") : s("STACK", "locked", "Locked"),
      devStep(),
      tests?.status === "APPROVED" ? s("TESTING", "active", "Rounds and QC") : docStep("TESTING", tests, briefSigned, "Lead Tester approval", "Generate test cases"),
    ];
  }
  return [
    s("INTAKE", brd ? "done" : "active", brd ? "Done" : "In progress"),
    brd ? s("BRD", ...(brdStatus[brd.status] ?? ["active", brd.status])) : s("BRD", "locked", "Not started"),
    signedOff ? s("CLIENT_SIGNOFF", "done", "Signed off") : brdApproved ? s("CLIENT_SIGNOFF", "waiting", "Sign-off check") : s("CLIENT_SIGNOFF", "locked", "Locked"),
    docStep("FSD", fsd, !!brd && brd.status !== "DRAFTING", "Reviews and BA Lead", "Draft FSD"),
    docStep("DESIGN", design, intakeReady, "UI/UX Lead approval", "Start design"),
    docStep("API_SPEC", api, fsdSigned, "Tech Architect approval", "Draft API spec"),
    packApproved
      ? s("STACK", "done", "Pack approved")
      : pack?.status === "SUBMITTED"
        ? s("STACK", "waiting", "Pack approval")
        : brdApproved
          ? s("STACK", "active", p.stackKey ? "Stack selected" : "Select stack")
          : s("STACK", "locked", "Locked"),
    devStep(),
    tests?.status === "APPROVED" ? s("TESTING", "active", "Rounds and QC") : docStep("TESTING", tests, fsdSigned, "Lead Tester approval", "Generate test cases"),
  ];
}

export function currentPhase(steps: PipelineStep[]): Phase {
  // With UI/UX running in parallel there can be two live phases at once; the current one is the first that
  // still needs work, not the furthest one that happens to be open.
  const live = steps.filter((x) => x.state !== "later" && x.state !== "locked");
  const next = live.find((x) => x.state !== "done");
  if (next) return next.phase;
  return live.filter((x) => x.state === "done").pop()?.phase ?? "INTAKE";
}

const STATE_INCLUDE = {
  documents: { select: { type: true, status: true, version: true } },
  signoffs: { select: { withdrawnAt: true, document: { select: { type: true } } } },
  packs: { select: { status: true, version: true } },
  sourceItems: { select: { personalData: true, maskingConfirmedAt: true } },
} satisfies Prisma.ProjectInclude;

@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Projects a user may see: all for Tech Architects, otherwise assigned or created (BRD-RBAC-05, section 14). */
  visibleWhere(user: AuthUser): Prisma.ProjectWhereInput {
    // Deleted projects are hidden from everyone. Only the people tagged to a project (and its creator) see it;
    // only a Super Admin sees every project.
    if (can(user.roles, "project.viewAll")) return { tenantId: user.tenantId, deletedAt: null };
    return { tenantId: user.tenantId, deletedAt: null, OR: [{ createdById: user.id }, { members: { some: { userId: user.id } } }] };
  }

  /** Throws "not found" for projects the user may not see, so their existence is not revealed. */
  async getOrThrow(user: AuthUser, projectId: string): Promise<Project> {
    const p = await this.prisma.project.findFirst({ where: { AND: [{ id: projectId }, this.visibleWhere(user)] } });
    if (!p) throw new NotFoundException("Project not found");
    return p;
  }

  async list(user: AuthUser) {
    const rows = await this.prisma.project.findMany({
      where: this.visibleWhere(user),
      orderBy: { updatedAt: "desc" },
      include: { ...STATE_INCLUDE, members: { select: { user: { select: { name: true, roles: true } } } } },
    });
    return rows.map((p) => {
      const pipeline = pipelineOf(p);
      const phase = currentPhase(pipeline);
      const ba = p.members.find((m) => (m.user.roles as string[]).includes("BA"))?.user.name ?? null;
      return {
        id: p.id, code: p.code, name: p.name, clientName: p.clientName, domain: p.domain, platforms: p.platforms, projectType: p.projectType, brandFlow: p.brandFlow,
        status: p.status, pipeline, phase, phaseLabel: PHASE_LABELS[phase], gate: pipeline.find((x) => x.phase === phase)?.status ?? "", ba,
      };
    });
  }

  async get(user: AuthUser, projectId: string) {
    await this.getOrThrow(user, projectId);
    const p = await this.prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      include: { ...STATE_INCLUDE, members: { include: { user: { select: { id: true, name: true, email: true, roles: true } } } } },
    });
    const pipeline = pipelineOf(p);
    const stack = pipeline.find((x) => x.phase === "STACK");
    return { ...p, pipeline, currentPhase: currentPhase(pipeline), stackOpen: !!stack && stack.state !== "locked" && stack.state !== "later" };
  }

  async create(user: AuthUser, input: CreateProjectInput) {
    input = withTypeRules(input);
    const exists = await this.prisma.project.findUnique({ where: { tenantId_code: { tenantId: user.tenantId, code: input.code } } });
    if (exists) throw new ForbiddenException(`Project code ${input.code} is already used`);
    const project = await this.prisma.project.create({
      data: {
        tenantId: user.tenantId,
        ...input,
        entityType: hasEntityType(input.domain) ? (input.entityType ?? null) : null,
        createdById: user.id,
        members: { create: { tenantId: user.tenantId, userId: user.id, addedById: user.id } },
      },
    });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "project.created", entityType: "project", entityId: project.id, projectId: project.id, data: { code: input.code, domain: input.domain } });
    return project;
  }

  async updateIntake(user: AuthUser, projectId: string, input: Partial<CreateProjectInput>) {
    const p = await this.getOrThrow(user, projectId);
    if (p.domainConfirmed && input.domain && input.domain !== p.domain)
      throw new ForbiddenException("The domain is confirmed by the Tech Architect; ask them to change it");
    const typeChanging = (input.projectType !== undefined && input.projectType !== p.projectType) || (input.brandFlow !== undefined && (input.brandFlow ?? null) !== (p.projectType === "BRAND_REFRESH" ? p.brandFlow : null));
    if (typeChanging && (await this.prisma.document.count({ where: { projectId } })) > 0)
      throw new ForbiddenException("The project type and flow cannot change once the BRD or brand brief has started");
    const typed = input.projectType !== undefined ? { ...input, ...pickType(withTypeRules({ projectType: input.projectType, brandFlow: input.brandFlow, existingProduction: input.existingProduction ?? p.existingProduction })) } : input;
    const { code: _code, ...rest } = typed;
    const updated = await this.prisma.project.update({ where: { id: projectId }, data: { ...rest, intakeChangedAt: new Date() } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "project.intake_updated", entityType: "project", entityId: projectId, projectId, data: { fields: Object.keys(rest) } });
    return updated;
  }

  /** Close (finished) or cancel a project with a reason. It stays visible but becomes read-only. */
  async close(user: AuthUser, projectId: string, input: { status: "CLOSED" | "CANCELLED"; reason: string }) {
    const p = await this.getOrThrow(user, projectId);
    if (p.status !== "ACTIVE") throw new ConflictException(`The project is already ${p.status.toLowerCase()}`);
    await this.prisma.project.update({ where: { id: projectId }, data: { status: input.status, closedAt: new Date(), closedById: user.id, closeReason: input.reason } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: input.status === "CLOSED" ? "project.closed" : "project.cancelled", entityType: "project", entityId: projectId, projectId, data: { code: p.code, reason: input.reason } });
    return { status: input.status };
  }

  async reopen(user: AuthUser, projectId: string, reason: string) {
    const p = await this.getOrThrow(user, projectId);
    if (p.status === "ACTIVE") throw new ConflictException("The project is already open");
    await this.prisma.project.update({ where: { id: projectId }, data: { status: "ACTIVE", closedAt: null, closedById: null, closeReason: null } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "project.reopened", entityType: "project", entityId: projectId, projectId, data: { code: p.code, reason } });
    return { status: "ACTIVE" };
  }

  /**
   * Delete with a reason. The project disappears for everyone, including Super Admins' lists, but its
   * documents, decisions and audit trail are kept (the audit log is append-only). The code must be typed to confirm.
   */
  async remove(user: AuthUser, projectId: string, input: { reason: string; confirmCode: string }) {
    const p = await this.getOrThrow(user, projectId);
    if (input.confirmCode.trim().toUpperCase() !== p.code) throw new ConflictException(`Type the project code ${p.code} to confirm`);
    await this.prisma.project.update({ where: { id: projectId }, data: { deletedAt: new Date(), deletedById: user.id, deleteReason: input.reason, status: p.status === "ACTIVE" ? "CANCELLED" : p.status } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "project.deleted", entityType: "project", entityId: projectId, projectId, data: { code: p.code, name: p.name, reason: input.reason } });
    return { deleted: true };
  }

  async addMember(user: AuthUser, projectId: string, userId: string) {
    await this.getOrThrow(user, projectId);
    const target = await this.prisma.user.findFirst({ where: { id: userId, tenantId: user.tenantId, active: true } });
    if (!target) throw new NotFoundException("User not found");
    const m = await this.prisma.projectMember.upsert({
      where: { projectId_userId: { projectId, userId } },
      create: { tenantId: user.tenantId, projectId, userId, addedById: user.id },
      update: {},
    });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "project.member_assigned", entityType: "project", entityId: projectId, projectId, data: { userId, email: target.email } });
    return m;
  }

  async removeMember(user: AuthUser, projectId: string, userId: string) {
    await this.getOrThrow(user, projectId);
    await this.prisma.projectMember.deleteMany({ where: { projectId, userId } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "project.member_removed", entityType: "project", entityId: projectId, projectId, data: { userId } });
  }

  async activity(user: AuthUser, projectId: string) {
    await this.getOrThrow(user, projectId);
    const rows = await this.prisma.auditLog.findMany({ where: { tenantId: user.tenantId, projectId, NOT: { action: { startsWith: "http." } } }, orderBy: { createdAt: "desc" }, take: 100 });
    const actors = await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.actorId).filter((x): x is string => !!x) } }, select: { id: true, name: true } });
    const names = new Map(actors.map((a) => [a.id, a.name]));
    return rows.map((r) => ({ ...r, actorName: r.actorId ? (names.get(r.actorId) ?? "") : "Krama" }));
  }

  /**
   * Project dashboard: status, progress through the phases in scope, approvals pending in the project (and
   * those waiting on this user), blocked gates, open client questions, testing status and recent activity.
   */
  async overview(user: AuthUser, projectId: string) {
    await this.getOrThrow(user, projectId);
    const p = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId }, include: { ...STATE_INCLUDE, members: { include: { user: { select: { id: true, name: true, roles: true } } } } } });
    const pipeline = pipelineOf(p);
    const phase = currentPhase(pipeline);
    const inScope = pipeline.filter((s) => s.state !== "later");
    const DOC_LABEL: Record<string, string> = { BRD: "BRD", FSD: "FSD", UIUX_DESIGN: "UI/UX design", API_SPEC: "API specification", TEST_CASES: "Test cases", BRAND_BRIEF: "Brand brief" };
    const APPROVER: Record<string, string> = { BRD: "BA Lead", FSD: "Reviewers, then BA Lead", UIUX_DESIGN: "UI/UX Lead", API_SPEC: "Tech Architect", TEST_CASES: "Lead Tester", BRAND_BRIEF: "BA Lead" };
    const [docs, packs, exceptions, questions, rounds, qc, mine, activity] = await Promise.all([
      this.prisma.document.findMany({ where: { projectId, status: { not: "SUPERSEDED" } }, orderBy: { version: "desc" }, select: { id: true, type: true, version: true, status: true, updatedAt: true, reviewNote: true } }),
      this.prisma.guardrailPack.findMany({ where: { projectId, status: "SUBMITTED" }, select: { version: true } }),
      this.prisma.guardrailException.findMany({ where: { projectId, status: "REQUESTED" }, select: { ruleId: true, createdAt: true } }),
      this.prisma.lensFinding.findMany({ where: { projectId, status: "OPEN" }, orderBy: [{ blocking: "desc" }, { severity: "desc" }], take: 20, select: { code: true, question: true, severity: true, blocking: true } }),
      this.prisma.testRound.findMany({ where: { projectId }, orderBy: { createdAt: "desc" }, take: 1 }),
      this.prisma.qcSignoff.findFirst({ where: { projectId, revokedAt: null }, orderBy: { createdAt: "desc" } }),
      p.status === "ACTIVE" ? this.inbox(user, projectId).then((x) => x.items) : Promise.resolve([]),
      this.activity(user, projectId).then((rows) => rows.slice(0, 8)),
    ]);
    const latestDocs = Object.values(docs.reduce<Record<string, (typeof docs)[number]>>((m, d) => (m[d.type] ??= d, m), {}));
    const pending = [
      ...latestDocs.filter((d) => d.status === "IN_REVIEW").map((d) => ({ what: `${DOC_LABEL[d.type]} v${d.version}`, waitingOn: APPROVER[d.type] ?? "Lead", since: d.updatedAt })),
      ...latestDocs.filter((d) => d.status === "APPROVED" && ["BRD", "FSD", "UIUX_DESIGN", "BRAND_BRIEF"].includes(d.type)).map((d) => ({ what: `Client sign-off on ${DOC_LABEL[d.type]} v${d.version}`, waitingOn: "BA (records the client's sign-off)", since: d.updatedAt })),
      ...packs.map((x) => ({ what: `Guardrails pack v${x.version}`, waitingOn: "Tech Architect", since: null })),
      ...exceptions.map((x) => ({ what: `Exception request on ${x.ruleId}`, waitingOn: "Tech Architect or BA Lead", since: x.createdAt })),
    ];
    const blocked = [
      ...pipeline.filter((s) => s.state === "waiting").map((s) => ({ gate: s.label, reason: s.status })),
      ...latestDocs.filter((d) => d.status === "CHANGES_REQUESTED").map((d) => ({ gate: DOC_LABEL[d.type] ?? d.type, reason: `Changes requested${d.reviewNote ? `: ${d.reviewNote}` : ""}` })),
    ];
    const r = rounds[0];
    const caseCount = r ? ((await this.prisma.document.findUnique({ where: { id: r.documentId }, select: { content: true } }))?.content as { cases?: unknown[] } | null)?.cases?.length ?? 0 : 0;
    const results = r ? Object.values(r.results as Record<string, { status: string }>) : [];
    return {
      project: { id: p.id, code: p.code, name: p.name, clientName: p.clientName, status: p.status, closeReason: p.closeReason, closedAt: p.closedAt, projectType: p.projectType, brandFlow: p.brandFlow, domain: p.domain, platforms: p.platforms, createdAt: p.createdAt },
      phase, phaseLabel: PHASE_LABELS[phase], pipeline,
      progress: { done: inScope.filter((s) => s.state === "done").length, total: inScope.length },
      nextPage: pageForPhase(phase, p),
      myActions: mine,
      pending,
      blocked,
      openQuestions: questions,
      documents: latestDocs.map((d) => ({ type: d.type, label: DOC_LABEL[d.type] ?? d.type, version: d.version, status: d.status, updatedAt: d.updatedAt })),
      testing: r ? { round: r.name, status: r.status, build: r.build, total: caseCount, passed: results.filter((x) => x.status === "PASS").length, failed: results.filter((x) => x.status === "FAIL").length, blocked: results.filter((x) => x.status === "BLOCKED").length, qcSignedOff: !!qc } : qc ? { round: null, status: null, build: qc.build, total: 0, passed: 0, failed: 0, blocked: 0, qcSignedOff: true } : null,
      team: p.members.map((m) => ({ name: m.user.name, roles: m.user.roles })),
      activity,
    };
  }

  /** Profile: the user's account, roles and the projects they are assigned to. */
  async profile(user: AuthUser) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { id: true, name: true, email: true, roles: true, active: true, lastSignInAt: true, createdAt: true } });
    const memberships = await this.prisma.projectMember.findMany({ where: { userId: user.id, project: { deletedAt: null } }, select: { projectId: true, createdAt: true } });
    const since = new Map(memberships.map((m) => [m.projectId, m.createdAt]));
    const rows = await this.prisma.project.findMany({ where: { tenantId: user.tenantId, deletedAt: null, OR: [{ id: { in: [...since.keys()] } }, { createdById: user.id }] }, orderBy: { updatedAt: "desc" }, include: STATE_INCLUDE });
    const projects = rows.map((p) => {
      const pipeline = pipelineOf(p);
      const phase = currentPhase(pipeline);
      const inScope = pipeline.filter((s) => s.state !== "later");
      return { id: p.id, code: p.code, name: p.name, clientName: p.clientName, status: p.status, projectType: p.projectType, phaseLabel: PHASE_LABELS[phase], done: inScope.filter((s) => s.state === "done").length, total: inScope.length, assignedAt: since.get(p.id) ?? p.createdAt, creator: p.createdById === user.id };
    });
    const total = can(user.roles, "project.viewAll") ? await this.prisma.project.count({ where: { tenantId: user.tenantId, deletedAt: null } }) : projects.length;
    return { user: u, projects, visibleProjects: total };
  }

  /** "Waiting on you" items and summary counts for the projects overview. */
  async inbox(user: AuthUser, projectId?: string) {
    // Closed, cancelled and deleted projects have nothing waiting on anyone.
    const where: Prisma.ProjectWhereInput = { AND: [this.visibleWhere(user), { status: "ACTIVE" }, ...(projectId ? [{ id: projectId }] : [])] };
    const items: { role: string; title: string; projectId: string; projectCode: string; href: string }[] = [];
    const projects = await this.prisma.project.findMany({ where, include: STATE_INCLUDE });
    const byId = new Map(projects.map((p) => [p.id, p]));
    // Approvals wait on the approver chosen when the document was sent (spec 11); older ones on anyone with the role.
    const assignedToMe = (d: { approverId: string | null; alsoApproverIds?: string[]; submittedById: string | null }, role: Role) => d.approverId === user.id || (d.alsoApproverIds ?? []).includes(user.id) || (!d.approverId && user.roles.includes(role));
    {
      const docs = await this.prisma.document.findMany({ where: { project: where, type: "BRD", status: { in: ["IN_REVIEW", "APPROVED"] } } });
      for (const d of docs) {
        if (d.status === "IN_REVIEW" && assignedToMe(d, "BALead"))
          items.push({ role: "BA Lead", title: `${d.submittedById === user.id ? "Approve your own" : "Approve"} BRD v${d.version}`, projectId: d.projectId, projectCode: byId.get(d.projectId)?.code ?? "", href: `/projects/${d.projectId}/approvals` });
        if (d.status === "APPROVED" && can(user.roles, "client.approve") && !isSuperAdmin(user.roles))
          items.push({ role: "BA Lead", title: `Record the client's approval of BRD v${d.version}`, projectId: d.projectId, projectCode: byId.get(d.projectId)?.code ?? "", href: `/projects/${d.projectId}/approvals` });
      }
    }
    if (can(user.roles, "pack.approve")) {
      const packs = await this.prisma.guardrailPack.findMany({ where: { project: where, status: "SUBMITTED" } });
      for (const pk of packs) items.push({ role: "Tech Architect", title: `Approve guardrails pack v${pk.version}`, projectId: pk.projectId, projectCode: byId.get(pk.projectId)?.code ?? "", href: `/projects/${pk.projectId}/stack` });
      for (const p of projects) {
        const steps = pipelineOf(p);
        if (steps.find((x) => x.phase === "STACK")?.status === "Select stack")
          items.push({ role: "Tech Architect", title: "Select tech stack and confirm domain", projectId: p.id, projectCode: p.code, href: `/projects/${p.id}/stack` });
      }
    }
    if (can(user.roles, "exception.decide")) {
      const ex = await this.prisma.guardrailException.findMany({ where: { project: where, status: "REQUESTED" } });
      for (const e of ex) items.push({ role: "Tech Architect", title: `Exception request on ${e.ruleId}`, projectId: e.projectId, projectCode: byId.get(e.projectId)?.code ?? "", href: `/projects/${e.projectId}/development` });
    }
    // The checklist is each developer's own confirmation, so it is never listed for a Super Admin.
    if (user.roles.includes("Developer")) {
      for (const p of projects) {
        const approved = p.packs.filter((x) => x.status === "APPROVED").sort((a, b) => b.version - a.version)[0];
        if (!approved) continue;
        const done = await this.prisma.checklistConfirmation.findFirst({ where: { projectId: p.id, userId: user.id, packVersion: approved.version } });
        if (!done) items.push({ role: "Developer", title: "Confirm the software checklist", projectId: p.id, projectCode: p.code, href: `/projects/${p.id}/development` });
      }
    }
    if (can(user.roles, "brd.draft")) {
      const docs = await this.prisma.document.findMany({ where: { project: where, type: "BRD", status: "CHANGES_REQUESTED" } });
      for (const d of docs) items.push({ role: "BA", title: `Address BA Lead comments on BRD v${d.version}`, projectId: d.projectId, projectCode: byId.get(d.projectId)?.code ?? "", href: `/projects/${d.projectId}/brd` });
    }
    // Later phases: reviews and approvals waiting on this user's roles.
    const docsInReview = await this.prisma.document.findMany({ where: { project: where, status: { in: ["IN_REVIEW", "APPROVED", "CHANGES_REQUESTED"] }, type: { in: ["FSD", "UIUX_DESIGN", "API_SPEC", "TEST_CASES", "BRAND_BRIEF"] } } });
    const page: Record<string, string> = { FSD: "fsd", UIUX_DESIGN: "design", API_SPEC: "api-spec", TEST_CASES: "test-cases", BRAND_BRIEF: "brand-brief" };
    const name: Record<string, string> = { FSD: "FSD", UIUX_DESIGN: "UI/UX design", API_SPEC: "API specification", TEST_CASES: "test cases", BRAND_BRIEF: "brand brief" };
    const push = (role: string, title: string, d: { projectId: string; type: string }) => items.push({ role, title, projectId: d.projectId, projectCode: byId.get(d.projectId)?.code ?? "", href: `/projects/${d.projectId}/${page[d.type]}` });
    const fsdReviews = await this.prisma.documentReview.findMany({ where: { documentId: { in: docsInReview.filter((d) => d.type === "FSD").map((d) => d.id) } } });
    for (const d of docsInReview) {
      const label = `${name[d.type]} v${d.version}`;
      if (d.status === "IN_REVIEW") {
        if (d.type === "FSD") {
          const mine = FSD_REVIEW_ROLES.filter((r) => user.roles.includes(r) && !fsdReviews.some((x) => x.documentId === d.id && x.version === d.version && x.role === r));
          if (mine.length) push("Reviewer", `Review ${label}`, d);
          if (assignedToMe(d, "BALead")) items.push({ role: "BA Lead", title: `Approve ${label}`, projectId: d.projectId, projectCode: byId.get(d.projectId)?.code ?? "", href: `/projects/${d.projectId}/approvals` });
        } else if (d.type === "UIUX_DESIGN") {
          if (assignedToMe(d, "UIUXLead")) items.push({ role: "UI/UX Lead", title: `Approve ${label}`, projectId: d.projectId, projectCode: byId.get(d.projectId)?.code ?? "", href: `/projects/${d.projectId}/approvals` });
        } else {
          const perm = ({ UIUX_DESIGN: "design.approve", API_SPEC: "api.approve", TEST_CASES: "tests.approve", BRAND_BRIEF: "brd.approve" } as const)[d.type as "UIUX_DESIGN"];
          const role = ({ UIUX_DESIGN: "UI/UX Lead", API_SPEC: "Tech Architect", TEST_CASES: "Lead Tester", BRAND_BRIEF: "BA Lead" } as Record<string, string>)[d.type]!;
          if (perm && can(user.roles, perm)) push(role, `Approve ${label}`, d);
        }
      } else if (d.status === "APPROVED" && d.type === "FSD" && can(user.roles, "client.approve") && !isSuperAdmin(user.roles)) {
        push("BA Lead", `Record the client's approval of ${label}`, d);
      } else if (d.status === "APPROVED" && ["UIUX_DESIGN", "BRAND_BRIEF"].includes(d.type) && can(user.roles, "signoff.record")) {
        push("BA", `Record the client's sign-off on ${label}`, d);
      } else if (d.status === "CHANGES_REQUESTED") {
        const perm = ({ FSD: "fsd.draft", UIUX_DESIGN: "design.edit", API_SPEC: "api.edit", TEST_CASES: "tests.edit", BRAND_BRIEF: "brd.draft" } as const)[d.type as "FSD"];
        if (perm && can(user.roles, perm)) push("Author", `Address the changes requested on ${label}`, d);
      }
    }
    const openQuestions = await this.prisma.lensFinding.count({ where: { project: where, status: "OPEN" } });
    const blocked = projects.filter((p) => pipelineOf(p).some((s) => s.state === "waiting")).length;
    return { items, summary: { active: projects.filter((p) => p.status === "ACTIVE").length, waiting: items.length, gates: blocked, openQuestions } };
  }
}
