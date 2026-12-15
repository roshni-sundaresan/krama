import Link from "next/link";
import { AiRun } from "@/components/ai-run";
import { ApprovalStatusNote, ApproverSelect, loadApprovals } from "@/components/approvals";
import { IssuesTabs } from "@/components/issues-tabs";
import { PendingButton } from "@/components/pending-button";
import { RunProgress } from "@/components/run-progress";
import { AutoRefresh } from "@/components/nav";
import { outOfScope } from "@/components/scope";
import { AI_FIXABLE_RULES, ROLE_LABELS } from "@krama/shared";
import {
  acceptAuditDefaultsHere,
  confirmDrafts,
  confirmRequirement,
  findingAction,
  fixAllBrdBlockers,
  fixAllWithAi,
  fixGuardrails,
  resolveGapHere,
  saveAndRevalidateBrd,
  statementAction,
  submitBrd,
} from "@/app/actions";
import { Chip, Empty, Flash, NotFound, PageHead, type SP, type Tone } from "@/components/ui";
import { load } from "@/lib/api";
import { collectBrdBlockers } from "@/lib/brd-blockers";
import { fmtDate, human } from "@/lib/format";
import { can, requireUser } from "@/lib/session";
import type { Finding, Requirement, Workspace } from "@/lib/types";

const REQ_SECTION: Record<string, Requirement["type"]> = { "Functional requirements": "FUNCTIONAL", "Non-functional requirements": "NON_FUNCTIONAL", Constraints: "CONSTRAINT" };
const STATUS: Record<string, [string, Tone]> = {
  DRAFTING: ["Drafting", "info"], DRAFT: ["Draft", "grey"], IN_REVIEW: ["Pending approval", "info"], CHANGES_REQUESTED: ["Rework required", "warn"],
  APPROVED: ["BA Lead approved", "ok"], CLIENT_SIGNED_OFF: ["Client approved", "ok"], SUPERSEDED: ["Superseded", "grey"],
};
const anchorOf = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "-");

/**
 * The dedicated correction tab: every pending correction and blocking validation issue on the current BRD draft,
 * with fix-all and one-by-one fixes that return here, then save + revalidate (Deep Audit), send for approval,
 * and the FSD approval it unlocks.
 */
export default async function FixBrdPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const blocked = await outOfScope(id, "brd");
  if (blocked) return blocked;
  const user = await requireUser();
  const [ws, approvals] = await Promise.all([load<Workspace>(`/projects/${id}/brd`), loadApprovals(id)]);
  if (!ws) return <NotFound />;
  const { project: p, document: doc, requirements, findings, run, engine, audit } = ws;
  const base = `/projects/${id}/brd/fix`;
  const brdBase = `/projects/${id}/brd`;

  if (!doc) {
    return (
      <>
        <PageHead eyebrow={`${p.name} · Requirements`} title="Fix what blocks the BRD" />
        <Empty>No BRD draft exists yet. <Link href={brdBase}>Go to the BRD page</Link> to generate one.</Empty>
      </>
    );
  }

  if (doc.status === "DRAFTING" || run?.status === "RUNNING") {
    return (
      <>
        <PageHead eyebrow={`${p.name} · Requirements`} title="Fix what blocks the BRD" />
        <Flash searchParams={searchParams} />
        <AutoRefresh every={3000} />
        <section className="card col" style={{ maxWidth: 760 }}>
          <h2 style={{ margin: 0 }}>Writing BRD v{doc.version}…</h2>
          <p className="muted" style={{ margin: 0 }}>Krama is rewriting the flagged parts as a new BRD version. This page refreshes when it finishes.</p>
          {run && <RunProgress run={run} usage={ws.runUsage} engine={engine && engine.provider !== "rules" ? `${engine.providerLabel} · ${engine.model}` : "placeholder rules"} requirements={requirements} findings={findings} />}
          <Link className="btn" href={brdBase}>Back to the BRD</Link>
        </section>
      </>
    );
  }

  const content = doc.content;
  const editor = can(user, "brd.draft");
  const canSend = can(user, "brd.submit");
  const editable = editor && (doc.status === "DRAFT" || doc.status === "CHANGES_REQUESTED");
  const approved = doc.status === "APPROVED" || doc.status === "CLIENT_SIGNED_OFF";
  const inReview = doc.status === "IN_REVIEW";
  const b = collectBrdBlockers(doc, requirements, findings, audit);
  const approval = approvals?.items.find((i) => i.type === "BRD");
  const aiChecks = b.otherChecks.filter((c) => c.rule in AI_FIXABLE_RULES);

  const byCode = new Map(requirements.map((r) => [r.code, r]));
  const sectionOfCode = (code: string) => {
    const r = byCode.get(code);
    return r ? content.sections.findIndex((s) => REQ_SECTION[s.heading] === r.type) : -1;
  };
  const openBrd = (ref: string) => {
    if (byCode.has(ref)) {
      const si = sectionOfCode(ref);
      return si >= 0 ? `${brdBase}?s=${si + 1}&open=1#${ref}` : brdBase;
    }
    const m = /^Section (\d+)$/.exec(ref);
    if (m) return `${brdBase}?s=${Number(m[1])}`;
    return brdBase;
  };
  const openStatement = (si: number, k: number) => `${brdBase}?s=${si + 1}&open=1#st-${si}-${k}`;
  const openFinding = (f: Finding) => {
    const si = f.relatedRequirementCodes.map(sectionOfCode).find((n) => n >= 0);
    return si !== undefined ? `${brdBase}?s=${si + 1}#${f.code}` : brdBase;
  };

  const hiddenFindings = b.questions.map((f) => <input key={f.id} type="hidden" name="findingId" value={f.id} />);
  const auditFresh = b.auditFresh;
  const auditPassed = b.auditPassed;
  const readyToSend = editable && b.total === 0 && auditPassed;

  const workflow = (
    <section className="card col" style={{ gap: 12 }}>
      <h2 style={{ margin: 0 }}>Approval workflow</h2>
      <ol className="col" style={{ gap: 12, margin: 0, paddingLeft: 20 }}>
        <li className="col" style={{ gap: 4 }}>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <b>1. Fix the blockers</b>
            {b.total === 0 ? <Chip tone="ok">clear</Chip> : <Chip tone="block">{b.total} open</Chip>}
          </div>
          <span className="small muted">{b.total === 0 ? "Nothing is blocking this BRD." : "Use Fix all below, or resolve each item on its own."}</span>
        </li>
        <li className="col" style={{ gap: 6 }}>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <b>2. Save &amp; revalidate</b>
            {auditFresh && auditPassed ? <Chip tone="ok">passed</Chip> : auditFresh && b.auditBlocked ? <Chip tone="block">blocked</Chip> : <Chip tone="grey">not checked</Chip>}
          </div>
          <span className="small muted">
            {auditFresh
              ? `Last checked on v${doc.version} (${fmtDate(audit!.createdAt)}): ${audit!.status === "BLOCKED_HIGH_RISK" ? `${audit!.criticalCount} critical finding${audit!.criticalCount === 1 ? "" : "s"} still block` : audit!.status === "NEEDS_CLARIFICATION" ? "clear, with clarifications noted" : "clear"}.`
              : `No Deep Audit has run on v${doc.version} yet. Revalidate once the blockers are cleared.`}
          </span>
          {editable && b.total > 0 && <span className="tiny muted">Clear the {b.total} open blocker{b.total === 1 ? "" : "s"} first, then revalidate.</span>}
          {editable && (
            <div>
              <AiRun projectId={id} task="audit" dialogKey="revalidate-brd" label={auditFresh ? "Revalidate again" : "Save & revalidate"} disabled={b.total > 0} action={saveAndRevalidateBrd.bind(null, id, doc.id, base)} back={base} searchParams={searchParams} title="Saves the guardrail check and runs the Deep Audit to verify every blocker is cleared" />
            </div>
          )}
        </li>
        <li className="col" style={{ gap: 6 }}>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <b>3. Send for approval</b>
            {inReview ? <Chip tone="info">waiting for BA Lead</Chip> : approved ? <Chip tone="ok">approved</Chip> : readyToSend ? <Chip tone="info">ready</Chip> : <Chip tone="grey">locked</Chip>}
          </div>
          {inReview && <span className="small muted"><Link href={`/projects/${id}/approvals#BRD`}>Open the approval page</Link> to see who has been asked.</span>}
          {editable && (
            readyToSend ? (
              canSend ? (
                <div>
                  <AiRun projectId={id} task="audit" dialogKey="send-brd-fix" label={doc.status === "CHANGES_REQUESTED" ? "Resubmit for approval" : "Send for approval"} title="Sends the BRD to the BA Lead you choose" action={submitBrd.bind(null, id, doc.id, base)} back={base} searchParams={searchParams}
                    fields={<ApproverSelect candidates={approval?.candidates ?? []} role="BA Lead" defaultId={approval?.history.find((h) => h.approver)?.approver?.id} />} />
                </div>
              ) : <span className="tiny muted">You do not have permission to send the BRD for approval.</span>
            ) : <span className="tiny muted">Available once the blockers are fixed and revalidation has passed.</span>
          )}
        </li>
        <li className="col" style={{ gap: 6 }}>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <b>4. Resume FSD approval</b>
            {approved ? <Chip tone="ok">unlocked</Chip> : <Chip tone="grey">locked</Chip>}
          </div>
          <span className="small muted">The FSD is approved after this BRD. Once the BA Lead approves the BRD (and the client signs it off), the FSD approval workflow opens: BA Lead review, then client sign-off.</span>
          {approved && <div><Link className="btn sm" href={`/projects/${id}/fsd`}>Open the FSD</Link></div>}
        </li>
      </ol>
    </section>
  );

  return (
    <>
      <PageHead
        eyebrow={`${p.name} · Requirements`}
        title={
          <span className="row" style={{ gap: 10 }}>
            Fix what blocks BRD v{doc.version} <Chip tone={STATUS[doc.status]?.[1] ?? "grey"}>{STATUS[doc.status]?.[0] ?? human(doc.status)}</Chip>
          </span>
        }
      >
        <Link className="btn" href={brdBase}>Read the BRD</Link>
        <Link className="btn" href={`/projects/${id}/approvals#BRD`}>Approval page</Link>
      </PageHead>
      <Flash searchParams={searchParams} />
      <ApprovalStatusNote projectId={id} item={approval} />
      <IssuesTabs base={brdBase} active="fix" blocking={b.total} fix={{ href: base, count: b.total }} />

      {!editable && (
        <div className="notice info between" style={{ gap: 8, flexWrap: "wrap" }}>
          <span className="small">
            {!editor
              ? <>You can review these corrections, but only a BA or BA Lead can apply them. You are signed in as {user.roles.map((r) => ROLE_LABELS[r] ?? r).join(", ") || "a viewer"}.</>
              : <>BRD v{doc.version} is {human(doc.status).toLowerCase()}. {inReview ? "The BA Lead is reviewing it; corrections unlock again if changes are requested." : approved ? "It is approved, so the FSD approval workflow is open." : "This version can no longer be edited."}</>}
          </span>
          <Link className="btn sm" href={approved ? `/projects/${id}/fsd` : brdBase}>{approved ? "Open the FSD" : "Open the BRD"}</Link>
        </div>
      )}
      {doc.status === "CHANGES_REQUESTED" && doc.reviewNote && <div className="notice warn"><b>Changes requested:</b> {doc.reviewNote}</div>}

      {workflow}

      <section className="card col" style={{ gap: 12 }}>
        <div className="between" style={{ gap: 8, flexWrap: "wrap" }}>
          <div>
            <h2 style={{ margin: 0 }}>Pending corrections {b.total > 0 && <Chip tone="block">{b.total}</Chip>}</h2>
            <p className="tiny muted" style={{ margin: "4px 0 0" }}>Everything below must be cleared before BRD v{doc.version} can be sent for approval.</p>
          </div>
          {editable && b.total > 0 && (
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              {aiChecks.length > 0 ? (
                <AiRun projectId={id} task="brd" dialogKey="fix-all-brd" label={`Fix all ${b.total} blockers`} title="Confirms the AI-drafted content, accepts the proposed defaults and rewrites the AI-fixable parts as a new BRD version" action={fixAllWithAi.bind(null, id, doc.id, base)} back={base} searchParams={searchParams} fields={<>{hiddenFindings}</>} />
              ) : (
                <form action={fixAllBrdBlockers.bind(null, id, doc.id, base)}>
                  {hiddenFindings}
                  <PendingButton className="btn primary" pendingText="Fixing…">Fix all {b.total} blockers</PendingButton>
                </form>
              )}
            </div>
          )}
        </div>
        {b.total === 0 && <div className="notice ok">No pending corrections. This BRD is ready for the next step in the workflow above.</div>}
      </section>

      {b.statements.length > 0 && (
        <section className="card col" style={{ gap: 8 }} id="statements">
          <div className="between" style={{ gap: 8, flexWrap: "wrap" }}>
            <h3 style={{ margin: 0 }}>Confirm {b.statements.length} AI-drafted statement{b.statements.length === 1 ? "" : "s"}</h3>
            {editable && (
              <form action={confirmDrafts.bind(null, id, doc.id, base)}>
                <PendingButton className="btn sm" pendingText="Confirming…">Confirm all I have read</PendingButton>
              </form>
            )}
          </div>
          {b.statements.map((s) => (
            <div key={`${s.si}-${s.k}`} id={`stm-${s.si}-${s.k}`} className="stmt ai col" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                <Chip tone="warn">AI-drafted</Chip>
                <span className="tiny muted">{s.si + 1}. {s.heading}{s.codes.length ? ` · ${s.codes.join(", ")}` : ""}</span>
              </div>
              <span>{s.text}</span>
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                {editable && (
                  <form action={statementAction.bind(null, id, doc.id, `${base}#stm-${s.si}-${s.k}`)}>
                    <input type="hidden" name="section" value={s.si} /><input type="hidden" name="statement" value={s.k} /><input type="hidden" name="op" value="confirm" />
                    <button className="btn sm primary">Confirm</button>
                  </form>
                )}
                <Link className="btn sm" href={openStatement(s.si, s.k)}>Open in BRD</Link>
              </div>
            </div>
          ))}
        </section>
      )}

      {b.requirements.length > 0 && (
        <section className="card col" style={{ gap: 8 }} id="requirements">
          <h3 style={{ margin: 0 }}>Confirm {b.requirements.length} AI-drafted requirement{b.requirements.length === 1 ? "" : "s"}</h3>
          {b.requirements.map((r) => (
            <div key={r.id} id={`req-${r.code}`} className="stmt ai col" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                <Chip tone="info">{r.code}</Chip>
                <span className="tiny muted">{r.type.replace("_", " ").toLowerCase()} · {r.priority.toLowerCase()}</span>
              </div>
              <b className="small">{r.title}</b>
              <span>{r.description}</span>
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                {editable && (
                  <form action={confirmRequirement.bind(null, id, r.id, `${base}#req-${r.code}`)}>
                    <button className="btn sm primary">Confirm requirement</button>
                  </form>
                )}
                <Link className="btn sm" href={openBrd(r.code)}>Open in BRD</Link>
              </div>
            </div>
          ))}
        </section>
      )}

      {b.questions.length > 0 && (
        <section className="card col" style={{ gap: 8 }} id="questions">
          <h3 style={{ margin: 0 }}>Answer {b.questions.length} open client question{b.questions.length === 1 ? "" : "s"}</h3>
          {b.questions.map((f) => (
            <div key={f.id} id={`q-${f.code}`} className="stmt col" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                <Chip tone="block">{f.code}</Chip>
                <Chip tone="warn">Blocking</Chip>
                <Link className="tiny" href={openFinding(f)}>Open in BRD</Link>
              </div>
              <span>{f.question}</span>
              <span className="tiny muted">Context: {f.description}</span>
              <span className="tiny muted">Proposed default: {f.proposedDefault}</span>
              {editable && (
                <form action={findingAction.bind(null, id, f.id, `${base}#q-${f.code}`)} className="col" style={{ gap: 6 }}>
                  <input name="answer" className="input" placeholder="Client's answer" aria-label={`Answer to ${f.code}`} />
                  <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                    <button className="btn sm primary" name="op" value="answer">Save answer</button>
                    <button className="btn sm" name="op" value="acceptDefault" formNoValidate>Accept the default</button>
                  </div>
                </form>
              )}
            </div>
          ))}
        </section>
      )}

      {b.otherChecks.length > 0 && (
        <section className="card col" style={{ gap: 8 }} id="guardrail-checks">
          <h3 style={{ margin: 0 }}>Fix {b.otherChecks.length} blocking guardrail issue{b.otherChecks.length === 1 ? "" : "s"}</h3>
          {b.otherChecks.map((c, i) => (
            <div key={`${c.rule}-${c.ref}-${i}`} className="stmt col" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                <Chip tone="block">{c.rule}</Chip>
                <span className="tiny muted">{c.ref}</span>
                {c.rule in AI_FIXABLE_RULES && <Chip tone="warn">AI can fix: {AI_FIXABLE_RULES[c.rule]}</Chip>}
                {c.ref !== "Document" && <Link className="tiny" href={openBrd(c.ref)}>Open in BRD</Link>}
              </div>
              <span>{c.message}</span>
              {c.quote && <span className="tiny muted">“{c.quote}”</span>}
              {editable && c.rule in AI_FIXABLE_RULES && (
                <div>
                  <AiRun projectId={id} task="brd" dialogKey="brd-fix" label="Fix with AI" primary={false} title="Rewrites the affected requirements and sections as a new BRD version; everything else is kept" action={fixGuardrails.bind(null, id)} back={base} searchParams={searchParams} />
                </div>
              )}
            </div>
          ))}
        </section>
      )}

      {b.openGaps.length > 0 && (
        <section className="card col" style={{ gap: 8 }} id="gaps">
          <div className="between" style={{ gap: 8, flexWrap: "wrap" }}>
            <h3 style={{ margin: 0 }}>Decide {b.openGaps.length} critical Deep Audit finding{b.openGaps.length === 1 ? "" : "s"}</h3>
            {editable && (
              <AiRun projectId={id} task="audit" dialogKey="gaps-default" label="Accept all defaults & revalidate" primary={false} title="Records every proposed default in the BRD, then runs the Deep Audit again" action={acceptAuditDefaultsHere.bind(null, id, doc.id, base)} back={base} searchParams={searchParams} />
            )}
          </div>
          {b.openGaps.map((g) => (
            <div key={g.gap_id} id={`gap-${anchorOf(g.gap_id)}`} className="stmt col" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                <Chip tone="block">{g.severity.replace(/_/g, " ").toLowerCase()}</Chip>
                <span className="tiny muted">{g.category} · {g.brd_ref}</span>
              </div>
              <span>{g.flaw_or_ambiguity_description}</span>
              {g.evidence_quote && <span className="tiny muted">“{g.evidence_quote}”</span>}
              <span className="tiny muted">Proposed default: {g.recommended_default_assumption}</span>
              {editable && (
                <div className="col" style={{ gap: 6 }}>
                  <form action={resolveGapHere.bind(null, id, doc.id, `${base}#gap-${anchorOf(g.gap_id)}`)}>
                    <input type="hidden" name="gapId" value={g.gap_id} />
                    <input type="hidden" name="resolution" value={g.recommended_default_assumption} />
                    <button className="btn sm primary">Quick fix: use the proposed default</button>
                  </form>
                  <form action={resolveGapHere.bind(null, id, doc.id, `${base}#gap-${anchorOf(g.gap_id)}`)} className="col" style={{ gap: 6 }}>
                    <input type="hidden" name="gapId" value={g.gap_id} />
                    <textarea name="resolution" className="input" rows={2} placeholder="Add your own decision or input" aria-label={`Decision for ${g.gap_id}`} defaultValue={g.recommended_default_assumption} />
                    <div><button className="btn sm">Save my input</button></div>
                  </form>
                </div>
              )}
            </div>
          ))}
        </section>
      )}

      {!editable && inReview && <span className="tiny muted">BRD v{doc.version} is waiting for the BA Lead&apos;s decision. <Link href={`/projects/${id}/approvals#BRD`}>Open the approval page</Link>.</span>}
    </>
  );
}
