import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { Prisma, type ProjectGitLink } from "@prisma/client";
import { APP_CONFIG, type AppConfig } from "../config.js";
import type { AuthUser } from "../common/auth-user.js";
import { SecretBox } from "../common/secret-box.js";
import { assertPublicHttps } from "../common/safe-url.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { ProjectsService } from "../projects/projects.service.js";

export type GitProvider = "GITHUB" | "GITLAB" | "AZURE" | "OTHER";
export interface McpInfo { server: string; version: string; tools: { name: string; description: string }[]; testedAt: string }

/** Where a repository link points, worked out from its address. */
export function parseRepo(raw: string): { provider: GitProvider; name: string; url: string } {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new BadRequestException("This is not a valid repository link"); }
  if (u.protocol !== "https:") throw new BadRequestException("Use an https:// repository link");
  if (u.username || u.password) throw new BadRequestException("Do not put a user name, password or token in the link; add the token in the field below");
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const path = u.pathname.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  const parts = path.split("/").filter(Boolean);
  if (host === "github.com") {
    if (parts.length < 2) throw new BadRequestException("A GitHub link looks like https://github.com/owner/repository");
    return { provider: "GITHUB", name: `${parts[0]}/${parts[1]}`, url: `https://github.com/${parts[0]}/${parts[1]}` };
  }
  if (host === "gitlab.com") {
    if (parts.length < 2) throw new BadRequestException("A GitLab link looks like https://gitlab.com/group/project");
    return { provider: "GITLAB", name: parts.join("/"), url: `https://gitlab.com/${parts.join("/")}` };
  }
  if (host === "dev.azure.com" || host.endsWith(".visualstudio.com")) return { provider: "AZURE", name: parts.join("/"), url: `https://${u.hostname}${u.pathname.replace(/\/+$/, "")}` };
  return { provider: "OTHER", name: parts.join("/") || host, url: `https://${u.hostname}${u.pathname.replace(/\/+$/, "")}` };
}

/**
 * The project's git link and optional MCP server. Tokens are checked, then stored encrypted and never returned.
 * Krama only talks to github.com / gitlab.com (and a public MCP address); other hosts are recorded as a link.
 */
@Injectable()
export class GitService {
  private readonly box: SecretBox;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly projects: ProjectsService,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.box = new SecretBox(config.AI_KEY_SECRET ?? config.API_JWT_SECRET, "git-link");
  }

  async row(projectId: string) { return this.prisma.projectGitLink.findUnique({ where: { projectId } }); }

  /** Encrypt or decrypt a repository token for another service (layer repositories). */
  encryptToken(plain: string) { return this.box.encrypt(plain); }
  decryptToken(enc: string | null | undefined) { return this.box.decrypt(enc); }

  /** The decrypted repo token for a server-side call. */
  token(row: ProjectGitLink | null) { return this.box.decrypt(row?.tokenEnc); }

  private view(row: ProjectGitLink | null) {
    if (!row) return { linked: false as const };
    return {
      linked: true as const, provider: row.provider as GitProvider, repoUrl: row.repoUrl, repoName: row.repoName, defaultBranch: row.defaultBranch,
      hasToken: !!row.tokenEnc, tokenHint: row.tokenHint, verifiedAt: row.verifiedAt, canPush: row.canPush,
      mcp: row.mcpUrl ? { name: row.mcpName, url: row.mcpUrl, hasToken: !!row.mcpTokenEnc, tokenHint: row.mcpHint, info: (row.mcpInfo ?? null) as McpInfo | null } : null,
    };
  }

  async status(user: AuthUser, projectId: string) {
    await this.projects.getOrThrow(user, projectId);
    return this.view(await this.row(projectId));
  }

  /** Reads the repository with the token: does it exist, what is its default branch, may the token push. */
  async verify(provider: GitProvider, name: string, token: string | null): Promise<{ defaultBranch: string; canPush: boolean } | null> {
    try {
      if (provider === "GITHUB") {
        const r = await fetch(`https://api.github.com/repos/${name}`, { headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "krama", ...(token ? { authorization: `Bearer ${token}` } : {}) }, signal: AbortSignal.timeout(12_000) });
        if (r.status === 401) throw new BadRequestException("GitHub did not accept this token. Check it has not expired.");
        if (r.status === 403) throw new BadRequestException("GitHub refused this token (rate limit or missing permission).");
        if (r.status === 404) throw new BadRequestException(token ? "GitHub cannot find this repository with this token: check the link, and that the token has access to it." : "GitHub cannot find this repository. If it is private, add an access token.");
        if (!r.ok) return null;
        const j = (await r.json()) as { default_branch?: string; permissions?: { push?: boolean } };
        return { defaultBranch: j.default_branch || "main", canPush: !!j.permissions?.push };
      }
      if (provider === "GITLAB") {
        const r = await fetch(`https://gitlab.com/api/v4/projects/${encodeURIComponent(name)}`, { headers: token ? { "private-token": token } : {}, signal: AbortSignal.timeout(12_000) });
        if (r.status === 401) throw new BadRequestException("GitLab did not accept this token.");
        if (r.status === 404) throw new BadRequestException(token ? "GitLab cannot find this project with this token." : "GitLab cannot find this project. If it is private, add an access token.");
        if (!r.ok) return null;
        const j = (await r.json()) as { default_branch?: string };
        return { defaultBranch: j.default_branch || "main", canPush: false }; // pushing from Krama is GitHub only
      }
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
    }
    return null; // host unreachable or not checked: saved unverified
  }

  async link(user: AuthUser, projectId: string, input: { repoUrl: string; branch?: string; token?: string }) {
    await this.projects.getOrThrow(user, projectId);
    const repo = parseRepo(input.repoUrl);
    const prev = await this.row(projectId);
    const t = input.token?.trim();
    if (t && (t.length < 20 || /\s/.test(t))) throw new BadRequestException("This does not look like an access token");
    const keepToken = !t && prev && prev.repoUrl === repo.url;
    const tokenPlain = t || (keepToken ? this.token(prev) : null);
    const v = await this.verify(repo.provider, repo.name, tokenPlain);
    const data = {
      provider: repo.provider, repoUrl: repo.url, repoName: repo.name,
      defaultBranch: input.branch?.trim() || v?.defaultBranch || prev?.defaultBranch || "main",
      verifiedAt: v ? new Date() : null, canPush: v?.canPush ?? false,
      ...(t ? { tokenEnc: this.box.encrypt(t), tokenHint: t.slice(-4) } : keepToken ? {} : { tokenEnc: null, tokenHint: null }),
      updatedById: user.id,
    };
    await this.prisma.projectGitLink.upsert({ where: { projectId }, create: { tenantId: user.tenantId, projectId, ...data }, update: data });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "git.linked", entityType: "project", entityId: projectId, projectId, data: { provider: repo.provider, repo: repo.name, verified: !!v } });
    return this.view(await this.row(projectId));
  }

  async unlink(user: AuthUser, projectId: string) {
    await this.projects.getOrThrow(user, projectId);
    await this.prisma.projectGitLink.deleteMany({ where: { projectId } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "git.unlinked", entityType: "project", entityId: projectId, projectId, data: {} });
    return this.view(null);
  }

  async test(user: AuthUser, projectId: string) {
    await this.projects.getOrThrow(user, projectId);
    const row = await this.row(projectId);
    if (!row) throw new BadRequestException("Link a repository first");
    const v = await this.verify(row.provider as GitProvider, row.repoName ?? "", this.token(row));
    if (!v) throw new BadRequestException(row.provider === "OTHER" || row.provider === "AZURE" ? "Krama can only check GitHub and GitLab repositories. The link is kept for reference." : "Could not reach the host just now; try again.");
    await this.prisma.projectGitLink.update({ where: { projectId }, data: { verifiedAt: new Date(), canPush: v.canPush } });
    return this.view(await this.row(projectId));
  }

  // ---------- MCP server (Streamable HTTP, JSON-RPC) ----------

  private async rpc(url: string, token: string | null, body: Record<string, unknown>, session?: string) {
    await assertPublicHttps(url, "MCP server");
    const r = await fetch(url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-03-26", ...(session ? { "mcp-session-id": session } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    if (r.status === 401 || r.status === 403) throw new BadRequestException("The MCP server refused the token.");
    if (!r.ok && r.status !== 202) throw new BadRequestException(`The MCP server answered ${r.status}.`);
    const text = (await r.text()).slice(0, 1_000_000);
    let json: { result?: Record<string, unknown>; error?: { message?: string } } | null = null;
    if (r.status !== 202 && text.trim()) {
      const ct = r.headers.get("content-type") ?? "";
      try {
        if (ct.includes("text/event-stream")) {
          const last = text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).filter(Boolean).pop();
          json = last ? JSON.parse(last) : null;
        } else json = JSON.parse(text);
      } catch { throw new BadRequestException("The MCP server did not answer in a form Krama understands."); }
    }
    if (json?.error) throw new BadRequestException(`The MCP server said: ${String(json.error.message ?? "error").slice(0, 200)}`);
    return { result: json?.result ?? null, session: r.headers.get("mcp-session-id") ?? session };
  }

  async saveMcp(user: AuthUser, projectId: string, input: { name?: string; url: string; token?: string }) {
    await this.projects.getOrThrow(user, projectId);
    const row = await this.row(projectId);
    if (!row) throw new BadRequestException("Link the repository first, then add its MCP server");
    await assertPublicHttps(input.url, "MCP server");
    const t = input.token?.trim();
    if (t && (t.length < 8 || /\s/.test(t))) throw new BadRequestException("This does not look like an access token");
    const same = row.mcpUrl === input.url.trim();
    await this.prisma.projectGitLink.update({
      where: { projectId },
      data: { mcpName: input.name?.trim() || "Project MCP", mcpUrl: input.url.trim(), updatedById: user.id, ...(t ? { mcpTokenEnc: this.box.encrypt(t), mcpHint: t.slice(-4) } : same ? {} : { mcpTokenEnc: null, mcpHint: null }), ...(same ? {} : { mcpInfo: Prisma.DbNull }) },
    });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "git.mcp_saved", entityType: "project", entityId: projectId, projectId, data: { host: new URL(input.url.trim()).hostname } });
    return this.testMcp(user, projectId);
  }

  async removeMcp(user: AuthUser, projectId: string) {
    await this.projects.getOrThrow(user, projectId);
    if (await this.row(projectId)) await this.prisma.projectGitLink.update({ where: { projectId }, data: { mcpName: null, mcpUrl: null, mcpTokenEnc: null, mcpHint: null, mcpInfo: Prisma.DbNull } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "git.mcp_removed", entityType: "project", entityId: projectId, projectId, data: {} });
    return this.view(await this.row(projectId));
  }

  /** Connects to the MCP server, asks what it is and which tools it offers, and keeps that for the page. */
  async testMcp(user: AuthUser, projectId: string) {
    await this.projects.getOrThrow(user, projectId);
    const row = await this.row(projectId);
    if (!row?.mcpUrl) throw new BadRequestException("Add the MCP server first");
    const token = this.box.decrypt(row.mcpTokenEnc);
    const init = await this.rpc(row.mcpUrl, token, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "krama", version: "1.0" } } });
    await this.rpc(row.mcpUrl, token, { jsonrpc: "2.0", method: "notifications/initialized" }, init.session ?? undefined).catch(() => undefined);
    const list = await this.rpc(row.mcpUrl, token, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, init.session ?? undefined);
    const si = (init.result?.serverInfo ?? {}) as { name?: string; version?: string };
    const tools = ((list.result?.tools ?? []) as { name?: unknown; description?: unknown }[]).slice(0, 100).map((t) => ({ name: String(t.name ?? "").slice(0, 80), description: String(t.description ?? "").slice(0, 200) })).filter((t) => t.name);
    const info: McpInfo = { server: String(si.name ?? "MCP server").slice(0, 80), version: String(si.version ?? "").slice(0, 40), tools, testedAt: new Date().toISOString() };
    await this.prisma.projectGitLink.update({ where: { projectId }, data: { mcpInfo: info as unknown as Prisma.InputJsonValue } });
    return this.view(await this.row(projectId));
  }
}

