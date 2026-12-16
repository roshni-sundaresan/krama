import { BadRequestException, ConflictException, Body, Controller, Delete, Get, Inject, Injectable, Module, NotFoundException, Param, Post, Put, Query, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { Prisma } from "@prisma/client";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import {
  AI_CAPABILITIES,
  AI_CAPABILITY_LABELS,
  AI_PROVIDER_INFO,
  AI_PROVIDERS,
  estimateAiRun,
  resolveAiRoute,
  type AiEstimate,
  type AiCapability,
  type AiProvider,
  type AiRouting,
} from "@krama/shared";
import { APP_CONFIG, type AppConfig } from "../config.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { CurrentUser, Public, type AuthUser } from "../common/auth-user.js";
import { InternalTokenGuard } from "../auth/guards.js";
import { ZodPipe } from "../common/zod.pipe.js";

const ProviderSchema = z.enum(AI_PROVIDERS);
const ModelId = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._\-:@/]{1,100}$/, "Enter a valid model id");

const SaveKeySchema = z.object({
  provider: ProviderSchema,
  apiKey: z.string().trim().min(1, "Paste the API key"),
  baseUrl: z.string().trim().url("Enter the service's base URL, for example https://api.example.com/v1").optional(),
  /** Model used with this key when a task has none chosen. Required for OpenAI-compatible services. */
  model: z.union([ModelId, z.literal("")]).optional(),
});
type SaveKeyInput = z.infer<typeof SaveKeySchema>;

const RoutingSchema = z.object({
  routing: z.record(
    z.enum(AI_CAPABILITIES),
    z.object({ provider: z.union([ProviderSchema, z.literal("rules")]), model: z.union([ModelId, z.literal("")]).optional() }),
  ),
});
type RoutingInput = z.infer<typeof RoutingSchema>;

const keyModels = (keys: { provider: string; model: string | null }[]) =>
  Object.fromEntries(keys.map((k) => [k.provider, k.model])) as Partial<Record<AiProvider, string | null>>;

export interface AiEngine {
  provider: AiProvider | "rules";
  providerLabel: string;
  model: string | null;
  hint: string | null;
}

/**
 * Personal AI keys. Each person saves their own key per provider (Anthropic, DeepSeek or any OpenAI-compatible
 * service) and chooses, per Krama task, the provider and model. Keys are AES-256-GCM encrypted and never returned.
 */
@Injectable()
export class AiKeysService {
  private readonly key: Buffer;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.key = createHash("sha256").update(`krama-ai-key:${config.AI_KEY_SECRET ?? config.API_JWT_SECRET}`).digest();
  }

  private encrypt(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), enc.toString("base64")].join(".");
  }

  private decrypt(stored: string): string | null {
    try {
      const [v, iv, tag, enc] = stored.split(".");
      if (v !== "v1" || !iv || !tag || !enc) return null;
      const d = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64"));
      d.setAuthTag(Buffer.from(tag, "base64"));
      return Buffer.concat([d.update(Buffer.from(enc, "base64")), d.final()]).toString("utf8");
    } catch {
      return null; // secret changed: the person re-enters the key
    }
  }

  /** Optional Figma connection: checks the token with Figma, then stores it encrypted. Never returned. */
  async saveFigmaToken(user: AuthUser, token: string) {
    const t = token.trim();
    if (t.length < 20 || /\s/.test(t)) throw new BadRequestException("This does not look like a Figma access token (create one in Figma: Settings → Security → Personal access tokens).");
    let handle: string | null = null;
    try {
      const r = await fetch("https://api.figma.com/v1/me", { headers: { "X-Figma-Token": t }, signal: AbortSignal.timeout(10_000) });
      if (r.status === 403 || r.status === 401) throw new BadRequestException("Figma did not accept this token. Check it and the scopes (file content: read).");
      if (r.ok) handle = ((await r.json()) as { handle?: string }).handle ?? null;
    } catch (e) {
      if (e instanceof BadRequestException) throw e; // Figma unreachable: saved unchecked, checked on first use
    }
    const data = { tokenEnc: this.encrypt(t), hint: t.slice(-4), handle };
    await this.prisma.userFigmaToken.upsert({ where: { userId: user.id }, create: { userId: user.id, ...data }, update: data });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "figma.token_saved", entityType: "user", entityId: user.id, data: { verified: !!handle } });
    return this.figmaStatus(user);
  }

  async figmaStatus(user: AuthUser) {
    const k = await this.prisma.userFigmaToken.findUnique({ where: { userId: user.id } });
    return { connected: !!k, hint: k?.hint ?? null, handle: k?.handle ?? null, updatedAt: k?.updatedAt ?? null };
  }

  async removeFigmaToken(user: AuthUser) {
    await this.prisma.userFigmaToken.deleteMany({ where: { userId: user.id } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "figma.token_removed", entityType: "user", entityId: user.id, data: {} });
    return this.figmaStatus(user);
  }

  /** The person's decrypted Figma token for a server-side call, or null when they have not connected Figma. */
  async figmaToken(userId: string): Promise<string | null> {
    const k = await this.prisma.userFigmaToken.findUnique({ where: { userId } });
    return k ? this.decrypt(k.tokenEnc) : null;
  }

  private async load(userId: string) {
    const [u, keys] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: userId }, select: { aiRouting: true, active: true } }),
      this.prisma.userAiKey.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    ]);
    return { routing: (u?.aiRouting ?? null) as AiRouting | null, active: !!u?.active, keys };
  }

  /** What a task started by this person will use. */
  async engine(userId: string, cap: AiCapability): Promise<AiEngine> {
    const { routing, keys } = await this.load(userId);
    const r = resolveAiRoute(routing, keys.map((k) => k.provider as AiProvider), cap, keyModels(keys));
    if (r.provider === "rules") return { provider: "rules", providerLabel: "Placeholder rules", model: null, hint: null };
    return { provider: r.provider, providerLabel: AI_PROVIDER_INFO[r.provider].label, model: r.model, hint: keys.find((k) => k.provider === r.provider)?.hint ?? null };
  }

  private readonly modelCache = new Map<string, { until: number; ids: string[] }>();

  /**
   * The models this key can use, read live from the provider (cached for 10 minutes). Empty when the provider
   * cannot be reached; the profile then falls back to Krama's suggestions.
   */
  private async liveModels(k: { userId: string; provider: string; keyEnc: string; baseUrl: string | null; updatedAt: Date }): Promise<string[]> {
    const cacheKey = `${k.userId}:${k.provider}:${k.updatedAt.getTime()}`;
    const hit = this.modelCache.get(cacheKey);
    if (hit && hit.until > Date.now()) return hit.ids;
    const info = AI_PROVIDER_INFO[k.provider as AiProvider];
    const apiKey = info ? this.decrypt(k.keyEnc) : null;
    const base = (k.baseUrl ?? info?.defaultBaseUrl ?? "").replace(/\/+$/, "");
    let ids: string[] = [];
    if (apiKey && base) {
      try {
        const anthropic = info!.protocol === "anthropic";
        const res = await fetch(anthropic ? `${base}/v1/models?limit=100` : `${base}/models`, {
          headers: anthropic ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" } : { authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(8_000),
        });
        if (res.ok) {
          const body = (await res.json()) as { data?: { id?: string }[] };
          ids = (body.data ?? []).map((m) => m.id ?? "").filter((x) => x && /^[A-Za-z0-9][A-Za-z0-9._\-:@/]{1,100}$/.test(x)).sort();
        }
      } catch {
        ids = [];
      }
    }
    this.modelCache.set(cacheKey, { until: Date.now() + (ids.length ? 600_000 : 60_000), ids });
    return ids;
  }

  /** The person's own token use from Krama's log: totals, this month, by step and by model, and the latest runs. */
  async usage(user: AuthUser) {
    const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
    const where = { tenantId: user.tenantId, userId: user.id };
    const num = (v: { toString(): string } | null | undefined) => Number(v?.toString() ?? 0);
    const sum = (a: { _sum: { inputTokens: number | null; outputTokens: number | null; costUsd: { toString(): string } | null }; _count?: number }) => ({ inputTokens: a._sum.inputTokens ?? 0, outputTokens: a._sum.outputTokens ?? 0, costUsd: num(a._sum.costUsd), calls: a._count ?? 0 });
    const [all, month, byTask, byModel, recent, org] = await Promise.all([
      this.prisma.tokenUsage.aggregate({ where, _sum: { inputTokens: true, outputTokens: true, costUsd: true }, _count: true }),
      this.prisma.tokenUsage.aggregate({ where: { ...where, createdAt: { gte: monthStart } }, _sum: { inputTokens: true, outputTokens: true, costUsd: true }, _count: true }),
      this.prisma.tokenUsage.groupBy({ by: ["task"], where, _sum: { inputTokens: true, outputTokens: true, costUsd: true }, _count: true }),
      this.prisma.tokenUsage.groupBy({ by: ["provider", "modelId"], where, _sum: { inputTokens: true, outputTokens: true, costUsd: true }, _count: true }),
      this.prisma.tokenUsage.findMany({ where, orderBy: { createdAt: "desc" }, take: 10, select: { id: true, task: true, provider: true, modelId: true, inputTokens: true, outputTokens: true, costUsd: true, createdAt: true, project: { select: { code: true, name: true } } } }),
      this.prisma.tokenUsage.aggregate({ where: { tenantId: user.tenantId, createdAt: { gte: monthStart } }, _sum: { inputTokens: true, outputTokens: true, costUsd: true } }),
    ]);
    return {
      total: sum(all),
      thisMonth: sum(month),
      orgThisMonth: sum(org),
      byTask: byTask.map((r) => ({ task: r.task, ...sum(r) })).sort((a, b) => b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens)),
      byModel: byModel.map((r) => ({ provider: r.provider, model: r.modelId, ...sum(r) })).sort((a, b) => b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens)),
      recent: recent.map((r) => ({ id: r.id, task: r.task, provider: r.provider, model: r.modelId, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: num(r.costUsd), at: r.createdAt, project: r.project ? `${r.project.code} ${r.project.name}` : null })),
    };
  }

  async status(user: AuthUser) {
    const { routing, keys } = await this.load(user.id);
    const saved = keys.map((k) => k.provider as AiProvider);
    const live = Object.fromEntries(await Promise.all(keys.map(async (k) => [k.provider, await this.liveModels({ ...k, userId: user.id })] as const)));
    return {
      liveModels: live as Record<string, string[]>,
      keys: keys.map((k) => ({ provider: k.provider, label: AI_PROVIDER_INFO[k.provider as AiProvider]?.label ?? k.provider, hint: k.hint, baseUrl: k.baseUrl, model: k.model, updatedAt: k.updatedAt })),
      routing: AI_CAPABILITIES.map((cap) => ({ capability: cap, label: AI_CAPABILITY_LABELS[cap], ...resolveAiRoute(routing, saved, cap, keyModels(keys)) })),
      providers: AI_PROVIDERS.map((p) => {
        const i = AI_PROVIDER_INFO[p];
        return { id: p, label: i.label, defaultModel: i.defaultModel, models: i.models, keyHint: i.keyHint, consoleUrl: i.consoleUrl, needsBaseUrl: !i.defaultBaseUrl };
      }),
    };
  }

  /** Checks the key with the provider. Returns an error message, or verified=false when the provider cannot be reached. */
  private async verify(provider: AiProvider, apiKey: string, baseUrl: string): Promise<{ error: string | null; verified: boolean }> {
    const info = AI_PROVIDER_INFO[provider];
    const url = info.protocol === "anthropic" ? `${baseUrl}/v1/models?limit=1` : `${baseUrl}/models`;
    const headers: Record<string, string> = info.protocol === "anthropic" ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" } : { authorization: `Bearer ${apiKey}` };
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
      if (res.status === 401 || res.status === 403) return { error: `${info.label} rejected this API key. Check that it is copied in full and is active.`, verified: false };
      return { error: null, verified: res.ok };
    } catch {
      return { error: null, verified: false };
    }
  }

  async saveKey(user: AuthUser, input: SaveKeyInput) {
    const info = AI_PROVIDER_INFO[input.provider];
    if (!info.keyPattern.test(input.apiKey)) throw new BadRequestException(`This does not look like a ${info.label} API key${info.keyHint ? ` (${info.keyHint})` : ""}.`);
    const baseUrl = (input.baseUrl ?? info.defaultBaseUrl ?? "").replace(/\/+$/, "");
    if (!baseUrl) throw new BadRequestException("Enter the service's base URL, for example https://api.example.com/v1");
    if (!/^https:\/\//i.test(baseUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(baseUrl)) throw new BadRequestException("The base URL must use https://");
    const model = input.model?.trim() || null;
    if (!info.defaultModel && !model) throw new BadRequestException(`Enter the model id to use with this ${info.label} key, for example the one its documentation lists.`);
    const v = await this.verify(input.provider, input.apiKey, baseUrl);
    if (v.error) throw new BadRequestException(v.error);
    const data = { keyEnc: this.encrypt(input.apiKey), hint: input.apiKey.slice(-4), baseUrl: info.defaultBaseUrl ? null : baseUrl, model };
    await this.prisma.userAiKey.upsert({ where: { userId_provider: { userId: user.id, provider: input.provider } }, create: { userId: user.id, provider: input.provider, ...data }, update: data });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "ai.key_saved", entityType: "user", entityId: user.id, data: { provider: input.provider, verified: v.verified } });
    return { ...(await this.status(user)), verified: v.verified };
  }

  /**
   * Sends one tiny request (a few tokens) with the saved key and model, the same way the AI worker does, and
   * reports exactly what the provider answered. Used from the profile page to find out why runs fail.
   */
  async testKey(user: AuthUser, provider: string) {
    const p = ProviderSchema.parse(provider);
    const key = await this.prisma.userAiKey.findUnique({ where: { userId_provider: { userId: user.id, provider: p } } });
    if (!key) throw new NotFoundException("No key saved for this provider");
    const info = AI_PROVIDER_INFO[p];
    const apiKey = this.decrypt(key.keyEnc);
    if (!apiKey) return { ok: false, message: "The saved key can no longer be read (the encryption secret changed). Save it again." };
    const model = key.model || info.defaultModel;
    if (!model) return { ok: false, message: "No model is set for this key. Save it again with a model id." };
    const base = (key.baseUrl ?? info.defaultBaseUrl ?? "").replace(/\/+$/, "");
    const anthropic = info.protocol === "anthropic";
    const url = anthropic ? `${base}/v1/messages` : `${base}/chat/completions`;
    const headers: Record<string, string> = anthropic
      ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json", "user-agent": "Krama-AI-Worker/1.0" }
      : { authorization: `Bearer ${apiKey}`, "content-type": "application/json", "user-agent": "Krama-AI-Worker/1.0" };
    const body = { model, max_tokens: 5, messages: [{ role: "user", content: "Reply with OK" }] };
    let status: number;
    let detail: string;
    try {
      const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
      status = res.status;
      const text = await res.text();
      try {
        const j = JSON.parse(text) as { error?: { message?: string } | string };
        detail = typeof j.error === "string" ? j.error : j.error?.message ?? "";
      } catch {
        detail = text.trim().startsWith("<") ? "An HTML page came back instead of the API (a proxy or firewall in between?)" : text.slice(0, 200);
      }
    } catch (e) {
      return { ok: false, message: `Krama could not reach ${url}: ${e instanceof Error ? e.message : String(e)}. Check the network from the Krama server.` };
    }
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "ai.key_tested", entityType: "user", entityId: user.id, data: { provider: p, model, status } });
    const ok = status >= 200 && status < 300;
    const hint =
      status === 401 ? " The provider does not recognise this key. Compare the last characters it shows with your key; make sure it was saved under the right provider (an OpenRouter key, sk-or-…, belongs under Other with https://openrouter.ai/api/v1)."
      : status === 402 ? " The account has no balance left."
      : status === 403 ? " The key may not have access to this model, or a proxy or firewall is blocking the call."
      : status === 404 || status === 400 ? ` Check the model id (${model}) and the base URL.`
      : "";
    return { ok, status, model, url, message: ok ? `${info.label} accepted the key and answered with ${model}.` : `${info.label} answered HTTP ${status}${detail ? `: ${detail}` : ""}.${hint}` };
  }

  async removeKey(user: AuthUser, provider: string) {
    const p = ProviderSchema.parse(provider);
    await this.prisma.userAiKey.deleteMany({ where: { userId: user.id, provider: p } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "ai.key_removed", entityType: "user", entityId: user.id, data: { provider: p } });
    return this.status(user);
  }

  async saveRouting(user: AuthUser, input: RoutingInput) {
    const { keys } = await this.load(user.id);
    const saved = new Set(keys.map((k) => k.provider));
    const routing: AiRouting = {};
    for (const [cap, r] of Object.entries(input.routing) as [AiCapability, { provider: AiProvider | "rules"; model?: string }][]) {
      if (r.provider !== "rules" && !saved.has(r.provider)) throw new BadRequestException(`Save a ${AI_PROVIDER_INFO[r.provider].label} key before choosing it for ${AI_CAPABILITY_LABELS[cap]}.`);
      // A task left without a model is saved as is; running it is stopped with a clear message (assertConsent) before any tokens are spent.
      // A known model of another provider (left over after switching provider) falls back to this provider's default.
      const foreign = r.provider !== "rules" && r.provider !== "openai_compatible" && !!r.model && AI_PROVIDERS.some((p) => p !== r.provider && AI_PROVIDER_INFO[p].models.some((m) => m.id === r.model));
      routing[cap] = r.provider === "rules" ? { provider: "rules" } : { provider: r.provider, model: (!foreign && r.model) || keys.find((k) => k.provider === r.provider)?.model || AI_PROVIDER_INFO[r.provider].defaultModel };
    }
    await this.prisma.user.update({ where: { id: user.id }, data: { aiRouting: routing as unknown as Prisma.InputJsonValue } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "ai.routing_saved", entityType: "user", entityId: user.id, data: { routing: routing as unknown as Prisma.InputJsonValue } });
    return this.status(user);
  }

  /** Token estimate for a run by this person; null when the task uses the placeholder rules (no tokens). */
  async estimate(userId: string, cap: AiCapability, inputChars: number): Promise<{ engine: AiEngine; estimate: AiEstimate | null }> {
    const engine = await this.engine(userId, cap);
    return { engine, estimate: engine.provider === "rules" ? null : estimateAiRun(cap, inputChars, engine.provider, engine.model) };
  }

  /**
   * A model run spends the person's own tokens, so it needs their explicit go-ahead each time (they see the
   * provider, model and estimate first). Runs on the placeholder rules need none.
   */
  async assertConsent(userId: string, cap: AiCapability, consent: unknown) {
    const engine = await this.engine(userId, cap);
    // Caught here, before anything is spent: a task routed to a key with no model to call.
    if (engine.provider !== "rules" && !engine.model)
      throw new BadRequestException(`No model is set for this task on your ${engine.providerLabel} key. Open Profile → AI provider and model per task and enter a model id (or save the key again with a model).`);
    if (engine.provider !== "rules" && consent !== true)
      throw new ConflictException({ code: "AI_CONSENT", message: `This uses your ${engine.providerLabel} key (${engine.model}) and spends tokens. Confirm to continue.` });
    return engine;
  }

  /** For the AI worker only (internal token): the key, model and endpoint to use for one task started by this person. */
  async credentials(userId: string, capability: string | undefined) {
    const cap = (AI_CAPABILITIES as readonly string[]).includes(capability ?? "") ? (capability as AiCapability) : "brd";
    const { routing, keys, active } = await this.load(userId);
    if (!active) return { provider: "rules" };
    const r = resolveAiRoute(routing, keys.map((k) => k.provider as AiProvider), cap, keyModels(keys));
    if (r.provider === "rules") return { provider: "rules" };
    const k = keys.find((x) => x.provider === r.provider)!;
    const apiKey = this.decrypt(k.keyEnc);
    if (!apiKey) return { provider: "rules", error: `The saved ${AI_PROVIDER_INFO[r.provider].label} key can no longer be read; save it again on your profile.` };
    const info = AI_PROVIDER_INFO[r.provider];
    if (!r.model) return { provider: "rules", error: `No model is set for ${cap} on your ${info.label} key. Open Profile → AI provider and model per task and enter a model id.` };
    return { provider: r.provider, protocol: info.protocol, baseUrl: k.baseUrl ?? info.defaultBaseUrl, apiKey, model: r.model };
  }
}

@ApiTags("profile")
@Controller("me")
export class AiKeysController {
  constructor(private readonly keys: AiKeysService) {}

  @Get("ai/usage")
  usage(@CurrentUser() user: AuthUser) {
    return this.keys.usage(user);
  }

  @Get("ai")
  status(@CurrentUser() user: AuthUser) {
    return this.keys.status(user);
  }

  @Put("ai/keys")
  saveKey(@CurrentUser() user: AuthUser, @Body(new ZodPipe(SaveKeySchema)) body: SaveKeyInput) {
    return this.keys.saveKey(user, body);
  }

  @Post("ai/keys/:provider/test")
  testKey(@CurrentUser() user: AuthUser, @Param("provider") provider: string) {
    return this.keys.testKey(user, provider);
  }

  @Delete("ai/keys/:provider")
  removeKey(@CurrentUser() user: AuthUser, @Param("provider") provider: string) {
    return this.keys.removeKey(user, provider);
  }

  @Get("figma")
  figma(@CurrentUser() user: AuthUser) {
    return this.keys.figmaStatus(user);
  }

  @Put("figma")
  saveFigma(@CurrentUser() user: AuthUser, @Body() body: { token?: string }) {
    return this.keys.saveFigmaToken(user, String(body?.token ?? ""));
  }

  @Delete("figma")
  removeFigma(@CurrentUser() user: AuthUser) {
    return this.keys.removeFigmaToken(user);
  }

  @Put("ai/routing")
  saveRouting(@CurrentUser() user: AuthUser, @Body(new ZodPipe(RoutingSchema)) body: RoutingInput) {
    return this.keys.saveRouting(user, body);
  }
}

@Controller("internal/ai-credentials")
export class InternalAiCredentialsController {
  constructor(private readonly keys: AiKeysService) {}

  @Public()
  @UseGuards(InternalTokenGuard)
  @Get(":userId")
  credentials(@Param("userId") userId: string, @Query("capability") capability?: string) {
    return this.keys.credentials(userId, capability);
  }
}

@Module({ controllers: [AiKeysController, InternalAiCredentialsController], providers: [AiKeysService], exports: [AiKeysService] })
export class AiKeysModule {}
