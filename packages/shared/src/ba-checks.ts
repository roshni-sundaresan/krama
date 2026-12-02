// Requirement and BRD guardrail checks run by Krama at submission (BA blueprint section 6, BRD-G rules).
import type { AcceptanceCriterion, Citation, DocumentContent, Lens } from "./artefacts.js";
import { BRD_SECTIONS } from "./artefacts.js";

export const VAGUE_WORDS = [
  "fast",
  "quick",
  "quickly",
  "user-friendly",
  "user friendly",
  "easy",
  "simple",
  "etc",
  "as needed",
  "as appropriate",
  "appropriate",
  "tbd",
  "and/or",
  "seamless",
  "seamlessly",
  "real-time",
  "real time",
  "automated",
  "intelligent",
  "all formats",
  "offline mode",
  "robust",
];

const VAGUE_RE = new RegExp(`(^|[^a-z])(${VAGUE_WORDS.map((w) => w.replace(/[/-]/g, "\\$&")).join("|")})(?=[^a-z]|$)`, "i");

export function findVagueWord(text: string): string | null {
  const m = VAGUE_RE.exec(text);
  return m?.[2] ?? null;
}

export type CheckSeverity = "CRITICAL_BLOCKER" | "HIGH" | "MEDIUM" | "LOW";

export interface RuleFinding {
  rule: string;
  severity: CheckSeverity;
  ref: string;
  message: string;
  quote?: string;
}

export interface ReqForCheck {
  code: string;
  description: string;
  type: "FUNCTIONAL" | "NON_FUNCTIONAL" | "CONSTRAINT";
  citations: Citation[];
  acceptanceCriteria: AcceptanceCriterion[];
  aiDrafted: boolean;
  confirmed: boolean;
}

export interface FindingForCheck {
  code: string;
  lens: Lens;
  severity: "LOW" | "MEDIUM" | "HIGH";
  blocking: boolean;
  status: string;
  question: string;
}

const NFR_TOPICS: [string, RegExp][] = [
  ["performance", /\b(performance|response time|latency|throughput|seconds?|concurren)/i],
  ["security", /\b(secur|authenti|authori|encrypt|mfa|access control|vapt|owasp)/i],
  ["accessibility", /\b(accessib|wcag|gigw|screen reader)/i],
  ["data retention", /\b(retention|retain|purge|archiv|delete after)/i],
];

/** BA-G01, G05, G07, G09, G10, G13 and BRD-G02. */
export function runBrdRuleChecks(input: {
  requirements: ReqForCheck[];
  findings: FindingForCheck[];
  document: DocumentContent | null;
}): RuleFinding[] {
  const out: RuleFinding[] = [];
  for (const r of input.requirements) {
    if (r.citations.length === 0)
      out.push({ rule: "BA-G01", severity: "CRITICAL_BLOCKER", ref: r.code, message: "Requirement has no source.", quote: r.description });
    if (r.type === "FUNCTIONAL" && r.acceptanceCriteria.length === 0)
      out.push({ rule: "BA-G05", severity: "HIGH", ref: r.code, message: "Functional requirement has no Given / When / Then criterion.", quote: r.description });
    if (r.aiDrafted && !r.confirmed)
      out.push({ rule: "BA-G10", severity: "HIGH", ref: r.code, message: "AI-drafted requirement not yet confirmed by a BA.", quote: r.description });
    const vague = findVagueWord(r.description);
    if (vague) out.push({ rule: "BA-G13", severity: "MEDIUM", ref: r.code, message: `Vague word "${vague}"; state a measurable value.`, quote: r.description });
  }
  for (const f of input.findings) {
    if (f.status === "OPEN" && f.blocking)
      out.push({ rule: "BA-G07", severity: "CRITICAL_BLOCKER", ref: f.code, message: `Blocking question unresolved: ${f.question}` });
  }
  const corpus = input.requirements.map((r) => r.description).join(" ");
  for (const [topic, re] of NFR_TOPICS) {
    if (!re.test(corpus))
      out.push({ rule: "BA-G09", severity: "HIGH", ref: "Section 12", message: `No ${topic} requirement stated, and not marked not applicable.` });
  }
  if (input.document) {
    const headings = input.document.sections.map((s) => s.heading.toLowerCase());
    const missing = BRD_SECTIONS.filter((h) => !headings.some((x) => x.includes(h.toLowerCase())));
    if (missing.length) out.push({ rule: "BRD-G02", severity: "HIGH", ref: "Document", message: `Missing sections: ${missing.join(", ")}.` });
  } else {
    out.push({ rule: "BRD-G02", severity: "CRITICAL_BLOCKER", ref: "Document", message: "No BRD draft exists." });
  }
  return out;
}

export type AuditStatus = "READY_FOR_FSD" | "NEEDS_CLARIFICATION" | "BLOCKED_HIGH_RISK";

/** Combine Krama rule findings with the AI Deep Audit status (BRD-G11). */
export function overallAuditStatus(rules: RuleFinding[], aiStatus: AuditStatus, aiCritical: number): AuditStatus {
  if (aiStatus === "BLOCKED_HIGH_RISK" || aiCritical > 0 || rules.some((r) => r.severity === "CRITICAL_BLOCKER")) return "BLOCKED_HIGH_RISK";
  if (aiStatus === "NEEDS_CLARIFICATION" || rules.some((r) => r.severity === "HIGH")) return "NEEDS_CLARIFICATION";
  return "READY_FOR_FSD";
}

// ---------- Guardrail check recorded with every generated document ----------

/** Result of the guardrail check that runs on every generated (or regenerated) document. */
export interface GuardrailCheck {
  at: string;
  passed: boolean;
  block: number;
  warn: number;
  /** One line per rule that is not met, with the items it concerns. */
  items: { rule: string; level: "BLOCK" | "WARN"; text: string; refs: string[] }[];
}

/** BRD findings (BA-Gxx): critical and high count as blocking, medium as a warning. */
export function brdGuardrailCheck(findings: RuleFinding[]): GuardrailCheck {
  const byRule = new Map<string, { rule: string; level: "BLOCK" | "WARN"; text: string; refs: string[] }>();
  for (const f of findings) {
    const level = f.severity === "MEDIUM" ? "WARN" : "BLOCK";
    const k = `${f.rule}|${f.message}`;
    const cur = byRule.get(k) ?? { rule: f.rule, level, text: f.message, refs: [] };
    cur.refs.push(f.ref);
    byRule.set(k, cur);
  }
  const items = [...byRule.values()];
  const block = items.filter((i) => i.level === "BLOCK").length;
  return { at: new Date().toISOString(), passed: block === 0, block, warn: items.length - block, items };
}

/** FSD, UI/UX, API and test case findings (FSD-Gxx, DES-Gxx, API-Gxx, TST-Gxx). */
export function stageGuardrailCheck(findings: { ruleId: string; level: "BLOCK" | "WARN"; title: string; refs: string[] }[]): GuardrailCheck {
  const items = findings.map((f) => ({ rule: f.ruleId, level: f.level, text: f.title, refs: f.refs }));
  const block = items.filter((i) => i.level === "BLOCK").length;
  return { at: new Date().toISOString(), passed: block === 0, block, warn: items.length - block, items };
}

/** One line for logs, emails and the chat. */
export function guardrailCheckLine(doc: string, c: GuardrailCheck): string {
  if (c.passed && c.warn === 0) return `Guardrail check on ${doc}: passed, no findings.`;
  const rules = c.items.filter((i) => i.level === "BLOCK").map((i) => i.rule);
  return `Guardrail check on ${doc}: ${c.passed ? "passed" : `${c.block} blocking`}${c.warn ? `, ${c.warn} warning${c.warn === 1 ? "" : "s"}` : ""}${rules.length ? ` (${[...new Set(rules)].join(", ")}). Blocking items must be fixed before submission.` : "."}`;
}

/** Guardrail rules the AI can fix on its own; the others need a person (confirming requirements, answering questions). */
export const AI_FIXABLE_RULES: Record<string, string> = {
  "BA-G01": "add the source quote",
  "BA-G05": "add Given / When / Then",
  "BA-G13": "replace vague words with measurable values",
  "BA-G09": "add the missing non-functional requirement",
  "BRD-G02": "write the missing sections",
};

export interface GuardrailFixPlan {
  /** The issues the AI is asked to fix. */
  issues: { rule: string; refs: string[]; text: string }[];
  /** Requirements to rewrite. */
  requirementCodes: string[];
  /** BRD sections to rewrite (blueprint headings); the rest are kept as they are. */
  sections: string[];
  /** Issues only a person can settle, for example AI-drafted requirements still to confirm. */
  forPeople: { rule: string; refs: string[]; text: string }[];
}

/** What "Fix guardrail issues" would change for a BRD, given its last guardrail check. */
export function guardrailFixPlan(check: GuardrailCheck | null | undefined, document?: { sections: { heading: string; statements: unknown[] }[] }): GuardrailFixPlan {
  const items = check?.items ?? [];
  const issues: GuardrailFixPlan["issues"] = items.filter((i) => i.rule in AI_FIXABLE_RULES).map(({ rule, refs, text }) => ({ rule, refs, text }));
  const forPeople: GuardrailFixPlan["forPeople"] = items.filter((i) => !(i.rule in AI_FIXABLE_RULES)).map(({ rule, refs, text }) => ({ rule, refs, text }));
  const requirementCodes = [...new Set(issues.filter((i) => ["BA-G01", "BA-G05", "BA-G13"].includes(i.rule)).flatMap((i) => i.refs))];
  const sections = new Set<string>();
  if (issues.some((i) => i.rule === "BA-G09")) sections.add("Non-functional requirements");
  const have = (document?.sections ?? []).filter((s) => s.statements.length > 0).map((s) => s.heading.toLowerCase());
  if (document) for (const h of BRD_SECTIONS) if (!have.some((x) => x.includes(h.toLowerCase()))) sections.add(h);
  if (sections.size && !issues.some((i) => i.rule === "BRD-G02") && [...sections].some((s) => s !== "Non-functional requirements"))
    issues.push({ rule: "BRD-G02", refs: ["Document"], text: `Empty sections: ${[...sections].filter((s) => s !== "Non-functional requirements").join(", ")}.` });
  return { issues, requirementCodes, sections: BRD_SECTIONS.filter((h) => sections.has(h)), forPeople };
}
