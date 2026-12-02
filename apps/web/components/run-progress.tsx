import { Chip } from "@/components/ui";
import { Elapsed } from "@/components/elapsed";
import { PendingButton } from "@/components/pending-button";
import type { Finding, Requirement, RunLogLine } from "@/lib/types";

const STAGES = [
  ["EXTRACTING", "Extract requirements"],
  ["LENSES", "Find gaps and client questions"],
  ["DRAFTING", "Write the BRD"],
  ["DRAFTING_FSD", "Write the FSD"],
] as const;

const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const ORDER: Record<Requirement["type"], number> = { FUNCTIONAL: 0, NON_FUNCTIONAL: 1, CONSTRAINT: 2 };
const KIND: Record<RunLogLine["kind"], [string, string]> = { info: ["•", "var(--muted)"], ok: ["✓", "var(--success)"], warn: ["!", "var(--gold)"], error: ["✕", "var(--danger)"] };
const TYPE: Record<Requirement["type"], string> = { FUNCTIONAL: "Functional", NON_FUNCTIONAL: "Non-functional", CONSTRAINT: "Constraint" };

/**
 * What the BRD + FSD run is doing right now: the stages with the current one highlighted, elapsed time, tokens
 * used so far, a live log, and partial results (requirements found, questions raised for the client).
 */
export function RunProgress({ run, usage, engine, requirements, findings, pause }: {
  run: { stage: string; startedAt: string; log?: RunLogLine[] };
  usage?: { inputTokens: number; outputTokens: number; costUsd: number } | null;
  engine: string;
  requirements: Requirement[];
  findings: Finding[];
  /** Pauses the run (keeps what it found); shown to people who may draft. */
  pause?: () => Promise<void>;
}) {
  const at = STAGES.findIndex(([k]) => k === run.stage);
  const current = at < 0 ? 0 : at;
  const pct = Math.round(((current + 0.5) / STAGES.length) * 100);
  const tokens = usage ? usage.inputTokens + usage.outputTokens : 0;
  const log = run.log ?? [];
  return (
    <div className="col" style={{ gap: 16 }}>
      <section className="card col" style={{ gap: 14 }} aria-live="polite">
        <div className="between" style={{ gap: 10, flexWrap: "wrap" }}>
          <h2 style={{ margin: 0 }}><span className="spin" aria-hidden /> Krama is writing the BRD and FSD</h2>
          <span className="small muted">Elapsed <b><Elapsed since={run.startedAt} /></b> · {engine}{tokens ? <> · {tokens.toLocaleString("en-IN")} tokens so far{usage!.costUsd ? ` (about $${usage!.costUsd.toFixed(2)})` : ""}</> : null}</span>
        </div>
        <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Overall progress" style={{ height: 8, borderRadius: 999, background: "var(--surface-2)", overflow: "hidden", border: "1px solid var(--line)" }}>
          <div style={{ width: `${pct}%`, height: "100%", background: "var(--blue)", transition: "width .6s" }} />
        </div>
        <ol className="steps" style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {STAGES.map(([k, label], i) => (
            <li key={k} className={`step${i === current ? " on" : ""}${i < current ? " done" : ""}`}>
              <span className="num">{i < current ? "✓" : i + 1}</span><span>{i === current ? <b>{label}…</b> : label}</span>
            </li>
          ))}
        </ol>
        <div className="between" style={{ gap: 10, flexWrap: "wrap" }}>
          <p className="tiny muted" style={{ margin: 0, flex: 1, minWidth: 260 }}>With an AI model this usually takes 2–10 minutes, depending on the size of the documents. You can leave this page; the work continues and the page updates by itself.</p>
          {pause && (
            <form action={pause}>
              <PendingButton className="btn sm" pendingText="Pausing…" title="Stops the run and keeps what it has found; change the model if you like, then resume to continue from here">Pause drafting</PendingButton>
            </form>
          )}
        </div>
      </section>

      <div className="grid2" style={{ alignItems: "start" }}>
        <section className="card col" style={{ gap: 8 }}>
          <h2 style={{ margin: 0 }}>Progress log</h2>
          {log.length === 0 && <p className="small muted" style={{ margin: 0 }}>Starting…</p>}
          <RunLog log={log} />
        </section>

        <div className="col" style={{ gap: 16 }}>
          <section className="card col" style={{ gap: 8 }}>
            <div className="between"><h2 style={{ margin: 0 }}>Questions for the client</h2><Chip tone={findings.length ? "warn" : "grey"}>{findings.length}</Chip></div>
            {findings.length === 0 ? (
              <p className="small muted" style={{ margin: 0 }}>{current >= 2 ? "None raised." : "Raised after the requirements are extracted."}</p>
            ) : (
              <>
                <p className="tiny muted" style={{ margin: 0 }}>Answer these, or accept the proposed default, once the draft is ready.</p>
                <ol className="col small" style={{ margin: 0, paddingLeft: 18, gap: 8 }}>
                  {findings.map((f) => (
                    <li key={f.id}>
                      <b>{f.question}</b>{f.blocking && <> <Chip tone="block">Blocking</Chip></>}
                      <div className="tiny muted">Proposed default: {f.proposedDefault}</div>
                    </li>
                  ))}
                </ol>
              </>
            )}
          </section>
          <section className="card col" style={{ gap: 8 }}>
            <div className="between"><h2 style={{ margin: 0 }}>Requirements found</h2><Chip tone={requirements.length ? "info" : "grey"}>{requirements.length}</Chip></div>
            {requirements.length === 0 ? (
              <p className="small muted" style={{ margin: 0 }}>Appear here as soon as they are extracted.</p>
            ) : (
              <ul className="col small" style={{ listStyle: "none", margin: 0, padding: 0, gap: 4, maxHeight: 320, overflow: "auto" }}>
                {[...requirements].sort((a, b) => ORDER[a.type] - ORDER[b.type] || a.code.localeCompare(b.code, undefined, { numeric: true })).map((r) => (
                  <li key={r.id} className="row" style={{ gap: 6, flexWrap: "nowrap", alignItems: "baseline" }}>
                    <code className="tiny">{r.code}</code><span style={{ flex: 1 }}>{r.title}</span><span className="tiny muted">{TYPE[r.type]}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

/** Timestamped progress lines of a run. */
export function RunLog({ log }: { log: RunLogLine[] }) {
  return (
    <ol className="col" style={{ listStyle: "none", margin: 0, padding: 0, gap: 6 }}>
            {log.map((l, i) => (
              <li key={i} className="row small" style={{ gap: 8, alignItems: "flex-start", flexWrap: "nowrap" }}>
                <span className="tiny muted" style={{ width: 60, flex: "0 0 60px", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{time(l.at)}</span>
                <span aria-hidden style={{ color: KIND[l.kind][1], fontWeight: 700, width: 12 }}>{KIND[l.kind][0]}</span>
                <span>{l.text}</span>
              </li>
            ))}
    </ol>
  );
}
