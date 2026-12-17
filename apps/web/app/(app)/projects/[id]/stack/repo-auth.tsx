import Link from "next/link";
import { Chip } from "@/components/ui";
import { PendingButton } from "@/components/pending-button";
import { connectGitAccount, disconnectGitAccount, removeLayerRepo, saveLayerRepo, testLayerRepo } from "@/app/actions";
import { fmtDay } from "@/lib/format";

export interface AuthStatus {
  github: { oauth: boolean; app: boolean; appInstallUrl: string | null; connected: { login: string | null } | null };
  azure: { oauth: boolean; connected: { login: string | null } | null };
  callbacks: { github: string; azure: string };
}
export interface RepoView { provider: string; repoUrl: string; repoName: string | null; defaultBranch: string; branch: string; hasToken: boolean; tokenHint: string | null; authMode?: "TOKEN" | "OAUTH" | "APP"; verifiedAt: string | null; canPush: boolean }
type Mode = "oauth" | "app" | "token";

const CARDS: { mode: Mode; title: string; badge: string; line: string }[] = [
  { mode: "oauth", title: "Connect your account", badge: "Quickest", line: "Sign in once with GitHub or Microsoft. Commits are made as you." },
  { mode: "app", title: "Krama GitHub App", badge: "Best for teams", line: "An administrator installs the app once. Nobody handles a token." },
  { mode: "token", title: "Access token", badge: "Works anywhere", line: "Paste a token you create yourself, limited to this repository." },
];
const PROVIDER = { GITHUB: "GitHub", GITLAB: "GitLab", AZURE: "Azure DevOps", OTHER: "other host" } as Record<string, string>;

const Steps = ({ items }: { items: React.ReactNode[] }) => (
  <ol style={{ margin: 0, paddingLeft: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: 8 }}>
    {items.map((t, i) => (
      <li key={i} className="small" style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
        <span style={{ flex: "none", width: 22, height: 22, borderRadius: 999, background: "var(--info-bg)", color: "var(--info-fg)", fontWeight: 700, fontSize: 12, display: "flex", alignItems: "center", justifyContent: "center" }}>{i + 1}</span>
        <span style={{ paddingTop: 2 }}>{t}</span>
      </li>
    ))}
  </ol>
);

const AdminSteps = ({ title, items }: { title: string; items: React.ReactNode[] }) => (
  <details className="small" style={{ marginTop: 6 }}>
    <summary style={{ cursor: "pointer" }}>{title}</summary>
    <div style={{ marginTop: 8 }}><Steps items={items} /></div>
  </details>
);

/** The repository section of a layer: how Krama signs in (three choices, each explained step by step), then the repository and branch. */
export function RepoAuth({ projectId, layerKey, layerLabel, repo, status, here, selected }: { projectId: string; layerKey: string; layerLabel: string; repo: RepoView | null; status: AuthStatus | null; here: string; selected: Mode }) {
  const saved = repo?.authMode ? (repo.authMode.toLowerCase() as Mode) : null;
  const ready = { oauth: !!(status?.github.oauth || status?.azure.oauth), app: !!status?.github.app, token: true } as Record<Mode, boolean>;
  const href = (m: Mode) => `${here}&auth=${m}#repo`;

  return (
    <div className="col" style={{ gap: 14 }}>
      <div className="col" style={{ gap: 6 }}>
        <b className="small">1 · How should Krama sign in to the repository?</b>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 8 }}>
          {CARDS.map((c) => (
            <Link key={c.mode} href={href(c.mode)} scroll={false} className={`step${selected === c.mode ? " active" : ""}`} aria-current={selected === c.mode}>
              <span className="s">{c.badge}{saved === c.mode ? " · in use" : ""}</span>
              <span className="n">{c.title}</span>
              <span className="tiny muted">{c.line}</span>
              {!ready[c.mode] && <span className="tiny" style={{ color: "var(--warn-fg)" }}>Needs a one-time admin setup</span>}
            </Link>
          ))}
        </div>
      </div>

      <div className="card col" style={{ gap: 10, background: "var(--surface-2)" }}>
        {selected === "oauth" && (
          <>
            <p className="small" style={{ margin: 0 }}><b>Connect your account.</b> You approve Krama once on GitHub or Microsoft; Krama keeps the sign-in encrypted and uses it only to push as you. You never paste a token.</p>
            <Steps items={["Press Connect next to the host where this repository lives.", "Approve Krama on the page that opens. You sign in there, never in Krama.", "You land back here. Then choose the repository below and press Save."]} />
            {([
              ["github", "GitHub", status?.github.oauth, status?.github.connected] as const,
              ["azure", "Azure DevOps", status?.azure.oauth, status?.azure.connected] as const,
            ]).map(([p, name, on, conn]) => (
              <div key={p} className="col" style={{ gap: 4, borderTop: "1px solid var(--line)", paddingTop: 8 }}>
                <div className="between" style={{ gap: 8, flexWrap: "wrap" }}>
                  <span className="small"><b>{name}</b> {conn ? <Chip tone="ok">connected{conn.login ? ` as ${conn.login}` : ""}</Chip> : on ? <Chip tone="grey">not connected</Chip> : <Chip tone="warn">not set up yet</Chip>}</span>
                  {on && (conn ? (
                    <span className="row" style={{ gap: 6 }}>
                      <form action={connectGitAccount.bind(null, projectId, layerKey, p)}><PendingButton className="btn sm" pendingText="Opening…">Reconnect</PendingButton></form>
                      <form action={disconnectGitAccount.bind(null, projectId, layerKey, p)}><button className="btn sm danger">Disconnect</button></form>
                    </span>
                  ) : <form action={connectGitAccount.bind(null, projectId, layerKey, p)}><PendingButton className="btn sm primary" pendingText="Opening…">Connect {name}</PendingButton></form>)}
                </div>
                {!on && p === "github" && status && <AdminSteps title="For the administrator: set up GitHub sign-in (once)" items={[
                  <>On GitHub open <b>Settings → Developer settings → OAuth Apps → New OAuth App</b>.</>,
                  <>Set <b>Authorization callback URL</b> to <code>{status.callbacks.github}</code> and the homepage to your Krama address.</>,
                  <>Copy the <b>Client ID</b>, press <b>Generate a new client secret</b> and copy it.</>,
                  <>Put <code>GITHUB_OAUTH_CLIENT_ID</code> and <code>GITHUB_OAUTH_CLIENT_SECRET</code> in the server <code>.env</code> and restart the api.</>,
                ]} />}
                {!on && p === "azure" && status && <AdminSteps title="For the administrator: set up Microsoft sign-in for Azure DevOps (once)" items={[
                  <>In the Azure portal open <b>Microsoft Entra ID → App registrations → New registration</b>. Choose a <b>Web</b> redirect URI of <code>{status.callbacks.azure}</code>.</>,
                  <>Under <b>API permissions</b> add <b>Azure DevOps → user_impersonation</b> (delegated).</>,
                  <>Under <b>Certificates &amp; secrets</b> create a client secret and copy its value.</>,
                  <>Put <code>AZURE_OAUTH_CLIENT_ID</code> and <code>AZURE_OAUTH_CLIENT_SECRET</code> in the server <code>.env</code> (and <code>AZURE_OAUTH_TENANT</code> if you use a single tenant) and restart the api.</>,
                ]} />}
              </div>
            ))}
          </>
        )}

        {selected === "app" && (
          <>
            <p className="small" style={{ margin: 0 }}><b>Krama GitHub App.</b> For teams: an owner installs the Krama app on the organisation or on chosen repositories. Krama then pushes with short-lived access that covers only those repositories, and commits show as Krama. GitHub repositories only.</p>
            {status?.github.app ? (
              <>
                <Steps items={[
                  <>Ask an owner of the GitHub organisation (or of the repository) to install the app on this repository. {status.github.appInstallUrl && <a href={status.github.appInstallUrl} target="_blank" rel="noreferrer">Open the installation page</a>}.</>,
                  "Choose the repository below and press Save. Krama finds the installation by itself.",
                ]} />
                <p className="tiny muted" style={{ margin: 0 }}>If Save says the app is not installed, the installation does not include this repository yet: add it on the installation page.</p>
              </>
            ) : (
              <>
                <div className="notice warn small">The Krama GitHub App is not set up yet. An administrator creates it once; after that, everyone can use this option.</div>
                <AdminSteps title="For the administrator: create the Krama GitHub App (once)" items={[
                  <>On GitHub open your organisation&apos;s <b>Settings → Developer settings → GitHub Apps → New GitHub App</b>. Give it a name; the homepage can be your Krama address. Switch <b>Webhook</b> off.</>,
                  <>Under <b>Repository permissions</b> set <b>Contents: Read and write</b>, <b>Pull requests: Read and write</b> and <b>Metadata: Read-only</b>.</>,
                  <>Create the app, note its <b>App ID</b> and the <b>app name in its address</b> (github.com/apps/<i>name</i>), then press <b>Generate a private key</b>.</>,
                  <>In the server <code>.env</code> set <code>GITHUB_APP_ID</code>, <code>GITHUB_APP_SLUG</code> and <code>GITHUB_APP_PRIVATE_KEY</code> (the key file&apos;s text on one line, line breaks written as <code>\n</code>), then restart the api.</>,
                  <>Install the app on the organisation or the repositories Krama should push to.</>,
                ]} />
              </>
            )}
          </>
        )}

        {selected === "token" && (
          <>
            <p className="small" style={{ margin: 0 }}><b>Access token.</b> Works for any GitHub or Azure DevOps repository. You create the token yourself, limit it to this repository, and paste it below. Krama checks it, stores it encrypted and never shows it again.</p>
            <Steps items={[
              <><b>GitHub:</b> <b>Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token</b>. Under <b>Repository access</b> choose only this repository; under <b>Permissions</b> set <b>Contents</b> and <b>Pull requests</b> to Read and write.</>,
              <><b>Azure DevOps:</b> <b>User settings → Personal access tokens → New token</b> with the scope <b>Code: Read &amp; write</b>.</>,
              "Set a short expiry, copy the token, and paste it into the field below. Create a new one when it expires.",
            ]} />
          </>
        )}
      </div>

      <form action={saveLayerRepo.bind(null, projectId, layerKey)} className="col" style={{ gap: 8 }}>
        <input type="hidden" name="authMode" value={selected.toUpperCase()} />
        <b className="small">2 · Which repository and working branch?</b>
        <div className="grid2" style={{ gap: 8 }}>
          <label className="f">Repository link (GitHub, GitLab or Azure DevOps)<input name="repoUrl" type="url" required className="input" defaultValue={repo?.repoUrl ?? ""} placeholder="https://github.com/idealake/project-frontend" /></label>
          <label className="f">Working branch<input name="branch" required className="input" defaultValue={repo?.branch ?? `krama/${layerKey}`} placeholder={`krama/${layerKey}`} /></label>
        </div>
        {selected === "token" && (
          <label className="f">Access token {repo?.hasToken ? "(leave empty to keep the saved one)" : "(needed to push or read a private repository)"}
            <input name="token" type="password" autoComplete="off" className="input" placeholder="Paste the token here" />
          </label>
        )}
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <PendingButton className="btn sm primary" pendingText="Checking…">{repo ? "Save and check" : "Map repository"}</PendingButton>
          <span className="tiny muted">Krama commits only to the working branch, never to the main or default branch.</span>
        </div>
      </form>

      {repo && (
        <div className="col" style={{ gap: 6, borderTop: "1px solid var(--line)", paddingTop: 10 }}>
          <dl className="kv small" style={{ margin: 0 }}>
            <dt>Repository</dt><dd><a href={repo.repoUrl} target="_blank" rel="noreferrer">{repo.repoName ?? repo.repoUrl}</a> ({PROVIDER[repo.provider] ?? "other host"})</dd>
            <dt>Working branch</dt><dd><code>{repo.branch}</code> <span className="muted">(default branch {repo.defaultBranch} is protected)</span></dd>
            <dt>Signs in with</dt><dd>{saved === "oauth" ? "your connected account" : saved === "app" ? "the Krama GitHub App" : repo.hasToken ? `an access token, ends ${repo.tokenHint}` : "no credential saved"}{repo.verifiedAt ? <> · <Chip tone={repo.canPush ? "ok" : "warn"}>{repo.canPush ? "can push" : "read only or not confirmed"}</Chip> checked {fmtDay(repo.verifiedAt)}</> : <> · <Chip tone="grey">not checked</Chip></>}</dd>
          </dl>
          <div className="row" style={{ gap: 8 }}>
            <form action={testLayerRepo.bind(null, projectId, layerKey, selected)}><PendingButton className="btn sm" pendingText="Checking…">Test connection</PendingButton></form>
            <form action={removeLayerRepo.bind(null, projectId, layerKey, selected)}><button className="btn sm danger">Remove mapping</button></form>
          </div>
        </div>
      )}
    </div>
  );
}
