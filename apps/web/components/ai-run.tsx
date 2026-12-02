import Link from "next/link";
import { load } from "@/lib/api";
import { one, type SP } from "@/components/ui";

interface Preview {
  task: string;
  label: string;
  engine: { provider: string; providerLabel: string; model: string | null; hint: string | null };
  estimate: { inputTokens: number; outputTokens: number; costUsd: number | null } | null;
  guardrails: { rules: number; blocking: number; blueprints: string[] };
}

const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/**
 * A Generate button for a model-backed step. When the step would use the person's own API key, the first click
 * opens a confirmation (provider, model, estimated tokens and cost, guardrails applied) and nothing runs until
 * they agree to spend the tokens. With the placeholder rules it runs at once (no tokens).
 */
export async function AiRun({ projectId, task, label, action, back, searchParams, primary = true, disabled, title }: {
  projectId: string;
  task: "brd" | "fsd" | "audit" | "design" | "apispec" | "testcases";
  label: string;
  action: (fd: FormData) => Promise<void>;
  /** Page path the confirmation opens on, without query. */
  back: string;
  searchParams: SP;
  primary?: boolean;
  disabled?: boolean;
  title?: string;
}) {
  const p = await load<Preview>(`/projects/${projectId}/ai/preview?task=${task}`).catch(() => null);
  const cls = `btn${primary ? " primary" : ""}`;
  if (!p || p.engine.provider === "rules") {
    return (
      <form action={action}>
        <button className={cls} disabled={disabled} aria-disabled={disabled} title={title ?? "Uses Krama's placeholder rules; no tokens"}>{label}</button>
      </form>
    );
  }
  const sp = await searchParams;
  const open = one(sp.ai) === task;
  if (!open) {
    if (disabled) return <button className={cls} disabled aria-disabled title={title}>{label}</button>;
    return <Link className={cls} href={`${back}?ai=${task}`} scroll={false} title={`Uses your ${p.engine.providerLabel} key; you confirm the token use first`}>{label}</Link>;
  }
  const e = p.estimate;
  return (
    <div role="dialog" aria-modal="true" aria-labelledby={`ai-${task}-title`} style={{ position: "fixed", inset: 0, background: "rgba(10,20,20,.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50, padding: 16 }}>
      <form action={action} className="card col" style={{ maxWidth: 520, width: "100%", gap: 12, textAlign: "left" }}>
        <input type="hidden" name="confirmTokens" value="yes" />
        <h2 id={`ai-${task}-title`} style={{ margin: 0 }}>Use your AI tokens?</h2>
        <p className="small" style={{ margin: 0 }}>
          <b>{p.label}</b> runs on <b>{p.engine.providerLabel}</b> · <code>{p.engine.model}</code> with your key ••••{p.engine.hint}. Tokens are billed to your {p.engine.providerLabel} account.
        </p>
        <dl className="kv small">
          <dt>Estimated use</dt>
          <dd>{e ? <>about {k(e.inputTokens)} input + {k(e.outputTokens)} output tokens{e.costUsd !== null ? <> · about <b>${e.costUsd.toFixed(2)}</b></> : " · price not known for this model"}</> : "—"}</dd>
          <dt>Guardrails applied</dt>
          <dd>{p.guardrails.rules} rules ({p.guardrails.blocking} blocking or non-waivable){p.guardrails.blueprints.length ? ` · ${p.guardrails.blueprints.join(", ")}` : ""}</dd>
          <dt>Checked first</dt>
          <dd>Inputs and prerequisites are checked before the model is called; if anything is missing nothing is spent.</dd>
        </dl>
        <p className="tiny muted" style={{ margin: 0 }}>The estimate is rough (about 4 characters per token, list prices). Personal data is masked before it is sent. You can change the provider and model per task on your <Link href="/profile#ai-tasks">profile</Link>.</p>
        <div className="row" style={{ gap: 8, justifyContent: "flex-end" }}>
          <Link className="btn" href={back} scroll={false}>Cancel</Link>
          <button className="btn primary">Use tokens and continue</button>
        </div>
      </form>
    </div>
  );
}
