import Link from "next/link";
import { load } from "@/lib/api";
import { one, type SP } from "@/components/ui";
import { PendingButton } from "@/components/pending-button";

interface Preview {
  task: string;
  label: string;
  engine: { provider: string; providerLabel: string; model: string | null; hint: string | null };
  estimate: { inputTokens: number; outputTokens: number; costUsd: number | null } | null;
  usage?: { project: { inputTokens: number; outputTokens: number; costUsd: number; runs: number }; orgThisMonth: { inputTokens: number; outputTokens: number; costUsd: number } };
  guardrails: { rules: number; blocking: number; blueprints: string[] };
}

const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/**
 * A Generate button for a model-backed step. When the step would use the person's own API key, the first click
 * opens a confirmation (provider, model, estimated tokens and cost, guardrails applied) and nothing runs until
 * they agree to spend the tokens. With the placeholder rules it runs at once (no tokens).
 */
export async function AiRun({ projectId, task, label, action, back, searchParams, primary = true, disabled, title, feedback, dialogKey, fields }: {
  projectId: string;
  task: "brd" | "fsd" | "audit" | "design" | "apispec" | "testcases" | "architecture" | "codegen";
  label: string;
  action: (fd: FormData) => Promise<void>;
  /** Page path the confirmation opens on (may carry a query such as ?tab=…). */
  back: string;
  searchParams: SP;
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
  const sp = await searchParams;
  const open = one(sp.ai) === key;
  if (!open) {
    if (disabled) return <button className={cls} disabled aria-disabled title={title}>{label}</button>;
    return <Link className={cls} href={`${back}${back.includes("?") ? "&" : "?"}ai=${key}`} scroll={false} title={`Uses your ${p.engine.providerLabel} key; you confirm the token use first`}>{label}</Link>;
  }
  const e = p.estimate;
  return (
    <div role="dialog" aria-modal="true" aria-labelledby={`ai-${key}-title`} style={{ position: "fixed", inset: 0, background: "rgba(10,20,20,.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50, padding: 16 }}>
      <form action={action} className="card col" style={{ maxWidth: 520, width: "100%", gap: 12, textAlign: "left" }}>
        <input type="hidden" name="confirmTokens" value="yes" />
        {fields}
        {box(true)}
        <h2 id={`ai-${key}-title`} style={{ margin: 0 }}>Use your AI tokens?</h2>
        <p className="small" style={{ margin: 0 }}>
          <b>{p.label}</b> runs on <b>{p.engine.providerLabel}</b> · <code>{p.engine.model}</code> with your key ••••{p.engine.hint}. Tokens are billed to your {p.engine.providerLabel} account.
        </p>
        <dl className="kv small">
          <dt>Estimated use</dt>
          <dd>{e ? <>about {k(e.inputTokens)} input + {k(e.outputTokens)} output tokens{e.costUsd !== null ? <> · about <b>${e.costUsd.toFixed(2)}</b></> : " · price not known for this model"}</> : "—"}</dd>
          {p.usage && (
            <>
              <dt>Used so far</dt>
              <dd>
                This project: {k(p.usage.project.inputTokens + p.usage.project.outputTokens)} tokens in {p.usage.project.runs} run{p.usage.project.runs === 1 ? "" : "s"} (about ${p.usage.project.costUsd.toFixed(2)})<br />
                Everyone on Krama this month: {k(p.usage.orgThisMonth.inputTokens + p.usage.orgThisMonth.outputTokens)} tokens (about ${p.usage.orgThisMonth.costUsd.toFixed(2)})<br />
                <span className="tiny muted">From Krama&apos;s own log. Your remaining balance is only shown on your {p.engine.providerLabel} account.</span>
              </dd>
            </>
          )}
          <dt>Guardrails applied</dt>
          <dd>{p.guardrails.rules} rules ({p.guardrails.blocking} blocking or non-waivable){p.guardrails.blueprints.length ? ` · ${p.guardrails.blueprints.join(", ")}` : ""}</dd>
          <dt>Checked first</dt>
          <dd>Inputs and prerequisites are checked before the model is called; if anything is missing nothing is spent.</dd>
        </dl>
        <p className="tiny muted" style={{ margin: 0 }}>The estimate is rough (about 4 characters per token, list prices). Personal data is masked before it is sent. You can change the provider and model per task on your <Link href="/profile#ai-tasks">profile</Link>.</p>
        <div className="row" style={{ gap: 8, justifyContent: "flex-end" }}>
          <Link className="btn" href={back} scroll={false}>Cancel</Link>
          <PendingButton pendingText="Generating… this can take a few minutes">Use tokens and continue</PendingButton>
        </div>
      </form>
    </div>
  );
}
