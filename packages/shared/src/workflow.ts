// Workflow gates. The UI/UX track runs in parallel with the requirements work; development and everything
// after it waits for the requirements documents to be approved (UI/UX finalisation, section 4 of the FSD).
import { isBrandLight, type ProjectType } from "./brand.js";

/** A document status that counts as approved for a downstream gate. Client sign-off is stronger than approval. */
export const isApprovedStatus = (status: string | null | undefined) => status === "APPROVED" || status === "CLIENT_SIGNED_OFF";

/** Readable status for gate messages. */
export const GATE_STATUS_TEXT: Record<string, string> = {
  DRAFTING: "being drafted",
  DRAFT: "draft",
  IN_REVIEW: "in review",
  CHANGES_REQUESTED: "changes requested",
  APPROVED: "approved",
  CLIENT_SIGNED_OFF: "signed off",
  SUPERSEDED: "superseded",
};
export const gateStatusText = (status: string | null | undefined) => (status ? GATE_STATUS_TEXT[status] ?? status.toLowerCase().replace(/_/g, " ") : "not written");

export interface GateDocument {
  type: "BRD" | "FSD" | "BRAND_BRIEF";
  label: string;
  /** Page the document is edited on. */
  page: "brd" | "fsd" | "brand-brief";
}

/**
 * Documents that must be approved before development starts, by project type and flow:
 * - full flow: the BRD and the FSD;
 * - brand refresh (light flow): the brand brief, which replaces the BRD;
 * - UI/UX-only, testing-only and development-only projects have no requirements document of their own.
 */
export function developmentDocuments(p: { projectType?: string | null; brandFlow?: string | null }): GateDocument[] {
  const type = (p.projectType ?? "STANDARD") as ProjectType;
  if (type === "UIUX_ONLY" || type === "TESTING_ONLY" || type === "DEVELOPMENT_ONLY") return [];
  if (isBrandLight(p)) return [{ type: "BRAND_BRIEF", label: "Brand brief", page: "brand-brief" }];
  return [
    { type: "BRD", label: "BRD", page: "brd" },
    { type: "FSD", label: "FSD", page: "fsd" },
  ];
}

export interface GateDocumentState extends GateDocument {
  version: number | null;
  status: string | null;
  approved: boolean;
}

export interface DevelopmentGate {
  ready: boolean;
  documents: GateDocumentState[];
  /** One line per document that still holds development back, for notices and errors. */
  missing: string[];
}

/**
 * Development opens only once every in-scope requirements document is approved (BA Lead approval, or client
 * sign-off where it has been recorded). The latest version of each document is the one that counts.
 */
export function developmentGate(
  p: { projectType?: string | null; brandFlow?: string | null },
  documents: { type: string; version: number; status: string }[],
): DevelopmentGate {
  const states: GateDocumentState[] = developmentDocuments(p).map((need) => {
    const latest = documents
      .filter((d) => d.type === need.type && d.status !== "SUPERSEDED")
      .reduce<{ type: string; version: number; status: string } | undefined>((a, b) => (!a || b.version > a.version ? b : a), undefined);
    return { ...need, version: latest?.version ?? null, status: latest?.status ?? null, approved: isApprovedStatus(latest?.status) };
  });
  const missing = states.filter((d) => !d.approved).map((d) => (d.version === null ? `${d.label} is not written yet` : `${d.label} v${d.version} is ${gateStatusText(d.status)}`));
  return { ready: states.every((d) => d.approved), documents: states, missing };
}

/** Short phrase for a pipeline step or notice: "BRD and FSD". */
export const gateDocumentNames = (g: DevelopmentGate) => g.documents.map((d) => d.label).join(" and ");