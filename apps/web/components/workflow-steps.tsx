import Link from "next/link";
import { load } from "@/lib/api";
import { fmtDate } from "@/lib/format";

export interface DocSummary {
  project: { id: string; name: string; intakeChangedAt: string | null; inputs: number; fsdInScope: boolean };
  brd: { id: string; version: number; status: string; createdAt: string; generation: { provider?: string; model?: string; guardrailCheck?: { passed: boolean; block: number; warn: number } } | null; outdated: boolean } | null;
  brdState: "NOT_STARTED" | "GENERATING" | "FAILED" | "PAUSED" | "COMPLETE";
  brdError: string | null;
  fsd: { id: string; version: number; status: string; createdAt: string; generation: { provider?: string; model?: string; guardrailCheck?: { passed: boolean; block: number; warn: number } } | null; brdVersion: number | null; functions: number; outdated: boolean } | null;
}

export type Stage = "intake" | "brd" | "fsd" | "review";

export const loadSummary = (projectId: string) => load<DocSummary>(`/projects/${projectId}/documents/summary`).catch(() => null);

/**
 * Step indicator for Intake → BRD → FSD → Review & download, with Back and Next (WF-01..03), and a prompt to
 * regenerate when the documents are older than the intake pack or the BRD (WF-04, WF-05).
 */
export async function WorkflowSteps({ projectId, active }: { projectId: string; active: Stage }) {
  const s = await loadSummary(projectId);
  if (!s) return null;
  const base = `/projects/${projectId}`;
  const stages: { key: Stage; label: string; href: string; note: string; done: boolean }[] = [
    { key: "intake", label: "Intake pack", href: `${base}/intake`, note: `${s.project.inputs} input${s.project.inputs === 1 ? "" : "s"}`, done: s.project.inputs > 0 },
    {
      key: "brd", label: "BRD", href: `${base}/brd`,
      note: s.brdState === "GENERATING" ? "generating…" : s.brdState === "FAILED" ? "failed" : s.brdState === "PAUSED" ? "paused" : s.brd ? `v${s.brd.version}${s.brd.outdated ? " · outdated" : ""}` : "not generated",
      done: s.brdState === "COMPLETE" && !s.brd?.outdated,
    },
    ...(s.project.fsdInScope ? [{
      key: "fsd" as const, label: "FSD", href: `${base}/fsd`,
      note: s.brdState === "GENERATING" ? "waiting for BRD" : s.fsd ? `v${s.fsd.version}${s.fsd.outdated ? " · outdated" : ""}` : "not generated",
      done: !!s.fsd && !s.fsd.outdated,
    }] : []),
    { key: "review", label: "Review & download", href: `${base}/documents`, note: s.brd ? "both documents" : "after generation", done: false },
  ];
  const i = stages.findIndex((x) => x.key === active);
  const prev = stages[i - 1];
  const next = stages[i + 1];
  const warn = s.brd?.outdated
    ? { text: `The intake pack changed after BRD v${s.brd.version} was generated (${fmtDate(s.brd.createdAt)}). Regenerate the BRD and FSD to use the latest inputs.`, href: `${base}/brd?ai=brd`, label: "Regenerate BRD + FSD" }
    : s.fsd?.outdated
      ? { text: s.brd && s.fsd.brdVersion !== null && s.fsd.brdVersion < s.brd.version ? `FSD v${s.fsd.version} was built from BRD v${s.fsd.brdVersion}; BRD v${s.brd.version} is newer. Regenerate the FSD to keep them aligned.` : `The intake pack changed after FSD v${s.fsd.version} was generated. Regenerate the FSD to use the latest inputs.`, href: `${base}/fsd?ai=fsd-redraft`, label: "Regenerate FSD" }
      : null;
  return (
    <nav aria-label="Document workflow" className="card col" style={{ gap: 10, padding: "12px 16px" }}>
      <div className="between" style={{ gap: 10, flexWrap: "wrap" }}>
        <ol className="steps" style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {stages.map((st, n) => (
            <li key={st.key} className="row" style={{ gap: 6 }}>
              {n > 0 && <span className="sep" aria-hidden>›</span>}
              <Link href={st.href} className={`step${st.key === active ? " on" : ""}${st.done ? " done" : ""}`} aria-current={st.key === active ? "step" : undefined}>
                <span className="num">{st.done ? "✓" : n + 1}</span>
                <span><b>{st.label}</b> · {st.note}</span>
              </Link>
            </li>
          ))}
        </ol>
        <div className="row" style={{ gap: 8 }}>
          {prev && <Link className="btn" href={prev.href}>← Back: {prev.label}</Link>}
          {next && <Link className="btn primary" href={next.href}>Next: {next.label} →</Link>}
        </div>
      </div>
      {warn && active !== "intake" && (
        <div className="notice warn between" role="status" style={{ gap: 8, margin: 0 }}>
          <span className="small">{warn.text}</span>
          <Link className="btn sm" href={warn.href} scroll={false}>{warn.label}</Link>
        </div>
      )}
      {warn && active === "intake" && s.brd && (
        <div className="notice warn small" role="status" style={{ margin: 0 }}>Inputs changed since BRD v{s.brd.version}{s.fsd ? ` / FSD v${s.fsd.version}` : ""} were generated. Use <b>Regenerate BRD + FSD</b> when you have finished updating the intake pack.</div>
      )}
      {s.brdState === "FAILED" && <div className="notice err small" role="alert" style={{ margin: 0 }}>The last BRD generation failed: {s.brdError?.replace(/\.$/, "")}. <Link href={`${base}/brd`}>Retry from the BRD page.</Link></div>}
    </nav>
  );
}
