import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { createHmac, createSign, randomBytes, timingSafeEqual } from "node:crypto";
import type { ProjectLayerRepo } from "@prisma/client";
import { APP_CONFIG, type AppConfig } from "../config.js";
import type { AuthUser } from "../common/auth-user.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { GitService } from "./git.service.js";
import type { Cred } from "./cred.js";

export type AuthMode = "TOKEN" | "OAUTH" | "APP";
export type OAuthProvider = "github" | "azure";
const AZURE_DEVOPS_SCOPE = "499b84ac-1321-427f-aa17-267ca6975798/user_impersonation offline_access";

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/**
 * The three ways Krama signs in to a repository:
 *  TOKEN: an access token the developer pasted (stored encrypted);
 *  OAUTH: the developer's own GitHub or Microsoft account, connected once with a button;
 *  APP: the Krama GitHub App installed by an administrator, so nobody handles a token.
 * Anything an administrator must set up is reported by status() so the page can explain what is missing.
 */
@Injectable()
export class GitAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly git: GitService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ---------- what is set up ----------

  private oauthReady(p: OAuthProvider) {
    return p === "github" ? !!(this.config.GITHUB_OAUTH_CLIENT_ID && this.config.GITHUB_OAUTH_CLIENT_SECRET) : !!(this.config.AZURE_OAUTH_CLIENT_ID && this.config.AZURE_OAUTH_CLIENT_SECRET);
  }
  private appReady() { return !!(this.config.GITHUB_APP_ID && this.config.GITHUB_APP_PRIVATE_KEY && this.config.GITHUB_APP_SLUG); }
  private redirectUri(p: OAuthProvider) { return `${this.config.APP_URL.replace(/\/+$/, "")}/git/callback/${p}`; }

  async status(user: AuthUser) {
    const conns = await this.prisma.gitConnection.findMany({ where: { userId: user.id }, select: { provider: true, login: true, updatedAt: true } });
    const conn = (p: string) => conns.find((c) => c.provider === p) ?? null;
    return {
      github: { oauth: this.oauthReady("github"), app: this.appReady(), appInstallUrl: this.config.GITHUB_APP_SLUG ? `https://github.com/apps/${this.config.GITHUB_APP_SLUG}/installations/new` : null, connected: conn("GITHUB") },
      azure: { oauth: this.oauthReady("azure"), connected: conn("AZURE") },
      callbacks: { github: this.redirectUri("github"), azure: this.redirectUri("azure") },
    };
  }

  // ---------- connect your account (OAuth) ----------

  private sign(payload: object) {
    const body = b64(JSON.stringify(payload));
    return `${body}.${createHmac("sha256", this.config.API_JWT_SECRET).update(body).digest("base64url")}`;
  }
  private unsign<T>(state: string): T | null {
    const [body, mac] = state.split(".");
    if (!body || !mac) return null;
    const want = createHmac("sha256", this.config.API_JWT_SECRET).update(body).digest();
    const got = Buffer.from(mac, "base64url");
    if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
    try { return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T; } catch { return null; }
  }

  /** The address to send the developer to, to approve Krama on GitHub or Microsoft. */
  oauthStart(user: AuthUser, provider: OAuthProvider, returnTo: string) {
    if (!this.oauthReady(provider)) throw new BadRequestException(`Connecting ${provider === "github" ? "GitHub" : "Azure DevOps"} accounts is not set up yet. An administrator needs to register the app: the steps are on this page.`);
    const back = returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo.split("#")[0]! : "/";
    const state = this.sign({ u: user.id, p: provider, r: back, t: Date.now(), n: randomBytes(8).toString("hex") });
    if (provider === "github") {
      const q = new URLSearchParams({ client_id: this.config.GITHUB_OAUTH_CLIENT_ID!, redirect_uri: this.redirectUri("github"), scope: "repo", state });
      return { url: `https://github.com/login/oauth/authorize?${q}` };
    }
    const q = new URLSearchParams({ client_id: this.config.AZURE_OAUTH_CLIENT_ID!, response_type: "code", redirect_uri: this.redirectUri("azure"), response_mode: "query", scope: AZURE_DEVOPS_SCOPE, state });
    return { url: `https://login.microsoftonline.com/${this.config.AZURE_OAUTH_TENANT}/oauth2/v2.0/authorize?${q}` };
  }

  /** Finishes the sign-in: exchanges the code for a token and keeps it (encrypted) for this developer. Never throws; the page shows the message. */
  async oauthCallback(user: AuthUser, provider: OAuthProvider, code: string, state: string): Promise<{ returnTo: string; ok?: string; error?: string }> {
    const s = this.unsign<{ u: string; p: string; r: string; t: number }>(state);
    if (!s || s.u !== user.id || s.p !== provider || Date.now() - s.t > 15 * 60_000) return { returnTo: "/", error: "This sign-in link expired or was not started here. Press Connect again." };
    try {
      if (provider === "github") {
        const r = await fetch("https://github.com/login/oauth/access_token", { method: "POST", headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify({ client_id: this.config.GITHUB_OAUTH_CLIENT_ID, client_secret: this.config.GITHUB_OAUTH_CLIENT_SECRET, code, redirect_uri: this.redirectUri("github") }), signal: AbortSignal.timeout(20_000) });
        const j = (await r.json()) as { access_token?: string; error_description?: string };
        if (!j.access_token) throw new Error(j.error_description ?? "GitHub did not give an access token");
        const me = await fetch("https://api.github.com/user", { headers: { accept: "application/vnd.github+json", "user-agent": "krama", authorization: `Bearer ${j.access_token}` }, signal: AbortSignal.timeout(12_000) });
        const login = me.ok ? ((await me.json()) as { login?: string }).login ?? null : null;
        await this.saveConnection(user, "GITHUB", j.access_token, null, null, login);
        return { returnTo: s.r, ok: `GitHub account${login ? ` @${login}` : ""} connected.` };
      }
      const body = new URLSearchParams({ client_id: this.config.AZURE_OAUTH_CLIENT_ID!, client_secret: this.config.AZURE_OAUTH_CLIENT_SECRET!, grant_type: "authorization_code", code, redirect_uri: this.redirectUri("azure"), scope: AZURE_DEVOPS_SCOPE });
      const r = await fetch(`https://login.microsoftonline.com/${this.config.AZURE_OAUTH_TENANT}/oauth2/v2.0/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body, signal: AbortSignal.timeout(20_000) });
      const j = (await r.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; error_description?: string };
      if (!j.access_token) throw new Error((j.error_description ?? "Microsoft did not give an access token").split("\r")[0]);
      let login: string | null = null;
      try {
        const me = await fetch("https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=7.1", { headers: { authorization: `Bearer ${j.access_token}` }, signal: AbortSignal.timeout(12_000) });
        if (me.ok) { const p = (await me.json()) as { displayName?: string; emailAddress?: string }; login = p.emailAddress ?? p.displayName ?? null; }
      } catch { /* the name is only for display */ }
      await this.saveConnection(user, "AZURE", j.access_token, j.refresh_token ?? null, j.expires_in ? new Date(Date.now() + j.expires_in * 1000) : null, login);
      return { returnTo: s.r, ok: `Azure DevOps account${login ? ` ${login}` : ""} connected.` };
    } catch (e) {
      return { returnTo: s.r, error: `Could not connect the account: ${e instanceof Error ? e.message : "unknown error"}` };
    }
  }

  private async saveConnection(user: AuthUser, provider: "GITHUB" | "AZURE", token: string, refresh: string | null, expiresAt: Date | null, login: string | null) {
    const data = { tokenEnc: this.git.encryptToken(token), refreshEnc: refresh ? this.git.encryptToken(refresh) : null, expiresAt, login };
    await this.prisma.gitConnection.upsert({ where: { userId_provider: { userId: user.id, provider } }, create: { tenantId: user.tenantId, userId: user.id, provider, ...data }, update: data });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "git.account_connected", entityType: "user", entityId: user.id, data: { provider, login } });
  }

  async disconnect(user: AuthUser, provider: OAuthProvider) {
    await this.prisma.gitConnection.deleteMany({ where: { userId: user.id, provider: provider === "github" ? "GITHUB" : "AZURE" } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "git.account_disconnected", entityType: "user", entityId: user.id, data: { provider } });
    return { ok: true };
  }

  private async connectedCred(user: AuthUser, provider: "GITHUB" | "AZURE"): Promise<Cred> {
    const c = await this.prisma.gitConnection.findUnique({ where: { userId_provider: { userId: user.id, provider } } });
    const label = provider === "GITHUB" ? "GitHub" : "Azure DevOps";
    if (!c) throw new BadRequestException(`Connect your ${label} account first (Repository section, “Connect your account”).`);
    let token = this.git.decryptToken(c.tokenEnc);
    if (provider === "AZURE" && c.expiresAt && c.expiresAt.getTime() - Date.now() < 120_000) {
      const refresh = this.git.decryptToken(c.refreshEnc);
      if (!refresh) throw new BadRequestException("Your Azure DevOps sign-in expired. Connect your account again.");
      const r = await fetch(`https://login.microsoftonline.com/${this.config.AZURE_OAUTH_TENANT}/oauth2/v2.0/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: this.config.AZURE_OAUTH_CLIENT_ID ?? "", client_secret: this.config.AZURE_OAUTH_CLIENT_SECRET ?? "", grant_type: "refresh_token", refresh_token: refresh, scope: AZURE_DEVOPS_SCOPE }), signal: AbortSignal.timeout(20_000) });
      const j = (await r.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
      if (!j.access_token) throw new BadRequestException("Your Azure DevOps sign-in expired. Connect your account again.");
      token = j.access_token;
      await this.prisma.gitConnection.update({ where: { id: c.id }, data: { tokenEnc: this.git.encryptToken(token), refreshEnc: j.refresh_token ? this.git.encryptToken(j.refresh_token) : c.refreshEnc, expiresAt: j.expires_in ? new Date(Date.now() + j.expires_in * 1000) : null } });
    }
    if (!token) throw new BadRequestException(`Connect your ${label} account again.`);
    return { scheme: "bearer", token };
  }

  // ---------- the Krama GitHub App ----------

  private appJwt() {
    const key = (this.config.GITHUB_APP_PRIVATE_KEY ?? "").replace(/\\n/g, "\n");
    const now = Math.floor(Date.now() / 1000);
    const head = b64(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const body = b64(JSON.stringify({ iat: now - 60, exp: now + 540, iss: this.config.GITHUB_APP_ID }));
    try { return `${head}.${body}.${createSign("RSA-SHA256").update(`${head}.${body}`).sign(key, "base64url")}`; }
    catch { throw new BadRequestException("The Krama GitHub App private key in the server settings is not valid. An administrator must fix GITHUB_APP_PRIVATE_KEY."); }
  }
  private async ghApp(method: string, path: string, body?: unknown) {
    const r = await fetch(`https://api.github.com${path}`, { method, headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "krama", authorization: `Bearer ${this.appJwt()}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20_000) });
    return { status: r.status, ok: r.ok, j: (await r.json().catch(() => ({}))) as Record<string, unknown> };
  }

  /** The installation of the Krama GitHub App that covers this repository, or a message that says how to install it. */
  async appInstallationFor(repoName: string): Promise<string> {
    if (!this.appReady()) throw new BadRequestException("The Krama GitHub App is not set up yet. An administrator needs to create it: the steps are on this page.");
    const r = await this.ghApp("GET", `/repos/${repoName}/installation`);
    if (r.status === 404) throw new BadRequestException(`The Krama GitHub App is not installed on ${repoName}. Ask an owner of the repository (or organisation) to install it here: https://github.com/apps/${this.config.GITHUB_APP_SLUG}/installations/new — then save again.`);
    if (!r.ok) throw new BadRequestException(`GitHub answered ${r.status} when looking for the Krama app on this repository.`);
    return String(r.j.id);
  }
  private async appToken(installationId: string, repoName: string): Promise<Cred> {
    const r = await this.ghApp("POST", `/app/installations/${installationId}/access_tokens`, { repositories: [repoName.split("/")[1]], permissions: { contents: "write", pull_requests: "write", metadata: "read" } });
    if (!r.ok || typeof r.j.token !== "string") throw new BadRequestException(`The Krama GitHub App could not get access to ${repoName} (GitHub answered ${r.status}). Check the app is still installed on it.`);
    return { scheme: "bearer", token: r.j.token };
  }

  // ---------- the credential to use now ----------

  /** The credential for a layer repository, for whichever way it signs in. For OAUTH it is the signed-in person's own account. */
  async credential(user: AuthUser, row: Pick<ProjectLayerRepo, "authMode" | "provider" | "repoName" | "tokenEnc" | "installationId">): Promise<Cred> {
    const azure = row.provider === "AZURE";
    if (row.authMode === "OAUTH") return this.connectedCred(user, azure ? "AZURE" : "GITHUB");
    if (row.authMode === "APP") {
      if (row.provider !== "GITHUB" || !row.installationId) throw new BadRequestException("The Krama GitHub App works with GitHub repositories only. Choose another way to sign in.");
      return this.appToken(row.installationId, row.repoName ?? "");
    }
    const t = this.git.decryptToken(row.tokenEnc);
    if (!t) throw new BadRequestException("Add an access token with permission to write to the repository, or choose another way to sign in.");
    return { scheme: azure ? "basic" : "bearer", token: t };
  }
}
