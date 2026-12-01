import { PROJECT_TYPE_LABELS, ROLE_LABELS, type Role } from "@krama/shared";
import { addMember, closeProject, deleteProject, removeMember, reopenProject } from "@/app/actions";
import { Chip, Flash, NotFound, PageHead, type SP } from "@/components/ui";
import { api, load } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import { can, requireUser } from "@/lib/session";
import type { Person, Project } from "@/lib/types";

type P = Project & { status: "ACTIVE" | "CLOSED" | "CANCELLED"; closedAt: string | null; closeReason: string | null };

/** Who is on the project, and (Super Admin) closing, reopening or deleting it. */
export default async function TeamPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const user = await requireUser();
  const p = await load<P>(`/projects/${id}`);
  if (!p) return <NotFound />;
  const assign = can(user, "project.assign") && p.status === "ACTIVE";
  const admin = can(user, "project.close");
  const people = assign ? await api<Person[]>("/people").catch(() => [] as Person[]) : [];
  const memberIds = new Set(p.members.map((m) => m.userId));
  const assignable = people.filter((u) => !memberIds.has(u.id));
  const back = `/projects/${id}/team`;

  return (
    <>
      <PageHead eyebrow={`${p.name} · ${PROJECT_TYPE_LABELS[p.projectType ?? "STANDARD"]}`} title="Team and access">
        <Chip tone={p.status === "ACTIVE" ? "ok" : "grey"}>{p.status === "ACTIVE" ? "Open" : p.status === "CLOSED" ? "Closed" : "Cancelled"}</Chip>
      </PageHead>
      <Flash searchParams={searchParams} />

      <div className="grid2" style={{ gridTemplateColumns: "minmax(0,3fr) minmax(0,2fr)", alignItems: "start" }}>
        <section className="card col">
          <div className="between"><h2>People on this project ({p.members.length})</h2><span className="tiny muted">Only these people (and Tech Architects and Super Admins) can see the project</span></div>
          <table className="t">
            <thead><tr><th>Name</th><th>Roles</th><th>Added</th>{assign && <th />}</tr></thead>
            <tbody>
              {p.members.map((m) => (
                <tr key={m.userId}>
                  <td>{m.user.name}<div className="tiny muted">{m.user.email}</div></td>
                  <td className="small">{(m.user.roles as Role[]).map((r) => ROLE_LABELS[r] ?? r).join(", ")}</td>
                  <td className="small muted">{fmtDate((m as unknown as { createdAt: string }).createdAt)}</td>
                  {assign && <td><form action={removeMember.bind(null, id, m.userId, back)}><button className="btn sm danger">Remove</button></form></td>}
                </tr>
              ))}
            </tbody>
          </table>
          {assign && (assignable.length > 0 ? (
            <form action={addMember.bind(null, id, back)} className="row">
              <label className="sr-only" htmlFor="userId">Person</label>
              <select id="userId" name="userId" className="input" style={{ maxWidth: 360 }}>
                {assignable.map((u) => <option key={u.id} value={u.id}>{u.name} · {u.roles.map((r) => ROLE_LABELS[r] ?? r).join(", ")}</option>)}
              </select>
              <button className="btn primary">Add to project</button>
            </form>
          ) : <p className="small muted" style={{ margin: 0 }}>Everyone with access to Krama is already on this project. Add new people in Access administration first.</p>)}
          {!assign && p.status === "ACTIVE" && <p className="tiny muted" style={{ margin: 0 }}>A Super Admin or Tech Architect adds and removes people.</p>}
        </section>

        {admin && (
          <section className="card col">
            <h2>Project status</h2>
            {p.status === "ACTIVE" ? (
              <form action={closeProject.bind(null, id)} className="col" style={{ gap: 8 }}>
                <p className="small muted" style={{ margin: 0 }}>Closing keeps the project visible to its team but read-only. You can reopen it later.</p>
                <div className="row" style={{ gap: 14 }}>
                  <label className="row small" style={{ gap: 6 }}><input type="radio" name="status" value="CLOSED" defaultChecked />Closed (work finished)</label>
                  <label className="row small" style={{ gap: 6 }}><input type="radio" name="status" value="CANCELLED" />Cancelled</label>
                </div>
                <label className="f">Reason<textarea name="reason" className="input" rows={3} required minLength={10} placeholder="For example: delivered and signed off by the client on 28 Nov" /></label>
                <button className="btn sm" style={{ alignSelf: "flex-start" }}>Close project</button>
              </form>
            ) : (
              <form action={reopenProject.bind(null, id)} className="col" style={{ gap: 8 }}>
                <p className="small" style={{ margin: 0 }}>{p.status === "CLOSED" ? "Closed" : "Cancelled"} on {fmtDate(p.closedAt)}: {p.closeReason}</p>
                <label className="f">Reason to reopen<textarea name="reason" className="input" rows={2} required minLength={10} /></label>
                <button className="btn sm" style={{ alignSelf: "flex-start" }}>Reopen project</button>
              </form>
            )}
            <details style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
              <summary className="small" style={{ cursor: "pointer", color: "var(--danger)" }}>Delete project</summary>
              <form action={deleteProject.bind(null, id)} className="col" style={{ gap: 8, marginTop: 8 }}>
                <p className="small muted" style={{ margin: 0 }}>The project disappears for everyone. Its documents and audit trail are kept for compliance and cannot be removed.</p>
                <label className="f">Reason<textarea name="reason" className="input" rows={2} required minLength={10} placeholder="For example: created by mistake; duplicate of LOP" /></label>
                <label className="f"><span>Type the project code <b>{p.code}</b> to confirm</span><input name="confirmCode" className="input" required autoComplete="off" /></label>
                <button className="btn sm danger" style={{ alignSelf: "flex-start" }}>Delete project</button>
              </form>
            </details>
          </section>
        )}
      </div>
    </>
  );
}
