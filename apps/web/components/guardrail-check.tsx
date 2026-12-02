import { Chip } from "@/components/ui";
import type { GuardrailCheck } from "@krama/shared";

/** The guardrail check recorded when this version was generated (it runs at the end of every generation). */
export function GuardrailCheckNote({ check, doc }: { check?: GuardrailCheck | null; doc: string }) {
  if (!check) return null;
  const when = new Date(check.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return (
    <details className={`notice ${check.passed ? "ok" : "warn"}`} style={{ margin: 0 }}>
      <summary className="small" style={{ cursor: "pointer" }}>
        <b>Guardrail check on {doc}</b>{" "}
        {check.passed ? <Chip tone="ok">Passed</Chip> : <Chip tone="block">{check.block} blocking</Chip>}{" "}
        {check.warn > 0 && <Chip tone="warn">{check.warn} warning{check.warn === 1 ? "" : "s"}</Chip>}{" "}
        <span className="tiny muted">run at generation, {when}</span>
      </summary>
      {check.items.length === 0 ? (
        <p className="small" style={{ margin: "8px 0 0" }}>All guardrail rules are met.</p>
      ) : (
        <ul className="small bul" style={{ margin: "8px 0 0", paddingLeft: 18 }}>
          {check.items.map((i, n) => (
            <li key={n}><Chip tone={i.level === "BLOCK" ? "block" : "warn"}>{i.rule}</Chip> {i.text}{i.refs.length ? <span className="tiny muted"> · {i.refs.slice(0, 8).join(", ")}{i.refs.length > 8 ? ` +${i.refs.length - 8}` : ""}</span> : null}</li>
          ))}
        </ul>
      )}
      {!check.passed && <p className="tiny muted" style={{ margin: "6px 0 0" }}>Blocking items must be fixed (or confirmed) before the document can be submitted. The live rule checks on this page update as you edit.</p>}
    </details>
  );
}
