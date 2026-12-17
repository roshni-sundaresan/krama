import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import AdmZip from "adm-zip";
import { consolidateStack, selectedAreas, STACKS, type Architecture, type StackSelection } from "@krama/shared";
import type { AuthUser } from "../common/auth-user.js";
import { cleanCodeFiles, type CodeFile } from "../common/code-bundle.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { ProjectsService } from "../projects/projects.service.js";
import { PacksService } from "../packs/packs.service.js";
import { aiFailureMessage, AiRunService } from "../ai-run/ai-run.module.js";

/** A run still marked running after this long is treated as lost (for example the server restarted). */
const RUN_MAX_MS = 25 * 60_000;
import { GitService } from "./git.service.js";

const MAIN_BRANCHES = /^(main|master|develop|development|release\/.*|prod|production)$/i;

/** Krama-generated project scaffold: generated from the stack and architecture, reviewed, downloaded or pushed to a new branch. */
@Injectable()
export class CodeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly projects: ProjectsService,
    private readonly packs: PacksService,
    private readonly ai: AiRunService,
    private readonly git: GitService,
  ) {}

  async list(user: AuthUser, projectId: string) {
    const project = await this.projects.getOrThrow(user, projectId);
    const [bundles, arch] = await Promise.all([
      this.prisma.projectCodeBundle.findMany({ where: { projectId }, orderBy: { version: "desc" }, take: 20, select: { id: true, version: true, summary: true, stackKey: true, layer: true, layerLabel: true, provider: true, model: true, createdAt: true, pushedBranch: true, pushedUrl: true, prUrl: true, pushedAt: true, files: true } }),
      this.prisma.projectArchitecture.findUnique({ where: { projectId }, select: { architecture: true } }),
    ]);
    return {
      stackKey: project.stackKey, hasArchitecture: !!arch?.architecture, engine: await this.ai.keys.engine(user.id, "codegen"),
      bundles: bundles.map(({ files, ...b }) => ({ ...b, fileCount: (files as unknown as CodeFile[]).length })),
    };
  }

  private async bundle(user: AuthUser, projectId: string, id: string) {
    await this.projects.getOrThrow(user, projectId);
    const b = await this.prisma.projectCodeBundle.findFirst({ where: { id, projectId } });
    if (!b) throw new NotFoundException("Code version not found");
    return b;
  }

  async detail(user: AuthUser, projectId: string, id: string) {
    const b = await this.bundle(user, projectId, id);
    const files = b.files as unknown as CodeFile[];
    return {
      id: b.id, version: b.version, layer: b.layer, layerLabel: b.layerLabel, summary: b.summary, info: b.info, createdAt: b.createdAt, pushedBranch: b.pushedBranch, pushedUrl: b.pushedUrl, prUrl: b.prUrl,
      files: files.map((f) => ({ path: f.path, size: f.content.length })).sort((a, c) => a.path.localeCompare(c.path)),
    };
  }

  async file(user: AuthUser, projectId: string, id: string, path: string) {
    const f = ((await this.bundle(user, projectId, id)).files as unknown as CodeFile[]).find((x) => x.path === path);
    if (!f) throw new NotFoundException("File not found");
    return { path: f.path, content: f.content };
  }

  /**
   * The development layers (technology stacks) code can be generated for, from the areas the architect selected
   * (cloud is infrastructure, not code). With no selection the whole project is one "Full scaffold" layer.
   */
  async layerDefs(projectId: string, stackKey?: string | null): Promise<{ key: string; label: string; technologies: string[] }[]> {
    const row = await this.prisma.projectArchitecture.findUnique({ where: { projectId }, select: { selection: true } });
    const sel = (row?.selection ?? null) as unknown as StackSelection | null;
    const defs = sel && selectedAreas(sel).length ? consolidateStack(sel).filter((a) => a.key !== "cloud") : [];
    if (defs.length) return defs;
    return [{ key: "all", label: "Full scaffold", technologies: [STACKS.find((s) => s.key === stackKey)?.name ?? stackKey ?? "the chosen stack"] }];
  }

  /** Each layer with its latest generated version and its repository, for the Git and code page. */
  async layers(user: AuthUser, projectId: string) {
    const project = await this.projects.getOrThrow(user, projectId);
    const [defs, bundles, repos, run] = await Promise.all([
      this.layerDefs(projectId, project.stackKey),
      this.prisma.projectCodeBundle.findMany({ where: { projectId }, orderBy: { version: "desc" }, take: 60, select: { id: true, version: true, layer: true, summary: true, model: true, createdAt: true, files: true, pushedBranch: true } }),
      this.prisma.projectLayerRepo.findMany({ where: { projectId } }),
      this.prisma.codeGenRun.findFirst({ where: { projectId, status: "RUNNING", startedAt: { gt: new Date(Date.now() - RUN_MAX_MS) } }, select: { layer: true } }),
    ]);
    return defs.map((d) => {
      const mine = bundles.filter((b) => (b.layer ?? "all") === d.key);
      const latest = mine[0];
      const repo = repos.find((r) => r.layer === d.key);
      return {
        ...d,
        versions: mine.map((b) => ({ id: b.id, version: b.version, fileCount: (b.files as unknown as CodeFile[]).length, createdAt: b.createdAt, pushedBranch: b.pushedBranch })),
        latest: latest ? { id: latest.id, version: latest.version, fileCount: (latest.files as unknown as CodeFile[]).length, createdAt: latest.createdAt, model: latest.model, summary: latest.summary } : null,
        running: !!run && (run.layer ?? "all") === d.key,
        repo: repo ? { provider: repo.provider, repoUrl: repo.repoUrl, repoName: repo.repoName, defaultBranch: repo.defaultBranch, branch: repo.branch, hasToken: !!repo.tokenEnc, tokenHint: repo.tokenHint, verifiedAt: repo.verifiedAt, canPush: repo.canPush } : null,
      };
    });
  }

  async generate(user: AuthUser, projectId: string, consent: unknown, change?: string, layerKey?: string) {
    const project = await this.projects.getOrThrow(user, projectId);
    if (!project.stackKey) throw new BadRequestException("Choose the tech stack first: the code is written for it.");
    const row = await this.prisma.projectArchitecture.findUnique({ where: { projectId }, select: { architecture: true, inputs: true, selection: true } });
    const architecture = (row?.architecture ?? null) as Architecture | null;
    if (!architecture) throw new BadRequestException("Draft the architecture first (Architecture tab): the code follows it.");
    const layerDefs = await this.layerDefs(projectId, project.stackKey);
    const layer = layerKey ? layerDefs.find((l) => l.key === layerKey) : layerDefs.length === 1 ? layerDefs[0] : undefined;
    if (layerKey && !layer) throw new BadRequestException("That layer is not part of the selected technology stack.");
    if (!layer && layerDefs.length > 1) throw new BadRequestException("Choose which layer to generate: code is written one technology stack at a time.");
    const engine = await this.ai.keys.assertConsent(user.id, "codegen", consent);
    if (engine.provider === "rules") throw new BadRequestException("Code generation needs a model key: add one on your profile and choose it for “Code generation (project scaffold)”.");
    const stack = STACKS.find((s) => s.key === project.stackKey);
    const [brd, fsd, design, pack] = await Promise.all([
      this.prisma.document.findFirst({ where: { projectId, type: "BRD" }, orderBy: { version: "desc" }, select: { id: true, version: true } }),
      this.prisma.document.findFirst({ where: { projectId, type: "FSD" }, orderBy: { version: "desc" }, select: { version: true, content: true } }),
      this.prisma.document.findFirst({ where: { projectId, type: "UIUX_DESIGN" }, orderBy: { version: "desc" }, select: { content: true } }),
      this.packs.approvedPack(projectId),
    ]);
    // The approved API specification is the contract every layer must follow (backend serves it, frontend and mobile call it, the API layer documents it).
    const apiDoc = await this.prisma.document.findFirst({ where: { projectId, type: "API_SPEC", status: { in: ["APPROVED", "CLIENT_SIGNED_OFF"] } }, orderBy: { version: "desc" }, select: { version: true, content: true } });
    const apiSpec = apiDoc ? (() => {
      const c = apiDoc.content as unknown as { title?: string; baseUrl?: string; auth?: string; endpoints?: { id: string; method: string; path: string; summary: string; functionIds?: string[]; roles?: string[]; request?: { name: string; type: string; required: boolean }[]; response?: { name: string; type: string }[]; errors?: { status: number; code: string }[] }[] };
      return { version: apiDoc.version, baseUrl: c.baseUrl, auth: c.auth, endpoints: (c.endpoints ?? []).slice(0, 150).map((e) => ({ id: e.id, method: e.method, path: e.path, summary: e.summary, functionIds: e.functionIds, roles: e.roles, request: (e.request ?? []).slice(0, 25), response: (e.response ?? []).slice(0, 25), errors: (e.errors ?? []).slice(0, 8) })) };
    })() : null;
    const reqs = brd ? await this.prisma.requirement.findMany({ where: { documentId: brd.id }, orderBy: { code: "asc" }, take: 250, select: { code: true, title: true, type: true } }) : [];
    const f = (fsd?.content ?? null) as { functions?: { id: string; title: string; trigger?: string; steps?: string[]; brdIds?: string[] }[]; screens?: { id: string; title: string; functionIds?: string[] }[]; integrations?: unknown[]; validations?: { id: string; field?: string; rule?: string }[] } | null;
    const screens = ((design?.content as { screens?: { id: string; title: string }[] } | null)?.screens ?? []).slice(0, 80);
    const packRules = (((pack?.content ?? null) as { rules?: { id: string; title: string; text: string; level: string }[] } | null)?.rules ?? [])
      .filter((r) => r.level !== "WARN").slice(0, 120).map((r) => ({ id: r.id, title: r.title, text: r.text.slice(0, 300), level: r.level }));
    const payload = {
      project: { name: project.name, code: project.code, domain: project.domain, platforms: project.platforms, existingProduction: project.existingProduction },
      stack: { key: project.stackKey, name: stack?.name ?? project.stackKey, layers: stack?.layers ?? {}, rationale: project.stackRationale ?? "" },
      architecture: { summary: architecture.summary, layers: architecture.layers, edges: architecture.edges, dataStores: architecture.dataStores, integrations: architecture.integrations, security: architecture.security },
      fsd: f ? { functions: (f.functions ?? []).slice(0, 200).map((x) => ({ id: x.id, title: x.title, trigger: x.trigger, steps: (x.steps ?? []).slice(0, 8), brdIds: x.brdIds })), screens: (f.screens ?? []).slice(0, 120), integrations: (f.integrations ?? []).slice(0, 40), validations: (f.validations ?? []).slice(0, 150) } : null,
      ...(apiSpec ? { apiSpec } : {}), requirements: reqs, designScreens: screens, inputs: (row?.inputs ?? {}) as Record<string, string>, packRules,
      ...(row?.selection && selectedAreas(row.selection as unknown as StackSelection).length ? { selectedStack: consolidateStack(row.selection as unknown as StackSelection) } : {}),
      ...(layer ? { layer: { key: layer.key, label: layer.label, technologies: layer.technologies, ...(layer.key === "all" ? {} : { others: layerDefs.filter((l) => l.key !== layer.key).map((l) => ({ label: l.label, technologies: l.technologies })) }) } } : {}),
      ...(change?.trim() ? { change: change.trim() } : {}),
    };
    const busy = await this.prisma.codeGenRun.findFirst({ where: { projectId, status: "RUNNING", startedAt: { gt: new Date(Date.now() - RUN_MAX_MS) } } });
    if (busy) throw new BadRequestException("A code generation is already running for this project. Wait for it to finish; its progress is shown on this page.");
    const run = await this.prisma.codeGenRun.create({ data: { tenantId: user.tenantId, projectId, startedById: user.id, layer: layer?.key ?? null, model: engine.model ?? null, log: [] } });
    const note = async (kind: "info" | "ok" | "warn" | "error", text: string, stage?: string) => {
      const cur = await this.prisma.codeGenRun.findUnique({ where: { id: run.id }, select: { log: true } });
      const log = [...(((cur?.log ?? []) as unknown) as { at: string; kind: string; text: string }[]), { at: new Date().toISOString(), kind, text }];
      await this.prisma.codeGenRun.update({ where: { id: run.id }, data: { log: log as unknown as Prisma.InputJsonValue, ...(stage ? { stage } : {}) } });
    };
    // The model call takes minutes, so it runs in the background and the page follows the progress.
    void (async () => {
      try {
        await note("ok", `Collected ${[brd ? `BRD v${brd.version}` : null, fsd ? `FSD v${fsd.version}` : null].filter(Boolean).join(", ") || "the project documents"}, the architecture (${architecture.layers.length} layers) and the chosen stack (${stack?.name ?? project.stackKey}).`, "COLLECTING");
        await note("info", `Asking ${engine.model ?? "the model"} to write the scaffold. This is the long step: usually 2 to 10 minutes. You can leave this page; the run continues.`, "WRITING");
        const r = await this.ai.run(user, project, "codegen", "generate_scaffold", payload);
        await note("ok", "The model has answered. Checking and cleaning the files.", "CHECKING");
    const raw = (r.data ?? {}) as { summary?: unknown; files?: unknown; notes?: unknown; runSteps?: unknown };
    const { files, skipped } = cleanCodeFiles(raw.files);
    if (!files.length) throw new BadRequestException(r.error ?? "The model returned no usable files; try again or choose another model for code generation.");
    const stamp = `# Generated by Krama\n\nProject: ${project.name} (${project.code})\nStack: ${stack?.name ?? project.stackKey}\nBased on: ${[brd ? `BRD v${brd.version}` : null, fsd ? `FSD v${fsd.version}` : null, apiSpec ? `API specification v${apiSpec.version}` : null, `architecture of ${architecture.generatedAt.slice(0, 10)}`].filter(Boolean).join(", ")}\nGenerated: ${new Date().toISOString().slice(0, 10)} by ${engine.model ?? engine.provider}\n\nThis is a starting scaffold written by an AI model. Review it like any other code before it is used: run the tests, run the project check in Krama, and read what the guardrails require.\n`;
    if (!files.some((x) => x.path === "KRAMA_GENERATED.md")) files.push({ path: "KRAMA_GENERATED.md", content: stamp });
    const str = (v: unknown, n: number) => (typeof v === "string" ? v.trim().slice(0, n) : "");
    const lines = (v: unknown) => (Array.isArray(v) ? v.map((x) => str(x, 400)).filter(Boolean).slice(0, 30) : []);
    const last = await this.prisma.projectCodeBundle.findFirst({ where: { projectId }, orderBy: { version: "desc" }, select: { version: true } });
    const b = await this.prisma.projectCodeBundle.create({
      data: { tenantId: user.tenantId, projectId, version: (last?.version ?? 0) + 1, stackKey: project.stackKey, layer: layer?.key ?? null, layerLabel: layer?.label ?? null, summary: str(raw.summary, 1500) || `${files.length} files`, files: files as unknown as Prisma.InputJsonValue, info: { notes: lines(raw.notes), runSteps: lines(raw.runSteps), skipped } as unknown as Prisma.InputJsonValue, provider: engine.provider, model: engine.model ?? "", createdById: user.id },
    });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "code.generated", entityType: "project", entityId: projectId, projectId, data: { version: b.version, files: files.length, skipped: skipped.length } });
        await note("ok", `Saved as code version ${b.version}: ${files.length} files${skipped.length ? `, ${skipped.length} left out` : ""}. It is ready to download.`, "DONE");
        await this.prisma.codeGenRun.update({ where: { id: run.id }, data: { status: "DONE", bundleId: b.id, finishedAt: new Date() } });
      } catch (e) {
        const msg = e instanceof BadRequestException ? e.message : aiFailureMessage(e);
        await note("error", msg).catch(() => undefined);
        await this.prisma.codeGenRun.update({ where: { id: run.id }, data: { status: "FAILED", error: msg.slice(0, 1500), finishedAt: new Date() } }).catch(() => undefined);
      }
    })();
    return { runId: run.id, started: true };
  }

  // ---------- editing and regenerating one file ----------

  /** Saves a developer's change to one file of a code version, keeping the generated text so it can be restored. */
  private async storeFile(user: AuthUser, projectId: string, b: { id: string; files: unknown; info: unknown; version: number }, path: string, content: string, how: "edited" | "regenerated") {
    const files = b.files as unknown as CodeFile[];
    const idx = files.findIndex((f) => f.path === path);
    const isNew = idx < 0;
    const checked = cleanCodeFiles([{ path, content }]);
    if (!checked.files.length) throw new BadRequestException(checked.skipped[0] ?? "That file cannot be saved.");
    const total = files.reduce((n, f) => n + f.content.length, 0) - (isNew ? 0 : files[idx]!.content.length) + content.length;
    if (total > 3_000_000) throw new BadRequestException("The code version would be larger than 3 MB.");
    const next = isNew ? [...files, { path, content }] : files.map((f, i) => (i === idx ? { path, content } : f));
    const info = ((b.info ?? {}) as Record<string, unknown>);
    const originals = { ...((info.originals ?? {}) as Record<string, string | null>) };
    if (!(path in originals)) originals[path] = isNew ? null : files[idx]!.content;
    const edited = { ...((info.edited ?? {}) as Record<string, unknown>), [path]: { by: user.id, at: new Date().toISOString(), how } };
    await this.prisma.projectCodeBundle.update({ where: { id: b.id }, data: { files: next as unknown as Prisma.InputJsonValue, info: { ...info, originals, edited } as unknown as Prisma.InputJsonValue } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: how === "edited" ? "code.file_edited" : "code.file_regenerated", entityType: "project", entityId: projectId, projectId, data: { version: b.version, path, size: content.length } });
    return { path, size: content.length };
  }

  async saveFile(user: AuthUser, projectId: string, id: string, path: string, content: string) {
    const b = await this.bundle(user, projectId, id);
    return this.storeFile(user, projectId, b, path, content, "edited");
  }

  /** Puts back the text Krama generated for a file the developer edited or regenerated. */
  async restoreFile(user: AuthUser, projectId: string, id: string, path: string) {
    const b = await this.bundle(user, projectId, id);
    const info = (b.info ?? {}) as Record<string, unknown>;
    const originals = { ...((info.originals ?? {}) as Record<string, string | null>) };
    if (!(path in originals)) throw new BadRequestException("This file has not been changed.");
    const orig = originals[path];
    const files = b.files as unknown as CodeFile[];
    const next = orig === null || orig === undefined ? files.filter((f) => f.path !== path) : files.map((f) => (f.path === path ? { path, content: orig } : f));
    const edited = { ...((info.edited ?? {}) as Record<string, unknown>) };
    delete originals[path]; delete edited[path];
    await this.prisma.projectCodeBundle.update({ where: { id: b.id }, data: { files: next as unknown as Prisma.InputJsonValue, info: { ...info, originals, edited } as unknown as Prisma.InputJsonValue } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "code.file_restored", entityType: "project", entityId: projectId, projectId, data: { version: b.version, path } });
    return { path };
  }

  /** The model rewrites one file of a code version following the developer's request, keeping it consistent with the rest of the layer. */
  async regenerateFile(user: AuthUser, projectId: string, id: string, path: string, change: string, consent: unknown) {
    const project = await this.projects.getOrThrow(user, projectId);
    const b = await this.bundle(user, projectId, id);
    const files = b.files as unknown as CodeFile[];
    const file = files.find((f) => f.path === path);
    if (!file) throw new NotFoundException("File not found in this code version");
    if (!change.trim()) throw new BadRequestException("Say what should change in this file.");
    const engine = await this.ai.keys.assertConsent(user.id, "codegen", consent);
    if (engine.provider === "rules") throw new BadRequestException("Regenerating a file needs a model key: add one on your profile and choose it for “Code generation (project scaffold)”.");
    const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
    const near = files.filter((f) => f.path !== path && f.path.startsWith(dir)).slice(0, 8).map((f) => ({ path: f.path, head: f.content.split("\n").slice(0, 40).join("\n").slice(0, 2500) }));
    const apiDoc = await this.prisma.document.findFirst({ where: { projectId, type: "API_SPEC", status: { in: ["APPROVED", "CLIENT_SIGNED_OFF"] } }, orderBy: { version: "desc" }, select: { content: true } });
    const eps = ((apiDoc?.content ?? null) as { endpoints?: { id: string; method: string; path: string; summary: string }[] } | null)?.endpoints ?? [];
    const stack = STACKS.find((x) => x.key === project.stackKey);
    const payload = {
      project: { name: project.name, code: project.code },
      stack: { key: project.stackKey, name: stack?.name ?? project.stackKey, layers: stack?.layers ?? {} },
      ...(b.layer ? { layer: { key: b.layer, label: b.layerLabel ?? b.layer } } : {}),
      ...(eps.length ? { apiSpec: { endpoints: eps.slice(0, 150).map((e) => ({ id: e.id, method: e.method, path: e.path, summary: e.summary })) } } : {}),
      regenerate: { path, content: file.content, change: change.trim().slice(0, 4000), neighbours: { paths: files.map((f) => f.path).slice(0, 200), near } },
    };
    let r;
    try { r = await this.ai.run(user, project, "codegen", "generate_scaffold", payload); } catch (e) { throw new BadRequestException(aiFailureMessage(e)); }
    const out = cleanCodeFiles(((r.data ?? {}) as { files?: unknown }).files);
    const got = out.files.find((f) => f.path === path) ?? (out.files.length === 1 ? { path, content: out.files[0]!.content } : undefined);
    if (!got) throw new BadRequestException(r.error ?? "The model did not return the file. Try again, or describe the change more precisely.");
    const fresh = await this.bundle(user, projectId, id);
    return this.storeFile(user, projectId, fresh, path, got.content, "regenerated");
  }

  /** The latest generation run (with its progress), for the page to follow. A run the server lost track of is closed as failed. */
  async latestRun(user: AuthUser, projectId: string) {
    await this.projects.getOrThrow(user, projectId);
    const run = await this.prisma.codeGenRun.findFirst({ where: { projectId }, orderBy: { startedAt: "desc" } });
    if (!run) return null;
    if (run.status === "RUNNING" && Date.now() - run.startedAt.getTime() > RUN_MAX_MS) {
      return this.prisma.codeGenRun.update({ where: { id: run.id }, data: { status: "FAILED", error: "The run was interrupted (the server restarted or the model took too long). Start it again.", finishedAt: new Date() } });
    }
    return run;
  }

  async zip(user: AuthUser, projectId: string, id: string) {
    const b = await this.bundle(user, projectId, id);
    const project = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { code: true } });
    const z = new AdmZip();
    for (const f of b.files as unknown as CodeFile[]) z.addFile(f.path, Buffer.from(f.content, "utf8"));
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "code.downloaded", entityType: "project", entityId: projectId, projectId, data: { version: b.version } });
    return { name: `${project.code.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-scaffold-v${b.version}.zip`, type: "application/zip", body: z.toBuffer() };
  }

  /** Pushes the scaffold to a NEW branch of the linked GitHub repository and opens a draft pull request. Never touches the default branch. */
  async push(user: AuthUser, projectId: string, id: string, input: { branch?: string; openPr?: boolean }) {
    const b = await this.bundle(user, projectId, id);
    const link = await this.git.row(projectId);
    if (!link) throw new BadRequestException("Link the repository first.");
    if (link.provider !== "GITHUB") throw new BadRequestException("Pushing from Krama works for GitHub repositories. Download the zip and push it yourself, or link a GitHub repository.");
    const token = this.git.token(link);
    if (!token) throw new BadRequestException("Add an access token with permission to write contents and pull requests to the repository.");
    if (!link.canPush) throw new BadRequestException("Test the connection first: this token has not been confirmed to have write access to the repository.");
    const base = link.defaultBranch;
    let branch = (input.branch?.trim() || `krama/scaffold-v${b.version}`).replace(/^refs\/heads\//, "");
    if (!/^[A-Za-z0-9._/-]{1,80}$/.test(branch) || branch.includes("..") || branch.endsWith("/") || branch.endsWith(".lock")) throw new BadRequestException("Use letters, numbers, dots, dashes and slashes for the branch name.");
    if (branch === base || MAIN_BRANCHES.test(branch)) throw new BadRequestException("Krama never pushes to the main or default branch: choose a new branch name. Merge happens through a pull request.");
    const repo = link.repoName!;
    const gh = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`https://api.github.com/repos/${repo}${path}`, { method, signal: AbortSignal.timeout(30_000), headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "krama", authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      return { status: r.status, ok: r.ok, j };
    };
    const fail = (what: string, r: { status: number; j: Record<string, unknown> }) => new BadRequestException(`GitHub: ${what} failed (${r.status}${typeof r.j.message === "string" ? `: ${r.j.message.slice(0, 160)}` : ""}).`);

    const ref = await gh("GET", `/git/ref/heads/${encodeURIComponent(base).replace(/%2F/g, "/")}`);
    if (ref.status === 404 || ref.status === 409) throw new BadRequestException(`The repository has no “${base}” branch with commits yet. Create the first commit (for example a README) on GitHub, then push again.`);
    if (!ref.ok) throw fail("reading the default branch", ref);
    const baseSha = String((ref.j.object as { sha?: string } | undefined)?.sha ?? "");
    const baseCommit = await gh("GET", `/git/commits/${baseSha}`);
    if (!baseCommit.ok) throw fail("reading the default branch commit", baseCommit);
    const baseTree = String((baseCommit.j.tree as { sha?: string } | undefined)?.sha ?? "");

    const files = b.files as unknown as CodeFile[];
    const entries: { path: string; mode: string; type: string; sha: string }[] = [];
    for (let i = 0; i < files.length; i += 6) {
      const part = await Promise.all(files.slice(i, i + 6).map(async (f) => {
        const r = await gh("POST", "/git/blobs", { content: Buffer.from(f.content, "utf8").toString("base64"), encoding: "base64" });
        if (!r.ok) throw fail(`uploading ${f.path}`, r);
        return { path: f.path, mode: "100644", type: "blob", sha: String(r.j.sha) };
      }));
      entries.push(...part);
    }
    const tree = await gh("POST", "/git/trees", { base_tree: baseTree, tree: entries });
    if (!tree.ok) throw fail("building the file tree", tree);
    const commit = await gh("POST", "/git/commits", { message: `Krama scaffold v${b.version}\n\nGenerated by Krama for ${link.repoName}. Review before merging.`, tree: tree.j.sha, parents: [baseSha] });
    if (!commit.ok) throw fail("creating the commit", commit);
    let made = await gh("POST", "/git/refs", { ref: `refs/heads/${branch}`, sha: commit.j.sha });
    if (made.status === 422) { branch = `${branch}-${Date.now().toString(36)}`.slice(0, 80); made = await gh("POST", "/git/refs", { ref: `refs/heads/${branch}`, sha: commit.j.sha }); }
    if (!made.ok) throw fail("creating the branch", made);

    let prUrl: string | null = null;
    let prNote: string | null = null;
    if (input.openPr !== false) {
      const pr = await gh("POST", "/pulls", { title: `Krama scaffold v${b.version}`, head: branch, base, draft: true, body: `${b.summary}\n\nGenerated by Krama (${b.model}). This is a draft: review it, run the tests and the project check before merging.` });
      if (pr.ok) prUrl = String(pr.j.html_url ?? "");
      else prNote = `The branch was pushed, but the pull request could not be opened (${pr.status}${typeof pr.j.message === "string" ? `: ${pr.j.message.slice(0, 120)}` : ""}).`;
    }
    const url = `${link.repoUrl}/tree/${branch}`;
    await this.prisma.projectCodeBundle.update({ where: { id }, data: { pushedBranch: branch, pushedUrl: url, prUrl, pushedAt: new Date() } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "code.pushed", entityType: "project", entityId: projectId, projectId, data: { version: b.version, repo, branch, pr: !!prUrl } });
    return { branch, url, prUrl, note: prNote };
  }
}
