import Link from "next/link";
import { AiRun } from "@/components/ai-run";
import { ApprovalHistory, ApproverSelect, loadApprovals, statusTone, when, type ApprovalItem } from "@/components/approvals";
import { decideApproval, reassignApprover, recordClientApproval, submitBrd, submitDesign, submitFsd, submitTestCases } from "@/app/actions";
import { Chip, Flash, NotFound, PageHead, type SP } from "@/components/ui";
import { PendingButton } from "@/components/pending-button";
import { requireUser } from "@/lib/session";

const FLOW: Record<ApprovalItem["type"], string> = {
  BRD: "Generate → send for approval → BA Lead reviews → rework or approve → client approval recorded by the BA Lead",
  FSD: "Generate → send for approval → BA Lead reviews (the three FSD reviews are advice) → rework or approve → client approval recorded → UI/UX design unlocks",
  UIUX_DESIGN: "FSD client-approved → designer generates → send for approval → UI/UX Lead reviews → rework or approve → client review where needed",
  TEST_CASES: "Generate → tester reviews and confirms → send for approval → Lead Tester reviews → rework or approve → testing rounds start",
};

/**
 * The project's approval page (spec 11): for the BRD, FSD and UI/UX design, the current status, the approver,
 * what is pending and who can act, the actions themselves, and the full approval history.
 */
export default async function ApprovalsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  await requireUser();
  const data = await loadApprovals(id);
  if (!data) return <NotFound />;
  const back = `/projects/${id}/approvals`;

  return (
    <>
      <PageHead eyebrow={`${data.project.name} · ${data.project.code}`} title="Approvals" />
      <Flash searchParams={searchParams} />
      <p className="small muted" style={{ margin: 0, maxWidth: 820 }}>
        Each deliverable is sent to an approver chosen by the sender. A BA Lead may approve their own BRD or FSD; this is recorded as self-approval.
        {data.superAdminRoute ? " As Super Admin you can also approve, request rework or change the approver when the approver is unavailable." : ""} Internal approval never counts as client approval: the client&apos;s approval is recorded separately.
      </p>
      {data.items.map((item) => <Deliverable key={item.type} projectId={id} item={item} back={back} searchParams={searchParams} />)}
    </>
  );
}

async function Deliverable({ projectId, item, back, searchParams }: { projectId: string; item: ApprovalItem; back: string; searchParams: SP }) {
  const d = item.document;
  const pending = !d
    ? `Not generated yet.`
    : d.status === "DRAFTING" ? "Being written."
    : d.status === "DRAFT" ? "Ready to send for approval."
    : d.status === "IN_REVIEW" ? `Waiting for ${d.approver ? `${d.approver.name} (${d.approver.email})` : `the ${item.approverRole}`}${d.approver && d.submittedBy && d.approver.id === d.submittedBy.id ? ", who sent it (self-approval)" : ""}.`
    : d.status === "CHANGES_REQUESTED" ? `Rework required${d.reviewNote ? `: ${d.reviewNote}` : "."} Revise it, then resubmit.`
    : d.status === "APPROVED" ? (item.type === "TEST_CASES" ? "Approved. Next: start the testing rounds." : item.type === "UIUX_DESIGN" ? "Approved. Next: client review or sign-off where the project needs it." : "Approved internally. Next: the BA Lead records the client's approval when it arrives.")
    : d.status === "CLIENT_SIGNED_OFF" ? (item.type === "FSD" ? "Client approved. UI/UX design is unlocked." : "Client approved.")
    : "";
  return (
    <section id={item.type} className="card col" style={{ gap: 12 }}>
      <div className="between" style={{ gap: 8, flexWrap: "wrap" }}>
        <h2 style={{ margin: 0 }}>{item.label}{d ? ` v${d.version}` : ""} {d && <Chip tone={statusTone(d.status)}>{d.statusLabel}</Chip>}</h2>
        <Link className="btn sm" href={`/projects/${projectId}/${item.page}`}>Open {item.type === "UIUX_DESIGN" ? "design" : item.type === "TEST_CASES" ? "test cases" : item.label}</Link>
      </div>
      <p className="tiny muted" style={{ margin: 0 }}>{FLOW[item.type]}</p>
      {d && (
        <dl className="kv small">
          <dt>Created by</dt><dd>{d.createdBy ? `${d.createdBy.name} (${d.createdBy.email})` : "—"}</dd>
          <dt>Sent by</dt><dd>{d.submittedBy ? `${d.submittedBy.name} · ${when(d.submittedAt)}` : "—"}</dd>
          <dt>Approver</dt><dd>{d.approver ? [d.approver, ...(d.alsoApprovers ?? [])].map((x, i) => `${x.name} (${x.email})${i === 0 && (d.alsoApprovers?.length ?? 0) > 0 ? " · main" : ""}`).join("; ") + ((d.alsoApprovers?.length ?? 0) > 0 ? " · any one of them can decide" :  "") : d.status === "DRAFT" || d.status === "DRAFTING" ? item.candidates.length ? `Not chosen yet. You pick one when you send it: ${item.candidates.map((c) => `${c.name}${c.isSuperAdmin ? " (Super Admin)" : ` (${item.approverRole})`}`).join(", ")}` : `No ${item.approverRole} exists in Krama yet. Ask a Super Admin to add one.` : `Any ${item.approverRole}`}</dd>
          {d.approvedBy && <><dt>Approved by</dt><dd>{d.approvedBy.name} · {when(d.approvedAt)}</dd></>}
          {item.signoff && <><dt>Client approval</dt><dd>{item.signoff.signedByName} ({item.signoff.signedByEmail}) on {item.signoff.signedOn}{item.signoff.evidenceName ? ` · evidence: ${item.signoff.evidenceName}` : ""}</dd></>}
        </dl>
      )}
      <div className="notice" style={{ margin: 0 }}><span className="small"><b>Pending:</b> {pending}</span></div>

      {d && item.can.submit && <SendForApproval projectId={projectId} item={item} back={back} searchParams={searchParams} />}

      {d && item.can.decide && (
        <form action={decideApproval.bind(null, projectId, item.type, d.id)} className="col" style={{ gap: 8, borderTop: "1px solid var(--line)", paddingTop: 12 }}>
          <b className="small">{item.can.decideAs === "SELF" ? "Approve your own document (recorded as self-approval)" : item.can.decideAs === "SUPER_ADMIN" ? "Decide as Super Admin (recorded as Super Admin approval)" : `Your decision as ${item.approverRole}`}</b>
          {item.type === "FSD" && <span className="tiny muted">The Lead Architect, UI/UX Lead and QA Lead reviews on the FSD page are advice; you can approve without them.</span>}
          {item.type === "BRD" && <span className="tiny muted">Approval needs a Deep Audit of this version without critical blockers (BRD-G11).</span>}
          <textarea name="note" className="input" rows={3} placeholder="Comments (required when requesting rework)" aria-label="Approval comments" />
          <div className="row" style={{ gap: 8 }}>
            <PendingButton className="btn primary" name="decision" value="APPROVE" pendingText="Saving…">Approve</PendingButton>
            <button className="btn" name="decision" value="CHANGES">Request rework</button>
          </div>
        </form>
      )}

      {d && item.can.reassign && (
        <details>
          <summary className="small" style={{ cursor: "pointer" }}>Hand this approval to someone else</summary>
          <form action={reassignApprover.bind(null, projectId, d.id)} className="col" style={{ gap: 8, marginTop: 8 }}>
            <ApproverSelect candidates={item.candidates.filter((c) => c.id !== d.approver?.id)} role={item.approverRole} backups={false} />
            <input name="note" className="input" placeholder="Why (optional), for example: on leave this week" aria-label="Reason" />
            <PendingButton className="btn sm" pendingText="Saving…" style={{ alignSelf: "flex-start" }}>Change approver</PendingButton>
          </form>
        </details>
      )}

      {d && item.can.recordClient && (
        <form action={recordClientApproval.bind(null, projectId, item.type, d.id)} className="col" style={{ gap: 8, borderTop: "1px solid var(--line)", paddingTop: 12 }}>
          <b className="small">Record the client&apos;s approval</b>
          <span className="tiny muted">Only when the client has approved in writing (email or another agreed channel). Sending the document does not count as approval.</span>
          <div className="grid2" style={{ gap: 8 }}>
            <input name="signedByName" className="input" required minLength={2} placeholder="Client approver (name)" aria-label="Client approver name" />
            <input name="signedByEmail" type="email" className="input" required placeholder="Client approver email" aria-label="Client approver email" />
            <label className="f">Approval date<input name="signedOn" type="date" className="input" required /></label>
            {item.type !== "UIUX_DESIGN" && <label className="f">Evidence (optional)<input name="evidence" type="file" className="small" aria-label="Approval email or PDF" /></label>}
          </div>
          <textarea name="note" className="input" rows={2} placeholder="Comments and approval details (optional)" aria-label="Comments" />
          <PendingButton className="btn primary" pendingText="Saving…" style={{ alignSelf: "flex-start" }}>Confirm client approval</PendingButton>
        </form>
      )}

      <details open={item.history.length > 0 && item.history.length <= 6}>
        <summary className="small" style={{ cursor: "pointer", fontWeight: 600 }}>Approval history ({item.history.length})</summary>
        <div style={{ marginTop: 8 }}><ApprovalHistory item={item} /></div>
      </details>
    </section>
  );
}

/** Send for approval (or resubmit after rework), with the approver dropdown. The BRD runs the Deep Audit first. */
async function SendForApproval({ projectId, item, back, searchParams }: { projectId: string; item: ApprovalItem; back: string; searchParams: SP }) {
  const d = item.document!;
  const resubmit = d.status === "CHANGES_REQUESTED" || item.history.some((h) => h.action === "REWORK_REQUESTED");
  const last = item.history.find((h) => h.approver)?.approver?.id ?? null;
  const label = resubmit ? "Resubmit for approval" : "Send for approval";
  const select = <ApproverSelect candidates={item.candidates} role={item.approverRole} defaultId={last} />;
  if (item.type === "BRD") {
    return (
      <div className="col" style={{ gap: 8, borderTop: "1px solid var(--line)", paddingTop: 12 }}>
        <span className="tiny muted">The Deep Audit runs first (it uses your AI tokens); the BRD is sent only when it finds no critical blocker.</span>
        <AiRun projectId={projectId} task="audit" dialogKey="send-brd" label={`${label} (runs the Deep Audit)`} action={submitBrd.bind(null, projectId, d.id, back)} back={back} searchParams={searchParams} fields={select} disabled={!item.candidates.length} />
      </div>
    );
  }
  const action = item.type === "FSD" ? submitFsd.bind(null, projectId, d.id) : item.type === "TEST_CASES" ? submitTestCases.bind(null, projectId, d.id) : submitDesign.bind(null, projectId, d.id);
  return (
    <form action={action} className="col" style={{ gap: 8, borderTop: "1px solid var(--line)", paddingTop: 12 }}>
      {select}
      <PendingButton className="btn primary" pendingText="Sending…" style={{ alignSelf: "flex-start" }} disabled={!item.candidates.length}>{label}</PendingButton>
    </form>
  );
}
