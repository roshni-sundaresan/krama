import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Module, Param, Patch, Post, Query, Res, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiConsumes, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { z } from "zod";
import { FSD_REVIEW_ROLES, SignoffSchema, type SignoffInput } from "@krama/shared";
import { CurrentUser, RequirePermission, type AuthUser } from "../common/auth-user.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { FsdService } from "./fsd.service.js";

const lines = z.array(z.string().trim().min(1).max(1000)).max(50);
const FunctionSchema = z.object({
  title: z.string().trim().min(3).max(200).optional(),
  brdIds: z.array(z.string().trim().max(30)).max(20).optional(),
  technical: z.boolean().optional(),
  trigger: z.string().max(1000).optional(),
  steps: lines.optional(),
  rules: lines.optional(),
  outcome: z.string().max(2000).optional(),
  exceptions: lines.optional(),
  roles: z.array(z.string().trim().max(60)).max(20).optional(),
  confirmed: z.boolean().optional(),
});
const NewFunctionSchema = z.object({ title: z.string().trim().min(3).max(200), brdIds: z.array(z.string().trim().max(30)).max(20).default([]), technical: z.boolean().optional() });
const FieldSchema = z.object({ name: z.string().trim().min(1).max(80), type: z.string().trim().min(1).max(40), length: z.string().max(20).optional(), mandatory: z.boolean(), validationId: z.string().max(20).optional() });
const ScreenSchema = z.object({
  title: z.string().trim().min(2).max(200).optional(),
  designLink: z.string().trim().max(500).optional(),
  designSource: z.enum(["FIGMA", "KRAMA"]).optional(),
  designConfirmed: z.boolean().optional(),
  fields: z.array(FieldSchema).max(100).optional(),
  states: z.array(z.string().trim().max(40)).max(10).optional(),
  functionIds: z.array(z.string().max(20)).max(20).optional(),
});
const ValidationSchema = z.object({ field: z.string().trim().min(1).max(80), rule: z.string().trim().min(3).max(500), message: z.string().trim().min(3).max(500) });
const IntegrationSchema = z.object({
  system: z.string().trim().min(2).max(120),
  purpose: z.string().trim().min(2).max(500),
  direction: z.enum(["INBOUND", "OUTBOUND", "BOTH"]),
  data: z.string().trim().min(1).max(500),
  fallback: z.string().trim().min(3).max(500),
});
const ReviewSchema = z.object({ verdict: z.enum(["OK", "CHANGES"]), note: z.string().max(2000).optional(), role: z.enum(FSD_REVIEW_ROLES).optional() });
const DecideSchema = z.object({ decision: z.enum(["APPROVE", "CHANGES"]), note: z.string().max(4000).optional() });

@ApiTags("fsd")
@ApiBearerAuth()
@Controller()
export class FsdController {
  constructor(private readonly fsd: FsdService) {}

  @Get("projects/:projectId/fsd")
  workspace(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string) {
    return this.fsd.workspace(user, projectId);
  }

  @Post("projects/:projectId/fsd/draft")
  @RequirePermission("fsd.draft")
  draft(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Body() body: { confirmTokens?: boolean; feedback?: string } | undefined) {
    return this.fsd.startDraft(user, projectId, body?.confirmTokens, typeof body?.feedback === "string" ? body.feedback.slice(0, 20_000) : undefined);
  }

  @Patch("fsd/:id/functions/:fnId")
  @RequirePermission("fsd.draft")
  updateFunction(@CurrentUser() user: AuthUser, @Param("id") id: string, @Param("fnId") fnId: string, @Body(new ZodPipe(FunctionSchema)) body: z.infer<typeof FunctionSchema>) {
    return this.fsd.updateFunction(user, id, fnId, body);
  }

  @Post("fsd/:id/functions")
  @RequirePermission("fsd.draft")
  addFunction(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body(new ZodPipe(NewFunctionSchema)) body: z.infer<typeof NewFunctionSchema>) {
    return this.fsd.addFunction(user, id, body);
  }

  @Post("fsd/:id/functions/confirm-all")
  @HttpCode(200)
  @RequirePermission("fsd.draft")
  confirmAll(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.fsd.confirmAll(user, id);
  }

  @Patch("fsd/:id/screens/:scrId")
  @RequirePermission("fsd.draft")
  updateScreen(@CurrentUser() user: AuthUser, @Param("id") id: string, @Param("scrId") scrId: string, @Body(new ZodPipe(ScreenSchema)) body: z.infer<typeof ScreenSchema>) {
    return this.fsd.updateScreen(user, id, scrId, body);
  }

  @Post("fsd/:id/validations")
  @RequirePermission("fsd.draft")
  addValidation(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body(new ZodPipe(ValidationSchema)) body: z.infer<typeof ValidationSchema>) {
    return this.fsd.addValidation(user, id, body);
  }

  @Delete("fsd/:id/validations/:valId")
  @RequirePermission("fsd.draft")
  removeValidation(@CurrentUser() user: AuthUser, @Param("id") id: string, @Param("valId") valId: string) {
    return this.fsd.removeValidation(user, id, valId);
  }

  @Post("fsd/:id/integrations")
  @RequirePermission("fsd.draft")
  addIntegration(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body(new ZodPipe(IntegrationSchema)) body: z.infer<typeof IntegrationSchema>) {
    return this.fsd.upsertIntegration(user, id, null, body);
  }

  @Patch("fsd/:id/integrations/:intId")
  @RequirePermission("fsd.draft")
  updateIntegration(@CurrentUser() user: AuthUser, @Param("id") id: string, @Param("intId") intId: string, @Body(new ZodPipe(IntegrationSchema.partial())) body: Partial<z.infer<typeof IntegrationSchema>>) {
    return this.fsd.upsertIntegration(user, id, intId, body as z.infer<typeof IntegrationSchema>);
  }

  /** Re-runs the FSD rules on the current content and records the result (the guardrail note on the FSD screen). */
  @Post("fsd/:id/guardrails/check")
  @HttpCode(200)
  @RequirePermission("fsd.draft")
  recheckGuardrails(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.fsd.recheckGuardrails(user, id);
  }

  @Post("fsd/:id/submit")
  @HttpCode(200)
  @RequirePermission("fsd.draft")
  submit(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() body: { approverId?: string; alsoApproverIds?: string[] } | undefined) {
    return this.fsd.submit(user, id, typeof body?.approverId === "string" ? body.approverId : undefined, Array.isArray(body?.alsoApproverIds) ? body.alsoApproverIds.filter((x) => typeof x === "string") : undefined);
  }

  @Post("fsd/:id/review")
  @HttpCode(200)
  @RequirePermission("fsd.review")
  review(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body(new ZodPipe(ReviewSchema)) body: z.infer<typeof ReviewSchema>) {
    return this.fsd.review(user, id, body);
  }

  @Post("fsd/:id/decision")
  @HttpCode(200)
  @RequirePermission("fsd.approve")
  decide(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body(new ZodPipe(DecideSchema)) body: z.infer<typeof DecideSchema>) {
    return this.fsd.decide(user, id, body);
  }

  @Post("fsd/:id/signoff")
  @HttpCode(200)
  @RequirePermission("client.approve")
  @ApiConsumes("multipart/form-data")
  @UseInterceptors(FileInterceptor("evidence", { limits: { fileSize: 25 * 1024 * 1024 } }))
  signoff(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() raw: Record<string, string>, @UploadedFile() evidence?: Express.Multer.File) {
    // Accepts JSON or a form with an optional evidence file (the client's approval email).
    const parsed = SignoffSchema.safeParse({ ...raw, note: raw?.note || undefined });
    if (!parsed.success) throw new BadRequestException({ message: "Validation failed", issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
    return this.fsd.recordSignoff(user, id, parsed.data as SignoffInput, evidence);
  }

  @Get("fsd/:id/export")
  async export(@CurrentUser() user: AuthUser, @Param("id") id: string, @Query("format") format: string | undefined, @Res() res: Response) {
    const f = await this.fsd.export(user, id, format === "json" ? "json" : format === "md" ? "md" : format === "pdf" ? "pdf" : "docx");
    res.setHeader("content-type", f.type);
    res.setHeader("content-disposition", `attachment; filename="${f.name}"`);
    res.send(f.body);
  }
}

@Module({ controllers: [FsdController], providers: [FsdService], exports: [FsdService] })
export class FsdModule {}
