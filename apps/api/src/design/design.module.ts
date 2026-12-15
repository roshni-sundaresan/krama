import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Injectable, Module, NotFoundException, Param, Patch, Post, Query, Res, UploadedFiles, UseInterceptors } from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { z } from "zod";
import { DESIGN_BASIS_KINDS, DESIGN_STATES, designBasisLabel, draftDesign, normaliseAiDesign, isBrandLight, runDesignRuleChecks, SignoffSchema, type BrandBriefContent, type DesignBasis, type DesignContent, type DesignScreen, type SignoffInput } from "@krama/shared";
import type { Prisma, Project } from "@prisma/client";
import { CurrentUser, RequirePermission, type AuthUser } from "../common/auth-user.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { assertInScope, StageDocs } from "../common/stage-docs.js";
import { footerText, renderFile, type FileFormat } from "../common/render.js";
import { figmaDesignPackage, visualsPackage } from "../common/figma.js";
import { cleanVisualHtml } from "../common/visual.js";
import { readDesignUploads, type UploadedScreen } from "../common/design-import.js";
import { AiRunService } from "../ai-run/ai-run.module.js";

const LABEL = "UI/UX design";
const url = z.string().trim().max(500).refine((v) => v === "" || /^https?:\/\//i.test(v), "Links must start with http:// or https://");
const ScreenSchema = z.object({
  link: url.optional(),
  prototypeLink: url.optional(),
  states: z.object(Object.fromEntries(DESIGN_STATES.map((s) => [s, z.boolean()])) as Record<(typeof DESIGN_STATES)[number], z.ZodBoolean>).optional(),
  tokensOnly: z.boolean().optional(),
  a11yNotes: z.string().max(2000).optional(),
  ready: z.boolean().optional(),
});
const SettingsSchema = z.object({ designSystem: url.optional(), figmaFile: url.optional(), lookAndFeel: z.string().trim().max(2000).optional() });
const FixSchema = z.object({ rule: z.enum(["DES-G01", "DES-G02", "DES-G03", "DES-G05", "DES-G06"]), value: url.optional() });
const NewScreenSchema = z.object({ title: z.string().trim().min(2).max(200), ref: z.string().trim().max(30).optional() });
const DecideSchema = z.object({ decision: z.enum(["APPROVE", "CHANGES"]), note: z.string().max(4000).optional() });

/** A source the design hand-off can start from, shown before the run. Status is informational: drafts are allowed. */
interface BasisSource {
  kind: DesignBasis;
  id?: string;
  version: number | null;
  status: string | null;
  screens: number | null;
  docs?: number;
}
interface Basis extends BasisSource {
  screens: number | null;
  items: { id: string; title: string; functionIds: string[]; designLink?: string }[];
}

@Injectable()
export class DesignService {
  constructor(private readonly s: StageDocs, private readonly ai: AiRunService) {}

  /**
   * The documents a design can be generated from. Approval never gates this: the latest BRD, FSD or brand brief is
   * offered at whatever status it is in, and the intake documents are offered when the project has none yet.
   */
  private async state(project: Project, preferred?: DesignBasis): Promise<{ selected: Basis; sources: BasisSource[] }> {
    const [docs, items] = await Promise.all([
      this.s.prisma.document.findMany({
        where: { projectId: project.id, type: { in: ["FSD", "BRD", "BRAND_BRIEF"] }, status: { not: "SUPERSEDED" } },
        orderBy: { version: "desc" },
      }),
      this.s.prisma.sourceItem.findMany({ where: { projectId: project.id, excludedAt: null }, select: { id: true, maskedText: true } }),
    ]);
    const latest = (type: string) => docs.find((d) => d.type === type);
    const fsd = latest("FSD");
    const brd = latest("BRD");
    const brief = latest("BRAND_BRIEF");
    const base = (kind: DesignBasis) => ({ kind, version: null as number | null, status: null as string | null });
    const none: Basis = { ...base("NONE"), screens: null, items: [] };
    const intake: Basis = { ...base("INTAKE"), screens: null, docs: items.length, items: [] };
    const fromFsd = (d: NonNullable<typeof fsd>): Basis => {
      const screens = this.s.fsdContent(d).screens;
      return { ...base("FSD"), id: d.id, version: d.version, status: d.status, screens: screens.length, items: screens.map((x) => ({ id: x.id, title: x.title, functionIds: x.functionIds, designLink: x.designLink })) };
    };
    const fromBrd = (d: NonNullable<typeof brd>): Basis => ({ ...base("BRD"), id: d.id, version: d.version, status: d.status, screens: null, items: [] });
    const fromBrief = (d: NonNullable<typeof brief>): Basis => {
      const screens = (d.content as unknown as BrandBriefContent).screens;
      return { ...base("BRIEF"), id: d.id, version: d.version, status: d.status, screens: screens.length, items: screens.map((x) => ({ id: x.id, title: x.name, functionIds: [] })) };
    };

    const sources: BasisSource[] = [];
    if (fsd) sources.push({ kind: "FSD", version: fsd.version, status: fsd.status, screens: this.s.fsdContent(fsd).screens.length });
    if (brd) sources.push({ kind: "BRD", version: brd.version, status: brd.status, screens: null });
    if (brief) sources.push({ kind: "BRIEF", version: brief.version, status: brief.status, screens: (brief.content as unknown as BrandBriefContent).screens.length });
    if (items.length) sources.push({ kind: "INTAKE", version: null, status: null, screens: null, docs: items.length });

    if (preferred && preferred !== "NONE") {
      if (preferred === "INTAKE") {
        if (!items.length) throw new ConflictException("There are no intake documents to design from yet");
        return { selected: intake, sources };
      }
      if (preferred === "FSD" && fsd) return { selected: fromFsd(fsd), sources };
      if (preferred === "BRD" && brd) return { selected: fromBrd(brd), sources };
      if (preferred === "BRIEF" && brief) return { selected: fromBrief(brief), sources };
      throw new ConflictException(`There is no ${preferred === "BRIEF" ? "brand brief" : preferred} to design from in this project`);
    }
    // Regenerating or starting again keeps the source the design was first built from, when it still exists.
    const current = preferred ? undefined : await this.s.latest(project.id, "UIUX_DESIGN");
    const remembered = (current?.content as unknown as DesignContent | null)?.basis;
    if (!preferred && remembered === "FSD" && fsd) return { selected: fromFsd(fsd), sources };
    if (!preferred && remembered === "BRD" && brd) return { selected: fromBrd(brd), sources };
    if (!preferred && remembered === "BRIEF" && brief) return { selected: fromBrief(brief), sources };
    if (!preferred && remembered === "INTAKE" && items.length) return { selected: intake, sources };
    // Default: the FSD when there is one, otherwise the BRD, otherwise the design team adds the screens.
    if (isBrandLight(project)) {
      if (brief) return { selected: fromBrief(brief), sources };
      if (fsd) return { selected: fromFsd(fsd), sources };
      if (brd) return { selected: fromBrd(brd), sources };
    } else {
      if (fsd) return { selected: fromFsd(fsd), sources };
      if (brd) return { selected: fromBrd(brd), sources };
    }
    return { selected: none, sources };
  }

  private async checks(projectId: string, c: DesignContent, selected?: Basis) {
    const project = await this.s.prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const b = selected ?? (await this.state(project)).selected;
    // Screen back-links are only meaningful for a fixed screen list (FSD or brand brief); a BRD/intake design defines its own.
    const ids = b.kind === "FSD" || b.kind === "BRIEF" ? b.items.map((x) => x.id) : [];
    return runDesignRuleChecks(c, ids, { accessibilityRequired: project.accessibilityRequired || project.government });
  }

  async workspace(user: AuthUser, projectId: string) {
    const project = await this.s.projects.getOrThrow(user, projectId);
    const { selected: b, sources } = await this.state(project);
    const doc = await this.s.latest(projectId, "UIUX_DESIGN");
    const versions = await this.s.versions(projectId, "UIUX_DESIGN");
    const intakeReady = await this.s.intakeReady(projectId);
    const base = { project, intakeReady, basis: { kind: b.kind, version: b.version ?? null, status: b.status ?? null, screens: b.items.length }, sources, fsd: b.kind === "FSD" ? { id: b.id!, version: b.version!, status: b.status! } : null, versions };
    if (!doc) return { ...base, document: null, findings: [], signoff: null, approvedBy: null };
    const c = doc.content as unknown as DesignContent;
    return { ...base, document: { ...doc, content: c }, findings: await this.checks(doc.projectId, c, b), signoff: await this.s.signoffOf(doc.id), approvedBy: await this.s.userName(doc.approvedById) };
  }

  async start(user: AuthUser, projectId: string, consent?: unknown, feedback?: string, basisKind?: string) {
    const project = await this.s.projects.getOrThrow(user, projectId);
    assertInScope(project, "design", "UI/UX design");
    const wanted = basisKind && (DESIGN_BASIS_KINDS as readonly string[]).includes(basisKind) ? (basisKind as DesignBasis) : undefined;
    const { selected: b } = await this.state(project, wanted);
    if (b.kind === "NONE" || b.kind === "INTAKE") await this.s.assertIntakeReady(projectId);
    await this.s.assertCanCreate(projectId, "UIUX_DESIGN", LABEL);
    const content = draftDesign({ screens: b.items }, b.version ?? 0, b.kind);
    let generation: Record<string, unknown> = { provider: "krama-rules", model: `design-from-${b.kind.toLowerCase()}`, basisVersion: b.version ?? null };
    let aiError: string | undefined;
    let out: typeof content = content;
    // With a document to work from, the model writes a design brief and accessibility notes per screen (Design guardrails applied).
    // From a BRD or the intake documents it also proposes the screens, since neither carries a screen list.
    const wantsAi = (b.kind === "FSD" && content.screens.length > 0) || b.kind === "BRD" || b.kind === "INTAKE";
    if (wantsAi) {
      const engine = await this.ai.keys.assertConsent(user.id, "design", consent);
      const payload: Record<string, unknown> = { basis: b.kind, screens: content.screens.map((x) => ({ scrId: x.scrId, title: x.title, functionIds: x.functionIds })) };
      if (b.kind === "FSD" && b.id) {
        const fsd = await this.s.prisma.document.findUniqueOrThrow({ where: { id: b.id } });
        payload.fsdVersion = fsd.version;
        payload.fsd = this.s.fsdContent(fsd);
      }
      if (b.kind === "BRD" && b.id) {
        const brd = await this.s.prisma.document.findUniqueOrThrow({ where: { id: b.id } });
        payload.brdVersion = brd.version;
        payload.brd = brd.content;
      }
      if (b.kind === "INTAKE") {
        // Masked text only, capped so a large intake pack still fits the model window.
        let budget = 150_000;
        const sources = (await this.s.prisma.sourceItem.findMany({ where: { projectId, excludedAt: null, maskedText: { not: null } }, orderBy: { createdAt: "asc" }, select: { title: true, maskedText: true, docType: true } }))
          .filter((x) => x.maskedText)
          .map((x) => {
            const text = x.maskedText!.slice(0, budget);
            budget -= text.length;
            return { title: x.title, docType: x.docType, text };
          })
          .filter((x) => x.text.length > 0);
        payload.sources = sources;
        if (!sources.length) aiError = "The intake documents have no text to design from yet; add the screens by hand instead.";
      }
      if (engine.provider !== "rules" && !aiError) {
        const r = await this.ai.run(user, project, "design", "draft_design", { ...(feedback?.trim() ? { feedback: feedback.trim() } : {}), ...payload });
        const ai = r.data ? normaliseAiDesign(r.data, content) : null;
        if (ai) { out = ai; generation = { provider: engine.provider, model: engine.model, basisVersion: b.version ?? null }; }
        else aiError = r.error ?? "The model returned no usable design brief";
      } else if (engine.provider === "rules" && !aiError) {
        aiError = b.kind === "FSD"
          ? undefined
          : `Designing from the ${b.kind === "BRD" ? "BRD" : "intake documents"} needs a model key: add one on your profile, or start from the screens you add.`;
      }
    }
    const doc = await this.s.create(user, projectId, "UIUX_DESIGN", LABEL, { ...out, basis: b.kind }, { ...generation, ...(aiError ? { aiError } : {}) }, "DESIGN", "design.started");
    // Final step of every generation: the guardrail check, recorded with the version.
    const guardrailCheck = await this.s.recordCheck(doc.documentId, await this.checks(projectId, { ...out, basis: b.kind }));
    return { ...doc, aiError, guardrailCheck };
  }

  /**
   * Brings in designs the team already has: Krama's "Drawn screens" .zip, single .html files or exported images.
   * Each becomes a screen with a viewable look. With no design yet this starts one, so the upload is the first step.
   */
  async importDesigns(user: AuthUser, projectId: string, files: { originalname: string; buffer: Buffer }[]) {
    if (!files.length) throw new BadRequestException("Choose at least one file: a .zip, .html or image");
    const found = readDesignUploads(files);
    if (!found.screens.length) throw new BadRequestException(found.skipped.length ? `Nothing to show from these files. ${found.skipped.join("; ")}` : "No screens found in the upload");
    const project = await this.s.projects.getOrThrow(user, projectId);
    assertInScope(project, "design", LABEL);
    const prev = await this.s.latest(projectId, "UIUX_DESIGN");
    const merge = (c: DesignContent, list: UploadedScreen[]) => {
      let added = 0, updated = 0;
      const now = new Date().toISOString();
      for (const u of list) {
        const x = c.screens.find((d) => d.title.trim().toLowerCase() === u.title.trim().toLowerCase());
        const visual = { html: u.html, summary: `Uploaded from ${u.source}`.slice(0, 500), generatedAt: now, version: (x?.visual?.version ?? 0) + 1 };
        if (x) { x.visual = visual; updated++; continue; }
        const taken = new Set(c.screens.map((d) => d.id));
        let id = u.id && !taken.has(u.id) ? u.id : "";
        if (!id) { let n = Math.max(0, ...c.screens.map((d) => Number(d.id.split("-")[1]) || 0)) + 1; while (taken.has(`DSN-${String(n).padStart(3, "0")}`)) n++; id = `DSN-${String(n).padStart(3, "0")}`; }
        c.screens.push({ id, scrId: id, title: u.title, functionIds: [], states: { empty: false, loading: false, error: false, success: false }, tokensOnly: false, a11yNotes: "", ready: false, visual });
        added++;
      }
      return { added, updated };
    };
    if (prev) {
      const doc = await this.s.docForUser(user, prev.id, "UIUX_DESIGN", LABEL);
      this.s.assertEditable(doc, LABEL);
      const c = doc.content as unknown as DesignContent;
      if (!c.lookAndFeel && found.lookAndFeel) c.lookAndFeel = found.lookAndFeel;
      if (!c.designSystem && found.designSystem) c.designSystem = found.designSystem;
      const r = merge(c, found.screens);
      await this.s.save(user, doc, c, "design.imported", { ...r, files: files.length });
      return { ...r, skipped: found.skipped, documentId: doc.id, created: false };
    }
    await this.s.assertCanCreate(projectId, "UIUX_DESIGN", LABEL);
    const c: DesignContent = { ...draftDesign({ screens: [] }, 0, "NONE"), basis: "NONE", ...(found.lookAndFeel ? { lookAndFeel: found.lookAndFeel } : {}), ...(found.designSystem ? { designSystem: found.designSystem } : {}) };
    const r = merge(c, found.screens);
    const made = await this.s.create(user, projectId, "UIUX_DESIGN", LABEL, c, { provider: "upload", model: "uploaded-designs", basisVersion: null }, "DESIGN", "design.imported");
    await this.s.recordCheck(made.documentId, await this.checks(projectId, c));
    return { ...r, skipped: found.skipped, documentId: made.documentId, created: true };
  }

  async addScreen(user: AuthUser, id: string, input: { title: string; ref?: string }) {
    const doc = await this.s.docForUser(user, id, "UIUX_DESIGN", LABEL);
    this.s.assertEditable(doc, LABEL);
    const c = doc.content as unknown as DesignContent;
    const n = Math.max(0, ...c.screens.map((x) => Number(x.id.split("-")[1]) || 0)) + 1;
    const dsnId = `DSN-${String(n).padStart(3, "0")}`;
    c.screens.push({ id: dsnId, scrId: input.ref?.toUpperCase() || dsnId, title: input.title, functionIds: [], states: { empty: false, loading: false, error: false, success: false }, tokensOnly: false, a11yNotes: "", ready: false });
    await this.s.save(user, doc, c, "design.screen_added", { dsnId });
    return { id: dsnId };
  }

  async updateScreen(user: AuthUser, id: string, dsnId: string, input: Partial<Omit<DesignScreen, "id" | "scrId">>) {
    const doc = await this.s.docForUser(user, id, "UIUX_DESIGN", LABEL);
    this.s.assertEditable(doc, LABEL);
    const c = doc.content as unknown as DesignContent;
    const x = c.screens.find((d) => d.id === dsnId);
    if (!x) throw new NotFoundException(`${dsnId} not found`);
    Object.assign(x, Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)));
    if (x.link === "") delete x.link;
    if (x.prototypeLink === "") delete x.prototypeLink;
    return this.s.save(user, doc, c, "design.screen_saved", { dsnId });
  }

  async settings(user: AuthUser, id: string, input: { designSystem?: string; figmaFile?: string; lookAndFeel?: string }) {
    const doc = await this.s.docForUser(user, id, "UIUX_DESIGN", LABEL);
    this.s.assertEditable(doc, LABEL);
    const c = doc.content as unknown as DesignContent;
    if (input.designSystem !== undefined) c.designSystem = input.designSystem || undefined;
    if (input.figmaFile !== undefined) c.figmaFile = input.figmaFile || undefined;
    if (input.lookAndFeel !== undefined) c.lookAndFeel = input.lookAndFeel || undefined;
    return this.s.save(user, doc, c, "design.settings_saved", {});
  }

  /** Draws how one screen will look (HTML preview). Works from drafts: no approval is needed. */
  async drawScreen(user: AuthUser, id: string, dsnId: string, consent?: unknown, feedback?: string) {
    const doc = await this.s.docForUser(user, id, "UIUX_DESIGN", LABEL);
    this.s.assertEditable(doc, LABEL);
    const c = doc.content as unknown as DesignContent;
    const x = c.screens.find((d) => d.id === dsnId);
    if (!x) throw new NotFoundException(`${dsnId} not found`);
    const project = await this.s.projects.getOrThrow(user, doc.projectId);
    const engine = await this.ai.keys.assertConsent(user.id, "design", consent);
    if (engine.provider === "rules") throw new BadRequestException("Drawing the screens needs a model key: add one on your profile and choose it for the UI/UX design task.");
    let fields: unknown;
    const fsdDoc = await this.s.prisma.document.findFirst({ where: { projectId: doc.projectId, type: "FSD" }, orderBy: { version: "desc" } });
    if (fsdDoc) fields = this.s.fsdContent(fsdDoc).screens.find((f) => f.id === x.scrId)?.fields;
    const r = await this.ai.run(user, project, "design", "draft_screen_visual", {
      ...(feedback?.trim() ? { feedback: feedback.trim().slice(0, 4000) } : {}),
      screen: { id: x.id, title: x.title, brief: x.brief ?? "", a11yNotes: x.a11yNotes, fields: fields ?? [] },
      lookAndFeel: c.lookAndFeel ?? "Clean, modern and accessible; neutral greys with one strong brand colour.",
      designSystem: c.designSystem ?? "",
      otherScreens: c.screens.filter((d) => d.id !== dsnId).map((d) => d.title).slice(0, 40),
    });
    const html = typeof r.data?.html === "string" ? cleanVisualHtml(r.data.html) : "";
    if (!html || !/<[a-z]/i.test(html)) throw new BadRequestException(r.error ?? "The model returned no usable screen; try again or choose another model for the design task.");
    x.visual = { html, summary: typeof r.data?.summary === "string" ? r.data.summary.slice(0, 500) : undefined, generatedAt: new Date().toISOString(), version: (x.visual?.version ?? 0) + 1 };
    if (c.drawRun?.active) c.drawRun.heartbeat = new Date().toISOString();
    await this.s.save(user, doc, c, "design.screen_drawn", { dsnId, version: x.visual.version });
    return { id: dsnId, version: x.visual.version, html };
  }

  /**
   * Optional Figma link: reads the Figma file linked on the design (with the person's own token) and fills in each
   * screen's frame link by matching the frame name to the screen name. Read-only: nothing is written to Figma.
   */
  async syncFigma(user: AuthUser, id: string) {
    const doc = await this.s.docForUser(user, id, "UIUX_DESIGN", LABEL);
    this.s.assertEditable(doc, LABEL);
    const c = doc.content as unknown as DesignContent;
    const key = /figma\.com\/(?:file|design|proto|board)\/([A-Za-z0-9]+)/i.exec(c.figmaFile ?? "")?.[1];
    if (!key) throw new BadRequestException("Link the Figma file in the design setup first (a figma.com/design/… link).");
    const token = await this.ai.keys.figmaToken(user.id);
    if (!token) throw new BadRequestException("Connect Figma on your profile first (optional: a Figma access token with file read access).");
    const res = await fetch(`https://api.figma.com/v1/files/${key}?depth=2`, { headers: { "X-Figma-Token": token }, signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (!res) throw new BadRequestException("Could not reach Figma; try again.");
    if (res.status === 403 || res.status === 401) throw new BadRequestException("Figma refused the token for this file: use a token from an account that can open it.");
    if (res.status === 404) throw new BadRequestException("Figma could not find this file; check the link.");
    if (!res.ok) throw new BadRequestException(`Figma answered ${res.status}.`);
    const file = (await res.json()) as { document?: { children?: { name: string; children?: { id: string; name: string; type: string }[] }[] } };
    const norm = (v: string) => v.toLowerCase().replace(/^(dsn|scr)-\d+\s*[-·:]?\s*/i, "").replace(/[^a-z0-9]+/g, " ").trim();
    const frames = (file.document?.children ?? []).flatMap((p) => (p.children ?? []).filter((n) => n.type === "FRAME" || n.type === "COMPONENT" || n.type === "SECTION"));
    let matched = 0;
    const missing: string[] = [];
    for (const s of c.screens) {
      const want = norm(s.title);
      const f = frames.find((n) => norm(n.name) === want) ?? frames.find((n) => want && (norm(n.name).includes(want) || want.includes(norm(n.name)) && norm(n.name).length > 3));
      if (!f) { missing.push(s.title); continue; }
      if (!s.link?.trim()) { s.link = `https://www.figma.com/design/${key}?node-id=${f.id.replace(":", "-")}`; matched++; }
    }
    await this.s.save(user, doc, c, "design.figma_synced", { matched, frames: frames.length });
    return { matched, frames: frames.length, missing };
  }

  /** Marks the drawing run as started or finished, so an interrupted run is picked up again where it stopped. */
  async drawRun(user: AuthUser, id: string, active: boolean, total = 0) {
    const doc = await this.s.docForUser(user, id, "UIUX_DESIGN", LABEL);
    this.s.assertEditable(doc, LABEL);
    const c = doc.content as unknown as DesignContent;
    c.drawRun = active ? { active: true, heartbeat: new Date().toISOString(), total } : { active: false, heartbeat: new Date().toISOString(), total: c.drawRun?.total ?? 0 };
    await this.s.prisma.document.update({ where: { id: doc.id }, data: { content: c as unknown as Prisma.InputJsonValue } });
    return { active };
  }

  /** Chat: redraw one page of the latest design with a change request (the approval in the chat is the consent). */
  async redrawFromChat(user: AuthUser, projectId: string, screen: string | undefined, text: string) {
    const doc = await this.s.prisma.document.findFirst({ where: { projectId, type: "UIUX_DESIGN" }, orderBy: { version: "desc" } });
    if (!doc) throw new NotFoundException("There is no design yet; start it on the Design page first");
    const c = doc.content as unknown as DesignContent;
    const key = (screen ?? "").toUpperCase();
    const x = c.screens.find((d) => d.id === key || d.scrId.toUpperCase() === key) ?? (c.screens.length === 1 ? c.screens[0] : undefined);
    if (!x) throw new BadRequestException(`Which page? Name one of: ${c.screens.map((d) => `${d.id} ${d.title}`).slice(0, 12).join("; ")}`);
    const r = await this.drawScreen(user, doc.id, x.id, true, text);
    return { ...r, title: `${x.id} ${x.title}` };
  }

  /** Chat: an overall change to the look and feel, kept in the design setup that every screen is drawn from. */
  async changeLookAndFeel(user: AuthUser, projectId: string, text: string) {
    const doc = await this.s.prisma.document.findFirst({ where: { projectId, type: "UIUX_DESIGN" }, orderBy: { version: "desc" } });
    if (!doc) throw new NotFoundException("There is no design yet; start it on the Design page first");
    const c = doc.content as unknown as DesignContent;
    return this.settings(user, doc.id, { lookAndFeel: [c.lookAndFeel, `Change requested: ${text}`].filter(Boolean).join("\n").slice(-2000) });
  }

  /** Clears one rule for every screen at once: the designer confirms it as a group instead of screen by screen. */
  async fixRule(user: AuthUser, id: string, input: { rule: "DES-G01" | "DES-G02" | "DES-G03" | "DES-G05" | "DES-G06"; value?: string }) {
    const doc = await this.s.docForUser(user, id, "UIUX_DESIGN", LABEL);
    this.s.assertEditable(doc, LABEL);
    const c = doc.content as unknown as DesignContent;
    let changed = 0;
    if (input.rule === "DES-G05") {
      if (!input.value) throw new BadRequestException("Paste the design system link");
      c.designSystem = input.value;
      changed = 1;
    } else if (input.rule === "DES-G03") {
      if (!input.value) throw new BadRequestException("Paste the Figma file or frame link");
      for (const x of c.screens) if (!x.link?.trim()) { x.link = input.value; changed++; }
    } else {
      for (const x of c.screens) {
        if (input.rule === "DES-G01" && !x.tokensOnly) { x.tokensOnly = true; changed++; }
        if (input.rule === "DES-G02" && DESIGN_STATES.some((st) => !x.states[st])) { x.states = { empty: true, loading: true, error: true, success: true }; changed++; }
        if (input.rule === "DES-G06" && !x.ready) { x.ready = true; changed++; }
      }
    }
    await this.s.save(user, doc, c, "design.rule_fixed", { rule: input.rule, changed });
    return { changed };
  }

  async submit(user: AuthUser, id: string, approverId?: string, alsoIds?: string[]) {
    const doc = await this.s.docForUser(user, id, "UIUX_DESIGN", LABEL);
    return this.s.submit(user, doc, LABEL, await this.checks(doc.projectId, doc.content as unknown as DesignContent), "DESIGN-BLOCKED", "design.submitted", approverId, alsoIds);
  }

  async decide(user: AuthUser, id: string, input: { decision: "APPROVE" | "CHANGES"; note?: string }) {
    return this.s.decide(user, await this.s.docForUser(user, id, "UIUX_DESIGN", LABEL), LABEL, input, "design");
  }

  async signoff(user: AuthUser, id: string, input: SignoffInput) {
    return this.s.recordSignoff(user, await this.s.docForUser(user, id, "UIUX_DESIGN", LABEL), LABEL, input, "design.client_signoff_recorded");
  }

  async export(user: AuthUser, id: string, format: FileFormat) {
    const doc = await this.s.docForUser(user, id, "UIUX_DESIGN", LABEL);
    const project = await this.s.prisma.project.findUniqueOrThrow({ where: { id: doc.projectId } });
    const c = doc.content as unknown as DesignContent;
    const yes = (b: boolean) => (b ? "Yes" : "No");
    await this.s.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "document.downloaded", entityType: "document", entityId: id, projectId: doc.projectId, data: { format, version: doc.version, type: "UIUX_DESIGN" } });
    return renderFile(
      {
        title: `${project.name} — UI/UX design hand-off v${doc.version}`,
        subtitle: `${project.clientName} · ${project.code} · Status: ${doc.status.replace(/_/g, " ").toLowerCase()}`,
        meta: [["Project", `${project.name} (${project.code})`], ["Built from", designBasisLabel(c)], ["Design system", c.designSystem ?? "—"], ["Figma file", c.figmaFile ?? "—"], ["Version", String(doc.version)]],
        sections: [
          { heading: "1. Screens", blocks: [{ kind: "table", head: ["ID", "FSD screen", "Design", "States", "Tokens only", "Ready"], widths: [9, 30, 27, 16, 9, 9], rows: c.screens.map((x) => [x.id, `${x.scrId} ${x.title}`, x.link ?? "—", DESIGN_STATES.filter((st) => x.states[st]).join(", ") || "—", yes(x.tokensOnly), yes(x.ready)]) }] },
          { heading: "2. Accessibility notes", blocks: [{ kind: "bullets", items: c.screens.map((x) => `${x.id} ${x.title}: ${x.a11yNotes || "none recorded"}`) }] },
        ],
        footer: footerText({ project: project.code, version: `Design v${doc.version}`, user: user.email }),
      },
      `${project.code}_UIUX_Design_v${doc.version}`,
      format,
    );
  }

  /** Figma hand-off: a plugin package that builds one frame per screen from the design briefs, plus the design data. */
  async visualsExport(user: AuthUser, id: string) {
    const doc = await this.s.docForUser(user, id, "UIUX_DESIGN", LABEL);
    const project = await this.s.prisma.project.findUniqueOrThrow({ where: { id: doc.projectId } });
    const pkg = visualsPackage({ projectName: project.name, projectCode: project.code, version: doc.version, content: doc.content as unknown as DesignContent });
    if (!pkg.count) throw new NotFoundException("No screens are drawn yet; draw them first.");
    await this.s.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "document.downloaded", entityType: "document", entityId: id, projectId: doc.projectId, data: { format: "screens-html", version: doc.version, type: "UIUX_DESIGN" } });
    return pkg;
  }

  async figmaExport(user: AuthUser, id: string) {
    const doc = await this.s.docForUser(user, id, "UIUX_DESIGN", LABEL);
    const project = await this.s.prisma.project.findUniqueOrThrow({ where: { id: doc.projectId } });
    const c = doc.content as unknown as DesignContent;
    await this.s.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "document.downloaded", entityType: "document", entityId: id, projectId: doc.projectId, data: { format: "figma-plugin", version: doc.version, type: "UIUX_DESIGN" } });
    return figmaDesignPackage({ projectName: project.name, projectCode: project.code, version: doc.version, status: doc.status, content: c });
  }
}

@ApiTags("design")
@ApiBearerAuth()
@Controller()
export class DesignController {
  constructor(private readonly d: DesignService) {}

  @Get("projects/:projectId/design")
  workspace(@CurrentUser() u: AuthUser, @Param("projectId") p: string) { return this.d.workspace(u, p); }

  @Post("projects/:projectId/design/start")
  @RequirePermission("design.edit")
  start(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Body() b: { confirmTokens?: boolean; feedback?: string; basis?: string } | undefined) {
    return this.d.start(u, p, b?.confirmTokens, typeof b?.feedback === "string" ? b.feedback.slice(0, 2_000_000) : undefined, typeof b?.basis === "string" ? b.basis.toUpperCase() : undefined);
  }

  @Post("projects/:projectId/design/import")
  @RequirePermission("design.edit")
  @UseInterceptors(FilesInterceptor("file", 60, { limits: { fileSize: 30 * 1024 * 1024 } }))
  importDesigns(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @UploadedFiles() files: Express.Multer.File[] | undefined) { return this.d.importDesigns(u, p, files ?? []); }

  @Patch("design/:id/screens/:dsnId")
  @RequirePermission("design.edit")
  screen(@CurrentUser() u: AuthUser, @Param("id") id: string, @Param("dsnId") dsnId: string, @Body(new ZodPipe(ScreenSchema)) b: z.infer<typeof ScreenSchema>) { return this.d.updateScreen(u, id, dsnId, b); }

  @Post("design/:id/screens/:dsnId/visual")
  @RequirePermission("design.edit")
  visual(@CurrentUser() u: AuthUser, @Param("id") id: string, @Param("dsnId") dsnId: string, @Body() b: { confirmTokens?: boolean; feedback?: string } | undefined) {
    return this.d.drawScreen(u, id, dsnId, b?.confirmTokens, typeof b?.feedback === "string" ? b.feedback : undefined);
  }

  @Post("design/:id/draw-run")
  @RequirePermission("design.edit")
  drawRunState(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() b: { active?: boolean; total?: number }) { return this.d.drawRun(u, id, b?.active === true, Number(b?.total) || 0); }

  @Post("design/:id/figma/sync")
  @RequirePermission("design.edit")
  figmaSync(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.d.syncFigma(u, id); }

  @Post("design/:id/fix")
  @RequirePermission("design.edit")
  fix(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body(new ZodPipe(FixSchema)) b: z.infer<typeof FixSchema>) { return this.d.fixRule(u, id, b); }

  @Post("design/:id/screens")
  @RequirePermission("design.edit")
  addScreen(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body(new ZodPipe(NewScreenSchema)) b: z.infer<typeof NewScreenSchema>) { return this.d.addScreen(u, id, b); }

  @Patch("design/:id/settings")
  @RequirePermission("design.edit")
  settings(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body(new ZodPipe(SettingsSchema)) b: z.infer<typeof SettingsSchema>) { return this.d.settings(u, id, b); }

  @Post("design/:id/submit")
  @HttpCode(200)
  @RequirePermission("design.edit")
  submit(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body() b: { approverId?: string; alsoApproverIds?: string[] } | undefined) { return this.d.submit(u, id, typeof b?.approverId === "string" ? b.approverId : undefined, Array.isArray(b?.alsoApproverIds) ? b.alsoApproverIds.filter((x) => typeof x === "string") : undefined); }

  @Post("design/:id/decision")
  @HttpCode(200)
  @RequirePermission("design.approve")
  decide(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body(new ZodPipe(DecideSchema)) b: z.infer<typeof DecideSchema>) { return this.d.decide(u, id, b); }

  @Post("design/:id/signoff")
  @HttpCode(200)
  @RequirePermission("signoff.record")
  signoff(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body(new ZodPipe(SignoffSchema)) b: SignoffInput) { return this.d.signoff(u, id, b); }

  @Get("design/:id/export")
  async export(@CurrentUser() u: AuthUser, @Param("id") id: string, @Query("format") format: string | undefined, @Res() res: Response) {
    const f = format === "visuals" ? await this.d.visualsExport(u, id) : format === "figma" ? await this.d.figmaExport(u, id) : await this.d.export(u, id, format === "pdf" ? "pdf" : format === "md" ? "md" : "docx");
    res.setHeader("content-type", f.type);
    res.setHeader("content-disposition", `attachment; filename="${f.name}"`);
    res.send(f.body);
  }
}

@Module({ controllers: [DesignController], providers: [DesignService, StageDocs], exports: [DesignService] })
export class DesignModule {}
