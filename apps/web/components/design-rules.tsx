import type { ReactNode } from "react";
import { fixDesignBlocking, fixDesignRule } from "@/app/actions";
import { PendingButton } from "@/components/pending-button";
import { RuleFilter } from "@/components/rule-filter";
import { Chip } from "@/components/ui";
import type { Finding } from "@/components/stage";

const FIXABLE = ["DES-G01", "DES-G02", "DES-G03", "DES-G05", "DES-G06"];
const CONFIRM: Record<string, string> = {
  "DES-G01": "Colours, type and spacing use the design tokens only",
  "DES-G02": "Empty, loading, error and success states are designed",
  "DES-G06": "These screens are ready for hand-off",
};
const BUTTON: Record<string, string> = {
  "DES-G01": "Confirm tokens only", "DES-G02": "Confirm all four states", "DES-G03": "Add this link to every screen without one",
  "DES-G05": "Save design system link", "DES-G06": "Mark all ready",
};

/**
 * The design rule checks with the fix next to each one: view only the blocking rules, answer each (link, confirm) and clear
 * it in the same place, or answer all the blocking ones in one go. Confirming is the designer's statement that the design meets the rule.
 */
export function DesignRuleChecks({ findings, projectId, docId, canFix }: { findings: Finding[]; projectId: string; docId: string; canFix: boolean }): ReactNode {
  const blocking = findings.filter((f) => f.level === "BLOCK");
  const quick = canFix ? blocking.filter((f) => FIXABLE.includes(f.ruleId)) : [];
  const needLink = quick.find((f) => f.ruleId === "DES-G03");
  const confirms = quick.filter((f) => CONFIRM[f.ruleId]);
  return (
    <section className="card col" style={{ gap: 10 }} id="rule-checks">
      <h2>Rule checks</h2>
      {findings.length === 0 && <p className="small" style={{ margin: 0, color: "var(--success)" }}>All design rules pass.</p>}
      {findings.length > 0 && (
        <RuleFilter blocking={blocking.length} warnings={findings.length - blocking.length}>
          {quick.length > 1 && (
            <form action={fixDesignBlocking.bind(null, projectId, docId)} className="col" style={{ gap: 8, padding: 10, border: "1px solid var(--line)", borderRadius: 8 }}>
              <b className="small">Quick fix: answer all the blocking rules</b>
              {needLink && <label className="f">Figma file or frame link for the screens without one (DES-G03)<input name="link" type="url" className="input" placeholder="https://www.figma.com/…" /></label>}
              {confirms.map((f) => (
                <label key={f.ruleId} className="row small" style={{ gap: 6, alignItems: "flex-start", flexWrap: "nowrap" }}>
                  <input type="checkbox" name="rule" value={f.ruleId} style={{ marginTop: 3 }} />
                  <span>I confirm: {CONFIRM[f.ruleId]} <span className="tiny muted">({f.ruleId}, {f.refs.length} screen{f.refs.length === 1 ? "" : "s"})</span></span>
                </label>
              ))}
              <PendingButton className="btn sm primary" pendingText="Applying…">Fix the ticked rules</PendingButton>
              <span className="tiny muted">Each change is recorded in the history. Untick a rule if the design does not meet it yet.</span>
            </form>
          )}
          {findings.map((f) => (
            <div key={f.ruleId} className={`col lvl-${f.level}`} style={{ gap: 4 }}>
              <span className="small"><Chip tone={f.level === "BLOCK" ? "block" : "warn"}>{f.ruleId}</Chip> {f.title}</span>
              <span className="tiny muted">{f.detail}: {f.refs.slice(0, 8).join(", ")}{f.refs.length > 8 ? ` +${f.refs.length - 8}` : ""}</span>
              {canFix && FIXABLE.includes(f.ruleId) && (
                <form action={fixDesignRule.bind(null, projectId, docId, f.ruleId)} className="row" style={{ gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  {(f.ruleId === "DES-G03" || f.ruleId === "DES-G05") && <input name="value" type="url" required className="input" style={{ flex: "1 1 200px" }} placeholder={f.ruleId === "DES-G03" ? "Figma file or frame link" : "Design system link"} aria-label={f.title} />}
                  <PendingButton className="btn sm" pendingText="Applying…">{BUTTON[f.ruleId]}</PendingButton>
                </form>
              )}
            </div>
          ))}
        </RuleFilter>
      )}
    </section>
  );
}
