import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Global, Injectable, Module, NotFoundException, Param, Patch, Post, Query, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { AiMemory } from "@prisma/client";
import { z } from "zod";
import { AI_CAPABILITIES, can, isSuperAdmin, memoryApplies, MEMORY_SCOPES, type AiCapability, type MemoryInstruction } from "@krama/shared";
import { PrismaService } from "../prisma/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { ProjectsService } from "../projects/projects.service.js";
import { ProjectsModule } from "../projects/projects.module.js";
import { CurrentUser, Public, type AuthUser } from "../common/auth-user.js";
import { InternalTokenGuard } from "../auth/guards.js";
import { ZodPipe } from "../common/zod.pipe.js";

const Capabilities = z.array(z.enum(AI_CAPABILITIES)).max(AI_CAPABILITIES.length).default([]);
export const CreateMemorySchema = z.object({
  scope: z.enum(MEMORY_SCOPES),
  projectId: z.string().min(1).optional(),
  text: z.string().trim().min(5, "Write the instruction").max(4000),
  capabilities: Capabilities,
});
export type CreateMemoryInput = z.infer<typeof CreateMemorySchema>;
const UpdateMemorySchema = z.object({
  text: z.string().trim().min(5).max(4000).optional(),
  capabilities: z.array(z.enum(AI_CAPABILITIES)).max(AI_CAPABILITIES.length).optional(),
  active: z.boolean().optional(),
});
type UpdateMemoryInput = z.infer<typeof UpdateMemorySchema>;

/**
 * Krama memory: standing instructions applied to every AI step ("Include positive, negative and edge-case
 * scenarios in all test cases"). Organisation-wide ones are kept by the leads and Super Admins; project ones by
 * the project team. Every change is versioned; deleted instructions stay in the history.
 */
@Injectable()
export class MemoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly projects: ProjectsService,
  ) {}

  private canOrg(user: AuthUser) {
    return isSuperAdmin(user.roles) || can(user.roles, "memory.org");
  }

  private async assertCanEdit(user: AuthUser, m: Pick<AiMemory, "scope" | "projectId">) {
    if (m.scope === "ORG") {
      if (!this.canOrg(user)) throw new ForbiddenException("Organisation-wide memory is kept by the leads and Super Admins");
    } else {
      if (!m.projectId) throw new BadRequestException("Choose the project");
      await this.projects.getOrThrow(user, m.projectId);
    }
  }

  private async one(user: AuthUser, id: string) {
    const m = await this.prisma.aiMemory.findFirst({ where: { id, tenantId: user.tenantId, deletedAt: null } });
    if (!m) throw new NotFoundException("Instruction not found");
    if (m.scope === "PROJECT" && m.projectId) await this.projects.getOrThrow(user, m.projectId);
    return m;
  }

  /** Organisation instructions, plus one project's (or, without a project, those of every project the person can see). */
  async list(user: AuthUser, projectId?: string) {
    if (projectId) await this.projects.getOrThrow(user, projectId);
    const visible = projectId ? [projectId] : (await this.prisma.project.findMany({ where: this.projects.visibleWhere(user), select: { id: true } })).map((p) => p.id);
    const rows = await this.prisma.aiMemory.findMany({
      where: { tenantId: user.tenantId, deletedAt: null, OR: [{ scope: "ORG" }, { scope: "PROJECT", projectId: { in: visible } }] },
      orderBy: [{ scope: "asc" }, { updatedAt: "desc" }],
    });
    const names = new Map((await this.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.updatedById))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    const projects = new Map((await this.prisma.project.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.projectId).filter((x): x is string => !!x))] } }, select: { id: true, name: true, code: true } })).map((p) => [p.id, p]));
    return {
      canEditOrg: this.canOrg(user),
      items: rows.map((r) => ({ ...r, updatedBy: names.get(r.updatedById) ?? "Unknown", project: r.projectId ? projects.get(r.projectId) ?? null : null })),
    };
  }

  async create(user: AuthUser, input: CreateMemoryInput) {
    const scope = input.scope;
    const projectId = scope === "PROJECT" ? input.projectId ?? null : null;
    await this.assertCanEdit(user, { scope, projectId });
    const m = await this.prisma.aiMemory.create({
      data: {
        tenantId: user.tenantId, scope, projectId, text: input.text, capabilities: input.capabilities, createdById: user.id, updatedById: user.id,
        versions: { create: { version: 1, action: "created", text: input.text, capabilities: input.capabilities, active: true, changedById: user.id } },
      },
    });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "memory.created", entityType: "ai_memory", entityId: m.id, projectId: projectId ?? undefined, data: { scope, capabilities: input.capabilities } });
    return m;
  }

  async update(user: AuthUser, id: string, input: UpdateMemoryInput) {
    const m = await this.one(user, id);
    await this.assertCanEdit(user, m);
    const next = { text: input.text ?? m.text, capabilities: input.capabilities ?? m.capabilities, active: input.active ?? m.active };
    const action = input.active === false && m.active ? "disabled" : input.active === true && !m.active ? "enabled" : "edited";
    const updated = await this.prisma.aiMemory.update({
      where: { id },
      data: { ...next, version: m.version + 1, updatedById: user.id, versions: { create: { version: m.version + 1, action, ...next, changedById: user.id } } },
    });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: `memory.${action}`, entityType: "ai_memory", entityId: id, projectId: m.projectId ?? undefined, data: { version: updated.version } });
    return updated;
  }

  async remove(user: AuthUser, id: string) {
    const m = await this.one(user, id);
    await this.assertCanEdit(user, m);
    await this.prisma.aiMemory.update({
      where: { id },
      data: { deletedAt: new Date(), active: false, version: m.version + 1, updatedById: user.id, versions: { create: { version: m.version + 1, action: "deleted", text: m.text, capabilities: m.capabilities, active: false, changedById: user.id } } },
    });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "memory.deleted", entityType: "ai_memory", entityId: id, projectId: m.projectId ?? undefined, data: {} });
    return { deleted: true };
  }

  async history(user: AuthUser, id: string) {
    const m = await this.prisma.aiMemory.findFirst({ where: { id, tenantId: user.tenantId } });
    if (!m) throw new NotFoundException("Instruction not found");
    if (m.projectId) await this.projects.getOrThrow(user, m.projectId);
    const versions = await this.prisma.aiMemoryVersion.findMany({ where: { memoryId: id }, orderBy: { version: "desc" } });
    const names = new Map((await this.prisma.user.findMany({ where: { id: { in: [...new Set(versions.map((v) => v.changedById))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    return { memory: m, versions: versions.map((v) => ({ ...v, changedBy: names.get(v.changedById) ?? "Unknown" })) };
  }

  /** The instructions an AI step for this project applies (organisation first, then project). */
  async instructionsFor(tenantId: string, projectId: string | null, cap: AiCapability): Promise<MemoryInstruction[]> {
    const rows = await this.prisma.aiMemory.findMany({
      where: { tenantId, active: true, deletedAt: null, OR: [{ scope: "ORG" }, ...(projectId ? [{ scope: "PROJECT", projectId }] : [])] },
      orderBy: [{ scope: "asc" }, { createdAt: "asc" }],
    });
    return rows.filter((r) => memoryApplies(r.capabilities, cap)).map((r) => ({ scope: r.scope as MemoryInstruction["scope"], text: r.text }));
  }
}

@ApiTags("memory")
@Controller("memory")
export class MemoryController {
  constructor(private readonly memory: MemoryService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query("projectId") projectId?: string) {
    return this.memory.list(user, projectId || undefined);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body(new ZodPipe(CreateMemorySchema)) body: CreateMemoryInput) {
    return this.memory.create(user, body);
  }

  @Patch(":id")
  update(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body(new ZodPipe(UpdateMemorySchema)) body: UpdateMemoryInput) {
    return this.memory.update(user, id, body);
  }

  @Delete(":id")
  remove(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.memory.remove(user, id);
  }

  @Get(":id/history")
  history(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return this.memory.history(user, id);
  }
}

/** For the AI worker: the instructions to apply to one model call (read live, so changes apply to later stages). */
@Controller("internal/ai-instructions")
export class InternalInstructionsController {
  constructor(private readonly memory: MemoryService, private readonly prisma: PrismaService) {}

  @Public()
  @UseGuards(InternalTokenGuard)
  @Get(":projectId")
  async get(@Param("projectId") projectId: string, @Query("capability") capability?: string) {
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { tenantId: true } });
    if (!project) return { instructions: [] };
    const cap = (AI_CAPABILITIES as readonly string[]).includes(capability ?? "") ? (capability as AiCapability) : "brd";
    return { instructions: await this.memory.instructionsFor(project.tenantId, projectId, cap) };
  }
}

@Global()
@Module({ imports: [ProjectsModule], controllers: [MemoryController, InternalInstructionsController], providers: [MemoryService], exports: [MemoryService] })
export class MemoryModule {}
