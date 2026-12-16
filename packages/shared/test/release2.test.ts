import { describe, expect, it } from "vitest";
import { draftFsd } from "../src/fsd.js";
import { draftDesign, runDesignRuleChecks } from "../src/design.js";
import { apiTypeOf, draftApiSpec, runApiRuleChecks, toOpenApi } from "../src/apispec.js";
import { generateTestCases, mergeTestCases, runTestCaseChecks, summariseValidation, testCasesCsv } from "../src/testcases.js";
import { can, PERMISSIONS } from "../src/roles.js";
import { canManageVertical, VERTICALS } from "../src/catalog.js";
import { qcReadiness, summarizeRound, type CaseResult } from "../src/testing.js";

const reqs = [
  { code: "FR-001", title: "Reset password with OTP", description: "Reset with OTP.", type: "FUNCTIONAL" as const, acceptanceCriteria: [{ given: "a registered customer", when: "they request an OTP", then: "an OTP is sent within 30 seconds" }] },
  { code: "NFR-001", title: "Speed", description: "95% of pages load within 2 seconds.", type: "NON_FUNCTIONAL" as const, acceptanceCriteria: [] },
];
const fsd = draftFsd({ projectName: "Demo", brdVersion: 1, requirements: reqs, integrations: "CAMS" });
fsd.functions[0]!.roles = ["Customer"];
fsd.validations.push({ id: "VAL-001", messageId: "MSG-001", field: "Mobile", rule: "10 digits", message: "Enter a 10-digit mobile number." });
fsd.screens[0]!.fields = [{ name: "Mobile number", type: "Numeric, 10", mandatory: true, validationId: "VAL-001" }];

describe("design", () => {
  it("drafts one design per FSD screen and blocks until complete", () => {
    const d = draftDesign(fsd, 1);
    expect(d.screens.map((s) => s.scrId)).toEqual(["SCR-001"]);
    expect(runDesignRuleChecks(d, ["SCR-001"]).map((f) => f.ruleId)).toEqual(expect.arrayContaining(["DES-G03", "DES-G02", "DES-G01", "DES-G06"]));
    Object.assign(d.screens[0]!, { link: "https://figma.com/x", states: { empty: true, loading: true, error: true, success: true }, tokensOnly: true, a11yNotes: "Labels on all inputs", ready: true });
    d.designSystem = "https://figma.com/ds";
    expect(runDesignRuleChecks(d, ["SCR-001"], { accessibilityRequired: true })).toEqual([]);
  });
});

describe("api spec", () => {
  const api = draftApiSpec(fsd, 1, "Demo");
  it("drafts an endpoint per function and a contract per integration", () => {
    expect(api.endpoints.map((e) => e.kind)).toEqual(["INTERNAL", "INTEGRATION"]);
    expect(api.endpoints[0]!.request[0]).toMatchObject({ name: "mobileNumber", type: "number", required: true, validationId: "VAL-001" });
    expect(apiTypeOf("Date of birth")).toBe("date");
  });
  it("only blocks on confirmation once drafted from a complete FSD", () => {
    expect(runApiRuleChecks(api, fsd).map((f) => f.ruleId)).toEqual(["API-G06"]);
    api.endpoints.forEach((e) => (e.confirmed = true));
    expect(runApiRuleChecks(api, fsd)).toEqual([]);
  });
  it("flags duplicate routes and exports OpenAPI 3.1", () => {
    const dup = { ...api, endpoints: [...api.endpoints, { ...api.endpoints[0]!, id: "API-009" }] };
    expect(runApiRuleChecks(dup, fsd).find((f) => f.ruleId === "API-G01")?.refs[0]).toContain("duplicate");
    const doc = toOpenApi(api, "1.0.0") as { openapi: string; paths: Record<string, unknown> };
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths)).toHaveLength(2);
  });
});

describe("test cases", () => {
  const api = draftApiSpec(fsd, 1, "Demo");
  const tc = generateTestCases({ requirements: reqs, fsd, fsdVersion: 1, api, apiVersion: 1, accessibilityRequired: true, securityRules: [{ id: "SEC-G02", title: "Authorisation on the server" }] });
  it("covers requirements, negatives, validations, API, security, accessibility and NFRs", () => {
    const types = new Set(tc.cases.map((c) => c.type));
    for (const t of ["FUNCTIONAL", "NEGATIVE", "VALIDATION", "API", "SECURITY", "ACCESSIBILITY", "PERFORMANCE"]) expect(types).toContain(t);
    expect(tc.cases.find((c) => c.type === "VALIDATION")?.expected).toContain("Enter a 10-digit mobile number.");
  });
  it("passes every rule but confirmation", () => {
    const ctx = { frCodes: ["FR-001"], fsd, api, accessibilityRequired: true, securityRuleIds: ["SEC-G02"] };
    expect(runTestCaseChecks(tc, ctx).map((f) => f.ruleId)).toEqual(["TST-G09"]);
    expect(testCasesCsv(tc).split("\r\n")[0]).toContain("Expected result");
  });
});

describe("test case selection, validation summary and regeneration", () => {
  const api = draftApiSpec(fsd, 1, "Demo");
  const base = { requirements: reqs, fsd, fsdVersion: 1, api, apiVersion: 1, accessibilityRequired: true, securityRules: [{ id: "SEC-G02", title: "Authorisation on the server" }] };
  it("writes only the selected testing types and does not demand the others", () => {
    const tc = generateTestCases({ ...base, selection: ["boundary", "smoke"] });
    expect(new Set(tc.cases.map((c) => c.type))).toEqual(new Set(["BOUNDARY", "SMOKE"]));
    const ids = runTestCaseChecks(tc, { frCodes: [], fsd, api, accessibilityRequired: true, securityRuleIds: ["SEC-G02"] }).map((f) => f.ruleId);
    expect(ids).not.toContain("TST-G02");
    expect(ids).not.toContain("TST-G03");
    expect(ids).not.toContain("TST-G04");
  });
  it("gives every case test data, severity and an execution status", () => {
    const tc = generateTestCases(base);
    expect(tc.cases.every((c) => c.severity && c.execStatus === "NOT_RUN" && c.testData !== undefined)).toBe(true);
  });
  it("flags duplicates and summarises without dropping anything", () => {
    const tc = generateTestCases(base);
    const dup = { ...tc.cases[0]!, id: "TC-999" };
    const c = { ...tc, cases: [...tc.cases, dup] };
    const f = runTestCaseChecks(c, { frCodes: ["FR-001"], fsd, api, accessibilityRequired: true, securityRuleIds: ["SEC-G02"] });
    const sum = summariseValidation(c, f);
    expect(sum.total).toBe(c.cases.length);
    expect(sum.reviewIds).toContain("TC-999");
    expect(sum.validated + sum.needReview).toBe(sum.total);
  });
  it("adds only new cases when regenerating", () => {
    const first = generateTestCases({ ...base, selection: ["smoke"] });
    const more = generateTestCases({ ...base, selection: ["smoke", "boundary"] });
    const m = mergeTestCases(first.cases, more.cases);
    expect(m.cases.length).toBe(more.cases.length);
    expect(m.skipped).toBe(first.cases.length);
    expect(new Set(m.cases.map((x) => x.id)).size).toBe(m.cases.length);
  });
});

describe("testing tracker", () => {
  it("summarises a round and gates QC sign-off", () => {
    const ids = ["TC-001", "TC-002"];
    expect(summarizeRound(ids, { "TC-001": { status: "PASS" } })).toMatchObject({ PASS: 1, NOT_RUN: 1, passRate: 100 });
    const round = { name: "Round 1", kind: "ROUND" as const, closed: true, results: { "TC-001": { status: "PASS" }, "TC-002": { status: "FAIL" } } as Record<string, CaseResult> };
    expect(qcReadiness({ testCasesApproved: true, caseIds: ids, round, vapt: [], vaptRequired: false }).filter((c) => !c.ok).map((c) => c.id)).toEqual(["QC-04"]);
    round.results["TC-002"] = { status: "PASS" };
    expect(qcReadiness({ testCasesApproved: true, caseIds: ids, round, vapt: [{ severity: "HIGH", status: "OPEN" }], vaptRequired: true }).filter((c) => !c.ok).map((c) => c.id)).toEqual(["QC-05"]);
    expect(qcReadiness({ testCasesApproved: true, caseIds: ids, round, vapt: [{ severity: "HIGH", status: "FIXED" }], vaptRequired: true }).every((c) => c.ok)).toBe(true);
  });
});

describe("super admin", () => {
  it("holds every permission and can manage every vertical", () => {
    for (const p of Object.keys(PERMISSIONS) as (keyof typeof PERMISSIONS)[]) expect(can(["SuperAdmin"], p)).toBe(true);
    for (const v of VERTICALS) expect(canManageVertical(["SuperAdmin"], v)).toBe(true);
    expect(can(["Developer"], "project.create")).toBe(false);
  });
});
