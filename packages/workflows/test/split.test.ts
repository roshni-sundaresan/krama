import { describe, expect, it } from "vitest";
import { BRD_SECTION_GROUPS, chunkSources, mergeBrd, mergeFsd, mergeRequirements } from "../src/workflows/split.js";

const src = (id: string, text: string) => ({ id, title: id, kind: "UPLOAD" as const, docType: "SOW", version: "1", text });

describe("splitting large drafting work", () => {
  it("groups small documents and cuts a large one at paragraph breaks, keeping source ids", () => {
    const big = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} ${"x".repeat(5000)}`).join("\n\n");
    const batches = chunkSources([src("a", "short"), src("b", big), src("c", "tiny")], 60_000);
    expect(batches.length).toBeGreaterThan(2);
    for (const b of batches) expect(b.reduce((n, s) => n + s.text.length, 0)).toBeLessThanOrEqual(60_000);
    expect(new Set(batches.flat().map((s) => s.id))).toEqual(new Set(["a", "b", "c"]));
    expect(batches.flat().filter((s) => s.id === "b").map((s) => s.text).join("\n\n")).toBe(big);
  });

  it("merges requirements without duplicates and renumbers per type", () => {
    const r = (code: string, type: "FUNCTIONAL" | "NON_FUNCTIONAL", d: string) => ({ code, title: d, description: d, type, priority: "MUST" as const, citations: [{ sourceItemId: "a", quote: d }], acceptanceCriteria: [] });
    const out = mergeRequirements([[r("FR-001", "FUNCTIONAL", "Apply online"), r("NFR-001", "NON_FUNCTIONAL", "Fast")], [r("FR-001", "FUNCTIONAL", "Apply online."), r("FR-002", "FUNCTIONAL", "Track status")]]);
    expect(out.map((x) => x.code)).toEqual(["FR-001", "NFR-001", "FR-002"]);
  });

  it("puts the BRD sections back in blueprint order", () => {
    const parts = BRD_SECTION_GROUPS.map((g) => ({ title: "BRD v1", sections: [...g].reverse().map((h) => ({ heading: h, statements: [] })) }));
    const doc = mergeBrd(parts);
    expect(doc.sections.map((s) => s.heading)).toEqual(BRD_SECTION_GROUPS.flat());
  });

  it("keeps FSD ids unique across batches", () => {
    const part = { functions: [{ id: "FN-001", title: "A" }], screens: [{ title: "S", functionIds: ["FN-001"], fields: [{ name: "x", validationId: "VAL-001" }] }], validations: [{ id: "VAL-001", field: "x", rule: "r", message: "m" }], integrations: [{ system: "CKYC" }] };
    const out = mergeFsd([part, part]) as { functions: { id: string }[]; screens: { functionIds: string[] }[]; integrations: unknown[] };
    expect(out.functions.map((f) => f.id)).toEqual(["B1-FN-001", "B2-FN-001"]);
    expect(out.screens[1]!.functionIds).toEqual(["B2-FN-001"]);
    expect(out.integrations).toHaveLength(1);
  });
});
