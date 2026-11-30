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
];

/** Checks an FSD against its BRD. Returns one finding per failing rule, naming what fails. */
export function runFsdRuleChecks(c: FsdContent, approvedFrCodes: string[]): FsdFinding[] {
  const out: FsdFinding[] = [];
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
  add("FSD-G05", "Screens with no design link", c.screens.filter((s) => !s.designLink?.trim()).map((s) => s.id));
  add("FSD-G06", "Integrations with no fallback", c.integrations.filter((i) => !i.fallback.trim() || /to be confirmed/i.test(i.fallback)).map((i) => i.id));
  add("FSD-G07", "Functions with no exception path", c.functions.filter((f) => !f.exceptions.length).map((f) => f.id));
  add("FSD-G08", "Functions with no role", c.functions.filter((f) => !f.roles.length).map((f) => f.id));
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
