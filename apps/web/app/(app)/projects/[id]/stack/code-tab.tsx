import Link from "next/link";
import { AiRun } from "@/components/ai-run";
import { PendingButton } from "@/components/pending-button";
import { Chip, Empty, one, type SP } from "@/components/ui";
import { AutoRefresh } from "@/components/auto-refresh";
import { Elapsed } from "@/components/elapsed";
import { RunLog } from "@/components/run-progress";
import type { RunLogLine } from "@/lib/types";
import { generateCode, linkGit, pushCode, removeGitMcp, saveGitMcp, testGit, testGitMcp, unlinkGit } from "@/app/actions";
import { load } from "@/lib/api";
import { fmtDay } from "@/lib/format";

interface GitStatus {
  linked: boolean; provider?: string; repoUrl?: string; repoName?: string | null; defaultBranch?: string; hasToken?: boolean; tokenHint?: string | null; verifiedAt?: string | null; canPush?: boolean;
  mcp?: { name: string | null; url: string; hasToken: boolean; tokenHint: string | null; info: { server: string; version: string; tools: { name: string; description: string }[]; testedAt: string } | null } | null;
}
interface CodeRun { id: string; status: "RUNNING" | "DONE" | "FAILED"; stage: string; log: RunLogLine[]; bundleId: string | null; error: string | null; model: string | null; startedAt: string; finishedAt: string | null }
const STAGES = [["COLLECTING", "Collect the BRD, FSD, architecture and stack"], ["WRITING", "Model writes the scaffold"], ["CHECKING", "Check and clean the files"], ["DONE", "Save as a version, ready to download"]] as const;
interface CodeList {
  stackKey: string | null; hasArchitecture: boolean; engine: { provider: string };
  bundles: { id: string; version: number; summary: string; model: string; createdAt: string; pushedBranch: string | null; pushedUrl: string | null; prUrl: string | null; fileCount: number }[];
}
interface Detail { id: string; version: number; summary: string; info: { notes?: string[]; runSteps?: string[]; skipped?: string[] }; pushedBranch: string | null; pushedUrl: string | null; prUrl: string | null; files: { path: string; size: number }[] }

const PROVIDER = { GITHUB: "GitHub", GITLAB: "GitLab", AZURE: "Azure DevOps", OTHER: "Other host" } as Record<string, string>;

/** Git link, optional MCP server, code generation and the generated versions: the Tech Architect's "Git and code" page. */
export async function CodeTab({ projectId, base, searchParams, architect }: { projectId: string; base: string; searchParams: SP; architect: boolean }) {
  const [git, code, run] = await Promise.all([load<GitStatus>(`/projects/${projectId}/git`), load<CodeList>(`/projects/${projectId}/code`), load<CodeRun>(`/projects/${projectId}/code/run`)]);
  const sp = await searchParams;
  const bundleId = one(sp.bundle) ?? code?.bundles[0]?.id;
  const filePath = one(sp.file);
  const detail = bundleId ? await load<Detail>(`/projects/${projectId}/code/${bundleId}`).catch(() => null) : null;
  const fileView = detail && filePath ? await load<{ path: string; content: string }>(`/projects/${projectId}/code/${detail.id}/file?path=${encodeURIComponent(filePath)}`).catch(() => null) : null;
  const here = `${base}?tab=code`;
  const running = run?.status === "RUNNING";
  const recentRun = run && (running || !run.finishedAt || Date.now() - new Date(run.finishedAt).getTime() < 6 * 3600_000);
  const ready = !!code?.stackKey && !!code?.hasArchitecture && !running;
  const stageAt = Math.max(0, STAGES.findIndex(([k]) => k === run?.stage));

  return (
    <>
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
              <Link className="btn" href={`${here}&bundle=${run.bundleId}#versions`}>View the files</Link>
            </div>
          )}
          {run.status === "FAILED" && <div className="notice warn small">{run.error ?? "The run stopped."}</div>}
          <details open={running}><summary className="small" style={{ cursor: "pointer" }}>Progress log</summary><div style={{ marginTop: 8 }}><RunLog log={run.log} /></div></details>
        </section>
      )}

      <section className="card col" style={{ gap: 10 }}>
        <h2>Generate the code</h2>
        <p className="small muted" style={{ margin: 0 }}>
          Krama writes a starting scaffold (structure, configuration, a stub for each FSD function and screen, integration adapters with their fallbacks, tests, CI and a README) for the chosen stack, following the architecture and the approved guardrails pack. It is a starting point to review, not a finished application. Uses your own AI tokens; you confirm first.
        </p>
        {running && <div className="notice info small">A code generation is running. Its progress is shown above.</div>}
        {!ready && !running && (
          <div className="notice warn small">
            {!code?.stackKey && <>Choose the tech stack first (<Link href={`${base}?tab=stack`}>Tech stack tab</Link>). </>}
            {code?.stackKey && !code?.hasArchitecture && <>Draft the architecture first (<Link href={`${base}?tab=architecture`}>Architecture tab</Link>): the code follows it. </>}
          </div>
        )}
        {architect ? (
          <AiRun projectId={projectId} task="codegen" label={code?.bundles.length ? "Generate a new version" : "Generate the scaffold"} action={generateCode.bind(null, projectId)} back={here} searchParams={searchParams} dialogKey="code" disabled={!ready} title={ready ? undefined : "Choose the stack and draft the architecture first"} primary={!code?.bundles.length}
            feedback={{ label: code?.bundles.length ? "What should change in the new version?" : "Anything Krama should include? (optional)", placeholder: "e.g. add Redis caching for the rate table; use Flyway for migrations" }} />
        ) : <span className="small muted">Only the Tech Architect generates code.</span>}
      </section>

      <section className="card col" style={{ gap: 10 }} id="versions">
        <h2>Generated versions</h2>
        {!code?.bundles.length ? <Empty>No code generated yet.</Empty> : (
          <>
            <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
              {code.bundles.map((b) => <Link key={b.id} className={`btn sm${b.id === detail?.id ? " primary" : ""}`} href={`${here}&bundle=${b.id}#versions`}>v{b.version} · {b.fileCount} files{b.pushedBranch ? " · pushed" : ""}</Link>)}
            </div>
            {detail && (
              <div className="col" style={{ gap: 10 }}>
                <p style={{ margin: 0 }}>{detail.summary}</p>
                <span className="tiny muted">{(() => { const b = code.bundles.find((x) => x.id === detail.id); return b ? `Written by ${b.model} on ${fmtDay(b.createdAt)}` : ""; })()}</span>
                {detail.info.skipped && detail.info.skipped.length > 0 && <div className="notice warn small"><b>Left out for safety:</b> {detail.info.skipped.join("; ")}</div>}
                {detail.info.runSteps && detail.info.runSteps.length > 0 && <details className="small"><summary style={{ cursor: "pointer" }}>How to run it</summary><ol style={{ margin: "6px 0 0", paddingLeft: 20 }}>{detail.info.runSteps.map((s, i) => <li key={i}>{s}</li>)}</ol></details>}
                {detail.info.notes && detail.info.notes.length > 0 && <details className="small"><summary style={{ cursor: "pointer" }}>Notes from Krama</summary><ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{detail.info.notes.map((s, i) => <li key={i}>{s}</li>)}</ul></details>}

                <div className="row" style={{ gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
                  <a className="btn sm" href={`/api/download?path=${encodeURIComponent(`/projects/${projectId}/code/${detail.id}/download`)}`}>Download .zip</a>
                  {architect && (git?.linked && git.provider === "GITHUB" && git.canPush ? (
                    <form action={pushCode.bind(null, projectId, detail.id)} className="row" style={{ gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
                      <label className="f" style={{ minWidth: 220 }}>New branch name<input name="branch" className="input" placeholder={`krama/scaffold-v${detail.version}`} /></label>
                      <label className="row small" style={{ gap: 6 }}><input type="checkbox" name="openPr" defaultChecked />Open a draft pull request</label>
                      <PendingButton className="btn sm primary" pendingText="Pushing…">Push to {git.repoName}</PendingButton>
                    </form>
                  ) : <span className="tiny muted">{!git?.linked ? "Link a repository to push from Krama." : git.provider !== "GITHUB" ? "Pushing from Krama works for GitHub: download the zip and push it yourself." : "Test the connection: the token must have write access."}</span>)}
                </div>
                {detail.pushedBranch && <p className="small" style={{ margin: 0 }}>Pushed to branch <a href={detail.pushedUrl ?? "#"} target="_blank" rel="noreferrer">{detail.pushedBranch}</a>{detail.prUrl && <> · <a href={detail.prUrl} target="_blank" rel="noreferrer">draft pull request</a></>}</p>}

                <div className="grid2" style={{ alignItems: "start" }} id="viewer">
                  <div className="col" style={{ gap: 2, maxHeight: 460, overflow: "auto", border: "1px solid var(--line)", borderRadius: 8, padding: 8 }}>
                    {detail.files.map((f) => <Link key={f.path} className="small" style={{ fontFamily: "monospace", fontWeight: f.path === filePath ? 700 : 400, overflowWrap: "anywhere" }} href={`${here}&bundle=${detail.id}&file=${encodeURIComponent(f.path)}#viewer`}>{f.path}</Link>)}
                  </div>
                  <div style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 8, maxHeight: 460, overflow: "auto", background: "var(--surface-2)" }}>
                    {fileView ? <><div className="tiny muted" style={{ marginBottom: 6 }}>{fileView.path}</div><pre style={{ margin: 0, fontSize: 12, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{fileView.content}</pre></> : <span className="small muted">Choose a file to read it.</span>}
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}
