// Test case generator: cases drafted from the signed-off BRD, the FSD and (when approved) the API spec,
// each traced to the IDs it proves, then checked against the Testing guardrails (TST-Gxx).
import type { ApiSpecContent } from "./apispec.js";
import type { BrdRequirementInput, FsdContent, FsdFinding } from "./fsd.js";

export const TEST_TYPES = ["FUNCTIONAL", "NEGATIVE", "VALIDATION", "API", "SECURITY", "ACCESSIBILITY", "PERFORMANCE", "VISUAL"] as const;
export type TestType = (typeof TEST_TYPES)[number];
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
}

export interface TestCaseContent {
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
}

const pad = (n: number) => String(n).padStart(3, "0");
const s = (x: string) => x.replace(/\s+/g, " ").trim().replace(/[.;:,]+$/, "");
const TRACE = /^(FR|NFR|BR|CON|FN|SCR|VAL|MSG|API|INT|DSN|BS|CF)-\d+$|^[A-Z]{2,6}-[A-Z]?\d+[A-Z]?$|^[A-Z]{2,6}-G\d+$/;

/** Draft test cases from the approved documents. Everything is AI-drafted until a tester confirms it. */
export function generateTestCases(input: TestGenInput): TestCaseContent {
  const { fsd } = input;
  const fnFor = (code: string) => fsd.functions.filter((f) => f.brdIds.includes(code)).map((f) => f.id);
  const cases: Omit<TestCase, "id">[] = [];
  const add = (c: Omit<TestCase, "id" | "aiDrafted" | "confirmed">) => cases.push({ ...c, aiDrafted: true, confirmed: false });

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

  return { fsdVersion: input.fsdVersion, ...(input.apiVersion ? { apiVersion: input.apiVersion } : {}), cases: cases.map((c, i) => ({ id: `TC-${pad(i + 1)}`, ...c })) };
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
];

export function runTestCaseChecks(c: TestCaseContent, ctx: { frCodes: string[]; fsd: FsdContent; api?: ApiSpecContent | null; accessibilityRequired?: boolean; securityRuleIds?: string[] }): FsdFinding[] {
  const out: FsdFinding[] = [];
  const add = (ruleId: string, detail: string, refs: string[]) => {
    const r = TEST_RULES.find((x) => x.id === ruleId)!;
    if (refs.length) out.push({ ruleId, level: r.level, title: r.title, detail, refs });
  };
  const traced = (id: string, type?: TestType) => c.cases.some((t) => t.traces.includes(id) && (!type || t.type === type));
  add("TST-G01", "Cases with no valid trace", c.cases.filter((t) => !t.traces.some((x) => TRACE.test(x))).map((t) => t.id));
  add("TST-G07", "Requirements with no test case", ctx.frCodes.filter((code) => !traced(code)));
  add("TST-G02", "Functions with no negative case", ctx.fsd.functions.filter((f) => !traced(f.id, "NEGATIVE")).map((f) => f.id));
  add("TST-G03", "Endpoints without both contract and auth tests", (ctx.api?.endpoints ?? []).filter((e) => c.cases.filter((t) => t.type === "API" && t.traces.includes(e.id)).length < 2).map((e) => e.id));
  add("TST-G04", "Security rules with no test case", (ctx.securityRuleIds ?? []).filter((id) => !traced(id)));
  if (ctx.accessibilityRequired) add("TST-G05", "Screens with no accessibility case", ctx.fsd.screens.filter((s) => !traced(s.id, "ACCESSIBILITY")).map((s) => s.id));
  add("TST-G08", "Cases missing steps or expected result", c.cases.filter((t) => !t.steps.length || !t.expected.trim()).map((t) => t.id));
  add("TST-G09", "Cases not yet confirmed", c.cases.filter((t) => t.aiDrafted && !t.confirmed).map((t) => t.id));
  return out;
}

/** Where a test-case set came from, for display. */
export const testBasisLabel = (c: Pick<TestCaseContent, "fsdVersion" | "apiVersion" | "briefVersion">) =>
  c.briefVersion ? `brand brief v${c.briefVersion}` : c.fsdVersion ? `FSD v${c.fsdVersion}${c.apiVersion ? ` and API v${c.apiVersion}` : ""}` : "the client's documents (written by the testing team)";

/** CSV with a header row; values quoted per RFC 4180. */
export function testCasesCsv(c: TestCaseContent): string {
  const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const head = ["ID", "Title", "Type", "Priority", "Traces", "Preconditions", "Steps", "Expected result"];
  return [head.map(q).join(","), ...c.cases.map((t) => [t.id, t.title, t.type, t.priority, t.traces.join(" "), t.preconditions, t.steps.map((x, i) => `${i + 1}. ${x}`).join("\n"), t.expected].map(q).join(","))].join("\r\n") + "\r\n";
}
