// AI providers and per-task model choice. Each person saves their own API keys (one per provider) and chooses,
// per Krama task, which provider and model to use. Without a key a task uses Krama's placeholder rules.

export const AI_PROVIDERS = ["anthropic", "deepseek", "zenmux", "openai_compatible"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export interface AiProviderInfo {
  id: AiProvider;
  label: string;
  /** "anthropic" = Anthropic Messages API; "openai" = OpenAI-style chat completions (DeepSeek and compatible services). */
  protocol: "anthropic" | "openai";
  defaultBaseUrl: string | null;
  defaultModel: string;
  /** priceIn / priceOut: USD per million tokens (list price at the time of writing; used only for the estimate shown before a run). */
  models: { id: string; label: string; priceIn: number; priceOut: number }[];
  keyHint: string;
  keyPattern: RegExp;
  consoleUrl: string | null;
}

export const AI_PROVIDER_INFO: Record<AiProvider, AiProviderInfo> = {
  anthropic: {
    id: "anthropic", label: "Anthropic (Claude)", protocol: "anthropic", defaultBaseUrl: "https://api.anthropic.com",
    defaultModel: "claude-sonnet-5-5",
    models: [
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (recommended)", priceIn: 2, priceOut: 10 },
      { id: "claude-opus-5-5", label: "Claude Opus 5.5 (most thorough)", priceIn: 4, priceOut: 20 },
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 (fastest, lowest cost)", priceIn: 0.1, priceOut: 0.5 },
    ],
    keyHint: "sk-ant-…", keyPattern: /^sk-ant-[A-Za-z0-9_-]{20,}$/, consoleUrl: "console.anthropic.com",
  },
  deepseek: {
    id: "deepseek", label: "DeepSeek", protocol: "openai", defaultBaseUrl: "https://api.deepseek.com",
    defaultModel: "deepseek-v4-pro",
    models: [
      { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro (recommended)", priceIn: 1.32, priceOut: 3.96 },
      { id: "deepseek-flash", label: "DeepSeek Flash (fastest, lowest cost)", priceIn: 0.3, priceOut: 1.2 },
    ],
    keyHint: "sk-…", keyPattern: /^sk-[A-Za-z0-9_-]{16,}$/, consoleUrl: "platform.deepseek.com",
  },
  zenmux: {
    // ZenMux (zenmux.ai): one key for Claude, DeepSeek and other models, OpenAI-compatible. The full model list is
    // read live from ZenMux with the saved key; these are the usual picks.
    id: "zenmux", label: "ZenMux (Claude, DeepSeek and more)", protocol: "openai", defaultBaseUrl: "https://zenmux.ai/api/v1",
    defaultModel: "deepseek/deepseek-v4-pro",
    models: [
      { id: "deepseek/deepseek-v4-pro", label: "DeepSeek V4 Pro via ZenMux (recommended)", priceIn: 1.32, priceOut: 3.96 },
      { id: "anthropic/claude-sonnet-5.5", label: "Claude Sonnet 5.5 via ZenMux", priceIn: 2, priceOut: 10 },
      { id: "anthropic/claude-opus-5.5", label: "Claude Opus 5.5 via ZenMux (most thorough)", priceIn: 4, priceOut: 20 },
      { id: "anthropic/claude-haiku-5.5", label: "Claude Haiku 5.5 via ZenMux (fastest)", priceIn: 0.1, priceOut: 0.5 },
      { id: "deepseek/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash via ZenMux (lowest cost)", priceIn: 0.3, priceOut: 1.2 },
    ],
    keyHint: "ZenMux API key", keyPattern: /^\S{16,}$/, consoleUrl: "zenmux.ai",
  },
  openai_compatible: {
    id: "openai_compatible", label: "Other (OpenAI-compatible API)", protocol: "openai", defaultBaseUrl: null,
    defaultModel: "",
    models: [],
    keyHint: "API key", keyPattern: /^\S{16,}$/, consoleUrl: null,
  },
};

/** Krama tasks that call a model. Each can use a different provider and model. */
export const AI_CAPABILITIES = ["brd", "fsd", "audit", "design", "apispec", "testcases", "chat", "architecture", "codegen"] as const;
export type AiCapability = (typeof AI_CAPABILITIES)[number];
export const AI_CAPABILITY_LABELS: Record<AiCapability, string> = {
  brd: "BRD drafting (requirements, lenses, 20 sections)",
  fsd: "FSD drafting",
  audit: "BRD Deep Audit",
  design: "UI/UX design brief",
  apispec: "API specification",
  testcases: "Test case generation",
  chat: "Krama chat",
  architecture: "Tech stack advice and architecture",
  codegen: "Code generation (project scaffold)",
};

/** Model task name (Python worker) → capability. Keep in step with workers/ai/src/krama_ai/providers/router.py. */
export const AI_TASK_CAPABILITY: Record<string, AiCapability> = {
  extract_requirements: "brd", fix_requirements: "brd", lens_findings: "brd", draft_brd: "brd",
  draft_fsd: "fsd", deep_audit: "audit",
  draft_design: "design", draft_screen_visual: "design", draft_api_spec: "apispec", draft_test_cases: "testcases", chat: "chat",
  recommend_stack: "architecture", draft_architecture: "architecture", generate_scaffold: "codegen",
};

/** What the person chose for one task. provider "rules" = Krama's placeholder rules (no model). */
export interface AiRoute { provider: AiProvider | "rules"; model?: string }
export type AiRouting = Partial<Record<AiCapability, AiRoute>>;

/** The provider and model a task will use, given the person's saved keys and choices. Unset tasks use the first saved key. */
export function resolveAiRoute(
  routing: AiRouting | null | undefined,
  keys: readonly AiProvider[],
  cap: AiCapability,
  /** Model saved with each key (required for OpenAI-compatible services, which have no default). */
  keyModels: Partial<Record<AiProvider, string | null>> = {},
): { provider: AiProvider | "rules"; model: string | null; chosen: boolean } {
  const fallback = (p: AiProvider) => keyModels[p] || AI_PROVIDER_INFO[p].defaultModel || null;
  const r = routing?.[cap];
  if (r?.provider === "rules") return { provider: "rules", model: null, chosen: true };
  if (r && keys.includes(r.provider)) return { provider: r.provider, model: r.model || fallback(r.provider), chosen: true };
  const first = AI_PROVIDERS.find((p) => keys.includes(p));
  return first ? { provider: first, model: fallback(first), chosen: false } : { provider: "rules", model: null, chosen: false };
}

/** Model calls a task makes and the output each typically writes (tokens), for the estimate shown before a run. */
const TASK_SHAPE: Record<AiCapability, { inputPasses: number; output: number }> = {
  // extract, lenses, four BRD section groups in parallel, then the FSD: the documents are read about seven times.
  brd: { inputPasses: 7, output: 30_000 },
  fsd: { inputPasses: 1, output: 12_000 },
  audit: { inputPasses: 1, output: 6_000 },
  design: { inputPasses: 1, output: 8_000 },
  apispec: { inputPasses: 1, output: 12_000 },
  testcases: { inputPasses: 1, output: 20_000 },
  chat: { inputPasses: 1, output: 1_500 },
  architecture: { inputPasses: 1, output: 9_000 },
  codegen: { inputPasses: 1, output: 60_000 },
};
/** Fixed part of every call: instructions, guardrails and blueprints. */
const PROMPT_OVERHEAD = 6_000;

export interface AiEstimate {
  inputTokens: number;
  outputTokens: number;
  /** null when the model's price is not known to Krama (typed-in model ids, OpenAI-compatible services). */
  costUsd: number | null;
}

/** Rough token use and cost for one run: about 4 characters per token. Shown so the person can decide before tokens are spent. */
export function estimateAiRun(cap: AiCapability, inputChars: number, provider: AiProvider, model: string | null): AiEstimate {
  const shape = TASK_SHAPE[cap];
  const inputTokens = Math.round((Math.ceil(inputChars / 4) + PROMPT_OVERHEAD) * shape.inputPasses);
  const outputTokens = shape.output;
  const m = AI_PROVIDER_INFO[provider].models.find((x) => x.id === model);
  const costUsd = m ? Math.round(((inputTokens * m.priceIn + outputTokens * m.priceOut) / 1_000_000) * 100) / 100 : null;
  return { inputTokens, outputTokens, costUsd };
}

// ---------- Krama memory: standing instructions applied to every AI step ----------

export const MEMORY_SCOPES = ["ORG", "PROJECT"] as const;
export type MemoryScope = (typeof MEMORY_SCOPES)[number];
export const MEMORY_SCOPE_LABELS: Record<MemoryScope, string> = { ORG: "All projects (organisation)", PROJECT: "This project" };

/** A standing instruction as sent to the model. */
export interface MemoryInstruction {
  scope: MemoryScope;
  text: string;
}

/** Whether an instruction applies to a task: no capabilities listed means every task. */
export const memoryApplies = (capabilities: readonly string[], cap: AiCapability) => capabilities.length === 0 || capabilities.includes(cap);

/** Actions the chat may propose. Nothing runs until the person approves it in the chat. */
export const CHAT_ACTIONS = ["remember", "regenerate_brd", "regenerate_fsd", "regenerate_design", "redraw_screen", "redraw_design", "regenerate_apispec", "regenerate_testcases", "arch_note", "recommend_stack", "draft_architecture", "pause", "resume", "stop"] as const;
export type ChatActionType = (typeof CHAT_ACTIONS)[number];
export interface ChatAction {
  type: ChatActionType;
  /** remember: the instruction to save; regenerate_*: the change request. */
  text?: string;
  /** redraw_screen: the design screen to redraw (DSN-001). */
  screen?: string;
  scope?: MemoryScope;
  capabilities?: AiCapability[];
  status?: "PROPOSED" | "DONE" | "REJECTED";
  result?: string;
}
export const CHAT_ACTION_LABELS: Record<ChatActionType, string> = {
  remember: "Save to Krama memory",
  regenerate_brd: "Regenerate the BRD and FSD with this change",
  regenerate_fsd: "Regenerate the FSD with this change",
  regenerate_design: "Regenerate the UI/UX design brief with this change",
  redraw_screen: "Redraw this page of the design with this change",
  redraw_design: "Change the overall look and feel with this change",
  regenerate_apispec: "Regenerate the API specification with this change",
  regenerate_testcases: "Regenerate the test cases with this change",
  arch_note: "Save this to the architecture inputs",
  recommend_stack: "Recommend the tech stack",
  draft_architecture: "Draft the end-to-end architecture",
  pause: "Pause drafting",
  resume: "Resume drafting",
  stop: "Stop drafting",
};

/** Krama pages with a chat panel, given to the assistant so it knows what the person is looking at. */
export const CHAT_PAGES = ["chat", "brd", "fsd", "design", "api-spec", "test-cases", "stack"] as const;
export type ChatPage = (typeof CHAT_PAGES)[number];
