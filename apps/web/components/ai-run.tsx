import Link from "next/link";
import { load } from "@/lib/api";
import { type SP } from "@/components/ui";
import { PendingButton } from "@/components/pending-button";

interface Preview {
  task: string;
  label: string;
  engine: { provider: string; providerLabel: string; model: string | null; hint: string | null };
  estimate: { inputTokens: number; outputTokens: number; costUsd: number | null } | null;
  usage?: { project: { inputTokens: number; outputTokens: number; costUsd: number; runs: number }; orgThisMonth: { inputTokens: number; outputTokens: number; costUsd: number } };
  guardrails: { rules: number; blocking: number; blueprints: string[] };
}

/**
 * A Generate button for a model-backed step. It runs at once with the person's own key and chosen model (set on their
 * profile); the API logs the tokens used and the profile page shows the totals. Steps that take a change request show a
 * text box when the button is pressed.
 */
export async function AiRun({ projectId, task, label, action, primary = true, disabled, title, feedback, dialogKey, fields }: {
  projectId: string;
  task: "brd" | "fsd" | "audit" | "design" | "apispec" | "testcases" | "architecture" | "codegen";
  label: string;
  action: (fd: FormData) => Promise<void>;
  /** Kept so existing pages keep compiling; no longer used now that there is no confirmation window. */
  back?: string;
  searchParams?: SP;
  primary?: boolean;
  disabled?: boolean;
  title?: string;
  /** Adds a text box for the change request (BRD / FSD feedback). */
  feedback?: { label: string; placeholder: string; required?: boolean };
  /** Distinguishes two buttons for the same task on one page (for example Regenerate and Request changes). */
  dialogKey?: string;
  /** Extra form fields sent with the run (for example the approver dropdown). */
  fields?: React.ReactNode;
}) {
  const key = dialogKey ?? task;
  const box = (autoFocus = false) => feedback && (
    <label className="f">
      {feedback.label}
      <textarea name="feedback" className="input" rows={5} required={feedback.required} placeholder={feedback.placeholder} autoFocus={autoFocus} maxLength={2000000} />
    </label>
  );
  const p = await load<Preview>(`/projects/${projectId}/ai/preview?task=${task}`).catch(() => null);
  const cls = `btn${primary ? " primary" : ""}`;
  if (!p || p.engine.provider === "rules") {
    return (
      <form action={action} className={feedback || fields ? "col" : undefined} style={feedback || fields ? { gap: 8 } : undefined}>
        {fields}
        {box()}
        <PendingButton className={cls} pendingText="Generating…" disabled={disabled} title={title ?? "Uses Krama's placeholder rules; no tokens"} style={feedback || fields ? { alignSelf: "flex-start" } : undefined}>{label}</PendingButton>
      </form>
    );
  }
  if (!p.engine.model) {
    return (
      <span className="col" style={{ gap: 4 }}>
        <button className={cls} disabled aria-disabled title="No model set for this task">{label}</button>
        <span className="tiny" style={{ color: "var(--danger)" }}>No model is set for this task on your {p.engine.providerLabel} key. <Link href="/profile#ai-tasks">Choose a model on your profile</Link>.</span>
      </span>
    );
  }
  // Runs straight away. The person chose this provider, model and key on their profile; the token use is logged by the API
  // and shown on the profile page, so no confirmation window is needed. Progress shows on the page as before.
  const tip = title ?? `Uses your ${p.engine.providerLabel} key (${p.engine.model}). Token use is logged on your profile.`;
  if (feedback) {
    return (
      <details className="ai-feedback" open={!!feedback.required}>
        <summary className={cls} style={{ cursor: "pointer", listStyle: "none", display: "inline-block" }} title={tip}>{label}</summary>
        <form action={action} className="col" style={{ gap: 8, marginTop: 8 }}>
          <input type="hidden" name="confirmTokens" value="yes" />
          {fields}
          {box(true)}
          <PendingButton className={cls} pendingText="Generating… this can take a few minutes" disabled={disabled} style={{ alignSelf: "flex-start" }}>{label}</PendingButton>
        </form>
      </details>
    );
  }
  return (
    <form action={action} className={fields ? "col" : undefined} style={fields ? { gap: 8 } : undefined}>
      <input type="hidden" name="confirmTokens" value="yes" />
      {fields}
      <PendingButton className={cls} pendingText="Generating… this can take a few minutes" disabled={disabled} title={tip} style={fields ? { alignSelf: "flex-start" } : undefined}>{label}</PendingButton>
    </form>
  );
}
