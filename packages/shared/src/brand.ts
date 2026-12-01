// Brand refresh projects: an existing client application whose branding changes (colours, logo, typography,
// icons) with no change to how it works. Two flows:
//   LIGHT: Intake -> Brand brief (instead of BRD) -> client sign-off -> UI/UX design -> test cases -> testing
//   FULL:  the standard flow (BRD, FSD, design, API spec ...) with the brand refresh guardrails added
import { z } from "zod";
import type { FsdFinding } from "./fsd.js";
import type { TestCase, TestCaseContent } from "./testcases.js";

export const PROJECT_TYPES = ["STANDARD", "BRAND_REFRESH", "UIUX_ONLY", "DEVELOPMENT_ONLY", "TESTING_ONLY"] as const;
export type ProjectType = (typeof PROJECT_TYPES)[number];
export const PROJECT_TYPE_LABELS: Record<ProjectType, string> = {
  STANDARD: "Full project (requirements to testing)",
  BRAND_REFRESH: "Brand refresh of an existing application",
  UIUX_ONLY: "UI/UX design only",
  DEVELOPMENT_ONLY: "Development only",
  TESTING_ONLY: "Testing only",
};
export const PROJECT_TYPE_HINTS: Record<ProjectType, string> = {
  STANDARD: "Every phase: BRD, FSD, design, API spec, stack, development and testing.",
  BRAND_REFRESH: "Colours, logo, typography and icons change; existing functionality must keep working.",
  UIUX_ONLY: "Idealake designs the screens; the client or another vendor builds them. Only intake and UI/UX design are shown.",
  DEVELOPMENT_ONLY: "Idealake builds from the client's requirements and designs. Only intake, tech stack and guardrails, and development are shown.",
  TESTING_ONLY: "Idealake tests an application built elsewhere. Only intake, test cases and the testing tracker are shown.",
};

/** Project pages (route segments) in scope for a project's type and flow. Others are hidden or shown as not in scope. */
export const PROJECT_PAGES = ["intake", "brd", "audit", "brand-brief", "fsd", "design", "api-spec", "stack", "development", "test-cases", "testing"] as const;
export type ProjectPage = (typeof PROJECT_PAGES)[number];
export function pagesInScope(p: { projectType?: string | null; brandFlow?: string | null }): ProjectPage[] {
  switch (p.projectType) {
    case "UIUX_ONLY": return ["intake", "design"];
    case "TESTING_ONLY": return ["intake", "test-cases", "testing"];
    case "DEVELOPMENT_ONLY": return ["intake", "stack", "development"];
    case "BRAND_REFRESH":
      return p.brandFlow === "FULL"
        ? ["intake", "brd", "audit", "fsd", "design", "api-spec", "stack", "development", "test-cases", "testing"]
        : ["intake", "brand-brief", "design", "stack", "development", "test-cases", "testing"];
    default: return ["intake", "brd", "audit", "fsd", "design", "api-spec", "stack", "development", "test-cases", "testing"];
  }
}
export const BRAND_FLOWS = ["LIGHT", "FULL"] as const;
export type BrandFlow = (typeof BRAND_FLOWS)[number];
export const BRAND_FLOW_LABELS: Record<BrandFlow, string> = {
  LIGHT: "Light: brand brief, design, testing",
  FULL: "Full: BRD, FSD, design, API spec and the rest",
};

/** True when the project skips BRD, FSD and API spec and uses the brand brief instead. */
export const isBrandLight = (p: { projectType?: string | null; brandFlow?: string | null }) => p.projectType === "BRAND_REFRESH" && p.brandFlow !== "FULL";

// Accessibility (WCAG) is kept separate: it applies only when the project's Accessibility flag is set,
// through the accessibility guardrails and test cases, never as part of the brand refresh rules.
export const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

// ---------- brand brief ----------
export const BRAND_CHANNELS = ["Web", "Mobile app", "App icon and splash", "App store listing", "Email templates", "PDF and statements", "SMS and push", "Social and marketing"] as const;

export interface BrandColour { name: string; hex: string; use: string }
export interface BrandFont { family: string; use: string; licensed: boolean }
export interface BrandScreen { id: string; name: string; area: string } // BS-001
/** An existing function the client relies on; a brand refresh must keep it working exactly as before. */
export interface CriticalFunction { id: string; name: string; howVerified: string } // CF-001

export interface BrandBriefContent {
  title: string;
  currentGuidelines: string; // link or note on the current brand
  newGuidelines: string; // link to the new brand guidelines
  logoLink: string;
  appIconLink: string;
  colours: BrandColour[];
  fonts: BrandFont[];
  channels: string[];
  screens: BrandScreen[];
  criticalFunctions: CriticalFunction[];
  noFunctionalChange: boolean;
  outOfScope: string;
  rollout: "BIG_BANG" | "PHASED" | "FLAGGED";
  rollbackPlan: string;
}

export const BrandBriefSchema = z.object({
  currentGuidelines: z.string().max(500).default(""),
  newGuidelines: z.string().max(500).default(""),
  logoLink: z.string().max(500).default(""),
  appIconLink: z.string().max(500).default(""),
  colours: z.array(z.object({ name: z.string().trim().min(1).max(60), hex: z.string().trim().regex(HEX, "Use a hex colour such as #0E7C7B"), use: z.string().trim().max(60).default("") })).max(40),
  fonts: z.array(z.object({ family: z.string().trim().min(1).max(80), use: z.string().trim().max(60).default(""), licensed: z.boolean() })).max(10),
  channels: z.array(z.string().max(60)).max(20),
  screens: z.array(z.object({ name: z.string().trim().min(1).max(120), area: z.string().trim().max(80).default("") })).max(300),
  criticalFunctions: z.array(z.object({ name: z.string().trim().min(2).max(160), howVerified: z.string().trim().max(300).default("") })).max(100),
  noFunctionalChange: z.boolean(),
  outOfScope: z.string().max(2000).default(""),
  rollout: z.enum(["BIG_BANG", "PHASED", "FLAGGED"]),
  rollbackPlan: z.string().max(2000).default(""),
});
export type BrandBriefInput = z.infer<typeof BrandBriefSchema>;

const pad = (n: number) => String(n).padStart(3, "0");

/** Normalises an edit into stored content, numbering screens (BS-) and critical functions (CF-). */
export function brandBriefFrom(title: string, i: BrandBriefInput): BrandBriefContent {
  return {
    title,
    ...i,
    colours: i.colours.map((c) => ({ ...c, hex: c.hex.toUpperCase() })),
    screens: i.screens.map((s, n) => ({ id: `BS-${pad(n + 1)}`, ...s })),
    criticalFunctions: i.criticalFunctions.map((f, n) => ({ id: `CF-${pad(n + 1)}`, ...f })),
  };
}

export function emptyBrandBrief(projectName: string, platforms: string[]): BrandBriefContent {
  const mobile = platforms.some((p) => p.startsWith("Mobile"));
  return {
    title: `${projectName} — Brand brief`,
    currentGuidelines: "", newGuidelines: "", logoLink: "", appIconLink: "",
    colours: [], fonts: [],
    channels: [...(platforms.includes("Web") ? ["Web"] : []), ...(mobile ? ["Mobile app", "App icon and splash", "App store listing"] : [])],
    screens: [], criticalFunctions: [],
    noFunctionalChange: false, outOfScope: "", rollout: "FLAGGED", rollbackPlan: "",
  };
}

export const BRAND_BRIEF_RULES: { id: string; level: "BLOCK" | "WARN"; title: string }[] = [
  { id: "BB-G01", level: "BLOCK", title: "New brand colours defined as hex values (at least two)" },
  { id: "BB-G02", level: "BLOCK", title: "New logo assets linked" },
  { id: "BB-G03", level: "BLOCK", title: "Fonts named and licensed for web and app embedding" },
  { id: "BB-G04", level: "BLOCK", title: "Screens in scope listed" },
  { id: "BB-G05", level: "BLOCK", title: "Existing critical functions listed, each with how it will be verified" },
  { id: "BB-G06", level: "BLOCK", title: "Confirmed: no existing functionality is removed or changed" },
  { id: "BB-G07", level: "BLOCK", title: "App icon and splash assets linked for mobile" },
  { id: "BB-G08", level: "WARN", title: "New brand guidelines linked" },
  { id: "BB-G09", level: "WARN", title: "Rollback plan written" },
];

export function runBrandBriefChecks(c: BrandBriefContent): FsdFinding[] {
  const out: FsdFinding[] = [];
  const add = (ruleId: string, detail: string, refs: string[]) => {
    const r = BRAND_BRIEF_RULES.find((x) => x.id === ruleId)!;
    if (refs.length) out.push({ ruleId, level: r.level, title: r.title, detail, refs });
  };
  add("BB-G01", "Colours", c.colours.length < 2 ? ["add at least two colours"] : c.colours.filter((x) => !HEX.test(x.hex)).map((x) => x.name));
  add("BB-G02", "Missing", c.logoLink.trim() ? [] : ["logo"]);
  add("BB-G03", "Fonts", c.fonts.length === 0 ? ["no font named"] : c.fonts.filter((f) => !f.licensed).map((f) => f.family));
  add("BB-G04", "Missing", c.screens.length ? [] : ["screens"]);
  add("BB-G05", "Critical functions", c.criticalFunctions.length === 0 ? ["list the client's critical functions"] : c.criticalFunctions.filter((f) => !f.howVerified.trim()).map((f) => `${f.id} has no verification`));
  add("BB-G06", "Missing", c.noFunctionalChange ? [] : ["confirmation"]);
  add("BB-G07", "Missing", c.channels.includes("App icon and splash") && !c.appIconLink.trim() ? ["app icon and splash"] : []);
  add("BB-G08", "Missing", c.newGuidelines.trim() ? [] : ["guidelines link"]);
  add("BB-G09", "Missing", c.rollbackPlan.trim() ? [] : ["rollback plan"]);
  return out;
}

// ---------- test cases for a brand refresh ----------
/**
 * Test cases from a signed-off brand brief: a "still works as before" case for every critical function,
 * visual regression per screen, assets per channel, fonts and rollback. Accessibility cases are added only
 * when the project's Accessibility flag is set (WCAG is kept separate from the brand rules).
 */
export function generateBrandTestCases(b: BrandBriefContent, briefVersion: number, opts: { accessibilityRequired?: boolean } = {}): TestCaseContent {
  const cases: Omit<TestCase, "id">[] = [];
  const add = (c: Omit<TestCase, "id" | "aiDrafted" | "confirmed">) => cases.push({ ...c, aiDrafted: true, confirmed: false });
  for (const f of b.criticalFunctions)
    add({ title: `${f.name}: still works exactly as before`, type: "FUNCTIONAL", priority: "HIGH", traces: [f.id, "BR-G01"], preconditions: "Same test data and accounts as the last production release", steps: [f.howVerified || `Run ${f.name} end to end on the new brand build`, "Compare the result with the current production behaviour"], expected: "Same result, same data and same messages as before the refresh; nothing removed or hidden" });
  for (const s of b.screens)
    add({ title: `${s.name}: matches the new design`, type: "VISUAL", priority: "HIGH", traces: [s.id], preconditions: "Baseline screenshots of the current brand captured on the agreed devices and browsers", steps: [`Open ${s.name}${s.area ? ` (${s.area})` : ""} in each state (empty, loading, error, success)`, "Capture screenshots and compare with the approved design and the baseline"], expected: "Only colours, type, logo and icons differ from the baseline; layout, content and behaviour are unchanged" });
  for (const ch of b.channels)
    add({ title: `${ch}: new logo and assets`, type: "VISUAL", priority: ch === "App store listing" ? "MEDIUM" : "HIGH", traces: ["BR-G05"], preconditions: "New brand build or templates", steps: [`Check every ${ch.toLowerCase()} surface for the old logo, colours and fonts`], expected: "No old brand asset remains; logo clear space, minimum size and light/dark variants follow the guidelines" });
  for (const f of b.fonts)
    add({ title: `Font ${f.family} renders and loads`, type: "VISUAL", priority: "MEDIUM", traces: ["BR-G07"], preconditions: "Slow 3G profile and a device without the font installed", steps: ["Load each in-scope screen", "Check fallback, line height and truncation in long labels and translations"], expected: "The font loads from the approved source with no layout shift or clipped text" });
  const areas = [...new Set(b.screens.map((s) => s.area).filter(Boolean))];
  for (const a of areas.length ? areas : ["Main journeys"])
    add({ title: `${a}: journeys work as before`, type: "FUNCTIONAL", priority: "HIGH", traces: ["BR-G11", ...b.screens.filter((s) => s.area === a).map((s) => s.id).slice(0, 5)], preconditions: "Existing regression suite for the area", steps: ["Run the regression smoke tests for the area on the new brand build"], expected: "Every journey behaves exactly as before the refresh (BB-G06)" });
  if (opts.accessibilityRequired)
    for (const sc of b.screens)
      add({ title: `${sc.name}: accessibility pass`, type: "ACCESSIBILITY", priority: "HIGH", traces: [sc.id, "ACC-G03"], preconditions: "Accessibility required for this project (WCAG 2.2 AA)", steps: ["Run the automated scan", "Complete the screen with the keyboard only and with a screen reader", "Check text and control contrast with the new colours"], expected: "No WCAG 2.2 AA failures" });
  add({ title: "Rollback to the previous brand", type: "FUNCTIONAL", priority: b.rollout === "FLAGGED" ? "HIGH" : "MEDIUM", traces: ["BR-G08"], preconditions: "New brand live in the test environment", steps: [b.rollout === "FLAGGED" ? "Switch the brand flag off" : "Deploy the previous release", "Reload each channel"], expected: "The previous brand returns everywhere with no data or session loss" });
  return { fsdVersion: 0, briefVersion, cases: cases.map((c, i) => ({ id: `TC-${pad(i + 1)}`, ...c })) } as TestCaseContent;
}

export function runBrandTestChecks(c: TestCaseContent, b: BrandBriefContent): FsdFinding[] {
  const out: FsdFinding[] = [];
  const has = (id: string, type?: string) => c.cases.some((t) => t.traces.includes(id) && (!type || t.type === type));
  const add = (ruleId: string, level: "BLOCK" | "WARN", title: string, detail: string, refs: string[]) => {
    if (refs.length) out.push({ ruleId, level, title, detail, refs });
  };
  add("BR-G01", "BLOCK", "Every existing critical function is tested as unchanged", "Critical functions with no functional case", b.criticalFunctions.filter((f) => !has(f.id, "FUNCTIONAL")).map((f) => f.id));
  add("BR-G10", "BLOCK", "Visual regression on every in-scope screen", "Screens with no visual case", b.screens.filter((s) => !has(s.id, "VISUAL")).map((s) => s.id));
  add("TST-G08", "BLOCK", "Every test case has steps and an expected result", "Cases", c.cases.filter((t) => !t.steps.length || !t.expected.trim()).map((t) => t.id));
  add("TST-G09", "BLOCK", "AI-drafted test cases are confirmed by a tester", "Cases not yet confirmed", c.cases.filter((t) => t.aiDrafted && !t.confirmed).map((t) => t.id));
  return out;
}

// ---------- documents to collect at intake, per project type ----------
export interface IntakeDoc { tag: string; label: string; why: string }
/** Documents the BA should upload at intake for each project type (whatever is available; none is mandatory beyond IN-G04). */
export const INTAKE_DOCS: Record<ProjectType, IntakeDoc[]> = {
  STANDARD: [
    { tag: "SOW", label: "SOW", why: "Scope, deliverables and commercial boundaries" },
    { tag: "MOM", label: "Meeting minutes or iDhi meetings", why: "What the client asked for, in their words" },
    { tag: "REQUIREMENTS", label: "Client requirement documents", why: "Any BRD, user stories or RFP the client already has" },
    { tag: "PROCESS", label: "Process documents", why: "Current and future process" },
  ],
  BRAND_REFRESH: [
    { tag: "SOW", label: "SOW", why: "Scope of the refresh: channels and screens" },
    { tag: "BRAND_GUIDELINES", label: "New brand guidelines and assets", why: "Logo, colours, typography, icon and imagery rules" },
    { tag: "EXISTING_SYSTEM", label: "Current application details", why: "Screen list, critical journeys, current guidelines" },
    { tag: "DESIGN", label: "Current designs or screenshots", why: "Baseline for visual regression" },
  ],
  UIUX_ONLY: [
    { tag: "SOW", label: "SOW", why: "Which screens and deliverables are in scope" },
    { tag: "REQUIREMENTS", label: "Requirements or design brief", why: "What each screen must do" },
    { tag: "BRAND_GUIDELINES", label: "Brand guidelines", why: "Colours, type and logo to design with" },
    { tag: "DESIGN", label: "Existing designs or wireframes", why: "Starting point and patterns to keep" },
  ],
  DEVELOPMENT_ONLY: [
    { tag: "SOW", label: "SOW", why: "What Idealake builds and hands over" },
    { tag: "REQUIREMENTS", label: "Requirements (BRD, FSD or user stories)", why: "What to build; the guardrail pack and checks trace to it" },
    { tag: "DESIGN", label: "Approved designs", why: "Screens to build" },
    { tag: "API_DOC", label: "API documents", why: "Contracts to build against or expose" },
  ],
  TESTING_ONLY: [
    { tag: "SOW", label: "SOW", why: "Test scope, types of testing and rounds" },
    { tag: "REQUIREMENTS", label: "Requirements (BRD, FSD or user stories)", why: "What the test cases trace to" },
    { tag: "TEST_ARTEFACT", label: "Test plan or existing test cases", why: "Reuse what the client already has" },
    { tag: "EXISTING_SYSTEM", label: "Build and environment details", why: "Test URLs, builds, devices and accounts (no passwords in documents)" },
  ],
};
