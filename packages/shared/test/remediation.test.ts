import { describe, expect, it } from "vitest";
import { AI_FIXABLE_RULES, FSD_RULES } from "../src/index.js";
import { REMEDIATION, aiFixable, impactLabel, remediationFor } from "../src/remediation.js";

describe("guardrail remediation routes", () => {
  it("marks every AI-fixable BRD rule as an AI fix", () => {
    for (const rule of Object.keys(AI_FIXABLE_RULES)) {
      expect(aiFixable(rule)).toBe(true);
      expect(REMEDIATION[rule]?.kind).toBe("AI");
    }
  });

  it("keeps the BRD rules only a person can settle manual", () => {
    for (const rule of ["BA-G07", "BA-G10"]) {
      expect(REMEDIATION[rule]?.kind).toBe("MANUAL");
      expect(REMEDIATION[rule]?.impact).toEqual(["BRD", "FSD"]);
    }
  });

  it("covers every blocking FSD rule and points manual ones at a workspace tab", () => {
    for (const { id } of FSD_RULES.filter((r) => r.level === "BLOCK")) {
      const route = REMEDIATION[id];
      expect(route, id).toBeTruthy();
      expect(route!.impact).toEqual(["FSD"]);
      expect(route!.tab, id).toBeTruthy();
      if (route!.kind === "MANUAL") expect(route!.how.length).toBeGreaterThan(10);
    }
  });

  it("treats a BRD fix as reaching the FSD, and an unknown rule as a manual fix", () => {
    expect(impactLabel(REMEDIATION["BA-G05"]!.impact)).toBe("BRD + FSD");
    expect(remediationFor("BRD-XX-99", "BRD")).toMatchObject({ kind: "MANUAL", impact: ["BRD", "FSD"] });
    expect(remediationFor("FSD-XX-99", "FSD")).toMatchObject({ kind: "MANUAL", impact: ["FSD"], tab: "functions" });
  });
});