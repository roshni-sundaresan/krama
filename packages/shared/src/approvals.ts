import type { Role } from "./roles.js";

/**
 * Document approval workflow (spec 11): who approves which deliverable, and how decisions are recorded.
 * BRD and FSD go to a BA Lead, the UI/UX design and user journeys to a UI/UX Lead. A BA Lead may send their own
 * document to themselves (self-approval). A Super Admin may approve or send back as an alternative route, when the
 * organisation allows it. Client sign-off stays a separate stage: no internal approval counts as client approval.
 */
export const APPROVAL_DOC_TYPES = ["BRD", "FSD", "UIUX_DESIGN", "TEST_CASES"] as const;
export type ApprovalDocType = (typeof APPROVAL_DOC_TYPES)[number];

export const isApprovalDocType = (t: string): t is ApprovalDocType => (APPROVAL_DOC_TYPES as readonly string[]).includes(t);

/** The role that approves each deliverable. */
export const APPROVER_ROLE: Record<ApprovalDocType, Role> = { BRD: "BALead", FSD: "BALead", UIUX_DESIGN: "UIUXLead", TEST_CASES: "LeadTester" };

export const APPROVAL_DOC_LABEL: Record<ApprovalDocType, string> = { BRD: "BRD", FSD: "FSD", UIUX_DESIGN: "UI/UX design and user journeys", TEST_CASES: "Test cases" };

/** Project page of each deliverable. */
export const APPROVAL_DOC_PAGE: Record<ApprovalDocType, string> = { BRD: "brd", FSD: "fsd", UIUX_DESIGN: "design", TEST_CASES: "test-cases" };

export const APPROVAL_ROUTES = ["SELF", "LEAD", "SUPER_ADMIN"] as const;
export type ApprovalRoute = (typeof APPROVAL_ROUTES)[number];

export const APPROVAL_ROUTE_LABEL: Record<ApprovalRoute, string> = {
  SELF: "Self-approved",
  LEAD: "Approver",
  SUPER_ADMIN: "Super Admin",
};

export const APPROVAL_ACTION_LABEL: Record<string, string> = {
  SUBMITTED: "Sent for approval",
  RESUBMITTED: "Resubmitted for approval",
  REASSIGNED: "Approver changed",
  APPROVED: "Approved",
  REWORK_REQUESTED: "Rework requested",
  CLIENT_APPROVED: "Client approval recorded",
  CLIENT_APPROVAL_WITHDRAWN: "Client approval withdrawn",
};

/** Plain status names for the approval stages (the stored status names stay as they are). */
export function approvalStatusLabel(type: string, status: string): string {
  const lead = type === "UIUX_DESIGN" ? "UI/UX Lead" : type === "TEST_CASES" ? "Lead Tester" : "BA Lead";
  switch (status) {
    case "DRAFTING": return "Being written";
    case "DRAFT": return "Draft";
    case "IN_REVIEW": return "Pending approval";
    case "CHANGES_REQUESTED": return "Rework required";
    case "APPROVED": return `${lead} approved`;
    case "CLIENT_SIGNED_OFF": return "Client approved";
    case "SUPERSEDED": return "Superseded";
    default: return status.toLowerCase().replace(/_/g, " ");
  }
}

/** The approval route of a decision: the submitter deciding on their own work, the assigned approver, or a Super Admin stepping in. */
export function approvalRoute(input: { deciderId: string; submittedById: string | null; approverId: string | null; deciderIsSuperAdmin: boolean; deciderHasApproverRole: boolean }): ApprovalRoute {
  const { deciderId, submittedById, approverId } = input;
  if (approverId === deciderId || (!approverId && input.deciderHasApproverRole)) return submittedById === deciderId ? "SELF" : "LEAD";
  return input.deciderIsSuperAdmin ? "SUPER_ADMIN" : "LEAD";
}
