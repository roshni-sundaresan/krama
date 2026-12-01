import { Body, Controller, Get, HttpStatus, Inject, Injectable, Module, NotFoundException, Param, Patch, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { z } from "zod";
import { isAllowedEmail, MOCK_EMAIL_DOMAIN, ROLE_LABELS, RoleSchema, type Role } from "@krama/shared";
import { APP_CONFIG, type AppConfig } from "../config.js";
import { CurrentUser, RequirePermission, type AuthUser } from "../common/auth-user.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { fail } from "../common/errors.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { MailService, mailHtml } from "../mail/mail.service.js";

const AddUserSchema = z.object({ email: z.email(), name: z.string().min(2).max(120), roles: z.array(RoleSchema).default([]) });
const UpdateUserSchema = z.object({ roles: z.array(RoleSchema).optional(), active: z.boolean().optional() });

/** Access administration (FSD section 3.1, screen SCR-14). Super Admin only. */
@Injectable()
export class AccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly mail: MailService,
  ) {}

  /**
   * Emails the person and every other active Super Admin when admin-level roles (NOTIFY_ADMIN_ROLES,
   * default Super Admin and Tech Architect) are granted or taken away. Never blocks the change itself.
   */
  private async notifyAdminChange(actor: AuthUser, target: { id: string; email: string; name: string }, granted: Role[], revoked: Role[]) {
    const watched = new Set(this.config.NOTIFY_ADMIN_ROLES);
    const g = granted.filter((r) => watched.has(r));
    const r = revoked.filter((x) => watched.has(x));
    if (!g.length && !r.length) return null;
    const labels = (rs: Role[]) => rs.map((x) => ROLE_LABELS[x]).join(" and ");
    const by = `${actor.name ?? actor.email} (${actor.email})`;
    const when = new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) + " IST";
    const what = [g.length ? `given ${labels(g)} rights` : "", r.length ? `removed from ${labels(r)}` : ""].filter(Boolean).join(" and ");
    const url = `${this.config.APP_URL.replace(/\/$/, "")}/access`;

    const personal = [
      `Hello ${target.name},`,
      `You have been ${what} in Krama by ${by} on ${when}.`,
      ...(g.includes("SuperAdmin") ? ["As a Super Admin you can add people and change anyone's roles. Keep your account secure and do not share it."] : []),
      "If you did not expect this change, tell your Krama Super Admin or the IT security team straight away.",
    ];
    const admins = await this.prisma.user.findMany({ where: { tenantId: actor.tenantId, active: true, roles: { has: "SuperAdmin" }, id: { not: target.id } }, select: { email: true } });
    const alert = [
      `${target.name} (${target.email}) was ${what} in Krama by ${by} on ${when}.`,
      "You are receiving this because you are a Krama Super Admin. If this change was not expected, review it in Access administration.",
    ];
    const subject = `Krama: ${target.name} ${g.length ? `given ${labels(g)} rights` : `removed from ${labels(r)}`}`;
    const [toPerson, toAdmins] = await Promise.all([
      this.mail.send({ to: [target.email], subject: g.length ? `Krama: you have been given ${labels(g)} rights` : `Krama: your ${labels(r)} rights were removed`, text: personal.join("\n\n"), html: mailHtml(personal, { label: "Open Krama", url: this.config.APP_URL }) }),
      this.mail.send({ to: admins.map((a) => a.email), subject, text: alert.join("\n\n"), html: mailHtml(alert, { label: "Review access", url }) }),
    ]);
    const ok = toPerson.ok && toAdmins.ok;
    await this.audit.record({
      tenantId: actor.tenantId, actorId: actor.id, entityType: "user", entityId: target.id,
      action: ok ? "access.admin_change_emailed" : "access.admin_change_email_failed",
      data: { email: target.email, granted: g.join(","), revoked: r.join(","), recipients: admins.length + 1, driver: toPerson.driver, ...(ok ? {} : { error: (toPerson.error ?? toAdmins.error ?? "").slice(0, 300) }) },
    });
    return { emailed: ok, driver: toPerson.driver };
  }

  private emailAllowed(email: string): boolean {
    return isAllowedEmail(email, this.config.AUTH_DEV_LOGIN ? [...this.config.DEV_EXTRA_EMAIL_DOMAINS, MOCK_EMAIL_DOMAIN] : []);
  }

  list(tenantId: string) {
    return this.prisma.user.findMany({
      where: { tenantId },
      orderBy: [{ active: "desc" }, { name: "asc" }],
      select: { id: true, email: true, name: true, roles: true, active: true, lastSignInAt: true, createdAt: true },
    });
  }

  async add(actor: AuthUser, input: z.infer<typeof AddUserSchema>) {
    const email = input.email.toLowerCase();
    if (!this.emailAllowed(email)) fail("MSG-AUTH-04", HttpStatus.BAD_REQUEST);
    const existing = await this.prisma.user.findUnique({ where: { tenantId_email: { tenantId: actor.tenantId, email } } });
    const had = existing?.active ? (existing.roles as Role[]) : [];
    const user = await this.prisma.user.upsert({
      where: { tenantId_email: { tenantId: actor.tenantId, email } },
      create: { tenantId: actor.tenantId, email, name: input.name, roles: input.roles },
      update: { name: input.name, roles: input.roles, active: true },
    });
    await this.audit.record({ tenantId: actor.tenantId, actorId: actor.id, action: "access.user_added", entityType: "user", entityId: user.id, data: { email, roles: input.roles } });
    const notice = await this.notifyAdminChange(actor, user, input.roles.filter((x) => !had.includes(x)), had.filter((x) => !input.roles.includes(x)));
    return { ...user, notice };
  }

  async update(actor: AuthUser, userId: string, input: z.infer<typeof UpdateUserSchema>) {
    const target = await this.prisma.user.findFirst({ where: { id: userId, tenantId: actor.tenantId } });
    if (!target) throw new NotFoundException("User not found");
    const before = target.roles as Role[];
    const nextRoles = input.roles ?? before;
    const nextActive = input.active ?? target.active;
    const losesSuperAdmin = before.includes("SuperAdmin") && (!nextRoles.includes("SuperAdmin") || !nextActive);
    if (losesSuperAdmin) {
      const others = await this.prisma.user.count({
        where: { tenantId: actor.tenantId, active: true, roles: { has: "SuperAdmin" }, id: { not: userId } },
      });
      if (others === 0) fail("MSG-AUTH-05", HttpStatus.CONFLICT);
    }
    const user = await this.prisma.user.update({ where: { id: userId }, data: { roles: nextRoles, active: nextActive } });
    const added = nextRoles.filter((r) => !before.includes(r));
    const removed = before.filter((r) => !nextRoles.includes(r));
    for (const role of added)
      await this.audit.record({
        tenantId: actor.tenantId, actorId: actor.id, entityType: "user", entityId: userId,
        action: role === "TechArchitect" ? "access.tech_architect_granted" : "access.role_granted",
        data: { email: target.email, role },
      });
    for (const role of removed)
      await this.audit.record({ tenantId: actor.tenantId, actorId: actor.id, action: "access.role_revoked", entityType: "user", entityId: userId, data: { email: target.email, role } });
    if (input.active !== undefined && input.active !== target.active)
      await this.audit.record({ tenantId: actor.tenantId, actorId: actor.id, action: input.active ? "access.user_enabled" : "access.user_disabled", entityType: "user", entityId: userId, data: { email: target.email } });
    // Effective rights: a disabled account holds none.
    const had = target.active ? before : [];
    const has = nextActive ? (nextRoles as Role[]) : [];
    const notice = await this.notifyAdminChange(actor, target, has.filter((x) => !had.includes(x)), had.filter((x) => !has.includes(x)));
    return { ...user, notice };
  }

  async log(tenantId: string) {
    const rows = await this.prisma.auditLog.findMany({
      where: { tenantId, OR: [{ action: { startsWith: "access." } }, { action: { startsWith: "auth." } }] },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    const actors = await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.actorId).filter((x): x is string => !!x) } }, select: { id: true, name: true } });
    const names = new Map(actors.map((a) => [a.id, a.name]));
    return rows.map((r) => ({ ...r, actorName: r.actorId ? (names.get(r.actorId) ?? r.actorId) : "System" }));
  }
}

@ApiTags("access")
@ApiBearerAuth()
@Controller("access")
@RequirePermission("users.manage")
export class AccessController {
  constructor(private readonly access: AccessService) {}

  @Get("users")
  list(@CurrentUser() user: AuthUser) {
    return this.access.list(user.tenantId);
  }

  @Post("users")
  add(@CurrentUser() user: AuthUser, @Body(new ZodPipe(AddUserSchema)) body: z.infer<typeof AddUserSchema>) {
    return this.access.add(user, body);
  }

  @Patch("users/:id")
  update(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body(new ZodPipe(UpdateUserSchema)) body: z.infer<typeof UpdateUserSchema>) {
    return this.access.update(user, id, body);
  }

  @Get("log")
  log(@CurrentUser() user: AuthUser) {
    return this.access.log(user.tenantId);
  }
}

@Module({ controllers: [AccessController], providers: [AccessService] })
export class AccessModule {}
