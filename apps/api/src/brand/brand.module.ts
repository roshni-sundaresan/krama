import { BadRequestException, Body, Controller, Get, HttpCode, Injectable, Module, Param, Post, Put, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { z } from "zod";
import { BrandBriefSchema, brandBriefFrom, emptyBrandBrief, isBrandLight, runBrandBriefChecks, SignoffSchema, type BrandBriefContent, type BrandBriefInput, type SignoffInput } from "@krama/shared";
import { CurrentUser, RequirePermission, type AuthUser } from "../common/auth-user.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { StageDocs } from "../common/stage-docs.js";
import { footerText, renderFile, type FileFormat } from "../common/render.js";

const LABEL = "Brand brief";
const DecideSchema = z.object({ decision: z.enum(["APPROVE", "CHANGES"]), note: z.string().max(4000).optional() });
const ROLLOUT: Record<string, string> = { BIG_BANG: "All channels at once", PHASED: "Phased by channel or area", FLAGGED: "Behind a theme or remote flag" };

/**
 * Brand refresh (light flow): the brand brief replaces the BRD, FSD and API spec. The BA writes it, the
 * BA Lead approves it, the client signs it off, and UI/UX design and testing start from it.
 */
@Injectable()
export class BrandBriefService {
  constructor(private readonly s: StageDocs) {}

  private async load(user: AuthUser, id: string) {
    const doc = await this.s.docForUser(user, id, "BRAND_BRIEF", LABEL);
    return { doc, c: doc.content as unknown as BrandBriefContent };
  }

  async workspace(user: AuthUser, projectId: string) {
    const project = await this.s.projects.getOrThrow(user, projectId);
    const doc = await this.s.latest(projectId, "BRAND_BRIEF");
    const base = { project, brandLight: isBrandLight(project), versions: await this.s.versions(projectId, "BRAND_BRIEF") };
    if (!doc) return { ...base, document: null, findings: [], signoff: null, approvedBy: null };
    const c = doc.content as unknown as BrandBriefContent;
    return { ...base, document: { ...doc, content: c }, findings: runBrandBriefChecks(c), signoff: await this.s.signoffOf(doc.id), approvedBy: await this.s.userName(doc.approvedById) };
  }

  async start(user: AuthUser, projectId: string) {
    const project = await this.s.projects.getOrThrow(user, projectId);
    if (!isBrandLight(project)) throw new BadRequestException("The brand brief is used only for brand refresh projects on the light flow");
    await this.s.assertIntakeReady(projectId);
    return this.s.create(user, projectId, "BRAND_BRIEF", LABEL, emptyBrandBrief(project.name, project.platforms), { provider: "krama-template", model: "brand-brief" }, "BRD", "brand.brief_started");
  }

  async save(user: AuthUser, id: string, input: BrandBriefInput) {
    const { doc, c } = await this.load(user, id);
    this.s.assertEditable(doc, LABEL);
    return this.s.save(user, doc, brandBriefFrom(c.title, input), "brand.brief_saved", { screens: input.screens.length, criticalFunctions: input.criticalFunctions.length });
  }

  async submit(user: AuthUser, id: string) {
    const { doc, c } = await this.load(user, id);
    return this.s.submit(user, doc, LABEL, runBrandBriefChecks(c), "BRIEF-BLOCKED", "brand.brief_submitted");
  }

  async decide(user: AuthUser, id: string, input: { decision: "APPROVE" | "CHANGES"; note?: string }) {
    return this.s.decide(user, (await this.load(user, id)).doc, LABEL, input, "brand.brief");
  }

  async signoff(user: AuthUser, id: string, input: SignoffInput) {
    const { doc } = await this.load(user, id);
    const r = await this.s.recordSignoff(user, doc, LABEL, input, "brand.brief_client_signoff_recorded");
    await this.s.prisma.project.update({ where: { id: doc.projectId }, data: { phase: "DESIGN" } });
    return r;
  }

  async export(user: AuthUser, id: string, format: FileFormat) {
    const { doc, c } = await this.load(user, id);
    const project = await this.s.prisma.project.findUniqueOrThrow({ where: { id: doc.projectId } });
    await this.s.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "document.downloaded", entityType: "document", entityId: id, projectId: doc.projectId, data: { format, version: doc.version, type: "BRAND_BRIEF" } });
    return renderFile(
      {
        title: `${project.name} — Brand brief v${doc.version}`,
        subtitle: `${project.clientName} · ${project.code} · Brand refresh · Status: ${doc.status.replace(/_/g, " ").toLowerCase()}`,
        meta: [["Project", `${project.name} (${project.code})`], ["Client", project.clientName], ["Rollout", ROLLOUT[c.rollout] ?? c.rollout], ["Version", String(doc.version)]],
        sections: [
          { heading: "1. Brand", blocks: [{ kind: "bullets", items: [`Current brand: ${c.currentGuidelines || "—"}`, `New guidelines: ${c.newGuidelines || "—"}`, `Logo: ${c.logoLink || "—"}`, `App icon and splash: ${c.appIconLink || "—"}`] }] },
          { heading: "2. Colours", blocks: c.colours.length ? [{ kind: "table", head: ["Name", "Hex", "Use"], widths: [35, 20, 45], rows: c.colours.map((x) => [x.name, x.hex, x.use || "—"]) }] : [{ kind: "p", text: "None yet.", muted: true }] },
          { heading: "3. Typography", blocks: c.fonts.length ? [{ kind: "table", head: ["Font", "Use", "Licensed"], widths: [40, 40, 20], rows: c.fonts.map((f) => [f.family, f.use || "—", f.licensed ? "Yes" : "No"]) }] : [{ kind: "p", text: "None yet.", muted: true }] },
          { heading: "4. Channels in scope", blocks: [{ kind: "bullets", items: c.channels.length ? c.channels : ["None"] }] },
          { heading: "5. Screens in scope", blocks: c.screens.length ? [{ kind: "table", head: ["ID", "Screen", "Area"], widths: [15, 55, 30], rows: c.screens.map((x) => [x.id, x.name, x.area || "—"]) }] : [{ kind: "p", text: "None yet.", muted: true }] },
          { heading: "6. Existing critical functions (must keep working exactly as before)", blocks: c.criticalFunctions.length ? [{ kind: "table", head: ["ID", "Function", "How it will be verified"], widths: [12, 40, 48], rows: c.criticalFunctions.map((f) => [f.id, f.name, f.howVerified || "—"]) }] : [{ kind: "p", text: "None yet.", muted: true }] },
          { heading: "7. Boundaries", blocks: [{ kind: "bullets", items: [`No existing functionality removed or changed: ${c.noFunctionalChange ? "confirmed" : "not yet confirmed"}`, `Out of scope: ${c.outOfScope || "—"}`, `Rollback: ${c.rollbackPlan || "—"}`] }] },
        ],
        footer: footerText({ project: project.code, version: `Brand brief v${doc.version}`, user: user.email }),
      },
      `${project.code}_Brand_Brief_v${doc.version}`,
      format,
    );
  }
}

@ApiTags("brand-brief")
@ApiBearerAuth()
@Controller()
export class BrandBriefController {
  constructor(private readonly b: BrandBriefService) {}

  @Get("projects/:projectId/brand-brief")
  workspace(@CurrentUser() u: AuthUser, @Param("projectId") p: string) { return this.b.workspace(u, p); }

  @Post("projects/:projectId/brand-brief")
  @RequirePermission("brd.draft")
  start(@CurrentUser() u: AuthUser, @Param("projectId") p: string) { return this.b.start(u, p); }

  @Put("brand-brief/:id")
  @RequirePermission("brd.draft")
  save(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body(new ZodPipe(BrandBriefSchema)) body: BrandBriefInput) { return this.b.save(u, id, body); }

  @Post("brand-brief/:id/submit")
  @HttpCode(200)
  @RequirePermission("brd.submit")
  submit(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.b.submit(u, id); }

  @Post("brand-brief/:id/decision")
  @HttpCode(200)
  @RequirePermission("brd.approve")
  decide(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body(new ZodPipe(DecideSchema)) body: z.infer<typeof DecideSchema>) { return this.b.decide(u, id, body); }

  @Post("brand-brief/:id/signoff")
  @HttpCode(200)
  @RequirePermission("signoff.record")
  signoff(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body(new ZodPipe(SignoffSchema)) body: SignoffInput) { return this.b.signoff(u, id, body); }

  @Get("brand-brief/:id/export")
  async export(@CurrentUser() u: AuthUser, @Param("id") id: string, @Query("format") format: string | undefined, @Res() res: Response) {
    const f = await this.b.export(u, id, format === "pdf" ? "pdf" : format === "md" ? "md" : "docx");
    res.setHeader("content-type", f.type);
    res.setHeader("content-disposition", `attachment; filename="${f.name}"`);
    res.send(f.body);
  }
}

@Module({ controllers: [BrandBriefController], providers: [BrandBriefService, StageDocs] })
export class BrandModule {}
