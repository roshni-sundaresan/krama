import Link from "next/link";
import type { ReactNode } from "react";
import { Chip, type Tone } from "@/components/ui";

export interface Finding { ruleId: string; level: "BLOCK" | "WARN"; title: string; detail: string; refs: string[] }

export const DOC_STATUS: Record<string, [string, Tone]> = {
  DRAFT: ["Draft", "grey"], CHANGES_REQUESTED: ["Changes requested", "warn"], IN_REVIEW: ["In review", "info"],
  APPROVED: ["Approved", "ok"], CLIENT_SIGNED_OFF: ["Client signed off", "ok"], SUPERSEDED: ["Superseded", "grey"],
};

export const editableStatus = (s: string) => s === "DRAFT" || s === "CHANGES_REQUESTED";

/** Title row content: name, version, status and Block / Warn counts. */
export function StageTitle({ name, version, status, findings }: { name: string; version: number; status: string; findings: Finding[] }) {
  const [label, tone] = DOC_STATUS[status] ?? [status, "grey"];
  const b = findings.filter((f) => f.level === "BLOCK").length;
  const w = findings.length - b;
  return (
    <span className="row" style={{ gap: 10, flexWrap: "wrap" }}>
      {name} v{version} <Chip tone={tone}>{label}</Chip>
      <Chip tone={b ? "block" : "ok"}>Block {b}</Chip>
      <Chip tone={w ? "warn" : "ok"}>Warn {w}</Chip>
    </span>
  );
}

export function RuleChecks({ findings, passText }: { findings: Finding[]; passText: string }) {
  return (
    <section className="card col">
      <h2>Rule checks</h2>
      {findings.length === 0 && <p className="small" style={{ margin: 0, color: "var(--success)" }}>{passText}</p>}
      {findings.map((f) => (
        <div key={f.ruleId} className="col" style={{ gap: 2 }}>
          <span className="small"><Chip tone={f.level === "BLOCK" ? "block" : "warn"}>{f.ruleId}</Chip> {f.title}</span>
          <span className="tiny muted">{f.detail}: {f.refs.slice(0, 8).join(", ")}{f.refs.length > 8 ? ` +${f.refs.length - 8}` : ""}</span>
        </div>
      ))}
    </section>
  );
}

/** Single-approver decision card (UI/UX Lead, Tech Architect, Lead Tester). */
export function ApprovalCard({ approverLabel, status, approvedBy, reviewNote, canDecide, action, approveLabel, after, approvers }: {
  approverLabel: string; status: string; approvedBy: string | null; reviewNote: string | null; canDecide: boolean;
  action: (fd: FormData) => Promise<void>; approveLabel: string; after?: ReactNode; approvers?: { name: string; email: string }[];
}) {
  return (
    <section className="card col">
      <h2>Approval</h2>
      <div className="between small">
        <span>{approverLabel}{approvedBy ? <span className="tiny muted"> · {approvedBy}</span> : null}</span>
        <Chip tone={status === "APPROVED" || status === "CLIENT_SIGNED_OFF" ? "ok" : status === "CHANGES_REQUESTED" ? "warn" : status === "IN_REVIEW" ? "info" : "grey"}>
          {status === "APPROVED" || status === "CLIENT_SIGNED_OFF" ? "Approved" : status === "CHANGES_REQUESTED" ? "Changes" : status === "IN_REVIEW" ? "To decide" : "Not submitted"}
        </Chip>
      </div>
      {approvers && approvers.length > 0 && <p className="small" style={{ margin: 0 }}>{status === "IN_REVIEW" ? "Sent to" : "Approver"}: {approvers.map((a, i) => <span key={a.email}>{i ? " or " : ""}<b>{a.name}</b> <span className="muted">({a.email})</span></span>)}</p>}
      {reviewNote && status !== "IN_REVIEW" && <p className="tiny muted" style={{ margin: 0 }}>Note: {reviewNote}</p>}
      {status === "IN_REVIEW" && canDecide && (
        <form action={action} className="col" style={{ gap: 8, borderTop: "1px solid var(--line)", paddingTop: 10 }}>
          <textarea name="note" className="input" rows={2} placeholder="Note (needed when requesting changes)" aria-label="Decision note" />
          <div className="row" style={{ gap: 8 }}>
            <button className="btn sm primary" name="decision" value="APPROVE">{approveLabel}</button>
            <button className="btn sm" name="decision" value="CHANGES">Request changes</button>
          </div>
        </form>
      )}
      {status === "IN_REVIEW" && !canDecide && <p className="tiny muted" style={{ margin: 0 }}>Waiting for the {approverLabel}.</p>}
      {after}
    </section>
  );
}

export function SignoffForm({ owner, action }: { owner: string; action: (fd: FormData) => Promise<void> }) {
  return (
    <form action={action} className="col" style={{ gap: 8 }}>
      <span className="tiny muted">Named owner: {owner}</span>
      <label className="f">Signed by (name)<input name="signedByName" className="input" required minLength={2} /></label>
      <label className="f">Their email<input name="signedByEmail" type="email" className="input" required /></label>
      <label className="f">Date signed<input name="signedOn" type="date" className="input" required /></label>
      <button className="btn sm primary" style={{ alignSelf: "flex-start" }}>Record client sign-off</button>
    </form>
  );
}

/** Shown before a phase can start. */
export function NotYet({ title, text, href, linkLabel, extra }: { title: string; text: string; href: string; linkLabel: string; extra?: ReactNode }) {
  return (
    <section className="card col" style={{ maxWidth: 760 }}>
      <h2>{title}</h2>
      <p className="muted" style={{ margin: 0 }}>{text}</p>
      {extra ? (
        <div className="col" style={{ gap: 8 }}>
          {extra}
          <Link className="btn" href={href} style={{ alignSelf: "flex-start" }}>{linkLabel}</Link>
        </div>
      ) : <Link className="btn" href={href} style={{ alignSelf: "flex-start" }}>{linkLabel}</Link>}
    </section>
  );
}

export const red = (t: ReactNode) => <span style={{ color: "var(--danger)" }}>{t}</span>;
