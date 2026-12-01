import { describe, expect, it } from "vitest";
import { brandBriefFrom, emptyBrandBrief, generateBrandTestCases, INTAKE_DOCS, pagesInScope, PROJECT_TYPES, runBrandBriefChecks, runBrandTestChecks } from "../src/brand.js";
import { canManageVertical, composeRules, VERTICALS } from "../src/catalog.js";

const input = {
  currentGuidelines: "", newGuidelines: "https://brand/x", logoLink: "https://brand/logo", appIconLink: "https://brand/icon",
  colours: [{ name: "Primary", hex: "#0e7c7b", use: "buttons" }, { name: "Text", hex: "#1A2A29", use: "body" }],
  fonts: [{ family: "Inter", use: "all", licensed: true }],
  channels: ["Web", "Mobile app", "App icon and splash"],
  screens: [{ name: "Login", area: "Onboarding" }, { name: "Dashboard", area: "Home" }],
  criticalFunctions: [{ name: "Fund transfer", howVerified: "Regression TR-01..12" }, { name: "Login with OTP", howVerified: "Automation pack" }],
  noFunctionalChange: true, outOfScope: "", rollout: "FLAGGED" as const, rollbackPlan: "Flag off",
};

describe("brand brief", () => {
  it("blocks an empty brief, including the critical-functions and no-change rules", () => {
    const ids = runBrandBriefChecks(emptyBrandBrief("Demo", ["Web"])).filter((f) => f.level === "BLOCK").map((f) => f.ruleId);
    expect(ids).toEqual(expect.arrayContaining(["BB-G01", "BB-G02", "BB-G03", "BB-G04", "BB-G05", "BB-G06"]));
  });
  it("passes a complete brief and numbers screens and critical functions", () => {
    const b = brandBriefFrom("Demo", input);
    expect(b.colours[0]!.hex).toBe("#0E7C7B");
    expect(b.criticalFunctions.map((f) => f.id)).toEqual(["CF-001", "CF-002"]);
    expect(runBrandBriefChecks(b)).toEqual([]);
  });
  it("keeps WCAG out of the brand rules", () => {
    const b = brandBriefFrom("Demo", input);
    expect(runBrandBriefChecks(b).some((f) => /contrast|wcag/i.test(f.title))).toBe(false);
    expect(generateBrandTestCases(b, 1).cases.some((c) => c.type === "ACCESSIBILITY")).toBe(false);
    expect(generateBrandTestCases(b, 1, { accessibilityRequired: true }).cases.some((c) => c.type === "ACCESSIBILITY")).toBe(true);
  });
  it("tests every critical function as unchanged and every screen visually", () => {
    const b = brandBriefFrom("Demo", input);
    const tc = generateBrandTestCases(b, 1);
    expect(tc.cases.filter((c) => c.traces.includes("CF-001") && c.type === "FUNCTIONAL")).toHaveLength(1);
    expect(runBrandTestChecks(tc, b).map((f) => f.ruleId)).toEqual(["TST-G09"]);
    expect(runBrandTestChecks({ ...tc, cases: tc.cases.filter((c) => !c.traces.includes("CF-002")) }, b).map((f) => f.ruleId)).toContain("BR-G01");
  });
});

describe("project types", () => {
  it("shows only the phases of each engagement", () => {
    expect(pagesInScope({ projectType: "UIUX_ONLY" })).toEqual(["intake", "design"]);
    expect(pagesInScope({ projectType: "TESTING_ONLY" })).toEqual(["intake", "test-cases", "testing"]);
    expect(pagesInScope({ projectType: "DEVELOPMENT_ONLY" })).toEqual(["intake", "stack", "development"]);
    expect(pagesInScope({ projectType: "BRAND_REFRESH", brandFlow: "LIGHT" })).not.toContain("fsd");
    expect(pagesInScope({ projectType: "BRAND_REFRESH", brandFlow: "FULL" })).toContain("fsd");
  });
  it("lists the intake documents for every type", () => {
    for (const t of PROJECT_TYPES) expect(INTAKE_DOCS[t].length).toBeGreaterThan(2);
  });
  it("adds the non-waivable 'keep critical functions' rule only to brand refresh projects", () => {
    const ctx = { domain: "GENERAL" as const, platforms: ["Web"], stackTopics: [] };
    expect(composeRules({ ...ctx, flags: ["brandRefresh"] }).find((r) => r.id === "BR-G01")?.level).toBe("NON_WAIVABLE");
    expect(composeRules({ ...ctx, flags: [] }).some((r) => r.topic === "brand-refresh")).toBe(false);
  });
});

describe("vertical ownership", () => {
  it("lets each lead manage only their own vertical; Super Admin manages all", () => {
    expect(VERTICALS.filter((v) => canManageVertical(["UIUXLead"], v))).toEqual(["DESIGN"]);
    expect(VERTICALS.filter((v) => canManageVertical(["LeadTester"], v))).toEqual(["TESTING"]);
    expect(VERTICALS.filter((v) => canManageVertical(["BALead"], v))).toEqual(["BA"]);
    expect(VERTICALS.filter((v) => canManageVertical(["InfraLead"], v))).toEqual(["INFRASTRUCTURE"]);
    expect(VERTICALS.filter((v) => canManageVertical(["TechArchitect"], v))).toEqual(["TECHNOLOGY"]);
    expect(VERTICALS.every((v) => canManageVertical(["SuperAdmin"], v))).toBe(true);
  });
});

describe("project visibility", () => {
  it("only a Super Admin sees every project; Tech Architects see only projects they are tagged to", async () => {
    const { can } = await import("../src/roles.js");
    expect(can(["SuperAdmin"], "project.viewAll")).toBe(true);
    for (const r of ["TechArchitect", "BALead", "UIUXLead", "LeadTester", "Developer"] as const) expect(can([r], "project.viewAll")).toBe(false);
  });
});

describe("domains", () => {
  it("every domain gets exactly one ASVS level, and finance domains share the finance baseline", async () => {
    const { DOMAINS, FINANCE_DOMAINS } = await import("../src/domain.js");
    for (const d of DOMAINS) {
      const ids = composeRules({ domain: d, platforms: ["Web"], stackTopics: [], flags: [] }).map((r) => r.id);
      expect(ids.filter((x) => x === "OWASP-G04" || x === "OWASP-G05")).toHaveLength(1);
      if (FINANCE_DOMAINS.includes(d)) expect(ids).toEqual(expect.arrayContaining(["BFSI-G09", "BFSI-G10", "VAPT-G03"]));
    }
    expect(composeRules({ domain: "INSURANCE", platforms: ["Web"], stackTopics: [], flags: [] }).map((r) => r.id)).toEqual(expect.arrayContaining(["INS-G01", "INS-G02"]));
    expect(composeRules({ domain: "HEALTHCARE", platforms: ["Web"], stackTopics: [], flags: [] }).find((r) => r.id === "HC-G01")?.level).toBe("NON_WAIVABLE");
    expect(composeRules({ domain: "MANUFACTURING", platforms: ["Web"], stackTopics: [], flags: [] }).some((r) => r.id.startsWith("BFSI-"))).toBe(false);
  });
});
