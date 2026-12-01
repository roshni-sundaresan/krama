import { BRAND_CHANNELS, type BrandBriefContent } from "@krama/shared";
import { decideBrandBrief, saveBrandBrief, signoffBrandBrief, startBrandBrief, submitBrandBrief } from "@/app/actions";
import { DownloadMenu, wordPdf } from "@/components/menu";
import { ApprovalCard, editableStatus, NotYet, red, RuleChecks, SignoffForm, StageTitle, type Finding } from "@/components/stage";
import { Chip, Flash, NotFound, PageHead, type SP } from "@/components/ui";
import { load } from "@/lib/api";
import { can, requireUser } from "@/lib/session";

interface Workspace {
  project: { id: string; name: string; clientSignoffOwner: string };
  brandLight: boolean;
  document: { id: string; version: number; status: string; reviewNote: string | null; content: BrandBriefContent } | null;
  findings: Finding[];
  signoff: { signedByName: string; signedOn: string } | null;
  approvedBy: string | null;
}

const ROLLOUT = { FLAGGED: "Behind a theme or remote flag", PHASED: "Phased by channel or area", BIG_BANG: "All channels at once" } as const;
const link = (href: string, label: string) => (href ? (/^https?:\/\//i.test(href) ? <a href={href} target="_blank" rel="noreferrer">{label}</a> : href) : red("not given"));

export default async function BrandBriefPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const user = await requireUser();
  const ws = await load<Workspace>(`/projects/${id}/brand-brief`);
  if (!ws) return <NotFound />;
  const { project: p, document: doc } = ws;
  const head = `${p.name} · Brand refresh`;

  if (!ws.brandLight)
    return (
      <>
        <PageHead eyebrow={head} title="Brand brief" />
        <NotYet title="Not used on this project" text="The brand brief is for brand refresh projects on the light flow. This project uses the BRD." href={`/projects/${id}/brd`} linkLabel="Open BRD" />
      </>
    );

  if (!doc)
    return (
      <>
        <PageHead eyebrow={head} title="Brand brief" />
        <Flash searchParams={searchParams} />
        <section className="card col" style={{ maxWidth: 760 }}>
          <h2>Start the brand brief</h2>
          <p className="muted" style={{ margin: 0 }}>
            For a brand refresh the brief replaces the BRD, FSD and API spec. It records the new brand (colours, fonts, logo), the channels and screens in scope, and the client&apos;s critical functions. Those functions must keep working exactly as before.
          </p>
          {can(user, "brd.draft") ? <form action={startBrandBrief.bind(null, id)}><button className="btn primary">Start brand brief</button></form> : <p className="small muted" style={{ margin: 0 }}>The BA starts the brief.</p>}
        </section>
      </>
    );

  const c = doc.content;
  const editable = can(user, "brd.draft") && editableStatus(doc.status);
  const blocks = ws.findings.filter((f) => f.level === "BLOCK").length;

  return (
    <>
      <PageHead eyebrow={head} title={<StageTitle name="Brand brief" version={doc.version} status={doc.status} findings={ws.findings} />}>
        <DownloadMenu label="Export" items={wordPdf(`/brand-brief/${doc.id}/export`)} />
        {editable && (
          <form action={submitBrandBrief.bind(null, id, doc.id)}>
            <button className="btn primary" disabled={blocks > 0} aria-disabled={blocks > 0} title={blocks ? "Clear the blocking rules first" : undefined}>Submit for approval</button>
          </form>
        )}
      </PageHead>
      <p className="muted" style={{ margin: "-10px 0 0" }}>{c.colours.length} colours · {c.fonts.length} fonts · {c.screens.length} screens · {c.criticalFunctions.length} critical functions</p>
      <Flash searchParams={searchParams} />
      {doc.status === "CHANGES_REQUESTED" && doc.reviewNote && <div className="notice warn"><b>Changes requested:</b> {doc.reviewNote}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 320px", gap: 20, alignItems: "start" }} className="brdgrid">
        <section className="col" style={{ gap: 16 }}>
          <section className="card col" style={{ gap: 10 }}>
            <h2>New brand</h2>
            <p className="small" style={{ margin: 0 }}><b>Guidelines:</b> {link(c.newGuidelines, "open")} · <b>Current brand:</b> {link(c.currentGuidelines, "open")} · <b>Logo:</b> {link(c.logoLink, "open")}{c.channels.includes("App icon and splash") && <> · <b>App icon:</b> {link(c.appIconLink, "open")}</>}</p>
            <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
              {c.colours.length ? c.colours.map((x) => (
                <span key={x.name + x.hex} className="row small" style={{ gap: 6, border: "1px solid var(--line)", borderRadius: 8, padding: "4px 8px" }}>
                  <span aria-hidden style={{ width: 18, height: 18, borderRadius: 4, background: x.hex, border: "1px solid rgba(0,0,0,.12)" }} />
                  <span><b>{x.name}</b> <code>{x.hex}</code>{x.use ? <span className="tiny muted"> · {x.use}</span> : null}</span>
                </span>
              )) : <span className="small">{red("No colours yet")}</span>}
            </div>
            <p className="small" style={{ margin: 0 }}><b>Fonts:</b> {c.fonts.length ? c.fonts.map((f) => `${f.family}${f.use ? ` (${f.use})` : ""}${f.licensed ? "" : " — licence not confirmed"}`).join(", ") : red("none")}</p>
            <p className="small" style={{ margin: 0 }}><b>Channels:</b> {c.channels.join(", ") || "—"}</p>
          </section>

          <div className="grid2" style={{ gap: 16 }}>
            <section className="card flush">
              <div style={{ padding: "12px 16px" }}><h3>Screens in scope ({c.screens.length})</h3></div>
              <table className="t"><tbody>
                {c.screens.length === 0 && <tr><td className="small">{red("None yet (BB-G04)")}</td></tr>}
                {c.screens.map((s) => <tr key={s.id}><td className="small" style={{ whiteSpace: "nowrap" }}><b>{s.id}</b></td><td className="small">{s.name}</td><td className="tiny muted">{s.area}</td></tr>)}
              </tbody></table>
            </section>
            <section className="card flush">
              <div style={{ padding: "12px 16px" }}><h3>Critical functions to keep ({c.criticalFunctions.length})</h3></div>
              <table className="t"><tbody>
                {c.criticalFunctions.length === 0 && <tr><td className="small">{red("None yet (BB-G05)")}</td></tr>}
                {c.criticalFunctions.map((f) => <tr key={f.id}><td className="small" style={{ whiteSpace: "nowrap" }}><b>{f.id}</b></td><td className="small">{f.name}<div className="tiny muted">{f.howVerified || "verification not given"}</div></td></tr>)}
              </tbody></table>
            </section>
          </div>

          <section className="card col" style={{ gap: 6 }}>
            <h3>Boundaries</h3>
            <p className="small" style={{ margin: 0 }}><b>No existing functionality removed or changed:</b> {c.noFunctionalChange ? <Chip tone="ok">Confirmed</Chip> : red("not confirmed (BB-G06)")}</p>
            <p className="small" style={{ margin: 0 }}><b>Out of scope:</b> {c.outOfScope || "—"}</p>
            <p className="small" style={{ margin: 0 }}><b>Rollout:</b> {ROLLOUT[c.rollout]} · <b>Rollback:</b> {c.rollbackPlan || "—"}</p>
          </section>

          {editable && (
            <details className="card" open={c.colours.length === 0}>
              <summary className="small" style={{ cursor: "pointer", color: "var(--blue)", fontWeight: 600 }}>Edit the brief</summary>
              <form action={saveBrandBrief.bind(null, id, doc.id)} className="col" style={{ gap: 10, marginTop: 10 }}>
                <div className="grid2" style={{ gap: 8 }}>
                  <label className="f">New brand guidelines (link)<input name="newGuidelines" className="input" defaultValue={c.newGuidelines} placeholder="https://…" /></label>
                  <label className="f">Current brand guidelines (link or note)<input name="currentGuidelines" className="input" defaultValue={c.currentGuidelines} /></label>
                  <label className="f">New logo assets (link)<input name="logoLink" className="input" defaultValue={c.logoLink} placeholder="https://…" /></label>
                  <label className="f">App icon and splash assets (link)<input name="appIconLink" className="input" defaultValue={c.appIconLink} /></label>
                </div>
                <div className="grid2" style={{ gap: 8 }}>
                  <label className="f">Colours, one per line: name | #hex | use
                    <textarea name="colours" className="input" rows={5} defaultValue={c.colours.map((x) => `${x.name} | ${x.hex} | ${x.use}`).join("\n")} placeholder={"Primary | #0E7C7B | buttons, links\nText | #1A2A29 | body text"} />
                  </label>
                  <label className="f">Fonts, one per line: family | use | licensed yes/no
                    <textarea name="fonts" className="input" rows={5} defaultValue={c.fonts.map((f) => `${f.family} | ${f.use} | ${f.licensed ? "yes" : "no"}`).join("\n")} placeholder={"Inter | body and headings | yes"} />
                  </label>
                </div>
                <fieldset className="row" style={{ gap: 14, flexWrap: "wrap", border: 0, padding: 0, margin: 0 }}>
                  <legend className="small" style={{ marginBottom: 4 }}>Channels in scope</legend>
                  {BRAND_CHANNELS.map((ch) => <label key={ch} className="row small" style={{ gap: 6 }}><input type="checkbox" name="channels" value={ch} defaultChecked={c.channels.includes(ch)} />{ch}</label>)}
                </fieldset>
                <div className="grid2" style={{ gap: 8 }}>
                  <label className="f">Screens in scope, one per line: screen | area
                    <textarea name="screens" className="input" rows={6} defaultValue={c.screens.map((s) => `${s.name} | ${s.area}`).join("\n")} placeholder={"Login | Onboarding\nDashboard | Home"} />
                  </label>
                  <label className="f">Critical functions to keep, one per line: function | how it will be verified
                    <textarea name="criticalFunctions" className="input" rows={6} defaultValue={c.criticalFunctions.map((f) => `${f.name} | ${f.howVerified}`).join("\n")} placeholder={"Fund transfer | Regression suite TR-01 to TR-12\nLogin with OTP | Existing automation pack"} />
                  </label>
                </div>
                <label className="row small" style={{ gap: 8 }}><input type="checkbox" name="noFunctionalChange" defaultChecked={c.noFunctionalChange} />No existing functionality will be removed, hidden or changed by this refresh (BR-G01)</label>
                <label className="f">Out of scope<textarea name="outOfScope" className="input" rows={2} defaultValue={c.outOfScope} /></label>
                <div className="grid2" style={{ gap: 8 }}>
                  <label className="f">Rollout
                    <select name="rollout" className="input" defaultValue={c.rollout}>{Object.entries(ROLLOUT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                  </label>
                  <label className="f">Rollback plan<input name="rollbackPlan" className="input" defaultValue={c.rollbackPlan} placeholder="Switch the brand flag off; previous assets kept for 30 days" /></label>
                </div>
                <button className="btn primary" style={{ alignSelf: "flex-start" }}>Save brief</button>
              </form>
            </details>
          )}
        </section>

        <aside className="col" style={{ gap: 16 }}>
          <RuleChecks findings={ws.findings} passText="All brand brief rules pass." />
          <ApprovalCard approverLabel="BA Lead" status={doc.status} approvedBy={ws.approvedBy} reviewNote={doc.reviewNote} canDecide={can(user, "brd.approve")} action={decideBrandBrief.bind(null, id, doc.id)} approveLabel="Approve brief" />
          {(doc.status === "APPROVED" || doc.status === "CLIENT_SIGNED_OFF") && (
            <section className="card col">
              <h2>Client sign-off</h2>
              {ws.signoff ? <p className="small" style={{ margin: 0 }}>Signed off by {ws.signoff.signedByName} on {ws.signoff.signedOn}. UI/UX design and test cases are open.</p>
                : can(user, "signoff.record") ? <SignoffForm owner={p.clientSignoffOwner} action={signoffBrandBrief.bind(null, id, doc.id)} />
                : <p className="small muted" style={{ margin: 0 }}>Waiting for the BA to record the client&apos;s sign-off.</p>}
            </section>
          )}
        </aside>
      </div>
    </>
  );
}
