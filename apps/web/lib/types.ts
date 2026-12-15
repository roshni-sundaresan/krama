import type { Domain, EntityType, Role } from "@krama/shared";
import type { PipeStep } from "@/components/ui";

export interface Member { userId: string; user: { id: string; name: string; email: string; roles: Role[] } }
export interface Project {
  id: string; code: string; name: string; clientName: string; description: string | null; domain: Domain; entityType: EntityType | null;
  domainConfirmed: boolean; platforms: string[]; government: boolean; existingProduction: boolean; accessibilityRequired: boolean;
  sowReference: string | null; clientSignoffOwner: string | null; regulations: string | null; integrations: string | null;
  stackKey: string | null; stackRationale: string | null; stackSelectedAt: string | null; createdAt: string;
  members: Member[]; pipeline: PipeStep[]; currentPhase: string;
  projectType: "STANDARD" | "BRAND_REFRESH" | "UIUX_ONLY" | "DEVELOPMENT_ONLY" | "TESTING_ONLY"; brandFlow: "LIGHT" | "FULL" | null; stackOpen?: boolean;
  documents?: { type: string; status: string; version: number }[];
}
export interface Source {
  id: string; kind: "UPLOAD" | "IDHI_MEETING" | "NOTE"; title: string; mimeType: string | null; sizeBytes: number | null; externalRef: string | null;
  docType: string | null; version: string | null; docDate: string | null; provider: string | null; personalData: boolean;
  piiFindings: { type: string; count: number }[]; injectionFlags: string[]; maskingConfirmedAt: string | null; createdAt: string; maskedText: string;
  /** Set when the input is left out of drafting. */
  excludedAt: string | null;
  /** Original text, for typed notes only (editable in place). */
  noteText?: string;
}
export interface Readiness { ready: boolean; rules: { id: string; title: string; level: string; passed: boolean; note: string }[] }
export interface Person { id: string; name: string; email: string; roles: Role[] }

export interface Statement { text: string; citations: { sourceItemId: string; quote: string; location?: string }[]; requirementCodes: string[]; aiSuggested: boolean; confirmed?: boolean }
export interface Requirement {
  id: string; code: string; title: string; description: string; type: "FUNCTIONAL" | "NON_FUNCTIONAL" | "CONSTRAINT"; priority: "MUST" | "SHOULD" | "COULD";
  citations: { sourceItemId: string; quote: string; location?: string }[]; acceptanceCriteria: { given: string; when: string; then: string }[]; aiDrafted: boolean; confirmed: boolean;
}
export interface RunLogLine { at: string; kind: "info" | "ok" | "warn" | "error"; text: string }

export interface Finding {
  id: string; code: string; lens: "L1" | "L2" | "L3" | "L4" | "L5" | "L6"; category: string; description: string; severity: "LOW" | "MEDIUM" | "HIGH"; question: string;
  proposedDefault: string; blocking: boolean; relatedRequirementCodes: string[]; status: "OPEN" | "ANSWERED" | "DEFAULT_ACCEPTED"; answer: string | null;
}
export interface Gap {
  lens: string; gap_id: string; brd_ref: string; category: string; severity: string; evidence_quote: string; flaw_or_ambiguity_description: string;
  recommended_default_assumption: string; stakeholder_clarification_question: string;
}
/** Which engine a Generate by the signed-in person uses: Claude with their own key, or Krama's placeholder rules. */
export interface AiEngine { provider: string; providerLabel: string; model: string | null; hint: string | null }

export interface Workspace {
  engine: AiEngine;
  project: Project;
  document: null | {
    id: string; version: number; status: "DRAFTING" | "DRAFT" | "IN_REVIEW" | "CHANGES_REQUESTED" | "APPROVED" | "CLIENT_SIGNED_OFF" | "SUPERSEDED";
    content: { title: string; sections: { heading: string; statements: Statement[] }[] }; generation: { model?: string; provider?: string; generatedAt?: string } | null;
    submittedAt: string | null; approvedById: string | null; approvedAt: string | null; reviewNote: string | null; unconfirmed: number; createdAt: string;
  };
  requirements: Requirement[];
  findings: Finding[];
  sources: { id: string; title: string; kind: string; docType: string | null; version: string | null }[];
  run: null | { status: string; stage: string; error: string | null; startedAt: string; finishedAt?: string | null; log?: RunLogLine[] };
  runUsage?: { inputTokens: number; outputTokens: number; costUsd: number } | null;
  audit: null | {
    status: "READY_FOR_FSD" | "NEEDS_CLARIFICATION" | "BLOCKED_HIGH_RISK"; criticalCount: number; documentVersion: number; createdAt: string;
    ruleFindings: { rule: string; severity: string; ref: string; message: string; quote?: string }[];
    aiReport: {
      readiness_assessment?: { status: string; confidence_score: number; executive_summary: string; estimation_risk_level: string };
      adversarial_gap_matrix?: Gap[];
      resolutions?: Record<string, { text: string; by: string; at: string; section: string; defaulted?: boolean }>;
      assignments?: Record<string, { toId: string; to: string; by: string; at: string; note?: string }>;
      sign_off_blocker_questions?: { gap_ids: string[]; question: string; priority_rank: number; why_it_blocks_estimation: string; suggested_contractual_guardrail: string }[];
    } | null;
  };
  signoff: null | { signedByName: string; signedByEmail: string; signedOn: string; note: string | null; evidenceName: string | null; createdAt: string };
  versions: { id: string; version: number; status: string; createdAt: string; generation?: { provider?: string; model?: string; feedback?: string } | null }[];
}

export interface StackDef { key: string; name: string; summary: string; layers: Record<string, string>; platforms: string[]; topics: string[]; checklist: { id: string; name: string; version: string; verify: string; required: boolean }[] }
export interface PackRule { id: string; vertical: string; topic: string; level: "NON_WAIVABLE" | "BLOCK" | "WARN"; title: string; text: string; sources: string[]; check?: { type: string } | null }
export interface Pack {
  id: string; version: number; status: "DRAFT" | "SUBMITTED" | "APPROVED" | "REJECTED" | "SUPERSEDED" | "WITHDRAWN"; domain: string; entityType: string | null; stackKey: string; flags: string[];
  content: { rules: PackRule[]; stack: { key: string; name: string; layers: Record<string, string> }; checklist: StackDef["checklist"]; blueprints: { vertical: string; title: string; sections: { heading: string; items: string[] }[] }[]; regulations: { id: string; name: string; version: string }[] };
  approvedAt: string | null; decisionNote: string | null; createdAt: string;
}
export interface Adr { id: string; number: number; title: string; context: string; decision: string; consequences: string; createdAt: string }
export interface GuardrailVersionSummary {
  id: string; vertical: string; version: number; status: "DRAFT" | "PUBLISHED" | "SUPERSEDED" | "DISCARDED"; changeNote: string;
  ruleCount: number; retiredCount: number; document: { name: string; type: string } | null;
  createdBy: string; publishedBy: string | null; publishedAt: string | null; createdAt: string;
}
export interface GuardrailVersionDetail extends GuardrailVersionSummary {
  rules: (Omit<PackRule, "sources"> & { sources?: string[]; retired?: boolean })[];
  blueprints: { key?: string; title: string; sections: { heading: string; items: string[] }[] }[];
  canManage: boolean;
}
