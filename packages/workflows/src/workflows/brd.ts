import { ApplicationFailure, isCancellation, proxyActivities } from "@temporalio/workflow";
import type { ExtractedRequirement, LensFinding } from "@krama/shared";
import { applyRequirementFix, BRD_SECTION_GROUPS, chunkSources, FSD_BATCH, mergeBrd, mergeFsd, mergeRequirements, replaceSections } from "./split.js";
import {
  AI_TASK_QUEUE,
  PROMPT_VERSIONS,
  type AiActivities,
  type AiTaskOutput,
  type AiTaskWorkflowInput,
  type BrdDraftWorkflowInput,
  type DeepAuditOutput,
  type DeepAuditWorkflowInput,
  type OrchestrationActivities,
  type TokenUsageRecord,
} from "../types.js";

// Model calls: bounded retries with backoff. Bad input fails fast.
const ai = proxyActivities<AiActivities>({
  taskQueue: AI_TASK_QUEUE,
  // A long document can take many minutes (and a cut-off answer is retried once with a larger limit).
  startToCloseTimeout: "45 minutes",
  // The worker heartbeats while a model streams, so pausing (cancelling) stops the call within seconds.
  heartbeatTimeout: "2 minutes",
  retry: {
    maximumAttempts: 3,
    initialInterval: "5 seconds",
    backoffCoefficient: 2,
    maximumInterval: "1 minute",
    nonRetryableErrorTypes: ["ValueError", "ValidationError", "AnthropicKeyError", "ProviderKeyError"],
  },
});

const orch = proxyActivities<OrchestrationActivities>({
  startToCloseTimeout: "30 seconds",
  retry: { maximumAttempts: 10, initialInterval: "2 seconds", backoffCoefficient: 2, maximumInterval: "30 seconds" },
});

/**
 * Draft a BRD from the intake pack (masked text only):
 * requirements with citations and Given/When/Then → lens findings (L1–L6) → 20-section BRD.
 * Human steps (confirm, submit, Deep Audit, approve, client sign-off) happen in the API afterwards.
 */
export async function brdDraftWorkflow(input: BrdDraftWorkflowInput): Promise<void> {
  const base = {
    tenantId: input.tenantId, projectId: input.projectId, project: input.project, requestedBy: input.requestedBy, guardrails: input.guardrails,
    ...(input.feedback ? { feedback: input.feedback } : {}),
  };
  try {
    if (input.mode === "fix") return await fixGuardrails(input, base);
    const quick = input.mode === "quick";
    // A retry with unchanged inputs continues from the stage the failed run reached.
    let extracted: { requirements: ExtractedRequirement[] };
    if (input.resume?.requirements.length) {
      extracted = { requirements: input.resume.requirements };
    } else {
      await orch.recordRunEvent(input.runId, { type: "stage", stage: "EXTRACTING" });
      // Large intake packs are read in batches, in parallel, so no single answer hits the model's output limit.
      const outs = await Promise.all(chunkSources(input.sources).map((sources) => ai.extractRequirements({ ...base, sources })));
      const requirements = mergeRequirements(outs.map((o) => o.requirements));
      await orch.recordRunEvent(input.runId, { type: "requirements", requirements, usage: outs.flatMap((o) => o.usage) });
      extracted = { requirements };
    }

    let lens: { findings: LensFinding[] };
    if (input.resume?.requirements.length && input.resume.findings) {
      lens = { findings: input.resume.findings };
    } else if (quick) {
      // Quick draft: no separate lens pass; open questions are written into the BRD's own section.
      lens = { findings: [] };
    } else {
      await orch.recordRunEvent(input.runId, { type: "stage", stage: "LENSES" });
      const out = await ai.lensFindings({ ...base, sources: input.sources, requirements: extracted.requirements });
      await orch.recordRunEvent(input.runId, { type: "findings", findings: out.findings, usage: out.usage });
      lens = out;
    }

    await orch.recordRunEvent(input.runId, { type: "stage", stage: "DRAFTING" });
    // The 20 sections are written in four groups at the same time: faster, and each answer stays short.
    const groups = await Promise.all(
      BRD_SECTION_GROUPS.map((sections) =>
        ai.draftBrd({
          ...base,
          ...(input.previousDocument ? { previousDocument: input.previousDocument, previousVersion: input.previousVersion } : {}),
          version: input.version,
          sections,
          requirements: extracted.requirements,
          findings: lens.findings,
          sources: input.sources,
        }),
      ),
    );
    const draft = { document: mergeBrd(groups.map((g) => g.document)), usage: groups.flatMap((g) => g.usage) };
    await orch.recordRunEvent(input.runId, { type: "brd", document: draft.document, usage: draft.usage, promptVersions: { ...PROMPT_VERSIONS } });

    if (quick) {
      await orch.recordRunEvent(input.runId, { type: "document", document: draft.document, usage: [], promptVersions: { ...PROMPT_VERSIONS }, skipFsd: true });
      return;
    }

    // The FSD is written hand in hand with the BRD. If it fails, the BRD still lands and the API drafts the FSD by rule.
    await orch.recordRunEvent(input.runId, { type: "stage", stage: "DRAFTING_FSD" });
    let fsd: Record<string, unknown> | null = null;
    let fsdUsage: TokenUsageRecord[] = [];
    let fsdError: string | undefined;
    try {
      // One call per batch of functional requirements, in parallel; the first batch also writes the shared parts.
      const frs = extracted.requirements.filter((r) => r.type === "FUNCTIONAL").map((r) => r.code);
      const batches: string[][] = [];
      for (let i = 0; i < Math.max(frs.length, 1); i += FSD_BATCH) batches.push(frs.slice(i, i + FSD_BATCH));
      const outs = await Promise.all(
        batches.map((focusCodes, i) =>
          ai.draftFsd({
            ...base,
            brdVersion: input.version,
            requirements: extracted.requirements,
            document: draft.document,
            sources: input.sources,
            ...(batches.length > 1 ? { focusCodes, includeShared: i === 0 } : {}),
          }),
        ),
      );
      fsd = mergeFsd(outs.map((o) => o.fsd));
      fsdUsage = outs.flatMap((o) => o.usage);
    } catch (err) {
      fsdError = err instanceof Error ? (err.cause instanceof Error ? err.cause.message : err.message) : String(err);
    }
    await orch.recordRunEvent(input.runId, {
      type: "document",
      document: draft.document,
      usage: [], // already recorded with the "brd" event
      promptVersions: { ...PROMPT_VERSIONS },
      fsd,
      fsdUsage,
      fsdError,
    });
  } catch (err) {
    return await reportFailure(input.runId, err);
  }
}

/** Ends a run that failed: the API records the AI worker's own message (for example a rejected API key). */
async function reportFailure(runId: string, err: unknown): Promise<never> {
  {
    // Paused by the person: the API already recorded it; nothing to report.
    if (isCancellation(err)) throw err;
    // Show the AI worker's own message (for example a rejected API key), not Temporal's "Activity task failed".
    const cause = err instanceof Error && err.cause instanceof Error ? err.cause : null;
    const message = cause?.message || (err instanceof Error ? err.message : String(err));
    await orch.recordRunEvent(runId, { type: "failed", error: message });
    throw ApplicationFailure.nonRetryable(message);
  }
}

/**
 * Fix guardrail issues: a new BRD version that changes only what the guardrail check flagged. The flagged
 * requirements are rewritten (and missing ones added) in one call, then only the affected sections are rewritten,
 * in parallel; every other section, requirement and client question is carried over unchanged.
 */
async function fixGuardrails(input: BrdDraftWorkflowInput, base: Record<string, unknown> & Pick<BrdDraftWorkflowInput, "tenantId" | "projectId" | "project" | "requestedBy" | "guardrails">): Promise<void> {
  const fix = input.fix ?? { issues: [], requirementCodes: [], sections: [] };
  const previous = input.previousDocument ?? { title: "BRD", sections: [] };
  let requirements = input.resume?.requirements ?? [];
  let usage: TokenUsageRecord[] = [];
  const needsNew = fix.issues.some((i) => i.rule === "BA-G09");
  if (fix.requirementCodes.length || needsNew) {
    await orch.recordRunEvent(input.runId, { type: "stage", stage: "FIXING_REQUIREMENTS" });
    const codes = new Set(fix.requirementCodes);
    const out = await ai.fixRequirements({ ...base, sources: input.sources, requirements: requirements.filter((r) => codes.has(r.code)), issues: fix.issues });
    requirements = applyRequirementFix(requirements, out.requirements);
    usage = out.usage;
  }
  // The new version gets its own copy of the requirements and client questions.
  await orch.recordRunEvent(input.runId, { type: "requirements", requirements, usage });
  await orch.recordRunEvent(input.runId, { type: "findings", findings: input.resume?.findings ?? [], usage: [] });

  let document = previous;
  let brdUsage: TokenUsageRecord[] = [];
  const groups = BRD_SECTION_GROUPS.map((g) => g.filter((h) => fix.sections.includes(h))).filter((g) => g.length);
  if (groups.length) {
    await orch.recordRunEvent(input.runId, { type: "stage", stage: "FIXING_SECTIONS", note: fix.sections.join(", ") });
    const outs = await Promise.all(
      groups.map((sections) =>
        ai.draftBrd({
          ...base,
          previousDocument: previous,
          ...(input.previousVersion ? { previousVersion: input.previousVersion } : {}),
          version: input.version,
          sections,
          requirements,
          findings: input.resume?.findings ?? [],
          sources: input.sources,
        }),
      ),
    );
    document = replaceSections(previous, outs.map((o) => o.document), fix.sections);
    brdUsage = outs.flatMap((o) => o.usage);
  }
  await orch.recordRunEvent(input.runId, { type: "brd", document, usage: brdUsage, promptVersions: { ...PROMPT_VERSIONS } });
  await orch.recordRunEvent(input.runId, { type: "document", document, usage: [], promptVersions: { ...PROMPT_VERSIONS }, skipFsd: true });
}

/** Deep Audit at submission (BA blueprint 5.7). The API waits for the result. */
export async function deepAuditWorkflow(input: DeepAuditWorkflowInput): Promise<DeepAuditOutput> {
  const { runId: _runId, ...payload } = input;
  return ai.deepAudit(payload);
}

/** A single model task (UI/UX brief, API specification, test cases). The API waits for the result. */
export async function aiTaskWorkflow(input: AiTaskWorkflowInput): Promise<AiTaskOutput> {
  return ai.runTask(input.input);
}
