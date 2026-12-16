import { PageTabs } from "@/components/page-tabs";
import Link from "next/link";
import { BRAND_FLOW_LABELS, DOMAIN_LABELS, PROJECT_TYPE_LABELS, ROLE_LABELS, type Domain, type ProjectType, type Role } from "@krama/shared";
import { Chip, Empty, Flash, NotFound, PageHead, Pipeline, one, type PipeStep, type SP, type Tone } from "@/components/ui";
import { load } from "@/lib/api";
import { fmtDate } from "@/lib/format";

interface Overview {
  project: { id: string; code: string; name: string; clientName: string; status: "ACTIVE" | "CLOSED" | "CANCELLED"; closeReason: string | null; closedAt: string | null; projectType: ProjectType; brandFlow: "LIGHT" | "FULL" | null; domain: Domain; platforms: string[]; createdAt: string };
  phase: string; phaseLabel: string; pipeline: PipeStep[]; progress: { done: number; total: number }; nextPage: string;
  myActions: { role: string; title: string; href: string }[];
  pending: { what: string; waitingOn: string; since: string | null }[];
  blocked: { gate: string; reason: string }[];
  openQuestions: { code: string; question: string; severity: string; blocking: boolean }[];
  documents: { type: string; label: string; version: number; status: string; updatedAt: string }[];
  testing: { round: string | null; status: string | null; build: string; total: number; passed: number; failed: number; blocked: number; qcSignedOff: boolean } | null;
  team: { name: string; roles: Role[] }[];
  activity: { id: string; action: string; actorName: string; createdAt: string }[];
}

const DOC_STATUS: Record<string, [string, Tone]> = {
  DRAFTING: ["Drafting", "info"], DRAFT: ["Draft", "grey"], IN_REVIEW: ["In review", "info"], CHANGES_REQUESTED: ["Changes requested", "warn"], APPROVED: ["Approved", "ok"], CLIENT_SIGNED_OFF: ["Client signed off", "ok"],
};
const words = (a: string) => a.replace(/^[a-z]+\./, "").replace(/_/g, " ");

/** Project dashboard: what a person sees first when they open a project. The phase pages work as before. */
export default async function ProjectOverview({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const o = await load<Overview>(`/projects/${id}/overview`);
  if (!o) return <NotFound />;
  const p = o.project;
  const active = p.status === "ACTIVE";
  const sp = await searchParams;
  const view = ["documents", "questions", "activity"].includes(one(sp.view) ?? "") ? one(sp.view)! : "overview";
  const pct = o.progress.total ? Math.round((o.progress.done / o.progress.total) * 100) : 0;

  return (
    <>
      <PageHead
        eyebrow={`${p.code} · ${p.clientName}`}
        title={<span className="row" style={{ gap: 10 }}>{p.name} <Chip tone={active ? "ok" : "grey"}>{active ? "Active" : p.status === "CLOSED" ? "Inactive · closed" : "Inactive · cancelled"}</Chip></span>}
      >
        {active && <Link href={`/projects/${id}/${o.nextPage}`} className="btn primary">Continue: {o.phaseLabel}</Link>}
      </PageHead>
      <p className="muted" style={{ margin: "-10px 0 0" }}>
        {PROJECT_TYPE_LABELS[p.projectType]}{p.projectType === "BRAND_REFRESH" && p.brandFlow ? ` · ${BRAND_FLOW_LABELS[p.brandFlow]}` : ""} · {DOMAIN_LABELS[p.domain]} · {p.platforms.join(", ")} · started {fmtDate(p.createdAt)}
      </p>
      <Flash searchParams={searchParams} />

      <PageTabs base={`/projects/${id}`} active={view} tabs={[
        { key: "overview", label: "Overview" },
        { key: "documents", label: "Documents" },
        { key: "questions", label: "Questions and blockers", count: o.openQuestions.length + o.blocked.length, tone: "warn", hideZero: true },
        { key: "activity", label: "Activity and team" },
      ]} />
      {view === "overview" && (
        <>
      <section className="grid4" aria-label="Summary">
        {([
          ["Progress", `${pct}%`, `${o.progress.done} of ${o.progress.total} phases done`],
          ["Waiting on you", o.myActions.length, active ? "actions for your role" : "project is inactive"],
          ["Blocked gates", o.blocked.length, o.blocked.length ? o.blocked[0]!.gate : "none"],
          ["Open client questions", o.openQuestions.length, `${o.openQuestions.filter((q) => q.blocking).length} blocking`],
        ] as const).map(([l, v, hint]) => (
          <div key={l} className="card stat">
            <span className="small muted">{l}</span>
            <b>{v}</b>
            <span className="tiny muted">{hint}</span>
          </div>
        ))}
      </section>

      <section className="card col" style={{ gap: 14 }}>
        <div className="between"><h2>Phases</h2><Chip tone="info">Current: {o.phaseLabel}</Chip></div>
        <Pipeline steps={o.pipeline} projectId={id} />
      </section>

          <div className="grid2" style={{ gridTemplateColumns: "minmax(0,1fr) minmax(0,1fr)", alignItems: "start" }}>
        <section className="card col">
          <h2>Waiting on you</h2>
          {o.myActions.length === 0 ? <Empty>Nothing needs your action on this project.</Empty> : o.myActions.map((a, n) => (
            <Link key={n} href={a.href} className="between" style={{ textDecoration: "none", color: "inherit", borderTop: n ? "1px solid var(--line-2)" : undefined, paddingTop: n ? 10 : 0 }}>
              <span className="col" style={{ gap: 0 }}><span style={{ fontWeight: 600 }}>{a.title}</span><span className="tiny muted">{a.role}</span></span>
              <span className="small" style={{ color: "var(--blue)" }}>Open</span>
            </Link>
          ))}
        </section>

        <section className="card col">
          <h2>Pending approvals</h2>
          {o.pending.length === 0 ? <Empty>No approvals pending on this project.</Empty> : (
            <table className="t"><tbody>
              {o.pending.map((x, n) => <tr key={n}><td className="small"><b>{x.what}</b><div className="tiny muted">Waiting on {x.waitingOn}{x.since ? ` since ${fmtDate(x.since)}` : ""}</div></td></tr>)}
            </tbody></table>
          )}
        </section>
          </div>
        </>
      )}
      {view === "documents" && <div style={{ maxWidth: 820 }}>
        <section className="card col">
          <h2>Documents</h2>
          {o.documents.length === 0 ? <Empty>No documents yet.</Empty> : (
            <table className="t"><tbody>
              {o.documents.map((d) => {
                const [label, tone] = DOC_STATUS[d.status] ?? [d.status, "grey" as Tone];
                return <tr key={d.type}><td className="small"><b>{d.label}</b> v{d.version}<div className="tiny muted">updated {fmtDate(d.updatedAt)}</div></td><td style={{ textAlign: "right" }}><Chip tone={tone}>{label}</Chip></td></tr>;
              })}
            </tbody></table>
          )}
          {o.testing && (
            <p className="small" style={{ margin: 0, borderTop: "1px solid var(--line)", paddingTop: 10 }}>
              <b>Testing:</b> {o.testing.round ? `${o.testing.round} (${o.testing.status === "OPEN" ? "open" : "closed"}) · ${o.testing.passed} passed, ${o.testing.failed} failed, ${o.testing.blocked} blocked of ${o.testing.total}` : "no round yet"} · {o.testing.qcSignedOff ? <Chip tone="ok">QC signed off · build {o.testing.build}</Chip> : <Chip tone="grey">No QC sign-off</Chip>}
            </p>
          )}
        </section>
      </div>}
      {view === "questions" && <div className="col" style={{ gap: 12, maxWidth: 820 }}>
        <section className="card col">
          <h2>Blocked gates</h2>
          {o.blocked.length === 0 ? <Empty>No gate is blocked.</Empty> : o.blocked.map((b, n) => (
            <div key={n} className="row small" style={{ gap: 8, alignItems: "flex-start", flexWrap: "nowrap" }}>
              <Chip tone="warn">{b.gate}</Chip><span style={{ minWidth: 0 }}>{b.reason}</span>
            </div>
          ))}
        </section>

        <section className="card col">
          <div className="between"><h2>Open client questions</h2>{o.openQuestions.length > 0 && <Link className="small" href={`/projects/${id}/brd`}>Answer in the BRD</Link>}</div>
          {o.openQuestions.length === 0 ? <Empty>No open questions.</Empty> : o.openQuestions.slice(0, 6).map((q) => (
            <div key={q.code} className="col" style={{ gap: 2 }}>
              <span className="small"><b>{q.code}</b> {q.question}</span>
              <span className="tiny muted">{q.severity.toLowerCase()} severity{q.blocking ? " · blocking" : ""}</span>
            </div>
          ))}
          {o.openQuestions.length > 6 && <span className="tiny muted">+{o.openQuestions.length - 6} more</span>}
        </section>
      </div>}
      {view === "activity" && <div style={{ maxWidth: 820 }}>
        <section className="card col">
          <div className="between"><h2>Recent updates</h2><Link className="small" href={`/projects/${id}/team`}>Team ({o.team.length})</Link></div>
          {o.activity.length === 0 ? <Empty>No activity yet.</Empty> : o.activity.map((a) => (
            <div key={a.id} className="between small" style={{ gap: 8 }}>
              <span style={{ minWidth: 0 }}>{a.actorName || "Krama"}: {words(a.action)}</span>
              <span className="tiny muted" style={{ whiteSpace: "nowrap" }}>{fmtDate(a.createdAt)}</span>
            </div>
          ))}
          <span className="tiny muted">Team: {o.team.map((t) => `${t.name} (${t.roles.map((r) => ROLE_LABELS[r] ?? r).join(", ")})`).join("; ")}</span>
        </section>

      </div>}
    </>
  );
}
