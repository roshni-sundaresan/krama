import { describe, expect, it } from "vitest";
import { estimateAiRun, normaliseAiTestCases, resolveAiRoute } from "../src/index.js";

describe("AI routing and estimates", () => {
  it("uses the chosen provider, else the first saved key, else the rules", () => {
    expect(resolveAiRoute({ testcases: { provider: "deepseek", model: "deepseek-flash" } }, ["anthropic", "deepseek"], "testcases")).toMatchObject({ provider: "deepseek", model: "deepseek-flash", chosen: true });
    expect(resolveAiRoute({}, ["deepseek"], "brd")).toMatchObject({ provider: "deepseek", model: "deepseek-v4-pro", chosen: false });
    expect(resolveAiRoute({ brd: { provider: "anthropic" } }, ["deepseek"], "brd").provider).toBe("deepseek");
    expect(resolveAiRoute(null, [], "brd").provider).toBe("rules");
  });
  it("estimates tokens and cost from list prices", () => {
    const e = estimateAiRun("testcases", 40_000, "anthropic", "claude-sonnet-5-5");
    expect(e.inputTokens).toBe(16_000);
    expect(e.costUsd).toBeCloseTo((16_000 * 2 + 20_000 * 10) / 1e6, 2);
    expect(estimateAiRun("brd", 1000, "openai_compatible", "my-model").costUsd).toBeNull();
  });
  it("keeps only real trace ids in AI test cases", () => {
    const c = normaliseAiTestCases({ cases: [{ title: "Login", type: "negative", traces: ["FR-001", "FR-999"], steps: ["Enter a wrong OTP"], expected: "Error shown" }, { title: "No steps" }] }, { fsdVersion: 2, knownIds: new Set(["FR-001"]) })!;
    expect(c.cases).toHaveLength(1);
    expect(c.cases[0]).toMatchObject({ id: "TC-001", type: "NEGATIVE", traces: ["FR-001"], aiDrafted: true, confirmed: false });
  });
});

describe("ZenMux", () => {
  it("is a provider with a default model, so a ZenMux key works without extra settings", () => {
    expect(resolveAiRoute(null, ["zenmux"], "brd")).toMatchObject({ provider: "zenmux", model: "deepseek/deepseek-v4-pro" });
    expect(resolveAiRoute({ audit: { provider: "zenmux", model: "anthropic/claude-sonnet-5.5" } }, ["zenmux"], "audit").model).toBe("anthropic/claude-sonnet-5.5");
  });
});
