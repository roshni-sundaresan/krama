import { BadRequestException, Body, Controller, Get, HttpCode, Injectable, Module, NotFoundException, Param, Patch, Post, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { z } from "zod";
import { DESIGN_STATES, draftDesign, runDesignRuleChecks, SignoffSchema, type DesignContent, type DesignScreen, type SignoffInput } from "@krama/shared";
import { CurrentUser, RequirePermission, type AuthUser } from "../common/auth-user.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { StageDocs } from "../common/stage-docs.js";
import { footerText, renderFile, type FileFormat } from "../common/render.js";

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
const SettingsSchema = z.object({ designSystem: url });
const DecideSchema = z.object({ decision: z.enum(["APPROVE", "CHANGES"]), note: z.string().max(4000).optional() });

@Injectable()
export class DesignService {
  constructor(private readonly s: StageDocs) {}

  private async checks(projectId: string, c: DesignContent) {
    const [fsd, project] = await Promise.all([this.s.signedOffFsd(projectId), this.s.prisma.project.findUniqueOrThrow({ where: { id: projectId } })]);
    const ids = fsd ? this.s.fsdContent(fsd).screens.map((x) => x.id) : [];
    return runDesignRuleChecks(c, ids, { accessibilityRequired: project.accessibilityRequired || project.government });
  }

  async workspace(user: AuthUser, projectId: string) {
    const project = await this.s.projects.getOrThrow(user, projectId);
    const fsd = await this.s.signedOffFsd(projectId);
    const doc = await this.s.latest(projectId, "UIUX_DESIGN");
    const versions = await this.s.versions(projectId, "UIUX_DESIGN");
    const base = { project, fsd: fsd ? { id: fsd.id, version: fsd.version } : null, versions };
    if (!doc) return { ...base, document: null, findings: [], signoff: null, approvedBy: null };
    const c = doc.content as unknown as DesignContent;
    return { ...base, document: { ...doc, content: c }, findings: await this.checks(projectId, c), signoff: await this.s.signoffOf(doc.id), approvedBy: await this.s.userName(doc.approvedById) };
  }

  async start(user: AuthUser, projectId: string) {
    await this.s.projects.getOrThrow(user, projectId);
    const fsd = await this.s.signedOffFsd(projectId);
    if (!fsd) throw new BadRequestException("UI/UX design starts once the client has signed off the FSD");
    const content = draftDesign(this.s.fsdContent(fsd), fsd.version);
    return this.s.create(user, projectId, "UIUX_DESIGN", LABEL, content, { provider: "krama-rules", model: "design-from-fsd", fsdVersion: fsd.version }, "DESIGN", "design.started");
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

  async settings(user: AuthUser, id: string, input: { designSystem: string }) {
    const doc = await this.s.docForUser(user, id, "UIUX_DESIGN", LABEL);
    this.s.assertEditable(doc, LABEL);
    const c = doc.content as unknown as DesignContent;
    c.designSystem = input.designSystem || undefined;
    return this.s.save(user, doc, c, "design.settings_saved", {});
  }

  async submit(user: AuthUser, id: string) {
    const doc = await this.s.docForUser(user, id, "UIUX_DESIGN", LABEL);
    return this.s.submit(user, doc, LABEL, await this.checks(doc.projectId, doc.content as unknown as DesignContent), "DESIGN-BLOCKED", "design.submitted");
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
        meta: [["Project", `${project.name} (${project.code})`], ["Built from", `FSD v${c.fsdVersion}`], ["Design system", c.designSystem ?? "—"], ["Version", String(doc.version)]],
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
  start(@CurrentUser() u: AuthUser, @Param("projectId") p: string) { return this.d.start(u, p); }

  @Patch("design/:id/screens/:dsnId")
  @RequirePermission("design.edit")
  screen(@CurrentUser() u: AuthUser, @Param("id") id: string, @Param("dsnId") dsnId: string, @Body(new ZodPipe(ScreenSchema)) b: z.infer<typeof ScreenSchema>) { return this.d.updateScreen(u, id, dsnId, b); }

  @Patch("design/:id/settings")
  @RequirePermission("design.edit")
  settings(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body(new ZodPipe(SettingsSchema)) b: z.infer<typeof SettingsSchema>) { return this.d.settings(u, id, b); }

  @Post("design/:id/submit")
  @HttpCode(200)
  @RequirePermission("design.edit")
  submit(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.d.submit(u, id); }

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
    const f = await this.d.export(u, id, format === "pdf" ? "pdf" : format === "md" ? "md" : "docx");
    res.setHeader("content-type", f.type);
    res.setHeader("content-disposition", `attachment; filename="${f.name}"`);
    res.send(f.body);
  }
}

@Module({ controllers: [DesignController], providers: [DesignService, StageDocs] })
export class DesignModule {}
