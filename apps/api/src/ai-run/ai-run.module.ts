import { Controller, Get, Global, Injectable, Logger, Module, NotFoundException, Param, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { Project } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { AI_CAPABILITIES, AI_CAPABILITY_LABELS, composeRules, type AiCapability } from "@krama/shared";
import type { AiTaskName, GuardrailBrief, ProjectContext, TokenUsageRecord } from "@krama/workflows";
import { PrismaService } from "../prisma/prisma.service.js";
import { TemporalService } from "../temporal/temporal.service.js";
import { GuardrailsModule } from "../guardrails/guardrails.module.js";
import { GuardrailsService } from "../guardrails/guardrails.service.js";
import { AiKeysModule, AiKeysService } from "../ai-keys/ai-keys.module.js";
import { ProjectsService } from "../projects/projects.service.js";
import { ProjectsModule } from "../projects/projects.module.js";
import { projectFlags } from "../packs/packs.service.js";
import { CurrentUser, type AuthUser } from "../common/auth-user.js";

/** The AI worker's own message (for example a rejected key) from a Temporal workflow / activity failure. */
export function aiFailureMessage(e: unknown): string {
  let cur: unknown = e;
  let msg = e instanceof Error ? e.message : String(e);
  for (let i = 0; i < 5 && cur instanceof Error; i++) {
    if (cur.message && !/^(Workflow execution failed|Activity task failed|Activity function .* failed)/i.test(cur.message)) msg = cur.message;
    cur = cur.cause;
  }
  return msg.replace(/^[A-Za-z]*Error: /, "");
}

export function projectContext(p: Project): ProjectContext {
  return {
    code: p.code, name: p.name, clientName: p.clientName, domain: p.domain, entityType: p.entityType, platforms: p.platforms,
    government: p.government, existingProduction: p.existingProduction, accessibilityRequired: p.accessibilityRequired,
    integrations: p.integrations, regulations: p.regulations,
  };
}

/** Guardrail verticals that bear on each task, besides the non-waivable and blocking rules of every vertical. */
const TASK_VERTICALS: Record<AiCapability, string[]> = {
  brd: ["BA"], fsd: ["BA"], audit: ["BA"], design: ["DESIGN"], apispec: ["TECHNOLOGY"], testcases: ["TESTING"], chat: ["BA"], architecture: ["TECHNOLOGY"], codegen: ["TECHNOLOGY"],
};

/**
 * Runs model tasks for Krama's phases with the requester's own key and model, and works out what a run will cost
 * before the person agrees to spend tokens.
 */
@Injectable()
export class AiRunService {
  private readonly log = new Logger("AiRun");

  constructor(
    private readonly prisma: PrismaService,
    private readonly temporal: TemporalService,
    private readonly guardrails: GuardrailsService,
    readonly keys: AiKeysService,
  ) {}

  /** Tokens already used: on this project, and by the whole organisation this calendar month (Krama's own log, not the provider's balance). */
  async usageSummary(tenantId: string, projectId: string) {
    const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
    const [project, month] = await Promise.all([
      this.prisma.tokenUsage.aggregate({ where: { tenantId, projectId }, _sum: { inputTokens: true, outputTokens: true, costUsd: true }, _count: true }),
      this.prisma.tokenUsage.aggregate({ where: { tenantId, createdAt: { gte: monthStart } }, _sum: { inputTokens: true, outputTokens: true, costUsd: true } }),
    ]);
    const row = (a: { _sum: { inputTokens: number | null; outputTokens: number | null; costUsd: { toString(): string } | null } }) => ({ inputTokens: a._sum.inputTokens ?? 0, outputTokens: a._sum.outputTokens ?? 0, costUsd: a._sum.costUsd ? Number(a._sum.costUsd.toString()) : 0 });
    return { project: { ...row(project), runs: project._count }, orgThisMonth: row(month) };
  }

  /**
   * The guardrails sent with a model call: every rule of the task's own vertical that applies to the project, plus
   * the non-waivable and blocking rules of the other verticals that do not depend on the tech stack, and the
   * blueprints of the task's vertical.
   */
  async guardrailBrief(project: Project, cap: AiCapability = "brd"): Promise<GuardrailBrief> {
    const flags = projectFlags(project);
    const own = TASK_VERTICALS[cap];
    const { rules: master } = await this.guardrails.masterRules(project.tenantId);
    const rules = composeRules({ domain: project.domain, entityType: project.entityType, platforms: project.platforms, stackTopics: [], flags }, undefined, master)
      .filter((r) => !r.when?.stackTopics && (own.includes(r.vertical) || r.level !== "WARN"))
      .slice(0, 150)
      .map((r) => ({ id: r.id, title: r.title, text: r.text, level: r.level, vertical: r.vertical }));
    const blueprints = (await this.guardrails.masterBlueprints(project.tenantId))
      .filter((b) => own.includes(b.vertical) && (!b.when?.flags || b.when.flags.some((f) => flags.includes(f))))
      .map((b) => ({ title: b.title, sections: b.sections }));
    return { rules, blueprints };
  }

  /**
   * One model task. Returns the model's data, or null when the person's choice for this task is the placeholder
   * rules or the model call failed (the caller then uses the rules and says so).
   */
  async run(user: AuthUser, project: Project, cap: AiCapability, task: AiTaskName, payload: Record<string, unknown>): Promise<{ data: Record<string, unknown> | null; engine: { provider: string; model: string | null }; error?: string }> {
    const engine = await this.keys.engine(user.id, cap);
    if (engine.provider === "rules") return { data: null, engine };
    const runId = randomUUID();
    try {
      const out = await this.temporal.runAiTask({
        runId,
        input: { task, tenantId: project.tenantId, projectId: project.id, project: projectContext(project), requestedBy: user.id, ...(cap === "chat" ? {} : { guardrails: await this.guardrailBrief(project, cap) }), ...payload },
      });
      await this.usage(project, runId, out.usage, user.id);
      return { data: out.data, engine };
    } catch (e) {
      const error = aiFailureMessage(e);
      this.log.warn(`${task} for ${project.code} failed, using the rules: ${error}`);
      return { data: null, engine, error };
    }
  }

  private async usage(project: Project, runId: string, u: TokenUsageRecord[], userId?: string) {
    if (u.length) await this.prisma.tokenUsage.createMany({ data: u.map((x) => ({ tenantId: project.tenantId, projectId: project.id, runId, userId, ...x })) });
  }

  /** Size of what a task sends to the model, for the estimate. */
  async inputChars(projectId: string, cap: AiCapability): Promise<number> {
    const len = (v: unknown) => (v ? JSON.stringify(v).length : 0);
    const latest = (type: "BRD" | "FSD" | "API_SPEC", signed = false) =>
      this.prisma.document.findFirst({ where: { projectId, type, ...(signed ? { status: "CLIENT_SIGNED_OFF" } : {}) }, orderBy: { version: "desc" }, select: { content: true, id: true } });
    if (cap === "brd") {
      const items = await this.prisma.sourceItem.findMany({ where: { projectId, excludedAt: null, maskedText: { not: null } }, select: { maskedText: true } });
      return items.reduce((n, i) => n + (i.maskedText?.length ?? 0), 0);
    }
    const brd = await latest("BRD");
    const reqs = brd ? await this.prisma.requirement.findMany({ where: { documentId: brd.id }, select: { code: true, title: true, description: true, acceptanceCriteria: true } }) : [];
    if (cap === "audit" || cap === "fsd") return len(brd?.content) + len(reqs);
    const fsd = await latest("FSD", true);
    if (cap === "design" || cap === "apispec" || cap === "architecture" || cap === "codegen") return len(fsd?.content) + (cap === "architecture" || cap === "codegen" ? len(reqs) : 0) + (cap === "codegen" ? 30_000 : 0);
    return len(fsd?.content) + len(reqs) + len((await latest("API_SPEC"))?.content);
  }
}

@ApiTags("ai")
@Controller("projects/:projectId/ai")
export class AiRunController {
  constructor(private readonly ai: AiRunService, private readonly projects: ProjectsService) {}

  /** What a run will use and roughly cost, shown before the person agrees to spend tokens. */
  @Get("preview")
  async preview(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Query("task") task: string) {
    if (!(AI_CAPABILITIES as readonly string[]).includes(task)) throw new NotFoundException("Unknown task");
    const cap = task as AiCapability;
    const project = await this.projects.getOrThrow(user, projectId);
    const [{ engine, estimate }, brief, usage] = await Promise.all([
      this.ai.keys.estimate(user.id, cap, await this.ai.inputChars(projectId, cap)),
      this.ai.guardrailBrief(project, cap),
      this.ai.usageSummary(user.tenantId, projectId),
    ]);
    return {
      task: cap, label: AI_CAPABILITY_LABELS[cap], engine, estimate, usage,
      guardrails: { rules: brief.rules.length, blocking: brief.rules.filter((r) => r.level !== "WARN").length, blueprints: brief.blueprints.map((b) => b.title) },
    };
  }
}

@Global()
@Module({ imports: [GuardrailsModule, AiKeysModule, ProjectsModule], controllers: [AiRunController], providers: [AiRunService], exports: [AiRunService, AiKeysModule] })
export class AiRunModule {}
