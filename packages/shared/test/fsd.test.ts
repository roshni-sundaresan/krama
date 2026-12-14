import { describe, expect, it } from "vitest";
import { draftFsd, fsdTraceability, normaliseAiFsd, runFsdRuleChecks } from "../src/fsd.js";

const reqs = [
  { code: "FR-001", title: "Reset password with OTP", description: "The customer resets the password with an OTP.", type: "FUNCTIONAL" as const, acceptanceCriteria: [{ given: "a registered customer", when: "they request an OTP", then: "an OTP is sent within 30 seconds" }] },
  { code: "FR-002", title: "Lock account", description: "Lock after 5 failed attempts.", type: "FUNCTIONAL" as const, acceptanceCriteria: [] },
  { code: "NFR-001", title: "Response time", description: "95% of pages load within 2 seconds.", type: "NON_FUNCTIONAL" as const, acceptanceCriteria: [] },
];

describe("draftFsd", () => {
  const c = draftFsd({ projectName: "Demo", brdVersion: 2, requirements: reqs, integrations: "CAMS, Payment gateway" });
  it("creates one function and one screen per functional requirement", () => {
    expect(c.functions.map((f) => f.brdIds[0])).toEqual(["FR-001", "FR-002"]);
    expect(c.screens).toHaveLength(2);
    expect(c.functions[0]!.outcome).toBe("an OTP is sent within 30 seconds");
  });
  it("carries integrations and NFRs over", () => {
    expect(c.integrations.map((i) => i.id)).toEqual(["INT-001", "INT-002"]);
    expect(c.nonFunctional).toEqual([{ nfrId: "NFR-001", behaviour: "95% of pages load within 2 seconds" }]);
  });
});

describe("runFsdRuleChecks", () => {
  it("blocks a fresh draft until screens, fields, roles and confirmations are done", () => {
    const c = draftFsd({ projectName: "Demo", brdVersion: 1, requirements: reqs });
    const ids = runFsdRuleChecks(c, ["FR-001", "FR-002"]).map((f) => f.ruleId);
    expect(ids).toEqual(expect.arrayContaining(["FSD-G03", "FSD-G05", "FSD-G08", "FSD-G13"]));
    expect(ids).not.toContain("FSD-G01");
  });
  it("passes when everything is complete", () => {
    const c = draftFsd({ projectName: "Demo", brdVersion: 1, requirements: reqs });
    c.functions.forEach((f) => { f.confirmed = true; f.roles = ["Customer"]; });
    c.validations.push({ id: "VAL-001", field: "OTP", rule: "6 digits", messageId: "MSG-001", message: "Enter the 6-digit code." });
    c.screens.forEach((s) => { s.designLink = "https://figma.com/x"; s.fields = [{ name: "OTP", type: "Numeric", mandatory: true, validationId: "VAL-001" }]; });
    expect(runFsdRuleChecks(c, ["FR-001", "FR-002"])).toEqual([]);
    expect(fsdTraceability(c, ["FR-001"])).toEqual([{ brdId: "FR-001", functions: ["FN-001"], screens: ["SCR-001"] }]);
  });
  it("flags an approved requirement with no function", () => {
    const c = draftFsd({ projectName: "Demo", brdVersion: 1, requirements: reqs });
    expect(runFsdRuleChecks(c, ["FR-001", "FR-002", "FR-003"]).find((f) => f.ruleId === "FSD-G01")?.refs).toEqual(["FR-003"]);
  });
});

describe("normaliseAiFsd", () => {
  const requirements = [
    { code: "FR-001", title: "Apply", description: "Customer applies online", type: "FUNCTIONAL" as const, acceptanceCriteria: [] },
    { code: "NFR-001", title: "Uptime", description: "99.5% availability", type: "NON_FUNCTIONAL" as const, acceptanceCriteria: [] },
  ];
  it("renumbers ids, keeps only real references and marks everything for BA review", () => {
    const c = normaliseAiFsd(
      {
        overview: "Online applications",
        functions: [{ id: "F1", title: "Submit application", brdIds: ["FR-001", "FR-999"], steps: ["Fill", "Submit"], roles: ["Customer"] }],
        screens: [{ title: "Application form", functionIds: ["F1"], fields: [{ name: "PAN", type: "text", mandatory: true, validationId: "V9" }] }],
        validations: [{ id: "V9", field: "PAN", rule: "10 characters", message: "Enter a valid PAN" }],
        integrations: [{ system: "CKYC", direction: "outbound" }],
      },
      { projectName: "LOS", brdVersion: 2, requirements },
    )!;
    expect(c.functions[0]).toMatchObject({ id: "FN-001", brdIds: ["FR-001"], aiDrafted: true, confirmed: false });
    expect(c.screens[0]).toMatchObject({ id: "SCR-001", functionIds: ["FN-001"] });
    expect(c.screens[0]!.fields[0]!.validationId).toBe("VAL-001");
    expect(c.integrations[0]!.direction).toBe("OUTBOUND");
    expect(c.nonFunctional).toEqual([{ nfrId: "NFR-001", behaviour: "99.5% availability" }]);
  });
  it("returns null when there are no functions", () => {
    expect(normaliseAiFsd({ functions: [] }, { projectName: "X", brdVersion: 1, requirements })).toBeNull();
  });
});

describe("screen design reference (FSD-G05 / FSD-G14)", () => {
  const base = { id: "SCR-001", title: "Login", functionIds: ["FN-001"], fields: [], states: [] as string[] };
  const doc = (screen: object) => ({ functions: [], screens: [{ ...base, ...screen }], validations: [], integrations: [], nonFunctional: [], openQuestions: [], brdVersion: 1, title: "t", overview: "" }) as never;
  const rules = (screen: object, kr: string[] = []) => runFsdRuleChecks(doc(screen), [], { kramaDesigns: kr }).map((f) => f.ruleId);

  it("flags a screen with neither a Figma link nor a Krama design", () => {
    expect(rules({})).toContain("FSD-G05");
  });
  it("a Krama design counts when there is no Figma link", () => {
    expect(rules({}, ["SCR-001"])).not.toContain("FSD-G05");
  });
  it("a Figma link counts", () => {
    expect(rules({ designLink: "https://www.figma.com/design/x" })).not.toContain("FSD-G05");
  });
  it("choosing Krama without a Krama design, or Figma without a link, is a missing reference", () => {
    expect(rules({ designSource: "KRAMA", designLink: "https://x.com/a" })).toContain("FSD-G05");
    expect(rules({ designSource: "FIGMA" }, ["SCR-001"])).toContain("FSD-G05");
  });
  it("asks for a choice when both exist, and stops asking once chosen", () => {
    const both = { designLink: "https://www.figma.com/design/x" };
    expect(rules(both, ["SCR-001"])).toContain("FSD-G14");
    expect(rules({ ...both, designSource: "KRAMA" }, ["SCR-001"])).not.toContain("FSD-G14");
  });
});

