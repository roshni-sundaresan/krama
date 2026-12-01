import { DESIGN_STATES, type DesignContent } from "@krama/shared";
import { decideDesign, saveDesignScreen, saveDesignSettings, signoffDesign, startDesign, submitDesign } from "@/app/actions";
import { DownloadMenu, wordPdf } from "@/components/menu";
import { ApprovalCard, editableStatus, NotYet, red, RuleChecks, SignoffForm, StageTitle, type Finding } from "@/components/stage";
import { Chip, Flash, NotFound, PageHead, type SP } from "@/components/ui";
import { load } from "@/lib/api";
import { can, requireUser } from "@/lib/session";

interface Workspace {
  project: { id: string; name: string; clientSignoffOwner: string; accessibilityRequired: boolean };
  fsd: { id: string; version: number } | null;
  document: { id: string; version: number; status: string; reviewNote: string | null; content: DesignContent } | null;
  findings: Finding[];
  signoff: { signedByName: string; signedOn: string } | null;
  approvedBy: string | null;
}

export default async function DesignPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const user = await requireUser();
  const ws = await load<Workspace>(`/projects/${id}/design`);
  if (!ws) return <NotFound />;
  const { project: p, fsd, document: doc } = ws;
  const head = `${p.name} · Specification`;

  if (!doc) {
    return (
      <>
        <PageHead eyebrow={head} title="UI/UX design" />
        <Flash searchParams={searchParams} />
        {fsd ? (
          <section className="card col" style={{ maxWidth: 760 }}>
            <h2>Ready to start the design hand-off</h2>
            <p className="muted" style={{ margin: 0 }}>Krama creates one design entry for each screen in FSD v{fsd.version}. For each one the designer links the Figma frame, confirms every state and the tokens, and adds accessibility notes. The UI/UX Lead then approves it.</p>
            {can(user, "design.edit") ? <form action={startDesign.bind(null, id)}><button className="btn primary">Start from FSD v{fsd.version}</button></form> : <p className="small muted" style={{ margin: 0 }}>The UI/UX Lead or a designer starts this.</p>}
          </section>
        ) : (
          <NotYet title="Design starts after the client signs off the FSD" text="Get the FSD reviewed, approved by the BA Lead and signed off by the client first." href={`/projects/${id}/fsd`} linkLabel="Open FSD" />
        )}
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
        {editable && (
          <form action={submitDesign.bind(null, id, doc.id)}>
            <button className="btn primary" disabled={blocks > 0} aria-disabled={blocks > 0} title={blocks ? "Clear the blocking rules first" : undefined}>Submit for approval</button>
          </form>
        )}
      </PageHead>
      <p className="muted" style={{ margin: "-10px 0 0" }}>Built from FSD v{c.fsdVersion}. {ready} of {c.screens.length} screens ready for hand-off.</p>
      <Flash searchParams={searchParams} />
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
        </section>

        <aside className="col" style={{ gap: 16 }}>
          <RuleChecks findings={ws.findings} passText="All design rules pass." />
          <ApprovalCard approverLabel="UI/UX Lead" status={doc.status} approvedBy={ws.approvedBy} reviewNote={doc.reviewNote} canDecide={can(user, "design.approve")} action={decideDesign.bind(null, id, doc.id)} approveLabel="Approve design" />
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
    </>
  );
}
