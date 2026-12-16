import { Body, Controller, Delete, Get, HttpCode, Module, Param, Post, Put, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { z } from "zod";
import { CurrentUser, RequirePermission, type AuthUser } from "../common/auth-user.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { GitService } from "./git.service.js";
import { CodeService } from "./code.service.js";

const LinkSchema = z.object({ repoUrl: z.string().trim().min(8).max(300), branch: z.string().trim().max(80).optional(), token: z.string().max(500).optional() });
const McpSchema = z.object({ name: z.string().trim().max(80).optional(), url: z.string().trim().min(8).max(500), token: z.string().max(2000).optional() });
const GenSchema = z.object({ confirmTokens: z.boolean().optional(), change: z.string().trim().max(4000).optional() });
const PushSchema = z.object({ branch: z.string().trim().max(80).optional(), openPr: z.boolean().optional() });

@ApiTags("git")
@ApiBearerAuth()
@Controller("projects/:projectId")
export class GitController {
  constructor(private readonly git: GitService, private readonly code: CodeService) {}

  @Get("git") status(@CurrentUser() u: AuthUser, @Param("projectId") p: string) { return this.git.status(u, p); }

  @Put("git") @RequirePermission("stack.select")
  link(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Body(new ZodPipe(LinkSchema)) b: z.infer<typeof LinkSchema>) { return this.git.link(u, p, b); }

  @Delete("git") @RequirePermission("stack.select")
  unlink(@CurrentUser() u: AuthUser, @Param("projectId") p: string) { return this.git.unlink(u, p); }

  @Post("git/test") @HttpCode(200) @RequirePermission("stack.select")
  test(@CurrentUser() u: AuthUser, @Param("projectId") p: string) { return this.git.test(u, p); }

  @Put("git/mcp") @RequirePermission("stack.select")
  saveMcp(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Body(new ZodPipe(McpSchema)) b: z.infer<typeof McpSchema>) { return this.git.saveMcp(u, p, b); }

  @Delete("git/mcp") @RequirePermission("stack.select")
  removeMcp(@CurrentUser() u: AuthUser, @Param("projectId") p: string) { return this.git.removeMcp(u, p); }

  @Post("git/mcp/test") @HttpCode(200) @RequirePermission("stack.select")
  testMcp(@CurrentUser() u: AuthUser, @Param("projectId") p: string) { return this.git.testMcp(u, p); }

  @Get("code/run") codeRun(@CurrentUser() u: AuthUser, @Param("projectId") p: string) { return this.code.latestRun(u, p); }

  @Get("code") codes(@CurrentUser() u: AuthUser, @Param("projectId") p: string) { return this.code.list(u, p); }

  @Post("code/generate") @HttpCode(200) @RequirePermission("stack.select")
  generate(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Body(new ZodPipe(GenSchema)) b: z.infer<typeof GenSchema>) { return this.code.generate(u, p, b.confirmTokens, b.change); }

  @Get("code/:bundleId") detail(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Param("bundleId") id: string) { return this.code.detail(u, p, id); }

  @Get("code/:bundleId/file") file(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Param("bundleId") id: string, @Query("path") path: string) { return this.code.file(u, p, id, path ?? ""); }

  @Get("code/:bundleId/download")
  async download(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Param("bundleId") id: string, @Res() res: Response) {
    const f = await this.code.zip(u, p, id);
    res.setHeader("content-type", f.type);
    res.setHeader("content-disposition", `attachment; filename="${f.name}"`);
    res.send(f.body);
  }

  @Post("code/:bundleId/push") @HttpCode(200) @RequirePermission("stack.select")
  push(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Param("bundleId") id: string, @Body(new ZodPipe(PushSchema)) b: z.infer<typeof PushSchema>) { return this.code.push(u, p, id, b); }
}

@Module({ controllers: [GitController], providers: [GitService, CodeService], exports: [GitService, CodeService] })
export class GitModule {}
