import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Injectable, Module, NotFoundException, Param, Patch, Post, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { z } from "zod";
import { API_METHODS, API_TYPES, draftApiSpec, normaliseAiApiSpec, runApiRuleChecks, standardErrors, toOpenApi, type ApiEndpoint, type ApiSpecContent } from "@krama/shared";
import { CurrentUser, RequirePermission, type AuthUser } from "../common/auth-user.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { assertInScope, nextId, StageDocs } from "../common/stage-docs.js";
import { footerText, renderFile, type FileFormat } from "../common/render.js";
import { AiRunService } from "../ai-run/ai-run.module.js";

const LABEL = "API specification";
const Field = z.object({ name: z.string().trim().min(1).max(60), type: z.enum(API_TYPES), required: z.boolean(), validationId: z.string().max(20).optional(), note: z.string().max(300).optional() });
const Err = z.object({ status: z.number().int().min(400).max(599), code: z.string().trim().min(2).max(60), message: z.string().trim().min(3).max(300) });
const EndpointSchema = z.object({
  method: z.enum(API_METHODS).optional(),
  path: z.string().trim().min(1).max(200).optional(),
  summary: z.string().trim().min(3).max(300).optional(),
  functionIds: z.array(z.string().max(20)).max(20).optional(),
  roles: z.array(z.string().trim().max(60)).max(20).optional(),
  request: z.array(Field).max(100).optional(),
  response: z.array(Field).max(100).optional(),
  errors: z.array(Err).max(20).optional(),
  confirmed: z.boolean().optional(),
});
const NewEndpointSchema = z.object({ method: z.enum(API_METHODS), path: z.string().trim().min(1).max(200), summary: z.string().trim().min(3).max(300), functionIds: z.array(z.string().max(20)).max(20).default([]) });
const SettingsSchema = z.object({ baseUrl: z.string().trim().url().max(300), auth: z.string().trim().min(3).max(500) });
const DecideSchema = z.object({ decision: z.enum(["APPROVE", "CHANGES"]), note: z.string().max(4000).optional() });

@Injectable()
export class ApiSpecService {
  constructor(private readonly s: StageDocs, private readonly ai: AiRunService) {}

  private async checks(projectId: string, c: ApiSpecContent) {
    const fsd = await this.s.signedOffFsd(projectId);
    return runApiRuleChecks(c, fsd ? this.s.fsdContent(fsd) : { functions: [], integrations: [], validations: [] });
  }

  private async load(user: AuthUser, id: string) {
    const doc = await this.s.docForUser(user, id, "API_SPEC", LABEL);
    return { doc, c: doc.content as unknown as ApiSpecContent };
  }

  async workspace(user: AuthUser, projectId: string) {
    const project = await this.s.projects.getOrThrow(user, projectId);
    const fsd = await this.s.signedOffFsd(projectId);
    const doc = await this.s.latest(projectId, "API_SPEC");
    const versions = await this.s.versions(projectId, "API_SPEC");
    const f = fsd ? this.s.fsdContent(fsd) : null;
    const base = { project, fsd: fsd && f ? { id: fsd.id, version: fsd.version, functions: f.functions.map((x) => ({ id: x.id, title: x.title })), validations: f.validations.map((v) => v.id) } : null, versions };
    if (!doc) return { ...base, document: null, findings: [], approvedBy: null };
    const c = doc.content as unknown as ApiSpecContent;
    return { ...base, document: { ...doc, content: c }, findings: await this.checks(projectId, c), approvedBy: await this.s.userName(doc.approvedById) };
  }

  async start(user: AuthUser, projectId: string, consent?: unknown, feedback?: string) {
    const project = await this.s.projects.getOrThrow(user, projectId);
    assertInScope(project, "api-spec", "The API specification");
    const fsd = await this.s.signedOffFsd(projectId);
    if (!fsd) throw new BadRequestException("The API specification starts once the client has signed off the FSD");
    await this.s.assertCanCreate(projectId, "API_SPEC", LABEL);
    const fc = this.s.fsdContent(fsd);
    const engine = await this.ai.keys.assertConsent(user.id, "apispec", consent);
    let content = draftApiSpec(fc, fsd.version, project.name);
    let generation: Record<string, unknown> = { provider: "krama-rules", model: "api-from-fsd", fsdVersion: fsd.version };
    let aiError: string | undefined;
    if (engine.provider !== "rules") {
      const r = await this.ai.run(user, project, "apispec", "draft_api_spec", { ...(feedback?.trim() ? { feedback: feedback.trim() } : {}), fsdVersion: fsd.version, fsd: fc });
      const ai = r.data ? normaliseAiApiSpec(r.data, { fsd: fc, fsdVersion: fsd.version, projectName: project.name }) : null;
      if (ai) { content = ai; generation = { provider: engine.provider, model: engine.model, fsdVersion: fsd.version }; }
      else aiError = r.error ?? "The model returned no usable endpoints";
    }
    const doc = await this.s.create(user, projectId, "API_SPEC", LABEL, content, { ...generation, ...(aiError ? { aiError } : {}) }, "API_SPEC", "api.drafted");
    // Final step of every generation: the guardrail check, recorded with the version.
    const guardrailCheck = await this.s.recordCheck(doc.documentId, await this.checks(projectId, content));
    return { ...doc, aiError, guardrailCheck };
  }

  async updateEndpoint(user: AuthUser, id: string, epId: string, input: Partial<Omit<ApiEndpoint, "id" | "kind" | "aiDrafted">>) {
    const { doc, c } = await this.load(user, id);
    this.s.assertEditable(doc, LABEL);
    const e = c.endpoints.find((x) => x.id === epId);
    if (!e) throw new NotFoundException(`${epId} not found`);
    Object.assign(e, Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)));
    return this.s.save(user, doc, c, input.confirmed ? "api.endpoint_confirmed" : "api.endpoint_saved", { epId });
  }

  async addEndpoint(user: AuthUser, id: string, input: { method: ApiEndpoint["method"]; path: string; summary: string; functionIds: string[] }) {
    const { doc, c } = await this.load(user, id);
    this.s.assertEditable(doc, LABEL);
    const epId = nextId("API", c.endpoints.map((e) => e.id));
    c.endpoints.push({ id: epId, kind: "INTERNAL", ...input, roles: [], request: [], response: [{ name: "id", type: "string", required: true }], errors: standardErrors(), aiDrafted: false, confirmed: true });
    await this.s.save(user, doc, c, "api.endpoint_added", { epId });
    return { id: epId };
  }

  async removeEndpoint(user: AuthUser, id: string, epId: string) {
    const { doc, c } = await this.load(user, id);
    this.s.assertEditable(doc, LABEL);
    c.endpoints = c.endpoints.filter((e) => e.id !== epId);
    return this.s.save(user, doc, c, "api.endpoint_removed", { epId });
  }

  async confirmAll(user: AuthUser, id: string) {
    const { doc, c } = await this.load(user, id);
    this.s.assertEditable(doc, LABEL);
    c.endpoints.forEach((e) => (e.confirmed = true));
    return this.s.save(user, doc, c, "api.endpoints_confirmed_all", { count: c.endpoints.length });
  }

  async settings(user: AuthUser, id: string, input: { baseUrl: string; auth: string }) {
    const { doc, c } = await this.load(user, id);
    this.s.assertEditable(doc, LABEL);
    Object.assign(c, input);
    return this.s.save(user, doc, c, "api.settings_saved", {});
  }

  async submit(user: AuthUser, id: string) {
    const { doc, c } = await this.load(user, id);
    return this.s.submit(user, doc, LABEL, await this.checks(doc.projectId, c), "API-BLOCKED", "api.submitted");
  }

  async decide(user: AuthUser, id: string, input: { decision: "APPROVE" | "CHANGES"; note?: string }) {
    return this.s.decide(user, (await this.load(user, id)).doc, LABEL, input, "api");
  }

  async export(user: AuthUser, id: string, format: FileFormat | "openapi") {
    const { doc, c } = await this.load(user, id);
    const project = await this.s.prisma.project.findUniqueOrThrow({ where: { id: doc.projectId } });
    await this.s.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "document.downloaded", entityType: "document", entityId: id, projectId: doc.projectId, data: { format, version: doc.version, type: "API_SPEC" } });
    const base = `${project.code}_API_v${doc.version}`;
    if (format === "openapi") return { name: `${base}.openapi.json`, type: "application/json; charset=utf-8", body: Buffer.from(JSON.stringify(toOpenApi(c, `${doc.version}.0.0`), null, 2)) };
    const fields = (f: ApiEndpoint["request"]) => f.map((x) => `${x.name}: ${x.type}${x.required ? " (required)" : ""}${x.validationId ? ` ${x.validationId}` : ""}`).join("; ") || "—";
    return renderFile(
      {
        title: `${project.name} — API specification v${doc.version}`,
        subtitle: `${project.clientName} · ${project.code} · Status: ${doc.status.replace(/_/g, " ").toLowerCase()}`,
        meta: [["Base URL", c.baseUrl], ["Authentication", c.auth], ["Built from", `FSD v${c.fsdVersion}`], ["Endpoints", String(c.endpoints.length)]],
        sections: [
          { heading: "1. Endpoints", blocks: [{ kind: "table", head: ["ID", "Method and path", "Summary", "Implements", "Roles"], widths: [9, 30, 31, 15, 15], rows: c.endpoints.map((e) => [e.id, `${e.method} ${e.path}`, e.summary, [...e.functionIds, e.intId].filter(Boolean).join(", ") || "—", e.roles.join(", ") || "—"]) }] },
          ...c.endpoints.map((e, i) => ({
            heading: `2.${i + 1} ${e.id} ${e.method} ${e.path}`,
            blocks: [
              { kind: "p" as const, text: e.summary },
              { kind: "bullets" as const, items: [`Request: ${fields(e.request)}`, `Response: ${fields(e.response)}`, `Roles: ${e.roles.join(", ") || "—"}`] },
              { kind: "table" as const, head: ["Status", "Code", "Message"], widths: [12, 28, 60], rows: e.errors.map((x) => [String(x.status), x.code, x.message]) },
            ],
          })),
        ],
        footer: footerText({ project: project.code, version: `API v${doc.version}`, user: user.email }),
      },
      base,
      format,
    );
  }
}

@ApiTags("api-spec")
@ApiBearerAuth()
@Controller()
export class ApiSpecController {
  constructor(private readonly a: ApiSpecService) {}

  @Get("projects/:projectId/api-spec")
  workspace(@CurrentUser() u: AuthUser, @Param("projectId") p: string) { return this.a.workspace(u, p); }

  @Post("projects/:projectId/api-spec/draft")
  @RequirePermission("api.edit")
  start(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Body() b: { confirmTokens?: boolean } | undefined) { return this.a.start(u, p, b?.confirmTokens); }

  @Patch("api-spec/:id/endpoints/:epId")
  @RequirePermission("api.edit")
  update(@CurrentUser() u: AuthUser, @Param("id") id: string, @Param("epId") epId: string, @Body(new ZodPipe(EndpointSchema)) b: z.infer<typeof EndpointSchema>) { return this.a.updateEndpoint(u, id, epId, b); }

  @Post("api-spec/:id/endpoints")
  @RequirePermission("api.edit")
  add(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body(new ZodPipe(NewEndpointSchema)) b: z.infer<typeof NewEndpointSchema>) { return this.a.addEndpoint(u, id, b); }

  @Delete("api-spec/:id/endpoints/:epId")
  @RequirePermission("api.edit")
  remove(@CurrentUser() u: AuthUser, @Param("id") id: string, @Param("epId") epId: string) { return this.a.removeEndpoint(u, id, epId); }

  @Post("api-spec/:id/endpoints/confirm-all")
  @HttpCode(200)
  @RequirePermission("api.edit")
  confirmAll(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.a.confirmAll(u, id); }

  @Patch("api-spec/:id/settings")
  @RequirePermission("api.edit")
  settings(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body(new ZodPipe(SettingsSchema)) b: z.infer<typeof SettingsSchema>) { return this.a.settings(u, id, b); }

  @Post("api-spec/:id/submit")
  @HttpCode(200)
  @RequirePermission("api.edit")
  submit(@CurrentUser() u: AuthUser, @Param("id") id: string) { return this.a.submit(u, id); }

  @Post("api-spec/:id/decision")
  @HttpCode(200)
  @RequirePermission("api.approve")
  decide(@CurrentUser() u: AuthUser, @Param("id") id: string, @Body(new ZodPipe(DecideSchema)) b: z.infer<typeof DecideSchema>) { return this.a.decide(u, id, b); }

  @Get("api-spec/:id/export")
  async export(@CurrentUser() u: AuthUser, @Param("id") id: string, @Query("format") format: string | undefined, @Res() res: Response) {
    const f = await this.a.export(u, id, format === "openapi" ? "openapi" : format === "pdf" ? "pdf" : format === "md" ? "md" : "docx");
    res.setHeader("content-type", f.type);
    res.setHeader("content-disposition", `attachment; filename="${f.name}"`);
    res.send(f.body);
  }
}

@Module({ controllers: [ApiSpecController], providers: [ApiSpecService, StageDocs], exports: [ApiSpecService] })
export class ApiSpecModule {}
