import { describe, expect, it } from "vitest";
import { normaliseArchitecture, normaliseStackRecommendation } from "../src/architecture.js";

const meta = { provider: "anthropic", model: "m", basis: { brd: 1, fsd: 1, designScreens: 3 } };

describe("normaliseStackRecommendation", () => {
  it("keeps options, maps an unknown catalogue key to the first one and clamps the pick", () => {
    const r = normaliseStackRecommendation({ summary: "s", recommended: 9, options: [{ name: "A", catalogueKey: "nope", layers: { backend: "NestJS" }, fit: "BEST", why: "w" }, { name: "" }] }, ["dotnet", "node"], meta);
    expect(r?.options).toHaveLength(1);
    expect(r?.options[0]?.catalogueKey).toBe("dotnet");
    expect(r?.recommended).toBe(0);
  });
  it("returns null when nothing usable came back", () => {
    expect(normaliseStackRecommendation({ options: [] }, ["dotnet"], meta)).toBeNull();
    expect(normaliseStackRecommendation("text", ["dotnet"], meta)).toBeNull();
  });
});

describe("normaliseArchitecture", () => {
  it("makes component ids unique and drops edges to unknown components", () => {
    const a = normaliseArchitecture({
      summary: "s",
      layers: [{ name: "App", components: [{ id: "api", name: "API", tech: "NestJS" }, { id: "api", name: "Worker", tech: "Node" }] }, { name: "Data", components: [{ id: "db", name: "DB", tech: "Postgres" }] }],
      edges: [{ from: "api", to: "db", label: "SQL" }, { from: "api", to: "ghost" }, { from: "db", to: "db" }],
    }, "node", meta);
    const ids = a?.layers.flatMap((l) => l.components.map((c) => c.id));
    expect(new Set(ids).size).toBe(3);
    expect(a?.edges).toHaveLength(1);
  });
  it("returns null with no layers", () => {
    expect(normaliseArchitecture({ layers: [] }, null, meta)).toBeNull();
  });
});
