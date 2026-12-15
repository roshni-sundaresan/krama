import Link from "next/link";
import type { ReactNode } from "react";
import { impactLabel, remediationFor, type DocKind } from "@krama/shared";
import { Chip } from "@/components/ui";
import { RuleFilter } from "@/components/rule-filter";

export interface GuardrailIssue {
  rule: string;
  level: "BLOCK" | "WARN";
  text: string;
  refs: string[];
}

/** Where a manual fix lives, for an FSD issue whose ref names a card. */
function manualHref(doc: DocKind, projectId: string, rule: string, ref: string): string | undefined {
  const route = remediationFor(rule, doc);
  if (!route.anchor) return undefined;
  if (doc === "BRD") return ref.startsWith("Section") || ref === "Document" ? undefined : `#${ref}`;
  // A field that points at a missing validation refs "SCR-1:PAN" — the fix is a validation row, not the screen.
  if (rule === "FSD-G04" && ref.includes(":")) return `/projects/${projectId}/fsd?t=validations#val-add`;
  return `/projects/${projectId}/fsd?t=${route.tab ?? "functions"}#${ref}`;
}

/**
 * The blocking guardrail issues on a BRD or FSD, each with the way it is fixed: the AI rewrites the document, or a
 * person changes the source data (a confirmation, an answer, a screen field). The list rerenders as the fixes are
 * saved, so a cleared issue disappears and Submit becomes available; the reason approval is locked is stated here
 * rather than left to a disabled button.
 */
export function GuardrailRemediation({ doc, projectId, issues, editable, ai, recheck, extra, inline, bulk }: {
  doc: DocKind;
  projectId: string;
  issues: GuardrailIssue[];
  editable: boolean;
  /** The AI fix control (a form or the regenerate dialog), when this document has AI-fixable issues. */
  ai?: ReactNode;
  /** The "revalidate" control. */
  recheck?: ReactNode;
  /** Page-specific next step, shown once nothing blocks (for example redrafting the FSD from a changed BRD). */
  extra?: ReactNode;
  /** Quick fix shown under an issue: answer it and clear it right here. */
  inline?: (issue: GuardrailIssue) => ReactNode;
  /** One-click fixes for a whole group of issues (for example confirm every AI-drafted item). */
  bulk?: ReactNode;
}) {
  const blocks = issues.filter((i) => i.level === "BLOCK");
  const warns = issues.filter((i) => i.level === "WARN");
  if (!blocks.length && !warns.length) return <>{extra}</>;
  const aiIssues = blocks.filter((i) => remediationFor(i.rule, doc).kind === "AI");
  const impacts = [...new Set(blocks.flatMap((i) => remediationFor(i.rule, doc).impact))];
  const other = doc === "BRD" ? "FSD" : "BRD";

  return (
    <section id="guardrails" className={`card col ${blocks.length ? "guardrail-block" : ""}`} style={{ gap: 10 }} aria-label="Guardrail remediation">
      <div className="between" style={{ gap: 8, flexWrap: "wrap" }}>
        <h2 style={{ margin: 0 }}>Fix blocking issues</h2>
        <span className="row" style={{ gap: 6 }}>
          {blocks.length ? <Chip tone="block">{blocks.length} blocking</Chip> : <Chip tone="ok">No blocking issues</Chip>}
          {warns.length > 0 && <Chip tone="warn">{warns.length} warning{warns.length === 1 ? "" : "s"}</Chip>}
        </span>
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        {blocks.length
          ? `${doc} approval stays locked until ${blocks.length === 1 ? "this issue is" : "these issues are"} cleared. Fix each one below; this list and the Submit button update as soon as you save.`
          : "Nothing blocks approval. Warnings do not stop submission."}
        {blocks.length > 0 && <> Impact of these fixes: <b>{impactLabel(impacts)}</b>{impacts.includes("BRD") && impacts.includes("FSD") ? " — the FSD is drafted from the BRD, so a BRD fix carries into it." : ""}</>}
      </p>

      {ai && aiIssues.length > 0 && editable && (
        <div className="notice info between" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <span className="small">
            <b>The AI can fix {aiIssues.length} of these</b> ({[...new Set(aiIssues.map((i) => i.rule))].join(", ")}): {[...new Set(aiIssues.map((i) => remediationFor(i.rule, doc).how))].join("; ")}. It rewrites only the affected parts as a new version and keeps the rest.
          </span>
          {ai}
        </div>
      )}

      {editable && bulk}

      <RuleFilter blocking={blocks.length} warnings={warns.length}>
      {blocks.length > 0 && (
        <ul className="col lvl-BLOCK" style={{ gap: 8, margin: 0, padding: 0, listStyle: "none" }}>
          {blocks.map((i, n) => {
            const route = remediationFor(i.rule, doc);
            const href = editable && route.kind === "MANUAL" ? manualHref(doc, projectId, i.rule, i.refs[0] ?? "") : undefined;
            return (
              <li key={`${i.rule}-${n}`} className="issue" style={{ padding: "10px 0", borderTop: n ? "1px solid var(--line)" : "none" }}>
                <div className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  <Chip tone="block">{i.rule}</Chip>
                  <span className="small">{i.text}</span>
                  <Chip tone="grey">{impactLabel(route.impact)}</Chip>
                </div>
                {i.refs.length > 0 && (
                  <div className="tiny muted" style={{ marginTop: 4 }}>{i.refs.slice(0, 10).join(", ")}{i.refs.length > 10 ? ` +${i.refs.length - 10}` : ""}</div>
                )}
                <div className="row" style={{ gap: 8, marginTop: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <span className="small muted">{route.how}{route.kind === "AI" ? " — the AI fix above covers it." : "."}</span>
                  {href && !(editable && inline?.(i)) ? <Link className="btn sm" href={href}>Fix manually</Link> : null}
                </div>
                {editable && inline?.(i)}
              </li>
            );
          })}
        </ul>
      )}

      {warns.length > 0 && (
        <details className="lvl-WARN">
          <summary className="small" style={{ cursor: "pointer" }}><b>{warns.length} warning{warns.length === 1 ? "" : "s"}</b> (do not block approval; click to show)</summary>
          <ul className="small bul" style={{ margin: "8px 0 0", paddingLeft: 18 }}>
            {warns.map((i, n) => (
              <li key={`${i.rule}-${n}`}><Chip tone="warn">{i.rule}</Chip> {i.text}{i.refs.length ? <span className="tiny muted"> · {i.refs.slice(0, 8).join(", ")}</span> : null}</li>
            ))}
          </ul>
        </details>
      )}
      </RuleFilter>

      <div className="row between" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <span className="tiny muted">Submit runs these checks again; nothing is sent while an issue blocks{other === "FSD" && doc === "BRD" ? `, and the ${other} is redrafted after a BRD change` : ""}.</span>
        {editable && recheck}
      </div>
      {extra}
    </section>
  );
}