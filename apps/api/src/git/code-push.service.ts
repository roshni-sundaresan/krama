import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { createHash } from "node:crypto";
import type { AuthUser } from "../common/auth-user.js";
import type { CodeFile } from "../common/code-bundle.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { ProjectsService } from "../projects/projects.service.js";
import { GitService } from "./git.service.js";
import { LayerRepoService, PROTECTED_BRANCH } from "./layer-repo.service.js";
import { merge3 } from "../common/merge3.js";
import { GitAuthService } from "./git-auth.service.js";
import { schemeOf, tokenOf, type CredLike } from "./cred.js";

export type FileStatus = "new" | "modified" | "unchanged";
const ZERO = "0".repeat(40);

/** The git blob id of some text, so a file can be compared with the repository without downloading it. */
export function blobSha(content: string): string {
  return createHash("sha1").update(`blob ${Buffer.byteLength(content, "utf8")}\0`).update(content, "utf8").digest("hex");
}

interface Remote {
  /** Is the working branch already in the repository. */
  branchExists: boolean;
  /** The commit the push builds on: the branch head, or the default branch head when the branch is new. */
  headSha: string;
  /** File path to its blob id on that commit. */
  tree: Map<string, string>;
  truncated?: boolean;
}

/** Why a repository call failed, in words the developer can act on. */
function explain(host: string, status: number, detail?: string): BadRequestException | ConflictException {
  const d = detail ? ` (${detail.slice(0, 160)})` : "";
  if (status === 401) return new BadRequestException(`${host} did not accept the access token. It may have expired or been revoked: save a new token for this layer.${d}`);
  if (status === 403) return new BadRequestException(`${host} refused this action. The token needs write access to the repository, or the branch is protected by a rule that blocks direct pushes: use another working branch.${d}`);
  if (status === 404) return new BadRequestException(`${host} cannot find the repository or branch with this token. Check the link and that the token can see the repository.${d}`);
  if (status === 409 || status === 422) return new ConflictException(`The branch changed on ${host} while you were working, or the push was not a straight continuation of it. Review the changes again, then push. If it keeps failing, pull the branch and resolve the difference in your own clone.${d}`);
  return new BadRequestException(`${host} answered ${status}.${d}`);
}

/** Review what a generated layer would change in its repository, then commit and push the files the developer picks. */
@Injectable()
export class CodePushService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly projects: ProjectsService,
    private readonly git: GitService,
    private readonly layers: LayerRepoService,
    private readonly auth: GitAuthService,
  ) {}

  private async setup(user: AuthUser, projectId: string, layer: string, bundleId: string) {
    await this.projects.getOrThrow(user, projectId);
    const row = await this.layers.row(projectId, layer);
    if (!row) throw new BadRequestException("Map a repository for this layer first.");
    if (row.provider !== "GITHUB" && row.provider !== "AZURE") throw new BadRequestException("Pushing from Krama works for GitHub and Azure DevOps repositories. Download the zip and push it yourself, or map one of those.");
    const token = await this.auth.credential(user, row);
    if (row.branch === row.defaultBranch || PROTECTED_BRANCH.test(row.branch)) throw new BadRequestException(`Krama does not commit to “${row.branch}”. Choose another working branch for this layer.`);
    const bundle = await this.prisma.projectCodeBundle.findFirst({ where: { id: bundleId, projectId } });
    if (!bundle) throw new NotFoundException("Code version not found");
    if ((bundle.layer ?? "all") !== layer) throw new BadRequestException("This code version belongs to a different layer.");
    return { row, token, bundle, files: bundle.files as unknown as CodeFile[] };
  }

  // ---------- GitHub ----------

  private ghCall(repo: string, token: CredLike) {
    return async (method: string, path: string, body?: unknown) => {
      let r: Response;
      try {
        r = await fetch(`https://api.github.com/repos/${repo}${path}`, { method, signal: AbortSignal.timeout(30_000), headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "krama", authorization: `Bearer ${tokenOf(token)}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      } catch { throw new BadRequestException("Could not reach GitHub. Check the connection and try again."); }
      const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      return { status: r.status, ok: r.ok, j, msg: typeof j.message === "string" ? j.message : undefined };
    };
  }

  private async githubRemote(repo: string, token: CredLike, branch: string, defaultBranch: string): Promise<Remote> {
    const gh = this.ghCall(repo, token);
    const enc = (b: string) => encodeURIComponent(b).replace(/%2F/g, "/");
    let ref = await gh("GET", `/git/ref/heads/${enc(branch)}`);
    const branchExists = ref.ok;
    if (!branchExists) {
      if (ref.status !== 404) throw explain("GitHub", ref.status, ref.msg);
      ref = await gh("GET", `/git/ref/heads/${enc(defaultBranch)}`);
      if (ref.status === 404 || ref.status === 409) throw new BadRequestException(`The repository has no “${defaultBranch}” branch with commits yet. Create the first commit (for example a README) on GitHub, then try again.`);
      if (!ref.ok) throw explain("GitHub", ref.status, ref.msg);
    }
    const headSha = String((ref.j.object as { sha?: string } | undefined)?.sha ?? "");
    const commit = await gh("GET", `/git/commits/${headSha}`);
    if (!commit.ok) throw explain("GitHub", commit.status, commit.msg);
    const treeSha = String((commit.j.tree as { sha?: string } | undefined)?.sha ?? "");
    const tree = await gh("GET", `/git/trees/${treeSha}?recursive=1`);
    if (!tree.ok) throw explain("GitHub", tree.status, tree.msg);
    const map = new Map<string, string>();
    for (const t of (tree.j.tree as { path: string; type: string; sha: string }[] | undefined) ?? []) if (t.type === "blob") map.set(t.path, t.sha);
    return { branchExists, headSha, tree: map, truncated: !!tree.j.truncated };
  }

  private async githubPush(repo: string, token: CredLike, branch: string, remote: Remote, picked: CodeFile[], message: string) {
    const gh = this.ghCall(repo, token);
    const entries: { path: string; mode: string; type: string; sha: string }[] = [];
    for (let i = 0; i < picked.length; i += 6) {
      const part = await Promise.all(picked.slice(i, i + 6).map(async (f) => {
        const r = await gh("POST", "/git/blobs", { content: Buffer.from(f.content, "utf8").toString("base64"), encoding: "base64" });
        if (!r.ok) throw explain("GitHub", r.status, r.msg ?? `uploading ${f.path}`);
        return { path: f.path, mode: "100644", type: "blob", sha: String(r.j.sha) };
      }));
      entries.push(...part);
    }
    const head = await gh("GET", `/git/commits/${remote.headSha}`);
    if (!head.ok) throw explain("GitHub", head.status, head.msg);
    const tree = await gh("POST", "/git/trees", { base_tree: (head.j.tree as { sha: string }).sha, tree: entries });
    if (!tree.ok) throw explain("GitHub", tree.status, tree.msg);
    const commit = await gh("POST", "/git/commits", { message, tree: tree.j.sha, parents: [remote.headSha] });
    if (!commit.ok) throw explain("GitHub", commit.status, commit.msg);
    const sha = String(commit.j.sha);
    const moved = remote.branchExists
      ? await gh("PATCH", `/git/refs/heads/${encodeURIComponent(branch).replace(/%2F/g, "/")}`, { sha, force: false })
      : await gh("POST", "/git/refs", { ref: `refs/heads/${branch}`, sha });
    if (!moved.ok) throw explain("GitHub", moved.status, moved.msg);
    return sha;
  }

  // ---------- Azure DevOps ----------

  /** The repositories API address of an Azure DevOps link such as https://dev.azure.com/org/project/_git/repo. */
  azureApi(repoUrl: string) {
    const u = new URL(repoUrl);
    const parts = u.pathname.split("/").filter(Boolean);
    const gi = parts.indexOf("_git");
    if (gi < 1 || !parts[gi + 1]) throw new BadRequestException("An Azure DevOps link looks like https://dev.azure.com/organisation/project/_git/repository");
    return `${u.origin}/${parts.slice(0, gi).join("/")}/_apis/git/repositories/${parts[gi + 1]}`;
  }

  private azCall(api: string, token: CredLike) {
    return async (method: string, path: string, body?: unknown) => {
      let r: Response;
      try {
        r = await fetch(`${api}${path}${path.includes("?") ? "&" : "?"}api-version=7.1`, { method, redirect: "manual", signal: AbortSignal.timeout(30_000), headers: { accept: "application/json", authorization: schemeOf(token) === "bearer" ? `Bearer ${tokenOf(token)}` : `Basic ${Buffer.from(`:${tokenOf(token)}`).toString("base64")}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      } catch { throw new BadRequestException("Could not reach Azure DevOps. Check the connection and try again."); }
      // A rejected token is answered with a sign-in page (203 or a redirect) rather than 401.
      if (r.status === 203 || (r.status >= 300 && r.status < 400)) throw explain("Azure DevOps", 401);
      const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      return { status: r.status, ok: r.ok, j, msg: typeof j.message === "string" ? j.message : undefined };
    };
  }

  /** Reads the repository with the token for the connection test: the default branch, and that the token works. */
  async azureVerify(repoUrl: string, token: CredLike | null): Promise<{ defaultBranch: string; canPush: boolean } | null> {
    if (!token) return null;
    const call = this.azCall(this.azureApi(repoUrl), token);
    const r = await call("GET", "");
    if (!r.ok) throw explain("Azure DevOps", r.status, r.msg);
    const def = typeof r.j.defaultBranch === "string" ? r.j.defaultBranch.replace(/^refs\/heads\//, "") : "main";
    // Write access is confirmed by the push itself; reading works with this token.
    return { defaultBranch: def, canPush: true };
  }

  private async azureRemote(api: string, token: CredLike, branch: string, defaultBranch: string): Promise<Remote> {
    const call = this.azCall(api, token);
    const refOf = async (b: string) => {
      const r = await call("GET", `/refs?filter=heads/${encodeURIComponent(b).replace(/%2F/g, "/")}`);
      if (!r.ok) throw explain("Azure DevOps", r.status, r.msg);
      return ((r.j.value as { name: string; objectId: string }[] | undefined) ?? []).find((x) => x.name === `refs/heads/${b}`)?.objectId ?? null;
    };
    let headSha = await refOf(branch);
    const branchExists = !!headSha;
    if (!headSha) {
      headSha = await refOf(defaultBranch);
      if (!headSha) throw new BadRequestException(`The repository has no “${defaultBranch}” branch with commits yet. Make an initial commit in Azure DevOps, then try again.`);
    }
    const items = await call("GET", `/items?scopePath=/&recursionLevel=Full&versionDescriptor.versionType=commit&versionDescriptor.version=${headSha}`);
    if (!items.ok) throw explain("Azure DevOps", items.status, items.msg);
    const map = new Map<string, string>();
    for (const it of (items.j.value as { path: string; objectId: string; gitObjectType?: string; isFolder?: boolean }[] | undefined) ?? []) if (!it.isFolder && it.gitObjectType !== "tree") map.set(it.path.replace(/^\//, ""), it.objectId);
    return { branchExists, headSha, tree: map };
  }

  private async azurePush(api: string, token: CredLike, branch: string, defaultBranch: string, remote: Remote, picked: CodeFile[], message: string) {
    const call = this.azCall(api, token);
    let old = remote.headSha;
    if (!remote.branchExists) {
      const made = await call("POST", "/refs", [{ name: `refs/heads/${branch}`, oldObjectId: ZERO, newObjectId: remote.headSha }]);
      if (!made.ok) throw explain("Azure DevOps", made.status, made.msg);
      const failed = ((made.j.value as { success?: boolean; customMessage?: string }[] | undefined) ?? []).find((x) => x.success === false);
      if (failed) throw new BadRequestException(`Azure DevOps could not create the branch ${branch}${failed.customMessage ? `: ${failed.customMessage.slice(0, 160)}` : ""}.`);
    }
    const changes = picked.map((f) => ({ changeType: remote.tree.has(f.path) ? "edit" : "add", item: { path: `/${f.path}` }, newContent: { content: f.content, contentType: "rawtext" } }));
    const r = await call("POST", "/pushes", { refUpdates: [{ name: `refs/heads/${branch}`, oldObjectId: old }], commits: [{ comment: message, changes }] });
    if (!r.ok) throw explain("Azure DevOps", r.status, r.msg);
    return String(((r.j.commits as { commitId?: string }[] | undefined) ?? [])[0]?.commitId ?? "");
  }

  // ---------- review and push ----------

  private async remote(row: { provider: string; repoName: string | null; repoUrl: string; branch: string; defaultBranch: string }, token: CredLike): Promise<Remote> {
    return row.provider === "GITHUB" ? this.githubRemote(row.repoName ?? "", token, row.branch, row.defaultBranch) : this.azureRemote(this.azureApi(row.repoUrl), token, row.branch, row.defaultBranch);
  }

  /** What pushing this code version would change on the layer's working branch (or on a new branch made from the default one). */
  async changes(user: AuthUser, projectId: string, layer: string, bundleId: string) {
    const { row, token, files } = await this.setup(user, projectId, layer, bundleId);
    const remote = await this.remote(row, token);
    const list = files.map((f) => ({ path: f.path, size: f.content.length, status: (!remote.tree.has(f.path) ? "new" : remote.tree.get(f.path) === blobSha(f.content) ? "unchanged" : "modified") as FileStatus })).sort((a, b) => a.path.localeCompare(b.path));
    return {
      repo: row.repoName ?? row.repoUrl, provider: row.provider, branch: row.branch, defaultBranch: row.defaultBranch, branchExists: remote.branchExists, head: remote.headSha,
      counts: { new: list.filter((x) => x.status === "new").length, modified: list.filter((x) => x.status === "modified").length, unchanged: list.filter((x) => x.status === "unchanged").length },
      files: list, ...(remote.truncated ? { note: "The repository is very large; some existing files may not have been compared." } : {}),
    };
  }

  /** One file: what the repository has now and what Krama would commit, so the developer can read the difference. */
  async fileDiff(user: AuthUser, projectId: string, layer: string, bundleId: string, path: string) {
    const { row, token, files } = await this.setup(user, projectId, layer, bundleId);
    const file = files.find((f) => f.path === path);
    if (!file) throw new NotFoundException("File not found in this code version");
    const remote = await this.remote(row, token);
    const sha = remote.tree.get(path);
    let old: string | null = null;
    if (sha) {
      if (row.provider === "GITHUB") {
        const r = await this.ghCall(row.repoName ?? "", token)("GET", `/git/blobs/${sha}`);
        if (!r.ok) throw explain("GitHub", r.status, r.msg);
        old = Buffer.from(String(r.j.content ?? ""), "base64").toString("utf8");
      } else {
        const r = await this.azCall(this.azureApi(row.repoUrl), token)("GET", `/items?path=${encodeURIComponent(`/${path}`)}&includeContent=true&$format=json&versionDescriptor.versionType=commit&versionDescriptor.version=${remote.headSha}`);
        if (!r.ok) throw explain("Azure DevOps", r.status, r.msg);
        old = String(r.j.content ?? "");
      }
    }
    return { path, branch: row.branch, branchExists: remote.branchExists, status: (old === null ? "new" : old === file.content ? "unchanged" : "modified") as FileStatus, old: old === null ? null : old.slice(0, 400_000), next: file.content };
  }

  /** One file as it was at a given commit (null when it did not exist there). */
  private async fileAt(row: { provider: string; repoName: string | null; repoUrl: string }, token: CredLike, path: string, commit: string): Promise<string | null> {
    if (row.provider === "GITHUB") {
      const gh = this.ghCall(row.repoName ?? "", token);
      const r = await gh("GET", `/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${commit}`);
      if (r.status === 404) return null;
      if (!r.ok) throw explain("GitHub", r.status, r.msg);
      if (typeof r.j.content === "string" && r.j.content) return Buffer.from(r.j.content, "base64").toString("utf8");
      const b = await gh("GET", `/git/blobs/${String(r.j.sha)}`);
      if (!b.ok) throw explain("GitHub", b.status, b.msg);
      return Buffer.from(String(b.j.content ?? ""), "base64").toString("utf8");
    }
    const r = await this.azCall(this.azureApi(row.repoUrl), token)("GET", `/items?path=${encodeURIComponent(`/${path}`)}&includeContent=true&$format=json&versionDescriptor.versionType=commit&versionDescriptor.version=${commit}`);
    if (r.status === 404) return null;
    if (!r.ok) throw explain("Azure DevOps", r.status, r.msg);
    return String(r.j.content ?? "");
  }

  /**
   * The branch has moved since the developer reviewed it. For each selected file the repository changed, combine Krama's
   * version with the repository's: a file only Krama changed is taken as is; a file both changed is merged line by line.
   * Where both changed the same lines the policy decides: stop and list them, keep Krama's lines, or keep the repository's.
   */
  private async reconcile(row: { provider: string; repoName: string | null; repoUrl: string }, token: CredLike, remote: Remote, oldHead: string, picked: CodeFile[], policy: "stop" | "ours" | "theirs") {
    const out: CodeFile[] = [];
    const merged: string[] = [];
    const resolved: string[] = [];
    const conflicts: string[] = [];
    for (const f of picked) {
      const theirsSha = remote.tree.get(f.path);
      if (!theirsSha || theirsSha === blobSha(f.content)) { out.push(f); continue; }
      const [base, theirs] = await Promise.all([this.fileAt(row, token, f.path, oldHead), this.fileAt(row, token, f.path, remote.headSha)]);
      if (theirs === null) { out.push(f); continue; }
      if (base === theirs) { out.push(f); continue; } // the repository did not touch it
      const m = merge3(base ?? "", f.content, theirs);
      if (!m.conflict) { out.push({ ...f, content: m.text }); merged.push(f.path); continue; }
      if (policy === "ours") { out.push(f); resolved.push(f.path); continue; }
      if (policy === "theirs") { resolved.push(f.path); continue; }
      conflicts.push(f.path);
    }
    if (conflicts.length) throw new ConflictException(`The branch changed, and these files were changed in the repository on the same lines as Krama's version: ${conflicts.slice(0, 8).join(", ")}${conflicts.length > 8 ? ` and ${conflicts.length - 8} more` : ""}. Untick them, or push again choosing to keep Krama's lines or the repository's lines for conflicts.`);
    return { files: out, merged, resolved };
  }

  async push(user: AuthUser, projectId: string, layer: string, input: { bundleId: string; paths: string[]; message: string; expectedHead?: string; onMoved?: "stop" | "merge"; conflictPolicy?: "stop" | "ours" | "theirs" }) {
    const { row, token, bundle, files } = await this.setup(user, projectId, layer, input.bundleId);
    const want = new Set(input.paths);
    const picked = files.filter((f) => want.has(f.path));
    if (!picked.length) throw new BadRequestException("Select at least one file to commit.");
    const message = input.message.trim();
    if (!message) throw new BadRequestException("Enter a commit message.");
    const repo = row.repoName ?? row.repoUrl;
    const record = (status: "PUSHED" | "FAILED", extra: { commitSha?: string; commitUrl?: string; error?: string }) =>
      this.prisma.codePush.create({ data: { tenantId: user.tenantId, projectId, layer, bundleId: bundle.id, provider: row.provider, repo, branch: row.branch, status, message: message.slice(0, 500), fileCount: picked.length, createdById: user.id, ...extra } });
    try {
      const remote = await this.remote(row, token);
      let candidates = picked;
      let merged: string[] = [];
      let resolved: string[] = [];
      if (input.expectedHead && input.expectedHead !== remote.headSha) {
        if (input.onMoved !== "merge") throw new ConflictException(`The branch changed since you reviewed it (new commits arrived on ${row.branch}). Review the changes again, or push again choosing to merge automatically.`);
        const r = await this.reconcile(row, token, remote, input.expectedHead, picked, input.conflictPolicy ?? "stop");
        candidates = r.files; merged = r.merged; resolved = r.resolved;
      }
      const changed = candidates.filter((f) => remote.tree.get(f.path) !== blobSha(f.content));
      if (!changed.length) throw new BadRequestException("The selected files are already identical in the repository. Nothing to commit.");
      const full = `${message}\n\nGenerated by Krama (${layer}, code v${bundle.version}).`;
      const sha = row.provider === "GITHUB"
        ? await this.githubPush(row.repoName ?? "", token, row.branch, remote, changed, full)
        : await this.azurePush(this.azureApi(row.repoUrl), token, row.branch, row.defaultBranch, remote, changed, full);
      const commitUrl = row.provider === "GITHUB" ? `${row.repoUrl}/commit/${sha}` : `${row.repoUrl}/commit/${sha}`;
      await record("PUSHED", { commitSha: sha, commitUrl });
      await this.prisma.projectCodeBundle.update({ where: { id: bundle.id }, data: { pushedBranch: row.branch, pushedUrl: `${row.repoUrl}${row.provider === "GITHUB" ? `/tree/${row.branch}` : `?version=GB${encodeURIComponent(row.branch)}`}`, pushedAt: new Date() } });
      await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "code.committed", entityType: "project", entityId: projectId, projectId, data: { layer, version: bundle.version, repo, branch: row.branch, files: changed.length, commit: sha.slice(0, 10), merged: merged.length, resolved: resolved.length } });
      return { ok: true, commitSha: sha, commitUrl, branch: row.branch, files: changed.length, skippedIdentical: picked.length - changed.length, merged, resolved };
    } catch (e) {
      const msg = e instanceof Error ? e.message : "The push failed.";
      await record("FAILED", { error: msg.slice(0, 1500) }).catch(() => undefined);
      throw e;
    }
  }

  async history(user: AuthUser, projectId: string, layer: string) {
    await this.projects.getOrThrow(user, projectId);
    return this.prisma.codePush.findMany({ where: { projectId, layer }, orderBy: { createdAt: "desc" }, take: 10 });
  }
}
