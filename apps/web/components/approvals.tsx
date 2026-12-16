import Link from "next/link";
import type { ReactNode } from "react";
import { APPROVAL_ACTION_LABEL, APPROVAL_ROUTE_LABEL, type ApprovalRoute } from "@krama/shared";
import { Chip, type Tone } from "@/components/ui";
import { load } from "@/lib/api";

export interface Person { id: string; name: string; email: string }
export interface Candidate extends Person { onProject: boolean; isMe: boolean; isSuperAdmin?: boolean }
export interface ApprovalItem {
  type: "BRD" | "FSD" | "UIUX_DESIGN" | "TEST_CASES";
  label: string;
  page: string;
  approverRole: string;
  document: null | {
    id: string; version: number; status: string; statusLabel: string;
    createdBy: Person | null; submittedBy: Person | null; approver: Person | null; alsoApprovers?: Person[]; approvedBy: Person | null;
    submittedAt: string | null; approvedAt: string | null; reviewNote: string | null;
  };
  signoff: null | { signedByName: string; signedByEmail: string; signedOn: string; note: string | null; evidenceName: string | null; recordedAt: string };
  can: { submit: boolean; decide: boolean; decideAs: ApprovalRoute | null; reassign: boolean; recordClient: boolean };
  candidates: Candidate[];
  history: { id: string; action: string; version: number; actor: Person | null; approver: Person | null; route: ApprovalRoute | null; note: string | null; data: Record<string, unknown>; at: string }[];
}
export interface ProjectApprovals { project: { id: string; name: string; code: string; clientName: string }; superAdminRoute: boolean; items: ApprovalItem[] }

export const loadApprovals = (projectId: string) => load<ProjectApprovals>(`/projects/${projectId}/approvals`).catch(() => null);

export function statusTone(status: string): Tone {
  return status === "CLIENT_SIGNED_OFF" || status === "APPROVED" ? "ok" : status === "CHANGES_REQUESTED" ? "warn" : status === "IN_REVIEW" ? "info" : "grey";
}

export const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");

/**
 * The approver dropdown: names and email addresses of the people with the approver role, project members first.
 * The browser keeps "Send for approval" from submitting until someone is chosen (required).
 */
export function ApproverSelect({ candidates, role, defaultId, name = "approverId", backups = true }: { candidates: Candidate[]; role: string; defaultId?: string | null; name?: string; backups?: boolean }) {
  if (!candidates.length) return <p className="small" style={{ margin: 0, color: "var(--danger)" }}>There is no {role} in Krama yet. Ask a Super Admin to add one before sending this for approval.</p>;
  return (
    <div className="col" style={{ gap: 8 }}>
      <label className="f">
        Approver ({role})
        <select name={name} className="input" required defaultValue={defaultId && candidates.some((c) => c.id === defaultId) ? defaultId : ""}>
          <option value="" disabled>Choose the {role}…</option>
          {candidates.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} — {c.email}{c.isSuperAdmin ? " · Super Admin" : ""}{c.isMe ? " (you: self-approval)" : ""}{c.onProject ? "" : " · not on this project"}
            </option>
          ))}
        </select>
      </label>
      {backups && candidates.length > 1 && name === "approverId" && (
        <fieldset className="col" style={{ gap: 4, border: "1px solid var(--line)", borderRadius: 8, padding: "8px 12px", margin: 0 }}>
          <legend className="small"><b>Also send to (optional)</b></legend>
          <span className="tiny muted">If the approver is away, tick backups. All of them are emailed and whichever is available first decides. Do not tick the main approver again.</span>
          {candidates.map((c) => (
            <label key={c.id} className="row small" style={{ gap: 6 }}>
              <input type="checkbox" name="alsoApproverIds" value={c.id} /> {c.name} — {c.email}{c.isSuperAdmin ? " · Super Admin" : ""}{c.isMe ? " (you)" : ""}
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}

/** One line on a document page: where the approval stands, with a link to the approval page. */
export function ApprovalStatusNote({ projectId, item }: { projectId: string; item: ApprovalItem | undefined }) {
  const d = item?.document;
  if (!item || !d || d.status === "DRAFTING") return null;
  const waiting = d.status === "IN_REVIEW" ? ` · waiting for ${d.approver ? [d.approver, ...(d.alsoApprovers ?? [])].map((x) => x.name).join(" or ") : `the ${item.approverRole}`}` : "";
  const by = d.approvedBy ?? d.approver;
  const approved = d.status === "APPROVED" || d.approvedAt ? ` · approved by ${by ? by.name : `the ${item.approverRole}`}${d.approvedAt ? ` on ${new Date(d.approvedAt).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}` : ""}` : "";
  return (
    <div className="notice between" style={{ gap: 8 }}>
      <span className="small"><b>Approval:</b> <Chip tone={statusTone(d.status)}>{d.statusLabel}</Chip> {item.label} v{d.version}{waiting}{approved}{d.status === "CHANGES_REQUESTED" && d.reviewNote ? ` · rework asked: ${d.reviewNote}` : ""}</span>
      <Link className="btn sm" href={`/projects/${projectId}/approvals#${item.type}`}>Go to approval page</Link>
    </div>
  );
}

export function ApprovalHistory({ item }: { item: ApprovalItem }) {
  if (!item.history.length) return <p className="tiny muted" style={{ margin: 0 }}>No approval activity yet.</p>;
  return (
    <div style={{ overflowX: "auto" }}>
      <table className="t">
        <thead><tr><th>When</th><th>Version</th><th>What</th><th>By</th><th>Approver</th><th>Comments</th></tr></thead>
        <tbody>
          {item.history.map((h) => {
            const d = h.data as { signedByName?: string; signedByEmail?: string; signedOn?: string; evidence?: boolean; by?: string };
            return (
              <tr key={h.id}>
                <td className="tiny">{when(h.at)}</td>
                <td>v{h.version}</td>
                <td>
                  {APPROVAL_ACTION_LABEL[h.action] ?? h.action}
                  {h.route && <> <Chip tone={h.route === "SELF" ? "info" : h.route === "SUPER_ADMIN" ? "warn" : "grey"}>{h.route === "LEAD" ? `${item.approverRole}` : APPROVAL_ROUTE_LABEL[h.route]}</Chip></>}
                </td>
                <td>{h.actor?.name ?? "—"}</td>
                <td>{h.approver?.name ?? "—"}</td>
                <td className="tiny">
                  {h.note ?? ""}
                  {h.action === "CLIENT_APPROVED" && <>{h.note ? " · " : ""}Signed by {d.signedByName} ({d.signedByEmail}) on {d.signedOn}{d.evidence ? " · evidence attached" : ""}</>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * "Send for approval" under a generated FSD or UI/UX design: the approver dropdown and the button, which stays
 * disabled while blocking rules remain. Shown again as "Resubmit for approval" after rework.
 */
export function SendForApprovalInline({ item, action, blocked, blockedHref }: { item: ApprovalItem | undefined; action: (fd: FormData) => Promise<void>; blocked?: ReactNode; blockedHref?: string }) {
  const d = item?.document;
  if (!item || !d || !item.can.submit) return null;
  const resubmit = d.status === "CHANGES_REQUESTED";
  const last = item.history.find((h) => h.approver)?.approver?.id ?? null;
  return (
    <form action={action} className="card col" style={{ gap: 8 }}>
      <b>{resubmit ? "Resubmit for approval" : "Send for approval"}</b>
      <span className="tiny muted">The {item.approverRole} you choose is emailed and decides: approve or request rework.{item.type === "FSD" ? " Choose yourself if you are the BA Lead and approve your own FSD (recorded as self-approval)." : ""}</span>
      <div className="row" style={{ gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
        <div style={{ minWidth: 320, flex: 1 }}><ApproverSelect candidates={item.candidates} role={item.approverRole} defaultId={last} /></div>
        <button className="btn primary" disabled={!!blocked || !item.candidates.length} aria-disabled={!!blocked || !item.candidates.length} title={typeof blocked === "string" ? blocked : undefined}>{resubmit ? "Resubmit for approval" : "Submit for approval"}</button>
      </div>
      {blocked && <span className="tiny" style={{ color: "var(--danger)" }}>{blocked}{blockedHref && <> <Link className="btn sm primary" href={blockedHref}>Fix the blocking issues →</Link></>}</span>}
    </form>
  );
}
