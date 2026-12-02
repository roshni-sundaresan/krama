import Link from "next/link";
import { cookies } from "next/headers";
import { PROJECT_TYPE_LABELS, ROLE_CAN, ROLE_LABELS, type ProjectType, type Role } from "@krama/shared";
import { removeAiKey, saveAiKey, setTheme } from "@/app/actions";
import { Chip, Empty, Flash, PageHead, type SP } from "@/components/ui";
import { api } from "@/lib/api";
import { fmtDate } from "@/lib/format";
import { requireUser } from "@/lib/session";

interface Profile {
  user: { id: string; name: string; email: string; roles: Role[]; active: boolean; lastSignInAt: string | null; createdAt: string };
  projects: { id: string; code: string; name: string; clientName: string; status: "ACTIVE" | "CLOSED" | "CANCELLED"; projectType: ProjectType; phaseLabel: string; done: number; total: number; assignedAt: string; creator: boolean }[];
  visibleProjects: number;
}

interface AiKeyStatus {
  provider: "anthropic" | "stub"; model: string | null; hint: string | null; updatedAt: string | null;
  models: { id: string; label: string }[]; defaultModel: string;
}

const THEMES = [
  ["light", "Light", "Light background (default)"],
  ["dark", "Dark", "Dark background, easier in low light"],
  ["system", "Match my device", "Follows your computer's light or dark setting"],
] as const;

/** The signed-in person's account, what they can do, their projects and their display preference. */
export default async function ProfilePage({ searchParams }: { searchParams: SP }) {
  await requireUser();
  const [pr, ai] = await Promise.all([api<Profile>("/profile"), api<AiKeyStatus>("/me/ai-key")]);
  const model = ai.model ?? ai.defaultModel;
  const knownModel = ai.models.some((m) => m.id === model);
  const u = pr.user;
  const theme = (await cookies()).get("krama-theme")?.value ?? "light";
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
            <div className="between">
              <h2>AI drafting</h2>
              {ai.provider === "anthropic" ? <Chip tone="ok">Claude · key ••••{ai.hint}</Chip> : <Chip tone="warn">No key: placeholder rules</Chip>}
            </div>
            <p className="small muted" style={{ margin: 0 }}>
              Add your own Anthropic API key so Generate writes a full BRD and FSD from the project&apos;s documents, following the project&apos;s guardrails.
              The key is used only for generations you start. It is stored encrypted and never shown again.
            </p>
            <form action={saveAiKey} className="col" style={{ gap: 8 }}>
              <label className="f">
                {ai.provider === "anthropic" ? "Replace API key (leave empty to keep the saved one)" : "Anthropic API key"}
                <input name="apiKey" type="password" className="input" autoComplete="off" spellCheck={false} placeholder="sk-ant-…" required={ai.provider !== "anthropic"} />
              </label>
              <label className="f">
                Model
                <select name="model" className="input" defaultValue={knownModel ? model : "other"}>
                  {ai.models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                  <option value="other">Other model id…</option>
                </select>
              </label>
              <label className="f">
                Other model id (only when Other is chosen)
                <input name="customModel" className="input" defaultValue={knownModel ? "" : model} placeholder="claude-…" />
              </label>
              <div className="row" style={{ gap: 8 }}>
                <button className="btn sm primary">{ai.provider === "anthropic" ? "Save" : "Save key"}</button>
              </div>
            </form>
            {ai.provider === "anthropic" && (
              <form action={removeAiKey} className="row" style={{ gap: 8, borderTop: "1px solid var(--line)", paddingTop: 10 }}>
                <span className="tiny muted" style={{ flex: 1 }}>Saved {ai.updatedAt ? fmtDate(ai.updatedAt) : ""}. Usage is billed to your Anthropic account.</span>
                <button className="btn sm">Remove key</button>
              </form>
            )}
            <p className="tiny muted" style={{ margin: 0 }}>Get a key at console.anthropic.com → API keys. Personal data in documents is masked before it is sent.</p>
          </section>

          <section className="card col">
            <h2>Appearance</h2>
            <form action={setTheme} className="col" style={{ gap: 8 }}>
              {THEMES.map(([v, label, hint]) => (
                <label key={v} className="row small" style={{ gap: 8, alignItems: "flex-start", flexWrap: "nowrap" }}>
                  <input type="radio" name="theme" value={v} defaultChecked={theme === v} style={{ marginTop: 3 }} />
                  <span className="col" style={{ gap: 0 }}><b style={{ fontWeight: 600 }}>{label}</b><span className="tiny muted">{hint}</span></span>
                </label>
              ))}
              <button className="btn sm primary" style={{ alignSelf: "flex-start" }}>Save</button>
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
