import { Body, Controller, Delete, Get, Global, HttpCode, Module, Param, Patch, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { z } from "zod";
import { CreateProjectSchema, type CreateProjectInput } from "@krama/shared";
import { CurrentUser, RequirePermission, type AuthUser } from "../common/auth-user.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { ProjectsService } from "./projects.service.js";

const UpdateIntakeSchema = CreateProjectSchema.partial();
const MemberSchema = z.object({ userId: z.string().min(1) });
const CloseSchema = z.object({ status: z.enum(["CLOSED", "CANCELLED"]).default("CLOSED"), reason: z.string().trim().min(10, "Explain why (at least 10 characters)").max(2000) });
const ReasonSchema = z.object({ reason: z.string().trim().min(10, "Explain why (at least 10 characters)").max(2000) });
const DeleteSchema = ReasonSchema.extend({ confirmCode: z.string().trim().min(2).max(8) });

@ApiTags("projects")
@ApiBearerAuth()
@Controller()
export class ProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly prisma: PrismaService,
  ) {}

  @Get("projects")
  list(@CurrentUser() user: AuthUser) {
    return this.projects.list(user);
  }

  @Get("inbox")
  inbox(@CurrentUser() user: AuthUser) {
    return this.projects.inbox(user);
  }

  @Post("projects")
  @RequirePermission("project.create")
  create(@CurrentUser() user: AuthUser, @Body(new ZodPipe(CreateProjectSchema)) body: CreateProjectInput) {
    return this.projects.create(user, body);
  }

  @Get("projects/:projectId")
  get(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string) {
    return this.projects.get(user, projectId);
  }

  @Patch("projects/:projectId/intake")
  @RequirePermission("intake.edit")
  updateIntake(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Body(new ZodPipe(UpdateIntakeSchema)) body: Partial<CreateProjectInput>) {
    return this.projects.updateIntake(user, projectId, body);
  }

  @Get("projects/:projectId/activity")
  activity(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string) {
    return this.projects.activity(user, projectId);
  }

  /** People a Tech Architect can assign (active users with a delivery role). */
  @Get("people")
  @RequirePermission("project.assign")
  people(@CurrentUser() user: AuthUser) {
    return this.prisma.user.findMany({ where: { tenantId: user.tenantId, active: true }, select: { id: true, name: true, email: true, roles: true }, orderBy: { name: "asc" } });
  }

  @Get("profile")
  profile(@CurrentUser() user: AuthUser) {
    return this.projects.profile(user);
  }

  @Get("projects/:projectId/overview")
  overview(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string) {
    return this.projects.overview(user, projectId);
  }

  @Post("projects/:projectId/close")
  @HttpCode(200)
  @RequirePermission("project.close")
  close(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Body(new ZodPipe(CloseSchema)) body: z.infer<typeof CloseSchema>) {
    return this.projects.close(user, projectId, body);
  }

  @Post("projects/:projectId/reopen")
  @HttpCode(200)
  @RequirePermission("project.close")
  reopen(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Body(new ZodPipe(ReasonSchema)) body: z.infer<typeof ReasonSchema>) {
    return this.projects.reopen(user, projectId, body.reason);
  }

  @Post("projects/:projectId/delete")
  @HttpCode(200)
  @RequirePermission("project.close")
  remove(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Body(new ZodPipe(DeleteSchema)) body: z.infer<typeof DeleteSchema>) {
    return this.projects.remove(user, projectId, body);
  }

  @Post("projects/:projectId/members")
  @RequirePermission("project.assign")
  addMember(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Body(new ZodPipe(MemberSchema)) body: z.infer<typeof MemberSchema>) {
    return this.projects.addMember(user, projectId, body.userId);
  }

  @Delete("projects/:projectId/members/:userId")
  @HttpCode(204)
  @RequirePermission("project.assign")
  removeMember(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Param("userId") userId: string) {
    return this.projects.removeMember(user, projectId, userId);
  }
}

@Global()
@Module({ controllers: [ProjectsController], providers: [ProjectsService], exports: [ProjectsService] })
export class ProjectsModule {}
