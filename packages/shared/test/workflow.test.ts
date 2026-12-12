import { describe, expect, it } from "vitest";
import { developmentDocuments, developmentGate, gateDocumentNames, isApprovedStatus } from "../src/workflow.js";

const docs = (...d: [string, number, string][]) => d.map(([type, version, status]) => ({ type, version, status }));

describe("developmentDocuments", () => {
  it("needs the BRD and FSD for the full flow", () => {
    expect(developmentDocuments({ projectType: "STANDARD" }).map((d) => d.type)).toEqual(["BRD", "FSD"]);
    expect(developmentDocuments({ projectType: "BRAND_REFRESH", brandFlow: "FULL" }).map((d) => d.type)).toEqual(["BRD", "FSD"]);
  });
  it("needs the brand brief for a light brand refresh", () => {
    expect(developmentDocuments({ projectType: "BRAND_REFRESH", brandFlow: "LIGHT" }).map((d) => d.type)).toEqual(["BRAND_BRIEF"]);
  });
  it("needs no requirements document for the focused project types", () => {
    for (const projectType of ["UIUX_ONLY", "TESTING_ONLY", "DEVELOPMENT_ONLY"]) {
      expect(developmentDocuments({ projectType })).toEqual([]);
      expect(developmentGate({ projectType }, []).ready).toBe(true);
    }
  });
});

describe("developmentGate", () => {
  it("stays shut until both the BRD and the FSD are approved", () => {
    expect(developmentGate({ projectType: "STANDARD" }, docs(["BRD", 2, "APPROVED"], ["FSD", 1, "IN_REVIEW"]))).toMatchObject({ ready: false, missing: ["FSD v1 is in review"] });
    expect(developmentGate({ projectType: "STANDARD" }, docs(["BRD", 2, "APPROVED"]))).toMatchObject({ ready: false, missing: ["FSD is not written yet"] });
  });
  it("opens once both are approved, client sign-off counting as approved", () => {
    expect(developmentGate({ projectType: "STANDARD" }, docs(["BRD", 2, "CLIENT_SIGNED_OFF"], ["FSD", 1, "APPROVED"]))).toMatchObject({ ready: true, missing: [] });
    expect(isApprovedStatus("CLIENT_SIGNED_OFF")).toBe(true);
    expect(isApprovedStatus("IN_REVIEW")).toBe(false);
  });
  it("judges the latest version, ignoring superseded ones", () => {
    const g = developmentGate({ projectType: "STANDARD" }, docs(["BRD", 1, "APPROVED"], ["BRD", 2, "CHANGES_REQUESTED"], ["FSD", 1, "APPROVED"], ["FSD", 2, "SUPERSEDED"]));
    expect(g.documents.find((d) => d.type === "BRD")).toMatchObject({ version: 2, status: "CHANGES_REQUESTED", approved: false });
    expect(g.documents.find((d) => d.type === "FSD")).toMatchObject({ version: 1, approved: true });
    expect(g.ready).toBe(false);
  });
  it("blocks again when a newer draft of a signed-off document exists", () => {
    const g = developmentGate({ projectType: "STANDARD" }, docs(["BRD", 1, "APPROVED"], ["FSD", 1, "CLIENT_SIGNED_OFF"], ["FSD", 2, "DRAFT"]));
    expect(g.ready).toBe(false);
    expect(g.missing).toEqual(["FSD v2 is draft"]);
  });
  it("names the gate in one phrase", () => {
    const g = developmentGate({ projectType: "STANDARD" }, []);
    expect(gateDocumentNames(g)).toBe("BRD and FSD");
    expect(gateDocumentNames(developmentGate({ projectType: "BRAND_REFRESH", brandFlow: "LIGHT" }, []))).toBe("Brand brief");
  });
});