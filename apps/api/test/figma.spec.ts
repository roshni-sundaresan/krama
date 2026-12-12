import { describe, expect, it } from "vitest";
import AdmZip from "adm-zip";
import { draftDesign } from "@krama/shared";
import { figmaDesignPackage } from "../src/common/figma.js";

const content = draftDesign({ screens: [{ id: "SCR-001", title: "Reset with OTP", functionIds: ["FN-001"] }] }, 2, "FSD");
content.screens[0]!.brief = "Layout: one card.\nComponents: form, button.";
content.figmaFile = "https://www.figma.com/file/abc";

describe("figmaDesignPackage", () => {
  const f = figmaDesignPackage({ projectName: "Demo", projectCode: "DEMO", version: 3, status: "DRAFT", content });

  it("is a zip with the plugin manifest, code, design data and a readme", () => {
    const zip = new AdmZip(f.body);
    expect(f.name).toBe("DEMO_UIUX_Design_v3_figma-plugin.zip");
    expect(f.type).toBe("application/zip");
    expect(zip.getEntries().map((e) => e.entryName).sort()).toEqual(["README.txt", "code.js", "design.json", "manifest.json"]);
    expect(JSON.parse(zip.readAsText("manifest.json"))).toMatchObject({ main: "code.js", api: "1.0.0" });
  });

  it("carries the design briefs and the linked Figma file into the plugin data", () => {
    const zip = new AdmZip(f.body);
    const data = JSON.parse(zip.readAsText("design.json"));
    expect(data.basis).toBe("FSD v2");
    expect(data.figmaFile).toBe("https://www.figma.com/file/abc");
    expect(data.screens[0]).toMatchObject({ scrId: "SCR-001", title: "Reset with OTP" });
    expect(zip.readAsText("code.js")).toContain("Reset with OTP");
    expect(zip.readAsText("README.txt")).toContain("Import plugin from manifest");
  });

  it("writes a plugin that says so when the design has no screens yet", () => {
    const empty = figmaDesignPackage({ projectName: "Demo", projectCode: "DEMO", version: 1, status: "DRAFT", content: draftDesign({ screens: [] }, 1, "NONE") });
    expect(new AdmZip(empty.body).readAsText("code.js")).toContain("No screens yet");
  });

  it("ships plugin code that parses as JavaScript", () => {
    const code = new AdmZip(f.body).readAsText("code.js");
    expect(() => new Function(code)).not.toThrow();
  });
});