import Link from "next/link";
import { AiRun } from "@/components/ai-run";
import { PendingButton } from "@/components/pending-button";
import { Chip, Empty, one, type SP } from "@/components/ui";
import { AutoRefresh } from "@/components/auto-refresh";
import { Elapsed } from "@/components/elapsed";
import { RunLog } from "@/components/run-progress";
import type { RunLogLine } from "@/lib/types";
import { generateLayerCode, linkGit, pushLayerCode, regenerateCodeFile, restoreCodeFile, saveCodeFile, removeGitMcp, saveGitMcp, testGit, testGitMcp, unlinkGit } from "@/app/actions";
import { RepoAuth, type AuthStatus } from "./repo-auth";
import { PathPicker, type PickFile } from "@/components/path-picker";
import { lineDiff, withContext } from "@/lib/diff";
import { load } from "@/lib/api";
import { fmtDay } from "@/lib/format";

interface GitStatus {
  linked: boolean; provider?: string; repoUrl?: string; repoName?: string | null; defaultBranch?: string; hasToken?: boolean; tokenHint?: string | null; verifiedAt?: string | null; canPush?: boolean;
  mcp?: { name: string | null; url: string; hasToken: boolean; tokenHint: string | null; info: { server: string; version: string; tools: { name: string; description: string }[]; testedAt: string } | null } | null;
}
interface CodeRun { id: string; status: "RUNNING" | "DONE" | "FAILED"; stage: string; log: RunLogLine[]; bundleId: string | null; layer: string | null; error: string | null; model: string | null; startedAt: string; finishedAt: string | null }
const STAGES = [["COLLECTING", "Collect the BRD, FSD, architecture and stack"], ["WRITING", "Model writes the scaffold"], ["CHECKING", "Check and clean the files"], ["DONE", "Save as a version, ready to download"]] as const;
interface CodeList {
  stackKey: string | null; hasArchitecture: boolean; engine: { provider: string };
  bundles: { id: string; version: number; summary: string; model: string; createdAt: string; pushedBranch: string | null; pushedUrl: string | null; prUrl: string | null; fileCount: number }[];
}
interface LayerRepo { provider: string; repoUrl: string; repoName: string | null; defaultBranch: string; branch: string; hasToken: boolean; tokenHint: string | null; authMode?: "TOKEN" | "OAUTH" | "APP"; verifiedAt: string | null; canPush: boolean }
interface Layer {
  key: string; label: string; technologies: string[]; running: boolean; repo: LayerRepo | null;
  latest: { id: string; version: number; fileCount: number; createdAt: string; model: string; summary: string } | null;
  versions: { id: string; version: number; fileCount: number; createdAt: string; pushedBranch: string | null }[];
}
interface Detail { id: string; version: number; summary: string; info: { notes?: string[]; runSteps?: string[]; skipped?: string[]; edited?: Record<string, { how: string }> }; pushedBranch: string | null; pushedUrl: string | null; prUrl: string | null; files: { path: string; size: number }[] }

const PROVIDER = { GITHUB: "GitHub", GITLAB: "GitLab", AZURE: "Azure DevOps", OTHER: "Other host" } as Record<string, string>;

/** Git link, optional MCP server, code generation and the generated versions: the Tech Architect's "Git and code" page. */
export async function CodeTab({ projectId, base, searchParams, architect, canPush = false, canCode = false }: { projectId: string; base: string; searchParams: SP; architect: boolean; canPush?: boolean; canCode?: boolean }) {
  const [git, code, run, layers, authStatus] = await Promise.all([load<GitStatus>(`/projects/${projectId}/git`), load<CodeList>(`/projects/${projectId}/code`), load<CodeRun>(`/projects/${projectId}/code/run`), load<Layer[]>(`/projects/${projectId}/code/layers`), load<AuthStatus>("/git/auth/status")]);
  const sp = await searchParams;
  const layerKey = one(sp.layer);
  const layer = (layers ?? []).find((l) => l.key === layerKey) ?? null;
  const bundleId = layer ? (one(sp.bundle) ?? layer.latest?.id) : undefined;
  const filePath = one(sp.file);
  const detail = bundleId ? await load<Detail>(`/projects/${projectId}/code/${bundleId}`).catch(() => null) : null;
  const fileView = detail && filePath ? await load<{ path: string; content: string }>(`/projects/${projectId}/code/${detail.id}/file?path=${encodeURIComponent(filePath)}`).catch(() => null) : null;
  interface Review { repo: string; provider: string; branch: string; defaultBranch: string; branchExists: boolean; head: string; counts: { new: number; modified: number; unchanged: number }; files: PickFile[]; note?: string }
  interface PushRow { id: string; status: string; commitSha: string | null; commitUrl: string | null; message: string; fileCount: number; branch: string; error: string | null; createdAt: string }
  let review: Review | null = null;
  let reviewError: string | null = null;
  if (layer?.repo && detail && canPush && one(sp.review) === "1") {
    try { review = await load<Review>(`/projects/${projectId}/code/layers/${encodeURIComponent(layer.key)}/changes?bundleId=${detail.id}`); } catch (e) { reviewError = e instanceof Error ? e.message : "Could not read the repository."; }
  }
  interface DiffRes { path: string; branch: string; branchExists: boolean; status: string; old: string | null; next: string }
  const diffPath = one(sp.diff);
  let diffRes: DiffRes | null = null;
  let diffError: string | null = null;
  if (layer?.repo && detail && canPush && diffPath) {
    try { diffRes = await load<DiffRes>(`/projects/${projectId}/code/layers/${encodeURIComponent(layer.key)}/diff?bundleId=${detail.id}&path=${encodeURIComponent(diffPath)}`); } catch (e) { diffError = e instanceof Error ? e.message : "Could not read the file from the repository."; }
  }
  const pushes = layer ? ((await load<PushRow[]>(`/projects/${projectId}/code/layers/${encodeURIComponent(layer.key)}/pushes`).catch(() => null)) ?? []) : [];
  const here = `${base}?tab=code${layer ? `&layer=${encodeURIComponent(layer.key)}` : ""}`;
  const running = run?.status === "RUNNING";
  const recentRun = run && (running || !run.finishedAt || Date.now() - new Date(run.finishedAt).getTime() < 6 * 3600_000);
  const ready = !!code?.stackKey && !!code?.hasArchitecture && !running;
  const stageAt = Math.max(0, STAGES.findIndex(([k]) => k === run?.stage));

  return (
    <>
      {recentRun && run && (
        <section id="progress" className="card col" style={{ gap: 12 }} aria-live="polite">
          {running && <AutoRefresh />}
          <div className="between" style={{ gap: 10, flexWrap: "wrap" }}>
            <h2 style={{ margin: 0 }}>{running ? <><span className="spin" aria-hidden /> Krama is writing the code</> : run.status === "DONE" ? "Code generation finished" : "Code generation did not finish"}</h2>
            <span className="small muted">{running ? <>Elapsed <b><Elapsed since={run.startedAt} /></b></> : <>Took {Math.max(1, Math.round((new Date(run.finishedAt ?? run.startedAt).getTime() - new Date(run.startedAt).getTime()) / 1000))} s</>}{run.model ? ` · ${run.model}` : ""}</span>
          </div>
          {running && (
            <>
              <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(((stageAt + 0.5) / STAGES.length) * 100)} style={{ height: 8, borderRadius: 999, background: "var(--surface-2)", overflow: "hidden", border: "1px solid var(--line)" }}>
                <div style={{ width: `${Math.round(((stageAt + 0.5) / STAGES.length) * 100)}%`, height: "100%", background: "var(--blue)", transition: "width .6s" }} />
              </div>
              <ol className="steps" style={{ listStyle: "none", margin: 0, padding: 0 }}>
                {STAGES.map(([k, label], i) => (
                  <li key={k} className={`step${i === stageAt ? " on" : ""}${i < stageAt ? " done" : ""}`}><span className="num">{i < stageAt ? "✓" : i + 1}</span><span>{i === stageAt ? <b>{label}…</b> : label}</span></li>
                ))}
              </ol>
              <p className="tiny muted" style={{ margin: 0 }}>The model call is the long step, so the bar moves between steps rather than line by line. This page updates by itself every few seconds.</p>
            </>
          )}
          {run.status === "DONE" && run.bundleId && (
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <a className="btn primary" href={`/api/download?path=${encodeURIComponent(`/projects/${projectId}/code/${run.bundleId}/download`)}`}>Download the code (.zip)</a>
              <Link className="btn" href={`${base}?tab=code&layer=${encodeURIComponent(run.layer ?? "all")}&bundle=${run.bundleId}#workspace`}>View the files</Link>
            </div>
          )}
          {run.status === "FAILED" && <div className="notice warn small">{run.error ?? "The run stopped."}</div>}
          <details open={running}><summary className="small" style={{ cursor: "pointer" }}>Progress log</summary><div style={{ marginTop: 8 }}><RunLog log={run.log} /></div></details>
        </section>
      )}

      <section className="card col" style={{ gap: 12 }} id="layers">
        <h2>Generate code by stack</h2>
        <p className="small muted" style={{ margin: 0 }}>
          Code is written one development layer at a time, from the approved architecture, the FSD, the guardrails and the blueprints, using the technologies you selected for that layer. Generate, review and map a repository for each layer on its own. Each generation is a starting point to review, not a finished application.
        </p>
        {!ready && !running && (
          <div className="notice warn small">
            {!code?.stackKey && <>Choose the tech stack first (<Link href={`${base}?tab=stack`}>Tech stack tab</Link>). </>}
            {code?.stackKey && !code?.hasArchitecture && <>Draft the architecture first (<Link href={`${base}?tab=architecture`}>Architecture tab</Link>): the code follows it. </>}
          </div>
        )}
        {running && <div className="notice info small">A code generation is running. Its progress is shown above; start the next layer when it finishes.</div>}
        {!canCode && <span className="small muted">Only the Tech Architect and Developers generate code.</span>}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(290px, 1fr))", gap: 12 }}>
          {(layers ?? []).map((l) => (
            <div key={l.key} className="card col" style={{ gap: 8, borderColor: l.key === layer?.key ? "var(--blue)" : undefined }}>
              <div className="between" style={{ gap: 6 }}>
                <b>{l.label}</b>
                {l.running ? <Chip tone="info">Generating…</Chip> : l.latest ? <Chip tone="ok">v{l.latest.version} · {l.latest.fileCount} files</Chip> : <Chip tone="grey">Not generated</Chip>}
              </div>
              <span className="small">{l.technologies.length ? l.technologies.join(", ") : <span className="muted">No technology chosen</span>}</span>
              <span className="tiny muted">{l.repo ? <>Repository: {l.repo.repoName ?? l.repo.repoUrl} · branch <code>{l.repo.branch}</code></> : "No repository mapped"}</span>
              <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "flex-start" }}>
                {canCode && (
                  <AiRun projectId={projectId} task="codegen" label={l.latest ? "Regenerate" : "Generate code"} primary={!l.latest} action={generateLayerCode.bind(null, projectId, l.key)} disabled={!ready}
                    title={ready ? undefined : "Choose the stack and draft the architecture first"}
                    feedback={{ label: l.latest ? "What should change in the new version?" : "Anything Krama should include? (optional)", placeholder: "e.g. add Redis caching for the rate table; use Flyway for migrations" }} />
                )}
                <Link className={`btn${l.key === layer?.key ? " primary" : ""}`} href={`${base}?tab=code&layer=${encodeURIComponent(l.key)}#workspace`}>{l.latest ? "Open code" : "Open"}</Link>
              </div>
            </div>
          ))}
        </div>
      </section>

      {layer && (
        <section className="card col" style={{ gap: 12 }} id="workspace">
          <div className="between" style={{ gap: 8, flexWrap: "wrap" }}>
            <h2 style={{ margin: 0 }}>{layer.label} <span className="small muted">· {layer.technologies.join(", ")}</span></h2>
            <Link className="btn sm" href={`${base}?tab=code#layers`}>Close</Link>
          </div>

          {!layer.versions.length ? <Empty>No code generated for this layer yet. Use Generate code above.</Empty> : (
            <>
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                {layer.versions.map((b) => <Link key={b.id} className={`btn sm${b.id === detail?.id ? " primary" : ""}`} href={`${here}&bundle=${b.id}#workspace`}>v{b.version} · {b.fileCount} files{b.pushedBranch ? " · pushed" : ""}</Link>)}
              </div>
              {detail && (
                <div className="col" style={{ gap: 10 }}>
                  <p style={{ margin: 0 }}>{detail.summary}</p>
                  <span className="tiny muted">{(() => { const b = code?.bundles.find((x) => x.id === detail.id); return b ? `Written by ${b.model} on ${fmtDay(b.createdAt)}` : ""; })()}</span>
                  {detail.info.skipped && detail.info.skipped.length > 0 && <div className="notice warn small"><b>Left out for safety:</b> {detail.info.skipped.join("; ")}</div>}
                  {detail.info.runSteps && detail.info.runSteps.length > 0 && <details className="small"><summary style={{ cursor: "pointer" }}>How to run it</summary><ol style={{ margin: "6px 0 0", paddingLeft: 20 }}>{detail.info.runSteps.map((s, i) => <li key={i}>{s}</li>)}</ol></details>}
                  {detail.info.notes && detail.info.notes.length > 0 && <details className="small"><summary style={{ cursor: "pointer" }}>Notes from Krama</summary><ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{detail.info.notes.map((s, i) => <li key={i}>{s}</li>)}</ul></details>}
                  <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                    <a className="btn sm" href={`/api/download?path=${encodeURIComponent(`/projects/${projectId}/code/${detail.id}/download`)}`}>Download .zip</a>
                  </div>

                  <div className="grid2" style={{ alignItems: "start", gridTemplateColumns: "minmax(240px,1fr) minmax(0,2fr)" }} id="viewer">
                    <div style={{ maxHeight: 520, overflow: "auto", border: "1px solid var(--line)", borderRadius: 8, padding: 8 }} aria-label="Folders and files">
                      <FileTree nodes={buildTree(detail.files)} here={`${here}&bundle=${detail.id}`} open={filePath ?? ""} selected={filePath ?? ""} depth={0} />
                    </div>
                    <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 8, maxHeight: 520, overflow: "auto", background: "var(--surface-2)" }}>
                      {fileView ? (() => {
                        const mark = detail.info.edited?.[fileView.path];
                        const editing = one(sp.edit) === "1" && canPush;
                        const lines = fileView.content.split("\n");
                        return (
                          <>
                            <div className="between" style={{ marginBottom: 6, gap: 8, flexWrap: "wrap" }}>
                              <span className="tiny muted" style={{ fontFamily: "monospace" }}>{fileView.path}{mark ? ` · ${mark.how === "edited" ? "edited by a developer" : "regenerated"}, not the original text` : ""}</span>
                              {!editing && canPush && <span className="row" style={{ gap: 6 }}>
                                <Link className="btn sm" scroll={false} href={`${here}&bundle=${detail.id}&file=${encodeURIComponent(fileView.path)}&edit=1#viewer`}>Edit</Link>
                                {mark && <form action={restoreCodeFile.bind(null, projectId, layer.key, detail.id)}><input type="hidden" name="path" value={fileView.path} /><PendingButton className="btn sm" pendingText="Restoring…">Restore generated</PendingButton></form>}
                              </span>}
                            </div>
                            {editing ? (
                              <form action={saveCodeFile.bind(null, projectId, layer.key, detail.id)} className="col" style={{ gap: 8 }}>
                                <input type="hidden" name="path" value={fileView.path} />
                                <textarea name="content" className="input" rows={Math.min(34, Math.max(12, lines.length + 1))} defaultValue={fileView.content} spellCheck={false} style={{ fontFamily: "monospace", fontSize: 12, whiteSpace: "pre", overflow: "auto" }} />
                                <div className="row" style={{ gap: 8 }}>
                                  <PendingButton className="btn primary" pendingText="Saving…">Save file</PendingButton>
                                  <Link className="btn" scroll={false} href={`${here}&bundle=${detail.id}&file=${encodeURIComponent(fileView.path)}#viewer`}>Cancel</Link>
                                </div>
                                <p className="tiny muted" style={{ margin: 0 }}>Saved in this code version only. It reaches the repository when you commit and push.</p>
                              </form>
                            ) : (
                              <pre style={{ margin: 0, fontSize: 12, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{lines.map((ln, i) => <div key={i} style={{ display: "flex", gap: 10 }}><span style={{ minWidth: 34, textAlign: "right", color: "var(--muted)", userSelect: "none" }}>{i + 1}</span><span style={{ flex: 1 }}>{ln || " "}</span></div>)}</pre>
                            )}
                            {!editing && canCode && (
                              <div style={{ marginTop: 10 }}>
                                <AiRun projectId={projectId} task="codegen" label="Regenerate this file with AI" primary={false} dialogKey="regen-file" action={regenerateCodeFile.bind(null, projectId, layer.key, detail.id, fileView.path)} feedback={{ label: "What should change in this file", placeholder: "For example: add input validation for the email field and return the error codes from the API specification", required: true }} />
                              </div>
                            )}
                          </>
                        );
                      })() : <span className="small muted">Choose a file in the tree to read its code.</span>}
                    </div>
                  </div>
                </div>
              )}
            </>
          )}

          <div className="col" style={{ gap: 8, borderTop: "1px solid var(--line)", paddingTop: 12 }} id="push">
            <h3 style={{ margin: 0 }}>Commit and push</h3>
            {diffPath && (
              <div id="diff" className="col" style={{ gap: 6, border: "1px solid var(--line)", borderRadius: 8, padding: 8 }}>
                <div className="between"><b className="small" style={{ fontFamily: "monospace" }}>{diffPath}</b><span className="tiny muted">{diffRes ? (diffRes.old === null ? `new file on ${diffRes.branch}` : `changes against ${diffRes.branch}${diffRes.branchExists ? "" : " (not created yet)"}`) : ""}</span></div>
                {diffError && <div className="notice warn small">{diffError}</div>}
                {diffRes && (
                  <div style={{ maxHeight: 420, overflow: "auto", background: "var(--surface-2)", borderRadius: 6 }}>
                    <table style={{ borderCollapse: "collapse", width: "100%", fontFamily: "monospace", fontSize: 12 }}>
                      <tbody>
                        {withContext(lineDiff(diffRes.old, diffRes.next)).map((l, i) => "gap" in l ? (
                          <tr key={i}><td colSpan={3} className="tiny muted" style={{ textAlign: "center", padding: "2px 0" }}>… {l.gap} unchanged line{l.gap === 1 ? "" : "s"} …</td></tr>
                        ) : (
                          <tr key={i} style={{ background: l.kind === "add" ? "rgba(10,122,75,.14)" : l.kind === "del" ? "rgba(200,40,40,.14)" : undefined }}>
                            <td style={{ width: 36, textAlign: "right", color: "var(--muted)", padding: "0 6px", userSelect: "none" }}>{l.oldNo ?? ""}</td>
                            <td style={{ width: 36, textAlign: "right", color: "var(--muted)", padding: "0 6px", userSelect: "none" }}>{l.newNo ?? ""}</td>
                            <td style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", padding: "0 6px" }}>{l.kind === "add" ? "+ " : l.kind === "del" ? "- " : "  "}{l.text}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
            {!layer.repo ? <p className="small muted" style={{ margin: 0 }}>Map this layer&apos;s repository below first.</p>
              : !detail ? <p className="small muted" style={{ margin: 0 }}>Generate this layer&apos;s code first.</p>
              : !canPush ? <p className="small muted" style={{ margin: 0 }}>Only the Tech Architect and Developers commit and push.</p>
              : !review ? (
                <div className="col" style={{ gap: 8 }}>
                  <p className="small muted" style={{ margin: 0 }}>Compare version {detail.version} with <code>{layer.repo.branch}</code> in {layer.repo.repoName ?? layer.repo.repoUrl}, choose the files to commit, then push. The working branch is made from {layer.repo.defaultBranch} if it does not exist yet.</p>
                  {reviewError && <div className="notice warn small">{reviewError}</div>}
                  <div><Link className="btn primary" href={`${here}&bundle=${detail.id}&review=1#push`}>Review changes</Link></div>
                </div>
              ) : (
                <form action={pushLayerCode.bind(null, projectId, layer.key, detail.id)} className="col" style={{ gap: 10 }}>
                  <input type="hidden" name="expectedHead" value={review.head} />
                  <p className="small" style={{ margin: 0 }}>
                    {review.repo} · branch <code>{review.branch}</code> {review.branchExists ? "(exists)" : `(new, made from ${review.defaultBranch})`}: <b>{review.counts.new}</b> new, <b>{review.counts.modified}</b> modified, <span className="muted">{review.counts.unchanged} unchanged</span>.
                  </p>
                  {review.note && <div className="notice warn small">{review.note}</div>}
                  <PathPicker files={review.files} diffBase={`${here}&bundle=${detail.id}&review=1`} />
                  <div className="col" style={{ gap: 4 }}>
                    <label className="row small" style={{ gap: 6 }}><input type="checkbox" name="onMoved" value="merge" defaultChecked /> If new commits arrived on the branch since this review, merge my changes with them automatically</label>
                    <label className="row small" style={{ gap: 6 }}>When the same lines were changed on both sides
                      <select name="conflictPolicy" className="input" defaultValue="stop" style={{ width: "auto" }}>
                        <option value="stop">stop and list the files</option>
                        <option value="ours">keep Krama&apos;s lines</option>
                        <option value="theirs">keep the repository&apos;s lines (skip the file)</option>
                      </select>
                    </label>
                  </div>
                  <label className="f">Commit message<textarea name="message" className="input" rows={2} required minLength={3} defaultValue={`Krama: ${layer.label} code v${detail.version}`} /></label>
                  <div className="row" style={{ gap: 8 }}>
                    <PendingButton className="btn primary" pendingText="Committing and pushing…">Commit and push to {review.branch}</PendingButton>
                    <Link className="btn" href={`${here}&bundle=${detail.id}#push`}>Cancel</Link>
                  </div>
                </form>
              )}
            {pushes.length > 0 && (
              <details open>
                <summary className="small" style={{ cursor: "pointer" }}><b>Push history</b></summary>
                <ul className="small" style={{ margin: "6px 0 0", paddingLeft: 0, listStyle: "none" }}>
                  {pushes.map((x) => (
                    <li key={x.id} style={{ padding: "6px 0", borderTop: "1px solid var(--line)" }}>
                      <Chip tone={x.status === "PUSHED" ? "ok" : "block"}>{x.status === "PUSHED" ? "pushed" : "failed"}</Chip>{" "}
                      {x.commitUrl ? <a href={x.commitUrl} target="_blank" rel="noreferrer">{(x.commitSha ?? "").slice(0, 7)}</a> : null} {x.message} <span className="muted">· {x.fileCount} file{x.fileCount === 1 ? "" : "s"} · {x.branch} · {fmtDay(x.createdAt)}</span>
                      {x.error && <div className="tiny" style={{ color: "var(--danger)" }}>{x.error}</div>}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>

          <div className="col" style={{ gap: 8, borderTop: "1px solid var(--line)", paddingTop: 12 }} id="repo">
            <h3 style={{ margin: 0 }}>Repository for {layer.label}</h3>
            <p className="small muted" style={{ margin: 0 }}>Each layer has its own repository and working branch. Krama commits and pushes this layer there, never to the main or default branch; changes reach it through a pull request.</p>
            {canCode ? (
              <RepoAuth projectId={projectId} layerKey={layer.key} layerLabel={layer.label} repo={layer.repo} status={authStatus} here={here} selected={(["oauth", "app", "token"] as const).find((m) => m === one(sp.auth)) ?? (layer.repo?.authMode ? (layer.repo.authMode.toLowerCase() as "oauth" | "app" | "token") : "oauth")} />
            ) : layer.repo ? (
              <dl className="kv small">
                <dt>Repository</dt><dd><a href={layer.repo.repoUrl} target="_blank" rel="noreferrer">{layer.repo.repoName ?? layer.repo.repoUrl}</a></dd>
                <dt>Working branch</dt><dd><code>{layer.repo.branch}</code></dd>
              </dl>
            ) : <Empty>No repository mapped yet. The Tech Architect or a Developer maps it.</Empty>}
          </div>
        </section>
      )}

      <details className="card" style={{ padding: "8px 12px" }} open={!!git?.linked && !layers?.some((l) => l.repo)}>
        <summary style={{ cursor: "pointer" }}><b>Project-wide repository and MCP server</b> <span className="small muted">· optional default for the whole project</span></summary>
        <div className="col" style={{ gap: 12, marginTop: 10 }}>
      <section className="card col" style={{ gap: 10 }}>
        <div className="between" style={{ flexWrap: "wrap", gap: 8 }}>
          <h2>Git repository</h2>
          {git?.linked && <span className="row" style={{ gap: 6 }}>
            <Chip tone="info">{PROVIDER[git.provider ?? "OTHER"]}</Chip>
            {git.verifiedAt ? <Chip tone={git.canPush ? "ok" : "warn"}>{git.canPush ? "can push" : "read only"}</Chip> : <Chip tone="grey">not checked</Chip>}
          </span>}
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          Where this project&apos;s code lives. The access token is checked, stored encrypted and never shown again. Krama pushes only to a <b>new branch</b> with a draft pull request, never to the main branch. Pushing from Krama works for GitHub; for other hosts, download the zip and push it yourself.
        </p>
        {git?.linked && (
          <dl className="kv small">
            <dt>Repository</dt><dd><a href={git.repoUrl} target="_blank" rel="noreferrer">{git.repoName ?? git.repoUrl}</a></dd>
            <dt>Default branch</dt><dd>{git.defaultBranch}</dd>
            <dt>Token</dt><dd>{git.hasToken ? `saved, ends ${git.tokenHint}` : "none (public repositories can still be read)"}</dd>
            {git.verifiedAt && <><dt>Last checked</dt><dd>{fmtDay(git.verifiedAt)}</dd></>}
          </dl>
        )}
        {architect ? (
          <>
            <form action={linkGit.bind(null, projectId)} className="col" style={{ gap: 8 }}>
              <div className="grid2" style={{ gap: 8 }}>
                <label className="f">Repository link<input name="repoUrl" type="url" required className="input" defaultValue={git?.repoUrl ?? ""} placeholder="https://github.com/idealake/project-name" /></label>
                <label className="f">Default branch (optional, read from the repository)<input name="branch" className="input" defaultValue={git?.defaultBranch ?? ""} placeholder="main" /></label>
              </div>
              <label className="f">Access token {git?.hasToken ? "(leave empty to keep the saved one)" : "(needed to push or read a private repository)"}
                <input name="token" type="password" autoComplete="off" className="input" placeholder="GitHub: fine-grained token with Contents and Pull requests: read and write" />
              </label>
              <div className="row" style={{ gap: 8 }}><PendingButton className="btn sm primary" pendingText="Checking…">{git?.linked ? "Save and check" : "Link repository"}</PendingButton></div>
            </form>
            {git?.linked && (
              <div className="row" style={{ gap: 8 }}>
                <form action={testGit.bind(null, projectId)}><PendingButton className="btn sm" pendingText="Checking…">Test connection</PendingButton></form>
                <form action={unlinkGit.bind(null, projectId)}><button className="btn sm danger">Remove link and token</button></form>
              </div>
            )}
          </>
        ) : !git?.linked && <Empty>No repository linked yet. The Tech Architect links it.</Empty>}
      </section>

      {git?.linked && (
        <section className="card col" style={{ gap: 10 }}>
          <h2>Project MCP server <span className="tiny muted">(optional)</span></h2>
          <p className="small muted" style={{ margin: 0 }}>
            An MCP server for this project&apos;s repository or tooling (for example a GitHub MCP server). Krama connects, reads what the server is and which tools it offers, and keeps the token encrypted. Today this records and checks the connection; the AI code review will use these tools in the next round.
          </p>
          {git.mcp && (
            <div className="col" style={{ gap: 6 }}>
              <dl className="kv small">
                <dt>Server</dt><dd>{git.mcp.name} · {git.mcp.url}</dd>
                <dt>Token</dt><dd>{git.mcp.hasToken ? `saved, ends ${git.mcp.tokenHint}` : "none"}</dd>
                <dt>Checked</dt><dd>{git.mcp.info ? <>{git.mcp.info.server}{git.mcp.info.version ? ` ${git.mcp.info.version}` : ""} · {git.mcp.info.tools.length} tools · {fmtDay(git.mcp.info.testedAt)}</> : "not checked yet"}</dd>
              </dl>
              {git.mcp.info && git.mcp.info.tools.length > 0 && (
                <details className="small"><summary style={{ cursor: "pointer" }}>Tools this server offers</summary>
                  <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{git.mcp.info.tools.map((t) => <li key={t.name}><code>{t.name}</code>{t.description ? ` — ${t.description}` : ""}</li>)}</ul>
                </details>
              )}
            </div>
          )}
          {architect && (
            <>
              <form action={saveGitMcp.bind(null, projectId)} className="col" style={{ gap: 8 }}>
                <div className="grid2" style={{ gap: 8 }}>
                  <label className="f">Name<input name="name" className="input" defaultValue={git.mcp?.name ?? ""} placeholder="Project GitHub MCP" /></label>
                  <label className="f">Server address (https, public)<input name="url" type="url" required className="input" defaultValue={git.mcp?.url ?? ""} placeholder="https://mcp.example.com/mcp" /></label>
                </div>
                <label className="f">Access token {git.mcp?.hasToken ? "(leave empty to keep the saved one)" : "(if the server needs one)"}<input name="token" type="password" autoComplete="off" className="input" /></label>
                <div><PendingButton className="btn sm primary" pendingText="Connecting…">{git.mcp ? "Save and check" : "Add MCP server"}</PendingButton></div>
              </form>
              {git.mcp && (
                <div className="row" style={{ gap: 8 }}>
                  <form action={testGitMcp.bind(null, projectId)}><PendingButton className="btn sm" pendingText="Connecting…">Test connection</PendingButton></form>
                  <form action={removeGitMcp.bind(null, projectId)}><button className="btn sm danger">Remove</button></form>
                </div>
              )}
            </>
          )}
        </section>
      )}

        </div>
      </details>

    </>
  );
}

interface TreeNode { name: string; path: string; children?: TreeNode[]; size?: number }
/** Folders and files from the flat list of paths. */
function buildTree(files: { path: string; size: number }[]): TreeNode[] {
  const root: TreeNode = { name: "", path: "", children: [] };
  for (const f of files) {
    const parts = f.path.split("/").filter(Boolean);
    let cur = root;
    parts.forEach((part, i) => {
      const last = i === parts.length - 1;
      const path = parts.slice(0, i + 1).join("/");
      let n = cur.children!.find((c) => c.name === part && !!c.children === !last);
      if (!n) { n = last ? { name: part, path, size: f.size } : { name: part, path, children: [] }; cur.children!.push(n); }
      cur = n;
    });
  }
  const sort = (list: TreeNode[]) => { list.sort((a, b) => Number(!!b.children) - Number(!!a.children) || a.name.localeCompare(b.name)); list.forEach((n) => n.children && sort(n.children)); };
  sort(root.children!);
  return root.children!;
}

/** The folder tree: folders open and close, a file opens in the viewer. The folder holding the chosen file stays open. */
function FileTree({ nodes, here, open, selected, depth }: { nodes: TreeNode[]; here: string; open: string; selected: string; depth: number }) {
  return (
    <ul style={{ listStyle: "none", margin: 0, paddingLeft: depth ? 14 : 0 }}>
      {nodes.map((n) => n.children ? (
        <li key={n.path}>
          <details open={depth === 0 || open.startsWith(`${n.path}/`)}>
            <summary className="small" style={{ cursor: "pointer", fontFamily: "monospace" }}>{n.name}/</summary>
            <FileTree nodes={n.children} here={here} open={open} selected={selected} depth={depth + 1} />
          </details>
        </li>
      ) : (
        <li key={n.path}>
          <Link className="small" scroll={false} style={{ fontFamily: "monospace", fontWeight: n.path === selected ? 700 : 400, background: n.path === selected ? "var(--surface-2)" : undefined, overflowWrap: "anywhere" }} href={`${here}&file=${encodeURIComponent(n.path)}#viewer`}>{n.name}</Link>
        </li>
      ))}
    </ul>
  );
}
