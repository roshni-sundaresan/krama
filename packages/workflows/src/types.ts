// Types shared by the workflows, the TS worker, the API (client side) and — by convention —
// the Python AI worker (workers/ai/src/krama_ai/activities.py). Payloads are plain JSON.
import type { DocumentContent, ExtractedRequirement, LensFinding } from "@krama/shared";

/** Task queue served by the TypeScript worker (workflows + orchestration activities). */
export const ORCHESTRATION_TASK_QUEUE = "krama-orchestration";
/** Task queue served by the Python AI worker (model-backed activities). */
export const AI_TASK_QUEUE = "ai";

/** Prompt template versions recorded with every generated item (BRD-DG-07). */
export const PROMPT_VERSIONS = {
  extractRequirements: "extract-req/3",
  lensFindings: "lenses/2",
  draftBrd: "brd-20/2",
  draftFsd: "fsd/1",
  draftDesign: "design/1",
  draftApiSpec: "api-spec/1",
  draftTestCases: "test-cases/1",
  deepAudit: "deep-audit/1",
  fixRequirements: "fix-req/1",
} as const;

export interface SourceInput {
  id: string;
  title: string;
  kind: "UPLOAD" | "IDHI_MEETING" | "NOTE";
  docType: string | null;
  version: string | null;
  /** Masked text only. Original text never leaves the API (BRD-DG-02). */
  text: string;
}

export interface ProjectContext {
  code: string;
  name: string;
  clientName: string;
  domain: string;
  entityType: string | null;
  platforms: string[];
  government: boolean;
  existingProduction: boolean;
  accessibilityRequired: boolean;
  integrations: string | null;
  regulations: string | null;
}

/** Guardrails and blueprints that apply to the project, sent with every drafting call so the model follows them. */
export interface GuardrailBrief {
  rules: { id: string; title: string; text: string; level: string; vertical: string }[];
  blueprints: { title: string; sections: { heading: string; items: string[] }[] }[];
}

/** Sent with every AI call: who asked (their own API key is used when they have one) and the project's guardrails. */
export interface AiCallContext {
  /** Change request for this version, when the person gave one. */
  feedback?: string;
  /** User id of the person who started the run. The AI worker fetches their model key with the internal token. */
  requestedBy?: string;
  guardrails?: GuardrailBrief;
}

export interface TokenUsageRecord {
  provider: string;
  modelId: string;
  tier: "haiku" | "sonnet" | "opus";
  task: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

// ---- AI activities (Python, task queue "ai") ----

export interface ExtractRequirementsInput extends AiCallContext {
  tenantId: string;
  projectId: string;
  project: ProjectContext;
  sources: SourceInput[];
}
export interface ExtractRequirementsOutput {
  requirements: ExtractedRequirement[];
  usage: TokenUsageRecord[];
}

/** One guardrail issue the AI is asked to fix (rule id, what it points at, and what is wrong). */
export interface GuardrailIssue {
  rule: string;
  refs: string[];
  text: string;
}

/** Rewrites the requirements a guardrail check flagged (and adds missing ones), keeping their codes. */
export interface FixRequirementsInput extends ExtractRequirementsInput {
  requirements: ExtractedRequirement[];
  issues: GuardrailIssue[];
}

export interface LensFindingsInput extends AiCallContext {
  tenantId: string;
  projectId: string;
  project: ProjectContext;
  sources: SourceInput[];
  requirements: ExtractedRequirement[];
}
export interface LensFindingsOutput {
  findings: LensFinding[];
  usage: TokenUsageRecord[];
}

export interface DraftBrdInput extends AiCallContext {
  /** Write only these sections (the BRD is written in parallel groups); all 20 when absent. */
  sections?: string[];
  previousDocument?: DocumentContent;
  previousVersion?: number;
  tenantId: string;
  projectId: string;
  project: ProjectContext;
  version: number;
  requirements: ExtractedRequirement[];
  findings: LensFinding[];
  sources: SourceInput[];
}
export interface DraftBrdOutput {
  document: DocumentContent;
  usage: TokenUsageRecord[];
}

export interface DraftFsdInput extends AiCallContext {
  /** Write functions and screens only for these functional requirement codes (the FSD is written in batches). */
  focusCodes?: string[];
  /** Whether this batch also writes the shared parts: integrations, non-functional behaviour, open questions. */
  includeShared?: boolean;
  /** The FSD being revised (FSD feedback), so unchanged functions and screens are kept. */
  previousFsd?: Record<string, unknown>;
  tenantId: string;
  projectId: string;
  project: ProjectContext;
  brdVersion: number;
  requirements: ExtractedRequirement[];
  document: DocumentContent;
  sources: SourceInput[];
}
/** fsd is null when the provider cannot write an FSD (the placeholder rules); the API then drafts it from the BRD by rule. */
export interface DraftFsdOutput {
  fsd: Record<string, unknown> | null;
  usage: TokenUsageRecord[];
}

export interface DeepAuditInput extends AiCallContext {
  tenantId: string;
  projectId: string;
  project: ProjectContext;
  version: number;
  document: DocumentContent;
  requirements: (ExtractedRequirement & { confirmed: boolean })[];
  findings: (LensFinding & { code: string; status: string; answer: string | null })[];
}
/** Subset of the Krama_BRD_Deep_Audit schema (BA blueprint Appendix A) that Krama stores and shows. */
export interface DeepAuditReport {
  readiness_assessment: {
    status: "READY_FOR_FSD" | "NEEDS_CLARIFICATION" | "BLOCKED_HIGH_RISK";
    confidence_score: number;
    estimation_risk_level: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
    executive_summary: string;
  };
  adversarial_gap_matrix: {
    gap_id: string;
    brd_ref: string;
    evidence_quote: string;
    lens: string;
    category: string;
    severity: "CRITICAL_BLOCKER" | "HIGH_COST_OR_TIMELINE_IMPACT" | "MEDIUM_UX_OR_OPERATIONAL_GAP";
    flaw_or_ambiguity_description: string;
    stakeholder_clarification_question: string;
    recommended_default_assumption: string;
  }[];
  sign_off_blocker_questions: { priority_rank: number; question: string; gap_ids: string[]; why_it_blocks_estimation: string }[];
  [key: string]: unknown;
}
export interface DeepAuditOutput {
  report: DeepAuditReport;
  usage: TokenUsageRecord[];
}

/** One model task outside the BRD workflow (UI/UX design brief, API specification, test cases). */
export type AiTaskName = "draft_fsd" | "draft_design" | "draft_screen_visual" | "draft_api_spec" | "draft_test_cases" | "chat" | "recommend_stack" | "draft_architecture" | "generate_scaffold";
export interface AiTaskInput extends AiCallContext {
  task: AiTaskName;
  tenantId: string;
  projectId: string;
  project: ProjectContext;
  [key: string]: unknown;
}
export interface AiTaskOutput {
  data: Record<string, unknown>;
  usage: TokenUsageRecord[];
}
export interface AiTaskWorkflowInput {
  runId: string;
  input: AiTaskInput;
}

/** Activity names must match the Python `@activity.defn(name=...)` values. */
export interface AiActivities {
  extractRequirements(input: ExtractRequirementsInput): Promise<ExtractRequirementsOutput>;
  lensFindings(input: LensFindingsInput): Promise<LensFindingsOutput>;
  draftBrd(input: DraftBrdInput): Promise<DraftBrdOutput>;
  draftFsd(input: DraftFsdInput): Promise<DraftFsdOutput>;
  fixRequirements(input: FixRequirementsInput): Promise<ExtractRequirementsOutput>;
  runTask(input: AiTaskInput): Promise<AiTaskOutput>;
  deepAudit(input: DeepAuditInput): Promise<DeepAuditOutput>;
}

// ---- Orchestration activities (TypeScript worker) ----

export type RunEvent =
  | { type: "stage"; stage: string; note?: string }
  | { type: "requirements"; requirements: ExtractedRequirement[]; usage: TokenUsageRecord[] }
  | { type: "findings"; findings: LensFinding[]; usage: TokenUsageRecord[] }
  /** The BRD is written (saved at once, so pausing during the FSD stage keeps it). */
  | { type: "brd"; document: DocumentContent; usage: TokenUsageRecord[]; promptVersions: Record<string, string> }
  | {
      type: "document";
      document: DocumentContent;
      usage: TokenUsageRecord[];
      promptVersions: Record<string, string>;
      /** FSD written by the model alongside the BRD; null or absent means draft it by rule from the BRD. */
      fsd?: Record<string, unknown> | null;
      fsdUsage?: TokenUsageRecord[];
      fsdError?: string;
      /** Quick draft and guardrail fixes leave the FSD alone: it is generated later from the FSD page. */
      skipFsd?: boolean;
    }
  | { type: "failed"; error: string };

export interface OrchestrationActivities {
  recordRunEvent(runId: string, event: RunEvent): Promise<void>;
}

// ---- Workflows ----

export interface BrdDraftWorkflowInput extends AiCallContext {
  /**
   * Retrying a failed run with unchanged inputs: the stages already done are kept and skipped (requirements
   * extracted, and the lens questions when they were raised too).
   */
  resume?: { requirements: ExtractedRequirement[]; findings?: LensFinding[] };
  /**
   * full: requirements, client questions (lenses), the BRD, then the FSD.
   * quick: requirements, then the BRD; no lens questions and no FSD (generated later from the FSD page).
   * fix: rewrites only what the guardrail check flagged (in fix), starting from previousDocument and resume.
   */
  mode?: "full" | "quick" | "fix";
  fix?: { issues: GuardrailIssue[]; requirementCodes: string[]; sections: string[] };
  /** Changes or extra requirements the BA asked for in this version (also saved as an intake note). */
  feedback?: string;
  /** The version being revised, so the model keeps what still holds and changes what the feedback asks. */
  previousDocument?: DocumentContent;
  previousVersion?: number;
  tenantId: string;
  projectId: string;
  runId: string;
  version: number;
  project: ProjectContext;
  sources: SourceInput[];
}

export interface DeepAuditWorkflowInput extends DeepAuditInput {
  runId: string;
}
