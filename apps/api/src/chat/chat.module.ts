import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Injectable, Module, NotFoundException, Param, Post } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { AI_CAPABILITIES, can, CHAT_ACTIONS, CHAT_PAGES, guardrailCheckLine, MEMORY_SCOPES, pagesInScope, type AiCapability, type ChatAction, type GuardrailCheck } from "@krama/shared";
import { PrismaService } from "../prisma/prisma.service.js";
import { AuditService } from "../audit/audit.service.js";
import { ProjectsService } from "../projects/projects.service.js";
import { ProjectsModule } from "../projects/projects.module.js";
import { AiRunService } from "../ai-run/ai-run.module.js";
import { MemoryService } from "../memory/memory.module.js";
import { BrdService } from "../brd/brd.service.js";
import { BrdModule } from "../brd/brd.module.js";
import { FsdService } from "../fsd/fsd.service.js";
import { FsdModule } from "../fsd/fsd.module.js";
import { DesignModule, DesignService } from "../design/design.module.js";
import { ApiSpecModule, ApiSpecService } from "../apispec/apispec.module.js";
import { TestCasesModule, TestCasesService } from "../testcases/testcases.module.js";
import { ArchitectureModule, ArchitectureService } from "../architecture/architecture.module.js";
import { CurrentUser, type AuthUser } from "../common/auth-user.js";
import { ZodPipe } from "../common/zod.pipe.js";

const SendSchema = z.object({ message: z.string().trim().min(1).max(8000), consent: z.boolean().optional(), page: z.enum(CHAT_PAGES).optional() });
type SendInput = z.infer<typeof SendSchema>;
const ActSchema = z.object({ decision: z.enum(["APPROVE", "REJECT"]), scope: z.enum(MEMORY_SCOPES).optional() });
type ActInput = z.infer<typeof ActSchema>;

/** "remember: …" or "/remember …": saved without a model call (works without an AI key too). */
const REMEMBER = /^\s*(?:\/remember\b|remember\s*(?:this|that)?\s*[:,-])\s*/i;

/**
 * Krama chat: one conversation per person per project, kept on the server. The assistant answers with the
 * project's context and Krama memory, and may propose actions (save to memory, regenerate the BRD / FSD with a
 * change, pause, resume, stop). Nothing is done until the person approves it in the chat.
 */
@Injectable()
export class ChatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly projects: ProjectsService,
    private readonly ai: AiRunService,
    private readonly memory: MemoryService,
    private readonly brd: BrdService,
    private readonly fsd: FsdService,
    private readonly design: DesignService,
    private readonly apispec: ApiSpecService,
    private readonly tests: TestCasesService,
    private readonly arch: ArchitectureService,
  ) {}

  async thread(user: AuthUser, projectId: string) {
    await this.projects.getOrThrow(user, projectId);
    const messages = await this.prisma.chatMessage.findMany({ where: { projectId, userId: user.id }, orderBy: { createdAt: "asc" }, take: 300 });
    return { messages, engine: await this.ai.keys.engine(user.id, "chat") };
  }

  private async say(user: AuthUser, projectId: string, content: string, meta: Record<string, unknown> = {}) {
    return this.prisma.chatMessage.create({ data: { tenantId: user.tenantId, projectId, userId: user.id, role: "assistant", content, meta: meta as Prisma.InputJsonValue } });
  }

  /** What the assistant knows about the project: details, document status, requirements, open questions, memory. */
  private async context(user: AuthUser, projectId: string) {
    const project = await this.projects.getOrThrow(user, projectId);
    const [summary, reqs, questions, memory] = await Promise.all([
      this.brd.summary(user, projectId),
      this.prisma.document.findFirst({ where: { projectId, type: "BRD" }, orderBy: { version: "desc" }, select: { id: true } }).then((d) =>
        d ? this.prisma.requirement.findMany({ where: { documentId: d.id }, orderBy: { code: "asc" }, take: 200, select: { code: true, title: true, type: true, priority: true } }) : [],
      ),
      this.prisma.lensFinding.findMany({ where: { projectId, status: "OPEN" }, orderBy: { createdAt: "desc" }, take: 30, select: { code: true, question: true, proposedDefault: true, blocking: true } }),
      this.memory.instructionsFor(user.tenantId, projectId, "chat"),
    ]);
    return {
      project: {
        code: project.code, name: project.name, client: project.clientName, domain: project.domain, type: project.projectType,
        platforms: project.platforms, phase: project.phase, pages: pagesInScope(project),
      },
      documents: {
        brd: summary.brd ? { version: summary.brd.version, status: summary.brd.status, outdated: summary.brd.outdated } : null,
        brdState: summary.brdState,
        fsd: summary.fsd ? { version: summary.fsd.version, status: summary.fsd.status, functions: summary.fsd.functions, outdated: summary.fsd.outdated } : null,
      },
      requirements: reqs,
      designScreens: await this.prisma.document.findFirst({ where: { projectId, type: "UIUX_DESIGN" }, orderBy: { version: "desc" }, select: { content: true } }).then((d) => ((d?.content as { screens?: { id: string; title: string; visual?: unknown }[] } | undefined)?.screens ?? []).map((s) => ({ id: s.id, title: s.title, drawn: !!s.visual }))),
      openClientQuestions: questions,
      memory,
    };
  }

  async send(user: AuthUser, projectId: string, input: SendInput) {
    await this.projects.getOrThrow(user, projectId);
    await this.prisma.chatMessage.create({ data: { tenantId: user.tenantId, projectId, userId: user.id, role: "user", content: input.message } });

    // Explicit "remember: …": propose saving it, no model needed.
    if (REMEMBER.test(input.message)) {
      const text = input.message.replace(REMEMBER, "").trim();
      if (text.length < 5) return this.say(user, projectId, "Tell me what to remember, for example: remember: include negative and edge-case scenarios in all test cases.");
      return this.say(user, projectId, "I can save this to Krama memory so every AI step on this project follows it. Approve below, or choose “All projects” if it is an organisation standard.", {
        actions: [{ type: "remember", text, scope: "PROJECT", capabilities: [], status: "PROPOSED" } satisfies ChatAction],
      });
    }

    const engine = await this.ai.keys.engine(user.id, "chat");
    if (engine.provider === "rules")
      return this.say(user, projectId, "The chat needs an AI key: add one on your profile (AI keys) and choose a model for “Krama chat”. Without a key I can still save instructions to memory: start your message with “remember:”.");
    if (!engine.model) return this.say(user, projectId, "No model is set for the chat. Choose one for “Krama chat” on your profile.");
    if (input.consent !== true) throw new ConflictException({ code: "AI_CONSENT", message: `Chat messages use your ${engine.providerLabel} key (${engine.model}). Tick “Use my tokens” to send.` });

    const history = await this.prisma.chatMessage.findMany({ where: { projectId, userId: user.id }, orderBy: { createdAt: "desc" }, take: 21, select: { role: true, content: true } });
    const project = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const r = await this.ai.run(user, project, "chat", "chat", { context: { ...(await this.context(user, projectId)), currentPage: input.page ?? "chat" }, conversation: history.reverse(), message: input.message });
    if (!r.data) return this.say(user, projectId, `I could not answer: ${r.error ?? "the model returned nothing"}.`, { error: true });
    const reply = typeof r.data.reply === "string" && r.data.reply.trim() ? r.data.reply.trim() : "(no answer)";
    const actions: ChatAction[] = (Array.isArray(r.data.actions) ? (r.data.actions as Record<string, unknown>[]) : [])
      .filter((a) => a && (CHAT_ACTIONS as readonly string[]).includes(String(a.type)))
      .slice(0, 4)
      .map((a) => ({
        type: a.type as ChatAction["type"],
        ...(typeof a.text === "string" && a.text.trim() ? { text: a.text.trim().slice(0, 4000) } : {}),
        ...(a.type === "redraw_screen" && typeof a.screen === "string" ? { screen: a.screen.trim().toUpperCase().slice(0, 20) } : {}),
        ...(a.type === "remember" ? { scope: (a.scope === "ORG" ? "ORG" : "PROJECT") as "ORG" | "PROJECT", capabilities: (Array.isArray(a.capabilities) ? a.capabilities : []).filter((c): c is AiCapability => (AI_CAPABILITIES as readonly string[]).includes(String(c))) } : {}),
        status: "PROPOSED" as const,
      }))
      .filter((a) => a.type !== "remember" || (a.text?.length ?? 0) >= 5);
    return this.say(user, projectId, reply, { actions, model: engine.model, provider: engine.providerLabel });
  }

  /** Approve or reject an action the assistant proposed. Approving runs it (and is the consent to spend tokens). */
  async act(user: AuthUser, projectId: string, messageId: string, index: number, input: ActInput) {
    await this.projects.getOrThrow(user, projectId);
    const msg = await this.prisma.chatMessage.findFirst({ where: { id: messageId, projectId, userId: user.id, role: "assistant" } });
    if (!msg) throw new NotFoundException("Message not found");
    const meta = (msg.meta ?? {}) as { actions?: ChatAction[] };
    const a = meta.actions?.[index];
    if (!a) throw new NotFoundException("Action not found");
    if (a.status !== "PROPOSED") throw new ConflictException("This action was already decided");
    let result = "Rejected.";
    if (input.decision === "APPROVE") {
      switch (a.type) {
        case "remember": {
          const scope = input.scope ?? a.scope ?? "PROJECT";
          await this.memory.create(user, { scope, projectId: scope === "PROJECT" ? projectId : undefined, text: a.text ?? "", capabilities: a.capabilities ?? [] });
          result = `Saved to Krama memory (${scope === "ORG" ? "all projects" : "this project"}). It is applied to the next AI steps.`;
          break;
        }
        case "regenerate_brd":
          if (!a.text) throw new BadRequestException("No change request to apply");
          await this.brd.startDraft(user, projectId, true, a.text);
          result = "Regenerating the BRD and FSD with this change. When it finishes, both are checked against the guardrails; follow the progress (and the check) on the BRD page or in the monitor.";
          break;
        case "regenerate_fsd": {
          const r = (await this.fsd.startDraft(user, projectId, true, a.text)) as { version: number; guardrailCheck?: GuardrailCheck };
          result = `FSD v${r.version} written${a.text ? " with this change" : ""}. ${r.guardrailCheck ? guardrailCheckLine(`FSD v${r.version}`, r.guardrailCheck) : ""}`.trim();
          break;
        }
        case "redraw_screen": {
          if (!a.text) throw new BadRequestException("Say what should change on the page");
          const r = await this.design.redrawFromChat(user, projectId, a.screen, a.text);
          result = `${r.title} redrawn (look v${r.version}) with this change. Open it on the Design page to review; ask again to refine it.`;
          break;
        }
        case "redraw_design": {
          if (!a.text) throw new BadRequestException("Say what should change in the overall look");
          await this.design.changeLookAndFeel(user, projectId, a.text);
          result = "Overall look and feel updated. On the Design page, choose “Redraw all screens” to apply it, one screen at a time with progress.";
          break;
        }
        case "regenerate_design":
        case "regenerate_apispec":
        case "regenerate_testcases": {
          const cap = a.type === "regenerate_design" ? "design" : a.type === "regenerate_apispec" ? "apispec" : "testcases";
          if (a.text && (await this.ai.keys.engine(user.id, cap)).provider === "rules") throw new BadRequestException("Applying a written change needs an AI key for this task (Profile → AI provider and model per task).");
          const r = (a.type === "regenerate_design" ? await this.design.start(user, projectId, true, a.text) : a.type === "regenerate_apispec" ? await this.apispec.start(user, projectId, true, a.text) : await this.tests.generate(user, projectId, true, { instructions: a.text, mode: "add" })) as { version?: number; aiError?: string; guardrailCheck?: GuardrailCheck };
          const what = a.type === "regenerate_design" ? "UI/UX design" : a.type === "regenerate_apispec" ? "API specification" : "Test cases";
          result = `${what} v${r.version ?? ""} written${r.aiError ? ` by the placeholder rules (the AI step failed: ${r.aiError})` : a.text ? " with this change" : ""}. ${r.guardrailCheck ? guardrailCheckLine(`${what} v${r.version ?? ""}`, r.guardrailCheck) : ""}`.trim();
          break;
        }
        case "arch_note":
        case "recommend_stack":
        case "draft_architecture": {
          if (!can(user.roles, "stack.select")) throw new BadRequestException("Only the Tech Architect can change the architecture inputs or ask for stack advice.");
          if (a.type === "arch_note") {
            if (!a.text) throw new BadRequestException("There is no note to save");
            await this.arch.addNote(user, projectId, a.text);
            result = "Saved to the architecture inputs (Inputs tab, Other notes). It is used the next time you ask Krama to recommend a stack or draft the architecture.";
          } else if (a.type === "recommend_stack") {
            const r = await this.arch.recommend(user, projectId, true, a.text);
            result = `Krama recommends: ${r.options[r.recommended]?.name ?? "see the options"} (${r.options.length} options). Open the Tech stack tab to compare them and choose.`;
          } else {
            await this.arch.draft(user, projectId, true, a.text);
            result = "The end-to-end architecture is drafted. Open the Architecture tab to review the diagram and details.";
          }
          break;
        }
        case "pause":
          await this.brd.pauseDraft(user, projectId);
          result = "Drafting paused; what it found is kept.";
          break;
        case "resume":
          await this.brd.startDraft(user, projectId, true);
          result = "Drafting resumed from where it stopped.";
          break;
        case "stop":
          await this.brd.stopDraft(user, projectId);
          result = "Drafting stopped.";
          break;
      }
    }
    const actions = [...(meta.actions ?? [])];
    actions[index] = { ...a, ...(input.decision === "APPROVE" && a.type === "remember" && input.scope ? { scope: input.scope } : {}), status: input.decision === "APPROVE" ? "DONE" : "REJECTED", result };
    await this.prisma.chatMessage.update({ where: { id: msg.id }, data: { meta: { ...meta, actions } as unknown as Prisma.InputJsonValue } });
    await this.audit.record({ tenantId: user.tenantId, actorId: user.id, action: `chat.action_${input.decision === "APPROVE" ? "approved" : "rejected"}`, entityType: "chat_message", entityId: msg.id, projectId, data: { type: a.type } });
    return { result };
  }
}

@ApiTags("chat")
@Controller("projects/:projectId/chat")
export class ChatController {
  constructor(private readonly chat: ChatService) {}

  @Get()
  thread(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string) {
    return this.chat.thread(user, projectId);
  }

  @Post()
  send(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Body(new ZodPipe(SendSchema)) body: SendInput) {
    return this.chat.send(user, projectId, body);
  }

  @Post(":messageId/actions/:index")
  @HttpCode(200)
  act(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Param("messageId") messageId: string, @Param("index") index: string, @Body(new ZodPipe(ActSchema)) body: ActInput) {
    return this.chat.act(user, projectId, messageId, Number(index), body);
  }
}

@Module({ imports: [ProjectsModule, BrdModule, FsdModule, DesignModule, ApiSpecModule, TestCasesModule, ArchitectureModule], controllers: [ChatController], providers: [ChatService] })
export class ChatModule {}
