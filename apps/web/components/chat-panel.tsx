import Link from "next/link";
import { AI_CAPABILITY_LABELS, CHAT_ACTION_LABELS, type AiCapability, type ChatAction, type ChatPage } from "@krama/shared";
import { chatAct, sendChat } from "@/app/actions";
import { ChatShell } from "@/components/chat-shell";
import { PendingButton } from "@/components/pending-button";
import { Chip, Empty } from "@/components/ui";
import { load } from "@/lib/api";
import type { AiEngine } from "@/lib/types";

export interface ChatMessage { id: string; role: "user" | "assistant"; content: string; createdAt: string; meta: { actions?: ChatAction[]; model?: string; provider?: string; error?: boolean } }

const time = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const TOKEN_ACTIONS = new Set(["regenerate_brd", "regenerate_fsd", "regenerate_design", "redraw_screen", "regenerate_apispec", "regenerate_testcases", "recommend_stack", "draft_architecture", "resume"]);

/** The conversation, with the actions Krama proposed and Approve / Reject for each. */
export function ChatMessages({ projectId, back, messages, canEditOrg, maxHeight = "62vh" }: { projectId: string; back: string; messages: ChatMessage[]; canEditOrg: boolean; maxHeight?: string }) {
  return (
    // Newest at the bottom, and the list opens scrolled to it (column-reverse keeps the scroll anchored there).
    <ol className="col" style={{ listStyle: "none", margin: 0, padding: "0 20px", gap: 12, maxHeight, overflow: "auto", flexDirection: "column-reverse" }} aria-live="polite">
      <li id="chat-end" />
      {messages.length === 0 && (
        <li><Empty>Ask about this document, give instructions or changes, or teach Krama a standard: “remember: always follow the Idealake template”.</Empty></li>
      )}
      {[...messages].reverse().map((m) => (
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
                <form action={chatAct.bind(null, projectId, back, m.id, i, "APPROVE")} className="row" style={{ gap: 8, alignItems: "center" }}>
                  {a.type === "remember" && (
                    <select name="scope" className="input" defaultValue={a.scope ?? "PROJECT"} style={{ width: "auto" }} aria-label="Save for">
                      <option value="PROJECT">This project</option>
                      {canEditOrg && <option value="ORG">All projects (organisation)</option>}
                    </select>
                  )}
                  <PendingButton className="btn sm primary" pendingText="Working… (this can take a few minutes)">{TOKEN_ACTIONS.has(a.type) ? "Approve (uses tokens)" : "Approve"}</PendingButton>
                  <button className="btn sm" formAction={chatAct.bind(null, projectId, back, m.id, i, "REJECT")}>Reject</button>
                </form>
              )}
            </div>
          ))}
        </li>
      ))}
    </ol>
  );
}

/** Message box: sends with token consent (the person's own key); “remember:” works without a key. */
export function ChatComposer({ projectId, back, page, engine, placeholder }: { projectId: string; back: string; page: ChatPage; engine: AiEngine; placeholder?: string }) {
  const ai = engine.provider !== "rules";
  return (
    <form action={sendChat.bind(null, projectId, back, page)} className="col" style={{ gap: 8, padding: "12px 20px 16px", borderTop: "1px solid var(--line)" }}>
      <label className="sr-only" htmlFor={`message-${page}`}>Message</label>
      <textarea id={`message-${page}`} name="message" className="input" rows={3} required maxLength={8000} placeholder={placeholder ?? "Ask Krama, give an instruction, or start with “remember:” to save a standing instruction"} />
      <div className="between" style={{ gap: 8, flexWrap: "wrap" }}>
        <label className="row tiny" style={{ gap: 6 }}>
          <input type="checkbox" name="consent" defaultChecked={ai} disabled={!ai} /> {ai ? `Use my tokens (${engine.providerLabel}, ${engine.model}); each message is a few thousand tokens` : "Add an AI key on your profile to chat (“remember:” works without one)"}
        </label>
        <PendingButton pendingText="Krama is thinking…">Send</PendingButton>
      </div>
    </form>
  );
}

const PAGE_HINT: Record<ChatPage, string> = {
  chat: "",
  brd: "Ask about this BRD, request changes (Krama proposes a regeneration for you to approve), or save a standard for future BRDs.",
  fsd: "Ask about this FSD, request changes to functions, screens or workflows, or save a standard for future FSDs.",
  design: "Ask about the UI/UX design brief, request changes, or save a design standard.",
  "api-spec": "Ask about the API specification, request changes, or save an API standard.",
  "test-cases": "Ask about the test cases, request more or different cases, or save a testing standard (for example negative and edge cases).",
  stack: "Tell Krama about constraints (hosting, scale, integrations, team skills) to save as inputs, or ask it to recommend a stack or draft the architecture.",
};

/**
 * Krama chat, in the section below each document page (BRD, FSD, UI/UX, API specification, test cases). One
 * conversation per project, aware of the page, so instructions and change requests are given where the work happens.
 */
export async function ChatPanel({ projectId, page, path }: { projectId: string; page: ChatPage; path: string }) {
  const [thread, mem] = await Promise.all([
    load<{ messages: ChatMessage[]; engine: AiEngine }>(`/projects/${projectId}/chat`).catch(() => null),
    load<{ canEditOrg: boolean }>(`/memory?projectId=${projectId}`).catch(() => null),
  ]);
  if (!thread) return null;
  const back = `${path}#krama-chat`;
  const pending = thread.messages.flatMap((m) => m.meta.actions ?? []).filter((a) => a.status === "PROPOSED").length;
  return (
    <ChatShell
      defaultOpen={pending > 0}
      summary={
        <span className="between" style={{ gap: 8, flexWrap: "wrap" }}>
          <span className="row" style={{ gap: 8 }}><b style={{ fontSize: 16 }}>Krama chat</b> {pending > 0 && <Chip tone="warn">{pending} to approve</Chip>}<span className="tiny muted">{thread.messages.length} message{thread.messages.length === 1 ? "" : "s"} · click to open</span></span>
          <span className="tiny muted">{thread.engine.provider !== "rules" ? `${thread.engine.providerLabel} · ${thread.engine.model}` : "No AI key"}</span>
        </span>
      }
    >
      <p className="tiny muted" style={{ margin: 0, padding: "0 20px" }}>{PAGE_HINT[page]} Nothing changes until you approve it; generated versions are always checked against the guardrails. <Link href="/memory">Memory</Link></p>
      <ChatMessages projectId={projectId} back={back} messages={thread.messages} canEditOrg={!!mem?.canEditOrg} maxHeight="420px" />
      <ChatComposer projectId={projectId} back={back} page={page} engine={thread.engine} />
    </ChatShell>
  );
}
