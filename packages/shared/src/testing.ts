// Testing tracker: optional happy-flow round, then Round 1, 2 and further rounds against the approved
// test cases; VAPT findings; and the internal QC sign-off (with revoke) before a build goes to the client.

export const RESULT_STATUSES = ["NOT_RUN", "PASS", "FAIL", "BLOCKED", "NA"] as const;
export type ResultStatus = (typeof RESULT_STATUSES)[number];
export const RESULT_LABELS: Record<ResultStatus, string> = { NOT_RUN: "Not run", PASS: "Pass", FAIL: "Fail", BLOCKED: "Blocked", NA: "Not applicable" };

export interface CaseResult {
  status: ResultStatus;
  note?: string;
  defectRef?: string; // ID or link in the defect tool
  by?: string;
  at?: string;
}

export const ROUND_KINDS = ["HAPPY_FLOW", "ROUND"] as const;
export type RoundKind = (typeof ROUND_KINDS)[number];

export const VAPT_SEVERITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const;
export type VaptSeverity = (typeof VAPT_SEVERITIES)[number];
export const VAPT_STATUSES = ["OPEN", "FIXED", "RETESTED", "ACCEPTED"] as const;
export type VaptStatus = (typeof VAPT_STATUSES)[number];

export type RoundSummary = Record<ResultStatus, number> & { total: number; executed: number; passRate: number };

export function summarizeRound(caseIds: string[], results: Record<string, CaseResult>): RoundSummary {
  const out = { NOT_RUN: 0, PASS: 0, FAIL: 0, BLOCKED: 0, NA: 0 } as Record<ResultStatus, number>;
  for (const id of caseIds) out[results[id]?.status ?? "NOT_RUN"]++;
  const executed = caseIds.length - out.NOT_RUN;
  const counted = out.PASS + out.FAIL + out.BLOCKED;
  return { ...out, total: caseIds.length, executed, passRate: counted ? Math.round((out.PASS / counted) * 100) : 0 };
}

export interface QcCheck {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
}

/** What must be true before the Lead Tester can give the QC sign-off. */
export function qcReadiness(input: {
  testCasesApproved: boolean;
  caseIds: string[];
  round: { name: string; kind: RoundKind; closed: boolean; results: Record<string, CaseResult> } | null;
  vapt: { severity: VaptSeverity; status: VaptStatus }[];
  vaptRequired: boolean;
}): QcCheck[] {
  const r = input.round;
  const sum = r ? summarizeRound(input.caseIds, r.results) : null;
  const openSerious = input.vapt.filter((v) => (v.severity === "CRITICAL" || v.severity === "HIGH") && v.status === "OPEN").length;
  return [
    { id: "QC-01", label: "Test cases approved by the Lead Tester", ok: input.testCasesApproved, detail: input.testCasesApproved ? "Approved" : "Approve the test cases first" },
    { id: "QC-02", label: "A full test round is closed", ok: !!r && r.kind === "ROUND" && r.closed, detail: !r ? "No round yet" : r.kind !== "ROUND" ? "The latest round is a happy flow; run a full round" : r.closed ? `${r.name} closed` : `${r.name} is still open` },
    { id: "QC-03", label: "Every test case run in that round", ok: !!sum && sum.NOT_RUN === 0, detail: sum ? `${sum.executed} of ${sum.total} run` : "—" },
    { id: "QC-04", label: "No failed or blocked test case", ok: !!sum && sum.FAIL === 0 && sum.BLOCKED === 0, detail: sum ? `${sum.FAIL} failed · ${sum.BLOCKED} blocked` : "—" },
    { id: "QC-05", label: "No open critical or high VAPT finding", ok: openSerious === 0 && (!input.vaptRequired || input.vapt.length > 0), detail: input.vaptRequired && input.vapt.length === 0 ? "VAPT is required for this project; record its findings (or a clean report)" : `${openSerious} open` },
  ];
}
