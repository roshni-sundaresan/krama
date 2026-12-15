import { FsdModule } from "../fsd/fsd.module.js";
import { FsdService } from "../fsd/fsd.service.js";
import AdmZip from "adm-zip";
import { BadRequestException, Body, Controller, Get, HttpCode, Module, NotFoundException, Param, Patch, Post, Query, Res, UploadedFile, UseGuards, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiConsumes, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { z } from "zod";
import { AcceptanceCriterionSchema, SignoffSchema, type SignoffInput } from "@krama/shared";
import type { RunEvent } from "@krama/workflows";
import { CurrentUser, Public, RequirePermission, type AuthUser } from "../common/auth-user.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { InternalTokenGuard } from "../auth/guards.js";
import { SourcesModule } from "../sources/sources.module.js";
import { BrdService } from "./brd.service.js";

const RequirementUpdateSchema = z.object({
  description: z.string().min(5).max(2000).optional(),
  acceptanceCriteria: z.array(AcceptanceCriterionSchema).optional(),
  confirmed: z.boolean().optional(),
});
const StatementSchema = z.object({
  section: z.number().int().min(0),
  statement: z.number().int().min(0).optional(),
  action: z.enum(["confirm", "remove", "edit", "confirmSection"]),
  text: z.string().max(4000).optional(),
});
const GapResolveSchema = z.object({ gapId: z.string().min(1).max(60), resolution: z.string().min(3).max(2000) });
const GapAssignSchema = z.object({ gapId: z.string().min(1).max(60), assigneeId: z.string().min(1).max(60), note: z.string().max(1000).optional() });
const FindingSchema = z.object({ action: z.enum(["answer", "acceptDefault", "reopen"]), answer: z.string().max(2000).optional() });
const DecideSchema = z.object({ decision: z.enum(["APPROVE", "CHANGES"]), note: z.string().max(4000).optional() });
const WithdrawSchema = z.object({ note: z.string().min(5).max(1000) });

@ApiTags("brd")
@ApiBearerAuth()
@Controller()
export class BrdController {
  constructor(
    private readonly brd: BrdService,
    private readonly fsd: FsdService,
  ) {}

  /** BRD and FSD together in one ZIP (Word or PDF), drafted from the same intake documents. */
  @Get("projects/:projectId/documents/bundle")
  async bundle(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Query("format") format: string | undefined, @Res() res: Response) {
    const f = format === "pdf" ? "pdf" : "docx";
    const ws = (await this.brd.workspace(user, projectId)) as { project: { code: string }; document: { id: string; version: number } | null };
    if (!ws.document) throw new NotFoundException("Draft the BRD first");
    const fws = (await this.fsd.workspace(user, projectId)) as { document: { id: string } | null };
    const zip = new AdmZip();
    const brdFile = await this.brd.export(user, ws.document.id, f);
    zip.addFile(brdFile.name, brdFile.body);
    if (fws.document) {
      const fsdFile = await this.fsd.export(user, fws.document.id, f);
      zip.addFile(fsdFile.name, fsdFile.body);
    }
    res.setHeader("content-type", "application/zip");
    res.setHeader("content-disposition", `attachment; filename="${ws.project.code}_BRD_FSD_v${ws.document.version}_${f}.zip"`);
    res.send(zip.toBuffer());
  }

  @Get("projects/:projectId/documents/summary")
  summary(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string) {
    return this.brd.summary(user, projectId);
  }

  @Get("projects/:projectId/brd")
  workspace(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string) {
    return this.brd.workspace(user, projectId);
  }

  @Post("projects/:projectId/brd/draft")
  @RequirePermission("brd.draft")
  draft(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Body() body: { confirmTokens?: boolean; feedback?: string; mode?: string } | undefined) {
    const feedback = typeof body?.feedback === "string" ? body.feedback.slice(0, 2_000_000) : undefined;
    const mode = body?.mode === "quick" || body?.mode === "fix" ? body.mode : "full";
    return this.brd.startDraft(user, projectId, body?.confirmTokens, feedback, mode);
  }

  @Post("projects/:projectId/brd/pause")
  @HttpCode(200)
  @RequirePermission("brd.draft")
  pause(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string) {
    return this.brd.pauseDraft(user, projectId);
  }

  @Post("projects/:projectId/brd/stop")
  @HttpCode(200)
  @RequirePermission("brd.draft")
  stop(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string) {
    return this.brd.stopDraft(user, projectId);
  }

  @Patch("requirements/:id")
  @RequirePermission("brd.draft")
  updateRequirement(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body(new ZodPipe(RequirementUpdateSchema)) body: z.infer<typeof RequirementUpdateSchema>) {
    return this.brd.updateRequirement(user, id, body);
  }

  @Post("documents/:id/requirements/confirm-all")
  @RequirePermission("brd.draft")
  confirmAll(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.brd.confirmAllRequirements(user, id);
  }

  @Post("documents/:id/confirm-drafts")
  @HttpCode(200)
  @RequirePermission("brd.draft")
  confirmDrafts(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.brd.confirmDrafts(user, id);
  }

  @Post("documents/:id/audit/resolve")
  @HttpCode(200)
  @RequirePermission("brd.draft")
  resolveGap(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body(new ZodPipe(GapResolveSchema)) body: z.infer<typeof GapResolveSchema>) {
    return this.brd.resolveGap(user, id, body);
  }

  @Post("documents/:id/audit/resolve-all")
  @HttpCode(200)
  @RequirePermission("brd.draft")
  resolveAllGaps(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.brd.resolveAllGaps(user, id);
  }

  @Post("documents/:id/audit/assign")
  @HttpCode(200)
  @RequirePermission("brd.draft")
  assignGap(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body(new ZodPipe(GapAssignSchema)) body: z.infer<typeof GapAssignSchema>) {
    return this.brd.assignGap(user, id, body);
  }

  /** Re-runs the guardrail rules on the current data and records the result (what the BRD screen shows). */
  @Post("documents/:id/guardrails/check")
  @HttpCode(200)
  @RequirePermission("brd.draft")
  recheckGuardrails(@Param("id") id: string) {
    return this.brd.recordGuardrailCheck(id);
  }

  @Post("documents/:id/statements")
  @RequirePermission("brd.draft")
  statement(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body(new ZodPipe(StatementSchema)) body: z.infer<typeof StatementSchema>) {
    return this.brd.editStatement(user, id, body);
  }

  @Post("findings/:id")
  @RequirePermission("brd.draft")
  finding(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body(new ZodPipe(FindingSchema)) body: z.infer<typeof FindingSchema>) {
    return this.brd.resolveFinding(user, id, body);
  }

  /** Lenses-only preview: runs the Deep Audit without submitting. */
  @Post("documents/:id/audit")
  @RequirePermission("brd.draft")
  audit(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() body: { confirmTokens?: boolean } | undefined) {
    return this.brd.runAudit(user, id, body?.confirmTokens);
  }

  @Post("documents/:id/submit")
  @HttpCode(200)
  @RequirePermission("brd.submit")
  submit(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() body: { confirmTokens?: boolean; approverId?: string; alsoApproverIds?: string[] } | undefined) {
    return this.brd.submit(user, id, body?.confirmTokens, typeof body?.approverId === "string" ? body.approverId : undefined, Array.isArray(body?.alsoApproverIds) ? body.alsoApproverIds.filter((x) => typeof x === "string") : undefined);
  }

  @Post("documents/:id/decision")
  @RequirePermission("brd.approve")
  decide(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body(new ZodPipe(DecideSchema)) body: z.infer<typeof DecideSchema>) {
    return this.brd.decide(user, id, body);
  }

  @Post("documents/:id/signoff")
  @RequirePermission("client.approve")
  @ApiConsumes("multipart/form-data")
  @UseInterceptors(FileInterceptor("evidence", { limits: { fileSize: 25 * 1024 * 1024 } }))
  signoff(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() raw: Record<string, string>, @UploadedFile() evidence?: Express.Multer.File) {
    const parsed = SignoffSchema.safeParse(raw);
    if (!parsed.success) throw new BadRequestException({ message: "Validation failed", issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
    return this.brd.recordSignoff(user, id, parsed.data as SignoffInput, evidence);
  }

  @Post("documents/:id/signoff/withdraw")
  @RequirePermission("client.approve")
  withdraw(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body(new ZodPipe(WithdrawSchema)) body: z.infer<typeof WithdrawSchema>) {
    return this.brd.withdrawSignoff(user, id, body.note);
  }

  @Get("documents/:id/export")
  async export(@CurrentUser() user: AuthUser, @Param("id") id: string, @Query("format") format: string | undefined, @Res() res: Response) {
    const f = await this.brd.export(user, id, format === "json" ? "json" : format === "md" ? "md" : format === "pdf" ? "pdf" : "docx");
    res.setHeader("content-type", f.type);
    res.setHeader("content-disposition", `attachment; filename="${f.name}"`);
    res.send(f.body);
  }
}

/** Worker → API callbacks (shared secret, not user JWT). */
@ApiTags("internal")
@Controller("internal")
export class InternalRunsController {
  constructor(private readonly brd: BrdService) {}

  @Public()
  @UseGuards(InternalTokenGuard)
  @Post("runs/:runId/events")
  @HttpCode(204)
  async event(@Param("runId") runId: string, @Body() body: RunEvent) {
    await this.brd.recordRunEvent(runId, body);
  }
}

@Module({ imports: [SourcesModule, FsdModule], controllers: [BrdController, InternalRunsController], providers: [BrdService], exports: [BrdService] })
export class BrdModule {}
