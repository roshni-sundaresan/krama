import Link from "next/link";
import { AiRun } from "@/components/ai-run";
import { PageTabs } from "@/components/page-tabs";
import { WorkflowSteps } from "@/components/workflow-steps";
import { PendingButton } from "@/components/pending-button";
import { Fragment } from "react";
import { ActionsMenu } from "@/components/menu";
import { BRAND_FLOW_LABELS, DOC_TAGS, DOC_TAG_LABELS, DOMAIN_LABELS, ENTITY_LABELS, INTAKE_DOCS, pagesInScope, PROJECT_TYPE_LABELS, type DocTag } from "@krama/shared";
import { addIntakeNote, confirmMasking, excludeSource, removeSource, replaceSource, importIdhi, startDraft, tagSource, updateIntake, updateIntakeNote, uploadSource } from "@/app/actions";
import { IntakeForm } from "@/components/intake-form";
import { Chip, Empty, Flash, LEVEL_LABEL, NotFound, PageHead, one, type SP } from "@/components/ui";
import { api, load } from "@/lib/api";
import { fmtDay } from "@/lib/format";
import { can, requireUser } from "@/lib/session";
import type { Project, Readiness, Source } from "@/lib/types";

export default async function IntakePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const sp = await searchParams;
  const openId = one(sp.tag) ?? one(sp.note) ?? one(sp.replace) ?? one(sp.view);
  const openKind = one(sp.tag) ? "tag" : one(sp.note) ? "note" : one(sp.replace) ? "replace" : "view";
  const user = await requireUser();
  const p = await load<Project>(`/projects/${id}`);
  if (!p) return <NotFound />;
  const edit = can(user, "intake.edit");
  const [sources, readiness, meetings, brd] = await Promise.all([
    api<Source[]>(`/projects/${id}/sources`),
    api<Readiness>(`/projects/${id}/readiness`),
    edit ? api<{ id: string; title: string; date: string }[]>(`/integrations/idhi/meetings`).catch(() => []) : Promise.resolve([]),
    api<{ document: { status: string; version: number } | null }>(`/projects/${id}/brd`),
  ]);
  const imported = new Set(sources.map((s) => s.externalRef).filter(Boolean));
  const openMeetings = meetings.filter((m) => !imported.has(m.id));
  const failing = readiness.rules.filter((r) => !r.passed && r.level !== "WARN");
  const advice = readiness.rules.filter((r) => !r.passed && r.level === "WARN");
  const scope = pagesInScope(p);
  const docsFor = INTAKE_DOCS[p.projectType ?? "STANDARD"];
  const uploadedTags = new Set(sources.map((s) => s.docType));
  // The next step after intake depends on the project type.
  const next = scope.includes("brd")
    ? null
    : scope.includes("brand-brief") ? { href: `/projects/${id}/brand-brief`, label: "Open brand brief" }
    : scope.includes("design") ? { href: `/projects/${id}/design`, label: "Open UI/UX design" }
    : scope.includes("stack") ? { href: `/projects/${id}/stack`, label: "Open tech stack" }
    : { href: `/projects/${id}/test-cases`, label: "Open test cases" };
  const team = (role: string) => p.members.filter((m) => m.user.roles.includes(role as never)).map((m) => m.user.name).join(", ") || "Not assigned";

  const view = one(sp.edit) === "1" || one(sp.view) === "form" ? "form" : one(sp.view) === "readiness" ? "readiness" : "inputs";
  return (
    <>
      <PageHead eyebrow={`${p.name} · Requirements`} title="Intake pack">
        <Chip tone={readiness.ready ? "ok" : "warn"}>{readiness.ready ? `Ready${next ? "" : " for BRD drafting"}${advice.length ? ` · ${advice.length} suggestion${advice.length === 1 ? "" : "s"}` : ""}` : `Readiness: ${failing.length} item${failing.length === 1 ? "" : "s"} needed`}</Chip>
        {next && <Link href={next.href} className="btn primary">{next.label}</Link>}
        {!next && can(user, "brd.draft") &&
          (brd.document ? (
            <>
              <Link href={`/projects/${id}/brd`} className="btn">Open BRD v{brd.document.version}</Link>
              {["DRAFT", "CHANGES_REQUESTED"].includes(brd.document.status) ? (
                <AiRun projectId={id} task="brd" label="Regenerate BRD + FSD" action={startDraft.bind(null, id)} back={`/projects/${id}/intake`} searchParams={searchParams} disabled={!readiness.ready} title={readiness.ready ? "Writes new BRD and FSD versions from the updated intake pack; earlier versions stay in the history" : "Clear the readiness items first"} />
              ) : (
                <span className="small muted" title="A BRD in review or approved is not regenerated">BRD v{brd.document.version} is {brd.document.status.toLowerCase().replace(/_/g, " ")}</span>
              )}
            </>
          ) : (
            <AiRun projectId={id} task="brd" label="Generate BRD + FSD" action={startDraft.bind(null, id)} back={`/projects/${id}/intake`} searchParams={searchParams} disabled={!readiness.ready} title={readiness.ready ? undefined : "Clear the readiness items first"} />
          ))}
      </PageHead>
      <Flash searchParams={searchParams} />
      {scope.includes("brd") && <WorkflowSteps projectId={id} active="intake" />}

      <PageTabs base={`/projects/${id}/intake`} active={view} tabs={[
        { key: "inputs", label: `Inputs (${sources.length})` },
        { key: "form", label: "Project form" },
        { key: "readiness", label: "Readiness", count: failing.length, hideZero: true },
      ]} />

      {view === "form" && (
        <section className="card col" style={{ gap: 14, maxWidth: 900 }}>
          <h2>Project intake form</h2>
          <dl className="kv">
            <dt>Engagement</dt><dd>{PROJECT_TYPE_LABELS[p.projectType ?? "STANDARD"]}{p.projectType === "BRAND_REFRESH" && p.brandFlow ? ` · ${BRAND_FLOW_LABELS[p.brandFlow]}` : ""}</dd>
            <dt>Project code</dt><dd>{p.code}</dd>
            <dt>Client</dt><dd>{p.clientName}</dd>
            <dt>Domain</dt><dd>{DOMAIN_LABELS[p.domain]}{p.entityType ? ` · ${ENTITY_LABELS[p.entityType]}` : ""} · {p.domainConfirmed ? "confirmed by Tech Architect" : "Tech Architect confirms at stack selection"}</dd>
            <dt>New or existing</dt><dd>{p.existingProduction ? "Changes an existing client production system" : "New project"}</dd>
            <dt>Platforms</dt><dd>{p.platforms.join(", ")}</dd>
            <dt>SOW reference</dt><dd>{p.sowReference ?? "—"}</dd>
            <dt>Client sign-off owner</dt><dd>{p.clientSignoffOwner ?? "—"}</dd>
            <dt>BA / BA Lead</dt><dd>{team("BA")} / {team("BALead")}</dd>
            <dt>Regulations</dt><dd>{p.regulations ?? "—"}</dd>
            <dt>Known integrations</dt><dd>{p.integrations ?? "—"}</dd>
            <dt>Flags</dt><dd>{[p.government && "Government", p.accessibilityRequired && "Accessibility"].filter(Boolean).join(", ") || "None"}</dd>
          </dl>
          {edit && (
            <details open={one(sp.edit) === "1"}>
              <summary className="btn primary" style={{ listStyle: "none", display: "inline-flex" }}>Edit project details</summary>
              <div style={{ marginTop: 14 }}><IntakeForm action={updateIntake.bind(null, id)} values={p} submit="Save project details" lockCode lockType={(p.documents?.length ?? 0) > 0} /></div>
            </details>
          )}
        </section>
      )}

      {view === "readiness" && (
        <section className="card col" style={{ maxWidth: 900 }}>
          <div className="between"><h2>Readiness check</h2><span className="tiny muted">2 required · 4 recommended</span></div>
          <table className="t">
            <tbody>
              {readiness.rules.map((r) => (
                <tr key={r.id}>
                  <td className="small"><b>{r.id}</b> {r.title}<div className="tiny muted">{LEVEL_LABEL[r.level]}</div></td>
                  <td style={{ textAlign: "right" }}><Chip tone={r.passed ? "ok" : r.level === "NON_WAIVABLE" ? "block" : r.level === "WARN" ? "grey" : "warn"}>{r.passed ? "Pass" : r.note}</Chip></td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="tiny muted" style={{ margin: 0 }}>Personal data is masked in Krama before any AI step. Only the masked copy is sent to AI.</p>
          <div className="col" style={{ gap: 6, borderTop: "1px solid var(--line)", paddingTop: 10 }}>
            <span className="small"><b>Documents to upload</b> <span className="tiny muted">for a {PROJECT_TYPE_LABELS[p.projectType ?? "STANDARD"].toLowerCase()} · upload whatever the client has</span></span>
            {docsFor.map((d) => {
              const has = uploadedTags.has(d.tag) || (d.tag === "MOM" && sources.some((s) => s.kind === "IDHI_MEETING"));
              return (
                <div key={d.tag} className="row small" style={{ gap: 8, alignItems: "flex-start", flexWrap: "nowrap" }}>
                  <span aria-hidden style={{ color: has ? "var(--success)" : "var(--muted)", fontWeight: 700, width: 14 }}>{has ? "✓" : "○"}</span>
                  <span className="col" style={{ gap: 0, minWidth: 0 }}>{d.label}<span className="tiny muted">{d.why} · tag as “{DOC_TAG_LABELS[d.tag as DocTag]}”</span></span>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {view === "inputs" && edit && (
        <details className="card" id="add-note" open={one(sp.note) === "1"}>
          <summary style={{ cursor: "pointer" }}><b>Add requirements or notes</b> <span className="small muted">— used like an uploaded document; personal data is masked</span></summary>
          <div className="col" style={{ gap: 10, marginTop: 10 }}>
          <p className="small muted" style={{ margin: 0 }}>Type extra requirements, corrections, client answers or decisions that are not in the uploaded files. Then regenerate the BRD and FSD: the new versions use them, and earlier versions stay in the history.</p>
          <form action={addIntakeNote.bind(null, id)} className="col" style={{ gap: 8 }}>
            <label className="f">Title<input name="title" className="input" required minLength={3} maxLength={200} placeholder="For example: Additional requirements from the 2 Dec client call" /></label>
            <label className="f">Requirements or notes<textarea name="text" className="input" rows={6} required minLength={10} placeholder={"One requirement per line works best, for example:\n- Customers can save an application as a draft and resume within 30 days.\n- Loans above ₹10 lakh need Credit Manager approval."} /></label>
            <button className="btn primary" style={{ alignSelf: "flex-start" }}>Add to intake pack</button>
          </form>
          </div>
        </details>
      )}

      {view === "inputs" && (
      <section className="card flush" id="inputs">
        <div className="between" style={{ padding: "16px 20px" }}>
          <h2>Inputs</h2>
          {edit && (
            <div className="row">
              {openMeetings.length > 0 && (
                <form action={importIdhi.bind(null, id)} className="row" style={{ gap: 6 }}>
                  <label className="sr-only" htmlFor="meetingId">iDhi meeting</label>
                  <select id="meetingId" name="meetingId" className="input" style={{ width: 260 }}>
                    {openMeetings.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
                  </select>
                  <button className="btn">Import from iDhi</button>
                </form>
              )}
              <form action={uploadSource.bind(null, id)} className="row" style={{ gap: 6 }}>
                <label className="sr-only" htmlFor="file">File</label>
                <input id="file" type="file" name="file" required multiple className="small" accept=".pdf,.docx,.xlsx,.pptx,.txt,.md,.wsdl,.xsd,.json,.yaml,.yml,.zip" />
                <PendingButton className="btn" pendingText="Uploading and scanning…">Upload files</PendingButton>
              </form>
            </div>
          )}
        </div>
        {sources.length === 0 ? (
          <div style={{ padding: "0 20px 20px" }}><Empty>No inputs yet. Upload the SOW and at least one MOM or client document.</Empty></div>
        ) : (
          <table className="t">
            <thead><tr><th>File</th><th>Format</th><th>Type</th><th>Version / date</th><th>Provided by</th><th>Personal data</th><th>Status</th><th /></tr></thead>
            <tbody>
              {sources.map((s) => {
                const tagged = Boolean(s.docType && s.version && s.docDate && s.provider);
                const pii = s.piiFindings.reduce((n, f) => n + f.count, 0);
                const needsMask = s.personalData && !s.maskingConfirmedAt;
                const open = openId === s.id ? openKind : null;
                return (
                  <Fragment key={s.id}>
                    <tr>
                      <td>
                        <span style={{ fontWeight: 600, textDecoration: s.excludedAt ? "line-through" : undefined }}>{s.title}</span>
                        <div className="tiny muted">{s.kind === "IDHI_MEETING" ? "iDhi meeting" : s.kind === "NOTE" ? "Typed note" : "Upload"} · added {fmtDay(s.createdAt)}{s.excludedAt ? " · left out of drafting" : ""}</div>
                        {s.injectionFlags.length > 0 && <div className="tiny" style={{ color: "var(--danger)" }}>Instruction-like text found; Krama treats it as data only.</div>}
                      </td>
                      <td className="small">{s.kind === "NOTE" ? "Text" : s.kind === "IDHI_MEETING" ? "Transcript" : (s.title.includes(".") ? s.title.split(".").pop()!.toUpperCase() : "File")}{s.sizeBytes ? <div className="tiny muted">{s.sizeBytes > 1048576 ? `${(s.sizeBytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(s.sizeBytes / 1024))} KB`}</div> : null}</td>
                      <td>{s.docType ? DOC_TAG_LABELS[s.docType as DocTag] : <Chip tone="warn">Not tagged</Chip>}</td>
                      <td className="small">{s.version ? `v${s.version}` : "—"}{s.docDate ? ` · ${s.docDate}` : ""}</td>
                      <td className="small">{s.provider ?? "—"}</td>
                      <td className="small">
                        {s.personalData ? (s.maskingConfirmedAt ? "Yes, masked" : "Yes, review masking") : "No"}
                        {pii > 0 && <div className="tiny muted">{s.piiFindings.map((f) => `${f.type} ${f.count}`).join(", ")} masked</div>}
                      </td>
                      <td>{s.excludedAt ? <Chip tone="grey">Left out</Chip> : !tagged ? <Chip tone="warn">Tag document</Chip> : needsMask ? <Chip tone="block">Confirm masking</Chip> : <Chip tone="ok">Read</Chip>}</td>
                      <td style={{ textAlign: "right" }}>
                        <ActionsMenu label={`Actions for ${s.title}`}>
                          {edit && s.kind === "NOTE" && <Link className="menu-item" role="menuitem" href={`/projects/${id}/intake?note=${s.id}#inputs`}>Edit note</Link>}
                          {edit && <Link className="menu-item" role="menuitem" href={`/projects/${id}/intake?tag=${s.id}`}>{tagged ? "Edit tags" : "Tag document"}</Link>}
                          <Link className="menu-item" role="menuitem" href={`/projects/${id}/intake?view=${s.id}`}>{needsMask ? "Review masked copy" : "View masked copy"}</Link>
                          {s.kind === "UPLOAD" && s.sizeBytes ? <a className="menu-item" role="menuitem" href={`/api/download?path=${encodeURIComponent(`/projects/${id}/sources/${s.id}/file`)}`}>Download original</a> : null}
                          {edit && needsMask && (
                            <>
                              <div className="menu-sep" />
                              <form action={confirmMasking.bind(null, id, s.id)}><button className="menu-item" role="menuitem">Confirm masking</button></form>
                            </>
                          )}
                          {edit && s.kind === "UPLOAD" && <Link className="menu-item" role="menuitem" href={`/projects/${id}/intake?replace=${s.id}#inputs`}>Replace with a newer file</Link>}
                          {edit && (
                            <>
                              <div className="menu-sep" />
                              <form action={removeSource.bind(null, id, s.id)}><button className="menu-item" role="menuitem">Remove</button></form>
                              <form action={excludeSource.bind(null, id, s.id, !s.excludedAt)}><button className="menu-item" role="menuitem">{s.excludedAt ? "Include in drafting again" : "Leave out of drafting"}</button></form>
                            </>
                          )}
                        </ActionsMenu>
                      </td>
                    </tr>
                    {open && (
                      <tr>
                        <td colSpan={8} style={{ background: "var(--surface-2)" }}>
                          {open === "replace" && edit ? (
                            <form action={replaceSource.bind(null, id, s.id)} className="row" style={{ gap: 8, alignItems: "flex-end" }}>
                              <label className="f" style={{ minWidth: 320 }}>Newer file for “{s.title}” (keeps its tags, version goes up)
                                <input type="file" name="file" required className="small" accept=".pdf,.docx,.xlsx,.pptx,.txt,.md,.wsdl,.xsd,.json,.yaml,.yml,.zip" />
                              </label>
                              <PendingButton pendingText="Uploading…">Replace file</PendingButton>
                              <Link className="btn" href={`/projects/${id}/intake#inputs`}>Cancel</Link>
                            </form>
                          ) : open === "note" && edit && s.kind === "NOTE" ? (
                            <form action={updateIntakeNote.bind(null, id, s.id)} className="col" style={{ gap: 8 }}>
                              <label className="f">Title<input name="title" className="input" required minLength={3} maxLength={200} defaultValue={s.title} /></label>
                              <label className="f">Requirements or notes<textarea name="text" className="input" rows={8} required minLength={10} defaultValue={s.noteText ?? ""} /></label>
                              <div className="row" style={{ gap: 8 }}>
                                <button className="btn primary">Save note</button>
                                <Link className="btn" href={`/projects/${id}/intake#inputs`}>Cancel</Link>
                              </div>
                            </form>
                          ) : open === "tag" && edit ? (
                            <form action={tagSource.bind(null, id, s.id)} className="row" style={{ gap: 8, alignItems: "flex-end" }}>
                              <label className="f" style={{ minWidth: 200 }}>Document type
                                <select name="docType" className="input" defaultValue={s.docType ?? ""} required>
                                  <option value="" disabled>Choose</option>
                                  {DOC_TAGS.map((t) => <option key={t} value={t}>{DOC_TAG_LABELS[t]}</option>)}
                                </select>
                              </label>
                              <label className="f" style={{ width: 110 }}>Version<input name="version" className="input" required defaultValue={s.version ?? ""} /></label>
                              <label className="f" style={{ width: 170 }}>Date<input name="docDate" type="date" className="input" required defaultValue={s.docDate ?? ""} /></label>
                              <label className="f" style={{ minWidth: 180 }}>Provided by<input name="provider" className="input" required defaultValue={s.provider ?? ""} /></label>
                              <label className="row small" style={{ gap: 6, paddingBottom: 10 }}><input type="checkbox" name="personalData" defaultChecked={s.personalData || pii > 0} /> Contains personal data</label>
                              <button className="btn primary">Save tags</button>
                              <Link className="btn" href={`/projects/${id}/intake`}>Cancel</Link>
                            </form>
                          ) : (
                            <div className="col" style={{ gap: 8 }}>
                              <span className="small"><b>Masked copy</b> · this is the only text Krama sends to AI</span>
                              <div className="code" style={{ maxHeight: 220, overflow: "auto" }}>{s.maskedText.slice(0, 3000)}</div>
                              <div className="row">
                                {edit && needsMask && <form action={confirmMasking.bind(null, id, s.id)}><button className="btn sm primary">I have checked the masked copy</button></form>}
                                <Link className="btn sm" href={`/projects/${id}/intake`}>Close</Link>
                              </div>
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      )}
    </>
  );
}
