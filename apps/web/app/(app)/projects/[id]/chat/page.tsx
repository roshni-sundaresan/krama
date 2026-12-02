import Link from "next/link";
import { AI_CAPABILITY_LABELS, CHAT_ACTION_LABELS, type AiCapability, type ChatAction } from "@krama/shared";
import { chatAct, createMemory, pauseFromChat, sendChat, stopDraft } from "@/app/actions";
import { AutoRefresh } from "@/components/nav";
import { MemoryFields } from "@/components/memory-form";
import { PendingButton } from "@/components/pending-button";
import { RunLog } from "@/components/run-progress";
import { Chip, Empty, Flash, NotFound, PageHead, type SP, type Tone } from "@/components/ui";
import { loadSummary } from "@/components/workflow-steps";
import { load } from "@/lib/api";
import { can, requireUser } from "@/lib/session";
import type { AiEngine, Workspace } from "@/lib/types";

interface Message { id: string; role: "user" | "assistant"; content: string; createdAt: string; meta: { actions?: ChatAction[]; model?: string; provider?: string; error?: boolean } }
interface Memory { id: string; scope: "ORG" | "PROJECT"; text: string; capabilities: string[]; active: boolean }

const STATE: Record<string, [string, Tone]> = {
  GENERATING: ["Working", "info"], PAUSED: ["Paused", "warn"], FAILED: ["Failed or stopped", "block"], COMPLETE: ["Completed", "ok"], NOT_STARTED: ["Not started", "grey"],
};
const time = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Krama chat for one project: conversation, proposed actions to approve, execution monitor and Krama memory. */
export default async function ChatPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const user = await requireUser();
  const [thread, summary, ws, mem] = await Promise.all([
    load<{ messages: Message[]; engine: AiEngine }>(`/projects/${id}/chat`),
    loadSummary(id),
    load<Workspace>(`/projects/${id}/brd`).catch(() => null),
    load<{ items: Memory[]; canEditOrg: boolean }>(`/memory?projectId=${id}`).catch(() => null),
  ]);
  if (!thread || !summary) return <NotFound />;
  const { messages, engine } = thread;
  const run = ws?.run ?? null;
  const running = summary.brdState === "GENERATING";
  const editor = can(user, "brd.draft");
  const back = `/projects/${id}/chat`;
  const memories = (mem?.items ?? []).filter((m) => m.active);
  const pending = messages.flatMap((m) => (m.meta.actions ?? []).map((a, i) => ({ m, a, i }))).filter((x) => x.a.status === "PROPOSED");
  const [stateLabel, stateTone] = STATE[summary.brdState] ?? [summary.brdState, "grey"];
  const ai = engine.provider !== "rules";

  return (
    <>
      <PageHead eyebrow={`${summary.project.name} · Krama`} title="Krama chat">
        <Link className="btn" href="/memory">Krama memory</Link>
        <Link className="btn" href={`/projects/${id}/brd`}>BRD</Link>
      </PageHead>
      {running && <AutoRefresh every={4000} />}
      <Flash searchParams={searchParams} />

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 340px", gap: 20, alignItems: "start" }} className="docgrid">
        <section className="card col" style={{ gap: 12, padding: 0 }}>
          <div className="between" style={{ padding: "14px 20px 0" }}>
            <h2 style={{ margin: 0 }}>Conversation</h2>
            <span className="tiny muted">{ai ? `${engine.providerLabel} · ${engine.model} · key ••••${engine.hint}` : "No AI key: only “remember:” works"}</span>
          </div>
          <ol className="col" style={{ listStyle: "none", margin: 0, padding: "0 20px", gap: 12, maxHeight: "62vh", overflow: "auto" }} aria-live="polite">
            {messages.length === 0 && (
              <li><Empty>Ask about the project, give instructions for the BRD, FSD or test cases, or teach Krama a standard: “remember: always follow the Idealake BRD template”.</Empty></li>
            )}
            {messages.map((m) => (
              <li key={m.id} className="col" style={{ gap: 6, alignItems: m.role === "user" ? "flex-end" : "flex-start" }}>
                <div style={{ maxWidth: "85%", padding: "10px 14px", borderRadius: 12, whiteSpace: "pre-wrap", background: m.role === "user" ? "var(--blue)" : "var(--surface-2)", color: m.role === "user" ? "var(--on-primary)" : undefined, border: m.role === "user" ? undefined : "1px solid var(--line)" }} className="small">
                  {m.content}
                </div>
                <span className="tiny muted">{m.role === "user" ? "You" : "Krama"} · {time(m.createdAt)}{m.meta.model ? ` · ${m.meta.model}` : ""}</span>
                {(m.meta.actions ?? []).map((a, i) => (
                  <div key={i} className="card col" style={{ gap: 6, padding: 12, maxWidth: "85%", borderColor: a.status === "PROPOSED" ? "var(--ai-border)" : undefined }}>
                    <span className="small"><b>{CHAT_ACTION_LABELS[a.type]}</b>{a.status !== "PROPOSED" && <> <Chip tone={a.status === "DONE" ? "ok" : "grey"}>{a.status === "DONE" ? "Done" : "Rejected"}</Chip></>}</span>
                    {a.text && <span className="small" style={{ whiteSpace: "pre-wrap" }}>{a.text}</span>}
                    {a.type === "remember" && a.capabilities && a.capabilities.length > 0 && <span className="tiny muted">For: {a.capabilities.map((c) => AI_CAPABILITY_LABELS[c as AiCapability]?.split(" (")[0] ?? c).join(", ")}</span>}
                    {a.result && <span className="tiny muted">{a.result}</span>}
                    {a.status === "PROPOSED" && (
                      <form action={chatAct.bind(null, id, m.id, i, "APPROVE")} className="row" style={{ gap: 8, alignItems: "center" }}>
                        {a.type === "remember" && (
                          <select name="scope" className="input" defaultValue={a.scope ?? "PROJECT"} style={{ width: "auto" }} aria-label="Save for">
                            <option value="PROJECT">This project</option>
                            {mem?.canEditOrg && <option value="ORG">All projects (organisation)</option>}
                          </select>
                        )}
                        <PendingButton className="btn sm primary" pendingText="Working…">{a.type === "regenerate_brd" || a.type === "regenerate_fsd" || a.type === "resume" ? "Approve (uses tokens)" : "Approve"}</PendingButton>
                        <button className="btn sm" formAction={chatAct.bind(null, id, m.id, i, "REJECT")}>Reject</button>
                      </form>
                    )}
                  </div>
                ))}
              </li>
            ))}
            <li id="end" />
          </ol>
          <form action={sendChat.bind(null, id)} className="col" style={{ gap: 8, padding: "12px 20px 16px", borderTop: "1px solid var(--line)" }}>
            <label className="sr-only" htmlFor="message">Message</label>
            <textarea id="message" name="message" className="input" rows={3} required maxLength={8000} placeholder="Ask Krama, give an instruction, or start with “remember:” to save a standing instruction" />
            <div className="between" style={{ gap: 8, flexWrap: "wrap" }}>
              <label className="row tiny" style={{ gap: 6 }}>
                <input type="checkbox" name="consent" defaultChecked={ai} disabled={!ai} /> {ai ? `Use my tokens (${engine.providerLabel}, ${engine.model}); each message is a few thousand tokens` : "Add an AI key on your profile to chat"}
              </label>
              <PendingButton pendingText="Krama is thinking…">Send</PendingButton>
            </div>
          </form>
        </section>

        <aside className="col" style={{ gap: 16 }}>
          <section className="card col" style={{ gap: 8 }}>
            <div className="between"><h2 style={{ margin: 0, fontSize: 16 }}>Execution monitor</h2><Chip tone={stateTone}>{stateLabel}</Chip></div>
            <p className="small" style={{ margin: 0 }}>
              BRD {summary.brd ? `v${summary.brd.version}` : "not generated"}{summary.brd?.outdated ? " (outdated)" : ""} · FSD {summary.fsd ? `v${summary.fsd.version}` : "not generated"}{summary.fsd?.outdated ? " (outdated)" : ""}
            </p>
            {running && run && <p className="small muted" style={{ margin: 0 }}><span className="spin" aria-hidden /> {run.stage.toLowerCase().replace(/_/g, " ")}…</p>}
            {run?.log && run.log.length > 0 && <div style={{ maxHeight: 180, overflow: "auto" }}><RunLog log={run.log.slice(-5)} /></div>}
            {editor && (
              <div className="row" style={{ gap: 6 }}>
                {running && <form action={pauseFromChat.bind(null, id)}><PendingButton className="btn sm" pendingText="Pausing…">Pause</PendingButton></form>}
                {(running || summary.brdState === "PAUSED") && <form action={stopDraft.bind(null, id, back)}><PendingButton className="btn sm" pendingText="Stopping…">Stop</PendingButton></form>}
                {(summary.brdState === "PAUSED" || summary.brdState === "FAILED") && <Link className="btn sm primary" href={`/projects/${id}/brd?ai=brd`}>{summary.brdState === "PAUSED" ? "Resume" : "Retry"}</Link>}
                <Link className="btn sm" href={`/projects/${id}/brd`}>Open BRD</Link>
              </div>
            )}
          </section>

          <section className="card col" style={{ gap: 8 }}>
            <div className="between"><h2 style={{ margin: 0, fontSize: 16 }}>Waiting for your approval</h2><Chip tone={pending.length ? "warn" : "grey"}>{pending.length}</Chip></div>
            {pending.length === 0 ? <p className="small muted" style={{ margin: 0 }}>Nothing to approve. Actions Krama proposes in the chat appear here.</p> : (
              <ul className="small bul" style={{ margin: 0, paddingLeft: 18 }}>{pending.map(({ a, m, i }) => <li key={`${m.id}-${i}`}><a href="#end">{CHAT_ACTION_LABELS[a.type]}</a>{a.text ? `: ${a.text.slice(0, 80)}${a.text.length > 80 ? "…" : ""}` : ""}</li>)}</ul>
            )}
          </section>

          <section className="card col" style={{ gap: 8 }}>
            <div className="between"><h2 style={{ margin: 0, fontSize: 16 }}>Krama memory in use</h2><Link className="tiny" href="/memory">Manage</Link></div>
            {memories.length === 0 ? <p className="small muted" style={{ margin: 0 }}>No standing instructions yet.</p> : (
              <ul className="col small" style={{ listStyle: "none", margin: 0, padding: 0, gap: 6 }}>
                {memories.map((m) => <li key={m.id}><Chip tone={m.scope === "ORG" ? "info" : "grey"}>{m.scope === "ORG" ? "All projects" : "Project"}</Chip> {m.text}</li>)}
              </ul>
            )}
            <details>
              <summary className="small" style={{ cursor: "pointer" }}>Add an instruction</summary>
              <form action={createMemory.bind(null, back)} className="col" style={{ gap: 8, marginTop: 8 }}>
                <input type="hidden" name="projectId" value={id} />
                <select name="scope" className="input" defaultValue="PROJECT" aria-label="Save for">
                  <option value="PROJECT">This project</option>
                  {mem?.canEditOrg && <option value="ORG">All projects (organisation)</option>}
                </select>
                <MemoryFields />
                <PendingButton className="btn sm primary">Save to memory</PendingButton>
              </form>
            </details>
          </section>
        </aside>
      </div>
    </>
  );
}
