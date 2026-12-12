import { describe, expect, it } from "vitest";
import { designBasisLabel, draftDesign, runDesignRuleChecks } from "../src/design.js";
import { normaliseAiDesign } from "../src/ai-normalise.js";

const fsdScreens = [
  { id: "SCR-001", title: "Reset with OTP", functionIds: ["FN-001"] },
  { id: "SCR-002", title: "Locked account", functionIds: ["FN-002"] },
];

describe("draftDesign", () => {
  it("carries the basis and source version, and one entry per source screen", () => {
    const c = draftDesign({ screens: fsdScreens }, 3, "BRD");
    expect(c.basis).toBe("BRD");
    expect(c.fsdVersion).toBe(3);
    expect(c.screens.map((s) => s.scrId)).toEqual(["SCR-001", "SCR-002"]);
    expect(c.screens[0]!.id).toBe("DSN-001");
  });

  it("defaults to an FSD basis so existing callers are unchanged", () => {
    expect(draftDesign({ screens: fsdScreens }, 1).basis).toBe("FSD");
  });

  it("starts from no screens when a BRD or the intake is the source", () => {
    const c = draftDesign({ screens: [] }, 1, "INTAKE");
    expect(c.screens).toHaveLength(0);
    expect(designBasisLabel(c)).toBe("the intake documents");
  });
});

describe("designBasisLabel", () => {
  it("names every source", () => {
    expect(designBasisLabel({ basis: "FSD", fsdVersion: 2 })).toBe("FSD v2");
    expect(designBasisLabel({ basis: "BRD", fsdVersion: 1 })).toBe("BRD v1");
    expect(designBasisLabel({ basis: "BRIEF", fsdVersion: 4 })).toBe("brand brief v4");
    expect(designBasisLabel({ basis: "INTAKE", fsdVersion: 0 })).toBe("the intake documents");
    expect(designBasisLabel({ basis: "NONE", fsdVersion: 0 })).toBe("screens added by the design team");
  });
});

describe("normaliseAiDesign", () => {
  it("fills the brief and accessibility notes of the source screens", () => {
    const base = draftDesign({ screens: fsdScreens }, 2, "FSD");
    const out = normaliseAiDesign({ screens: [{ scrId: "SCR-002", layout: "Two regions", a11yNotes: "Focus starts on the lock button" }] }, base);
    expect(out?.screens[1]!.brief).toContain("Two regions");
    expect(out?.screens[1]!.a11yNotes).toBe("Focus starts on the lock button");
  });

  it("keeps screens the model proposes when the source has no screen list (BRD or intake)", () => {
    const base = draftDesign({ screens: [] }, 1, "BRD");
    const out = normaliseAiDesign({ screens: [{ title: "Login", layout: "Centred card", a11yNotes: "Labels on all fields" }] }, base);
    expect(out?.basis).toBe("BRD");
    expect(out?.screens).toHaveLength(1);
    expect(out?.screens[0]!.title).toBe("Login");
    expect(out?.screens[0]!.scrId).toBe("SCR-001");
    expect(out?.screens[0]!.brief).toContain("Centred card");
  });

  it("returns nothing when the model had no screens to give", () => {
    expect(normaliseAiDesign({ screens: [] }, draftDesign({ screens: [] }, 1, "INTAKE"))).toBeNull();
  });
});

describe("runDesignRuleChecks", () => {
  it("reports an FSD screen that has no design back-link", () => {
    const c = draftDesign({ screens: fsdScreens }, 1, "FSD");
    const f = runDesignRuleChecks(c, ["SCR-001", "SCR-002"]);
    expect(f.find((x) => x.ruleId === "DES-G03")?.refs).toEqual(expect.arrayContaining(["SCR-001"]));
  });

  it("does not expect back-links to source screens a BRD design proposed itself", () => {
    const c = draftDesign({ screens: [] }, 1, "BRD");
    c.screens.push({ id: "DSN-001", scrId: "SCR-001", title: "Login", link: "https://www.figma.com/file/x", functionIds: [], states: { empty: true, loading: true, error: true, success: true }, tokensOnly: true, a11yNotes: "labels", ready: true });
    const f = runDesignRuleChecks(c, []);
    expect(f.find((x) => x.ruleId === "DES-G03")).toBeUndefined();
  });
});