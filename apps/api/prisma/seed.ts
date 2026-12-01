import { MOCK_EMAIL_DOMAIN, MOCK_USERS, ROLES, type Role } from "@krama/shared";
/**
 * Seed: the tenant, its first Super Admin and the capability registry. No sample people or projects.
 * The Super Admin then adds everyone else by email in Access administration.
 *   KRAMA_SUPER_ADMIN_EMAIL  required on first run; one or more, comma-separated
 *   KRAMA_SUPER_ADMIN_NAME   optional display names in the same order (default: from the email)
 * Idempotent: safe to run repeatedly.
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const TENANT_SLUG = process.env.DEFAULT_TENANT_SLUG ?? "idealake";

function nameFromEmail(email: string): string {
  return email.split("@")[0]!.split(/[._-]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");
}

async function main(): Promise<void> {
  const tenant = await prisma.tenant.upsert({
    where: { slug: TENANT_SLUG },
    create: { slug: TENANT_SLUG, name: "Idealake", entraTenantId: process.env.ENTRA_TENANT_ID || null },
    update: {},
  });
  const t = tenant.id;

  // Earlier versions seeded sample people on @idealake.local; switch them off (kept for the audit trail).
  const retired = await prisma.user.updateMany({ where: { tenantId: t, email: { endsWith: "@idealake.local" }, active: true }, data: { active: false } });
  if (retired.count) console.log(`Deactivated ${retired.count} sample users (@idealake.local).`);

  // Each entry is an email, optionally with extra roles: "name@idealake.com:TechArchitect+BALead".
  const entries = (process.env.KRAMA_SUPER_ADMIN_EMAIL ?? "").split(",").map((e) => e.trim()).filter(Boolean);
  const emails = entries.map((e) => e.split(":")[0]!.trim().toLowerCase());
  const extraRoles = entries.map((e) => (e.split(":")[1] ?? "").split("+").map((r) => r.trim()).filter(Boolean));
  for (const r of extraRoles.flat()) if (!(ROLES as readonly string[]).includes(r)) throw new Error(`KRAMA_SUPER_ADMIN_EMAIL has an unknown role: ${r}. Use one of: ${ROLES.join(", ")}`);
  const names = (process.env.KRAMA_SUPER_ADMIN_NAME ?? "").split(",").map((n) => n.trim());
  const admins = await prisma.user.count({ where: { tenantId: t, active: true, roles: { has: "SuperAdmin" } } });
  for (const [i, email] of emails.entries()) {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error(`KRAMA_SUPER_ADMIN_EMAIL has an invalid email: ${email}`);
    const name = names[i] || nameFromEmail(email);
    const existing = await prisma.user.findUnique({ where: { tenantId_email: { tenantId: t, email } } });
    const wanted = ["SuperAdmin", ...extraRoles[i]!] as Role[];
    // Roles are only added, never removed, so roles given later in Access administration are kept.
    const merged = [...new Set([...((existing?.roles ?? []) as Role[]), ...wanted])];
    await prisma.user.upsert({
      where: { tenantId_email: { tenantId: t, email } },
      create: { tenantId: t, email, name, roles: wanted },
      update: { active: true, roles: merged },
    });
    console.log(`Super Admin: ${email} (${merged.join(", ")})`);
  }
  // Mock accounts, one per role: on while developer sign-in is on, switched off otherwise (kept for the audit trail).
  const devLogin = /^(true|1)$/i.test(process.env.AUTH_DEV_LOGIN ?? "");
  for (const m of MOCK_USERS) {
    if (devLogin) await prisma.user.upsert({ where: { tenantId_email: { tenantId: t, email: m.email } }, create: { tenantId: t, email: m.email, name: m.name, roles: [m.role] }, update: { active: true, name: m.name, roles: [m.role] } });
    else await prisma.user.updateMany({ where: { tenantId: t, email: m.email }, data: { active: false } });
  }
  console.log(devLogin ? `Mock accounts on (${MOCK_USERS.length}, one per role, @${MOCK_EMAIL_DOMAIN}).` : "Mock accounts off (AUTH_DEV_LOGIN is not true).");

  if (!emails.length && admins === 0) {
    throw new Error("Set KRAMA_SUPER_ADMIN_EMAIL in .env (one or more emails, comma-separated) to create the first Super Admin, then run the seed again.");
  }

  const capabilities = [
    { name: "documentation", version: "0.2.0", kind: "AGENT" as const, status: "ACTIVE" as const, description: "Requirements with citations and Given/When/Then, lens findings, 20-section BRD", inputs: ["masked-sources"], outputs: ["requirements", "lens-findings", "brd"], permissions: ["model:sonnet", "read:masked-sources"] },
    { name: "deep-audit", version: "0.1.0", kind: "AGENT" as const, status: "ACTIVE" as const, description: "BRD Deep Audit at submission (BA blueprint Appendix A)", inputs: ["brd"], outputs: ["deep-audit-report"], permissions: ["model:opus"] },
    { name: "guardrail-packs", version: "0.1.0", kind: "TOOL" as const, status: "ACTIVE" as const, description: "Domain and stack guardrails, blueprints, rules pack and checklist", inputs: ["project", "stack"], outputs: ["pack"], permissions: [] },
    { name: "project-check", version: "0.1.0", kind: "TOOL" as const, status: "ACTIVE" as const, description: "Optional check of a linked repository or uploaded project", inputs: ["repository"], outputs: ["check-report"], permissions: ["read:repo"] },
  ];
  for (const c of capabilities) {
    await prisma.capability.upsert({ where: { tenantId_name_version: { tenantId: t, name: c.name, version: c.version } }, create: { tenantId: t, ...c }, update: {} });
  }

  console.log(`Seeded tenant "${TENANT_SLUG}". The Super Admin adds everyone else in Access administration.`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
