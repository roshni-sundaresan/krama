import Link from "next/link";
import { CHAT_ACTION_LABELS } from "@krama/shared";
import { createMemory, pauseFromChat, stopDraft } from "@/app/actions";
import { ChatComposer, ChatMessages, type ChatMessage as Message } from "@/components/chat-panel";
import { AutoRefresh } from "@/components/nav";
import { MemoryFields } from "@/components/memory-form";
import { PendingButton } from "@/components/pending-button";
import { RunLog } from "@/components/run-progress";
import { Chip, Empty, Flash, NotFound, PageHead, type SP, type Tone } from "@/components/ui";
import { loadSummary } from "@/components/workflow-steps";
import { load } from "@/lib/api";
import { can, requireUser } from "@/lib/session";
import type { AiEngine, Workspace } from "@/lib/types";

interface Memory { id: string; scope: "ORG" | "PROJECT"; text: string; capabilities: string[]; active: boolean }

const STATE: Record<string, [string, Tone]> = {
  GENERATING: ["Working", "info"], PAUSED: ["Paused", "warn"], FAILED: ["Failed or stopped", "block"], COMPLETE: ["Completed", "ok"], NOT_STARTED: ["Not started", "grey"],
};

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
          <ChatMessages projectId={id} back={`${back}#chat-end`} messages={messages} canEditOrg={!!mem?.canEditOrg} />
          <ChatComposer projectId={id} back={`${back}#chat-end`} page="chat" engine={engine} />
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
              <ul className="small bul" style={{ margin: 0, paddingLeft: 18 }}>{pending.map(({ a, m, i }) => <li key={`${m.id}-${i}`}><a href="#chat-end">{CHAT_ACTION_LABELS[a.type]}</a>{a.text ? `: ${a.text.slice(0, 80)}${a.text.length > 80 ? "…" : ""}` : ""}</li>)}</ul>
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
