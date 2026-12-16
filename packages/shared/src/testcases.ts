// Test case generator: cases drafted from the signed-off BRD, the FSD and (when approved) the API spec,
// each traced to the IDs it proves, then checked against the Testing guardrails (TST-Gxx).
import type { ApiSpecContent } from "./apispec.js";
import type { BrdRequirementInput, FsdContent, FsdFinding } from "./fsd.js";

export const TEST_TYPES = [
  "FUNCTIONAL", "NEGATIVE", "VALIDATION", "API", "SECURITY", "ACCESSIBILITY", "PERFORMANCE", "VISUAL",
  "BOUNDARY", "E2E", "UIUX", "REGRESSION", "SMOKE", "SANITY", "ALTERNATE", "COMPATIBILITY", "PRIVACY", "VAPT", "LOAD", "STRESS", "SCALABILITY", "INTEGRATION",
] as const;
export type TestType = (typeof TEST_TYPES)[number];

export const TEST_TYPE_LABEL: Record<TestType, string> = {
  FUNCTIONAL: "Functional", NEGATIVE: "Negative", VALIDATION: "Validation", API: "API", SECURITY: "Security", ACCESSIBILITY: "Accessibility", PERFORMANCE: "Performance", VISUAL: "Visual",
  BOUNDARY: "Boundary value", E2E: "End-to-end", UIUX: "UI/UX", REGRESSION: "Regression", SMOKE: "Smoke", SANITY: "Sanity", ALTERNATE: "Alternate flow", COMPATIBILITY: "Cross-browser / device",
  PRIVACY: "Data privacy", VAPT: "VAPT", LOAD: "Load", STRESS: "Stress", SCALABILITY: "Scalability", INTEGRATION: "Integration",
};

/** The four testing categories the tester chooses from; each choice produces one or more test types. */
export const TEST_GROUPS = [
  { key: "A", label: "Functional and requirement-based", items: [
    { key: "round1", label: "Round 1 (FSD-based)", types: ["FUNCTIONAL", "NEGATIVE", "VALIDATION"] },
    { key: "round2", label: "Round 2 (FSD-based)", types: ["FUNCTIONAL", "NEGATIVE", "VALIDATION"] },
    { key: "uiux", label: "UI/UX validation", types: ["UIUX", "VISUAL", "ACCESSIBILITY"] },
    { key: "functional", label: "Functional", types: ["FUNCTIONAL"] },
    { key: "negative", label: "Negative", types: ["NEGATIVE"] },
    { key: "boundary", label: "Boundary value", types: ["BOUNDARY"] },
    { key: "validation", label: "Validation", types: ["VALIDATION"] },
    { key: "e2e", label: "End-to-end", types: ["E2E"] },
  ] },
  { key: "B", label: "Regression and flow", items: [
    { key: "regression", label: "Regression", types: ["REGRESSION"] },
    { key: "smoke", label: "Smoke", types: ["SMOKE"] },
    { key: "sanity", label: "Sanity", types: ["SANITY"] },
    { key: "happy", label: "Happy path", types: ["FUNCTIONAL"] },
    { key: "alternate", label: "Alternate flow", types: ["ALTERNATE"] },
    { key: "crossbrowser", label: "Cross-browser / cross-device", types: ["COMPATIBILITY"] },
  ] },
  { key: "C", label: "Security and compliance", items: [
    { key: "security", label: "Security", types: ["SECURITY"] },
    { key: "vapt", label: "VAPT", types: ["VAPT"] },
    { key: "authn", label: "Authentication and authorisation", types: ["SECURITY"] },
    { key: "rbac", label: "Role-based access control", types: ["SECURITY"] },
    { key: "privacy", label: "Data privacy and access", types: ["PRIVACY"] },
  ] },
  { key: "D", label: "Performance and integration", items: [
    { key: "load", label: "Load", types: ["LOAD", "PERFORMANCE"] },
    { key: "stress", label: "Stress", types: ["STRESS"] },
    { key: "scalability", label: "Scalability", types: ["SCALABILITY"] },
    { key: "api", label: "API", types: ["API"] },
    { key: "integration", label: "Integration", types: ["INTEGRATION"] },
    { key: "compat", label: "Compatibility", types: ["COMPATIBILITY"] },
  ] },
] as const satisfies readonly { key: string; label: string; items: readonly { key: string; label: string; types: readonly TestType[] }[] }[];

export const TEST_SELECTION_KEYS: string[] = TEST_GROUPS.flatMap((g) => g.items.map((i) => i.key));
/** Everything a normal project needs when the tester does not narrow the choice. */
export const DEFAULT_TEST_SELECTION = ["round1", "functional", "negative", "validation", "boundary", "uiux", "security", "authn", "rbac", "api", "integration", "load"];

/** The test types a selection produces; undefined (nothing chosen) means every type. */
export function typesForSelection(selection?: string[] | null): Set<TestType> | null {
  const keys = (selection ?? []).filter((k) => TEST_SELECTION_KEYS.includes(k));
  if (!keys.length) return null;
  const out = new Set<TestType>();
  for (const g of TEST_GROUPS) for (const i of g.items) if (keys.includes(i.key)) i.types.forEach((t) => out.add(t));
  return out;
}

export const TEST_CATEGORY_OF: Record<TestType, string> = {
  FUNCTIONAL: "A", NEGATIVE: "A", VALIDATION: "A", BOUNDARY: "A", E2E: "A", UIUX: "A", VISUAL: "A", ACCESSIBILITY: "A",
  REGRESSION: "B", SMOKE: "B", SANITY: "B", ALTERNATE: "B", COMPATIBILITY: "B",
  SECURITY: "C", VAPT: "C", PRIVACY: "C",
  PERFORMANCE: "D", LOAD: "D", STRESS: "D", SCALABILITY: "D", API: "D", INTEGRATION: "D",
};
export const testCategoryLabel = (t: TestType) => TEST_GROUPS.find((g) => g.key === TEST_CATEGORY_OF[t])?.label ?? "Other";

export const TEST_SEVERITIES = ["CRITICAL", "MAJOR", "MINOR", "TRIVIAL"] as const;
export type TestSeverity = (typeof TEST_SEVERITIES)[number];
export const EXEC_STATUSES = ["NOT_RUN", "PASS", "FAIL", "BLOCKED", "SKIPPED"] as const;
export type ExecStatus = (typeof EXEC_STATUSES)[number];
export const TEST_PRIORITIES = ["HIGH", "MEDIUM", "LOW"] as const;
export type TestPriority = (typeof TEST_PRIORITIES)[number];

export interface TestCase {
  id: string; // TC-001
  title: string;
  type: TestType;
  priority: TestPriority;
  traces: string[]; // FR / NFR / FN / SCR / VAL / API / INT / guardrail IDs
  preconditions: string;
  steps: string[];
  expected: string;
  aiDrafted: boolean;
  confirmed: boolean;
  /** Data to enter (values, accounts, payloads). */
  testData?: string;
  severity?: TestSeverity;
  /** Filled in by the tester while executing. */
  actual?: string;
  execStatus?: ExecStatus;
  remarks?: string;
  /** Who runs this case (set by the Lead Tester). */
  assigneeId?: string;
  assigneeName?: string;
  assignedAt?: string;
  /** Lead Tester's comment on this case during review; the tester marks it resolved after changing the case. */
  reviewNote?: string;
  reviewBy?: string;
  reviewAt?: string;
  reviewResolved?: boolean;
  /** When the tester last recorded a result. */
  executedAt?: string;
}

export interface TestCaseContent {
  /** What the tester asked for (selection keys from TEST_GROUPS) and the instructions given at generation. */
  selection?: string[];
  instructions?: string;
  fsdVersion: number;
  briefVersion?: number; // brand refresh (light flow): built from the brand brief
  apiVersion?: number;
  cases: TestCase[];
}

export interface TestGenInput {
  requirements: BrdRequirementInput[];
  fsd: FsdContent;
  fsdVersion: number;
  api?: ApiSpecContent | null;
  apiVersion?: number;
  accessibilityRequired?: boolean;
  /** Security and domain rules from the project's guardrail pack (TST-G04). */
  securityRules?: { id: string; title: string }[];
  /** Selected testing types (keys of TEST_GROUPS items). Empty or missing means all. */
  selection?: string[];
  instructions?: string;
}

const pad = (n: number) => String(n).padStart(3, "0");
const s = (x: string) => x.replace(/\s+/g, " ").trim().replace(/[.;:,]+$/, "");
const TRACE = /^(FR|NFR|BR|CON|FN|SCR|VAL|MSG|API|INT|DSN|BS|CF)-\d+$|^[A-Z]{2,6}-[A-Z]?\d+[A-Z]?$|^[A-Z]{2,6}-G\d+$/;

/** Draft test cases from the approved documents. Everything is AI-drafted until a tester confirms it. */
export function generateTestCases(input: TestGenInput): TestCaseContent {
  const { fsd } = input;
  const wanted = typesForSelection(input.selection);
  const want = (t: TestType) => !wanted || wanted.has(t);
  const fnFor = (code: string) => fsd.functions.filter((f) => f.brdIds.includes(code)).map((f) => f.id);
  const cases: Omit<TestCase, "id">[] = [];
  const add = (c: Omit<TestCase, "id" | "aiDrafted" | "confirmed">) => { if (want(c.type)) cases.push({ ...c, aiDrafted: true, confirmed: false }); };

  // Positive path for each acceptance criterion of each functional requirement.
  for (const r of input.requirements.filter((x) => x.type === "FUNCTIONAL")) {
    const acs = r.acceptanceCriteria.length ? r.acceptanceCriteria : [{ given: "the user has access", when: s(r.title).toLowerCase(), then: s(r.description) }];
    acs.forEach((ac, i) =>
      add({
        title: `${s(r.title)}${acs.length > 1 ? ` (${i + 1})` : ""}`,
        type: "FUNCTIONAL",
        priority: "HIGH",
        traces: [r.code, ...fnFor(r.code)],
        preconditions: `Given ${s(ac.given)}`,
        steps: [`When ${s(ac.when)}`],
        expected: `Then ${s(ac.then)}`,
      }),
    );
  }

  // Negative paths per function: its exceptions, a duplicate submission, loss of connection and a role not allowed (TST-G02).
  for (const f of fsd.functions) {
    for (const e of f.exceptions) {
      const [cond, result] = e.split(/:\s*/, 2);
      add({ title: `${f.title} — ${s(cond ?? e).toLowerCase()}`, type: "NEGATIVE", priority: "MEDIUM", traces: [f.id, ...f.brdIds], preconditions: f.trigger || "The user is on the screen", steps: [`Cause: ${s(cond ?? e)}`, "Submit"], expected: s(result ?? "The system rejects the action with a clear message") });
    }
    add({ title: `${f.title} — submitted twice`, type: "NEGATIVE", priority: "MEDIUM", traces: [f.id, ...f.brdIds], preconditions: f.trigger || "The user is on the screen", steps: ["Submit the action", "Submit it again at once (double click or resend)"], expected: "Only one record is created; the second attempt shows the existing result" });
    add({ title: `${f.title} — connection lost`, type: "NEGATIVE", priority: "MEDIUM", traces: [f.id, ...f.brdIds], preconditions: f.trigger || "The user is on the screen", steps: ["Start the action", "Drop the network before the response arrives", "Restore the network and retry"], expected: "No partial data is saved; the user can retry and sees one result" });
    if (f.roles.length)
      add({ title: `${f.title} — role not allowed`, type: "SECURITY", priority: "HIGH", traces: [f.id], preconditions: `Signed in as a user without these roles: ${f.roles.join(", ")}`, steps: ["Open the screen or call the endpoint directly"], expected: "Access is refused (403) and the attempt is logged" });
  }

  // Each validation: the exact message (FSD-G04).
  for (const v of fsd.validations) {
    const scr = fsd.screens.filter((x) => x.fields.some((fl) => fl.validationId === v.id)).map((x) => x.id);
    add({ title: `${v.field}: invalid value is refused`, type: "VALIDATION", priority: "MEDIUM", traces: [v.id, v.messageId, ...scr], preconditions: `On ${scr[0] ?? "the screen"} with the ${v.field} field`, steps: [`Enter a value that breaks: ${s(v.rule)}`, "Submit", "Repeat at each boundary (empty, shortest, longest, wrong format)"], expected: `The message "${v.message}" is shown and nothing is saved` });
  }

  // API contract, auth and invalid input per endpoint (TST-G03).
  for (const e of input.api?.endpoints ?? []) {
    add({ title: `${e.method} ${e.path} — matches its contract`, type: "API", priority: "HIGH", traces: [e.id, ...e.functionIds, ...(e.intId ? [e.intId] : [])], preconditions: `Valid token for role ${e.roles[0] ?? "allowed"}`, steps: [`Call ${e.method} ${e.path} with a valid request`], expected: `200 with fields ${e.response.map((f) => f.name).join(", ")} as in the OpenAPI spec` });
    add({ title: `${e.method} ${e.path} — auth and roles`, type: "API", priority: "HIGH", traces: [e.id], preconditions: "No token, an expired token, and a token for a role not allowed", steps: ["Call the endpoint with each"], expected: "401 for no or expired token; 403 for a role not allowed; no data returned" });
    if (e.request.length)
      add({ title: `${e.method} ${e.path} — invalid and boundary input`, type: "API", priority: "MEDIUM", traces: [e.id, ...e.request.map((f) => f.validationId).filter((x): x is string => !!x)], preconditions: "Valid token", steps: [`Send missing required fields (${e.request.filter((f) => f.required).map((f) => f.name).join(", ") || "none"}), wrong types and boundary values`], expected: `400 ${e.errors.find((x) => x.status === 400)?.code ?? "VALIDATION_FAILED"} with a message; nothing saved` });
  }

  // Security and domain rules in the pack (TST-G04).
  for (const r of input.securityRules ?? [])
    add({ title: `Security: ${s(r.title)}`, type: "SECURITY", priority: "HIGH", traces: [r.id], preconditions: "Test build deployed with production-like settings", steps: [`Verify the build meets ${r.id}: ${s(r.title)}`], expected: "The rule holds; evidence attached to the result" });

  // Accessibility on every screen when the project requires it (TST-G05).
  if (input.accessibilityRequired)
    for (const scr of fsd.screens)
      add({ title: `${scr.title} — keyboard and screen reader`, type: "ACCESSIBILITY", priority: "HIGH", traces: [scr.id], preconditions: "Automated scan has no critical issues", steps: ["Complete the screen with the keyboard only", "Complete it with a screen reader (NVDA or VoiceOver)", "Check contrast and zoom to 200%"], expected: "Every control is reachable, labelled and announced; focus is visible; nothing is lost at 200%" });

  // Non-functional behaviour.
  for (const n of fsd.nonFunctional)
    add({ title: `NFR: ${s(n.behaviour)}`, type: "PERFORMANCE", priority: "MEDIUM", traces: [n.nfrId], preconditions: "Test environment sized as agreed", steps: ["Run the agreed load or measurement"], expected: s(n.behaviour) });

  // Boundary values per validation (lowest, highest, just outside each).
  for (const v of fsd.validations)
    add({ title: `${v.field}: boundary values`, type: "BOUNDARY", priority: "MEDIUM", traces: [v.id, v.messageId], preconditions: `On the screen with the ${v.field} field`, steps: [`Enter the lowest and highest allowed value for: ${s(v.rule)}`, "Enter one step below the lowest and one above the highest", "Submit each"], testData: "Minimum, maximum, minimum-1, maximum+1, empty", expected: `Allowed edge values are accepted; values outside them show "${v.message}"` });

  // End-to-end journey per functional requirement that has functions.
  for (const r of input.requirements.filter((x) => x.type === "FUNCTIONAL")) {
    const fns = fsd.functions.filter((f) => f.brdIds.includes(r.code));
    if (!fns.length) continue;
    add({ title: `Journey: ${s(r.title)}`, type: "E2E", priority: "HIGH", traces: [r.code, ...fns.map((f) => f.id)], preconditions: "Signed in with a role that may run every step", steps: fns.flatMap((f) => [`${f.id} ${f.title}`, ...f.steps.slice(0, 3)]), expected: s(r.acceptanceCriteria[0]?.then || r.description || "The whole journey completes and the final state is correct") });
  }

  // Regression, smoke, sanity and alternate flows.
  for (const f of fsd.functions) {
    add({ title: `${f.title} — unchanged after release`, type: "REGRESSION", priority: "MEDIUM", traces: [f.id, ...f.brdIds], preconditions: "Previous release behaviour recorded", steps: ["Run the main path of the function", "Compare the result with the previous release"], expected: "Behaviour and outputs are the same as before, apart from the intended change" });
    add({ title: `${f.title} — alternate path`, type: "ALTERNATE", priority: "LOW", traces: [f.id, ...f.brdIds], preconditions: f.trigger || "The user is on the screen", steps: ["Start the action", "Cancel half way, go back, then complete it a different way (another entry point or order of steps)"], expected: "The result is the same as the main path and no stale data is shown" });
  }
  for (const scr of fsd.screens.length ? fsd.screens : []) {
    add({ title: `${scr.title} — smoke check`, type: "SMOKE", priority: "HIGH", traces: [scr.id, ...scr.functionIds], preconditions: "A fresh build is deployed", steps: ["Open the screen", "Use its main action once"], expected: "The screen loads without error and the main action works" });
    add({ title: `${scr.title} — browsers and devices`, type: "COMPATIBILITY", priority: "MEDIUM", traces: [scr.id], preconditions: "Latest Chrome, Edge, Firefox, Safari; a phone and a tablet", steps: ["Open the screen on each browser and device", "Complete the main action"], testData: "Chrome, Edge, Firefox, Safari; 360px, 768px, 1280px widths", expected: "Layout, fields and actions work the same on every browser and device in the supported list" });
    add({ title: `${scr.title} — matches the approved design`, type: "UIUX", priority: "MEDIUM", traces: [scr.id], preconditions: "The approved design for the screen is open beside it", steps: ["Compare layout, labels, spacing and colours", `Check each state: ${scr.states.join(", ") || "empty, loading, error, success"}`], expected: "The screen matches the approved design in every state" });
  }
  for (const r of input.requirements.filter((x) => x.type === "FUNCTIONAL").slice(0, 40))
    add({ title: `Sanity: ${s(r.title)}`, type: "SANITY", priority: "MEDIUM", traces: [r.code, ...fnFor(r.code)], preconditions: "A fix or small change has just been deployed", steps: ["Run the one scenario that the change touches"], expected: s(r.acceptanceCriteria[0]?.then || r.description) });

  // Data privacy and VAPT.
  for (const f of fsd.functions.filter((x) => x.roles.length))
    add({ title: `${f.title} — users see only their own data`, type: "PRIVACY", priority: "HIGH", traces: [f.id, ...f.brdIds], preconditions: "Two users with the same role and different data", steps: ["Open the function as the first user", "Try to open the second user's record by changing the id in the address or request"], expected: "The second user's data is never shown; access is refused and logged" });
  for (const e of input.api?.endpoints ?? [])
    add({ title: `${e.method} ${e.path} — injection and access-control probes`, type: "VAPT", priority: "HIGH", traces: [e.id], preconditions: "Test environment; written approval for testing", steps: ["Send SQL, script and command injection strings in every field", "Replace object ids with another user's", "Replay an old token and a tampered token"], testData: "OWASP payload list for the field types", expected: "All probes are rejected without data exposure; no stack traces; each attempt is logged" });
  for (const scr of fsd.screens.filter((x) => x.fields.length))
    add({ title: `${scr.title} — script injection in text fields`, type: "VAPT", priority: "MEDIUM", traces: [scr.id], preconditions: "Test environment", steps: ["Enter script tags and HTML in every text field", "Submit and reload the page"], testData: "<script>alert(1)</script>, \"><img src=x onerror=alert(1)>", expected: "Input is stored or rejected safely and never runs as script" });

  // Performance family: load, stress, scalability.
  const perfTrace = (fsd.nonFunctional[0] ? [fsd.nonFunctional[0].nfrId] : []).concat(fsd.functions[0] ? [fsd.functions[0].id] : []);
  const hot = (input.api?.endpoints ?? []).slice(0, 8);
  const targets = hot.length ? hot.map((e) => ({ name: `${e.method} ${e.path}`, trace: [e.id] })) : [{ name: "the busiest function", trace: perfTrace }];
  for (const t of targets) {
    if (!t.trace.length) continue;
    add({ title: `Load: ${t.name}`, type: "LOAD", priority: "MEDIUM", traces: t.trace, preconditions: "Test environment sized as agreed", steps: ["Run the agreed number of concurrent users for 30 minutes"], testData: "Expected peak users from the NFR", expected: "Response time and error rate stay within the NFR limits" });
    add({ title: `Stress: ${t.name}`, type: "STRESS", priority: "LOW", traces: t.trace, preconditions: "Test environment", steps: ["Raise load step by step beyond the expected peak until it fails", "Reduce the load"], expected: "It degrades gracefully, shows controlled errors and recovers without data loss" });
    add({ title: `Scalability: ${t.name}`, type: "SCALABILITY", priority: "LOW", traces: t.trace, preconditions: "Scaling rules configured", steps: ["Increase load and watch scaling", "Reduce load and watch scale-in"], expected: "Capacity grows with load and response time stays flat" });
  }

  // Integrations: the working path and the fallback (FSD integration fallback).
  for (const i of fsd.integrations) {
    add({ title: `${i.system}: ${s(i.purpose).toLowerCase()} works`, type: "INTEGRATION", priority: "HIGH", traces: [i.id], preconditions: `${i.system} test access is available`, steps: [`Trigger the exchange (${i.direction.toLowerCase()}): ${s(i.data)}`], testData: s(i.data), expected: "Data reaches the other system and is stored correctly on both sides" });
    add({ title: `${i.system}: fallback when it is down`, type: "INTEGRATION", priority: "HIGH", traces: [i.id], preconditions: `${i.system} is switched off or times out`, steps: ["Trigger the exchange"], expected: s(i.fallback) || "The user sees a clear message and nothing is lost" });
  }

  return { fsdVersion: input.fsdVersion, ...(input.apiVersion ? { apiVersion: input.apiVersion } : {}), ...(input.selection?.length ? { selection: input.selection } : {}), ...(input.instructions?.trim() ? { instructions: input.instructions.trim() } : {}), cases: cases.map((c, i) => finishCase({ id: `TC-${pad(i + 1)}`, ...c })) };
}

const SEVERITY_OF: Record<TestPriority, TestSeverity> = { HIGH: "MAJOR", MEDIUM: "MINOR", LOW: "TRIVIAL" };

/** Fills the fields the tester sees on every case: test data, severity and execution status. */
export function finishCase(c: TestCase): TestCase {
  const sev = c.severity ?? (c.priority === "HIGH" && ["SECURITY", "VAPT", "PRIVACY"].includes(c.type) ? "CRITICAL" : SEVERITY_OF[c.priority]);
  return { ...c, testData: c.testData ?? "", severity: sev, actual: c.actual ?? "", execStatus: c.execStatus ?? "NOT_RUN", remarks: c.remarks ?? "" };
}

const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export const caseKey = (t: Pick<TestCase, "title" | "type" | "traces">) => `${t.type}|${norm(t.title)}|${[...t.traces].sort().join(",")}`;

/** Regeneration that adds to the existing set: keeps every existing case (with the tester's edits) and appends only new ones. */
export function mergeTestCases(prev: TestCase[], fresh: TestCase[]): { cases: TestCase[]; added: number; skipped: number } {
  const seen = new Set(prev.map(caseKey));
  let n = prev.reduce((m, t) => Math.max(m, Number(t.id.replace(/\D/g, "")) || 0), 0);
  const out = [...prev];
  let skipped = 0;
  for (const t of fresh) {
    if (seen.has(caseKey(t))) { skipped++; continue; }
    seen.add(caseKey(t));
    out.push({ ...t, id: `TC-${pad(++n)}` });
  }
  return { cases: out, added: out.length - prev.length, skipped };
}

export const TEST_RULES: { id: string; level: "BLOCK" | "WARN"; title: string }[] = [
  { id: "TST-G01", level: "BLOCK", title: "Every test case traces to a BRD, FSD or API ID" },
  { id: "TST-G07", level: "BLOCK", title: "Every approved requirement has a test case" },
  { id: "TST-G02", level: "BLOCK", title: "Every function has negative test cases" },
  { id: "TST-G03", level: "BLOCK", title: "Every API endpoint has contract and auth tests" },
  { id: "TST-G04", level: "BLOCK", title: "Every security rule in the pack has a test case" },
  { id: "TST-G05", level: "BLOCK", title: "Every screen has an accessibility test case" },
  { id: "TST-G08", level: "BLOCK", title: "Every test case has steps and an expected result" },
  { id: "TST-G09", level: "BLOCK", title: "AI-drafted test cases are confirmed by a tester" },
  { id: "TST-G10", level: "WARN", title: "No duplicate or redundant test cases" },
];

export function runTestCaseChecks(c: TestCaseContent, ctx: { frCodes: string[]; fsd: FsdContent; api?: ApiSpecContent | null; accessibilityRequired?: boolean; securityRuleIds?: string[] }): FsdFinding[] {
  const out: FsdFinding[] = [];
  const add = (ruleId: string, detail: string, refs: string[]) => {
    const r = TEST_RULES.find((x) => x.id === ruleId)!;
    if (refs.length) out.push({ ruleId, level: r.level, title: r.title, detail, refs });
  };
  const traced = (id: string, type?: TestType) => c.cases.some((t) => t.traces.includes(id) && (!type || t.type === type));
  // Only the testing types the tester chose are expected to be covered.
  const sel = typesForSelection(c.selection);
  const has = (t: TestType) => !sel || sel.has(t);
  add("TST-G01", "Cases with no valid trace", c.cases.filter((t) => !t.traces.some((x) => TRACE.test(x))).map((t) => t.id));
  add("TST-G07", "Requirements with no test case", ctx.frCodes.filter((code) => !traced(code)));
  if (has("NEGATIVE")) add("TST-G02", "Functions with no negative case", ctx.fsd.functions.filter((f) => !traced(f.id, "NEGATIVE")).map((f) => f.id));
  if (has("API")) add("TST-G03", "Endpoints without both contract and auth tests", (ctx.api?.endpoints ?? []).filter((e) => c.cases.filter((t) => t.type === "API" && t.traces.includes(e.id)).length < 2).map((e) => e.id));
  if (has("SECURITY")) add("TST-G04", "Security rules with no test case", (ctx.securityRuleIds ?? []).filter((id) => !traced(id)));
  if (ctx.accessibilityRequired && has("ACCESSIBILITY")) add("TST-G05", "Screens with no accessibility case", ctx.fsd.screens.filter((s) => !traced(s.id, "ACCESSIBILITY")).map((s) => s.id));
  add("TST-G08", "Cases missing steps or expected result", c.cases.filter((t) => !t.steps.length || !t.expected.trim()).map((t) => t.id));
  add("TST-G09", "Cases not yet confirmed", c.cases.filter((t) => t.aiDrafted && !t.confirmed).map((t) => t.id));
  const first = new Map<string, string>();
  const dup: string[] = [];
  for (const t of c.cases) { const k = caseKey(t); if (first.has(k)) dup.push(`${t.id} (same as ${first.get(k)})`); else first.set(k, t.id); }
  add("TST-G10", "Cases that repeat another case", dup);
  return out;
}

export interface ValidationSummary {
  total: number;
  validated: number;
  needReview: number;
  reviewIds: string[];
  gaps: { ruleId: string; title: string; detail: string; refs: string[] }[];
}

const CASE_RULES = ["TST-G01", "TST-G08", "TST-G10"];
const GAP_RULES = ["TST-G07", "TST-G02", "TST-G03", "TST-G04", "TST-G05"];

/** Tester-facing result of the guardrail check: what passed, what needs a look and where coverage is missing. Nothing is dropped. */
export function summariseValidation(c: TestCaseContent, findings: FsdFinding[]): ValidationSummary {
  const flagged = new Set<string>();
  for (const f of findings.filter((x) => CASE_RULES.includes(x.ruleId))) for (const r of f.refs) flagged.add(r.split(" ")[0]!);
  const reviewIds = c.cases.filter((t) => flagged.has(t.id)).map((t) => t.id);
  return {
    total: c.cases.length,
    validated: c.cases.length - reviewIds.length,
    needReview: reviewIds.length,
    reviewIds,
    gaps: findings.filter((x) => GAP_RULES.includes(x.ruleId)).map((x) => ({ ruleId: x.ruleId, title: x.title, detail: x.detail, refs: x.refs })),
  };
}

/** Where a test-case set came from, for display. */
export const testBasisLabel = (c: Pick<TestCaseContent, "fsdVersion" | "apiVersion" | "briefVersion">) =>
  c.briefVersion ? `brand brief v${c.briefVersion}` : c.fsdVersion ? `FSD v${c.fsdVersion}${c.apiVersion ? ` and API v${c.apiVersion}` : ""}` : "the client's documents (written by the testing team)";

/** CSV with a header row; values quoted per RFC 4180. */
export function testCasesCsv(c: TestCaseContent): string {
  const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const head = ["ID", "Traces", "Category", "Type", "Scenario", "Preconditions", "Steps", "Test data", "Expected result", "Actual result", "Priority", "Severity", "Status", "Remarks"];
  return [head.map(q).join(","), ...c.cases.map((t) => [t.id, t.traces.join(" "), testCategoryLabel(t.type), TEST_TYPE_LABEL[t.type], t.title, t.preconditions, t.steps.map((x, i) => `${i + 1}. ${x}`).join("\n"), t.testData ?? "", t.expected, t.actual ?? "", t.priority, t.severity ?? "", t.execStatus ?? "NOT_RUN", t.remarks ?? ""].map(q).join(","))].join("\r\n") + "\r\n";
}
