import { describe, expect, it } from "vitest";
import { approvalRoute, approvalStatusLabel, APPROVER_ROLE, can } from "../src/index.js";

describe("approval workflow (spec 11)", () => {
  const base = { deciderIsSuperAdmin: false, deciderHasApproverRole: true };
  it("records a BA Lead deciding on their own document as self-approval", () => {
    expect(approvalRoute({ ...base, deciderId: "a", submittedById: "a", approverId: "a" })).toBe("SELF");
  });
  it("records the assigned approver as the approver route", () => {
    expect(approvalRoute({ ...base, deciderId: "b", submittedById: "a", approverId: "b" })).toBe("LEAD");
  });
  it("records a Super Admin stepping in as a Super Admin approval", () => {
    expect(approvalRoute({ deciderId: "s", submittedById: "a", approverId: "b", deciderIsSuperAdmin: true, deciderHasApproverRole: false })).toBe("SUPER_ADMIN");
  });
  it("routes BRD and FSD to the BA Lead and the design to the UI/UX Lead", () => {
    expect(APPROVER_ROLE).toEqual({ BRD: "BALead", FSD: "BALead", UIUX_DESIGN: "UIUXLead" });
  });
  it("names the stages in plain words", () => {
    expect(approvalStatusLabel("FSD", "IN_REVIEW")).toBe("Pending approval");
    expect(approvalStatusLabel("FSD", "CHANGES_REQUESTED")).toBe("Rework required");
    expect(approvalStatusLabel("BRD", "APPROVED")).toBe("BA Lead approved");
    expect(approvalStatusLabel("UIUX_DESIGN", "APPROVED")).toBe("UI/UX Lead approved");
    expect(approvalStatusLabel("BRD", "CLIENT_SIGNED_OFF")).toBe("Client approved");
  });
  it("lets only the BA Lead record the client's approval of the BRD and FSD", () => {
    expect(can(["BALead"], "client.approve")).toBe(true);
    expect(can(["BA"], "client.approve")).toBe(false);
  });
});
