import Link from "next/link";
import { outOfScope } from "@/components/scope";
import { DownloadMenu } from "@/components/menu";
import { AutoRefresh } from "@/components/nav";
import { Chip, Flash, NotFound, PageHead, type SP, type Tone } from "@/components/ui";
import { loadSummary, WorkflowSteps, type DocSummary } from "@/components/workflow-steps";
import { fmtDate } from "@/lib/format";

const STATUS: Record<string, [string, Tone]> = {
  DRAFT: ["Draft", "grey"], IN_REVIEW: ["In review", "info"], CHANGES_REQUESTED: ["Changes requested", "warn"],
  APPROVED: ["Approved", "ok"], CLIENT_SIGNED_OFF: ["Client signed off", "ok"], SUPERSEDED: ["Superseded", "grey"],
};
const engine = (g: { provider?: string; model?: string } | null) => (!g?.provider || g.provider === "stub" || g.provider === "krama-rules" ? "placeholder rules" : `${g.provider}${g.model ? ` · ${g.model}` : ""}`);

function Card({ title, state, doc, viewHref, workspaceHref, downloads, extra }: {
  title: string;
  state: { label: string; tone: Tone };
  doc: { version: number; status: string; createdAt: string; generation: { provider?: string; model?: string; guardrailCheck?: { passed: boolean; block: number; warn: number } } | null; outdated: boolean } | null;
  viewHref: string | null; workspaceHref: string; downloads: { label: string; path: string; hint?: string }[]; extra?: React.ReactNode;
}) {
  return (
    <section className="card col" style={{ gap: 10 }}>
      <div className="between"><h2>{title}{doc ? ` v${doc.version}` : ""}</h2><Chip tone={state.tone}>{state.label}</Chip></div>
      {doc ? (
        <dl className="kv small">
          <dt>Status</dt><dd>{(STATUS[doc.status] ?? [doc.status])[0]}</dd>
          <dt>Generated</dt><dd>{fmtDate(doc.createdAt)}</dd>
          <dt>Engine</dt><dd>{engine(doc.generation)}</dd>
          <dt>Guardrail check</dt>
          <dd>{doc.generation?.guardrailCheck ? (doc.generation.guardrailCheck.passed ? <Chip tone="ok">Passed{doc.generation.guardrailCheck.warn ? ` · ${doc.generation.guardrailCheck.warn} warnings` : ""}</Chip> : <Chip tone="block">{doc.generation.guardrailCheck.block} blocking{doc.generation.guardrailCheck.warn ? ` · ${doc.generation.guardrailCheck.warn} warnings` : ""}</Chip>) : <span className="muted">not recorded (generated before checks were recorded)</span>}</dd>
          {extra}
        </dl>
      ) : <p className="small muted" style={{ margin: 0 }}>Not generated yet.</p>}
      <div className="row" style={{ gap: 8 }}>
        {viewHref && <Link className="btn primary" href={viewHref}>Read inline</Link>}
        {downloads.length > 0 && <DownloadMenu label="Download" items={downloads} />}
        <Link className="btn" href={workspaceHref}>{doc ? "Regenerate or give feedback" : "Go to generate"}</Link>
      </div>
    </section>
  );
}

const brdState = (s: DocSummary): { label: string; tone: Tone } =>
  s.brdState === "GENERATING" ? { label: "Generating…", tone: "info" } : s.brdState === "FAILED" ? { label: "Failed", tone: "block" } : s.brdState === "PAUSED" ? { label: "Paused", tone: "warn" } : !s.brd ? { label: "Pending", tone: "grey" } : s.brd.outdated ? { label: "Complete · outdated", tone: "warn" } : { label: "Complete", tone: "ok" };
const fsdState = (s: DocSummary): { label: string; tone: Tone } =>
  s.brdState === "GENERATING" ? { label: "Waiting for BRD", tone: "info" } : !s.fsd ? { label: "Pending", tone: "grey" } : s.fsd.outdated ? { label: "Complete · outdated", tone: "warn" } : { label: "Complete", tone: "ok" };

/** Review & download: both documents, their latest versions and state, inline reading and downloads (RD-01..06). */
export default async function DocumentsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const blocked = await outOfScope(id, "brd");
  if (blocked) return blocked;
  const s = await loadSummary(id);
  if (!s) return <NotFound />;
  const base = `/projects/${id}`;
  return (
    <>
      <PageHead eyebrow={`${s.project.name} · Documents`} title="Review & download">
        {s.brd && s.fsd && <DownloadMenu primary label="Download BRD + FSD" items={[{ label: "Word (both)", hint: ".zip", path: `${base}/documents/bundle?format=docx` }, { label: "PDF (both)", hint: ".zip", path: `${base}/documents/bundle?format=pdf` }]} />}
      </PageHead>
      {s.brdState === "GENERATING" && <AutoRefresh />}
      <Flash searchParams={searchParams} />
      <WorkflowSteps projectId={id} active="review" />
      <div className="grid2">
        <Card
          title="BRD" state={brdState(s)} doc={s.brd}
          viewHref={s.brd ? `${base}/brd/view?doc=${s.brd.id}` : null} workspaceHref={`${base}/brd`}
          downloads={s.brd ? [
            { label: "Word", hint: ".docx", path: `/documents/${s.brd.id}/export?format=docx` },
            { label: "PDF", hint: ".pdf", path: `/documents/${s.brd.id}/export?format=pdf` },
            { label: "Markdown", hint: ".md", path: `/documents/${s.brd.id}/export?format=md` },
          ] : []}
          extra={s.brdState === "FAILED" ? <><dt>Last run</dt><dd style={{ color: "var(--danger)" }}>{s.brdError}</dd></> : null}
        />
        {s.project.fsdInScope && (
          <Card
            title="FSD" state={fsdState(s)} doc={s.fsd}
            viewHref={s.fsd ? `${base}/fsd/view?doc=${s.fsd.id}` : null} workspaceHref={`${base}/fsd`}
            downloads={s.fsd ? [
              { label: "Word", hint: ".docx", path: `/fsd/${s.fsd.id}/export?format=docx` },
              { label: "PDF", hint: ".pdf", path: `/fsd/${s.fsd.id}/export?format=pdf` },
              { label: "Markdown", hint: ".md", path: `/fsd/${s.fsd.id}/export?format=md` },
            ] : []}
            extra={s.fsd ? <><dt>Built from</dt><dd>BRD v{s.fsd.brdVersion ?? "?"} · {s.fsd.functions} functions</dd></> : null}
          />
        )}
      </div>
      <p className="small muted" style={{ margin: 0 }}>Every earlier version stays available: open a document inline and pick a version from the list on the right.</p>
    </>
  );
}
