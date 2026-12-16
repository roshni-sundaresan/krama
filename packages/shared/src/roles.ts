import { z } from "zod";

/** Krama roles (BRD v0.6 section 10.1). A user may hold several. */
export const ROLES = [
  "SuperAdmin",
  "TechArchitect",
  "BALead",
  "BA",
  "UIUXLead",
  "Designer",
  "Developer",
  "LeadTester",
  "Tester",
  "InfraLead",
] as const;
export const RoleSchema = z.enum(ROLES);
export type Role = z.infer<typeof RoleSchema>;

export const ROLE_LABELS: Record<Role, string> = {
  SuperAdmin: "Super Admin",
  TechArchitect: "Tech Architect",
  BALead: "BA Lead",
  BA: "BA",
  UIUXLead: "UI-UX Lead",
  Designer: "Designer",
  Developer: "Developer",
  LeadTester: "Lead Tester",
  Tester: "Tester",
  InfraLead: "Infrastructure Lead",
};

/** What each role can do, in plain words (shown on the profile page). */
export const ROLE_CAN: Record<Role, string[]> = {
  SuperAdmin: ["Everything in Krama, in every project", "See the consolidated dashboard of all projects", "Add people, give and remove roles", "Add people to projects; close, reopen or delete projects", "Edit and publish every vertical's guardrails and blueprints"],
  TechArchitect: ["Select the tech stack and confirm the domain", "Generate code stack by stack and push it from Krama", "Confirm the software checklist and run the project check", "Generate and approve guardrail packs", "Approve the API specification", "Review FSDs as Lead Architect", "Decide guardrail exceptions", "Edit and publish the Technology guardrails and blueprints", "Add people to projects you are on"],
  BALead: ["Approve BRDs (Deep Audit) and brand briefs", "Approve FSDs (the three reviews are advice)", "Approve your own BRD or FSD (recorded as self-approval)", "Record the client's approval of the BRD and FSD", "Decide guardrail exceptions", "Edit and publish the BA guardrails and blueprints"],
  BA: ["Create projects and fill the intake", "Draft BRDs, FSDs and brand briefs", "Record the client's sign-offs", "Request guardrail exceptions"],
  UIUXLead: ["Approve UI/UX designs", "Review FSDs as UI/UX Lead", "Edit and publish the Design guardrails and blueprints"],
  Designer: ["Work on UI/UX designs: links, states, tokens, accessibility notes"],
  Developer: ["Generate code stack by stack, map repositories, review, commit and push", "Confirm the software checklist", "Run the guardrail check on your code", "Draft and edit the API specification", "Request guardrail exceptions"],
  LeadTester: ["Approve test cases", "Review FSDs as QA Lead", "Run test rounds and record VAPT findings", "Give and revoke the QC sign-off", "Edit and publish the Testing guardrails and blueprints"],
  Tester: ["Generate and edit test cases", "Run test rounds and record results and VAPT findings"],
  InfraLead: ["Edit and publish the Infrastructure guardrails and blueprints"],
};

/**
 * Every action Krama checks on the server. The web app uses the same map only to hide
 * buttons; the API enforces it (BRD-RBAC-06).
 */
export const PERMISSIONS = {
  "users.manage": ["SuperAdmin"],
  "project.create": ["BA", "BALead"],
  /** See every project and the consolidated dashboard. Super Admin only; everyone else sees only projects they are tagged to. */
  "project.viewAll": [],
  "intake.edit": ["BA", "BALead"],
  "brd.draft": ["BA", "BALead"],
  "brd.submit": ["BA", "BALead"],
  "brd.approve": ["BALead"],
  "signoff.record": ["BA", "BALead"],
  /** Record the client's approval of the BRD or FSD (received outside Krama). The BA Lead confirms it (spec 11). */
  "client.approve": ["BALead"],
  "fsd.draft": ["BA", "BALead"],
  "fsd.review": ["TechArchitect", "UIUXLead", "LeadTester"],
  "fsd.approve": ["BALead"],
  "design.edit": ["UIUXLead", "Designer"],
  "design.approve": ["UIUXLead"],
  "api.edit": ["TechArchitect", "Developer"],
  "api.approve": ["TechArchitect"],
  "tests.edit": ["LeadTester", "Tester"],
  "tests.approve": ["LeadTester"],
  "testing.run": ["LeadTester", "Tester"],
  "qc.signoff": ["LeadTester"],
  "domain.confirm": ["TechArchitect"],
  "stack.select": ["TechArchitect"],
  /** Review, commit and push generated code to a layer's repository. */
  "code.push": ["TechArchitect", "Developer"],
  /** Generate code for a layer and map its repository. */
  "code.generate": ["TechArchitect", "Developer"],
  "pack.generate": ["TechArchitect"],
  "pack.approve": ["TechArchitect"],
  "pack.draftVertical": ["TechArchitect", "BALead", "UIUXLead", "LeadTester", "InfraLead"],
  "project.assign": ["TechArchitect"],
  /** Close, reopen or delete a project, with a reason. Super Admin only. */
  "project.close": [],
  "checklist.confirm": ["Developer", "TechArchitect"],
  "check.run": ["Developer", "TechArchitect"],
  "exception.request": ["Developer", "BA", "BALead"],
  "exception.decide": ["TechArchitect", "BALead"],
  /** Organisation-wide Krama memory (standing instructions for every project): the leads and any Super Admin. */
  "memory.org": ["TechArchitect", "BALead", "UIUXLead", "LeadTester", "InfraLead"],
} as const satisfies Record<string, readonly Role[]>;
export type Permission = keyof typeof PERMISSIONS;

/** A Super Admin holds every right in Krama, whatever other roles they have. */
export const isSuperAdmin = (userRoles: readonly Role[]) => userRoles.includes("SuperAdmin");

export function hasAnyRole(userRoles: readonly Role[], allowed: readonly Role[]): boolean {
  return isSuperAdmin(userRoles) || userRoles.some((r) => allowed.includes(r));
}

export function can(userRoles: readonly Role[], permission: Permission): boolean {
  return hasAnyRole(userRoles, PERMISSIONS[permission]);
}

/**
 * Mock accounts for development and testing: one per role, on the reserved .test domain (it can never be a
 * real mailbox). They sign in without SSO only while AUTH_DEV_LOGIN=true, and the seed switches them off
 * when it is false. Remove them with the developer sign-in once testing is over; production uses SSO only.
 */
export const MOCK_EMAIL_DOMAIN = "krama.test";
export const MOCK_USERS: { email: string; name: string; role: Role }[] = [
  { email: "superadmin@krama.test", name: "Mock Super Admin", role: "SuperAdmin" },
  { email: "techarchitect@krama.test", name: "Mock Tech Architect", role: "TechArchitect" },
  { email: "balead@krama.test", name: "Mock BA Lead", role: "BALead" },
  { email: "ba@krama.test", name: "Mock BA", role: "BA" },
  { email: "uiuxlead@krama.test", name: "Mock UI/UX Lead", role: "UIUXLead" },
  { email: "designer@krama.test", name: "Mock Designer", role: "Designer" },
  { email: "developer@krama.test", name: "Mock Developer", role: "Developer" },
  { email: "leadtester@krama.test", name: "Mock Lead Tester", role: "LeadTester" },
  { email: "tester@krama.test", name: "Mock Tester", role: "Tester" },
  { email: "infralead@krama.test", name: "Mock Infrastructure Lead", role: "InfraLead" },
];
export const isMockEmail = (email: string) => email.trim().toLowerCase().endsWith(`@${MOCK_EMAIL_DOMAIN}`);

/** Only @idealake.com accounts may use Krama (BRD-RBAC-01). */
export const ALLOWED_EMAIL_DOMAIN = "idealake.com";
export function isAllowedEmail(email: string, extraDomains: readonly string[] = []): boolean {
  const domain = email.trim().toLowerCase().split("@")[1] ?? "";
  return domain === ALLOWED_EMAIL_DOMAIN || extraDomains.includes(domain);
}

/** Claims carried in the API JWT. */
export interface KramaJwtClaims {
  sub: string;
  tenantId: string;
  email: string;
  name: string;
  roles: Role[];
}
