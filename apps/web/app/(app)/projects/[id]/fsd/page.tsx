import Link from "next/link";
import { ChatPanel } from "@/components/chat-panel";
import { ApprovalStatusNote, loadApprovals, SendForApprovalInline } from "@/components/approvals";
import { outOfScope } from "@/components/scope";
import { AiRun } from "@/components/ai-run";
import { GuardrailCheckNote } from "@/components/guardrail-check";
import { GuardrailRemediation } from "@/components/guardrail-remediation";
import { PageTabs } from "@/components/page-tabs";
import { PendingButton } from "@/components/pending-button";
import { WorkflowSteps } from "@/components/workflow-steps";
import { FSD_REVIEW_ROLES, type FsdContent, type GuardrailCheck } from "@krama/shared";
import {
  addFsdValidation,
  confirmAllFsd,
  confirmFsdHere,
  fixFsdFallback,
  fixFsdFunction,
  fixFsdScreenLink,
  setFsdDesignRef,
  decideFsd,
  draftFsdAction,
  removeFsdValidation,
  recheckGuardrails,
  reviewFsd,
  saveFsdFunction,
  saveFsdIntegration,
  saveFsdScreen,
  signoffFsd,
  submitFsd,
} from "@/app/actions";
import { Menu } from "@/components/menu";
import { Chip, Flash, NotFound, PageHead, one, type SP, type Tone } from "@/components/ui";
import { load } from "@/lib/api";
import { can, requireUser } from "@/lib/session";

interface Finding { ruleId: string; level: "BLOCK" | "WARN"; title: string; detail: string; refs: string[] }
interface Review { role: string; label: string; verdict: "OK" | "CHANGES" | null; note: string | null; reviewer: string | null; at: string | null }
interface Workspace {
  engine?: { provider: string; providerLabel: string; model: string | null; hint: string | null };
  versions: { id: string; version: number; status: string }[];
  project: { id: string; name: string; clientSignoffOwner: string };
  brd: { id: string; version: number; status?: string } | null;
  brdNewer?: boolean;
  document: { id: string; version: number; status: string; reviewNote: string | null; content: FsdContent; generation?: { guardrailCheck?: GuardrailCheck } | null } | null;
  findings: Finding[];
  traceability: { brdId: string; functions: string[]; screens: string[] }[];
  kramaDesigns?: Record<string, { dsnId: string; drawn: boolean; version: number }>;
  reviews: Review[];
  signoff: { signedByName: string; signedOn: string } | null;
}

const STATUS: Record<string, [string, Tone]> = {
  DRAFT: ["Draft", "grey"], CHANGES_REQUESTED: ["Changes requested", "warn"], IN_REVIEW: ["In review", "info"],
  APPROVED: ["Approved", "ok"], CLIENT_SIGNED_OFF: ["Client signed off", "ok"], SUPERSEDED: ["Superseded", "grey"],
};
const TABS = [["functions", "Functions"], ["screens", "Screens"], ["validations", "Validations & messages"], ["integrations", "Integrations"], ["trace", "Traceability"]] as const;

export default async function FsdPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const blocked = await outOfScope(id, "fsd");
  if (blocked) return blocked;
  const user = await requireUser();
  const [ws, approvals] = await Promise.all([load<Workspace>(`/projects/${id}/fsd`), loadApprovals(id)]);
  const approval = approvals?.items.find((i) => i.type === "FSD");
  if (!ws) return <NotFound />;
  const { project: p, brd, document: doc } = ws;
  const tab = (one((await searchParams).t) ?? "functions") as (typeof TABS)[number][0];

  if (!doc) {
    return (
      <>
        <PageHead eyebrow={`${p.name} · Specification`} title="Functional specification (FSD)" />
        <Flash searchParams={searchParams} />
        <WorkflowSteps projectId={id} active="fsd" />
        <section className="card col" style={{ maxWidth: 760 }}>
          {brd ? (
            <>
              <h2>Ready to draft the FSD</h2>
              <p className="muted" style={{ margin: 0 }}>The FSD is drafted hand in hand with the BRD. Krama drafts one function and one screen for each functional requirement in BRD v{brd.version}, carries the integrations and NFRs over, and marks everything for a BA to confirm. You can redraft whenever the BRD changes. The FSD is approved after the BRD.</p>
              {can(user, "fsd.draft") && <AiRun projectId={id} task="fsd" label={`Draft FSD from BRD v${brd.version}`} action={draftFsdAction.bind(null, id)} back={`/projects/${id}/fsd`} searchParams={searchParams} />}
            </>
          ) : (
            <>
              <h2>The FSD is drafted with the BRD</h2>
              <p className="muted" style={{ margin: 0 }}>Start BRD drafting from the intake pack. When the BRD draft is ready, Krama drafts the FSD from it automatically.</p>
              <Link className="btn" href={`/projects/${id}/intake`} style={{ alignSelf: "flex-start" }}>Open intake pack</Link>
            </>
          )}
        </section>
        {/* the chat is available before the document exists too */}
        <ChatPanel projectId={id} page="fsd" path={`/projects/${id}/fsd`} />
      </>
    );
  }

  const c = doc.content;
  const editable = can(user, "fsd.draft") && (doc.status === "DRAFT" || doc.status === "CHANGES_REQUESTED");
  const blocks = ws.findings.filter((f) => f.level === "BLOCK");
  const warns = ws.findings.filter((f) => f.level === "WARN");
  const unconfirmed = c.functions.filter((f) => f.aiDrafted && !f.confirmed).length;
  const superAdmin = user.roles.includes("SuperAdmin");
  const myReviewRole = FSD_REVIEW_ROLES.find((r) => user.roles.includes(r)) ?? (superAdmin ? FSD_REVIEW_ROLES[0] : undefined);
  const allOk = ws.reviews.every((r) => r.verdict === "OK");
  const [statusLabel, statusTone] = STATUS[doc.status] ?? [doc.status, "grey"];

  const sp = await searchParams;
  const base = `/projects/${id}/fsd?t=${tab}`;
  const issuesPanel = (
    <>
      <GuardrailCheckNote check={doc.generation?.guardrailCheck} doc={`FSD v${doc.version}`} />
      <GuardrailRemediation
        doc="FSD"
        projectId={id}
        editable={editable}
        issues={ws.findings.map((f) => ({ rule: f.ruleId, level: f.level, text: f.detail ? `${f.title} — ${f.detail}` : f.title, refs: f.refs }))}
        ai={editable && ws.findings.some((f) => f.level === "BLOCK" && f.ruleId === "FSD-G01") ? (
          <AiRun projectId={id} task="fsd" dialogKey="fsd-g01-fix" label="Regenerate FSD with AI" primary={false} action={draftFsdAction.bind(null, id)} back={`/projects/${id}/fsd?t=${tab}&view=issues#guardrails`} searchParams={searchParams} title="Drafts a new FSD version from the BRD so every requirement gets a function; this version stays in the history" />
        ) : undefined}
        bulk={ws.findings.some((f) => f.ruleId === "FSD-G13") ? (
          <form action={confirmFsdHere.bind(null, id, doc.id, tab)} className="notice info between" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <span className="small"><b>FSD-G13:</b> {ws.findings.find((f) => f.ruleId === "FSD-G13")!.refs.length} AI-drafted function(s) not yet confirmed. Confirm them once you have read them.</span>
            <PendingButton className="btn sm primary" pendingText="Confirming…">I have reviewed them: confirm all</PendingButton>
          </form>
        ) : undefined}
        inline={(i) => {
          if (i.rule === "FSD-G02")
            return (
              <div className="col" style={{ gap: 6, marginTop: 6 }}>
                {i.refs.slice(0, 20).map((fnId) => (
                  <form key={fnId} action={fixFsdFunction.bind(null, id, doc.id, fnId, tab)} className="row" style={{ gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                    <b className="small" style={{ minWidth: 60 }}>{fnId}</b>
                    <input name="brdIds" className="input" style={{ flex: "1 1 160px" }} placeholder="BRD IDs, e.g. FR-001, FR-002" aria-label={`BRD IDs for ${fnId}`} />
                    <label className="row small" style={{ gap: 4 }}><input type="checkbox" name="technical" />technical (no BRD ID)</label>
                    <PendingButton className="btn sm" pendingText="Saving…">Save</PendingButton>
                  </form>
                ))}
              </div>
            );
          if (i.rule === "FSD-G05")
            return (
              <div className="col" style={{ gap: 6, marginTop: 6 }}>
                {i.refs.length > 1 && (
                  <form action={fixFsdScreenLink.bind(null, id, doc.id, i.refs, tab)} className="row" style={{ gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                    <input name="designLink" type="url" required className="input" style={{ flex: "1 1 240px" }} placeholder="One design link for all these screens" aria-label="Design link for all screens" />
                    <PendingButton className="btn sm primary" pendingText="Applying…">Apply to all {i.refs.length} screens</PendingButton>
                  </form>
                )}
                {i.refs.filter((scrId) => ws.kramaDesigns?.[scrId]).slice(0, 20).map((scrId) => (
                  <form key={`k-${scrId}`} action={setFsdDesignRef.bind(null, id, doc.id, scrId, tab, "guardrails")} className="row" style={{ gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                    <input type="hidden" name="source" value="KRAMA" />
                    <b className="small" style={{ minWidth: 60 }}>{scrId}</b>
                    <span className="small muted">has a design made in Krama ({ws.kramaDesigns![scrId]!.drawn ? "drawn" : "brief only"}) · <Link href={`/projects/${id}/design#${ws.kramaDesigns![scrId]!.dsnId}`}>open</Link></span>
                    <PendingButton className="btn sm" pendingText="Saving…">Use the Krama design</PendingButton>
                  </form>
                ))}
                {i.refs.slice(0, 20).map((scrId) => (
                  <form key={scrId} action={fixFsdScreenLink.bind(null, id, doc.id, [scrId], tab)} className="row" style={{ gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                    <b className="small" style={{ minWidth: 60 }}>{scrId}</b>
                    <input name="designLink" type="url" required className="input" style={{ flex: "1 1 200px" }} placeholder="Design link" aria-label={`Design link for ${scrId}`} />
                    <PendingButton className="btn sm" pendingText="Saving…">Save</PendingButton>
                  </form>
                ))}
              </div>
            );
          if (i.rule === "FSD-G06")
            return (
              <div className="col" style={{ gap: 6, marginTop: 6 }}>
                {i.refs.slice(0, 20).map((intId) => (
                  <form key={intId} action={fixFsdFallback.bind(null, id, doc.id, intId, tab)} className="row" style={{ gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                    <b className="small" style={{ minWidth: 60 }}>{intId}</b>
                    <input name="fallback" className="input" style={{ flex: "1 1 240px" }} placeholder="What happens when the other system is down" aria-label={`Fallback for ${intId}`} />
                    <PendingButton className="btn sm" pendingText="Saving…">Save fallback</PendingButton>
                  </form>
                ))}
              </div>
            );
          return null;
        }}
        recheck={<form action={recheckGuardrails.bind(null, id, "fsd", doc.id, `/projects/${id}/fsd?t=${tab}&view=issues#guardrails`)}><button className="btn sm">Revalidate guardrails</button></form>}
      />
    </>
  );

  const view = ["issues", "approval", "redraft"].includes(one(sp.view) ?? "") ? one(sp.view)! : "doc";
  const expand = one(sp.x) === "1";
  const dl = (label: string, path: string) => <a key={label} className="menu-item" role="menuitem" href={`/api/download?path=${encodeURIComponent(path)}`}>{label}</a>;
  const brdOpen = brd && !["APPROVED", "CLIENT_SIGNED_OFF"].includes(brd.status ?? "");

  return (
    <>
      <PageHead
        eyebrow={`${p.name} · Specification`}
        title={
          <span className="row" style={{ gap: 10 }}>
            FSD v{doc.version} <Chip tone={statusTone}>{statusLabel}</Chip>
            {blocks.length > 0 && <Chip tone="block">{blocks.length} blocking</Chip>}
          </span>
        }
      >
        <Link className="btn primary" href={`/projects/${id}/fsd?view=approval`}>{editable ? "Send for approval" : "Approval"}</Link>
        <Menu label={<>More <span className="caret">▾</span></>}>
          <Link className="menu-item" role="menuitem" href={`/projects/${id}/fsd/view?doc=${doc.id}`}>Read full FSD</Link>
          {dl("FSD · Word", `/fsd/${doc.id}/export?format=docx`)}
          {dl("FSD · PDF", `/fsd/${doc.id}/export?format=pdf`)}
          {dl("FSD · Markdown", `/fsd/${doc.id}/export?format=md`)}
          {dl("BRD + FSD · Word (zip)", `/projects/${id}/documents/bundle?format=docx`)}
          {dl("BRD + FSD · PDF (zip)", `/projects/${id}/documents/bundle?format=pdf`)}
        </Menu>
      </PageHead>
      <Flash searchParams={searchParams} />
      <ApprovalStatusNote projectId={id} item={approval} />
      <PageTabs base={`/projects/${id}/fsd`} active={view} tabs={[
        { key: "doc", label: "Content" },
        { key: "issues", label: "Blocking issues", count: blocks.length },
        { key: "approval", label: "Approval and reviews" },
        { key: "redraft", label: "Redraft and history" },
      ]} />

      {view === "issues" && issuesPanel}

      {view === "approval" && (
        <section className="col" style={{ gap: 12, maxWidth: 820 }}>
          {doc.status === "CHANGES_REQUESTED" && doc.reviewNote && <div className="notice warn"><b>Changes requested:</b> {doc.reviewNote}</div>}
          {brdOpen && (
            <div className="notice warn between" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <span className="small"><b>This FSD cannot be approved yet:</b> BRD v{brd.version} is {(brd.status ?? "draft").replace(/_/g, " ").toLowerCase()}. The FSD is approved after the BRD it is built from.</span>
              <Link className="btn sm primary" href={brd.status === "IN_REVIEW" ? `/projects/${id}/approvals#BRD` : `/projects/${id}/brd/fix`}>{brd.status === "IN_REVIEW" ? "Go to the BRD approval" : "Show me what to fix in the BRD"}</Link>
            </div>
          )}
          {blocks.length > 0 && <div className="notice warn small"><b>{blocks.length} blocking rule{blocks.length === 1 ? "" : "s"} stop this FSD being sent.</b> <Link href={`${base}&view=issues`}>Fix them</Link>.</div>}
          {editable && <SendForApprovalInline item={approval} action={submitFsd.bind(null, id, doc.id)} blockedHref={`${base}&view=issues`} blocked={blocks.length ? `Clear the ${blocks.length} blocking rule${blocks.length === 1 ? "" : "s"} first` : undefined} />}
          

          <section className="card col">
            <h2>Reviews</h2>
            {ws.reviews.map((r) => (
              <div key={r.role} className="between small">
                <span>{r.label.split(" (")[0]}{r.reviewer ? <span className="tiny muted"> · {r.reviewer}</span> : null}</span>
                <Chip tone={r.verdict === "OK" ? "ok" : r.verdict === "CHANGES" ? "warn" : "grey"}>{r.verdict === "OK" ? "OK" : r.verdict === "CHANGES" ? "Changes" : "Waiting"}</Chip>
              </div>
            ))}
            {doc.status === "IN_REVIEW" && myReviewRole && can(user, "fsd.review") && (
              <form action={reviewFsd.bind(null, id, doc.id)} className="col" style={{ gap: 8, borderTop: "1px solid var(--line)", paddingTop: 10 }}>
                {superAdmin && (
                  <label className="f">Review as (Super Admin)
                    <select name="role" className="input" defaultValue={FSD_REVIEW_ROLES.find((r) => user.roles.includes(r)) ?? ws.reviews.find((r) => r.verdict !== "OK")?.role ?? FSD_REVIEW_ROLES[0]}>
                      {ws.reviews.map((r) => <option key={r.role} value={r.role}>{r.label.split(" (")[0]}</option>)}
                    </select>
                  </label>
                )}
                <label className="f">Your review note (needed for changes)<textarea name="note" className="input" rows={2} /></label>
                <div className="row" style={{ gap: 8 }}>
                  <button className="btn sm primary" name="verdict" value="OK">Mark OK</button>
                  <button className="btn sm" name="verdict" value="CHANGES">Request changes</button>
                </div>
              </form>
            )}
            {doc.status === "IN_REVIEW" && approval?.can.decide && (
              <form action={decideFsd.bind(null, id, doc.id)} className="col" style={{ gap: 8, borderTop: "1px solid var(--line)", paddingTop: 10 }}>
                <span className="small"><b>{approval.can.decideAs === "SELF" ? "Approve your own FSD (self-approval)" : approval.can.decideAs === "SUPER_ADMIN" ? "Decide as Super Admin" : "BA Lead decision"}</b>{!allOk && <span className="tiny muted"> · not every reviewer has said OK; their reviews are advice</span>}</span>
                <textarea name="note" className="input" rows={2} placeholder="Comments (needed when requesting rework)" />
                <div className="row" style={{ gap: 8 }}>
                  <button className="btn sm primary" name="decision" value="APPROVE">Approve FSD</button>
                  <button className="btn sm" name="decision" value="CHANGES">Request rework</button>
                </div>
              </form>
            )}
            {doc.status === "IN_REVIEW" && !approval?.can.decide && <p className="tiny muted" style={{ margin: 0 }}>Waiting for {approval?.document?.approver?.name ?? "the BA Lead"} to decide.</p>}
          </section>

          {(doc.status === "APPROVED" || doc.status === "CLIENT_SIGNED_OFF") && (
            <section className="card col">
              <h2>Client sign-off</h2>
              {ws.signoff ? (
                <p className="small" style={{ margin: 0 }}>Signed off by {ws.signoff.signedByName} on {ws.signoff.signedOn}. UI/UX design and API specification are open.</p>
              ) : can(user, "client.approve") ? (
                <form action={signoffFsd.bind(null, id, doc.id)} className="col" style={{ gap: 8 }}>
                  <span className="tiny muted">Named owner: {p.clientSignoffOwner}</span>
                  <label className="f">Signed by (name)<input name="signedByName" className="input" required minLength={2} /></label>
                  <label className="f">Their email<input name="signedByEmail" type="email" className="input" required /></label>
                  <label className="f">Date signed<input name="signedOn" type="date" className="input" required /></label>
                  <label className="f">Evidence (optional)<input name="evidence" type="file" className="small" /></label>
                  <label className="f">Comments (optional)<textarea name="note" className="input" rows={2} /></label>
                  <button className="btn sm primary" style={{ alignSelf: "flex-start" }}>Record client approval</button>
                </form>
              ) : <p className="small muted" style={{ margin: 0 }}>Waiting for the BA Lead to record the client&apos;s approval.</p>}
            </section>
          )}

          <Link className="btn" href={`/projects/${id}/approvals#FSD`} style={{ alignSelf: "flex-start" }}>Open the approvals page</Link>
        </section>
      )}

      {view === "redraft" && (
        <section className="col" style={{ gap: 12, maxWidth: 820 }}>
          <div className="card col" style={{ gap: 8 }}>
            <h2 style={{ margin: 0 }}>Versions</h2>
            <p className="small" style={{ margin: 0 }}>Built from BRD v{c.brdVersion}. {c.functions.length} functions · {c.screens.length} screens · {c.validations.length} validations · {c.integrations.length} integrations.</p>
            <p className="small" style={{ margin: 0 }}>Versions: {ws.versions.map((v, i) => <span key={v.id}>{i ? ", " : ""}<Link href={`/projects/${id}/fsd/view?doc=${v.id}`}>v{v.version}</Link></span>)}. {ws.engine && ws.engine.provider !== "rules" ? <>AI: {ws.engine.providerLabel} ({ws.engine.model})</> : <>AI: placeholder rules (<Link href="/profile#ai">add a key</Link> to write the FSD with AI)</>}</p>
          </div>
          {ws.brdNewer && <div className="notice warn small">BRD v{brd?.version} is newer than the BRD this FSD was drafted from (v{doc.content.brdVersion}). Regenerate below to bring in the BRD changes; this version stays in the history.</div>}
          {can(user, "fsd.draft") && (
            <>
              <div className="card col" style={{ gap: 10 }}>
                <h2 style={{ margin: 0 }}>Request changes to the FSD</h2>
                <p className="small muted" style={{ margin: 0 }}>Functional requirements, screens, workflows or technical details.</p>
                <AiRun projectId={id} task="fsd" dialogKey="fsd-feedback" label="Apply changes and regenerate FSD" action={draftFsdAction.bind(null, id)} back={`/projects/${id}/fsd?view=redraft`} searchParams={searchParams}
                  feedback={{ label: "What should change", placeholder: "For example: add a screen to upload KYC documents with PDF/JPG up to 5 MB; the approver role is Credit Manager, not Branch Head; add an error message when the PAN service is down.", required: true }} />
              </div>
              <div className="card col" style={{ gap: 8 }}>
                <h2 style={{ margin: 0 }}>Start again from the BRD</h2>
                <div><AiRun projectId={id} task="fsd" dialogKey="fsd-redraft" label={`Regenerate from BRD v${brd?.version ?? c.brdVersion}`} primary={false} action={draftFsdAction.bind(null, id)} back={`/projects/${id}/fsd?view=redraft`} searchParams={searchParams} title="Writes a new FSD version from the latest BRD; this draft stays in the version history" /></div>
              </div>
            </>
          )}
        </section>
      )}

      {view === "doc" && (
        <>
      <WorkflowSteps projectId={id} active="fsd" />
      {c.functions.length === 0 && <div className="notice warn">This FSD has no functions because BRD v{c.brdVersion} has no functional requirements yet. Add requirements to the intake pack or the BRD, then regenerate.</div>}
      {ws.brdNewer && can(user, "fsd.draft") && <div className="notice warn small">The BRD has changed since this FSD was drafted. <Link href={`/projects/${id}/fsd?view=redraft`}>Regenerate it</Link>.</div>}
      {editable && unconfirmed > 0 && <div className="notice warn small">{unconfirmed} AI-drafted function{unconfirmed === 1 ? "" : "s"} still need a BA to confirm {unconfirmed === 1 ? "it" : "them"} (FSD-G13). Open a function and use Save and confirm, or confirm all on the Functions tab.</div>}
      {blocks.length > 0 && <div className="notice warn between" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}><span className="small"><b>{blocks.length} blocking issue{blocks.length === 1 ? "" : "s"}</b> stop this FSD being sent for approval.</span><Link className="btn sm primary" href={`${base}&view=issues`}>Fix them</Link></div>}
      <div>
        <section className="col" style={{ gap: 12 }}>
          <div className="tabs" role="tablist" aria-label="FSD parts">
            {TABS.map(([k, label]) => (
              <Link key={k} role="tab" aria-selected={tab === k} className={`tab ${tab === k ? "on" : ""}`} href={`/projects/${id}/fsd?t=${k}`}>{label}</Link>
            ))}
          </div>

          {(tab === "functions" || tab === "screens") && (
            <div className="between small" style={{ marginBottom: -4 }}>
              <span className="muted">{tab === "functions" ? c.functions.length : c.screens.length} {tab}. Click one to open it.</span>
              <Link href={`/projects/${id}/fsd?t=${tab}${expand ? "" : "&x=1"}`}>{expand ? "Collapse all" : "Expand all"}</Link>
            </div>
          )}

          {tab === "functions" && (
            <>
              {editable && unconfirmed > 0 && (
                <form id="confirm-fns" action={confirmAllFsd.bind(null, id, doc.id)} style={{ alignSelf: "flex-end" }}><button className="btn sm">Confirm all functions</button></form>
              )}
              {c.functions.map((f) => (
                <details key={f.id} id={f.id} open={expand} className="card" style={{ borderColor: f.aiDrafted && !f.confirmed ? "var(--ai-border)" : undefined, padding: "12px 16px" }}>
                  <summary className="between" style={{ cursor: "pointer", gap: 8 }}>
                    <h3 style={{ fontSize: 15 }}>{f.id} · {f.title}</h3>
                    <span className="row" style={{ gap: 6 }}>
                      {f.brdIds.map((b) => <Chip key={b} tone="info">{b}</Chip>)}
                      {f.aiDrafted && !f.confirmed ? <Chip tone="warn">AI-drafted</Chip> : <Chip tone="ok">Confirmed</Chip>}
                    </span>
                  </summary>
                  <div className="col" style={{ gap: 8, marginTop: 10 }}>
                  <p className="small" style={{ margin: 0 }}><b>Trigger:</b> {f.trigger || "—"} · <b>Roles:</b> {f.roles.join(", ") || <span style={{ color: "var(--danger)" }}>none (FSD-G08)</span>}</p>
                  <ol className="small" style={{ margin: 0, paddingLeft: 18 }}>{f.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
                  <p className="small" style={{ margin: 0 }}><b>Outcome:</b> {f.outcome || "—"}</p>
                  {f.exceptions.length > 0 && <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>{f.exceptions.map((e, i) => <li key={i}>Exception: {e}</li>)}</ul>}
                  {editable && (
                    <details>
                      <summary className="small" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit or confirm</summary>
                      <form action={saveFsdFunction.bind(null, id, doc.id, f.id)} className="col" style={{ gap: 8, marginTop: 8 }}>
                        <div className="grid2" style={{ gap: 8 }}>
                          <label className="f">Title<input name="title" className="input" defaultValue={f.title} required minLength={3} /></label>
                          <label className="f">Meets BRD IDs (comma-separated)<input name="brdIds" className="input" defaultValue={f.brdIds.join(", ")} /></label>
                        </div>
                        <label className="f">Trigger<input name="trigger" className="input" defaultValue={f.trigger} /></label>
                        <label className="f">Steps (one per line)<textarea name="steps" className="input" rows={4} defaultValue={f.steps.join("\n")} /></label>
                        <label className="f">Outcome<input name="outcome" className="input" defaultValue={f.outcome} /></label>
                        <label className="f">Exception paths (one per line)<textarea name="exceptions" className="input" rows={2} defaultValue={f.exceptions.join("\n")} /></label>
                        <label className="f">Roles that can run it (comma-separated)<input name="roles" className="input" defaultValue={f.roles.join(", ")} placeholder="Customer, Operations user" /></label>
                        <div className="row" style={{ gap: 8 }}>
                          <button className="btn sm" name="intent" value="save">Save</button>
                          <button className="btn sm primary" name="intent" value="confirm">Save and confirm</button>
                        </div>
                      </form>
                    </details>
                  )}
                  </div>
                </details>
              ))}
            </>
          )}

          {tab === "screens" && c.screens.map((s) => (
            <details key={s.id} id={s.id} open={expand} className="card" style={{ padding: "12px 16px" }}>
              <summary className="between" style={{ cursor: "pointer", gap: 8 }}>
                <h3 style={{ fontSize: 15 }}>{s.id} · {s.title}</h3>
                <span className="row" style={{ gap: 6 }}>{s.functionIds.map((x) => <Chip key={x} tone="info">{x}</Chip>)}</span>
              </summary>
              <div className="col" style={{ gap: 8, marginTop: 10 }}>
              <p className="small" style={{ margin: 0 }}><b>States:</b> {s.states.join(", ")}</p>
              <DesignRef s={s} projectId={id} docId={doc.id} tab={tab} kr={ws.kramaDesigns?.[s.id]} editable={editable} />
              {s.fields.length ? (
                <table className="t"><thead><tr><th>Field</th><th>Type</th><th>Required</th><th>Validation</th></tr></thead>
                  <tbody>{s.fields.map((f) => <tr key={f.name}><td className="small">{f.name}</td><td className="small">{f.type}</td><td className="small">{f.mandatory ? "Yes" : "No"}</td><td className="small">{f.validationId ?? <span style={{ color: "var(--danger)" }}>missing</span>}</td></tr>)}</tbody>
                </table>
              ) : <p className="small" style={{ margin: 0, color: "var(--danger)" }}>No fields yet (FSD-G03)</p>}
              {editable && (
                <details>
                  <summary className="small" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit screen</summary>
                  <form action={saveFsdScreen.bind(null, id, doc.id, s.id)} className="col" style={{ gap: 8, marginTop: 8 }}>
                    <div className="grid2" style={{ gap: 8 }}>
                      <label className="f">Title<input name="title" className="input" defaultValue={s.title} required /></label>
                      <label className="f">Design link (Figma or image URL)<input name="designLink" type="url" className="input" defaultValue={s.designLink ?? ""} placeholder="https://www.figma.com/…" /></label>
                    </div>
                    <label className="f">Fields, one per line: name | type | required yes/no | validation ID
                      <textarea name="fields" className="input" rows={4} defaultValue={s.fields.map((f) => `${f.name} | ${f.type} | ${f.mandatory ? "yes" : "no"} | ${f.validationId ?? ""}`).join("\n")} placeholder={"PAN | Text, 10 | yes | VAL-001\nOTP | Numeric, 6 | yes | VAL-002"} />
                    </label>
                    <button className="btn sm primary" style={{ alignSelf: "flex-start" }}>Save screen</button>
                  </form>
                </details>
              )}
              </div>
            </details>
          ))}

          {tab === "validations" && (
            <section className="card flush">
              <table className="t">
                <thead><tr><th>ID</th><th>Field</th><th>Rule (checked on the server)</th><th>Message (exact text)</th>{editable && <th />}</tr></thead>
                <tbody>
                  {c.validations.length === 0 && <tr><td colSpan={5} className="small muted">No validations yet. Add one for every field rule.</td></tr>}
                  {c.validations.map((v) => (
                    <tr key={v.id} id={v.id}>
                      <td className="small"><b>{v.id}</b></td><td className="small">{v.field}</td><td className="small">{v.rule}</td><td className="small">{v.messageId}: {v.message}</td>
                      {editable && <td><form action={removeFsdValidation.bind(null, id, doc.id, v.id)}><button className="btn sm danger">Remove</button></form></td>}
                    </tr>
                  ))}
                </tbody>
              </table>
              {editable && (
                <form id="val-add" action={addFsdValidation.bind(null, id, doc.id)} className="row" style={{ padding: 16, gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
                  <label className="f" style={{ flex: "1 1 140px" }}>Field<input name="field" className="input" required placeholder="PAN" /></label>
                  <label className="f" style={{ flex: "2 1 220px" }}>Rule<input name="rule" className="input" required placeholder="5 letters, 4 digits, 1 letter" /></label>
                  <label className="f" style={{ flex: "2 1 260px" }}>Message<input name="message" className="input" required placeholder="Enter a valid PAN, for example ABCDE1234F." /></label>
                  <button className="btn primary">Add</button>
                </form>
              )}
            </section>
          )}

          {tab === "integrations" && (
            <>
              {c.integrations.map((i) => (
                <article key={i.id} id={i.id} className="card col" style={{ gap: 6 }}>
                  <h3>{i.id} · {i.system} <span className="small muted">({i.direction.toLowerCase()})</span></h3>
                  <p className="small" style={{ margin: 0 }}><b>Purpose:</b> {i.purpose} · <b>Data:</b> {i.data} · <b>If unavailable:</b> {i.fallback}</p>
                  {editable && (
                    <details><summary className="small" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit integration</summary><IntegrationForm action={saveFsdIntegration.bind(null, id, doc.id, i.id)} i={i} /></details>
                  )}
                </article>
              ))}
              {c.integrations.length === 0 && <div className="card small muted">No integrations recorded.</div>}
              {editable && (
                <details className="card"><summary className="small" style={{ cursor: "pointer", color: "var(--blue)" }}>Add an integration</summary><IntegrationForm action={saveFsdIntegration.bind(null, id, doc.id, null)} /></details>
              )}
            </>
          )}

          {tab === "trace" && (
            <section className="card flush">
              <table className="t">
                <thead><tr><th>BRD requirement</th><th>Functions</th><th>Screens</th></tr></thead>
                <tbody>
                  {ws.traceability.map((t) => (
                    <tr key={t.brdId}><td className="small"><b>{t.brdId}</b></td><td className="small">{t.functions.join(", ") || <span style={{ color: "var(--danger)" }}>not covered (FSD-G01)</span>}</td><td className="small">{t.screens.join(", ") || "—"}</td></tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </section>
      </div>
        </>
      )}
      <ChatPanel projectId={id} page="fsd" path={`/projects/${id}/fsd`} />
    </>
  );
}

function IntegrationForm({ action, i }: { action: (fd: FormData) => Promise<void>; i?: FsdContent["integrations"][number] }) {
  return (
    <form action={action} className="col" style={{ gap: 8, marginTop: 8 }}>
      <div className="grid2" style={{ gap: 8 }}>
        <label className="f">System<input name="system" className="input" required defaultValue={i?.system} placeholder="RTA (CAMS)" /></label>
        <label className="f">Direction
          <select name="direction" className="input" defaultValue={i?.direction ?? "BOTH"}><option value="INBOUND">Inbound</option><option value="OUTBOUND">Outbound</option><option value="BOTH">Both ways</option></select>
        </label>
      </div>
      <label className="f">Purpose<input name="purpose" className="input" required defaultValue={i?.purpose} /></label>
      <label className="f">Data exchanged<input name="data" className="input" required defaultValue={i?.data} /></label>
      <label className="f">What happens if it is unavailable<input name="fallback" className="input" required defaultValue={i?.fallback === "To be confirmed" ? "" : i?.fallback} placeholder="Queue the request and retry; show a pending status" /></label>
      <button className="btn sm primary" style={{ alignSelf: "flex-start" }}>Save integration</button>
    </form>
  );
}


/** Which design a screen uses: the Figma link, the design made in Krama, or neither (flagged), with a confirm step. */
function DesignRef({ s, projectId, docId, tab, kr, editable }: { s: FsdContent["screens"][number]; projectId: string; docId: string; tab: string; kr?: { dsnId: string; drawn: boolean; version: number }; editable: boolean }) {
  const figma = !!s.designLink?.trim();
  const current = s.designSource ?? (figma ? "FIGMA" : kr ? "KRAMA" : null);
  const ok = (current === "FIGMA" && figma) || (current === "KRAMA" && !!kr);
  const both = figma && !!kr;
  const krLink = kr ? `/projects/${projectId}/design#${kr.dsnId}` : `/projects/${projectId}/design`;
  return (
    <div className="col" style={{ gap: 6, padding: 10, border: "1px solid var(--line)", borderRadius: 8 }}>
      <div className="between" style={{ flexWrap: "wrap", gap: 6 }}>
        <b className="small">Design reference</b>
        {!ok ? <Chip tone="block">FSD-G05 · missing</Chip> : both && !s.designSource ? <Chip tone="warn">FSD-G14 · choose one</Chip> : s.designConfirmed ? <Chip tone="ok">confirmed · {current === "KRAMA" ? "Krama design" : "Figma"}</Chip> : <Chip tone="grey">{current === "KRAMA" ? "Krama design" : "Figma"} · not confirmed</Chip>}
      </div>
      <p className="small" style={{ margin: 0 }}>
        <b>Figma:</b> {figma ? <a href={s.designLink} target="_blank" rel="noreferrer">open the Figma design</a> : <span className="muted">no link yet</span>}
        {" · "}<b>Krama:</b> {kr ? <><Link href={krLink}>open the Krama design</Link> <span className="tiny muted">({kr.drawn ? "drawn" : "design brief only; draw it on the Design page"})</span></> : <span className="muted">none yet</span>}
      </p>
      {!ok && <p className="small" style={{ margin: 0, color: "var(--danger)" }}>This screen has no design reference. Add a Figma link below, or <Link href={`/projects/${projectId}/design`}>generate the design in Krama</Link>.</p>}
      {editable && (
        <form action={setFsdDesignRef.bind(null, projectId, docId, s.id, tab, "screen")} className="col" style={{ gap: 6 }}>
          <fieldset className="row" style={{ gap: 16, border: 0, padding: 0, margin: 0, flexWrap: "wrap" }}>
            <legend className="tiny muted" style={{ marginBottom: 4 }}>Which design counts for this screen?</legend>
            <label className="row small" style={{ gap: 6 }}><input type="radio" name="source" value="FIGMA" defaultChecked={current === "FIGMA"} />Figma</label>
            <label className="row small" style={{ gap: 6 }}><input type="radio" name="source" value="KRAMA" defaultChecked={current === "KRAMA"} disabled={!kr} />Krama design{!kr ? " (not available yet)" : ""}</label>
          </fieldset>
          <input name="designLink" type="url" className="input" defaultValue={s.designLink ?? ""} placeholder="Figma link (needed if you choose Figma)" aria-label={`Figma link for ${s.id}`} />
          <button className="btn sm primary" style={{ alignSelf: "flex-start" }}>Confirm this design reference</button>
        </form>
      )}
    </div>
  );
}
