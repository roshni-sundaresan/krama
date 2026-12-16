import Link from "next/link";
import { ChatPanel } from "@/components/chat-panel";
import { ApprovalStatusNote, ApproverSelect, loadApprovals } from "@/components/approvals";
import { AiRun } from "@/components/ai-run";
import { WorkflowSteps } from "@/components/workflow-steps";
import { outOfScope } from "@/components/scope";
import { AI_FIXABLE_RULES, BRD_SECTIONS, LENS_LABELS, runBrdRuleChecks, type RuleFinding } from "@krama/shared";
import { confirmAllRequirements, findingAction, fixGuardrails, pauseDraft, recheckGuardrails, resolveGapHere, startDraft, startQuickDraft, statementAction, submitBrd, updateRequirement, draftFsdAction, confirmDrafts } from "@/app/actions";
import { AutoRefresh } from "@/components/nav";
import { RunLog, RunProgress } from "@/components/run-progress";
import { GuardrailCheckNote } from "@/components/guardrail-check";
import { GuardrailRemediation } from "@/components/guardrail-remediation";
import { PageTabs } from "@/components/page-tabs";
import { PendingButton } from "@/components/pending-button";
import { Menu } from "@/components/menu";
import { Chip, Empty, Flash, NotFound, PageHead, one, type SP, type Tone } from "@/components/ui";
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
const sevTone = (s: string): Tone => (s === "CRITICAL_BLOCKER" || s === "HIGH" ? "block" : s === "MEDIUM" ? "warn" : "grey");

export default async function BrdPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const blocked = await outOfScope(id, "brd");
  if (blocked) return blocked;
  const user = await requireUser();
  const [ws, fws, approvals] = await Promise.all([
    load<Workspace>(`/projects/${id}/brd`),
    load<{ document: { id: string; version: number; status: string; content: { brdVersion: number; functions: unknown[]; screens: unknown[] } } | null; brdNewer?: boolean }>(`/projects/${id}/fsd`).catch(() => null),
    loadApprovals(id),
  ]);
  const fsd = fws?.document ?? null;
  const approval = approvals?.items.find((i) => i.type === "BRD");
  if (!ws) return <NotFound />;
  const { project: p, document: doc, requirements, findings, sources, run, engine, audit } = ws;
  const editor = can(user, "brd.draft");
  const engineNote = engine && engine.provider !== "rules"
    ? <>Generate uses <b>{engine.providerLabel}</b> ({engine.model}) with your API key ••••{engine.hint}, applies this project&apos;s guardrails, and asks before spending tokens.</>
    : <>Generate uses Krama&apos;s <b>placeholder rules</b>, which only copy matching lines. For a full BRD and FSD, <Link href="/profile#ai">add your AI key</Link> (Anthropic, DeepSeek or another provider).</>;

  if (!doc || doc.status === "DRAFTING" || doc.content.sections.length === 0) {
    const drafting = doc?.status === "DRAFTING" || run?.status === "RUNNING";
    return (
      <>
        <PageHead eyebrow={`${p.name} · Requirements`} title="BRD" />
        <Flash searchParams={searchParams} />
        <WorkflowSteps projectId={id} active="brd" />
        {drafting && run ? (
          <>
            <AutoRefresh every={3000} />
            <RunProgress run={run} usage={ws.runUsage} engine={engine && engine.provider !== "rules" ? `${engine.providerLabel} · ${engine.model}` : "placeholder rules"} requirements={requirements} findings={findings} pause={editor ? pauseDraft.bind(null, id) : undefined} />
          </>
        ) : (
        <section className="card col" style={{ maxWidth: 760 }}>
          {run?.status === "PAUSED" ? (
            <>
              <h2>Drafting paused</h2>
              <div className="notice ok small">
                {requirements.length
                  ? <>Kept from the paused run: {requirements.length} requirements{findings.length ? ` and ${findings.length} client questions` : ""}. <b>Resume drafting</b> continues from {findings.length || run.stage === "DRAFTING" ? "writing the BRD" : "the client questions"}, as long as the intake pack is unchanged.</>
                  : <>Nothing was extracted before the pause, so resuming starts from the beginning.</>}
              </div>
              <p className="small muted" style={{ margin: 0 }}>{engineNote} <Link href="/profile#ai-tasks">Change the model</Link> first if you want a different one.</p>
              {run.log && run.log.length > 0 && (
                <details>
                  <summary className="small" style={{ cursor: "pointer" }}>What happened in this run ({run.log.length} steps)</summary>
                  <div style={{ marginTop: 8 }}><RunLog log={run.log} /></div>
                </details>
              )}
              {editor && <AiRun projectId={id} task="brd" label="Resume drafting" action={startDraft.bind(null, id)} back={`/projects/${id}/brd`} searchParams={searchParams} />}
            </>
          ) : run?.status === "FAILED" ? (
            <>
              <h2>Drafting did not finish</h2>
              <div className="notice err">{run.error ?? "The AI step failed."} Nothing was lost; try again.</div>
              {requirements.length > 0 && (
                <div className="notice ok small">
                  Saved from this run: {requirements.length} requirements{findings.length ? ` and ${findings.length} client questions` : ""}. If the intake pack is unchanged, <b>Try again</b> continues from writing the BRD instead of starting over.
                </div>
              )}
              {run.log && run.log.length > 0 && (
                <details>
                  <summary className="small" style={{ cursor: "pointer" }}>What happened in this run ({run.log.length} steps)</summary>
                  <div style={{ marginTop: 8 }}><RunLog log={run.log} /></div>
                </details>
              )}
              <p className="small muted" style={{ margin: 0 }}>{engineNote}</p>
              {editor && <AiRun projectId={id} task="brd" label="Try again" action={startDraft.bind(null, id)} back={`/projects/${id}/brd`} searchParams={searchParams} />}
            </>
          ) : (
            <>
              <h2>No BRD yet</h2>
              <p className="muted" style={{ margin: 0 }}>Upload the SOW and requirement documents to the Intake pack and clear its readiness check, then generate the BRD and FSD together.</p>
              <p className="small muted" style={{ margin: 0 }}>{engineNote}</p>
              <div className="row" style={{ gap: 8 }}>
                {editor && <AiRun projectId={id} task="brd" dialogKey="brd-quick" label="Quick draft (BRD only)" action={startQuickDraft.bind(null, id)} back={`/projects/${id}/brd`} searchParams={searchParams} title="Fastest first read: requirements and the BRD only. No separate client-question pass and no FSD (generate it later from the FSD page)." />}
                {editor && <AiRun projectId={id} task="brd" label="Generate BRD + FSD" primary={false} action={startDraft.bind(null, id)} back={`/projects/${id}/brd`} searchParams={searchParams} title="Full generation: requirements, client questions, the BRD and the FSD" />}
                <Link className="btn" href={`/projects/${id}/intake`}>Open intake pack</Link>
              </div>
            </>
          )}
        </section>
        )}
        {/* the chat is available before the document exists too */}
        <ChatPanel projectId={id} page="brd" path={`/projects/${id}/brd`} />
      </>
    );
  }

  const content = doc.content;
  const sp = await searchParams;
  const si = Math.min(Math.max(Number(one(sp.s) ?? (content.sections.findIndex((s) => s.heading === "Functional requirements") + 1 || 1)) - 1, 0), content.sections.length - 1);
  const section = content.sections[si]!;
  const back = `/projects/${id}/brd?s=${si + 1}`;
  const editable = editor && (doc.status === "DRAFT" || doc.status === "CHANGES_REQUESTED");

  const checks: RuleFinding[] = runBrdRuleChecks({ requirements, findings: findings.map((f) => ({ ...f })), document: content });
  const blockN = checks.filter((c) => c.severity === "CRITICAL_BLOCKER" || c.severity === "HIGH").length;
  const blockers = collectBrdBlockers(doc, requirements, findings, audit);
  const fixHref = `/projects/${id}/brd/fix`;
  const warnN = checks.filter((c) => c.severity === "MEDIUM").length;
  const openQ = findings.filter((f) => f.status === "OPEN");
  const byCode = new Map(requirements.map((r) => [r.code, r]));
  const srcName = new Map(sources.map((s) => [s.id, s.title]));

  const codesIn = (i: number) => {
    const sec = content.sections[i]!;
    const t = REQ_SECTION[sec.heading];
    const codes = new Set(sec.statements.flatMap((s) => s.requirementCodes));
    if (t) requirements.filter((r) => r.type === t).forEach((r) => codes.add(r.code));
    return codes;
  };
  const sectionTone = (i: number): string => {
    const sec = content.sections[i]!;
    const codes = codesIn(i);
    const cs = checks.filter((c) => codes.has(c.ref) || c.ref === `Section ${i + 1}`);
    if (sec.statements.some((s) => s.aiSuggested && !s.confirmed) || cs.some((c) => sevTone(c.severity) === "block")) return "#d64545";
    if (cs.length || findings.some((f) => f.status === "OPEN" && f.relatedRequirementCodes.some((c) => codes.has(c)))) return "#f5a524";
    return "#1fa39c";
  };
  const codes = codesIn(si);
  const reqType = REQ_SECTION[section.heading];
  const reqs = reqType ? requirements.filter((r) => r.type === reqType) : [];
  const sectionFindings = findings.filter((f) => f.relatedRequirementCodes.some((c) => codes.has(c)));
  const lensList = sectionFindings.length ? sectionFindings : findings;

  // Issues flagged when this version was first checked that no longer apply: shown as addressed, not as pending.
  const baseline = ((doc.generation as { issueBaseline?: { items?: { rule: string; refs: string[]; text: string }[] } } | null)?.issueBaseline?.items) ?? [];
  const nowKeys = new Set(checks.map((c) => `${c.rule}|${c.ref}`));
  const addressed = baseline.flatMap((b) => b.refs.map((ref) => ({ rule: b.rule, ref, text: b.text }))).filter((a) => !nowKeys.has(`${a.rule}|${a.ref}`));
  const issuesPanel = (
    <>
      <GuardrailCheckNote check={(doc.generation as { guardrailCheck?: never } | null)?.guardrailCheck} doc={`BRD v${doc.version}`} />
      <GuardrailRemediation
        doc="BRD"
        projectId={id}
        editable={editable}
        issues={[
          ...checks.map((c) => ({ rule: c.rule, level: (c.severity === "MEDIUM" || c.severity === "LOW" ? "WARN" : "BLOCK") as "WARN" | "BLOCK", text: c.message, refs: [c.ref] })),
          ...(doc.unconfirmed > 0 ? [{ rule: "BA-G10", level: "BLOCK" as const, text: `${doc.unconfirmed} AI-drafted statement${doc.unconfirmed === 1 ? "" : "s"} in the BRD text not yet confirmed by a BA.`, refs: ["BRD text"] }] : []),
        ]}
        ai={editable && checks.some((c) => c.rule in AI_FIXABLE_RULES) ? (
          <AiRun projectId={id} task="brd" dialogKey="brd-fix" label={`Fix ${checks.filter((c) => c.rule in AI_FIXABLE_RULES).length} with AI`} action={fixGuardrails.bind(null, id)} back={`/projects/${id}/brd`} searchParams={searchParams} title="Rewrites the affected requirements and sections as a new BRD version; everything else is kept" />
        ) : undefined}
        bulk={checks.some((c) => c.rule === "BA-G10") || doc.unconfirmed > 0 ? (
          <form action={confirmDrafts.bind(null, id, doc.id, `/projects/${id}/brd?view=issues#guardrails`)} className="notice info between" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <span className="small"><b>BA-G10:</b> {doc.unconfirmed} AI-drafted statement{doc.unconfirmed === 1 ? "" : "s"} and {checks.filter((c) => c.rule === "BA-G10").length} requirement{checks.filter((c) => c.rule === "BA-G10").length === 1 ? "" : "s"} not yet confirmed. Confirm them once you have read them.</span>
            <PendingButton className="btn sm primary" pendingText="Confirming…">I have reviewed them: confirm all</PendingButton>
          </form>
        ) : undefined}
        inline={(i) => {
          if (i.rule !== "BA-G07") return null;
          const f = findings.find((x) => x.code === i.refs[0] && x.status === "OPEN");
          if (!f) return null;
          return (
            <form action={findingAction.bind(null, id, f.id, `/projects/${id}/brd?view=issues#guardrails`)} className="col" style={{ gap: 6, marginTop: 6 }}>
              <span className="tiny muted">Proposed default: {f.proposedDefault}</span>
              <input name="answer" className="input" placeholder="Client's answer" aria-label={`Answer to ${f.code}`} />
              <div className="row" style={{ gap: 6 }}>
                <button className="btn sm primary" name="op" value="answer">Save answer</button>
                <button className="btn sm" name="op" value="acceptDefault" formNoValidate>Accept the default</button>
              </div>
            </form>
          );
        }}
        recheck={<form action={recheckGuardrails.bind(null, id, "brd", doc.id, `/projects/${id}/brd?view=issues#guardrails`)}><button className="btn sm">Revalidate guardrails</button></form>}
        extra={blockN === 0 && fsd ? (
          <div className={fsd.content.brdVersion < doc.version ? "notice warn" : "notice ok"} style={{ margin: 0 }}>
            {fsd.content.brdVersion < doc.version
              ? <>FSD v{fsd.version} was drafted from BRD v{fsd.content.brdVersion}; it does not carry these fixes yet. Send this BRD for approval now, then <Link href={`/projects/${id}/fsd`}>regenerate the FSD from its page</Link> (drafting an FSD needs the approved BRD).</>
              : <>All blocking issues are cleared and FSD v{fsd.version} matches this BRD.</>}
          </div>
        ) : undefined}
      />
      {blockers.openGaps.length > 0 && (
        <section className="card col" style={{ gap: 8 }} id="audit-gaps">
          <div className="between" style={{ gap: 8, flexWrap: "wrap" }}>
            <h3 style={{ margin: 0 }}>Review &amp; fix {blockers.openGaps.length} critical Deep Audit finding{blockers.openGaps.length === 1 ? "" : "s"}</h3>
            <Link className="btn sm" href={`${fixHref}#gaps`}>Open all in Fix blockers</Link>
          </div>
          <p className="tiny muted" style={{ margin: 0 }}>Quick fix records Krama&apos;s proposed default in one click. Or type your own decision and save it.</p>
          {blockers.openGaps.map((g) => (
            <div key={g.gap_id} id={`gap-${g.gap_id.replace(/[^A-Za-z0-9_-]/g, "-")}`} className="stmt col" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                <Chip tone="block">{g.severity.replace(/_/g, " ").toLowerCase()}</Chip>
                <span className="tiny muted">{g.category} · {g.brd_ref}</span>
              </div>
              <span>{g.flaw_or_ambiguity_description}</span>
              {g.evidence_quote && <span className="tiny muted">“{g.evidence_quote}”</span>}
              <span className="tiny muted">Proposed default: {g.recommended_default_assumption}</span>
              {editable && (
                <div className="col" style={{ gap: 6 }}>
                  <form action={resolveGapHere.bind(null, id, doc.id, `/projects/${id}/brd?view=issues#audit-gaps`)}>
                    <input type="hidden" name="gapId" value={g.gap_id} />
                    <input type="hidden" name="resolution" value={g.recommended_default_assumption} />
                    <button className="btn sm primary">Quick fix: use the proposed default</button>
                  </form>
                  <form action={resolveGapHere.bind(null, id, doc.id, `/projects/${id}/brd?view=issues#audit-gaps`)} className="col" style={{ gap: 6 }}>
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
      {addressed.length > 0 && (
        <details className="card" open={blockN === 0}>
          <summary className="small" style={{ cursor: "pointer", fontWeight: 600 }}><Chip tone="ok">Addressed</Chip> {addressed.length} issue{addressed.length === 1 ? "" : "s"} fixed since this version was first checked</summary>
          <ul className="small bul" style={{ margin: "8px 0 0", paddingLeft: 18 }}>
            {addressed.slice(0, 60).map((a, n) => (
              <li key={`${a.rule}-${a.ref}-${n}`}>✓ <Chip tone="ok">{a.rule}</Chip> <Link href={`#${a.ref}`}>{a.ref}</Link> <span className="muted">{a.text}</span></li>
            ))}
          </ul>
        </details>
      )}
    </>
  );

  const stmtPending = content.sections.map((sec, i) => ({ i, heading: sec.heading, n: sec.statements.filter((x) => x.aiSuggested && !x.confirmed).length })).filter((x) => x.n > 0);
  const reqPending = checks.filter((c) => c.rule === "BA-G10").length;
  const qPending = checks.filter((c) => c.rule === "BA-G07").length;
  const otherBlock = checks.filter((c) => (c.severity === "CRITICAL_BLOCKER" || c.severity === "HIGH") && c.rule !== "BA-G10" && c.rule !== "BA-G07").length;
  const gapsPending = blockers.openGaps.length;
  const draftsPending = doc.unconfirmed + reqPending;
  const todoCard = editable && (
    <section id="todo" className="card col" style={{ gap: 10, borderColor: draftsPending || qPending || otherBlock || gapsPending ? "#f5a524" : "#1fa39c" }}>
      <h2 style={{ margin: 0 }}>{draftsPending || qPending || otherBlock || gapsPending ? "Before you can send this BRD for approval" : "Ready to send for approval"}</h2>
      {!(draftsPending || qPending || otherBlock || gapsPending) ? (
        <p style={{ margin: 0 }}>Nothing is blocking. Press <b>Send for approval</b> at the top of the page and choose the BA Lead. When the BA Lead approves, the FSD can be approved.</p>
      ) : (
        <ol className="col" style={{ gap: 12, paddingLeft: 20, margin: 0 }}>
          {draftsPending > 0 && (
            <li className="col" style={{ gap: 6 }}>
              <span><b>Confirm the AI-drafted content:</b> {doc.unconfirmed} statement{doc.unconfirmed === 1 ? "" : "s"} in the BRD text{reqPending ? ` and ${reqPending} requirement${reqPending === 1 ? "" : "s"}` : ""}. Read them first; Krama cannot confirm them for you.</span>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <form action={confirmDrafts.bind(null, id, doc.id, `/projects/${id}/brd#todo`)}><PendingButton className="btn sm primary" pendingText="Confirming…">I have read them: confirm all {draftsPending}</PendingButton></form>
                <Link className="btn sm" href={fixHref}>Review them one by one</Link>
              </div>
              {stmtPending.length > 0 && <span className="tiny muted">Statements waiting, by section: {stmtPending.map((x, k) => <span key={x.i}>{k ? " · " : ""}<Link href={`/projects/${id}/brd?s=${x.i + 1}`}>{x.i + 1}. {x.heading} ({x.n})</Link></span>)}</span>}
            </li>
          )}
          {qPending > 0 && (
            <li className="col" style={{ gap: 6 }}>
              <span><b>Answer {qPending} open client question{qPending === 1 ? "" : "s"}.</b> Give the client&apos;s answer, or accept Krama&apos;s proposed default.</span>
              <div><Link className="btn sm primary" href={fixHref}>Answer them</Link></div>
            </li>
          )}
          {otherBlock > 0 && (
            <li className="col" style={{ gap: 6 }}>
              <span><b>Fix {otherBlock} other blocking issue{otherBlock === 1 ? "" : "s"}</b> (for example a requirement with no source or no acceptance criterion).</span>
              <div><Link className="btn sm primary" href={fixHref}>Show me what to fix</Link></div>
            </li>
          )}
          {gapsPending > 0 && (
            <li className="col" style={{ gap: 6 }}>
              <span><b>Decide {gapsPending} critical Deep Audit finding{gapsPending === 1 ? "" : "s"}.</b> Give your own answer or accept Krama&apos;s proposed default.</span>
              <div><Link className="btn sm primary" href={`${fixHref}#gaps`}>Decide them</Link></div>
            </li>
          )}
        </ol>
      )}
      <p className="tiny muted" style={{ margin: 0 }}>Order: 1. clear this list · 2. Send for approval (top of page) · 3. the BA Lead approves · 4. then the FSD can be approved.</p>
    </section>
  );

  const view = one(sp.fb) === "1" ? "redraft" : (["issues", "approval", "redraft"].includes(one(sp.view) ?? "") ? one(sp.view)! : "doc");
  const todoCount = draftsPending + qPending + otherBlock + gapsPending;
  const dl = (label: string, path: string) => <a key={label} className="menu-item" role="menuitem" href={`/api/download?path=${encodeURIComponent(path)}`}>{label}</a>;
  const sendButton = editable && can(user, "brd.submit") ? (
    <AiRun projectId={id} task="audit" dialogKey="send-brd" label={doc.status === "CHANGES_REQUESTED" ? "Resubmit for approval" : "Send for approval"} title="Runs the Deep Audit, then sends the BRD to the approver you choose" action={submitBrd.bind(null, id, doc.id, `/projects/${id}/brd`)} back={`/projects/${id}/brd`} searchParams={searchParams}
      fields={<ApproverSelect candidates={approval?.candidates ?? []} role="BA Lead" defaultId={approval?.history.find((h) => h.approver)?.approver?.id} />} />
  ) : null;

  return (
    <>
      <PageHead
        eyebrow={`${p.name} · Requirements`}
        title={
          <span className="row" style={{ gap: 10 }}>
            BRD v{doc.version} <Chip tone={STATUS[doc.status]![1]}>{STATUS[doc.status]![0]}</Chip>
            {blockers.total > 0 && <Chip tone="block">{blockers.total} blocking</Chip>}
          </span>
        }
      >
        {sendButton}
        {!editable && <Link href={`/projects/${id}/approvals#BRD`} className="btn primary">Approval page</Link>}
        <Menu label={<>More <span className="caret">▾</span></>}>
          <Link className="menu-item" role="menuitem" href={`/projects/${id}/brd/view?doc=${doc.id}`}>Read full BRD</Link>
          {dl("BRD · Word", `/documents/${doc.id}/export?format=docx`)}
          {dl("BRD · PDF", `/documents/${doc.id}/export?format=pdf`)}
          {dl("BRD · Markdown", `/documents/${doc.id}/export?format=md`)}
          {fsd && dl("FSD · Word", `/fsd/${fsd.id}/export?format=docx`)}
          {fsd && dl("FSD · PDF", `/fsd/${fsd.id}/export?format=pdf`)}
          {fsd && dl("BRD + FSD · Word (zip)", `/projects/${id}/documents/bundle?format=docx`)}
          {fsd && dl("BRD + FSD · PDF (zip)", `/projects/${id}/documents/bundle?format=pdf`)}
        </Menu>
      </PageHead>
      <Flash searchParams={searchParams} />
      <ApprovalStatusNote projectId={id} item={approval} />
      <PageTabs base={`/projects/${id}/brd`} active={view} tabs={[
        { key: "doc", label: "Content" },
        { key: "issues", label: "Blocking issues", count: blockers.total },
        { key: "approval", label: "Approval" },
        { key: "redraft", label: "Redraft and history" },
      ]} />

      {view === "issues" && (
        <>
          {todoCard}
          {issuesPanel}
        </>
      )}

      {view === "approval" && (
        <section className="col" style={{ gap: 12, maxWidth: 820 }}>
          {doc.status === "CHANGES_REQUESTED" && doc.reviewNote && <div className="notice warn"><b>BA Lead comments:</b> {doc.reviewNote}</div>}
          <div className="card col" style={{ gap: 8 }}>
            <h2 style={{ margin: 0 }}>Where this BRD stands</h2>
            <p className="small" style={{ margin: 0 }}>Status: <b>{STATUS[doc.status]![0]}</b>. {blockers.total ? <>{blockers.total} blocking issue{blockers.total === 1 ? "" : "s"} must be cleared before it can be sent. <Link href={`/projects/${id}/brd?view=issues`}>Fix them</Link>.</> : "Nothing is blocking it."}</p>
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              {sendButton}
              <Link className="btn" href={`/projects/${id}/approvals#BRD`}>Open the approvals page</Link>
            </div>
          </div>
          {fsd ? (
            <div className="notice ok between" style={{ gap: 8 }}>
              <span className="small">FSD v{fsd.version} is drafted alongside this BRD ({fsd.content.functions.length} functions, {fsd.content.screens.length} screens, from BRD v{fsd.content.brdVersion}).{fws?.brdNewer ? " The BRD has changed since; redraft it from the FSD page." : ""}</span>
              <Link href={`/projects/${id}/fsd`} className="btn sm">Open FSD</Link>
            </div>
          ) : can(user, "fsd.draft") ? (
            <div className="notice warn between" style={{ gap: 8 }}>
              <span className="small">{run?.status === "PAUSED" ? "Drafting was paused after the BRD was written; the FSD is not written yet." : "No FSD yet. Krama drafts it from this BRD so both move forward together."}</span>
              <AiRun projectId={id} task="fsd" dialogKey="fsd-resume" label={run?.status === "PAUSED" ? "Resume: write the FSD" : "Draft FSD now"} action={draftFsdAction.bind(null, id)} back={`/projects/${id}/brd?view=approval`} searchParams={searchParams} />
            </div>
          ) : null}
        </section>
      )}

      {view === "redraft" && (
        <section className="col" style={{ gap: 12, maxWidth: 820 }}>
          <div className="card col" style={{ gap: 8 }}>
            <h2 style={{ margin: 0 }}>Versions</h2>
            <p className="small" style={{ margin: 0 }}>{engineNote} This version: {doc.generation?.provider && doc.generation.provider !== "stub" && doc.generation.provider !== "krama-rules" ? `${doc.generation.provider} (${doc.generation.model})` : "placeholder rules"}. Drafted {fmtDate(doc.generation?.generatedAt ?? doc.createdAt)} from {sources.length} masked source{sources.length === 1 ? "" : "s"}.</p>
            <p className="small" style={{ margin: 0 }}>Versions: {ws.versions.filter((v) => v.status !== "DRAFTING").map((v, i) => <span key={v.id}>{i ? ", " : ""}<Link href={`/projects/${id}/brd/view?doc=${v.id}`}>v{v.version}</Link></span>)}.</p>
          </div>
          {editor && (
            <div className="card col" style={{ gap: 10 }}>
              <h2 style={{ margin: 0 }}>Request changes or add requirements</h2>
              <p className="small muted" style={{ margin: 0 }}>A new BRD version is written with your request and the FSD is redrafted to match. The request is saved in the intake pack as a note and this version stays in the history.</p>
              <AiRun projectId={id} task="brd" dialogKey="brd-feedback" label="Apply changes and regenerate BRD + FSD" action={startDraft.bind(null, id)} back={`/projects/${id}/brd?view=redraft`} searchParams={searchParams}
                feedback={{ label: "What should change", placeholder: "For example: customers can save an application as a draft for 30 days; add a Credit Manager approval above ₹10 lakh; remove the SMS notification requirement.", required: true }} />
            </div>
          )}
          {editor && (
            <div className="card col" style={{ gap: 8 }}>
              <h2 style={{ margin: 0 }}>Start again from the intake pack</h2>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <AiRun projectId={id} task="brd" dialogKey="brd-quick" label="Quick redraft (BRD only)" primary={false} action={startQuickDraft.bind(null, id)} back={`/projects/${id}/brd?view=redraft`} searchParams={searchParams} title="Fastest: requirements and the BRD only, no client-question pass and no FSD; this version stays in the history" />
                <AiRun projectId={id} task="brd" label="Regenerate BRD + FSD" primary={false} action={startDraft.bind(null, id)} back={`/projects/${id}/brd?view=redraft`} searchParams={searchParams} title={editable ? "Writes a new BRD and FSD version from the intake pack; this version stays in the history" : `BRD v${doc.version} is ${doc.status.toLowerCase().replace(/_/g, " ")}: a new draft version is written; ${doc.status === "IN_REVIEW" ? "the review is withdrawn" : "this version stays in force until the new one is approved"}`} />
              </div>
            </div>
          )}
        </section>
      )}

      {view === "doc" && (
        <>
      <WorkflowSteps projectId={id} active="brd" />
      {editable && todoCount > 0 && (
        <div className="notice warn between" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <span className="small"><b>{todoCount} thing{todoCount === 1 ? "" : "s"} to do before this BRD can be sent for approval.</b></span>
          <Link className="btn sm primary" href={`/projects/${id}/brd?view=issues#todo`}>Open the to-do list</Link>
        </div>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "230px minmax(0,1fr) 320px", gap: 20, alignItems: "start" }} className="brdgrid">
        <nav className="card" aria-label="BRD sections" style={{ padding: 12, position: "sticky", top: 12 }}>
          <div className="tiny muted" style={{ fontWeight: 600, padding: "0 8px 8px", letterSpacing: ".06em" }}>{content.sections.length} SECTIONS</div>
          {content.sections.map((s, i) => (
            <Link key={i} href={`/projects/${id}/brd?s=${i + 1}`} className={`sec-item ${i === si ? "on" : ""}`} aria-current={i === si ? "true" : undefined}>
              <span>{i + 1}. {s.heading}</span>
              <span className="dot" style={{ background: sectionTone(i) }} aria-hidden="true" />
            </Link>
          ))}
          <p className="tiny muted" style={{ margin: "10px 8px 0" }}>Green complete · amber warnings · red blocking</p>
          {content.sections.length < BRD_SECTIONS.length && <p className="tiny" style={{ color: "var(--danger)", margin: "6px 8px 0" }}>Sections missing (BRD-G02)</p>}
        </nav>

        <section className="col" style={{ gap: 16 }}>
          {reqType && (
            <div className="card col">
              <div className="between">
                <h2>{si + 1}. {section.heading} ({reqs.length})</h2>
                {editable && reqs.some((r) => !r.confirmed) && (
                  <form action={confirmAllRequirements.bind(null, id, doc.id, back)}><button className="btn sm">Confirm all requirements</button></form>
                )}
              </div>
              {reqs.length === 0 && <Empty>No requirements of this type were found in the intake pack.</Empty>}
              {reqs.map((r) => (
                <ReqCard key={r.id} r={r} fixed={addressed.filter((a) => a.ref === r.code).map((a) => a.rule)} checks={checks.filter((c) => c.ref === r.code)} editable={editable} action={updateRequirement.bind(null, id, r.id, `${back}#${r.code}`)} srcName={srcName} />
              ))}
            </div>
          )}
          <div className="card col">
            <div className="between">
              {reqType ? <h3>Section text in the BRD ({section.statements.length} statements)</h3> : <h2>{si + 1}. {section.heading}</h2>}
              {editable && section.statements.some((s) => s.aiSuggested && !s.confirmed) && (
                <form action={statementAction.bind(null, id, doc.id, back)}>
                  <input type="hidden" name="section" value={si} /><input type="hidden" name="op" value="confirmSection" />
                  <button className="btn sm">Confirm all in this section</button>
                </form>
              )}
            </div>
            <SectionBody collapse={Boolean(reqType)} pending={section.statements.some((s) => s.aiSuggested && !s.confirmed)} open={one(sp.open) === "1"}>
            {section.statements.length === 0 && <Empty>No content in this section yet.</Empty>}
            {section.statements.map((st, k) => (
              <div key={k} id={`st-${si}-${k}`} className={`stmt ${st.aiSuggested && !st.confirmed ? "ai" : ""}`}>
                <div className="row" style={{ gap: 6 }}>
                  {st.aiSuggested && !st.confirmed ? <Chip tone="warn">AI-drafted</Chip> : <Chip tone="ok">Confirmed</Chip>}
                  {st.requirementCodes.map((c) => <Chip key={c} tone="info">{c}</Chip>)}
                </div>
                <span>{st.text}</span>
                {st.citations.length > 0 && (
                  <span className="tiny muted">Source: {st.citations.map((c) => `${srcName.get(c.sourceItemId) ?? "source"}${c.location ? ` at ${c.location}` : ""}`).join("; ")}</span>
                )}
                {editable && (
                  <details>
                    <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Confirm, edit or remove</summary>
                    <div className="row" style={{ marginTop: 8, alignItems: "flex-start" }}>
                      <form action={statementAction.bind(null, id, doc.id, back)} className="col" style={{ flex: 1, gap: 6 }}>
                        <input type="hidden" name="section" value={si} /><input type="hidden" name="statement" value={k} /><input type="hidden" name="op" value="edit" />
                        <textarea name="text" className="input" defaultValue={st.text} />
                        <div className="row">
                          <button className="btn sm">Save edit</button>
                        </div>
                      </form>
                      <div className="col" style={{ gap: 6 }}>
                        {st.aiSuggested && !st.confirmed && (
                          <form action={statementAction.bind(null, id, doc.id, back)}>
                            <input type="hidden" name="section" value={si} /><input type="hidden" name="statement" value={k} /><input type="hidden" name="op" value="confirm" />
                            <button className="btn sm primary">Confirm</button>
                          </form>
                        )}
                        <form action={statementAction.bind(null, id, doc.id, back)}>
                          <input type="hidden" name="section" value={si} /><input type="hidden" name="statement" value={k} /><input type="hidden" name="op" value="remove" />
                          <button className="btn sm danger">Remove</button>
                        </form>
                      </div>
                    </div>
                  </details>
                )}
              </div>
            ))}
            </SectionBody>
          </div>

        </section>

        <aside className="card col" style={{ position: "sticky", top: 12 }}>
          <div className="between"><h2>Lens findings</h2><span className="tiny muted">{sectionFindings.length ? "This section" : "Whole BRD"}</span></div>
                    {lensList.length === 0 && <Empty>No lens findings.</Empty>}
          {lensList.length > 0 && (
            <details open={lensList.some((f) => f.status === "OPEN") && lensList.length <= 3}>
              <summary className="small" style={{ cursor: "pointer", fontWeight: 600 }}>{lensList.filter((f) => f.status === "OPEN").length} open of {lensList.length} question{lensList.length === 1 ? "" : "s"}</summary>
              <div className="col" style={{ gap: 10, marginTop: 8 }}>{lensList.map((f) => <FindingCard key={f.id} f={f} editable={editable} action={findingAction.bind(null, id, f.id, back)} />)}</div>
            </details>
          )}
          {byCode.size > 0 && checks.length > 0 && (
            <details>
              <summary className="small" style={{ cursor: "pointer", fontWeight: 600 }}>Guardrail checks ({checks.length})</summary>
              <ul className="small" style={{ paddingLeft: 18, margin: "8px 0 0" }}>
                {checks.map((c, n) => <li key={n}><b>{c.rule}</b> {c.ref}: {c.message}</li>)}
              </ul>
            </details>
          )}
          <p className="tiny muted" style={{ margin: 0 }}>Drafted {fmtDate(doc.generation?.generatedAt ?? doc.createdAt)} from {sources.length} masked source{sources.length === 1 ? "" : "s"}.</p>
        </aside>
      </div>
        </>
      )}
      <ChatPanel projectId={id} page="brd" path={`/projects/${id}/brd`} />
    </>
  );
}

function ReqCard({ r, checks, editable, action, srcName, fixed }: { fixed?: string[]; r: Requirement; checks: RuleFinding[]; editable: boolean; action: (fd: FormData) => Promise<void>; srcName: Map<string, string> }) {
  const rows = [...r.acceptanceCriteria, { given: "", when: "", then: "" }];
  return (
    <div id={r.code} className={`stmt ${r.confirmed ? "" : "ai"}`}>
      <div className="between">
        <span style={{ fontWeight: 600 }}>{r.code} · {r.title}</span>
        <span className="row" style={{ gap: 6 }}>
          {fixed && fixed.length > 0 && <Chip tone="ok">Fixed: {fixed.join(", ")}</Chip>}
          <Chip tone="grey">{human(r.priority)}</Chip>
          {r.confirmed ? <Chip tone="ok">BA-confirmed</Chip> : <Chip tone="warn">AI-drafted</Chip>}
        </span>
      </div>
      <span>{r.description}</span>
      {r.acceptanceCriteria.map((a, i) => (
        <div key={i} className="code" style={{ whiteSpace: "normal" }}>
          <b>{r.code}-AC{i + 1}</b><br />Given {a.given}<br />When {a.when}<br />Then {a.then}
        </div>
      ))}
      {checks.length > 0 && (
        <div className="small" style={{ color: checks.some((c) => sevTone(c.severity) === "block") ? "var(--danger)" : "var(--warn-fg)" }}>
          {checks.map((c) => `${c.rule} ${c.severity === "MEDIUM" ? "Warn" : "Block"}: ${c.message}`).join(" ")}
        </div>
      )}
      <span className="tiny muted">Source: {r.citations.map((c) => `${srcName.get(c.sourceItemId) ?? "source"}${c.location ? ` at ${c.location}` : ""}`).join("; ") || "none (BA-G01)"}</span>
      {editable && (
        <details>
          <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit or confirm</summary>
          <form action={action} className="col" style={{ gap: 8, marginTop: 8 }}>
            <label className="f">Description<textarea name="description" className="input" defaultValue={r.description} /></label>
            <span className="small" style={{ fontWeight: 600 }}>Acceptance criteria (Given / When / Then)</span>
            {rows.map((a, i) => (
              <div key={i} className="grid3" style={{ gap: 6 }}>
                <input name="given" className="input" placeholder="Given" defaultValue={a.given} aria-label={`Criterion ${i + 1} given`} />
                <input name="when" className="input" placeholder="When" defaultValue={a.when} aria-label={`Criterion ${i + 1} when`} />
                <input name="then" className="input" placeholder="Then" defaultValue={a.then} aria-label={`Criterion ${i + 1} then`} />
              </div>
            ))}
            <div className="row">
              <button className="btn sm" name="intent" value="save">Save</button>
              <button className="btn sm primary" name="intent" value="confirm">Save and confirm</button>
            </div>
          </form>
        </details>
      )}
    </div>
  );
}

function FindingCard({ f, editable, action }: { f: Finding; editable: boolean; action: (fd: FormData) => Promise<void> }) {
  return (
    <div className="stmt" id={f.code} style={{ gap: 6 }}>
      <div className="row" style={{ gap: 6 }}>
        <Chip tone="info">{f.lens} {LENS_LABELS[f.lens]}</Chip>
        {f.relatedRequirementCodes.slice(0, 2).map((c) => <Chip key={c}>{c}</Chip>)}
        {f.blocking && <Chip tone="block">Blocking</Chip>}
      </div>
      <span style={{ fontWeight: 600 }}>{f.question}</span>
      <span className="small muted">Proposed default: {f.proposedDefault}</span>
      <span className="tiny muted">{f.code} · {f.status === "OPEN" ? "Open" : f.status === "ANSWERED" ? `Answered: ${f.answer}` : "Default accepted"}</span>
      {editable &&
        (f.status === "OPEN" ? (
          <form action={action} className="col" style={{ gap: 6 }}>
            <input name="answer" className="input" placeholder="Client's answer" aria-label={`Answer to ${f.code}`} />
            <div className="row">
              <button className="btn sm" name="op" value="answer">Save answer</button>
              <button className="btn sm" name="op" value="acceptDefault">Accept default</button>
            </div>
          </form>
        ) : (
          <form action={action}><button className="btn sm" name="op" value="reopen">Reopen</button></form>
        ))}
    </div>
  );
}

function SectionBody({ collapse, pending, open, children }: { collapse: boolean; pending: boolean; open?: boolean; children: React.ReactNode }) {
  if (!collapse) return <>{children}</>;
  return (
    <details open={open}>
      <summary className="small" style={{ cursor: "pointer", color: "var(--blue)" }}>Show the section text{pending ? " (some statements need confirming)" : ""}</summary>
      <div className="col" style={{ marginTop: 10 }}>{children}</div>
    </details>
  );
}
