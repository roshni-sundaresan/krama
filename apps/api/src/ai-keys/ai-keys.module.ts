import { BadRequestException, Body, Controller, Delete, Get, Inject, Injectable, Module, Param, Put, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { APP_CONFIG, type AppConfig } from "../config.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { CurrentUser, Public, type AuthUser } from "../common/auth-user.js";
import { InternalTokenGuard } from "../auth/guards.js";
import { ZodPipe } from "../common/zod.pipe.js";

/** Claude models offered in the profile page. Any other Anthropic model id can be typed in. */
export const AI_MODELS = [
  { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5 (recommended)" },
  { id: "claude-opus-4-5", label: "Claude Opus 4.5 (most thorough, costs more)" },
  { id: "claude-haiku-4-5", label: "Claude Haiku 4.5 (fastest, least detail)" },
] as const;
export const DEFAULT_AI_MODEL = "claude-sonnet-4-5";

const SaveSchema = z.object({
  apiKey: z.string().trim().optional(),
  model: z.string().trim().regex(/^[a-z0-9][a-z0-9.\-:@]{2,80}$/i, "Enter a valid model id, for example claude-sonnet-4-5").optional(),
});

type SaveInput = z.infer<typeof SaveSchema>;

export interface AiEngine {
  provider: "anthropic" | "stub";
  model: string | null;
  hint: string | null;
  updatedAt: Date | null;
}

/**
 * Personal Anthropic API keys. Each person may add their own key on the profile page; Krama uses the key of the
 * person who starts a generation. Keys are encrypted with AES-256-GCM and never returned to the browser.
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

  async engine(userId: string): Promise<AiEngine> {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { aiApiKeyEnc: true, aiKeyHint: true, aiModel: true, aiKeyUpdatedAt: true } });
    if (!u?.aiApiKeyEnc) return { provider: "stub", model: null, hint: null, updatedAt: null };
    return { provider: "anthropic", model: u.aiModel ?? DEFAULT_AI_MODEL, hint: u.aiKeyHint, updatedAt: u.aiKeyUpdatedAt };
  }

  async status(user: AuthUser) {
    return { ...(await this.engine(user.id)), models: AI_MODELS, defaultModel: DEFAULT_AI_MODEL };
  }

  /** Checks the key with Anthropic. Returns an error message, or null when the key works (or Anthropic cannot be reached). */
  private async verify(apiKey: string): Promise<{ error: string | null; verified: boolean }> {
    try {
      const res = await fetch("https://api.anthropic.com/v1/models?limit=1", {
        headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 401 || res.status === 403) return { error: "Anthropic rejected this API key. Check that it is copied in full and is active.", verified: false };
      return { error: null, verified: res.ok };
    } catch {
      return { error: null, verified: false };
    }
  }

  async save(user: AuthUser, input: SaveInput) {
    const data: { aiApiKeyEnc?: string; aiKeyHint?: string; aiModel?: string; aiKeyUpdatedAt?: Date } = {};
    let verified = false;
    if (input.apiKey) {
      if (!/^sk-ant-[A-Za-z0-9_\-]{20,}$/.test(input.apiKey)) throw new BadRequestException("This does not look like an Anthropic API key. It starts with sk-ant-.");
      const v = await this.verify(input.apiKey);
      if (v.error) throw new BadRequestException(v.error);
      verified = v.verified;
      Object.assign(data, { aiApiKeyEnc: this.encrypt(input.apiKey), aiKeyHint: input.apiKey.slice(-4), aiKeyUpdatedAt: new Date() });
    } else {
      const current = await this.engine(user.id);
      if (current.provider === "stub") throw new BadRequestException("Paste your Anthropic API key first.");
    }
    if (input.model) data.aiModel = input.model;
    await this.prisma.user.update({ where: { id: user.id }, data });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: input.apiKey ? "ai.key_saved" : "ai.model_changed", entityType: "user", entityId: user.id, data: { model: input.model ?? null, verified } });
    return { ...(await this.status(user)), verified };
  }

  async remove(user: AuthUser) {
    await this.prisma.user.update({ where: { id: user.id }, data: { aiApiKeyEnc: null, aiKeyHint: null, aiKeyUpdatedAt: null } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: "ai.key_removed", entityType: "user", entityId: user.id, data: {} });
    return this.status(user);
  }

  /** For the AI worker only (internal token): the key and model of the person who started a run. */
  async credentials(userId: string) {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { aiApiKeyEnc: true, aiModel: true, active: true } });
    const apiKey = u?.active && u.aiApiKeyEnc ? this.decrypt(u.aiApiKeyEnc) : null;
    return apiKey ? { provider: "anthropic", apiKey, model: u?.aiModel ?? DEFAULT_AI_MODEL } : { provider: "stub" };
  }
}

@ApiTags("profile")
@Controller("me/ai-key")
export class AiKeysController {
  constructor(private readonly keys: AiKeysService) {}

  @Get()
  status(@CurrentUser() user: AuthUser) {
    return this.keys.status(user);
  }

  @Put()
  save(@CurrentUser() user: AuthUser, @Body(new ZodPipe(SaveSchema)) body: SaveInput) {
    return this.keys.save(user, body);
  }

  @Delete()
  remove(@CurrentUser() user: AuthUser) {
    return this.keys.remove(user);
  }
}

@Controller("internal/ai-credentials")
export class InternalAiCredentialsController {
  constructor(private readonly keys: AiKeysService) {}

  @Public()
  @UseGuards(InternalTokenGuard)
  @Get(":userId")
  credentials(@Param("userId") userId: string) {
    return this.keys.credentials(userId);
  }
}

@Module({ controllers: [AiKeysController, InternalAiCredentialsController], providers: [AiKeysService], exports: [AiKeysService] })
export class AiKeysModule {}
