import Link from "next/link";
import { DESIGN_STATES, designBasisLabel, type DesignContent } from "@krama/shared";
import { ChatPanel } from "@/components/chat-panel";
import { ApprovalStatusNote, loadApprovals, SendForApprovalInline } from "@/components/approvals";
import { AiRun } from "@/components/ai-run";
import { outOfScope } from "@/components/scope";
import { addDesignScreen, decideDesign, saveDesignScreen, saveDesignSettings, signoffDesign, startDesign, submitDesign } from "@/app/actions";
import { DownloadMenu, wordPdf } from "@/components/menu";
import { ApprovalCard, editableStatus, NotYet, red, RuleChecks, SignoffForm, StageTitle, type Finding } from "@/components/stage";
import { Chip, Flash, NotFound, PageHead, type SP } from "@/components/ui";
import { load } from "@/lib/api";
import { can, requireUser } from "@/lib/session";

interface Workspace {
  project: { id: string; name: string; clientSignoffOwner: string; accessibilityRequired: boolean };
  fsd: { id: string; version: number } | null;
  basis: { kind: "FSD" | "BRIEF" | "NONE"; version: number | null; screens: number } | null;
  document: { id: string; version: number; status: string; reviewNote: string | null; content: DesignContent } | null;
  findings: Finding[];
  signoff: { signedByName: string; signedOn: string } | null;
  approvedBy: string | null;
}

export default async function DesignPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const blocked = await outOfScope(id, "design");
  if (blocked) return blocked;
  const user = await requireUser();
  const [ws, approvals] = await Promise.all([load<Workspace>(`/projects/${id}/design`), loadApprovals(id)]);
  const fsdApproval = approvals?.items.find((i) => i.type === "FSD");
  const approval = approvals?.items.find((i) => i.type === "UIUX_DESIGN");
  if (!ws) return <NotFound />;
  const { project: p, basis, document: doc } = ws;
  const head = `${p.name} · Specification`;

  if (!doc) {
    return (
      <>
        <PageHead eyebrow={head} title="UI/UX design" />
        <Flash searchParams={searchParams} />
        {basis ? (
          <section className="card col" style={{ maxWidth: 760 }}>
            <h2>Ready to start the design hand-off</h2>
            <p className="muted" style={{ margin: 0 }}>
              {basis.kind === "NONE"
                ? "This is a UI/UX-only engagement: start the design, then add the screens from the client's brief."
                : `Krama creates one design entry for each screen in the ${basis.kind === "BRIEF" ? "brand brief" : "FSD"} v${basis.version} (${basis.screens} screens).`}{" "}
              For each screen the designer links the Figma frame, confirms every state and the tokens, and adds accessibility notes. The UI/UX Lead then approves it.
            </p>
            {can(user, "design.edit") ? (basis.kind === "FSD"
              ? <AiRun projectId={id} task="design" label={`Start from FSD v${basis.version}`} action={startDesign.bind(null, id)} back={`/projects/${id}/design`} searchParams={searchParams} />
              : <form action={startDesign.bind(null, id)}><button className="btn primary">{basis.kind === "NONE" ? "Start design" : `Start from brand brief v${basis.version}`}</button></form>) : <p className="small muted" style={{ margin: 0 }}>The UI/UX Lead or a designer starts this.</p>}
          </section>
        ) : (p as { projectType?: string }).projectType === "BRAND_REFRESH" ? (
          <NotYet title="Design starts after the client signs off the brand brief" text="Complete the brand brief, get it approved by the BA Lead and record the client's sign-off first." href={`/projects/${id}/brand-brief`} linkLabel="Open brand brief" />
        ) : (
          <NotYet title="Design starts after the client signs off the FSD" text="Get the FSD reviewed, approved by the BA Lead and signed off by the client first." href={`/projects/${id}/fsd`} linkLabel="Open FSD"
            extra={<>
              {fsdApproval?.document && (
                <p className="small" style={{ margin: 0 }}>
                  FSD v{fsdApproval.document.version}: <b>{fsdApproval.document.statusLabel}</b>
                  {fsdApproval.document.status === "IN_REVIEW" ? ` · waiting for ${fsdApproval.document.approver?.name ?? "the BA Lead"}` : ""}
                  {fsdApproval.document.status === "APPROVED" ? " · waiting for the client's approval to be recorded" : ""}
                  {fsdApproval.document.status === "DRAFT" ? " · not sent for approval yet" : ""}
                  {fsdApproval.document.status === "CHANGES_REQUESTED" ? " · rework required" : ""}
                </p>
              )}
              <Link className="btn primary" href={`/projects/${id}/approvals#FSD`} style={{ alignSelf: "flex-start" }}>Go to Approval Page</Link>
            </>} />
        )}
        {/* the chat is available before the document exists too */}
        <ChatPanel projectId={id} page="design" path={`/projects/${id}/design`} />
      </>
    );
  }

  const c = doc.content;
  const editable = can(user, "design.edit") && editableStatus(doc.status);
  const blocks = ws.findings.filter((f) => f.level === "BLOCK").length;
  const ready = c.screens.filter((s) => s.ready).length;

  return (
    <>
      <PageHead eyebrow={head} title={<StageTitle name="Design" version={doc.version} status={doc.status} findings={ws.findings} />}>
        <DownloadMenu label="Export" items={[...wordPdf(`/design/${doc.id}/export`), { label: "Markdown", hint: ".md", path: `/design/${doc.id}/export?format=md` }]} />
        <Link className="btn" href={`/projects/${id}/approvals#UIUX_DESIGN`}>Approval page</Link>
      </PageHead>
      <p className="muted" style={{ margin: "-10px 0 0" }}>Built from {designBasisLabel(c)}. {ready} of {c.screens.length} screens ready for hand-off.</p>
      <Flash searchParams={searchParams} />
      <ApprovalStatusNote projectId={id} item={approval} />
      {editable && <SendForApprovalInline item={approval} action={submitDesign.bind(null, id, doc.id)} blocked={blocks ? `Clear the ${blocks} blocking rule${blocks === 1 ? "" : "s"} first` : undefined} />}
      {doc.status === "CHANGES_REQUESTED" && doc.reviewNote && <div className="notice warn"><b>Changes requested:</b> {doc.reviewNote}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 320px", gap: 20, alignItems: "start" }} className="brdgrid">
        <section className="col" style={{ gap: 16 }}>
          <section className="card col" style={{ gap: 8 }}>
            <div className="between"><h3>Design system</h3>{c.designSystem ? <a className="small" href={c.designSystem} target="_blank" rel="noreferrer">Open</a> : <span className="small muted">Not linked</span>}</div>
            {editable && (
              <form action={saveDesignSettings.bind(null, id, doc.id)} className="row" style={{ gap: 8, alignItems: "flex-end" }}>
                <label className="f" style={{ flex: 1 }}>Token library or design system link<input name="designSystem" type="url" className="input" defaultValue={c.designSystem ?? ""} placeholder="https://www.figma.com/…" /></label>
                <button className="btn sm">Save</button>
              </form>
            )}
          </section>

          {c.screens.map((s) => (
            <article key={s.id} id={s.id} className="card col" style={{ gap: 8 }}>
              <div className="between">
                <h3>{s.id} · {s.title}</h3>
                <span className="row" style={{ gap: 6 }}>
                  <Chip tone="info">{s.scrId}</Chip>
                  {s.ready ? <Chip tone="ok">Ready</Chip> : <Chip tone="grey">In design</Chip>}
                </span>
              </div>
              <p className="small" style={{ margin: 0 }}>
                <b>Design:</b> {s.link ? <a href={s.link} target="_blank" rel="noreferrer">open frame</a> : red("not linked (DES-G03)")}
                {s.prototypeLink && <> · <a href={s.prototypeLink} target="_blank" rel="noreferrer">prototype</a></>}
                {" · "}<b>Tokens only:</b> {s.tokensOnly ? "yes" : red("not confirmed")}
              </p>
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                {DESIGN_STATES.map((st) => <Chip key={st} tone={s.states[st] ? "ok" : "warn"}>{st}{s.states[st] ? " ✓" : ""}</Chip>)}
              </div>
              {s.brief && (
                <details className="small">
                  <summary><b>AI design brief</b> <span className="tiny muted">(layout, components, content, states)</span></summary>
                  <div style={{ whiteSpace: "pre-line", marginTop: 6 }}>{s.brief}</div>
                </details>
              )}
              <p className="small" style={{ margin: 0 }}><b>Accessibility:</b> {s.a11yNotes || <span className="muted">no notes yet</span>}</p>
              {editable && (
                <details>
                  <summary className="small" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit design</summary>
                  <form action={saveDesignScreen.bind(null, id, doc.id, s.id)} className="col" style={{ gap: 8, marginTop: 8 }}>
                    <div className="grid2" style={{ gap: 8 }}>
                      <label className="f">Design frame (Figma or image URL)<input name="link" type="url" className="input" defaultValue={s.link ?? ""} placeholder="https://www.figma.com/…" /></label>
                      <label className="f">Prototype link (optional)<input name="prototypeLink" type="url" className="input" defaultValue={s.prototypeLink ?? ""} /></label>
                    </div>
                    <fieldset className="row" style={{ gap: 16, border: 0, padding: 0, margin: 0, flexWrap: "wrap" }}>
                      <legend className="small" style={{ marginBottom: 4 }}>States designed</legend>
                      {DESIGN_STATES.map((st) => <label key={st} className="row small" style={{ gap: 6 }}><input type="checkbox" name={`st_${st}`} defaultChecked={s.states[st]} />{st}</label>)}
                      <label className="row small" style={{ gap: 6 }}><input type="checkbox" name="tokensOnly" defaultChecked={s.tokensOnly} />Colours, type and spacing use tokens only</label>
                    </fieldset>
                    <label className="f">Accessibility notes (focus order, labels, contrast, screen reader text)<textarea name="a11yNotes" className="input" rows={2} defaultValue={s.a11yNotes} /></label>
                    <div className="row" style={{ gap: 8 }}>
                      <button className="btn sm" name="intent" value="save">Save</button>
                      {!s.ready && <button className="btn sm primary" name="intent" value="ready">Save and mark ready</button>}
                    </div>
                  </form>
                </details>
              )}
            </article>
          ))}
          {editable && (
            <details className="card" open={c.screens.length === 0}>
              <summary className="small" style={{ cursor: "pointer", color: "var(--blue)" }}>Add a screen</summary>
              <form action={addDesignScreen.bind(null, id, doc.id)} className="row" style={{ gap: 8, alignItems: "flex-end", marginTop: 8, flexWrap: "wrap" }}>
                <label className="f" style={{ flex: "2 1 240px" }}>Screen name<input name="title" className="input" required minLength={2} placeholder="Loan application — step 2" /></label>
                <label className="f" style={{ flex: "1 1 140px" }}>Client reference (optional)<input name="ref" className="input" placeholder="REQ-12" /></label>
                <button className="btn primary">Add screen</button>
              </form>
            </details>
          )}
        </section>

        <aside className="col" style={{ gap: 16 }}>
          <RuleChecks findings={ws.findings} passText="All design rules pass." />
          <ApprovalCard approverLabel="UI/UX Lead" status={doc.status} approvedBy={ws.approvedBy} reviewNote={doc.reviewNote} canDecide={!!approval?.can.decide} action={decideDesign.bind(null, id, doc.id)} approveLabel="Approve design" />
          {(doc.status === "APPROVED" || doc.status === "CLIENT_SIGNED_OFF") && (
            <section className="card col">
              <h2>Client sign-off</h2>
              {ws.signoff ? <p className="small" style={{ margin: 0 }}>Signed off by {ws.signoff.signedByName} on {ws.signoff.signedOn}.</p>
                : can(user, "signoff.record") ? <SignoffForm owner={p.clientSignoffOwner} action={signoffDesign.bind(null, id, doc.id)} />
                : <p className="small muted" style={{ margin: 0 }}>Waiting for the BA to record the client&apos;s sign-off.</p>}
            </section>
          )}
        </aside>
      </div>
      <ChatPanel projectId={id} page="design" path={`/projects/${id}/design`} />
    </>
  );
}
