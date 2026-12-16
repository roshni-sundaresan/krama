import { BadRequestException, Body, Controller, Get, HttpCode, Injectable, Module, Param, Put, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { footerText, renderFile, type Block, type FileFormat, type RenderDoc, type RenderSection } from "../common/render.js";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { ARCH_INPUT_FIELDS, consolidateStack, layoutArchitecture, normaliseArchitecture, normaliseSelection, normaliseStackRecommendation, selectedAreas, STACKS, type ArchInputs, type Architecture, type StackRecommendation, type StackSelection } from "@krama/shared";
import { CurrentUser, RequirePermission, type AuthUser } from "../common/auth-user.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { ProjectsService } from "../projects/projects.service.js";
import { AiRunService } from "../ai-run/ai-run.module.js";

const KEYS = ARCH_INPUT_FIELDS.map((f) => f.key);
const InputsSchema = z.object({ inputs: z.record(z.string().max(60), z.string().max(6000)) });
const SelectionSchema = z.object({
  areas: z.array(z.string().max(40)).max(20),
  customAreas: z.array(z.object({ key: z.string().max(40).optional(), label: z.string().trim().max(80) })).max(6).default([]),
  picks: z.record(z.string().max(40), z.array(z.object({ name: z.string().trim().max(120), source: z.enum(["AI", "CUSTOM"]).default("AI"), note: z.string().trim().max(400).optional() })).max(8)).default({}),
});
const GenSchema = z.object({ confirmTokens: z.boolean().optional(), change: z.string().trim().max(4000).optional() });

/**
 * Tech Architect workspace: what the architect tells Krama (inputs), Krama's stack recommendation from the BRD, FSD and
 * designs, and the end-to-end architecture for the chosen stack. Choosing the stack itself stays on the packs service.
 */
@Injectable()
export class ArchitectureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly projects: ProjectsService,
    private readonly ai: AiRunService,
  ) {}

  private async docs(projectId: string) {
    const [brd, fsd, design] = await Promise.all([
      this.prisma.document.findFirst({ where: { projectId, type: "BRD" }, orderBy: { version: "desc" }, select: { id: true, version: true } }),
      this.prisma.document.findFirst({ where: { projectId, type: "FSD" }, orderBy: { version: "desc" }, select: { version: true, content: true } }),
      this.prisma.document.findFirst({ where: { projectId, type: "UIUX_DESIGN" }, orderBy: { version: "desc" }, select: { content: true } }),
    ]);
    const screens = ((design?.content as { screens?: { id: string; title: string; brief?: string }[] } | null)?.screens ?? []);
    return { brd, fsd, screens };
  }

  async get(user: AuthUser, projectId: string) {
    const project = await this.projects.getOrThrow(user, projectId);
    const [row, d] = await Promise.all([this.prisma.projectArchitecture.findUnique({ where: { projectId } }), this.docs(projectId)]);
    return {
      inputs: (row?.inputs ?? {}) as ArchInputs,
      recommendation: (row?.recommendation ?? null) as StackRecommendation | null,
      architecture: (row?.architecture ?? null) as Architecture | null,
      selection: (row?.selection ?? null) as StackSelection | null,
      stackKey: project.stackKey,
      basis: { brd: d.brd?.version ?? null, fsd: d.fsd?.version ?? null, designScreens: d.screens.length },
      engine: await this.ai.keys.engine(user.id, "architecture"),
      updatedAt: row?.updatedAt ?? null,
    };
  }

  private save(user: AuthUser, projectId: string, data: { inputs?: ArchInputs; recommendation?: StackRecommendation; architecture?: Architecture }) {
    const json = {
      ...(data.inputs ? { inputs: data.inputs as unknown as Prisma.InputJsonValue } : {}),
      ...(data.recommendation ? { recommendation: data.recommendation as unknown as Prisma.InputJsonValue } : {}),
      ...(data.architecture ? { architecture: data.architecture as unknown as Prisma.InputJsonValue } : {}),
    };
    return this.prisma.projectArchitecture.upsert({ where: { projectId }, create: { tenantId: user.tenantId, projectId, updatedById: user.id, ...json }, update: { updatedById: user.id, ...json } });
  }

  private async currentSelection(projectId: string): Promise<StackSelection | null> {
    return ((await this.prisma.projectArchitecture.findUnique({ where: { projectId }, select: { selection: true } }))?.selection ?? null) as StackSelection | null;
  }

  /** Saves the development areas and the technologies picked in each. Any change reopens a finalised stack. */
  async saveSelection(user: AuthUser, projectId: string, raw: unknown) {
    await this.projects.getOrThrow(user, projectId);
    const prev = await this.currentSelection(projectId);
    const sel = normaliseSelection(raw, null);
    if (!sel.areas.length && !sel.customAreas.length) throw new BadRequestException("Select at least one development area.");
    await this.prisma.projectArchitecture.upsert({
      where: { projectId },
      create: { tenantId: user.tenantId, projectId, updatedById: user.id, selection: sel as unknown as Prisma.InputJsonValue },
      update: { updatedById: user.id, selection: sel as unknown as Prisma.InputJsonValue },
    });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "architecture.selection_saved", entityType: "project", entityId: projectId, projectId, data: { areas: sel.areas.length + sel.customAreas.length, reopened: !!prev?.finalisedAt } });
    return sel;
  }

  /** The architect finalises the proposed stack: every selected area needs at least one technology. */
  async finalise(user: AuthUser, projectId: string) {
    await this.projects.getOrThrow(user, projectId);
    const sel = await this.currentSelection(projectId);
    if (!sel || !selectedAreas(sel).length) throw new BadRequestException("Select the development areas first.");
    const empty = selectedAreas(sel).filter((a) => !(sel.picks[a.key] ?? []).length).map((a) => a.label);
    if (empty.length) throw new BadRequestException(`Choose at least one technology for: ${empty.join(", ")}.`);
    const done: StackSelection = { ...sel, finalisedAt: new Date().toISOString(), finalisedBy: user.name };
    await this.prisma.projectArchitecture.update({ where: { projectId }, data: { updatedById: user.id, selection: done as unknown as Prisma.InputJsonValue } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "architecture.stack_finalised", entityType: "project", entityId: projectId, projectId, data: { stack: consolidateStack(done).map((a) => `${a.label}: ${a.technologies.join(", ")}`) } });
    return done;
  }

  /**
   * The architecture as a Word or PDF file. "simple" is the one-page picture (stack, layers, key risks); "detailed"
   * adds every component, connection, data store, integration, security, deployment and non-functional measure.
   * "explain" adds what each part does and the step-by-step flows, with a short note on how to read each section.
   */
  async export(user: AuthUser, projectId: string, level: "simple" | "detailed", explain: boolean, format: FileFormat) {
    const project = await this.projects.getOrThrow(user, projectId);
    const row = await this.prisma.projectArchitecture.findUnique({ where: { projectId } });
    const arch = (row?.architecture ?? null) as Architecture | null;
    if (!arch) throw new BadRequestException("There is no architecture to download yet: draft it first.");
    const sel = (row?.selection ?? null) as StackSelection | null;
    const name = new Map(arch.layers.flatMap((l) => l.components.map((c) => [c.id, c.name] as const)));
    const detailed = level === "detailed";
    const note = (text: string): Block[] => (explain ? [{ kind: "p", text, muted: true }] : []);
    const sections: RenderSection[] = [];
    sections.push({ heading: "Overview", blocks: [{ kind: "p", text: arch.summary }, ...note("This is the short version of the design: what the system is made of and how it fits the project's requirements.")] });
    sections.push({ heading: "Architecture diagram", blocks: [
      ...note(detailed ? "Every component with its technology, and the connections between them. Layers run from what the user touches (top) to data and platform (bottom)." : "One box per layer, from what the user touches (top) down to data and platform (bottom). The detailed version shows every component and connection."),
      { kind: "diagram", layout: layoutArchitecture(arch, detailed ? "detailed" : "simple"), caption: `${detailed ? "Detailed" : "Simplified"} architecture diagram` },
    ] });
    if (sel && selectedAreas(sel).length) {
      sections.push({ heading: "Technology stack", blocks: [
        ...note(`The technologies the Tech Architect chose for each development area${sel.finalisedAt ? " (finalised)" : " (not yet finalised)"}.`),
        { kind: "table", head: ["Development area", "Technologies"], rows: consolidateStack(sel).map((a) => [a.label, a.technologies.join(" + ") || "not chosen yet"]), widths: [30, 70] },
      ] });
    }
    sections.push({ heading: "Layers and components", blocks: [
      ...note("Layers run from what the user touches (first) down to data and platform (last). Each layer lists the components in it."),
      detailed
        ? { kind: "table", head: explain ? ["Layer", "Component", "Technology", "What it does"] : ["Layer", "Component", "Technology"], rows: arch.layers.flatMap((l) => l.components.map((c, i) => (explain ? [i === 0 ? l.name : "", c.name, c.tech, c.responsibility] : [i === 0 ? l.name : "", c.name, c.tech]))), widths: explain ? [16, 22, 22, 40] : [25, 35, 40] }
        : { kind: "table", head: ["Layer", "Components"], rows: arch.layers.map((l) => [l.name, l.components.map((c) => `${c.name} (${c.tech})`).join("; ")]), widths: [25, 75] },
    ] });
    if (explain && !detailed) {
      sections.push({ heading: "What each part does", blocks: [{ kind: "bullets", items: arch.layers.flatMap((l) => l.components.map((c) => `${c.name}: ${c.responsibility}`)) }] });
    }
    if (detailed && arch.edges.length) {
      sections.push({ heading: "Connections", blocks: [
        ...note("Which component talks to which, and what passes between them."),
        { kind: "table", head: ["From", "To", "What passes"], rows: arch.edges.map((e) => [name.get(e.from) ?? e.from, name.get(e.to) ?? e.to, e.label ?? ""]), widths: [30, 30, 40] },
      ] });
    }
    if (arch.flows.length && (detailed || explain)) {
      sections.push({ heading: "Main flows", blocks: [
        ...note("The most important journeys through the system, in order."),
        ...arch.flows.flatMap((f): Block[] => [{ kind: "p", text: f.name }, explain ? { kind: "bullets", items: f.steps.map((x, i) => `${i + 1}. ${x}`) } : { kind: "p", text: `${f.steps.length} steps`, muted: true }]),
      ] });
    }
    if (detailed) {
      if (arch.dataStores.length) sections.push({ heading: "Data stores", blocks: [...note("Where data lives and what each store holds."), { kind: "table", head: ["Store", "Technology", "Holds"], rows: arch.dataStores.map((d) => [d.name, d.tech, d.holds]), widths: [25, 25, 50] }] });
      if (arch.integrations.length) sections.push({ heading: "Integrations", blocks: [...note("External systems the application depends on, and what happens when each is unavailable."), { kind: "table", head: ["System", "Kind", "Fallback"], rows: arch.integrations.map((d) => [d.name, d.kind, d.fallback]), widths: [30, 20, 50] }] });
      if (arch.security.length) sections.push({ heading: "Security design", blocks: [...note("How access, data and secrets are protected."), { kind: "bullets", items: arch.security }] });
      if (arch.deployment.length) sections.push({ heading: "Deployment and environments", blocks: [...note("How the system is hosted, released and run."), { kind: "bullets", items: arch.deployment }] });
      if (arch.nonFunctional.length) sections.push({ heading: "Non-functional measures", blocks: [...note("How performance, availability, scale and backup needs are met."), { kind: "bullets", items: arch.nonFunctional }] });
    }
    if (arch.risks.length) sections.push({ heading: "Main risks", blocks: [...note("Things that could go wrong and need watching."), { kind: "bullets", items: detailed ? arch.risks : arch.risks.slice(0, 3) }] });
    const label = `${detailed ? "Detailed" : "Simplified"}${explain ? " with explanation" : ""}`;
    const doc: RenderDoc = {
      title: `Architecture: ${project.name}`,
      subtitle: label,
      meta: [["Project", `${project.name} (${project.code})`], ["Version", label], ["Built from", [arch.basis.brd ? `BRD v${arch.basis.brd}` : "", arch.basis.fsd ? `FSD v${arch.basis.fsd}` : "", arch.basis.designScreens ? `${arch.basis.designScreens} design screens` : ""].filter(Boolean).join(", ") || "-"], ["Drafted", `${arch.generatedAt.slice(0, 10)} by ${arch.model || arch.provider}`]],
      sections,
      footer: footerText({ project: project.code, version: `Architecture (${label})`, user: user.email }),
    };
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "architecture.downloaded", entityType: "project", entityId: projectId, projectId, data: { level, explain, format } });
    return renderFile(doc, `${project.code}-architecture-${level}${explain ? "-explained" : ""}`, format);
  }

  private async currentInputs(projectId: string): Promise<ArchInputs> {
    return ((await this.prisma.projectArchitecture.findUnique({ where: { projectId }, select: { inputs: true } }))?.inputs ?? {}) as ArchInputs;
  }

  async saveInputs(user: AuthUser, projectId: string, input: Record<string, string>) {
    await this.projects.getOrThrow(user, projectId);
    const merged = { ...(await this.currentInputs(projectId)) };
    for (const [k, v] of Object.entries(input)) if (KEYS.includes(k)) merged[k] = v.trim();
    await this.save(user, projectId, { inputs: merged });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "architecture.inputs_saved", entityType: "project", entityId: projectId, projectId, data: {} });
    return { inputs: merged };
  }

  /** From the Krama chat: adds a dated line to "Other notes". */
  async addNote(user: AuthUser, projectId: string, text: string) {
    await this.projects.getOrThrow(user, projectId);
    const cur = await this.currentInputs(projectId);
    const line = `${new Date().toISOString().slice(0, 10)}: ${text.trim().slice(0, 1500)}`;
    const notes = [cur.notes?.trim(), line].filter(Boolean).join("\n");
    await this.save(user, projectId, { inputs: { ...cur, notes } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "architecture.note_added", entityType: "project", entityId: projectId, projectId, data: {} });
    return { notes };
  }

  /** What the model reads: BRD requirements, FSD, design screens, project facts and the architect's inputs. */
  private async material(projectId: string, inputs: ArchInputs) {
    const project = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const d = await this.docs(projectId);
    const reqs = d.brd ? await this.prisma.requirement.findMany({ where: { documentId: d.brd.id }, orderBy: { code: "asc" }, take: 250, select: { code: true, title: true, type: true, priority: true, description: true } }) : [];
    const f = (d.fsd?.content ?? null) as { overview?: string; functions?: { id: string; title: string; brdIds?: string[] }[]; screens?: { id: string; title: string; functionIds?: string[] }[]; integrations?: unknown[]; validations?: { id: string; rule?: string }[]; nonFunctional?: unknown[] } | null;
    const fsd = f ? { overview: f.overview, functions: (f.functions ?? []).slice(0, 250).map((x) => ({ id: x.id, title: x.title, brdIds: x.brdIds })), screens: (f.screens ?? []).slice(0, 120).map((x) => ({ id: x.id, title: x.title, functionIds: x.functionIds })), integrations: (f.integrations ?? []).slice(0, 40), nonFunctional: (f.nonFunctional ?? []).slice(0, 60), validationCount: f.validations?.length ?? 0 } : null;
    return {
      project,
      basis: { brd: d.brd?.version ?? null, fsd: d.fsd?.version ?? null, designScreens: d.screens.length },
      payload: {
        project: { name: project.name, domain: project.domain, entityType: project.entityType, projectType: project.projectType, platforms: project.platforms, existingProduction: project.existingProduction, accessibilityRequired: project.accessibilityRequired },
        requirements: reqs.map((r) => ({ ...r, description: r.description.slice(0, 300) })),
        fsd,
        designScreens: d.screens.slice(0, 80).map((s) => ({ id: s.id, title: s.title, brief: (s.brief ?? "").slice(0, 300) })),
        inputs: Object.fromEntries(Object.entries(inputs).filter(([, v]) => v?.trim())),
        catalogue: STACKS.map((s) => ({ key: s.key, name: s.name, summary: s.summary, layers: s.layers, platforms: s.platforms })),
      },
    };
  }

  private async assertReady(user: AuthUser, projectId: string, consent: unknown) {
    const engine = await this.ai.keys.assertConsent(user.id, "architecture", consent);
    if (engine.provider === "rules") throw new BadRequestException("Krama's advice needs a model key: add one on your profile and choose it for “Tech stack advice and architecture”. You can still choose the stack yourself.");
    return engine;
  }

  /** Stack options from the BRD, FSD and designs; the architect picks (or ignores them). Spends the architect's own tokens. */
  async recommend(user: AuthUser, projectId: string, consent: unknown, change?: string) {
    await this.projects.getOrThrow(user, projectId);
    const engine = await this.assertReady(user, projectId, consent);
    const sel = await this.currentSelection(projectId);
    if (!sel || !selectedAreas(sel).length) throw new BadRequestException("Select the development areas first (Areas and options tab), then ask Krama for options.");
    const m = await this.material(projectId, await this.currentInputs(projectId));
    if (!m.basis.brd && !m.basis.fsd && !m.basis.designScreens) throw new BadRequestException("There is nothing to advise from yet: draft the BRD first, or add the screens to the design.");
    const r = await this.ai.run(user, m.project, "architecture", "recommend_stack", { ...m.payload, areas: selectedAreas(sel), ...(change?.trim() ? { change: change.trim() } : {}) });
    const rec = r.data ? normaliseStackRecommendation(r.data, STACKS.map((s) => s.key), { provider: engine.provider, model: engine.model ?? "", basis: m.basis }) : null;
    if (!rec) throw new BadRequestException(r.error ?? "The model returned no usable stack options; try again or choose another model.");
    await this.save(user, projectId, { recommendation: rec });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "architecture.stack_recommended", entityType: "project", entityId: projectId, projectId, data: { options: rec.options.length } });
    return rec;
  }

  /** The end-to-end architecture for the chosen stack (or the recommended one, before a stack is chosen). */
  async draft(user: AuthUser, projectId: string, consent: unknown, change?: string) {
    const project = await this.projects.getOrThrow(user, projectId);
    const engine = await this.assertReady(user, projectId, consent);
    const inputs = await this.currentInputs(projectId);
    const row = await this.prisma.projectArchitecture.findUnique({ where: { projectId }, select: { recommendation: true } });
    const rec = (row?.recommendation ?? null) as StackRecommendation | null;
    const chosen = project.stackKey ? STACKS.find((s) => s.key === project.stackKey) : undefined;
    const option = rec?.options[rec.recommended];
    const stack = chosen
      ? { name: chosen.name, key: chosen.key, layers: chosen.layers, rationale: project.stackRationale ?? "", adjustments: option && option.catalogueKey === chosen.key ? option.adjustments : "" }
      : option ? { name: option.name, key: option.catalogueKey, layers: option.layers, rationale: option.why, adjustments: option.adjustments, notYetChosen: true } : null;
    if (!stack) throw new BadRequestException("Choose the tech stack first (or ask Krama to recommend one), then draft the architecture.");
    const selection = await this.currentSelection(projectId);
    const m = await this.material(projectId, inputs);
    if (!m.basis.brd && !m.basis.fsd && !m.basis.designScreens) throw new BadRequestException("There is nothing to design from yet: draft the BRD first, or add the screens to the design.");
    const r = await this.ai.run(user, m.project, "architecture", "draft_architecture", { ...m.payload, stack, ...(selection && selectedAreas(selection).length ? { selectedStack: consolidateStack(selection) } : {}), existing: project.existingProduction, ...(change?.trim() ? { change: change.trim() } : {}) });
    const arch = r.data ? normaliseArchitecture(r.data, stack.key, { provider: engine.provider, model: engine.model ?? "", basis: m.basis }) : null;
    if (!arch) throw new BadRequestException(r.error ?? "The model returned no usable architecture; try again or choose another model.");
    await this.save(user, projectId, { architecture: arch });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "architecture.drafted", entityType: "project", entityId: projectId, projectId, data: { layers: arch.layers.length } });
    return arch;
  }
}

@ApiTags("architecture")
@ApiBearerAuth()
@Controller("projects/:projectId/architecture")
export class ArchitectureController {
  constructor(private readonly a: ArchitectureService) {}

  @Get()
  get(@CurrentUser() u: AuthUser, @Param("projectId") p: string) { return this.a.get(u, p); }

  @Put("inputs")
  @RequirePermission("stack.select")
  inputs(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Body(new ZodPipe(InputsSchema)) b: z.infer<typeof InputsSchema>) { return this.a.saveInputs(u, p, b.inputs); }

  @Get("export")
  async exportFile(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Query("level") level: string, @Query("explain") explain: string, @Query("format") format: string, @Res() res: Response) {
    const f = await this.a.export(u, p, level === "detailed" ? "detailed" : "simple", explain === "1", format === "pdf" ? "pdf" : "docx");
    res.setHeader("content-type", f.type);
    res.setHeader("content-disposition", `attachment; filename="${f.name}"`);
    res.send(f.body);
  }

  @Put("selection")
  @RequirePermission("stack.select")
  selection(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Body(new ZodPipe(SelectionSchema)) b: z.infer<typeof SelectionSchema>) { return this.a.saveSelection(u, p, b); }

  @Post("selection/finalise")
  @HttpCode(200)
  @RequirePermission("stack.select")
  finalise(@CurrentUser() u: AuthUser, @Param("projectId") p: string) { return this.a.finalise(u, p); }

  @Post("recommend")
  @HttpCode(200)
  @RequirePermission("stack.select")
  recommend(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Body(new ZodPipe(GenSchema)) b: z.infer<typeof GenSchema>) { return this.a.recommend(u, p, b.confirmTokens, b.change); }

  @Post("draft")
  @HttpCode(200)
  @RequirePermission("stack.select")
  draft(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Body(new ZodPipe(GenSchema)) b: z.infer<typeof GenSchema>) { return this.a.draft(u, p, b.confirmTokens, b.change); }
}

@Module({ controllers: [ArchitectureController], providers: [ArchitectureService], exports: [ArchitectureService] })
export class ArchitectureModule {}
