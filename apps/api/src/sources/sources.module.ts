import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpStatus,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiConsumes, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { findInjectionAttempts, INTAKE_DOCS, maskPersonalData, PROJECT_TYPE_LABELS, PROJECT_TYPES, TagSourceSchema, type ProjectType, type TagSourceInput } from "@krama/shared";
import { APP_CONFIG, type AppConfig } from "../config.js";
import { CurrentUser, RequirePermission, type AuthUser } from "../common/auth-user.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { fail } from "../common/errors.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { StorageService } from "../storage/storage.service.js";
import { ProjectsService } from "../projects/projects.service.js";
import { ACCEPTED_EXTENSIONS, extensionOf, extractText, scanBuffer } from "./extract.js";
import { HttpIdhiAdapter, IDHI_ADAPTER, MockIdhiAdapter, type IdhiAdapter } from "./idhi.adapter.js";

const IdhiImportSchema = z.object({ meetingId: z.string().min(1) });
/** A requirement, note or change request typed into Krama. It is masked and used like an uploaded document. */
export const NoteSchema = z.object({
  title: z.string().trim().min(3, "Give the note a short title").max(200),
  text: z.string().trim().min(10, "Write at least a sentence").max(2_000_000),
});
export type NoteInput = z.infer<typeof NoteSchema>;
const ExcludeSchema = z.object({ excluded: z.boolean() });

export interface ReadinessRule {
  id: string;
  title: string;
  level: "NON_WAIVABLE" | "BLOCK" | "WARN";
  passed: boolean;
  note: string;
}

const SOURCE_SELECT = {
  id: true, projectId: true, kind: true, title: true, mimeType: true, sizeBytes: true, externalRef: true,
  docType: true, version: true, docDate: true, provider: true, personalData: true, piiFindings: true,
  injectionFlags: true, maskingConfirmedAt: true, createdAt: true, maskedText: true, excludedAt: true,
} as const;

@Injectable()
export class SourcesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly projects: ProjectsService,
    @Inject(IDHI_ADAPTER) private readonly idhi: IdhiAdapter,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Marks the intake pack as changed: a BRD or FSD generated before this moment is shown as outdated (WF-04). */
  private touch(projectId: string) {
    return this.prisma.project.update({ where: { id: projectId }, data: { intakeChangedAt: new Date() } });
  }

  async list(user: AuthUser, projectId: string) {
    await this.projects.getOrThrow(user, projectId);
    const items = await this.prisma.sourceItem.findMany({ where: { tenantId: user.tenantId, projectId, removedAt: null }, orderBy: { createdAt: "asc" }, select: SOURCE_SELECT });
    // Typed notes come back with their own text so they can be edited in place.
    const notes = new Map((await this.prisma.sourceItem.findMany({ where: { projectId, kind: "NOTE" }, select: { id: true, text: true } })).map((n) => [n.id, n.text]));
    return items.map((i) => (i.kind === "NOTE" ? { ...i, noteText: notes.get(i.id) ?? "" } : i));
  }

  private analyse(text: string | null) {
    if (!text) return { maskedText: null, piiFindings: [] as Prisma.InputJsonValue, injectionFlags: [] as Prisma.InputJsonValue, piiCount: 0 };
    const m = maskPersonalData(text);
    return { maskedText: m.masked, piiFindings: m.findings as unknown as Prisma.InputJsonValue, injectionFlags: findInjectionAttempts(text), piiCount: m.total };
  }

  async upload(user: AuthUser, projectId: string, file: Express.Multer.File) {
    await this.projects.getOrThrow(user, projectId);
    const ext = extensionOf(file.originalname);
    if (!ACCEPTED_EXTENSIONS.has(ext)) fail("MSG-UPL-01", HttpStatus.UNSUPPORTED_MEDIA_TYPE);
    if (file.size > this.config.MAX_UPLOAD_MB * 1024 * 1024) fail("MSG-UPL-02", HttpStatus.PAYLOAD_TOO_LARGE, { limit: `${this.config.MAX_UPLOAD_MB} MB` });
    const scan = await scanBuffer(file.buffer, { host: this.config.CLAMAV_HOST, port: this.config.CLAMAV_PORT });
    if (!scan.clean) {
      await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "source.rejected_malware", entityType: "project", entityId: projectId, projectId, data: { file: file.originalname, signature: scan.signature ?? "", engine: scan.engine } });
      fail("MSG-UPL-03", HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const text: string | null = await extractText(file.buffer, file.originalname).catch(() => null);
    const key = `${user.tenantId}/${projectId}/sources/${randomUUID()}${ext}`;
    await this.storage.put(key, file.buffer, file.mimetype);
    const { piiCount, ...analysed } = this.analyse(text);
    const item = await this.prisma.sourceItem.create({
      data: {
        tenantId: user.tenantId, projectId, kind: "UPLOAD", title: file.originalname, mimeType: file.mimetype,
        sizeBytes: file.size, storageKey: key, text, ...analysed, personalData: piiCount > 0, createdById: user.id,
      },
      select: SOURCE_SELECT,
    });
    await this.touch(projectId);
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "source.uploaded", entityType: "source_item", entityId: item.id, projectId, data: { title: item.title, sizeBytes: file.size, scan: scan.engine, piiFound: piiCount } });
    return item;
  }

  /**
   * Adds a typed note (extra requirements, corrections, client answers) to the intake pack. Tagged as a
   * requirements document, version 1, dated today and provided by the person, so it is ready for drafting.
   */
  async addNote(user: AuthUser, projectId: string, input: NoteInput, opts: { docType?: "REQUIREMENTS" | "OTHER"; provider?: string } = {}) {
    await this.projects.getOrThrow(user, projectId);
    const { piiCount, ...analysed } = this.analyse(input.text);
    const item = await this.prisma.sourceItem.create({
      data: {
        tenantId: user.tenantId, projectId, kind: "NOTE", title: input.title, mimeType: "text/plain", sizeBytes: Buffer.byteLength(input.text),
        text: input.text, ...analysed, personalData: piiCount > 0,
        docType: opts.docType ?? "REQUIREMENTS", version: "1", docDate: new Date().toISOString().slice(0, 10), provider: opts.provider ?? user.name, createdById: user.id,
      },
      select: SOURCE_SELECT,
    });
    await this.touch(projectId);
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "source.note_added", entityType: "source_item", entityId: item.id, projectId, data: { title: item.title, piiFound: piiCount } });
    return item;
  }

  /** Edits a typed note. The version goes up and, if it now holds personal data, the masked copy must be checked again. */
  async updateNote(user: AuthUser, projectId: string, sourceId: string, input: NoteInput) {
    await this.projects.getOrThrow(user, projectId);
    const prev = await this.prisma.sourceItem.findFirst({ where: { id: sourceId, projectId } });
    if (!prev) throw new NotFoundException("Input not found");
    if (prev.kind !== "NOTE") throw new BadRequestException("Only typed notes can be edited; upload a new version of a file instead");
    const { piiCount, ...analysed } = this.analyse(input.text);
    const item = await this.prisma.sourceItem.update({
      where: { id: sourceId },
      data: {
        title: input.title, text: input.text, sizeBytes: Buffer.byteLength(input.text), ...analysed, personalData: piiCount > 0,
        maskingConfirmedAt: null, maskingConfirmedById: null, version: String((Number(prev.version) || 1) + 1), docDate: new Date().toISOString().slice(0, 10),
      },
      select: SOURCE_SELECT,
    });
    await this.touch(projectId);
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "source.note_edited", entityType: "source_item", entityId: sourceId, projectId, data: { title: item.title, version: item.version } });
    return item;
  }

  /** Leaves an input out of drafting (or brings it back). It stays listed so earlier citations still resolve. */
  async setExcluded(user: AuthUser, projectId: string, sourceId: string, excluded: boolean) {
    await this.projects.getOrThrow(user, projectId);
    const item = await this.prisma.sourceItem.update({ where: { id: sourceId, projectId }, data: { excludedAt: excluded ? new Date() : null }, select: SOURCE_SELECT });
    await this.touch(projectId);
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: excluded ? "source.excluded" : "source.included", entityType: "source_item", entityId: sourceId, projectId, data: { title: item.title } });
    return item;
  }

  /**
   * Removes an input. If an earlier BRD was drafted from it, it is hidden but kept, so that version's sources
   * still resolve; otherwise it is deleted.
   */
  async remove(user: AuthUser, projectId: string, sourceId: string) {
    await this.projects.getOrThrow(user, projectId);
    const item = await this.prisma.sourceItem.findFirst({ where: { id: sourceId, projectId, removedAt: null } });
    if (!item) throw new NotFoundException("Input not found");
    const used = await this.prisma.workflowRun.count({ where: { projectId, input: { path: ["sourceIds"], array_contains: [sourceId] } } });
    if (used) await this.prisma.sourceItem.update({ where: { id: sourceId }, data: { removedAt: new Date(), excludedAt: item.excludedAt ?? new Date() } });
    else await this.prisma.sourceItem.delete({ where: { id: sourceId } });
    await this.touch(projectId);
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "source.removed", entityType: "source_item", entityId: sourceId, projectId, data: { title: item.title, keptForHistory: used > 0 } });
    return { removed: true, keptForHistory: used > 0 };
  }

  /** Uploads a newer copy of a document: it takes over the tags (version + 1) and the old copy is removed. */
  async replace(user: AuthUser, projectId: string, sourceId: string, file: Express.Multer.File) {
    const old = await this.prisma.sourceItem.findFirst({ where: { id: sourceId, projectId, removedAt: null } });
    if (!old) throw new NotFoundException("Input not found");
    if (old.kind !== "UPLOAD") throw new BadRequestException("Only uploaded files can be replaced; edit a note in place");
    const created = await this.upload(user, projectId, file);
    const n = Number(old.version);
    const next = await this.prisma.sourceItem.update({
      where: { id: created.id },
      data: { docType: old.docType, provider: old.provider, version: Number.isFinite(n) && old.version ? String(n + 1) : (old.version ? `${old.version}+` : "2"), docDate: new Date().toISOString().slice(0, 10) },
      select: SOURCE_SELECT,
    });
    await this.prisma.sourceItem.update({ where: { id: old.id }, data: { removedAt: new Date(), excludedAt: old.excludedAt ?? new Date(), replacedById: next.id } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "source.replaced", entityType: "source_item", entityId: next.id, projectId, data: { replaced: old.title, by: next.title } });
    return next;
  }

  listIdhiMeetings(user: AuthUser, query?: string) {
    return this.idhi.listMeetings({ tenantId: user.tenantId, query });
  }

  async importIdhi(user: AuthUser, projectId: string, meetingId: string) {
    await this.projects.getOrThrow(user, projectId);
    const meeting = await this.idhi.getMeeting({ tenantId: user.tenantId, meetingId }).catch((e: Error) => {
      throw new BadRequestException(e.message);
    });
    const { piiCount, ...analysed } = this.analyse(meeting.transcript);
    const item = await this.prisma.sourceItem.create({
      data: {
        tenantId: user.tenantId, projectId, kind: "IDHI_MEETING", title: meeting.title, mimeType: "text/plain", externalRef: meeting.id,
        text: meeting.transcript, ...analysed, personalData: piiCount > 0,
        docType: "MOM", version: "1", docDate: meeting.date.slice(0, 10), provider: "iDhi", createdById: user.id,
      },
      select: SOURCE_SELECT,
    });
    await this.touch(projectId);
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "source.idhi_imported", entityType: "source_item", entityId: item.id, projectId, data: { meetingId } });
    return item;
  }

  async tag(user: AuthUser, projectId: string, sourceId: string, input: TagSourceInput) {
    await this.projects.getOrThrow(user, projectId);
    const item = await this.prisma.sourceItem.update({
      where: { id: sourceId, projectId },
      data: { ...input, maskingConfirmedAt: input.personalData ? undefined : null },
      select: SOURCE_SELECT,
    });
    await this.touch(projectId);
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "source.tagged", entityType: "source_item", entityId: sourceId, projectId, data: input });
    return item;
  }

  /** The BA confirms the masked copy before any AI drafting uses it (IN-G01, VAL-GEN-01). */
  async confirmMasking(user: AuthUser, projectId: string, sourceId: string) {
    await this.projects.getOrThrow(user, projectId);
    const item = await this.prisma.sourceItem.update({
      where: { id: sourceId, projectId },
      data: { maskingConfirmedAt: new Date(), maskingConfirmedById: user.id },
      select: SOURCE_SELECT,
    });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "source.masking_confirmed", entityType: "source_item", entityId: sourceId, projectId });
    return item;
  }

  /** Download the original file; logged and only for the project team (BRD-DG-09). */
  async download(user: AuthUser, projectId: string, sourceId: string) {
    await this.projects.getOrThrow(user, projectId);
    const item = await this.prisma.sourceItem.findFirstOrThrow({ where: { id: sourceId, projectId } });
    if (!item.storageKey) throw new BadRequestException("This source has no stored file");
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "source.downloaded", entityType: "source_item", entityId: sourceId, projectId });
    return { item, body: await this.storage.get(item.storageKey) };
  }

  /** Intake readiness: IN-G01 and IN-G04 block the next step; IN-G02, IN-G03, IN-G05 and IN-G06 (documents for the project type) are advice. */
  async readiness(user: AuthUser, projectId: string): Promise<{ ready: boolean; rules: ReadinessRule[] }> {
    const p = await this.projects.getOrThrow(user, projectId);
    const items = await this.prisma.sourceItem.findMany({ where: { projectId, excludedAt: null } });
    const unmasked = items.filter((i) => i.personalData && !i.maskingConfirmedAt);
    const untagged = items.filter((i) => !i.docType || !i.version || !i.docDate || !i.provider);
    const hasDoc = items.length > 0;
    const type = (PROJECT_TYPES as readonly string[]).includes(p.projectType) ? (p.projectType as ProjectType) : "STANDARD";
    const tags = new Set(items.map((i) => i.docType));
    const missingDocs = INTAKE_DOCS[type].filter((d) => !tags.has(d.tag as never) && !(d.tag === "MOM" && items.some((i) => i.externalRef)));
    const hasSow = items.some((i) => i.docType === "SOW");
    // Only two rules block BRD drafting: masking (never waivable) and at least one input document.
    // The rest are advice: shown on the intake page, but they do not stop drafting.
    const rules: ReadinessRule[] = [
      { id: "IN-G01", title: "Personal data masked before AI", level: "NON_WAIVABLE", passed: unmasked.length === 0, note: unmasked.length ? `${unmasked.length} to review` : "Pass" },
      { id: "IN-G04", title: "At least one SOW, MOM or client document", level: "BLOCK", passed: hasDoc, note: hasDoc ? "Pass" : "Upload or import one document" },
      { id: "IN-G02", title: "Intake form and sign-off owner", level: "WARN", passed: Boolean(p.clientSignoffOwner && p.platforms.length), note: p.clientSignoffOwner ? "Add platforms" : "Name the sign-off owner" },
      { id: "IN-G03", title: "SOW uploaded", level: "WARN", passed: hasSow, note: hasSow ? "Pass" : "Recommended" },
      { id: "IN-G05", title: "Every document tagged", level: "WARN", passed: untagged.length === 0 && hasDoc, note: untagged.length ? `${untagged.length} untagged` : "Recommended" },
      { id: "IN-G06", title: `Documents for a ${PROJECT_TYPE_LABELS[type].toLowerCase()}`, level: "WARN", passed: missingDocs.length === 0, note: missingDocs.length ? `${missingDocs.length} not uploaded` : "Pass" },
    ];
    return { ready: rules.every((r) => r.passed || r.level === "WARN"), rules };
  }
}

@ApiTags("sources")
@ApiBearerAuth()
@Controller()
export class SourcesController {
  constructor(private readonly sources: SourcesService) {}

  @Get("projects/:projectId/sources")
  list(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string) {
    return this.sources.list(user, projectId);
  }

  @Get("projects/:projectId/readiness")
  readiness(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string) {
    return this.sources.readiness(user, projectId);
  }

  @Post("projects/:projectId/sources/upload")
  @RequirePermission("intake.edit")
  @ApiConsumes("multipart/form-data")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: 210 * 1024 * 1024 } }))
  upload(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException("file is required (multipart field 'file')");
    return this.sources.upload(user, projectId, file);
  }

  @Post("projects/:projectId/sources/notes")
  @RequirePermission("intake.edit")
  addNote(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Body(new ZodPipe(NoteSchema)) body: NoteInput) {
    return this.sources.addNote(user, projectId, body);
  }

  @Post("projects/:projectId/sources/:sourceId/note")
  @RequirePermission("intake.edit")
  updateNote(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Param("sourceId") sourceId: string, @Body(new ZodPipe(NoteSchema)) body: NoteInput) {
    return this.sources.updateNote(user, projectId, sourceId, body);
  }

  @Post("projects/:projectId/sources/:sourceId/remove")
  @RequirePermission("intake.edit")
  remove(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Param("sourceId") sourceId: string) {
    return this.sources.remove(user, projectId, sourceId);
  }

  @Post("projects/:projectId/sources/:sourceId/replace")
  @RequirePermission("intake.edit")
  @ApiConsumes("multipart/form-data")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: 210 * 1024 * 1024 } }))
  replace(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Param("sourceId") sourceId: string, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException("file is required (multipart field 'file')");
    return this.sources.replace(user, projectId, sourceId, file);
  }

  @Post("projects/:projectId/sources/:sourceId/exclude")
  @RequirePermission("intake.edit")
  exclude(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Param("sourceId") sourceId: string, @Body(new ZodPipe(ExcludeSchema)) body: z.infer<typeof ExcludeSchema>) {
    return this.sources.setExcluded(user, projectId, sourceId, body.excluded);
  }

  @Post("projects/:projectId/sources/:sourceId/tag")
  @RequirePermission("intake.edit")
  tag(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Param("sourceId") sourceId: string, @Body(new ZodPipe(TagSourceSchema)) body: TagSourceInput) {
    return this.sources.tag(user, projectId, sourceId, body);
  }

  @Post("projects/:projectId/sources/:sourceId/confirm-masking")
  @RequirePermission("intake.edit")
  confirmMasking(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Param("sourceId") sourceId: string) {
    return this.sources.confirmMasking(user, projectId, sourceId);
  }

  @Get("projects/:projectId/sources/:sourceId/file")
  async file(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Param("sourceId") sourceId: string, @Res() res: Response) {
    const { item, body } = await this.sources.download(user, projectId, sourceId);
    res.setHeader("content-type", item.mimeType ?? "application/octet-stream");
    res.setHeader("content-disposition", `attachment; filename="${encodeURIComponent(item.title)}"`);
    res.send(body);
  }

  @Get("integrations/idhi/meetings")
  @RequirePermission("intake.edit")
  meetings(@CurrentUser() user: AuthUser, @Query("q") q?: string) {
    return this.sources.listIdhiMeetings(user, q);
  }

  @Post("projects/:projectId/sources/idhi-import")
  @RequirePermission("intake.edit")
  importIdhi(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Body(new ZodPipe(IdhiImportSchema)) body: z.infer<typeof IdhiImportSchema>) {
    return this.sources.importIdhi(user, projectId, body.meetingId);
  }
}

@Module({
  controllers: [SourcesController],
  providers: [
    SourcesService,
    {
      provide: IDHI_ADAPTER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): IdhiAdapter =>
        config.IDHI_MODE === "http" && config.IDHI_BASE_URL ? new HttpIdhiAdapter(config.IDHI_BASE_URL, config.IDHI_API_KEY) : new MockIdhiAdapter(),
    },
  ],
  exports: [SourcesService],
})
export class SourcesModule {}
