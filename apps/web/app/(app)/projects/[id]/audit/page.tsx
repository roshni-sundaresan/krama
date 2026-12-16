import { PageTabs } from "@/components/page-tabs";
import Link from "next/link";
import { AiRun } from "@/components/ai-run";
import { loadApprovals } from "@/components/approvals";
import { outOfScope } from "@/components/scope";
import { assignGap, decideBrd, recordSignoff, resolveAllAndRecheck, resolveGap, runAudit, withdrawSignoff } from "@/app/actions";
import { Chip, Empty, Flash, NotFound, PageHead, type SP, type Tone, one } from "@/components/ui";
import { load } from "@/lib/api";
import { fmtDate, human } from "@/lib/format";
import { can, requireUser } from "@/lib/session";
import type { Workspace } from "@/lib/types";

const STATUS_TONE: Record<string, Tone> = { READY_FOR_FSD: "ok", NEEDS_CLARIFICATION: "warn", BLOCKED_HIGH_RISK: "block" };
const LENS: Record<string, string> = { L1_SCOPE_AND_COST: "L1 Scope", L2_ACTORS_AND_TENANCY: "L2 Tenancy", L3_NEGATIVE_JOURNEYS: "L3 Negative", L4_GOVERNANCE: "L4 Governance", L5_DATA_MIGRATION: "L5 Migration", L6_PRAGMATIC_DEFAULTS: "L6 Defaults" };

export default async function AuditPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const blocked = await outOfScope(id, "audit");
  if (blocked) return blocked;
  const user = await requireUser();
  const [ws, approvals] = await Promise.all([load<Workspace>(`/projects/${id}/brd`), loadApprovals(id)]);
  if (!ws) return <NotFound />;
  const approval = approvals?.items.find((i) => i.type === "BRD");
  const { project: p, document: doc, audit, signoff } = ws;
  if (!doc || doc.status === "DRAFTING") {
    return (
      <>
        <PageHead eyebrow={`${p.name} · Requirements`} title="Deep Audit and approval" />
        <div className="card"><Empty>There is no BRD to audit yet. <Link href={`/projects/${id}/brd`}>Open the BRD</Link>.</Empty></div>
      </>
    );
  }
  const r = audit?.aiReport ?? null;
  const gaps = r?.adversarial_gap_matrix ?? [];
  const questions = [...(r?.sign_off_blocker_questions ?? [])].sort((a, b) => a.priority_rank - b.priority_rank);
  const rules = audit?.ruleFindings ?? [];
  const critical = audit?.criticalCount ?? 0; // already includes the critical rule findings
  const stale = audit && audit.documentVersion !== doc.version;
  const editable = can(user, "brd.draft") && (doc.status === "DRAFT" || doc.status === "CHANGES_REQUESTED");
  const resolutions = r?.resolutions ?? {};
  const assignments = r?.assignments ?? {};
  const critGaps = gaps.filter((g) => g.severity === "CRITICAL_BLOCKER");
  const openGaps = critGaps.filter((g) => !resolutions[g.gap_id]);
  const critRules = rules.filter((x) => x.severity === "CRITICAL_BLOCKER");
  const bas = p.members.filter((m) => m.user.roles.some((x) => x === "BA" || x === "BALead"));

  const gate = (n: number, title: string, body: React.ReactNode, state: Tone, label: string) => (
    <li className="stmt" style={{ flexDirection: "row", gap: 12, alignItems: "flex-start" }}>
      <span style={{ width: 26, height: 26, flex: "0 0 26px", borderRadius: 999, background: "var(--blue)", color: "var(--on-primary)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 13, fontWeight: 700 }}>{n}</span>
      <div className="col" style={{ gap: 6, flex: 1 }}>
        <div className="between"><b>{title}</b><Chip tone={state}>{label}</Chip></div>
        {body}
      </div>
    </li>
  );

  const sp = await searchParams;
  const view = one(sp.view) === "gaps" ? "gaps" : one(sp.view) === "gates" ? "gates" : "summary";
  return (
    <>
      <PageHead eyebrow={`${p.name} · BRD v${doc.version}`} title="Deep Audit and approval">
        <Link href={`/projects/${id}/brd`} className="btn">Back to BRD</Link>
        {audit && <a className="btn" href={`/api/audit/${id}`}>Download audit (JSON)</a>}
        {can(user, "brd.submit") && (doc.status === "DRAFT" || doc.status === "CHANGES_REQUESTED") && (
          <AiRun projectId={id} task="audit" label="Run Deep Audit only" primary={false} action={runAudit.bind(null, id, doc.id)} back={`/projects/${id}/audit`} searchParams={searchParams} />
        )}
      </PageHead>
      <Flash searchParams={searchParams} />
      {audit && !stale && audit.status === "BLOCKED_HIGH_RISK" && (
        <div className="notice warn"><b>{critical} critical finding{critical === 1 ? "" : "s"} are blocking submission.</b> <a href="#fix">Go to the fixes</a>: decide each one, accept the proposed defaults, or send it to a BA.</div>
      )}
      {stale && <div className="notice warn">This audit ran on v{audit.documentVersion}. The BRD has changed since; submit again to re-run it.</div>}

      <PageTabs base={`/projects/${id}/audit`} active={view} tabs={[
        { key: "summary", label: "Summary and fixes" },
        { key: "gaps", label: "Gap matrix", count: audit ? gaps.length : undefined, tone: "grey" },
        { key: "gates", label: "Gates and questions" },
      ]} />

      {view === "summary" && audit && !stale && (critGaps.length > 0 || critRules.length > 0) && (
        <section className="card col" id="fix" style={{ borderColor: "var(--red, #c0392b)" }}>
          <div className="between">
            <h2>Resolve the {critGaps.length + critRules.length} blocking finding{critGaps.length + critRules.length === 1 ? "" : "s"}</h2>
            <Chip tone="block">{openGaps.length + critRules.length} still open</Chip>
          </div>
          <p className="small muted" style={{ margin: 0 }}>
            For each one, write the decision (it goes into the BRD as a confirmed statement), hand it to a BA, or accept Krama&apos;s proposed default. When all are done, run the Deep Audit again to clear the block.
          </p>
          {critRules.length > 0 && (
            <div className="notice warn">
              <b>{critRules.length} rule check{critRules.length === 1 ? "" : "s"} must be fixed in the BRD itself</b> ({critRules.map((x) => `${x.rule} at ${x.ref}`).join("; ")}).{" "}
              <Link href={`/projects/${id}/brd?view=issues#guardrails`}>Open the BRD Blocking issues tab</Link>
            </div>
          )}
          {editable && openGaps.some((g) => g.recommended_default_assumption?.trim()) && (
            <div className="row">
              <AiRun projectId={id} task="audit" dialogKey="resolve-all" label={`Accept all ${openGaps.length} proposed defaults and re-check`} title="Record the defaults and run the Deep Audit again" action={resolveAllAndRecheck.bind(null, id, doc.id)} back={`/projects/${id}/audit`} searchParams={searchParams} />
            </div>
          )}
          <ul className="col" style={{ listStyle: "none", padding: 0, margin: 0, gap: 12 }}>
            {critGaps.map((g) => {
              const res = resolutions[g.gap_id];
              const asg = assignments[g.gap_id];
              return (
                <li key={g.gap_id} className="stmt col" style={{ gap: 8 }}>
                  <div className="between">
                    <b>{g.gap_id} <span className="muted small">at {g.brd_ref}</span></b>
                    {res ? <Chip tone="ok">Decided</Chip> : asg ? <Chip tone="warn">With {asg.to}</Chip> : <Chip tone="block">Open</Chip>}
                  </div>
                  <span className="small muted">&ldquo;{g.evidence_quote}&rdquo;</span>
                  <span className="small"><b>Question:</b> {g.stakeholder_clarification_question}</span>
                  {res ? (
                    <div className="small">
                      <b>Decision recorded</b> in &ldquo;{res.section}&rdquo; by {res.by}{res.defaulted ? " (Krama's proposed default)" : ""}: {res.text}
                    </div>
                  ) : editable ? (
                    <>
                      <form action={resolveGap.bind(null, id, doc.id)} className="col" style={{ gap: 6 }}>
                        <input type="hidden" name="gapId" value={g.gap_id} />
                        <textarea name="resolution" className="input" required minLength={3} defaultValue={g.recommended_default_assumption} aria-label={`Decision for ${g.gap_id}`} />
                        <div className="row"><button className="btn primary">Add to the BRD as decided</button><span className="tiny muted">Prefilled with Krama&apos;s proposed default. Edit it if the client said otherwise.</span></div>
                      </form>
                      <form action={assignGap.bind(null, id, doc.id)} className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                        <input type="hidden" name="gapId" value={g.gap_id} />
                        <select name="assigneeId" className="input" required defaultValue={asg?.toId ?? ""} aria-label="Assign to">
                          <option value="" disabled>Assign to a BA…</option>
                          {bas.map((m) => <option key={m.userId} value={m.userId}>{m.user.name}</option>)}
                        </select>
                        <input name="note" className="input" placeholder="Note for them (optional)" defaultValue={asg?.note ?? ""} aria-label="Note" />
                        <button className="btn">{asg ? "Reassign" : "Send to BA"}</button>
                      </form>
                      {asg && <span className="tiny muted">Sent to {asg.to} by {asg.by} on {fmtDate(asg.at)}.</span>}
                    </>
                  ) : (
                    <span className="small muted">The BRD is {human(doc.status)} and cannot be edited, so this cannot be resolved here.</span>
                  )}
                </li>
              );
            })}
          </ul>
          {editable && <div className="row"><AiRun projectId={id} task="audit" dialogKey="recheck" label="Re-check with Deep Audit" primary={false} action={runAudit.bind(null, id, doc.id)} back={`/projects/${id}/audit`} searchParams={searchParams} /></div>}
        </section>
      )}

      {!audit ? (
        <div className="card"><Empty>Deep Audit has not run yet. It runs when the BA submits the BRD, or with Run Deep Audit only.</Empty></div>
      ) : (
        <>
          {view === "summary" && (<>
          <section className="grid4" style={{ gridTemplateColumns: "repeat(5, minmax(0,1fr))" }} aria-label="Audit summary">
            <div className="card stat"><span className="small muted">Status</span><Chip tone={STATUS_TONE[audit.status]}>{audit.status}</Chip>{audit.status === "BLOCKED_HIGH_RISK" && !stale && <a className="btn primary" href="#fix">Fix these now</a>}</div>
            <div className="card stat"><span className="small muted">Critical blockers</span><b>{critical}</b></div>
            <div className="card stat"><span className="small muted">Open gaps</span><b>{gaps.length}</b></div>
            <div className="card stat"><span className="small muted">Estimation risk</span><b style={{ fontSize: 22 }}>{r?.readiness_assessment?.estimation_risk_level ?? "—"}</b></div>
            <div className="card stat"><span className="small muted">Confidence (info only)</span><b>{r?.readiness_assessment?.confidence_score ?? "—"}</b></div>
          </section>
          {r?.readiness_assessment?.executive_summary && <p className="muted" style={{ margin: 0 }}>{r.readiness_assessment.executive_summary} Audit ran {fmtDate(audit.createdAt)}.</p>}
          </>)}

          {view === "gaps" && (
          <section className="card flush">
            <div className="between" style={{ padding: "16px 20px" }}><h2>Gap matrix</h2><span className="tiny muted">Every finding quotes the BRD text it is based on</span></div>
            {gaps.length === 0 ? (
              <div style={{ padding: "0 20px 20px" }}><Empty>No gaps found.</Empty></div>
            ) : (
              <table className="t">
                <thead><tr><th>Gap</th><th>Lens</th><th>BRD ref</th><th>Severity</th><th>Evidence</th><th>Question for the client</th><th>Proposed default</th></tr></thead>
                <tbody>
                  {gaps.map((g) => (
                    <tr key={g.gap_id}>
                      <td><b>{g.gap_id}</b></td>
                      <td className="small">{LENS[g.lens] ?? g.lens}</td>
                      <td className="small">{g.brd_ref}</td>
                      <td><Chip tone={g.severity === "CRITICAL_BLOCKER" ? "block" : g.severity.startsWith("HIGH") ? "warn" : "grey"}>{g.severity === "CRITICAL_BLOCKER" ? "Critical" : g.severity.startsWith("HIGH") ? "High cost" : human(g.severity)}</Chip></td>
                      <td className="small muted">&ldquo;{g.evidence_quote}&rdquo;</td>
                      <td className="small">{g.stakeholder_clarification_question}</td>
                      <td className="small">{g.recommended_default_assumption}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          )}
        </>
      )}

      {view === "gates" && (
      <div className="grid2">
        <section className="card col">
          <h2>Gates</h2>
          <ol className="col" style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {gate(
              1,
              "Guardrails and Deep Audit",
              <span className="small muted">
                {!audit ? "Not run yet." : critical > 0 ? `${critical} critical blocker${critical === 1 ? "" : "s"}. Use "Resolve the blocking findings" above, then re-check.` : `No CRITICAL_BLOCKER. BRD-G11 passed.${rules.length ? ` ${rules.length} rule finding${rules.length === 1 ? "" : "s"} to note.` : ""}`}
              </span>,
              !audit ? "grey" : critical ? "block" : "ok",
              !audit ? "Not run" : critical ? "Blocked" : "Passed",
            )}
            {gate(
              2,
              "BA Lead approval",
              doc.status === "IN_REVIEW" && approval?.can.decide ? (
                <form action={decideBrd.bind(null, id, doc.id)} className="col" style={{ gap: 8 }}>
                  <textarea name="note" className="input" placeholder="Comments for the BA (required when requesting changes)" aria-label="Review comments" />
                  <div className="row">
                    <button className="btn primary" name="decision" value="APPROVE">{approval.can.decideAs === "SELF" ? "Approve your own BRD (self-approval)" : approval.can.decideAs === "SUPER_ADMIN" ? "Approve as Super Admin" : "Approve as BA Lead"}</button>
                    <button className="btn" name="decision" value="CHANGES">Request rework</button>
                  </div>
                </form>
              ) : (
                <span className="small muted">
                  {doc.status === "IN_REVIEW" ? `Waiting for ${approval?.document?.approver?.name ?? "the BA Lead"}.` : doc.status === "CHANGES_REQUESTED" ? `Changes requested${doc.reviewNote ? `: ${doc.reviewNote}` : "."}` : doc.approvedAt ? `Approved by ${approval?.document?.approvedBy?.name ?? approval?.document?.approver?.name ?? "the BA Lead"} on ${fmtDate(doc.approvedAt)}.` : "The BA submits the BRD first."}
                </span>
              ),
              doc.approvedAt ? "ok" : doc.status === "IN_REVIEW" ? "warn" : doc.status === "CHANGES_REQUESTED" ? "block" : "grey",
              doc.approvedAt ? "Approved" : doc.status === "IN_REVIEW" ? "Waiting" : doc.status === "CHANGES_REQUESTED" ? "Changes requested" : "Not submitted",
            )}
            {gate(
              3,
              "Client sign-off check (Krama)",
              signoff ? (
                <div className="col" style={{ gap: 6 }}>
                  <span className="small">Signed by {signoff.signedByName} ({signoff.signedByEmail}) on {signoff.signedOn}{signoff.evidenceName ? ` · evidence ${signoff.evidenceName}` : ""}. FSD phase unlocked.</span>
                  {can(user, "client.approve") && (
                    <details>
                      <summary className="tiny" style={{ cursor: "pointer", color: "var(--danger)" }}>Withdraw sign-off</summary>
                      <form action={withdrawSignoff.bind(null, id, doc.id)} className="col" style={{ gap: 6, marginTop: 6 }}>
                        <input name="note" className="input" required minLength={5} placeholder="Why the client withdrew" aria-label="Reason" />
                        <button className="btn sm danger" style={{ alignSelf: "flex-start" }}>Withdraw</button>
                      </form>
                    </details>
                  )}
                </div>
              ) : doc.status === "APPROVED" && can(user, "client.approve") ? (
                <form action={recordSignoff.bind(null, id, doc.id)} className="col" style={{ gap: 8 }}>
                  <span className="small muted">Record the client&apos;s written approval. Krama checks this before the FSD unlocks; it is not part of the BRD.</span>
                  <div className="grid2" style={{ gap: 8 }}>
                    <input name="signedByName" className="input" required placeholder="Signed by (name)" aria-label="Signed by name" defaultValue={p.clientSignoffOwner?.split(",")[0] ?? ""} />
                    <input name="signedByEmail" type="email" className="input" required placeholder="Email" aria-label="Signed by email" />
                    <input name="signedOn" type="date" className="input" required aria-label="Signed on" />
                    <input name="evidence" type="file" className="small" aria-label="Evidence (email or PDF)" />
                  </div>
                  <input name="note" className="input" placeholder="Note (optional)" aria-label="Note" />
                  <button className="btn primary" style={{ alignSelf: "flex-start" }}>Record client sign-off</button>
                </form>
              ) : (
                <span className="small muted">Krama checks for the client&apos;s sign-off before the FSD unlocks. Owner: {p.clientSignoffOwner ?? "not named"}.</span>
              ),
              signoff ? "ok" : doc.status === "APPROVED" ? "warn" : "grey",
              signoff ? "Received" : "Not received",
            )}
          </ol>
        </section>

        <section className="card col">
          <h2>Top questions before scope is frozen</h2>
          {questions.length === 0 ? (
            <Empty>No blocker questions.</Empty>
          ) : (
            <ol className="col small" style={{ paddingLeft: 18, margin: 0 }}>
              {questions.map((q) => (
                <li key={q.priority_rank}>
                  <b>{q.question}</b> ({q.gap_ids.join(", ")}). <span className="muted">{q.why_it_blocks_estimation}</span>
                  <div className="tiny muted">Suggested SOW clause: {q.suggested_contractual_guardrail}</div>
                </li>
              ))}
            </ol>
          )}
          {rules.length > 0 && (
            <>
              <h3 style={{ marginTop: 8 }}>Krama rule checks</h3>
              <table className="t">
                <thead><tr><th>Rule</th><th>Ref</th><th>Finding</th></tr></thead>
                <tbody>
                  {rules.map((x, n) => (
                    <tr key={n}>
                      <td><Chip tone={x.severity === "CRITICAL_BLOCKER" || x.severity === "HIGH" ? "block" : "warn"}>{x.rule}</Chip></td>
                      <td className="small">{x.ref}</td>
                      <td className="small">{x.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </section>
      </div>
      )}
    </>
  );
}
