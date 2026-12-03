import { Global, Inject, Injectable, Logger, Module } from "@nestjs/common";
import { ROLE_LABELS, type Role } from "@krama/shared";
import { APP_CONFIG, type AppConfig } from "../config.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { MailService, mailHtml } from "../mail/mail.service.js";
import type { AuthUser } from "../common/auth-user.js";

export interface ChangeRequest {
  actor: AuthUser;
  projectId: string;
  /** What was sent back, for example "BRD", "FSD", "API specification". */
  what: string;
  version?: number;
  note: string;
  /** Page in Krama, relative to the project, for example "brd". */
  page: string;
  /** Set when the request came from one reviewer role (FSD reviews). */
  asRole?: Role;
}

/**
 * Project notifications. When a lead requests changes (BA Lead on the BRD or FSD, Tech Architect or another
 * reviewer on the FSD, the approver of the design, API spec, test cases, brand brief or guardrail pack), everyone
 * tagged to the project gets an email. Sending never blocks the decision; the outcome is recorded in the audit log.
 */
@Injectable()
export class NotifyService {
  private readonly log = new Logger("Notify");

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** People tagged to the project (team members and the creator), active accounts only, without the person acting. */
  private async team(projectId: string, exceptUserId: string) {
    const project = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId }, include: { members: { include: { user: true } } } });
    const users = new Map(project.members.map((m) => [m.user.id, m.user]));
    if (!users.has(project.createdById)) {
      const creator = await this.prisma.user.findUnique({ where: { id: project.createdById } });
      if (creator) users.set(creator.id, creator);
    }
    users.delete(exceptUserId);
    return { project, people: [...users.values()].filter((u) => u.active && u.email) };
  }

  /**
   * An approval-workflow email to named people (the approver, the creator, the submitter). Never throws; the
   * outcome goes to the audit log. The link opens the project's approval page.
   */
  async approvalNotice(n: { actor: AuthUser; projectId: string; toUserIds: (string | null | undefined)[]; subject: (code: string) => string; paragraphs: (p: { name: string; code: string; clientName: string }) => string[]; page?: string; label?: string; event: string }): Promise<void> {
    try {
      const ids = [...new Set(n.toUserIds.filter((x): x is string => !!x))];
      if (!ids.length) return;
      const [project, people] = await Promise.all([
        this.prisma.project.findUniqueOrThrow({ where: { id: n.projectId } }),
        this.prisma.user.findMany({ where: { id: { in: ids }, active: true } }),
      ]);
      const to = people.map((p) => p.email).filter(Boolean);
      if (!to.length) return;
      const url = `${this.config.APP_URL.replace(/\/+$/, "")}/projects/${project.id}/${n.page ?? "approvals"}`;
      const paragraphs = n.paragraphs(project);
      const res = await this.mail.send({
        to,
        subject: `Krama · ${project.code}: ${n.subject(project.code)}`,
        text: `${paragraphs.join("\n\n")}\n\nOpen: ${url}`,
        html: mailHtml(paragraphs, { label: n.label ?? "Open the approval page", url }, "Automatic approval notice from Krama, the Idealake AI Engineering Framework."),
      });
      await this.audit.record({
        tenantId: project.tenantId, actorId: n.actor.id, actorType: "system", action: res.ok ? `notify.${n.event}` : "notify.failed",
        entityType: "project", entityId: project.id, projectId: project.id,
        data: { event: n.event, recipients: to.length, driver: res.driver, ...(res.error ? { error: res.error } : {}) },
      });
    } catch (e) {
      this.log.error(`Approval email (${n.event}) not sent: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async changesRequested(r: ChangeRequest): Promise<void> {
    try {
      const { project, people } = await this.team(r.projectId, r.actor.id);
      if (!people.length) return;
      const doc = `${r.what}${r.version ? ` v${r.version}` : ""}`;
      const role = r.asRole ? ROLE_LABELS[r.asRole] : r.actor.roles.filter((x) => x !== "SuperAdmin").map((x) => ROLE_LABELS[x]).join(", ") || ROLE_LABELS.SuperAdmin;
      const url = `${this.config.APP_URL.replace(/\/+$/, "")}/projects/${project.id}/${r.page}`;
      const subject = `Krama · ${project.code}: changes requested on ${doc}`;
      const paragraphs = [
        `${r.actor.name} (${role}) has requested changes on ${doc} for ${project.name} (${project.code}, ${project.clientName}).`,
        `What needs to change: ${r.note.trim()}`,
        `You are receiving this because you are tagged to this project in Krama.`,
      ];
      const res = await this.mail.send({
        to: people.map((p) => p.email),
        subject,
        text: `${paragraphs.join("\n\n")}\n\nOpen: ${url}`,
        html: mailHtml(paragraphs, { label: `Open ${r.what}`, url }, "Automatic project notice from Krama, the Idealake AI Engineering Framework."),
      });
      await this.audit.record({
        tenantId: project.tenantId, actorId: r.actor.id, actorType: "system", action: res.ok ? "notify.changes_requested" : "notify.failed",
        entityType: "project", entityId: project.id, projectId: project.id,
        data: { what: doc, recipients: people.length, driver: res.driver, ...(res.error ? { error: res.error } : {}) },
      });
    } catch (e) {
      this.log.error(`Change-request email for ${r.what} not sent: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

@Global()
@Module({ providers: [NotifyService], exports: [NotifyService] })
export class NotifyModule {}
