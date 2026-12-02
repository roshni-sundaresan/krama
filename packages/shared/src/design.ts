// UI/UX design phase: one design entry per FSD screen, checked against the Design guardrails
// (DES-G01..G03 in the catalog) before the UI/UX Lead approves and the client signs off.
import type { FsdContent, FsdFinding } from "./fsd.js";

export const DESIGN_STATES = ["empty", "loading", "error", "success"] as const;
export type DesignState = (typeof DESIGN_STATES)[number];

export interface DesignScreen {
  id: string; // DSN-001
  scrId: string; // FSD screen it designs (DES-G03 back-link)
  title: string;
  functionIds: string[];
  link?: string; // Figma frame or image
  prototypeLink?: string;
  states: Record<DesignState, boolean>;
  tokensOnly: boolean; // colours, type and spacing from design tokens (DES-G01)
  a11yNotes: string; // focus order, labels, contrast, screen reader text
  brief?: string; // AI-written design brief: layout, components, content, interactions and states
  ready: boolean; // designer marks it ready for hand-off
}

export interface DesignContent {
  fsdVersion: number; // version of what it was built from (FSD or brand brief); 0 when designers add the screens
  basis?: "FSD" | "BRIEF" | "NONE";
  designSystem?: string; // link to the design system / token library
  screens: DesignScreen[];
}

const pad = (n: number) => String(n).padStart(3, "0");
const noStates = (): Record<DesignState, boolean> => ({ empty: false, loading: false, error: false, success: false });

/** Where a design was built from, for display. */
export const designBasisLabel = (c: Pick<DesignContent, "basis" | "fsdVersion">) => (c.basis === "NONE" ? "screens added by the design team" : c.basis === "BRIEF" ? `brand brief v${c.fsdVersion}` : `FSD v${c.fsdVersion}`);

/** One design entry per FSD screen, carrying over any design link the BA already recorded. */
export function draftDesign(fsd: FsdContent, fsdVersion: number): DesignContent {
  return {
    fsdVersion,
    screens: fsd.screens.map((s, i) => ({
      id: `DSN-${pad(i + 1)}`,
      scrId: s.id,
      title: s.title,
      functionIds: s.functionIds,
      link: s.designLink,
      states: noStates(),
      tokensOnly: false,
      a11yNotes: "",
      ready: false,
    })),
  };
}

export const DESIGN_RULES: { id: string; level: "BLOCK" | "WARN"; title: string }[] = [
  { id: "DES-G03", level: "BLOCK", title: "Every screen links to its design, and back" },
  { id: "DES-G02", level: "BLOCK", title: "Each screen shows empty, loading, error and success states" },
  { id: "DES-G01", level: "BLOCK", title: "Colours, type and spacing come from the design tokens" },
  { id: "DES-G04", level: "WARN", title: "Accessibility notes on each screen" },
  { id: "DES-G05", level: "WARN", title: "Design system link recorded" },
  { id: "DES-G06", level: "BLOCK", title: "Every screen marked ready for hand-off" },
];

/** Accessibility notes block approval when the project requires accessibility; otherwise they warn. */
export function runDesignRuleChecks(c: DesignContent, fsdScreenIds: string[], opts: { accessibilityRequired?: boolean } = {}): FsdFinding[] {
  const out: FsdFinding[] = [];
  const add = (ruleId: string, detail: string, refs: string[], level?: "BLOCK" | "WARN") => {
    const r = DESIGN_RULES.find((x) => x.id === ruleId)!;
    if (refs.length) out.push({ ruleId, level: level ?? r.level, title: r.title, detail, refs });
  };
  const linked = new Set(c.screens.filter((s) => s.link?.trim()).map((s) => s.scrId));
  add("DES-G03", "Screens with no design link", c.screens.length === 0 ? ["add the screens to design"] : [...new Set([...fsdScreenIds.filter((id) => !linked.has(id)), ...c.screens.filter((s) => !s.link?.trim()).map((s) => s.scrId)])]);
  add("DES-G02", "Designs missing a state", c.screens.filter((s) => DESIGN_STATES.some((st) => !s.states[st])).map((s) => s.id));
  add("DES-G01", "Designs not confirmed as tokens-only", c.screens.filter((s) => !s.tokensOnly).map((s) => s.id));
  add("DES-G04", "Designs with no accessibility notes", c.screens.filter((s) => !s.a11yNotes.trim()).map((s) => s.id), opts.accessibilityRequired ? "BLOCK" : "WARN");
  add("DES-G05", "No design system link", c.designSystem?.trim() ? [] : ["design system"]);
  add("DES-G06", "Designs not ready for hand-off", c.screens.filter((s) => !s.ready).map((s) => s.id));
  return out;
}
