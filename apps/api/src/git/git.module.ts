import { Body, Controller, Delete, Get, HttpCode, Module, Param, Post, Put, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import { z } from "zod";
import { CurrentUser, RequirePermission, type AuthUser } from "../common/auth-user.js";
import { ZodPipe } from "../common/zod.pipe.js";
import { GitService } from "./git.service.js";
import { CodeService } from "./code.service.js";
import { LayerRepoService } from "./layer-repo.service.js";
import { CodePushService } from "./code-push.service.js";
import { GitAuthService, type OAuthProvider } from "./git-auth.service.js";

const LinkSchema = z.object({ repoUrl: z.string().trim().min(8).max(300), branch: z.string().trim().max(80).optional(), token: z.string().max(500).optional() });
const McpSchema = z.object({ name: z.string().trim().max(80).optional(), url: z.string().trim().min(8).max(500), token: z.string().max(2000).optional() });
const GenSchema = z.object({ confirmTokens: z.boolean().optional(), change: z.string().trim().max(4000).optional(), layer: z.string().trim().max(40).optional() });
const LayerPushSchema = z.object({ bundleId: z.string().max(60), paths: z.array(z.string().max(400)).min(1).max(2000), message: z.string().trim().min(3).max(500), expectedHead: z.string().max(80).optional(), onMoved: z.enum(["stop", "merge"]).optional(), conflictPolicy: z.enum(["stop", "ours", "theirs"]).optional() });
const FileSaveSchema = z.object({ path: z.string().trim().min(1).max(400), content: z.string().max(200_000) });
const FileRegenSchema = z.object({ path: z.string().trim().min(1).max(400), change: z.string().trim().min(3).max(4000), confirmTokens: z.boolean().optional() });
const FilePathSchema = z.object({ path: z.string().trim().min(1).max(400) });
const LayerRepoSchema = z.object({ repoUrl: z.string().trim().min(8).max(300), branch: z.string().trim().min(1).max(80), token: z.string().max(500).optional(), authMode: z.enum(["TOKEN", "OAUTH", "APP"]).optional() });
const OAuthStartSchema = z.object({ returnTo: z.string().max(500).default("/") });
const OAuthCallbackSchema = z.object({ code: z.string().min(1).max(2000), state: z.string().min(1).max(2000) });
const ProviderSchema = z.enum(["github", "azure"]);
const PushSchema = z.object({ branch: z.string().trim().max(80).optional(), openPr: z.boolean().optional() });

@ApiTags("git")
@ApiBearerAuth()
@Controller("projects/:projectId")
export class GitController {
  constructor(private readonly git: GitService, private readonly code: CodeService, private readonly layerRepos: LayerRepoService, private readonly pusher: CodePushService) {}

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

  @Get("code/layers") layers(@CurrentUser() u: AuthUser, @Param("projectId") p: string) { return this.code.layers(u, p); }

  @Put("code/layers/:layer/repo") @RequirePermission("code.generate")
  saveLayerRepo(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Param("layer") layer: string, @Body(new ZodPipe(LayerRepoSchema)) b: z.infer<typeof LayerRepoSchema>) { return this.layerRepos.save(u, p, layer, b); }

  @Post("code/layers/:layer/repo/test") @HttpCode(200) @RequirePermission("code.generate")
  testLayerRepo(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Param("layer") layer: string) { return this.layerRepos.test(u, p, layer); }

  @Delete("code/layers/:layer/repo") @RequirePermission("code.generate")
  removeLayerRepo(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Param("layer") layer: string) { return this.layerRepos.remove(u, p, layer); }

  @Get("code/layers/:layer/changes") @RequirePermission("code.push")
  layerChanges(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Param("layer") layer: string, @Query("bundleId") bundleId: string) { return this.pusher.changes(u, p, layer, bundleId ?? ""); }

  @Get("code/layers/:layer/diff") @RequirePermission("code.push")
  layerDiff(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Param("layer") layer: string, @Query("bundleId") bundleId: string, @Query("path") path: string) { return this.pusher.fileDiff(u, p, layer, bundleId ?? "", path ?? ""); }

  @Post("code/layers/:layer/push") @HttpCode(200) @RequirePermission("code.push")
  layerPush(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Param("layer") layer: string, @Body(new ZodPipe(LayerPushSchema)) b: z.infer<typeof LayerPushSchema>) { return this.pusher.push(u, p, layer, b); }

  @Get("code/layers/:layer/pushes") layerPushes(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Param("layer") layer: string) { return this.pusher.history(u, p, layer); }

  @Get("code") codes(@CurrentUser() u: AuthUser, @Param("projectId") p: string) { return this.code.list(u, p); }

  @Post("code/generate") @HttpCode(200) @RequirePermission("code.generate")
  generate(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Body(new ZodPipe(GenSchema)) b: z.infer<typeof GenSchema>) { return this.code.generate(u, p, b.confirmTokens, b.change, b.layer); }

  @Get("code/:bundleId") detail(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Param("bundleId") id: string) { return this.code.detail(u, p, id); }

  @Put("code/:bundleId/file") @RequirePermission("code.push")
  saveFile(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Param("bundleId") id: string, @Body(new ZodPipe(FileSaveSchema)) b: z.infer<typeof FileSaveSchema>) { return this.code.saveFile(u, p, id, b.path, b.content); }

  @Post("code/:bundleId/file/restore") @HttpCode(200) @RequirePermission("code.push")
  restoreFile(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Param("bundleId") id: string, @Body(new ZodPipe(FilePathSchema)) b: z.infer<typeof FilePathSchema>) { return this.code.restoreFile(u, p, id, b.path); }

  @Post("code/:bundleId/file/regenerate") @HttpCode(200) @RequirePermission("code.generate")
  regenerateFile(@CurrentUser() u: AuthUser, @Param("projectId") p: string, @Param("bundleId") id: string, @Body(new ZodPipe(FileRegenSchema)) b: z.infer<typeof FileRegenSchema>) { return this.code.regenerateFile(u, p, id, b.path, b.change, b.confirmTokens); }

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

/** Connected accounts and what sign-in options are set up, for the repository section of the code page. */
@ApiTags("git")
@ApiBearerAuth()
@Controller("git")
export class GitAuthController {
  constructor(private readonly auth: GitAuthService) {}

  @Get("auth/status") status(@CurrentUser() u: AuthUser) { return this.auth.status(u); }

  @Post("oauth/:provider/start") @HttpCode(200) @RequirePermission("code.generate")
  start(@CurrentUser() u: AuthUser, @Param("provider", new ZodPipe(ProviderSchema)) provider: OAuthProvider, @Body(new ZodPipe(OAuthStartSchema)) b: z.infer<typeof OAuthStartSchema>) { return this.auth.oauthStart(u, provider, b.returnTo); }

  @Post("oauth/:provider/callback") @HttpCode(200) @RequirePermission("code.generate")
  callback(@CurrentUser() u: AuthUser, @Param("provider", new ZodPipe(ProviderSchema)) provider: OAuthProvider, @Body(new ZodPipe(OAuthCallbackSchema)) b: z.infer<typeof OAuthCallbackSchema>) { return this.auth.oauthCallback(u, provider, b.code, b.state); }

  @Delete("oauth/:provider") @RequirePermission("code.generate")
  disconnect(@CurrentUser() u: AuthUser, @Param("provider", new ZodPipe(ProviderSchema)) provider: OAuthProvider) { return this.auth.disconnect(u, provider); }
}

@Module({ controllers: [GitController, GitAuthController], providers: [GitService, GitAuthService, CodeService, LayerRepoService, CodePushService], exports: [GitService, GitAuthService, CodeService, LayerRepoService, CodePushService] })
export class GitModule {
  constructor(layerRepos: LayerRepoService, pusher: CodePushService) {
    layerRepos.azure = (url, token) => pusher.azureVerify(url, token);
  }
}
