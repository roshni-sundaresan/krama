import { AI_FIXABLE_RULES } from "./ba-checks.js";

/** Guardrail rules a person can see on the BRD or FSD screen, with how each one gets fixed. */
export type DocKind = "BRD" | "FSD";
export type FixKind = "AI" | "MANUAL";
export type FsdTab = "functions" | "screens" | "validations" | "integrations";

export interface FixRoute {
  /** AI rewrites the document; a person edits the source data. */
  kind: FixKind;
  /** What the fix does, shown next to the issue. */
  how: string;
  /** Documents the fix carries into: the FSD is drafted from the BRD, so a BRD fix reaches both. */
  impact: DocKind[];
  /** Where a person fixes it by hand (FSD workspace tab). */
  tab?: FsdTab;
  /** The issue's ref names a card on that tab and can be linked straight to it. */
  anchor?: boolean;
}

/**
 * The remediation route for every rule that blocks a BRD or FSD. The AI can only rewrite text it was asked about
 * (`AI_FIXABLE_RULES`); the rest change source data (a confirmation, an answer, a screen field) and are manual.
 */
export const REMEDIATION: Record<string, FixRoute> = {
  // BRD — AI_fixable (see AI_FIXABLE_RULES)
  "BA-G01": { kind: "AI", how: "The AI adds the missing source quote", impact: ["BRD", "FSD"] },
  "BA-G05": { kind: "AI", how: "The AI writes the Given / When / Then criterion", impact: ["BRD", "FSD"] },
  "BA-G13": { kind: "AI", how: "The AI replaces the vague word with a measurable value", impact: ["BRD", "FSD"] },
  "BA-G09": { kind: "AI", how: "The AI adds the missing non-functional requirement", impact: ["BRD", "FSD"] },
  "BRD-G02": { kind: "AI", how: "The AI writes the missing BRD sections", impact: ["BRD", "FSD"] },
  // BRD — source data a person must settle
  "BA-G07": { kind: "MANUAL", how: "Answer the blocking client question, or accept its default", impact: ["BRD", "FSD"] },
  "BA-G10": { kind: "MANUAL", how: "Confirm the AI-drafted requirement, or edit it first", impact: ["BRD", "FSD"] },
  // FSD — the workspace holds the fix
  "FSD-G01": { kind: "AI", how: "Regenerate the FSD so the uncovered requirement gets a function", impact: ["FSD"], tab: "functions" },
  "FSD-G02": { kind: "MANUAL", how: "Give the function a BRD ID, or mark it technical", impact: ["FSD"], tab: "functions", anchor: true },
  "FSD-G03": { kind: "MANUAL", how: "Complete the screen fields: type, required flag and validation", impact: ["FSD"], tab: "screens", anchor: true },
  "FSD-G04": { kind: "MANUAL", how: "Add the validation's message ID and exact text", impact: ["FSD"], tab: "validations", anchor: true },
  "FSD-G05": { kind: "MANUAL", how: "Link the screen to its design: a Figma link, or the design made in Krama", impact: ["FSD"], tab: "screens", anchor: true },
  "FSD-G14": { kind: "MANUAL", how: "Choose whether the Figma link or the Krama design counts for the screen", impact: ["FSD"], tab: "screens", anchor: true },
  "FSD-G06": { kind: "MANUAL", how: "Give the integration a fallback", impact: ["FSD"], tab: "integrations", anchor: true },
  "FSD-G13": { kind: "MANUAL", how: "Confirm the AI-drafted function", impact: ["FSD"], tab: "functions", anchor: true },
};

/** How an issue is fixed; an unknown rule is treated as a manual fix in the document it was found on. */
export function remediationFor(rule: string, doc: DocKind): FixRoute {
  return REMEDIATION[rule] ?? {
    kind: "MANUAL",
    how: doc === "BRD" ? "Edit the requirement, statement or section in the BRD" : "Fix it in the FSD workspace",
    impact: doc === "BRD" ? ["BRD", "FSD"] : ["FSD"],
    tab: doc === "FSD" ? "functions" : undefined,
    anchor: true,
  };
}

/** "BRD + FSD" for the impact chip on an issue. */
export function impactLabel(impact: DocKind[]): string {
  return impact.join(" + ");
}

/** The AI can only be asked to fix rules it has an instruction for. */
export function aiFixable(rule: string): boolean {
  return rule in AI_FIXABLE_RULES;
}