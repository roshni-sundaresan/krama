import { runBrdRuleChecks, type RuleFinding } from "@krama/shared";
import type { Finding, Gap, Requirement, Workspace } from "./types";

type Doc = NonNullable<Workspace["document"]>;

export interface BlockerStatement {
  /** Section index in the BRD text. */
  si: number;
  /** Statement index within the section. */
  k: number;
  heading: string;
  text: string;
  codes: string[];
}

/**
 * Everything that keeps a BRD draft from being sent for approval, grouped by how it gets fixed:
 * AI-drafted statements and requirements to confirm, blocking client questions to answer or default,
 * guardrail rule checks (AI-fixable or manual) and unresolved critical Deep Audit findings.
 */
export interface BrdBlockers {
  checks: RuleFinding[];
  blockingChecks: RuleFinding[];
  statements: BlockerStatement[];
  requirements: Requirement[];
  questions: Finding[];
  /** Blocking rule checks that are neither BA-G10 (requirement confirmation) nor BA-G07 (client question). */
  otherChecks: RuleFinding[];
  /** Critical Deep Audit findings on this version, and the ones still without a recorded decision. */
  gaps: Gap[];
  openGaps: Gap[];
  /** True when the latest Deep Audit ran on this BRD version (not an older one). */
  auditFresh: boolean;
  /** The latest audit of this version found no blocking findings. */
  auditPassed: boolean;
  /** The latest audit of this version still blocks submission. */
  auditBlocked: boolean;
  total: number;
}

export function collectBrdBlockers(
  doc: Doc,
  requirements: Requirement[],
  findings: Finding[],
  audit: Workspace["audit"],
): BrdBlockers {
  const checks = runBrdRuleChecks({ requirements, findings: findings.map((f) => ({ ...f })), document: doc.content });
  const blockingChecks = checks.filter((c) => c.severity === "CRITICAL_BLOCKER" || c.severity === "HIGH");
  const statements: BlockerStatement[] = [];
  doc.content.sections.forEach((sec, si) => {
    sec.statements.forEach((st, k) => {
      if (st.aiSuggested && !st.confirmed) statements.push({ si, k, heading: sec.heading, text: st.text, codes: st.requirementCodes });
    });
  });
  const unconfirmedRequirements = requirements.filter((r) => !r.confirmed);
  const questionCodes = new Set(blockingChecks.filter((c) => c.rule === "BA-G07").map((c) => c.ref));
  const questions = findings.filter((f) => f.status === "OPEN" && questionCodes.has(f.code));
  const otherChecks = blockingChecks.filter((c) => c.rule !== "BA-G10" && c.rule !== "BA-G07");
  const auditFresh = Boolean(audit && audit.documentVersion === doc.version);
  const gaps = auditFresh ? (audit!.aiReport?.adversarial_gap_matrix ?? []).filter((g) => g.severity === "CRITICAL_BLOCKER") : [];
  const resolutions = audit?.aiReport?.resolutions ?? {};
  const openGaps = gaps.filter((g) => !resolutions[g.gap_id]);
  const total = statements.length + unconfirmedRequirements.length + questions.length + otherChecks.length + openGaps.length;
  return {
    checks,
    blockingChecks,
    statements,
    requirements: unconfirmedRequirements,
    questions,
    otherChecks,
    gaps,
    openGaps,
    auditFresh,
    auditPassed: auditFresh && audit!.status !== "BLOCKED_HIGH_RISK",
    auditBlocked: auditFresh && audit!.status === "BLOCKED_HIGH_RISK",
    total,
  };
}
