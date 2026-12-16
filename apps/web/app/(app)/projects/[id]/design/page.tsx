import Link from "next/link";
import { DESIGN_STATES, designBasisLabel, type DesignBasis, type DesignContent } from "@krama/shared";
import { ChatPanel } from "@/components/chat-panel";
import { ApprovalStatusNote, ApproverSelect, loadApprovals, SendForApprovalInline } from "@/components/approvals";
import { DesignRuleChecks } from "@/components/design-rules";
import { PageTabs } from "@/components/page-tabs";
import { DrawScreens, ScreenPreview } from "@/components/design-visuals";
import { AiRun } from "@/components/ai-run";
import { outOfScope } from "@/components/scope";
import { addDesignScreen, decideDesign, importDesigns, drawDesignStep, saveAndSendDesign, setDrawRun, redrawDesignScreen, saveDesignScreen, saveDesignSettings, signoffDesign, syncDesignFigma, startDesign, submitDesign } from "@/app/actions";
import { DownloadMenu, wordPdf } from "@/components/menu";
import { PendingButton } from "@/components/pending-button";
import { ApprovalCard, editableStatus, NotYet, red, SignoffForm, StageTitle, type Finding } from "@/components/stage";
import { Chip, Flash, NotFound, one, PageHead, type SP } from "@/components/ui";
import { load } from "@/lib/api";
import { can, requireUser } from "@/lib/session";

interface Source {
  kind: DesignBasis;
  version: number | null;
  status: string | null;
  screens: number | null;
  docs?: number;
}

interface Workspace {
  project: { id: string; name: string; clientSignoffOwner: string; accessibilityRequired: boolean };
  intakeReady: boolean;
  fsd: { id: string; version: number; status: string } | null;
  basis: { kind: DesignBasis; version: number | null; status: string | null; screens: number };
  sources: Source[];
  document: { id: string; version: number; status: string; reviewNote: string | null; content: DesignContent } | null;
  findings: Finding[];
  signoff: { signedByName: string; signedOn: string } | null;
  approvedBy: string | null;
}

const statusText = (s: string | null) => (s ? s.replace(/_/g, " ").toLowerCase() : "");

/** One way to start the design: the document, what it gives the run, and its button. */
function startOption(s: Source, projectId: string, searchParams: SP, canStart: boolean) {
  const who = s.kind === "FSD" ? "FSD" : s.kind === "BRD" ? "BRD" : "Brand brief";
  const say = s.kind === "FSD" ? "FSD" : s.kind === "BRD" ? "BRD" : "the brand brief";
  const title = s.kind === "INTAKE" ? `Intake documents (${s.docs})` : `${who} v${s.version}`;
  const note =
    s.kind === "FSD" ? `One design entry per FSD screen (${s.screens}); the model writes the layout, components, content and accessibility notes for each.`
      : s.kind === "BRD" ? "The model proposes the screens from the BRD's requirements and flows and writes the design brief for each. The BRD can still be a draft."
        : s.kind === "BRIEF" ? `One design entry per screen in the brand brief (${s.screens}).`
          : "The model proposes the screens from the client's masked intake documents and writes the design brief for each.";
  const label = s.kind === "INTAKE" ? "Start from intake documents" : `Start from ${say} v${s.version}`;
  const ai = s.kind !== "BRIEF";
  return (
    <div key={s.kind} className="card col" style={{ gap: 6, padding: 12 }}>
      <div className="between">
        <h3 style={{ margin: 0 }}>{title}</h3>
        {s.status ? <Chip tone={s.status === "APPROVED" || s.status === "CLIENT_SIGNED_OFF" ? "ok" : "grey"}>{statusText(s.status)}</Chip> : <Chip tone="grey">masked</Chip>}
      </div>
      <p className="small muted" style={{ margin: 0 }}>{note}</p>
      {!canStart ? <p className="small muted" style={{ margin: 0 }}>The UI/UX Lead or a designer starts this.</p>
        : ai ? (
          <div>
            <AiRun projectId={projectId} task="design" label={label} action={startDesign.bind(null, projectId)} back={`/projects/${projectId}/design`} searchParams={searchParams} dialogKey={`design-${s.kind}`} fields={<input type="hidden" name="basis" value={s.kind} />} />
          </div>
        ) : (
          <form action={startDesign.bind(null, projectId)}>
            <input type="hidden" name="basis" value={s.kind} />
            <PendingButton className="btn sm primary" pendingText="Starting…">{label}</PendingButton>
          </form>
        )}
    </div>
  );
}

/** Upload designs that already exist (Krama's "Drawn screens" .zip, .html files, or images exported from Figma) and view them here. */
function uploadCard(projectId: string, hasDoc: boolean) {
  return (
    <section id="upload-designs" className="card col" style={{ gap: 8, maxWidth: hasDoc ? undefined : 820 }}>
      <h3 style={{ margin: 0 }}>{hasDoc ? "Upload exported designs" : "Already have a design? Upload it first"}</h3>
      <p className="small muted" style={{ margin: 0 }}>
        {hasDoc ? "Add or replace screens from files you already have. A screen with the same name is replaced; new names are added." : "If the design already exists, upload it and see it here instead of generating it. Nothing is generated and no AI key is used."}
        {" "}Accepted: the <b>Drawn screens</b> .zip exported from Krama, single .html files, or PNG, JPG, WebP, GIF or SVG images exported from Figma (up to 3 MB each). Scripts and external files are stripped.
      </p>
      <form action={importDesigns.bind(null, projectId)} className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <input type="file" name="file" multiple required className="input" style={{ flex: "1 1 260px" }} accept=".zip,.html,.htm,.png,.jpg,.jpeg,.webp,.gif,.svg" />
        <PendingButton className="btn sm primary" pendingText="Uploading…">Upload and view</PendingButton>
      </form>
    </section>
  );
}

export default async function DesignPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const blocked = await outOfScope(id, "design");
  if (blocked) return blocked;
  const user = await requireUser();
  const [ws, approvals] = await Promise.all([load<Workspace>(`/projects/${id}/design`), loadApprovals(id)]);
  const approval = approvals?.items.find((i) => i.type === "UIUX_DESIGN");
  if (!ws) return <NotFound />;
  const { project: p, document: doc } = ws;
  const head = `${p.name} · Specification`;

  if (!doc) {
    return (
      <>
        <PageHead eyebrow={head} title="UI/UX design" />
        <Flash searchParams={searchParams} />
        {can(user, "design.edit") && uploadCard(id, false)}
        {!ws.sources.length && !ws.intakeReady ? (
          <NotYet title="The design starts from the project's documents" text="Add the client's documents in the intake, or draft the BRD/FSD. The design can start from any of them at any status: no approval is required first." href={`/projects/${id}/intake`} linkLabel="Open intake" />
        ) : (
          <section className="card col" style={{ maxWidth: 820 }}>
            <h2>Start the design hand-off</h2>
            <p className="muted" style={{ margin: 0 }}>
              Pick what Krama generates from. BRD, FSD and brand brief are used at whatever version exists — a draft works, so the design runs in parallel and is never blocked by their approval. You can also start from the intake documents or add the screens yourself.
            </p>
            <div className="col" style={{ gap: 10 }}>
              {ws.sources.map((s) => startOption(s, id, searchParams, can(user, "design.edit")))}
              <div className="card col" style={{ gap: 6, padding: 12 }}>
                <h3 style={{ margin: 0 }}>Screens I add myself</h3>
                <p className="small muted" style={{ margin: 0 }}>Start with the design system and add the screens one by one; link each Figma frame as it is ready.</p>
                {can(user, "design.edit") ? (
                  <form action={startDesign.bind(null, id)}>
                    <input type="hidden" name="basis" value="NONE" />
                    <PendingButton className="btn sm" pendingText="Starting…">Start empty design</PendingButton>
                  </form>
                ) : <p className="small muted" style={{ margin: 0 }}>The UI/UX Lead or a designer starts this.</p>}
              </div>
            </div>
          </section>
        )}
        {/* the chat is available before the document exists too */}
        <ChatPanel projectId={id} page="design" path={`/projects/${id}/design`} />
      </>
    );
  }

  const c = doc.content;
  const editable = can(user, "design.edit") && editableStatus(doc.status);
  const blocks = ws.findings.filter((f) => f.level === "BLOCK").length;
  const sp = await searchParams;
  const view = ["issues", "approval", "settings"].includes(one(sp.view) ?? "") ? one(sp.view)! : "doc";
  const expand = one(sp.x) === "1";
  const ready = c.screens.filter((s) => s.ready).length;

  return (
    <>
      <PageHead eyebrow={head} title={<StageTitle name="Design" version={doc.version} status={doc.status} findings={ws.findings} />}>
        <DownloadMenu label="Export" items={[...wordPdf(`/design/${doc.id}/export`), { label: "Markdown", hint: ".md", path: `/design/${doc.id}/export?format=md` }, { label: "Drawn screens", hint: ".zip — HTML per screen, imports into Figma", path: `/design/${doc.id}/export?format=visuals` }, { label: "Figma plugin", hint: ".zip — import once in Figma, rebuilds the frames", path: `/design/${doc.id}/export?format=figma` }]} />
        <Link className="btn primary" href={`/projects/${id}/design?view=approval`}>{editable ? "Send for approval" : "Approval"}</Link>
      </PageHead>
      <Flash searchParams={searchParams} />
      <ApprovalStatusNote projectId={id} item={approval} />
      <PageTabs base={`/projects/${id}/design`} active={view} tabs={[
        { key: "doc", label: `Screens (${ready}/${c.screens.length} ready)` },
        { key: "settings", label: "Design system and upload" },
        { key: "issues", label: "Blocking issues", count: blocks },
        { key: "approval", label: "Approval" },
      ]} />
      {view === "issues" && <DesignRuleChecks findings={ws.findings} projectId={id} docId={doc.id} canFix={editable} />}
      {view === "doc" && blocks > 0 && <div className="notice warn between" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}><span className="small"><b>{blocks} blocking issue{blocks === 1 ? "" : "s"}</b> on this design. Built from {designBasisLabel(c)}.</span><Link className="btn sm primary" href={`/projects/${id}/design?view=issues`}>Fix them</Link></div>}

      {view === "settings" && (
        <section className="col" style={{ gap: 12, maxWidth: 860 }}>
          <section className="card col" style={{ gap: 8 }}>
            <div className="between"><h3>Design system &amp; Figma</h3>{c.designSystem ? <a className="small" href={c.designSystem} target="_blank" rel="noreferrer">Open design system</a> : <span className="small muted">No design system linked</span>}</div>
            <p className="small" style={{ margin: 0 }}>
              <b>Figma file:</b> {c.figmaFile ? <a href={c.figmaFile} target="_blank" rel="noreferrer">open in Figma</a> : <span className="muted">not linked</span>}
              {" · "}<a href={`/design/${doc.id}/export?format=figma`}>export a Figma plugin</a> <span className="tiny muted">(builds one frame per screen from these briefs)</span>
            </p>
            {editable && (
              <form action={saveDesignSettings.bind(null, id, doc.id)} className="col" style={{ gap: 8 }}>
                <label className="f">Look and feel (brand colours, fonts, style — the screen previews follow this)<textarea name="lookAndFeel" className="input" rows={3} defaultValue={c.lookAndFeel ?? ""} placeholder="e.g. Trustworthy bank: deep teal #0B6B6B, warm white background, rounded cards, Inter, generous spacing" /></label>
                <label className="f">Token library or design system link<input name="designSystem" type="url" className="input" defaultValue={c.designSystem ?? ""} placeholder="https://www.figma.com/…" /></label>
                <div className="row" style={{ gap: 8, alignItems: "flex-end" }}>
                  <label className="f" style={{ flex: 1 }}>Existing Figma file (optional, for reference)<input name="figmaFile" type="url" className="input" defaultValue={c.figmaFile ?? ""} placeholder="https://www.figma.com/file/…" /></label>
                  <button className="btn sm" formNoValidate>Save</button>
                </div>
                {approval?.can.submit && (
                  <div className="row" style={{ gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
                    <div style={{ minWidth: 280, flex: 1 }}><ApproverSelect candidates={approval.candidates} role={approval.approverRole} defaultId={approval.history.find((h) => h.approver)?.approver?.id ?? null} /></div>
                    <button className="btn sm primary" formAction={saveAndSendDesign.bind(null, id, doc.id, "settings")}>Save changes and send for approval</button>
                  </div>
                )}
              </form>
            )}
            {editable && c.figmaFile && (
              <form action={syncDesignFigma.bind(null, id, doc.id)} className="row" style={{ gap: 8, alignItems: "center" }}>
                <PendingButton className="btn sm" pendingText="Reading Figma…">Link frames from Figma</PendingButton>
                <span className="tiny muted">Optional. Reads the file with your own Figma token (Profile → Figma) and links each screen to the frame with the same name. Nothing is written to Figma.</span>
              </form>
            )}
          </section>

          {editable ? uploadCard(id, true) : <p className="small muted">The UI/UX Lead or a designer manages the design system and uploads.</p>}
        </section>
      )}

      {view === "approval" && (
        <section className="col" style={{ gap: 12, maxWidth: 820 }}>
          {doc.status === "CHANGES_REQUESTED" && doc.reviewNote && <div className="notice warn"><b>Changes requested:</b> {doc.reviewNote}</div>}
          {blocks > 0 && <div className="notice warn small"><b>{blocks} blocking rule{blocks === 1 ? "" : "s"} stop this design being sent.</b> <Link href={`/projects/${id}/design?view=issues`}>Fix them</Link>.</div>}
          {editable && <SendForApprovalInline item={approval} action={submitDesign.bind(null, id, doc.id)} blockedHref={`/projects/${id}/design?view=issues`} blocked={blocks ? `Clear the ${blocks} blocking rule${blocks === 1 ? "" : "s"} first` : undefined} />}


          <ApprovalCard approverLabel="UI/UX Lead" status={doc.status} approvedBy={ws.approvedBy} reviewNote={doc.reviewNote} canDecide={!!approval?.can.decide} action={decideDesign.bind(null, id, doc.id)} approveLabel="Approve design" />
          {(doc.status === "APPROVED" || doc.status === "CLIENT_SIGNED_OFF") && (
            <section className="card col">
              <h2>Client sign-off</h2>
              {ws.signoff ? <p className="small" style={{ margin: 0 }}>Signed off by {ws.signoff.signedByName} on {ws.signoff.signedOn}.</p>
                : can(user, "signoff.record") ? <SignoffForm owner={p.clientSignoffOwner} action={signoffDesign.bind(null, id, doc.id)} />
                : <p className="small muted" style={{ margin: 0 }}>Waiting for the BA to record the client&apos;s sign-off.</p>}
            </section>
          )}
          <Link className="btn" href={`/projects/${id}/approvals#UIUX_DESIGN`} style={{ alignSelf: "flex-start" }}>Open the approvals page</Link>
        </section>
      )}

      {view === "doc" && (
        <section className="col" style={{ gap: 12 }}>

          {editable && c.screens.length > 0 && <DrawScreens screens={c.screens.map((s) => ({ id: s.id, title: s.title, has: !!s.visual && /<body/i.test(s.visual.html) }))} step={drawDesignStep.bind(null, id, doc.id)} run={c.drawRun} setRun={setDrawRun.bind(null, doc.id)} />}

          <div className="between small" style={{ marginBottom: -4 }}>
            <span className="muted">{c.screens.length} screens. Click one to open it.</span>
            <Link href={`/projects/${id}/design${expand ? "" : "?x=1"}`}>{expand ? "Collapse all" : "Expand all"}</Link>
          </div>
          {c.screens.map((s) => (
            <details key={s.id} id={s.id} open={expand} className="card" style={{ padding: "12px 16px" }}>
              <summary className="between" style={{ cursor: "pointer", gap: 8 }}>
                <h3 style={{ fontSize: 15 }}>{s.id} · {s.title}</h3>
                <span className="row" style={{ gap: 6 }}>
                  <Chip tone="info">{s.scrId}</Chip>
                  {s.ready ? <Chip tone="ok">Ready</Chip> : <Chip tone="grey">In design</Chip>}
                </span>
              </summary>
              <div className="col" style={{ gap: 8, marginTop: 10 }}>
              <p className="small" style={{ margin: 0 }}>
                <b>Design:</b> {s.link ? <a href={s.link} target="_blank" rel="noreferrer">open frame</a> : red("not linked (DES-G03)")}
                {s.prototypeLink && <> · <a href={s.prototypeLink} target="_blank" rel="noreferrer">prototype</a></>}
                {" · "}<b>Tokens only:</b> {s.tokensOnly ? "yes" : red("not confirmed")}
              </p>
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                {DESIGN_STATES.map((st) => <Chip key={st} tone={s.states[st] ? "ok" : "warn"}>{st}{s.states[st] ? " ✓" : ""}</Chip>)}
              </div>
              {s.visual && /<body/i.test(s.visual.html) ? (
                <div className="col" style={{ gap: 6 }}>
                  <ScreenPreview html={s.visual.html} title={s.title} />
                  <p className="tiny muted" style={{ margin: 0 }}>Drawn look v{s.visual.version}{s.visual.summary ? ` · ${s.visual.summary}` : ""}</p>
                </div>
              ) : <p className="small muted" style={{ margin: 0 }}>Look not drawn yet.</p>}
              {editable && (
                <details>
                  <summary className="small" style={{ cursor: "pointer", color: "var(--blue)" }}>{s.visual ? "Redraw this screen" : "Draw this screen"}</summary>
                  <form action={redrawDesignScreen.bind(null, id, doc.id, s.id)} className="col" style={{ gap: 8, marginTop: 8 }}>
                    <label className="f">What should change? (optional)<textarea name="feedback" className="input" rows={2} placeholder="e.g. bigger hero, move search to the top, use the darker teal" /></label>
                    <PendingButton className="btn sm" pendingText="Drawing… about a minute">{s.visual ? "Redraw" : "Draw"} on my AI key</PendingButton>
                  </form>
                </details>
              )}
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
                      <button className="btn sm" name="intent" value="save" formNoValidate>Save</button>
                      {!s.ready && <button className="btn sm" name="intent" value="ready" formNoValidate>Save and mark ready</button>}
                    </div>
                    {approval?.can.submit && (
                      <div className="row" style={{ gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
                        <div style={{ minWidth: 280, flex: 1 }}><ApproverSelect candidates={approval.candidates} role={approval.approverRole} defaultId={approval.history.find((h) => h.approver)?.approver?.id ?? null} /></div>
                        <button className="btn sm primary" formAction={saveAndSendDesign.bind(null, id, doc.id, s.id)}>Save changes and send for approval</button>
                      </div>
                    )}
                  </form>
                </details>
              )}
              </div>
            </details>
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
      )}
      <ChatPanel projectId={id} page="design" path={`/projects/${id}/design`} />
    </>
  );
}
