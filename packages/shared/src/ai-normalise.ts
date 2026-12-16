// Turns what a model returns for UI/UX design, the API specification and test cases into Krama's structures.
// Ids are renumbered, references are kept only when they exist, and everything is marked AI-drafted so a person
// reviews it. Each returns null when the model gave nothing usable; the caller then falls back to the rules.
import { API_METHODS, API_TYPES, standardErrors, type ApiEndpoint, type ApiSpecContent } from "./apispec.js";
import type { DesignContent } from "./design.js";
import type { FsdContent } from "./fsd.js";
import { EXEC_STATUSES, finishCase, TEST_PRIORITIES, TEST_SEVERITIES, TEST_TYPES, type TestCase, type TestCaseContent } from "./testcases.js";

type Obj = Record<string, unknown>;
const pad = (n: number) => String(n).padStart(3, "0");
const str = (v: unknown, max = 2000): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const strs = (v: unknown, max = 40): string[] => (Array.isArray(v) ? v.map((x) => str(x)).filter(Boolean).slice(0, max) : []);
const objs = (v: unknown): Obj[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as Obj[]) : []);
const pick = <T extends string>(v: unknown, allowed: readonly T[], dflt: T): T => {
  const u = str(v).toUpperCase();
  return (allowed.find((a) => a.toUpperCase() === u) ?? dflt) as T;
};

/** UI/UX: the model writes a design brief (layout, components, content, interactions) and accessibility notes per screen. With no source screens (a BRD or the intake documents), the model also proposes the screens. */
export function normaliseAiDesign(raw: Obj, base: DesignContent): DesignContent | null {
  const byScr = new Map(objs(raw.screens).map((s) => [str(s.scrId), s]));
  if (byScr.size === 0) return null;
  // No source screen list: keep the screens the model derived, so a design can start from a BRD or the intake.
  if (base.screens.length === 0) {
    const screens = objs(raw.screens).slice(0, 100).map((s, i) => ({
      id: `DSN-${pad(i + 1)}`,
      scrId: str(s.scrId, 40) || `SCR-${pad(i + 1)}`,
      title: str(s.title, 200) || `Screen ${i + 1}`,
      functionIds: strs(s.functionIds, 20),
      states: { empty: false, loading: false, error: false, success: false },
      tokensOnly: false,
      a11yNotes: str(s.a11yNotes, 3000),
      brief: designBrief(s),
      ready: false,
    })).filter((d) => d.title);
    return screens.length ? { ...base, screens } : null;
  }
  let used = 0;
  const screens = base.screens.map((d) => {
    const s = byScr.get(d.scrId);
    if (!s) return d;
    used++;
    return { ...d, brief: designBrief(s), a11yNotes: str(s.a11yNotes, 3000) || d.a11yNotes };
  });
  return used ? { ...base, screens } : null;
}

/** The four brief parts and the state notes as one block of text. */
function designBrief(s: Obj): string | undefined {
  return [str(s.layout, 3000), str(s.components, 3000) && `Components: ${str(s.components, 3000)}`, str(s.content, 3000) && `Content: ${str(s.content, 3000)}`, str(s.interactions, 3000) && `Interactions: ${str(s.interactions, 3000)}`]
    .concat(strs(s.stateNotes, 8).map((x) => `State: ${x}`))
    .filter(Boolean).join("\n") || undefined;
}

/** API specification written by the model from the signed-off FSD. */
export function normaliseAiApiSpec(raw: Obj, ctx: { fsd: FsdContent; fsdVersion: number; projectName: string }): ApiSpecContent | null {
  const fnIds = new Set(ctx.fsd.functions.map((f) => f.id));
  const intIds = new Set(ctx.fsd.integrations.map((i) => i.id));
  const valIds = new Set(ctx.fsd.validations.map((v) => v.id));
  const seen = new Set<string>();
  const field = (f: Obj) => ({
    name: str(f.name, 80), type: pick(f.type, API_TYPES, "string"), required: Boolean(f.required),
    ...(valIds.has(str(f.validationId)) ? { validationId: str(f.validationId) } : {}),
    ...(str(f.note) ? { note: str(f.note, 300) } : {}),
  });
  const endpoints: ApiEndpoint[] = [];
  for (const e of objs(raw.endpoints).slice(0, 300)) {
    const method = pick(e.method, API_METHODS, "POST");
    let path = str(e.path, 200);
    if (!path.startsWith("/")) path = `/${path}`;
    if (path.length < 2 || seen.has(`${method} ${path}`)) continue;
    seen.add(`${method} ${path}`);
    const intId = intIds.has(str(e.intId)) ? str(e.intId) : undefined;
    const errors = objs(e.errors).map((x) => ({ status: Number(x.status) || 0, code: str(x.code, 60), message: str(x.message, 300) })).filter((x) => x.status >= 400 && x.status < 600 && x.code);
    endpoints.push({
      id: `API-${pad(endpoints.length + 1)}`, kind: intId ? "INTEGRATION" : "INTERNAL", method, path,
      summary: str(e.summary, 300) || path, functionIds: strs(e.functionIds).filter((x) => fnIds.has(x)), ...(intId ? { intId } : {}),
      roles: strs(e.roles, 20), request: objs(e.request).map(field).filter((f) => f.name), response: objs(e.response).map(field).filter((f) => f.name),
      errors: errors.length ? errors : standardErrors(), aiDrafted: true, confirmed: false,
    });
  }
  if (!endpoints.length) return null;
  return {
    title: str(raw.title, 200) || `${ctx.projectName} API`, fsdVersion: ctx.fsdVersion,
    baseUrl: str(raw.baseUrl, 200) || "https://api.example.com",
    auth: str(raw.auth, 400) || "Bearer token (OAuth 2.0 / OIDC); roles checked on the server",
    endpoints,
  };
}

/** Test cases written by the model; each keeps only trace ids that exist in the project's documents or guardrails. */
export function normaliseAiTestCases(raw: Obj, ctx: { fsdVersion: number; apiVersion?: number; knownIds: Set<string>; selection?: string[]; instructions?: string }): TestCaseContent | null {
  const cases: TestCase[] = objs(raw.cases).slice(0, 600).map((c, i) => ({
    id: `TC-${pad(i + 1)}`, title: str(c.title, 300) || `Test case ${i + 1}`,
    type: pick(c.type, TEST_TYPES, "FUNCTIONAL"), priority: pick(c.priority, TEST_PRIORITIES, "MEDIUM"),
    traces: strs(c.traces, 20).filter((t) => ctx.knownIds.has(t)),
    preconditions: str(c.preconditions, 1000), steps: strs(c.steps, 30), expected: str(c.expected, 2000),
    testData: str(c.testData, 1000), severity: pick(c.severity, TEST_SEVERITIES, "MINOR"), execStatus: pick(c.execStatus, EXEC_STATUSES, "NOT_RUN"),
    aiDrafted: true, confirmed: false,
  } as TestCase)).filter((c) => c.steps.length && c.expected).map(finishCase);
  if (!cases.length) return null;
  return { fsdVersion: ctx.fsdVersion, ...(ctx.apiVersion ? { apiVersion: ctx.apiVersion } : {}), ...(ctx.selection?.length ? { selection: ctx.selection } : {}), ...(ctx.instructions?.trim() ? { instructions: ctx.instructions.trim() } : {}), cases };
}
