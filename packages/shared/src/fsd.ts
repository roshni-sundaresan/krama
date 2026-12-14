// Functional Specification Document (FSD): structure, first draft from the signed-off BRD, and rules.
// Format and rules follow the FSD blueprint: functions (FN), screens (SCR), validations and messages
// (VAL / MSG), integrations (INT), roles x functions, traceability BRD -> FN -> SCR -> INT.

export interface FsdFunction {
  id: string; // FN-001
  title: string;
  brdIds: string[]; // FR codes it meets; empty only when technical (FSD-G02)
  technical?: boolean;
  trigger: string;
  steps: string[];
  rules: string[];
  outcome: string;
  exceptions: string[]; // exception paths (FSD-G07)
  roles: string[]; // roles that may run it (FSD-G08)
  aiDrafted: boolean;
  confirmed: boolean;
}

export interface FsdField {
  name: string;
  type: string;
  length?: string;
  mandatory: boolean;
  validationId?: string; // VAL-xxx
}

export interface FsdScreen {
  id: string; // SCR-001
  title: string;
  functionIds: string[];
  designLink?: string; // Figma or image (FSD-G05)
  /** Which reference counts for this screen: the Figma link above, or the design made in Krama. Unset = whichever exists. */
  designSource?: "FIGMA" | "KRAMA";
  /** A person confirmed the reference is the right one. */
  designConfirmed?: boolean;
  fields: FsdField[];
  states: string[]; // empty, loading, error, success
}

export interface FsdValidation {
  id: string; // VAL-001
  field: string;
  rule: string;
  messageId: string; // MSG-001
  message: string; // exact text (FSD-G04)
}

export interface FsdIntegration {
  id: string; // INT-001
  system: string;
  purpose: string;
  direction: "INBOUND" | "OUTBOUND" | "BOTH";
  data: string;
  fallback: string;
}

export interface FsdContent {
  title: string;
  brdVersion: number;
  overview: string;
  functions: FsdFunction[];
  screens: FsdScreen[];
  validations: FsdValidation[];
  integrations: FsdIntegration[];
  nonFunctional: { nfrId: string; behaviour: string }[];
  openQuestions: string[];
}

export interface BrdRequirementInput {
  code: string;
  title: string;
  description: string;
  type: "FUNCTIONAL" | "NON_FUNCTIONAL" | "CONSTRAINT";
  acceptanceCriteria: { given: string; when: string; then: string }[];
}

export const FSD_REVIEW_ROLES = ["TechArchitect", "UIUXLead", "LeadTester"] as const;
export type FsdReviewRole = (typeof FSD_REVIEW_ROLES)[number];
export const FSD_REVIEW_LABELS: Record<FsdReviewRole, string> = {
  TechArchitect: "Lead Architect (NFRs, integrations, security)",
  UIUXLead: "UI/UX Lead (screens, states, accessibility)",
  LeadTester: "QA Lead (testability, acceptance criteria)",
};

const pad = (n: number) => String(n).padStart(3, "0");
const sentence = (s: string) => s.replace(/\s+/g, " ").trim().replace(/[.;:,]+$/, "");

/**
 * First FSD draft from an approved, signed-off BRD. One function per functional requirement, with steps
 * and the outcome taken from its Given / When / Then; a screen per function for the BA and UI/UX lead to
 * complete; one integration per known integration; each NFR carried over. Everything is marked
 * AI-drafted until a BA confirms it (the BRD agent replaces this generator in Stage 2).
 */
export function draftFsd(input: { projectName: string; brdVersion: number; requirements: BrdRequirementInput[]; integrations?: string | null }): FsdContent {
  const frs = input.requirements.filter((r) => r.type === "FUNCTIONAL");
  const functions: FsdFunction[] = frs.map((r, i) => {
    const ac = r.acceptanceCriteria[0];
    return {
      id: `FN-${pad(i + 1)}`,
      title: sentence(r.title),
      brdIds: [r.code],
      trigger: ac ? `When ${sentence(ac.when)}` : "To be confirmed by the BA",
      steps: r.acceptanceCriteria.length
        ? r.acceptanceCriteria.flatMap((a) => [`Check: ${sentence(a.given)}`, `Action: ${sentence(a.when)}`, `Result: ${sentence(a.then)}`])
        : [sentence(r.description)],
      rules: [],
      outcome: ac ? sentence(ac.then) : sentence(r.description),
      exceptions: ["Invalid or missing input: show the field's validation message and keep the entered data", "Service unavailable: show a retry message; nothing is saved twice"],
      roles: [],
      aiDrafted: true,
      confirmed: false,
    };
  });
  const screens: FsdScreen[] = functions.map((f, i) => ({
    id: `SCR-${pad(i + 1)}`,
    title: f.title,
    functionIds: [f.id],
    fields: [],
    states: ["empty", "loading", "error", "success"],
  }));
  const integrations: FsdIntegration[] = (input.integrations ?? "")
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((system, i) => ({ id: `INT-${pad(i + 1)}`, system, purpose: "To be confirmed", direction: "BOTH", data: "To be confirmed", fallback: "To be confirmed" }));
  const nonFunctional = input.requirements.filter((r) => r.type === "NON_FUNCTIONAL").map((r) => ({ nfrId: r.code, behaviour: sentence(r.description) }));
  return {
    title: `${input.projectName} — Functional Specification`,
    brdVersion: input.brdVersion,
    overview: `How the system behaves to meet each approved requirement of BRD v${input.brdVersion}. A developer and a tester can work from it without going back to the client.`,
    functions,
    screens,
    validations: [],
    integrations,
    nonFunctional,
    openQuestions: [],
  };
}

export interface FsdFinding {
  ruleId: string;
  level: "BLOCK" | "WARN";
  title: string;
  detail: string;
  refs: string[];
}

export const FSD_RULES: { id: string; level: "BLOCK" | "WARN"; title: string }[] = [
  { id: "FSD-G01", level: "BLOCK", title: "Every approved FR is covered by at least one function" },
  { id: "FSD-G02", level: "BLOCK", title: "No function without a BRD ID, unless marked technical" },
  { id: "FSD-G03", level: "BLOCK", title: "Every field has a type, mandatory flag and validation" },
  { id: "FSD-G04", level: "BLOCK", title: "Every validation has a message ID and exact text" },
  { id: "FSD-G05", level: "BLOCK", title: "Every screen links to its design" },
  { id: "FSD-G06", level: "BLOCK", title: "Every integration has an INT ID and a fallback" },
  { id: "FSD-G07", level: "WARN", title: "Exception paths described for every function" },
  { id: "FSD-G08", level: "WARN", title: "The roles matrix covers every function" },
  { id: "FSD-G13", level: "BLOCK", title: "AI-drafted functions are confirmed by a BA" },
  { id: "FSD-G14", level: "WARN", title: "Screens with a Figma link and a Krama design have the right one chosen" },
];

/** Checks an FSD against its BRD. Returns one finding per failing rule, naming what fails. */
/** The design reference that counts for a screen: Figma, Krama or none. `kramaDesigned` = FSD screen ids that have a design made in Krama. */
export function screenDesignRef(s: Pick<FsdScreen, "id" | "designLink" | "designSource">, kramaDesigned: ReadonlySet<string>): "FIGMA" | "KRAMA" | null {
  const figma = !!s.designLink?.trim();
  const krama = kramaDesigned.has(s.id);
  const want = s.designSource ?? (figma ? "FIGMA" : krama ? "KRAMA" : null);
  return want === "FIGMA" && figma ? "FIGMA" : want === "KRAMA" && krama ? "KRAMA" : null;
}

export function runFsdRuleChecks(c: FsdContent, approvedFrCodes: string[], opts: { kramaDesigns?: readonly string[] } = {}): FsdFinding[] {
  const out: FsdFinding[] = [];
  const kr = new Set(opts.kramaDesigns ?? []);
  const add = (ruleId: string, detail: string, refs: string[]) => {
    const r = FSD_RULES.find((x) => x.id === ruleId)!;
    if (refs.length) out.push({ ruleId, level: r.level, title: r.title, detail, refs });
  };
  const covered = new Set(c.functions.flatMap((f) => f.brdIds));
  add("FSD-G01", "Approved requirements with no function", approvedFrCodes.filter((code) => !covered.has(code)));
  add("FSD-G02", "Functions with no BRD ID", c.functions.filter((f) => !f.brdIds.length && !f.technical).map((f) => f.id));
  add("FSD-G03", "Screens with no fields, or fields missing a type or validation", c.screens.filter((s) => !s.fields.length || s.fields.some((f) => !f.type || !f.validationId)).map((s) => s.id));
  const valIds = new Set(c.validations.map((v) => v.id));
  add("FSD-G04", "Validations with no message text, or fields pointing to a missing validation", [
    ...c.validations.filter((v) => !v.messageId || !v.message.trim()).map((v) => v.id),
    ...c.screens.flatMap((s) => s.fields.filter((f) => f.validationId && !valIds.has(f.validationId)).map((f) => `${s.id}:${f.name}`)),
  ]);
  add("FSD-G05", "Screens with no design reference (a Figma link or a Krama design)", c.screens.filter((s) => !screenDesignRef(s, kr)).map((s) => s.id));
  add("FSD-G06", "Integrations with no fallback", c.integrations.filter((i) => !i.fallback.trim() || /to be confirmed/i.test(i.fallback)).map((i) => i.id));
  add("FSD-G07", "Functions with no exception path", c.functions.filter((f) => !f.exceptions.length).map((f) => f.id));
  add("FSD-G08", "Functions with no role", c.functions.filter((f) => !f.roles.length).map((f) => f.id));
  add("FSD-G14", "Screens with both a Figma link and a Krama design: choose which one counts", c.screens.filter((s) => kr.has(s.id) && !!s.designLink?.trim() && !s.designSource).map((s) => s.id));
  add("FSD-G13", "Functions not yet confirmed by a BA", c.functions.filter((f) => f.aiDrafted && !f.confirmed).map((f) => f.id));
  return out;
}

/** BRD requirement -> functions -> screens -> integrations, for the traceability table. */
export function fsdTraceability(c: FsdContent, frCodes: string[]): { brdId: string; functions: string[]; screens: string[] }[] {
  return frCodes.map((code) => {
    const fns = c.functions.filter((f) => f.brdIds.includes(code)).map((f) => f.id);
    const scr = c.screens.filter((s) => s.functionIds.some((id) => fns.includes(id))).map((s) => s.id);
    return { brdId: code, functions: fns, screens: scr };
  });
}

// ---------- FSD written by the model (Claude) ----------

const str = (v: unknown, max = 2000): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const strs = (v: unknown, max = 40): string[] => (Array.isArray(v) ? v.map((x) => str(x)).filter(Boolean).slice(0, max) : []);
const DIRECTIONS = new Set(["INBOUND", "OUTBOUND", "BOTH"]);

/**
 * Turns an FSD written by the model into Krama's FSD structure. Ids are renumbered, references are kept only when
 * they point at real requirements, functions or validations, and every function is marked AI-drafted and unconfirmed
 * so a BA reviews it (the same rule as the BRD). Returns null when the model gave no usable functions.
 */
export function normaliseAiFsd(
  raw: Record<string, unknown>,
  ctx: { projectName: string; brdVersion: number; requirements: BrdRequirementInput[] },
): FsdContent | null {
  const fr = new Set(ctx.requirements.filter((r) => r.type === "FUNCTIONAL").map((r) => r.code));
  const nfr = new Set(ctx.requirements.filter((r) => r.type === "NON_FUNCTIONAL").map((r) => r.code));
  const list = (k: string) => (Array.isArray(raw[k]) ? (raw[k] as Record<string, unknown>[]).filter((x) => x && typeof x === "object") : []);

  const fnIds = new Map<string, string>();
  const functions: FsdFunction[] = list("functions").slice(0, 200).map((f, i) => {
    const id = `FN-${pad(i + 1)}`;
    if (str(f.id)) fnIds.set(str(f.id), id);
    const brdIds = strs(f.brdIds).filter((c) => fr.has(c));
    return {
      id, title: str(f.title, 200) || `Function ${i + 1}`, brdIds, technical: brdIds.length === 0,
      trigger: str(f.trigger), steps: strs(f.steps, 30), rules: strs(f.rules, 30), outcome: str(f.outcome),
      exceptions: strs(f.exceptions, 20), roles: strs(f.roles, 20), aiDrafted: true, confirmed: false,
    };
  });
  if (functions.length === 0) return null;

  const valIds = new Map<string, string>();
  const validations: FsdValidation[] = list("validations").slice(0, 300).map((v, i) => {
    const id = `VAL-${pad(i + 1)}`;
    if (str(v.id)) valIds.set(str(v.id), id);
    return { id, field: str(v.field, 200), rule: str(v.rule), messageId: `MSG-${pad(i + 1)}`, message: str(v.message, 400) };
  }).filter((v) => v.field && v.rule);

  const screens: FsdScreen[] = list("screens").slice(0, 150).map((sc, i) => ({
    id: `SCR-${pad(i + 1)}`,
    title: str(sc.title, 200) || `Screen ${i + 1}`,
    functionIds: strs(sc.functionIds).map((x) => fnIds.get(x) ?? x).filter((x) => functions.some((f) => f.id === x)),
    fields: (Array.isArray(sc.fields) ? (sc.fields as Record<string, unknown>[]) : []).slice(0, 60).map((fd) => ({
      name: str(fd?.name, 120), type: str(fd?.type, 60) || "text", length: str(fd?.length, 40) || undefined,
      mandatory: Boolean(fd?.mandatory), validationId: valIds.get(str(fd?.validationId)) ?? undefined,
    })).filter((fd) => fd.name),
    states: strs(sc.states, 10).length ? strs(sc.states, 10) : ["empty", "loading", "error", "success"],
  }));

  const integrations: FsdIntegration[] = list("integrations").slice(0, 50).map((it, i) => ({
    id: `INT-${pad(i + 1)}`, system: str(it.system, 120) || `System ${i + 1}`, purpose: str(it.purpose) || "To be confirmed",
    direction: (DIRECTIONS.has(str(it.direction).toUpperCase()) ? str(it.direction).toUpperCase() : "BOTH") as FsdIntegration["direction"],
    data: str(it.data) || "To be confirmed", fallback: str(it.fallback) || "To be confirmed",
  }));

  const nonFunctional = list("nonFunctional").map((n) => ({ nfrId: str(n.nfrId, 40), behaviour: str(n.behaviour) })).filter((n) => n.behaviour && (nfr.has(n.nfrId) || !n.nfrId));
  for (const r of ctx.requirements) if (r.type === "NON_FUNCTIONAL" && !nonFunctional.some((n) => n.nfrId === r.code)) nonFunctional.push({ nfrId: r.code, behaviour: sentence(r.description) });

  return {
    title: str(raw.title, 200) || `${ctx.projectName} — Functional Specification`,
    brdVersion: ctx.brdVersion,
    overview: str(raw.overview, 4000) || `How the system behaves to meet each approved requirement of BRD v${ctx.brdVersion}.`,
    functions, screens, validations, integrations, nonFunctional,
    openQuestions: strs(raw.openQuestions, 60),
  };
}
