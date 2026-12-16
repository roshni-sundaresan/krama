import { LiveFilter } from "@/components/live-filter";
import type { ProjectType } from "@krama/shared";
import Link from "next/link";
import { DOMAIN_LABELS, type Domain } from "@krama/shared";
import { Chip, Empty, Flash, PageHead, Pipeline, type PipeStep, type SP } from "@/components/ui";
import { api } from "@/lib/api";
import { can, requireUser } from "@/lib/session";

const SHORT_TYPE: Record<ProjectType, string> = { STANDARD: "Full project", BRAND_REFRESH: "Brand refresh", UIUX_ONLY: "UI/UX only", DEVELOPMENT_ONLY: "Development only", TESTING_ONLY: "Testing only" };
interface Row { id: string; code: string; name: string; clientName: string; domain: Domain; platforms: string[]; pipeline: PipeStep[]; phaseLabel: string; gate: string; ba: string | null; projectType?: ProjectType; status?: "ACTIVE" | "CLOSED" | "CANCELLED" }
interface Inbox { items: { role: string; title: string; projectCode: string; href: string }[]; summary: { active: number; waiting: number; gates: number; openQuestions: number } }

export default async function ProjectsPage({ searchParams }: { searchParams: SP }) {
  const user = await requireUser();
  const q = String((await searchParams).q ?? "").toLowerCase();
  const consolidated = can(user, "project.viewAll");
  const [all, inbox] = await Promise.all([api<Row[]>("/projects"), api<Inbox>("/inbox")]);
  const rows = q ? all.filter((p) => `${p.name} ${p.code} ${p.clientName}`.toLowerCase().includes(q)) : all;
  if (!consolidated) return <MyProjects rows={rows} inbox={inbox} q={q} canCreate={can(user, "project.create")} searchParams={searchParams} />;
  const focus = all.find((p) => p.pipeline.some((s) => s.state === "waiting")) ?? all[0];
  const waiting = focus?.pipeline.find((s) => s.state === "waiting");

  return (
    <>
      <PageHead eyebrow="Super Admin · all projects" title="Consolidated dashboard">
        <LiveFilter className="row">
          <label className="sr-only" htmlFor="q">Search projects</label>
          <input id="q" name="q" className="input" placeholder="Search" defaultValue={q} style={{ width: 220 }} />
        </LiveFilter>
        {can(user, "project.create") && <Link href="/projects/new" className="btn primary">New project</Link>}
      </PageHead>
      <p className="muted" style={{ margin: "-10px 0 0" }}>Every project in Krama, with its status and progress. Other roles see only the projects they are tagged to.</p>
      <Flash searchParams={searchParams} />

      <section className="grid4" aria-label="Summary">
        {[
          ["Active projects", inbox.summary.active],
          ["Waiting for your approval", inbox.summary.waiting],
          ["Gates blocked", inbox.summary.gates],
          ["Open client questions", inbox.summary.openQuestions],
        ].map(([l, v]) => (
          <div key={l} className="card stat">
            <span className="small muted">{l}</span>
            <b>{v}</b>
          </div>
        ))}
      </section>

      {focus && (
        <section className="card col" style={{ gap: 14 }}>
          <div className="between">
            <h2>{focus.name}: phase pipeline</h2>
            {waiting ? <Chip tone="warn">Waiting: {waiting.label.toLowerCase()} · {waiting.status}</Chip> : <Chip tone="info">{focus.phaseLabel} · {focus.gate}</Chip>}
          </div>
          <Pipeline steps={focus.pipeline} projectId={focus.id} />
          <p className="small muted" style={{ margin: 0 }}>Each locked phase opens when Krama&apos;s gate check passes. Phases outside the project&apos;s engagement type are shown as not in scope.</p>
        </section>
      )}

      <div className="grid2" style={{ gridTemplateColumns: "minmax(0,2fr) minmax(0,1fr)" }}>
        <section className="card flush">
          <div style={{ padding: "16px 20px" }}><h2>All projects</h2></div>
          {rows.length === 0 ? (
            <div style={{ padding: "0 20px 20px" }}><Empty>{q ? "No project matches your search." : "No projects yet. A BA creates the first one with New project."}</Empty></div>
          ) : (
            <table className="t">
              <thead>
                <tr><th>Project</th><th>Status</th><th>Client</th><th>Current phase and progress</th><th>Gate</th><th>BA</th></tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td><Link href={`/projects/${p.id}`} style={{ fontWeight: 600 }}>{p.name}</Link><div className="tiny muted">{p.code}{p.projectType && p.projectType !== "STANDARD" ? ` · ${SHORT_TYPE[p.projectType]}` : ""}</div></td>
                    <td><Chip tone={p.status && p.status !== "ACTIVE" ? "grey" : "ok"}>{p.status === "CLOSED" ? "Inactive · closed" : p.status === "CANCELLED" ? "Inactive · cancelled" : "Active"}</Chip></td>
                    <td>{p.clientName}<div className="tiny muted">{DOMAIN_LABELS[p.domain]} · {p.platforms.join(", ")}</div></td>
                    <td>{p.phaseLabel}<Progress steps={p.pipeline} /></td>
                    <td><Chip tone={/block|reject|change/i.test(p.gate) ? "block" : /wait|pending|missing/i.test(p.gate) ? "warn" : /approved|signed|done/i.test(p.gate) ? "ok" : "info"}>{p.gate}</Chip></td>
                    <td className="small">{p.ba ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
        <section className="card col">
          <h2>Waiting on you</h2>
          {inbox.items.length === 0 ? (
            <Empty>Nothing needs your action right now.</Empty>
          ) : (
            inbox.items.map((i, n) => (
              <Link key={n} href={i.href} className="col" style={{ gap: 2, textDecoration: "none", color: "inherit", borderTop: n ? "1px solid var(--line-2)" : undefined, paddingTop: n ? 10 : 0 }}>
                <span className="tiny muted">{i.role}</span>
                <span style={{ fontWeight: 600 }}>{i.title}</span>
                <span className="tiny muted">{i.projectCode}</span>
              </Link>
            ))
          )}
        </section>
      </div>
    </>
  );
}

/** Everyone except the Super Admin: only the projects they are tagged to, each with what is waiting on them. */
async function MyProjects({ rows, inbox, q, canCreate, searchParams }: { rows: Row[]; inbox: Inbox; q: string; canCreate: boolean; searchParams: SP }) {
  const mine = (id: string, code: string) => inbox.items.filter((i) => (i as { projectId?: string }).projectId === id || i.projectCode === code).length;
  return (
    <>
      <PageHead title="My projects">
        <LiveFilter className="row">
          <label className="sr-only" htmlFor="q">Search projects</label>
          <input id="q" name="q" className="input" placeholder="Search" defaultValue={q} style={{ width: 220 }} />
        </LiveFilter>
        {canCreate && <Link href="/projects/new" className="btn primary">New project</Link>}
      </PageHead>
      <p className="muted" style={{ margin: "-10px 0 0" }}>The projects you are tagged to. Open one to see its status, approvals, blocked gates and open questions.</p>
      <Flash searchParams={searchParams} />
      {rows.length === 0 ? (
        <Empty>{q ? "No project matches your search." : "You are not on any project yet. A Super Admin adds you to a project's team."}</Empty>
      ) : (
        <section className="grid3" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))", gap: 16 }}>
          {rows.map((p) => {
            const n = mine(p.id, p.code);
            const done = p.pipeline.filter((s) => s.state === "done").length;
            const total = p.pipeline.filter((s) => s.state !== "later").length;
            return (
              <Link key={p.id} href={`/projects/${p.id}`} className="card col" style={{ gap: 8, textDecoration: "none", color: "inherit" }}>
                <div className="between" style={{ alignItems: "flex-start" }}>
                  <span className="col" style={{ gap: 0 }}><b style={{ fontSize: 16 }}>{p.name}</b><span className="tiny muted">{p.code} · {p.clientName}{p.projectType && p.projectType !== "STANDARD" ? ` · ${SHORT_TYPE[p.projectType]}` : ""}</span></span>
                  <Chip tone={p.status && p.status !== "ACTIVE" ? "grey" : "ok"}>{p.status === "CLOSED" ? "Closed" : p.status === "CANCELLED" ? "Cancelled" : "Active"}</Chip>
                </div>
                <span className="small">{p.phaseLabel} · <span className="muted">{p.gate}</span></span>
                <div aria-label={`${done} of ${total} phases done`} style={{ height: 6, borderRadius: 3, background: "var(--line)", overflow: "hidden" }}>
                  <span style={{ display: "block", height: "100%", width: `${total ? (done / total) * 100 : 0}%`, background: "var(--blue)" }} />
                </div>
                <span className="tiny muted">{done} of {total} phases done{n ? "" : " · nothing waiting on you"}</span>
                {n > 0 && <Chip tone="warn">{n} waiting on you</Chip>}
              </Link>
            );
          })}
        </section>
      )}
    </>
  );
}

function Progress({ steps }: { steps: PipeStep[] }) {
  const done = steps.filter((s) => s.state === "done").length;
  const total = steps.filter((s) => s.state !== "later").length;
  return (
    <div className="col" style={{ gap: 2, marginTop: 4 }}>
      <div style={{ height: 5, borderRadius: 3, background: "var(--line)", overflow: "hidden", width: 120 }}><span style={{ display: "block", height: "100%", width: `${total ? (done / total) * 100 : 0}%`, background: "var(--blue)" }} /></div>
      <span className="tiny muted">{done} of {total} phases</span>
    </div>
  );
}
