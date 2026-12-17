import { BadRequestException, Injectable } from "@nestjs/common";
import type { ProjectLayerRepo } from "@prisma/client";
import type { AuthUser } from "../common/auth-user.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { ProjectsService } from "../projects/projects.service.js";
import { GitService, parseRepo, type GitProvider } from "./git.service.js";
import { GitAuthService, type AuthMode } from "./git-auth.service.js";
import { tokenOf, type CredLike } from "./cred.js";

/** Branches Krama will not commit to directly: work goes to a working branch and reaches these through a pull request. */
export const PROTECTED_BRANCH = /^(main|master|develop|development|release\/.*|prod|production)$/i;

/** The branch name is safe to use as a git ref. */
export function validBranch(b: string) {
  return /^[A-Za-z0-9._/-]{1,80}$/.test(b) && !b.includes("..") && !b.endsWith("/") && !b.endsWith(".lock") && !b.startsWith("/");
}

/** Repository and working branch for each generated layer (frontend, backend, mobile ...). Tokens are checked, stored encrypted and never returned. */
@Injectable()
export class LayerRepoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly projects: ProjectsService,
    private readonly git: GitService,
    private readonly auth: GitAuthService,
  ) {}

  /** Azure DevOps is checked by the push service (its REST API). */
  azure: (repoUrl: string, token: CredLike | null) => Promise<{ defaultBranch: string; canPush: boolean } | null> = async () => null;

  row(projectId: string, layer: string) { return this.prisma.projectLayerRepo.findUnique({ where: { projectId_layer: { projectId, layer } } }); }

  view(r: ProjectLayerRepo | null) {
    if (!r) return null;
    return { layer: r.layer, provider: r.provider as GitProvider, repoUrl: r.repoUrl, repoName: r.repoName, defaultBranch: r.defaultBranch, branch: r.branch, hasToken: !!r.tokenEnc, tokenHint: r.tokenHint, authMode: r.authMode as AuthMode, appInstalled: !!r.installationId, verifiedAt: r.verifiedAt, canPush: r.canPush };
  }

  private cleanLayer(layer: string) {
    if (!/^[a-z0-9_-]{1,40}$/i.test(layer)) throw new BadRequestException("Unknown layer");
    return layer;
  }

  async save(user: AuthUser, projectId: string, layerKey: string, input: { repoUrl: string; branch: string; token?: string; authMode?: AuthMode }) {
    await this.projects.getOrThrow(user, projectId);
    const layer = this.cleanLayer(layerKey);
    const repo = parseRepo(input.repoUrl);
    const branch = input.branch.trim().replace(/^refs\/heads\//, "");
    if (!validBranch(branch)) throw new BadRequestException("Use letters, numbers, dots, dashes and slashes for the branch name.");
    const prev = await this.row(projectId, layer);
    const mode: AuthMode = input.authMode ?? "TOKEN";
    const t = mode === "TOKEN" ? input.token?.trim() : undefined;
    if (t && (t.length < 20 || /\s/.test(t))) throw new BadRequestException("This does not look like an access token");
    const keep = mode === "TOKEN" && !t && prev?.authMode === "TOKEN" && prev.repoUrl === repo.url;
    let cred: CredLike | null = null;
    let installationId: string | null = null;
    if (mode === "OAUTH") {
      if (repo.provider !== "GITHUB" && repo.provider !== "AZURE") throw new BadRequestException("Connecting your account works for GitHub and Azure DevOps repositories.");
      cred = await this.auth.credential(user, { authMode: "OAUTH", provider: repo.provider, repoName: repo.name, tokenEnc: null, installationId: null });
    } else if (mode === "APP") {
      if (repo.provider !== "GITHUB") throw new BadRequestException("The Krama GitHub App works with GitHub repositories. For Azure DevOps use “Connect your account” or an access token.");
      installationId = await this.auth.appInstallationFor(repo.name);
      cred = await this.auth.credential(user, { authMode: "APP", provider: "GITHUB", repoName: repo.name, tokenEnc: null, installationId });
    } else {
      const plain = t || (keep ? this.git.decryptToken(prev!.tokenEnc) : null);
      cred = plain ? (repo.provider === "AZURE" ? plain : { scheme: "bearer", token: plain }) : null;
    }
    const v = repo.provider === "AZURE" ? await this.azure(repo.url, cred) : await this.git.verify(repo.provider, repo.name, cred ? tokenOf(cred) : null);
    const defaultBranch = v?.defaultBranch ?? prev?.defaultBranch ?? "main";
    if (branch === defaultBranch || PROTECTED_BRANCH.test(branch)) throw new BadRequestException(`Krama does not commit to “${branch}”. Choose a working branch (for example develop-krama or krama/${layer}); changes reach ${defaultBranch} through a pull request.`);
    const data = {
      provider: repo.provider, repoUrl: repo.url, repoName: repo.name, defaultBranch, branch, authMode: mode, installationId,
      verifiedAt: v ? new Date() : null, canPush: v?.canPush ?? false,
      ...(t ? { tokenEnc: this.git.encryptToken(t), tokenHint: t.slice(-4) } : keep ? {} : { tokenEnc: null, tokenHint: null }),
      updatedById: user.id,
    };
    const row = await this.prisma.projectLayerRepo.upsert({ where: { projectId_layer: { projectId, layer } }, create: { tenantId: user.tenantId, projectId, layer, ...data }, update: data });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "git.layer_linked", entityType: "project", entityId: projectId, projectId, data: { layer, provider: repo.provider, repo: repo.name, branch, authMode: mode } });
    return this.view(row);
  }

  async test(user: AuthUser, projectId: string, layerKey: string) {
    await this.projects.getOrThrow(user, projectId);
    const row = await this.row(projectId, this.cleanLayer(layerKey));
    if (!row) throw new BadRequestException("Map a repository for this layer first");
    const cred = row.authMode === "TOKEN" && !row.tokenEnc ? null : await this.auth.credential(user, row);
    const v = row.provider === "AZURE" ? await this.azure(row.repoUrl, cred) : await this.git.verify(row.provider as GitProvider, row.repoName ?? "", cred ? tokenOf(cred) : null);
    if (!v) throw new BadRequestException(row.provider === "OTHER" || row.provider === "AZURE" ? "Krama can only check GitHub, GitLab and Azure DevOps repositories. The mapping is kept for reference." : "Could not reach the repository. Try again.");
    const updated = await this.prisma.projectLayerRepo.update({ where: { id: row.id }, data: { verifiedAt: new Date(), canPush: v.canPush, defaultBranch: v.defaultBranch } });
    return this.view(updated);
  }

  async remove(user: AuthUser, projectId: string, layerKey: string) {
    await this.projects.getOrThrow(user, projectId);
    const layer = this.cleanLayer(layerKey);
    await this.prisma.projectLayerRepo.deleteMany({ where: { projectId, layer } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "git.layer_unlinked", entityType: "project", entityId: projectId, projectId, data: { layer } });
    return { ok: true };
  }
}
