import Link from "next/link";
import { PageTabs } from "@/components/page-tabs";
import { outOfScope } from "@/components/scope";
import { RESULT_LABELS, RESULT_STATUSES, VAPT_SEVERITIES, VAPT_STATUSES, type CaseResult, type QcCheck, type RoundSummary } from "@krama/shared";
import { addVapt, closeRound, giveQcSignoff, revokeQc, saveRoundResults, startRound, updateVapt } from "@/app/actions";
import { DownloadMenu, wordPdf } from "@/components/menu";
import { NotYet } from "@/components/stage";
import { Chip, Flash, NotFound, one, PageHead, type SP, type Tone } from "@/components/ui";
import { load } from "@/lib/api";
import { can, requireUser } from "@/lib/session";

interface Round { id: string; name: string; kind: string; build: string; status: string; defectLink: string | null; createdAt: string; closedAt: string | null; docVersion: number; summary: RoundSummary }
interface Workspace {
  project: { id: string; name: string };
  testCases: { id: string; version: number; count: number } | null;
  rounds: Round[];
  round: (Round & { results: Record<string, CaseResult> }) | null;
  cases: { id: string; title: string; type: string; priority: string; traces: string[]; steps: string[]; expected: string; preconditions: string }[];
  vapt: { id: string; title: string; severity: string; status: string; reference: string | null; note: string | null }[];
  vaptRequired: boolean;
  qc: { id: string; build: string; roundId: string; note: string | null; createdAt: string; signedBy: string; revokedAt: string | null; revokedBy: string | null; revokeNote: string | null }[];
  readiness: QcCheck[];
}

const RESULT_TONE: Record<string, Tone> = { PASS: "ok", FAIL: "block", BLOCKED: "warn", NA: "grey", NOT_RUN: "grey" };
const SEV_TONE: Record<string, Tone> = { CRITICAL: "block", HIGH: "block", MEDIUM: "warn", LOW: "grey" };
const day = (s: string) => new Date(s).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

export default async function TestingPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const blocked = await outOfScope(id, "testing");
  if (blocked) return blocked;
  const user = await requireUser();
  const sp = await searchParams;
  const view = one(sp.view) === "qc" ? "qc" : one(sp.view) === "vapt" ? "vapt" : "rounds";
  const roundQ = one(sp.round);
  const ws = await load<Workspace>(`/projects/${id}/testing${roundQ ? `?round=${encodeURIComponent(roundQ)}` : ""}`);
  if (!ws) return <NotFound />;
  const { project: p, round: r } = ws;
  const head = `${p.name} · Quality`;
  const run = can(user, "testing.run");

  if (!ws.testCases && ws.rounds.length === 0) {
    return (
      <>
        <PageHead eyebrow={head} title="Testing tracker" />
        <Flash searchParams={searchParams} />
        <NotYet title="Testing starts once the Lead Tester approves the test cases" text="Generate the test cases, confirm them and get them approved. Then run an optional happy-flow round, followed by Round 1, Round 2 and further rounds as needed." href={`/projects/${id}/test-cases`} linkLabel="Open test case generator" />
      </>
    );
  }

  const open = ws.rounds.find((x) => x.status === "OPEN");
  const active = ws.qc.find((q) => !q.revokedAt);
  const ready = ws.readiness.every((c) => c.ok);
  const nextRound = ws.rounds.filter((x) => x.kind === "ROUND").length + 1;
  const editing = !!r && r.status === "OPEN" && run;

  return (
    <>
      <PageHead
        eyebrow={head}
        title={<span className="row" style={{ gap: 10 }}>Testing tracker {active ? <Chip tone="ok">QC signed off · build {active.build}</Chip> : <Chip tone="grey">No QC sign-off</Chip>}</span>}
      >
        {r && <DownloadMenu label="Round report" items={[...wordPdf(`/testing/rounds/${r.id}/export`), { label: "CSV", hint: ".csv", path: `/testing/rounds/${r.id}/export?format=csv` }]} />}
        {run && !open && ws.testCases && (
          <details className="menu">
            <summary className="btn primary">Start a round</summary>
            <form action={startRound.bind(null, id)} className="menu-list col" style={{ gap: 8, padding: 12, width: 320 }}>
              <label className="f">Kind
                <select name="kind" className="input" defaultValue={ws.rounds.length ? "ROUND" : "HAPPY_FLOW"}>
                  <option value="HAPPY_FLOW">Happy flow (optional smoke check)</option>
                  <option value="ROUND">Round {nextRound} (full)</option>
                </select>
              </label>
              <label className="f">Build or release<input name="build" className="input" required placeholder="1.4.0-rc2" /></label>
              <label className="f">Defect tool link (optional)<input name="defectLink" type="url" className="input" placeholder="https://jira…/filter" /></label>
              <span className="tiny muted">Runs against test cases v{ws.testCases.version} ({ws.testCases.count} cases).</span>
              <button className="btn sm primary" style={{ alignSelf: "flex-start" }}>Start</button>
            </form>
          </details>
        )}
      </PageHead>
      <Flash searchParams={searchParams} />

      <PageTabs base={`/projects/${id}/testing`} active={view} tabs={[
        { key: "rounds", label: `Rounds (${ws.rounds.length})` },
        { key: "qc", label: "QC sign-off" },
        { key: "vapt", label: "VAPT", count: ws.vapt.length, tone: "grey" },
      ]} />
      {view === "qc" && <section className="col" style={{ gap: 12, maxWidth: 820 }}>
          <section className="card col">
            <h2>QC sign-off</h2>
            {ws.readiness.map((c) => (
              <div key={c.id} className="row small" style={{ gap: 8, alignItems: "flex-start" }}>
                <span aria-hidden style={{ color: c.ok ? "var(--success)" : "var(--danger)", fontWeight: 700, width: 14 }}>{c.ok ? "✓" : "✗"}</span>
                <span className="col" style={{ gap: 0 }}>{c.label}<span className="tiny muted">{c.detail}</span></span>
              </div>
            ))}
            {active && (
              <div className="col" style={{ gap: 6, borderTop: "1px solid var(--line)", paddingTop: 10 }}>
                <span className="small"><b>Signed off</b> by {active.signedBy} on {day(active.createdAt)} · build {active.build}</span>
                {active.note && <span className="tiny muted">{active.note}</span>}
                {can(user, "qc.signoff") && (
                  <details><summary className="small" style={{ cursor: "pointer", color: "var(--danger)" }}>Revoke sign-off</summary>
                    <form action={revokeQc.bind(null, id, active.id)} className="col" style={{ gap: 6, marginTop: 6 }}>
                      <textarea name="note" className="input" rows={2} required minLength={3} placeholder="Why (for example, a defect found in UAT)" aria-label="Reason for revoking" />
                      <button className="btn sm danger" style={{ alignSelf: "flex-start" }}>Revoke</button>
                    </form>
                  </details>
                )}
              </div>
            )}
            {can(user, "qc.signoff") && (!active || active.roundId !== ws.rounds[0]?.id) && (
              <form action={giveQcSignoff.bind(null, id)} className="col" style={{ gap: 8, borderTop: "1px solid var(--line)", paddingTop: 10 }}>
                <textarea name="note" className="input" rows={2} placeholder="Note for the release (optional)" aria-label="QC note" />
                <button className="btn sm primary" disabled={!ready} aria-disabled={!ready} title={ready ? undefined : "All checks must pass first"} style={{ alignSelf: "flex-start" }}>Give QC sign-off</button>
              </form>
            )}
            {!can(user, "qc.signoff") && !active && <p className="tiny muted" style={{ margin: 0 }}>The Lead Tester gives the QC sign-off.</p>}
            {ws.qc.filter((q) => q.revokedAt).length > 0 && (
              <details><summary className="tiny muted" style={{ cursor: "pointer" }}>History</summary>
                {ws.qc.filter((q) => q.revokedAt).map((q) => <p key={q.id} className="tiny muted" style={{ margin: "4px 0" }}>Build {q.build}: signed by {q.signedBy} {day(q.createdAt)}, revoked by {q.revokedBy} — {q.revokeNote}</p>)}
              </details>
            )}
          </section>

</section>}
      {view === "vapt" && <section className="col" style={{ gap: 12, maxWidth: 820 }}>
          <section className="card col" id="vapt">
            <div className="between"><h2>VAPT</h2>{ws.vaptRequired ? <Chip tone="info">Required</Chip> : <Chip tone="grey">Optional</Chip>}</div>
            {ws.vapt.length === 0 && <p className="small muted" style={{ margin: 0 }}>No findings recorded. For a clean report, add one LOW entry such as &quot;VAPT report: no findings&quot; with status Retested.</p>}
            {ws.vapt.map((v) => (
              <div key={v.id} className="col" style={{ gap: 4, borderTop: "1px solid var(--line)", paddingTop: 8 }}>
                <span className="small"><Chip tone={SEV_TONE[v.severity] ?? "grey"}>{v.severity}</Chip> {v.title}</span>
                <span className="tiny muted">{v.reference ? `${v.reference} · ` : ""}{v.status.toLowerCase()}{v.note ? ` · ${v.note}` : ""}</span>
                {run && (
                  <form action={updateVapt.bind(null, id, v.id)} className="row" style={{ gap: 6 }}>
                    <select name="status" className="input" defaultValue={v.status} aria-label="Status" style={{ padding: "3px 6px", width: 110 }}>{VAPT_STATUSES.map((s) => <option key={s} value={s}>{s.toLowerCase()}</option>)}</select>
                    <input name="note" className="input" placeholder="Note" aria-label="Note" style={{ padding: "3px 6px", flex: 1, minWidth: 0 }} />
                    <button className="btn sm">Update</button>
                  </form>
                )}
              </div>
            ))}
            {run && (
              <details style={{ borderTop: "1px solid var(--line)", paddingTop: 8 }}>
                <summary className="small" style={{ cursor: "pointer", color: "var(--blue)" }}>Add a finding</summary>
                <form action={addVapt.bind(null, id)} className="col" style={{ gap: 6, marginTop: 6 }}>
                  <input name="title" className="input" required minLength={3} placeholder="IDOR on /applications/{id}" aria-label="Finding" />
                  <div className="row" style={{ gap: 6 }}>
                    <select name="severity" className="input" defaultValue="HIGH" aria-label="Severity">{VAPT_SEVERITIES.map((s) => <option key={s}>{s}</option>)}</select>
                    <select name="status" className="input" defaultValue="OPEN" aria-label="Status">{VAPT_STATUSES.map((s) => <option key={s} value={s}>{s.toLowerCase()}</option>)}</select>
                  </div>
                  <input name="reference" className="input" placeholder="Report reference (optional)" aria-label="Reference" />
                  <button className="btn sm primary" style={{ alignSelf: "flex-start" }}>Add</button>
                </form>
              </details>
            )}
          </section>
</section>}
      {view === "rounds" && (
      <div>
        <section className="col" style={{ gap: 14 }}>
          {ws.rounds.length > 0 ? (
            <div className="tabs" role="tablist" aria-label="Rounds">
              {[...ws.rounds].reverse().map((x) => (
                <Link key={x.id} role="tab" aria-selected={r?.id === x.id} className={`tab ${r?.id === x.id ? "on" : ""}`} href={`/projects/${id}/testing?round=${x.id}`}>
                  {x.kind === "HAPPY_FLOW" ? "Happy flow" : x.name}{x.status === "OPEN" ? " ●" : ""}
                </Link>
              ))}
            </div>
          ) : (
            <div className="card small muted">No rounds yet. Start a happy flow or Round 1 from the button above.</div>
          )}

          {r && (
            <>
              <section className="card col" style={{ gap: 10 }}>
                <div className="between" style={{ flexWrap: "wrap", gap: 8 }}>
                  <h2 style={{ margin: 0 }}>{r.name} <span className="small muted">· build {r.build} · test cases v{r.docVersion}</span></h2>
                  <span className="row" style={{ gap: 8 }}>
                    <Chip tone={r.status === "OPEN" ? "info" : "grey"}>{r.status === "OPEN" ? "Open" : `Closed ${r.closedAt ? day(r.closedAt) : ""}`}</Chip>
                    {r.defectLink && <a className="small" href={r.defectLink} target="_blank" rel="noreferrer">Defects</a>}
                  </span>
                </div>
                <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                  <Chip tone="ok">Pass {r.summary.PASS}</Chip>
                  <Chip tone={r.summary.FAIL ? "block" : "grey"}>Fail {r.summary.FAIL}</Chip>
                  <Chip tone={r.summary.BLOCKED ? "warn" : "grey"}>Blocked {r.summary.BLOCKED}</Chip>
                  <Chip tone="grey">N/A {r.summary.NA}</Chip>
                  <Chip tone={r.summary.NOT_RUN ? "warn" : "ok"}>Not run {r.summary.NOT_RUN}</Chip>
                  <span className="small muted">{r.summary.executed}/{r.summary.total} run · pass rate {r.summary.passRate}%</span>
                </div>
                <div className="bar" aria-hidden style={{ display: "flex", height: 8, borderRadius: 4, overflow: "hidden", background: "var(--line)" }}>
                  {(["PASS", "FAIL", "BLOCKED", "NA"] as const).map((k) => <span key={k} style={{ width: `${(r.summary[k] / Math.max(1, r.summary.total)) * 100}%`, background: k === "PASS" ? "#2e9b57" : k === "FAIL" ? "#c8423b" : k === "BLOCKED" ? "#e0a22f" : "#a9b4b3" }} />)}
                </div>
              </section>

              <form action={saveRoundResults.bind(null, id, r.id)} className="card flush col" style={{ gap: 0 }}>
                <table className="t">
                  <thead><tr><th style={{ width: 66 }}>ID</th><th>Test case</th><th style={{ width: 130 }}>Result</th><th style={{ width: 120 }}>Defect</th><th style={{ width: 170 }}>Note</th></tr></thead>
                  <tbody>
                    {ws.cases.map((c) => {
                      const x = r.results[c.id];
                      const st = x?.status ?? "NOT_RUN";
                      return (
                        <tr key={c.id}>
                          <td className="small" style={{ whiteSpace: "nowrap" }}><b>{c.id}</b></td>
                          <td className="small">
                            <details><summary style={{ cursor: "pointer" }}>{c.title}</summary>
                              <ol className="tiny" style={{ margin: "4px 0", paddingLeft: 18 }}>{c.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
                              <span className="tiny"><b>Expected:</b> {c.expected}</span>
                            </details>
                            <span className="tiny muted">{c.type.toLowerCase()} · {c.traces.slice(0, 3).join(", ")}{x?.by ? ` · ${x.by}` : ""}</span>
                          </td>
                          {editing ? (
                            <>
                              <td>
                                <input type="hidden" name={`prev_${c.id}`} value={st} />
                                <input type="hidden" name={`prevd_${c.id}`} value={x?.defectRef ?? ""} />
                                <input type="hidden" name={`prevn_${c.id}`} value={x?.note ?? ""} />
                                <select name={`status_${c.id}`} className="input" defaultValue={st} aria-label={`Result for ${c.id}`} style={{ padding: "4px 6px" }}>
                                  {RESULT_STATUSES.map((s) => <option key={s} value={s}>{RESULT_LABELS[s]}</option>)}
                                </select>
                              </td>
                              <td><input name={`defect_${c.id}`} className="input" defaultValue={x?.defectRef ?? ""} aria-label={`Defect for ${c.id}`} style={{ padding: "4px 6px" }} /></td>
                              <td><input name={`note_${c.id}`} className="input" defaultValue={x?.note ?? ""} aria-label={`Note for ${c.id}`} style={{ padding: "4px 6px" }} /></td>
                            </>
                          ) : (
                            <>
                              <td><Chip tone={RESULT_TONE[st] ?? "grey"}>{RESULT_LABELS[st as keyof typeof RESULT_LABELS]}</Chip></td>
                              <td className="small">{x?.defectRef ?? ""}</td>
                              <td className="tiny">{x?.note ?? ""}</td>
                            </>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {editing && (
                  <div className="between" style={{ padding: 12, position: "sticky", bottom: 0, background: "var(--card, #fff)", borderTop: "1px solid var(--line)" }}>
                    <span className="tiny muted">A failed or blocked case needs a defect ID or a note.</span>
                    <span className="row" style={{ gap: 8 }}>
                      <button className="btn sm primary">Save results</button>
                      <button className="btn sm" formAction={closeRound.bind(null, id, r.id)} formNoValidate>Close round</button>
                    </span>
                  </div>
                )}
              </form>
            </>
          )}
        </section>
      </div>
      )}
    </>
  );
}
