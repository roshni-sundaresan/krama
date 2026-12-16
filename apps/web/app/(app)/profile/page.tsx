import Link from "next/link";
import { cookies } from "next/headers";
import { PROJECT_TYPE_LABELS, ROLE_CAN, ROLE_LABELS, type ProjectType, type Role } from "@krama/shared";
import { removeAiKey, removeFigmaToken, saveAiKey, saveFigmaToken, saveAiRouting, setTheme, testAiKey } from "@/app/actions";
import { PendingButton } from "@/components/pending-button";
import { Chip, Empty, Flash, PageHead, type SP } from "@/components/ui";
import { api } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import { requireUser } from "@/lib/session";

interface Profile {
  user: { id: string; name: string; email: string; roles: Role[]; active: boolean; lastSignInAt: string | null; createdAt: string };
  projects: { id: string; code: string; name: string; clientName: string; status: "ACTIVE" | "CLOSED" | "CANCELLED"; projectType: ProjectType; phaseLabel: string; done: number; total: number; assignedAt: string; creator: boolean }[];
  visibleProjects: number;
}

interface AiStatus {
  liveModels: Record<string, string[]>;
  keys: { provider: string; label: string; hint: string; baseUrl: string | null; model: string | null; updatedAt: string }[];
  routing: { capability: string; label: string; provider: string; model: string | null; chosen: boolean }[];
  providers: { id: string; label: string; defaultModel: string; models: { id: string; label: string; priceIn: number; priceOut: number }[]; keyHint: string; consoleUrl: string | null; needsBaseUrl: boolean }[];
}

interface UsageRow { inputTokens: number; outputTokens: number; costUsd: number; calls: number }
interface AiUsage {
  total: UsageRow; thisMonth: UsageRow; orgThisMonth: Omit<UsageRow, "calls">;
  byTask: ({ task: string } & UsageRow)[]; byModel: ({ provider: string; model: string } & UsageRow)[];
  recent: { id: string; task: string; provider: string; model: string; inputTokens: number; outputTokens: number; costUsd: number; at: string; project: string | null }[];
}
const tok = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const usd = (n: number) => `$${n.toFixed(n >= 1 ? 2 : 4)}`;

const THEMES = [
  ["light", "Light", "Light background (default)"],
  ["dark", "Dark", "Dark background, easier in low light"],
  ["system", "Match my device", "Follows your computer's light or dark setting"],
] as const;

/** The signed-in person's account, what they can do, their projects and their display preference. */
export default async function ProfilePage({ searchParams }: { searchParams: SP }) {
  await requireUser();
  const [pr, ai, usage, figma] = await Promise.all([api<Profile>("/profile"), api<AiStatus>("/me/ai"), api<AiUsage>("/me/ai/usage").catch(() => null), api<{ connected: boolean; hint: string | null; handle: string | null }>("/me/figma").catch(() => null)]);
  const saved = new Set(ai.keys.map((k) => k.provider));
  const providerLabel = new Map(ai.providers.map((x) => [x.id, x.label]));
  const u = pr.user;
  const jar = await cookies();
  const theme = jar.get("krama-theme")?.value ?? "light";
  const size = jar.get("krama-size")?.value ?? "md";
  const font = jar.get("krama-font")?.value ?? "inter";
  const density = jar.get("krama-density")?.value ?? "comfortable";
  const superAdmin = u.roles.includes("SuperAdmin");
  const initials = u.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();

  return (
    <>
      <PageHead eyebrow="Your account" title="My profile" />
      <Flash searchParams={searchParams} />

      <div className="grid2" style={{ gridTemplateColumns: "minmax(0,3fr) minmax(0,2fr)", alignItems: "start" }}>
        <div className="col" style={{ gap: 20 }}>
          <section className="card col" style={{ gap: 14 }}>
            <div className="row" style={{ gap: 14, flexWrap: "nowrap" }}>
              <span aria-hidden style={{ width: 52, height: 52, borderRadius: 999, background: "var(--blue)", color: "var(--on-primary)", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 700, fontSize: 18, flex: "0 0 52px" }}>{initials}</span>
              <span className="col" style={{ gap: 2, minWidth: 0 }}>
                <b style={{ fontSize: 18 }}>{u.name}</b>
                <span className="small muted">{u.email}</span>
              </span>
            </div>
            <dl className="kv">
              <dt>Account</dt><dd>{u.active ? <Chip tone="ok">Active</Chip> : <Chip tone="grey">Disabled</Chip>}</dd>
              <dt>Roles</dt><dd><span className="row" style={{ gap: 6 }}>{u.roles.length ? u.roles.map((r) => <Chip key={r} tone="info">{ROLE_LABELS[r]}</Chip>) : <Chip tone="warn">No role yet</Chip>}</span></dd>
              <dt>Last sign-in</dt><dd>{u.lastSignInAt ? fmtDate(u.lastSignInAt) : "—"}</dd>
              <dt>In Krama since</dt><dd>{fmtDate(u.createdAt)}</dd>
              <dt>Projects you can see</dt><dd>{superAdmin ? `All ${pr.visibleProjects} (Super Admin)` : `${pr.visibleProjects}: the projects you are assigned to`}</dd>
            </dl>
            <p className="tiny muted" style={{ margin: 0 }}>Roles are given by a Super Admin in Access administration. Ask a Super Admin if something is missing.</p>
          </section>

          <section className="card flush">
            <div className="between" style={{ padding: "16px 20px" }}>
              <h2>Projects assigned to you ({pr.projects.length})</h2>
              {superAdmin && <Link className="small" href="/projects">All projects</Link>}
            </div>
            {pr.projects.length === 0 ? (
              <div style={{ padding: "0 20px 20px" }}><Empty>You are not on any project yet. A Super Admin adds you to a project&apos;s team.</Empty></div>
            ) : (
              <table className="t">
                <thead><tr><th>Project</th><th>Status</th><th>Current phase</th><th>Assigned</th></tr></thead>
                <tbody>
                  {pr.projects.map((p) => (
                    <tr key={p.id}>
                      <td><Link href={`/projects/${p.id}`} style={{ fontWeight: 600 }}>{p.name}</Link><div className="tiny muted">{p.code} · {p.clientName}{p.projectType !== "STANDARD" ? ` · ${PROJECT_TYPE_LABELS[p.projectType]}` : ""}</div></td>
                      <td><Chip tone={p.status === "ACTIVE" ? "ok" : "grey"}>{p.status === "ACTIVE" ? "Active" : p.status === "CLOSED" ? "Closed" : "Cancelled"}</Chip></td>
                      <td className="small">{p.phaseLabel}<div className="tiny muted">{p.done} of {p.total} phases done</div></td>
                      <td className="small muted">{p.creator ? "Created by you" : fmtDate(p.assignedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="card col" id="ai-tasks">
            <h2>AI provider and model per task</h2>
            <p className="small muted" style={{ margin: 0 }}>Choose which of your keys and which model each Krama step uses. Tasks left on the first option use your first saved key with its recommended model.</p>
            {ai.keys.length === 0 ? (
              <Empty>Add a key under AI keys first.</Empty>
            ) : (
              <form action={saveAiRouting.bind(null, ai.routing.map((r) => r.capability))} className="col" style={{ gap: 10 }}>
                <table className="t">
                  <thead><tr><th>Task</th><th>Key and model</th><th>Or type a model id</th></tr></thead>
                  <tbody>
                    {ai.routing.map((r) => {
                      const current = r.provider === "rules" ? "rules::" : `${r.provider}::${r.model ?? ""}`;
                      return (
                        <tr key={r.capability}>
                          <td className="small">{r.label}{!r.chosen && <div className="tiny muted">Default</div>}</td>
                          <td>
                            <select name={`route_${r.capability}`} className="input" defaultValue={current} aria-label={`Key and model for ${r.label}`}>
                              {ai.keys.map((k) => {
                                const info = ai.providers.find((x) => x.id === k.provider);
                                const known = new Map((info?.models ?? []).map((m) => [m.id, m.label]));
                                const live = ai.liveModels[k.provider] ?? [];
                                // Krama's picks first (those the key can use), then everything else the key offers.
                                const picks = (info?.models ?? []).map((m) => m.id).filter((id) => !live.length || live.includes(id));
                                const rest = live.filter((id) => !known.has(id));
                                const ids = [...picks, ...rest, ...(r.provider === k.provider && r.model && !picks.includes(r.model) && !rest.includes(r.model) ? [r.model] : [])];
                                return (
                                  <optgroup key={k.provider} label={`${providerLabel.get(k.provider) ?? k.provider} · key ••••${k.hint}`}>
                                    {ids.length === 0 && <option value={`${k.provider}::`}>Model saved with the key{k.model ? ` (${k.model})` : ""}</option>}
                                    {ids.map((id) => <option key={id} value={`${k.provider}::${id}`}>{known.get(id) ?? id}</option>)}
                                  </optgroup>
                                );
                              })}
                              <option value="rules::">Placeholder rules (no tokens)</option>
                            </select>
                            {r.provider !== "rules" && !r.model && <div className="tiny" style={{ color: "var(--danger)" }}>No model set: pick one</div>}
                          </td>
                          <td><input name={`custom_${r.capability}`} className="input" placeholder="Optional, overrides the list" aria-label={`Custom model id for ${r.label}`} /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <p className="tiny muted" style={{ margin: 0 }}>The lists show the models each saved key can use, read live from the provider. A typed model id is used with the key chosen in the same row.</p>
                <button className="btn sm primary" style={{ alignSelf: "flex-start" }}>Save choices</button>
              </form>
            )}
          </section>

          <section className="card col" id="usage" style={{ gap: 10 }}>
            <h2 style={{ margin: 0 }}>Your token use</h2>
            <p className="small muted" style={{ margin: 0 }}>Krama logs the tokens each model run uses on your key. Runs start straight away, so this is where you keep an eye on spend. The balance left on your account is only shown by your provider.</p>
            {!usage ? <p className="small muted" style={{ margin: 0 }}>Usage could not be loaded just now.</p> : usage.total.calls === 0 ? <p className="small muted" style={{ margin: 0 }}>No runs yet. Runs before this log began are not attributed to you.</p> : (
              <>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 8, textAlign: "center" }}>
                  <div className="card"><b style={{ fontSize: 20 }}>{tok(usage.total.inputTokens + usage.total.outputTokens)}</b><div className="tiny muted">tokens, all time · about {usd(usage.total.costUsd)}</div></div>
                  <div className="card"><b style={{ fontSize: 20 }}>{tok(usage.thisMonth.inputTokens + usage.thisMonth.outputTokens)}</b><div className="tiny muted">tokens this month · about {usd(usage.thisMonth.costUsd)}</div></div>
                  <div className="card"><b style={{ fontSize: 20 }}>{usage.total.calls}</b><div className="tiny muted">model calls</div></div>
                  <div className="card"><b style={{ fontSize: 20 }}>{tok(usage.orgThisMonth.inputTokens + usage.orgThisMonth.outputTokens)}</b><div className="tiny muted">everyone this month · about {usd(usage.orgThisMonth.costUsd)}</div></div>
                </div>
                <p className="tiny muted" style={{ margin: 0 }}>Input {tok(usage.total.inputTokens)} · output {tok(usage.total.outputTokens)}. Costs are estimates from list prices.</p>
                <details>
                  <summary className="small" style={{ cursor: "pointer" }}><b>By step and model</b></summary>
                  <table className="t" style={{ marginTop: 8 }}><thead><tr><th>Step</th><th>Calls</th><th>Input</th><th>Output</th><th>Cost</th></tr></thead>
                    <tbody>{usage.byTask.map((r) => <tr key={r.task}><td className="small">{r.task}</td><td>{r.calls}</td><td>{tok(r.inputTokens)}</td><td>{tok(r.outputTokens)}</td><td>{usd(r.costUsd)}</td></tr>)}</tbody></table>
                  <table className="t" style={{ marginTop: 8 }}><thead><tr><th>Model</th><th>Calls</th><th>Input</th><th>Output</th><th>Cost</th></tr></thead>
                    <tbody>{usage.byModel.map((r) => <tr key={`${r.provider}/${r.model}`}><td className="small">{providerLabel.get(r.provider) ?? r.provider} · <code>{r.model}</code></td><td>{r.calls}</td><td>{tok(r.inputTokens)}</td><td>{tok(r.outputTokens)}</td><td>{usd(r.costUsd)}</td></tr>)}</tbody></table>
                </details>
                <details>
                  <summary className="small" style={{ cursor: "pointer" }}><b>Latest runs</b></summary>
                  <table className="t" style={{ marginTop: 8 }}><thead><tr><th>When</th><th>Step</th><th>Project</th><th>Model</th><th>Tokens</th><th>Cost</th></tr></thead>
                    <tbody>{usage.recent.map((r) => <tr key={r.id}><td className="tiny">{fmtDate(r.at)}</td><td className="small">{r.task}</td><td className="tiny">{r.project ?? "—"}</td><td className="tiny"><code>{r.model}</code></td><td>{tok(r.inputTokens + r.outputTokens)}</td><td>{usd(r.costUsd)}</td></tr>)}</tbody></table>
                </details>
              </>
            )}
          </section>
        </div>

        <div className="col" style={{ gap: 20 }}>
          <section className="card col">
            <h2>What you can do</h2>
            {u.roles.length === 0 && <p className="small muted" style={{ margin: 0 }}>Nothing yet. A Super Admin will give you a role.</p>}
            {u.roles.map((r) => (
              <div key={r} className="col" style={{ gap: 4 }}>
                <span className="small"><b>{ROLE_LABELS[r]}</b></span>
                <ul className="small bul" style={{ margin: 0, paddingLeft: 18 }}>{ROLE_CAN[r].map((x) => <li key={x}>{x}</li>)}</ul>
              </div>
            ))}
          </section>

          <section className="card col" id="ai">
            <h2>AI keys</h2>
            <p className="small muted" style={{ margin: 0 }}>
              Add your own API key once, here. Krama uses it only for runs you start, starts runs straight away (token use is logged below), and applies the project&apos;s guardrails.
              Keys are stored encrypted and never shown again.
            </p>
            {ai.keys.length === 0 && <div className="notice warn small">No key yet: every AI step uses Krama&apos;s placeholder rules, which only copy matching lines.</div>}
            {ai.keys.map((k) => (
              <div key={k.provider} className="between small" style={{ gap: 8, borderBottom: "1px solid var(--line)", paddingBottom: 8 }}>
                <span className="col" style={{ gap: 0 }}><b>{k.label}</b><span className="tiny muted">Key ••••{k.hint}{k.baseUrl ? ` · ${k.baseUrl}` : ""}{k.model ? ` · model ${k.model}` : ""} · saved {fmtDate(k.updatedAt)}</span>
                  {k.provider === "openai_compatible" && !k.model && <span className="tiny" style={{ color: "var(--danger)" }}>No model set: save this key again with a model id, or choose one per task below.</span>}</span>
                <span className="row" style={{ gap: 6 }}>
                  <form action={testAiKey.bind(null, k.provider)}><PendingButton className="btn sm" pendingText="Testing…" title="Sends one tiny request (a few tokens) and shows exactly what the provider answers">Test</PendingButton></form>
                  <form action={removeAiKey.bind(null, k.provider)}><button className="btn sm">Remove</button></form>
                </span>
              </div>
            ))}
            <form action={saveAiKey} className="col" style={{ gap: 8 }}>
              <label className="f">
                Provider
                <select name="provider" className="input" defaultValue={ai.providers.find((x) => !saved.has(x.id))?.id ?? "anthropic"}>
                  {ai.providers.map((x) => <option key={x.id} value={x.id}>{x.label}{saved.has(x.id) ? " (replace key)" : ""}</option>)}
                </select>
              </label>
              <label className="f">
                API key
                <input name="apiKey" type="password" className="input" autoComplete="off" spellCheck={false} required placeholder="Paste the key (sk-ant-… Anthropic, sk-… DeepSeek, or your ZenMux key)" />
              </label>
              <label className="f">
                Base URL (only for Other, OpenAI-compatible)
                <input name="baseUrl" type="url" className="input" placeholder="https://api.example.com/v1" />
              </label>
              <label className="f">
                Model (required for Other; optional for Anthropic and DeepSeek, which default to their recommended model)
                <input name="model" className="input" placeholder="For example deepseek-v4-pro or claude-sonnet-5-5" list="ai-models-all" />
              </label>
              <datalist id="ai-models-all">{ai.providers.flatMap((x) => x.models.map((m) => <option key={m.id} value={m.id}>{x.label}: {m.label}</option>))}</datalist>
              <p className="tiny muted" style={{ margin: 0 }}>Choose the provider the key comes from: a key from platform.deepseek.com goes under <b>DeepSeek</b>, a ZenMux key under <b>ZenMux</b> (then pick Claude or DeepSeek models per task), and only other services under <b>Other</b>.</p>
              <button className="btn sm primary" style={{ alignSelf: "flex-start" }}>Save key</button>
            </form>
            <p className="tiny muted" style={{ margin: 0 }}>Keys: {ai.providers.filter((x) => x.consoleUrl).map((x) => `${x.label} at ${x.consoleUrl}`).join("; ")}. Usage is billed to your own account with the provider. Personal data in documents is masked before it is sent.</p>
          </section>

          <section className="card col" id="figma">
            <h2>Figma <span className="tiny muted">(optional)</span></h2>
            <p className="small muted" style={{ margin: 0 }}>
              Only if your team designs in Figma. Connecting lets Krama read the Figma file linked on a design and link each screen to its frame. It never writes to Figma. Krama designs fine without it.
              The token is stored encrypted and never shown again.
            </p>
            {figma?.connected ? (
              <div className="between small" style={{ gap: 8 }}>
                <span>Connected{figma.handle ? ` as ${figma.handle}` : ""} · token ••••{figma.hint}</span>
                <form action={removeFigmaToken}><button className="btn sm">Disconnect</button></form>
              </div>
            ) : (
              <form action={saveFigmaToken} className="col" style={{ gap: 8 }}>
                <label className="f">Figma personal access token
                  <input name="token" type="password" className="input" autoComplete="off" spellCheck={false} required placeholder="Paste the token (Figma → Settings → Security → Personal access tokens, scope: file content read)" />
                </label>
                <button className="btn sm primary" style={{ alignSelf: "flex-start" }}>Connect Figma</button>
              </form>
            )}
          </section>

          <section className="card col" id="display">
            <h2>Display</h2>
            <p className="small muted" style={{ margin: 0 }}>Saved on this device and applied to every page.</p>
            <form action={setTheme} className="col" style={{ gap: 12 }}>
              <fieldset className="col" style={{ gap: 6, border: 0, padding: 0, margin: 0 }}>
                <legend className="small" style={{ fontWeight: 600, marginBottom: 4 }}>Theme</legend>
                {THEMES.map(([v, label, hint]) => (
                  <label key={v} className="row small" style={{ gap: 8, alignItems: "flex-start", flexWrap: "nowrap" }}>
                    <input type="radio" name="theme" value={v} defaultChecked={theme === v} style={{ marginTop: 3 }} />
                    <span className="col" style={{ gap: 0 }}><b style={{ fontWeight: 600 }}>{label}</b><span className="tiny muted">{hint}</span></span>
                  </label>
                ))}
              </fieldset>
              <label className="f">Text size
                <select name="size" className="input" defaultValue={size}>
                  <option value="sm">Small</option><option value="md">Default</option><option value="lg">Large</option><option value="xl">Extra large</option>
                </select>
              </label>
              <label className="f">Font
                <select name="font" className="input" defaultValue={font}>
                  <option value="inter">Inter (default)</option><option value="system">System font</option><option value="serif">Serif (Georgia)</option><option value="readable">Easy to read (Atkinson Hyperlegible)</option>
                </select>
              </label>
              <label className="f">Spacing
                <select name="density" className="input" defaultValue={density}>
                  <option value="comfortable">Comfortable</option><option value="compact">Compact: less scrolling</option>
                </select>
              </label>
              <button className="btn sm primary" style={{ alignSelf: "flex-start" }}>Save display settings</button>
            </form>
          </section>

          <section className="card col" style={{ gap: 6 }}>
            <h2>Privacy</h2>
            <p className="small muted" style={{ margin: 0 }}>What Krama keeps about you and your clients&apos; data, how personal data is masked before AI, and your rights.</p>
            <Link className="btn sm" href="/privacy" style={{ alignSelf: "flex-start" }}>Read the privacy policy</Link>
          </section>
        </div>
      </div>
    </>
  );
}
