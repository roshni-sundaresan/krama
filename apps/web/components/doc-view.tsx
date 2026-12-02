import Link from "next/link";
import { DownloadMenu } from "@/components/menu";
import { Chip, type Tone } from "@/components/ui";
import { fmtDate } from "@/lib/format";

/** Same structure the API renders to Word, PDF and Markdown (apps/api/src/common/render.ts). */
export interface RenderDoc {
  title: string;
  subtitle?: string;
  meta: [string, string][];
  sections: { heading: string; level?: 1 | 2; blocks: ({ kind: "p"; text: string; muted?: boolean } | { kind: "bullets"; items: string[] } | { kind: "table"; head: string[]; rows: string[][] })[] }[];
  footer: string;
}

export interface VersionRow { id: string; version: number; status: string; createdAt: string; generation?: { provider?: string; model?: string; feedback?: string } | null }

const STATUS: Record<string, [string, Tone]> = {
  DRAFTING: ["Drafting", "info"], DRAFT: ["Draft", "grey"], IN_REVIEW: ["In review", "info"], CHANGES_REQUESTED: ["Changes requested", "warn"],
  APPROVED: ["Approved", "ok"], CLIENT_SIGNED_OFF: ["Client signed off", "ok"], SUPERSEDED: ["Superseded", "grey"],
};
const engineOf = (g: VersionRow["generation"]) =>
  !g?.provider || g.provider === "stub" || g.provider === "krama-rules" ? "placeholder rules" : `${g.provider}${g.model ? ` · ${g.model}` : ""}`;

/**
 * The whole document, read inline: the same content as the Word and PDF downloads. A version list on the side
 * opens any earlier version; downloads stay available for each.
 */
export function DocView({ doc, versions, currentId, viewHref, downloads }: {
  doc: RenderDoc;
  versions: VersionRow[];
  currentId: string;
  viewHref: (id: string) => string;
  downloads: { label: string; path: string; hint?: string }[];
}) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 260px", gap: 20, alignItems: "start" }} className="docgrid">
      <article className="card col doc-read" style={{ gap: 14, padding: "28px 32px" }}>
        <header className="col" style={{ gap: 4, borderBottom: "1px solid var(--line)", paddingBottom: 14 }}>
          <h1 style={{ margin: 0, fontSize: 24 }}>{doc.title}</h1>
          {doc.subtitle && <span className="small muted">{doc.subtitle}</span>}
        </header>
        <table className="t"><tbody>{doc.meta.map(([k, v]) => <tr key={k}><th scope="row" style={{ width: 200 }}>{k}</th><td className="small">{v}</td></tr>)}</tbody></table>
        {doc.sections.map((s, i) => (
          <section key={i} className="col" style={{ gap: 8 }}>
            {s.level === 2 ? <h3 style={{ margin: "6px 0 0" }}>{s.heading}</h3> : <h2 style={{ margin: "10px 0 0" }}>{s.heading}</h2>}
            {s.blocks.map((b, j) =>
              b.kind === "p" ? (
                <p key={j} className={b.muted ? "small muted" : "small"} style={{ margin: 0, whiteSpace: "pre-line" }}>{b.text}</p>
              ) : b.kind === "bullets" ? (
                <ul key={j} className="small bul" style={{ margin: 0, paddingLeft: 20 }}>{b.items.map((t, k) => <li key={k} style={{ whiteSpace: "pre-line" }}>{t}</li>)}</ul>
              ) : (
                <div key={j} style={{ overflowX: "auto" }}>
                  <table className="t">
                    <thead><tr>{b.head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
                    <tbody>{b.rows.map((r, k) => <tr key={k}>{r.map((c, m) => <td key={m} className="small" style={{ whiteSpace: "pre-line", verticalAlign: "top" }}>{c}</td>)}</tr>)}</tbody>
                  </table>
                </div>
              ),
            )}
          </section>
        ))}
        <footer className="tiny muted" style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>{doc.footer}</footer>
      </article>
      <aside className="card col" style={{ position: "sticky", top: 12, gap: 10 }}>
        <DownloadMenu label="Download" items={downloads} />
        <h2 style={{ fontSize: 15, margin: 0 }}>Versions</h2>
        <ol className="col" style={{ listStyle: "none", margin: 0, padding: 0, gap: 6 }}>
          {versions.map((v) => {
            const [label, tone] = STATUS[v.status] ?? [v.status, "grey"];
            const cur = v.id === currentId;
            return (
              <li key={v.id} className="col" style={{ gap: 2, padding: 8, borderRadius: 8, background: cur ? "var(--surface-2)" : undefined, border: "1px solid var(--line)" }}>
                <span className="between small">
                  {cur ? <b>v{v.version} (shown)</b> : <Link href={viewHref(v.id)}><b>v{v.version}</b></Link>}
                  <Chip tone={tone}>{label}</Chip>
                </span>
                <span className="tiny muted">{fmtDate(v.createdAt)} · {engineOf(v.generation)}</span>
                {v.generation?.feedback && <span className="tiny" title={v.generation.feedback}>Change request: {v.generation.feedback.length > 90 ? `${v.generation.feedback.slice(0, 90)}…` : v.generation.feedback}</span>}
              </li>
            );
          })}
        </ol>
      </aside>
    </div>
  );
}
