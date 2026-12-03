import Link from "next/link";
import { Chip, Empty, PageHead } from "@/components/ui";
import { when } from "@/components/approvals";
import { load } from "@/lib/api";
import { requireUser } from "@/lib/session";

interface Row {
  kind: "approve" | "client" | "rework"; id: string; type: string; label: string; statusLabel: string;
  project: { id: string; name: string; code: string };
  submittedBy: string | null; approver: string | null; assignedToMe: boolean; self: boolean; since: string; note: string | null;
}
interface Pending { superAdminRoute: boolean; approve: Row[]; client: Row[]; rework: Row[] }

/** Pending approvals (spec 11): what is waiting on the signed-in person across their projects. */
export default async function PendingApprovalsPage() {
  await requireUser();
  const data = await load<Pending>("/approvals/pending").catch(() => null);
  const mine = data?.approve.filter((r) => r.assignedToMe || !r.approver) ?? [];
  const others = data?.approve.filter((r) => !r.assignedToMe && r.approver) ?? [];
  const list = (rows: Row[], empty: string, action: (r: Row) => string) =>
    rows.length === 0 ? <Empty>{empty}</Empty> : (
      <table className="t">
        <thead><tr><th>Project</th><th>Document</th><th>Status</th><th>Sent by</th><th>Approver</th><th>Since</th><th /></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.kind}-${r.id}`}>
              <td><b>{r.project.code}</b> <span className="tiny muted">{r.project.name}</span></td>
              <td>{r.label}{r.self && <> <Chip tone="info">Your own</Chip></>}</td>
              <td><Chip tone={r.kind === "rework" ? "warn" : r.kind === "client" ? "ok" : "info"}>{r.statusLabel}</Chip>{r.kind === "rework" && r.note ? <div className="tiny muted">{r.note}</div> : null}</td>
              <td>{r.submittedBy ?? "—"}</td>
              <td>{r.approver ?? "Any"}</td>
              <td className="tiny">{when(r.since)}</td>
              <td><Link className="btn sm" href={r.kind === "rework" ? `/projects/${r.project.id}/${r.type === "UIUX_DESIGN" ? "design" : r.type.toLowerCase()}` : `/projects/${r.project.id}/approvals#${r.type}`}>{action(r)}</Link></td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  return (
    <>
      <PageHead eyebrow="Overview" title="Pending approvals" />
      {!data ? <div className="card"><Empty>Could not load approvals.</Empty></div> : (
        <>
          <section className="card col">
            <h2>Waiting for your approval ({mine.length})</h2>
            {list(mine, "Nothing is waiting for your approval.", (r) => (r.self ? "Review your own" : "Review"))}
          </section>
          {data.superAdminRoute && (
            <section className="card col">
              <h2>Waiting for other approvers ({others.length})</h2>
              <p className="tiny muted" style={{ margin: 0 }}>As Super Admin you can step in: approve, request rework or hand the approval to someone else when the approver is unavailable.</p>
              {list(others, "No other approvals are pending.", () => "Step in")}
            </section>
          )}
          {data.client.length > 0 && (
            <section className="card col">
              <h2>Client approval to record ({data.client.length})</h2>
              <p className="tiny muted" style={{ margin: 0 }}>Approved internally; record the client&apos;s approval once it has arrived by email or another agreed channel.</p>
              {list(data.client, "", () => "Record")}
            </section>
          )}
          {data.rework.length > 0 && (
            <section className="card col">
              <h2>Rework requested on your documents ({data.rework.length})</h2>
              {list(data.rework, "", () => "Revise")}
            </section>
          )}
        </>
      )}
    </>
  );
}
