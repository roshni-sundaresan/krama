// Pure helpers that split large drafting work into smaller model calls and merge the answers. Used inside the
// workflow sandbox, so no Node APIs. Smaller calls never hit a model's output limit and run in parallel.
import type { DocumentContent, ExtractedRequirement } from "@krama/shared";
import type { SourceInput } from "../types.js";

/** The 20 BRD sections, written in four groups of five (BA blueprint order). */
export const BRD_SECTION_GROUPS: string[][] = [
  ["Document control", "Business context and goals", "Scope", "Stakeholders", "Actors and tenancy"],
  ["Current and future process", "User journeys", "Business requirements", "Functional requirements", "Business rules"],
  ["Entity lifecycles", "Non-functional requirements", "Governance and compliance", "Constraints", "Data, reporting and migration"],
  ["Integrations", "Assumptions, dependencies and risks", "Open questions", "Glossary", "Exceptions granted"],
];

/** Characters of source text per extraction call (about 15K tokens); keeps each answer well inside output limits. */
export const EXTRACT_CHUNK_CHARS = 60_000;
/** Functional requirements per FSD call. */
export const FSD_BATCH = 10;

/**
 * Splits the intake pack into extraction batches: small documents are grouped, a large one is cut at paragraph
 * breaks. Each piece keeps its source id, so citations still point at the right document.
 */
export function chunkSources(sources: SourceInput[], max = EXTRACT_CHUNK_CHARS): SourceInput[][] {
  const pieces: SourceInput[] = [];
  for (const s of sources) {
    if (s.text.length <= max) {
      pieces.push(s);
      continue;
    }
    const paras = s.text.split(/\n{2,}/);
    let cur = "";
    let part = 1;
    for (const p of paras) {
      if (cur && cur.length + p.length + 2 > max) {
        pieces.push({ ...s, title: `${s.title} (part ${part++})`, text: cur });
        cur = "";
      }
      // A single paragraph longer than the limit is cut hard.
      for (let i = 0; i < p.length; i += max) {
        const slice = p.slice(i, i + max);
        if (cur && cur.length + slice.length + 2 > max) {
          pieces.push({ ...s, title: `${s.title} (part ${part++})`, text: cur });
          cur = "";
        }
        cur = cur ? `${cur}\n\n${slice}` : slice;
      }
    }
    if (cur) pieces.push({ ...s, title: part > 1 ? `${s.title} (part ${part})` : s.title, text: cur });
  }
  const batches: SourceInput[][] = [];
  let batch: SourceInput[] = [];
  let size = 0;
  for (const p of pieces) {
    if (batch.length && size + p.text.length > max) {
      batches.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(p);
    size += p.text.length;
  }
  if (batch.length) batches.push(batch);
  return batches.length ? batches : [[]];
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const PREFIX: Record<ExtractedRequirement["type"], string> = { FUNCTIONAL: "FR", NON_FUNCTIONAL: "NFR", CONSTRAINT: "CON" };

/** Merges requirements from several extraction calls: drops duplicates and renumbers FR / NFR / CON codes. */
export function mergeRequirements(parts: ExtractedRequirement[][]): ExtractedRequirement[] {
  const seen = new Set<string>();
  const counters: Record<string, number> = { FUNCTIONAL: 0, NON_FUNCTIONAL: 0, CONSTRAINT: 0 };
  const out: ExtractedRequirement[] = [];
  for (const r of parts.flat()) {
    const key = norm(r.description || r.title);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const n = ++counters[r.type]!;
    out.push({ ...r, code: `${PREFIX[r.type]}-${String(n).padStart(3, "0")}` });
  }
  return out;
}

/** Puts the BRD back together from the section groups, in blueprint order; a group's extra sections are ignored. */
export function mergeBrd(parts: DocumentContent[], groups: string[][] = BRD_SECTION_GROUPS): DocumentContent {
  const sections: DocumentContent["sections"] = [];
  groups.forEach((group, i) => {
    const got = parts[i]?.sections ?? [];
    for (const heading of group) {
      const s = got.find((x) => norm(x.heading).includes(norm(heading)) || norm(heading).includes(norm(x.heading)));
      sections.push(s ? { ...s, heading } : { heading, statements: [] });
    }
  });
  return { title: parts.find((p) => p?.title)?.title ?? "BRD", sections };
}

type Raw = Record<string, unknown>;
const list = (v: unknown): Raw[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as Raw[]) : []);

/**
 * Merges FSD answers written for batches of functional requirements. Ids are made unique per batch first
 * (FN-001 in batch 2 becomes B2-FN-001, and screens and fields follow); the API then renumbers them.
 */
export function mergeFsd(parts: (Raw | null)[]): Raw | null {
  const good = parts.filter((p): p is Raw => !!p && typeof p === "object");
  if (!good.length) return null;
  if (good.length === 1) return good[0]!;
  const out: Raw = { title: good[0]!.title, overview: good[0]!.overview, functions: [], screens: [], validations: [], integrations: [], nonFunctional: [], openQuestions: [] };
  const seenInt = new Set<string>();
  const seenNfr = new Set<string>();
  const seenQ = new Set<string>();
  good.forEach((p, b) => {
    const tag = (id: unknown) => (typeof id === "string" && id ? `B${b + 1}-${id}` : id);
    (out.functions as Raw[]).push(...list(p.functions).map((f) => ({ ...f, id: tag(f.id) })));
    (out.validations as Raw[]).push(...list(p.validations).map((v) => ({ ...v, id: tag(v.id) })));
    (out.screens as Raw[]).push(
      ...list(p.screens).map((s) => ({
        ...s,
        functionIds: Array.isArray(s.functionIds) ? s.functionIds.map(tag) : [],
        fields: list(s.fields).map((f) => ({ ...f, validationId: tag(f.validationId) })),
      })),
    );
    for (const i of list(p.integrations)) {
      const k = norm(String(i.system ?? ""));
      if (k && !seenInt.has(k)) {
        seenInt.add(k);
        (out.integrations as Raw[]).push(i);
      }
    }
    for (const n of list(p.nonFunctional)) {
      const k = String(n.nfrId ?? "") || norm(String(n.behaviour ?? ""));
      if (k && !seenNfr.has(k)) {
        seenNfr.add(k);
        (out.nonFunctional as Raw[]).push(n);
      }
    }
    for (const q of Array.isArray(p.openQuestions) ? p.openQuestions : []) {
      const k = norm(String(q));
      if (k && !seenQ.has(k)) {
        seenQ.add(k);
        (out.openQuestions as unknown[]).push(q);
      }
    }
  });
  return out;
}

/**
 * Applies a guardrail fix to the requirement list: a returned requirement with an existing code replaces it, a new
 * one is added with the next free FR / NFR / CON code. Requirements the fix did not return stay as they were.
 */
export function applyRequirementFix(current: ExtractedRequirement[], fixed: ExtractedRequirement[]): ExtractedRequirement[] {
  const byCode = new Map(current.map((r) => [r.code, r]));
  const next: Record<string, number> = { FUNCTIONAL: 0, NON_FUNCTIONAL: 0, CONSTRAINT: 0 };
  for (const r of current) {
    const n = Number(/-(\d+)$/.exec(r.code)?.[1] ?? 0);
    if (n > next[r.type]!) next[r.type] = n;
  }
  const added: ExtractedRequirement[] = [];
  const seen = new Set(current.map((r) => norm(r.description || r.title)));
  for (const r of fixed) {
    const old = byCode.get(r.code);
    if (old && old.type === r.type) {
      byCode.set(r.code, { ...r, code: old.code });
      continue;
    }
    const key = norm(r.description || r.title);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    added.push({ ...r, code: `${PREFIX[r.type]}-${String(++next[r.type]!).padStart(3, "0")}` });
  }
  return [...current.map((r) => byCode.get(r.code)!), ...added];
}

/**
 * Replaces (or adds) only the given sections of a BRD with newly written ones, keeping every other section as it was,
 * in blueprint order. Used when a guardrail fix rewrites a few sections instead of the whole document.
 */
export function replaceSections(previous: DocumentContent, written: DocumentContent[], headings: string[]): DocumentContent {
  const find = (sections: DocumentContent["sections"], heading: string) =>
    sections.find((x) => norm(x.heading).includes(norm(heading)) || norm(heading).includes(norm(x.heading)));
  const fresh = written.flatMap((d) => d?.sections ?? []);
  const sections = BRD_SECTION_GROUPS.flat().map((heading) => {
    const rewritten = headings.some((h) => norm(h) === norm(heading)) ? find(fresh, heading) : undefined;
    const kept = find(previous.sections, heading);
    return rewritten ? { ...rewritten, heading } : kept ? { ...kept, heading } : { heading, statements: [] };
  });
  return { title: previous.title || "BRD", sections };
}
