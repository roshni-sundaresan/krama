// Tech Architect workspace: the inputs the architect captures, Krama's stack recommendation and the end-to-end architecture.
// All of it is stored per project and normalised here, so whatever the model returns is safe to show.

/** Input pages (tabs) the architect fills in, one block per topic. They are sent to the model with the BRD, FSD and designs. */
export const ARCH_INPUT_FIELDS: { key: string; label: string; hint: string }[] = [
  { key: "scale", label: "Users, load and growth", hint: "e.g. 50k monthly users, peak 500 requests a second at month-end, 3x growth in two years" },
  { key: "hosting", label: "Hosting and cloud", hint: "e.g. Azure India regions only, client's own Kubernetes, on-premises VMs" },
  { key: "existing", label: "Existing systems and integrations", hint: "e.g. Finacle core banking over SOAP, existing Sitefinity site, client SSO on Entra ID" },
  { key: "team", label: "Team skills and preferred technology", hint: "e.g. the team knows .NET and React; prefer PostgreSQL" },
  { key: "avoid", label: "Technology to avoid", hint: "e.g. no Oracle licences, no technology the client's security team has not approved" },
  { key: "nfr", label: "Performance, availability and security needs", hint: "e.g. 99.9% uptime, page loads under 2 s, PII encrypted at rest" },
  { key: "compliance", label: "Compliance, data residency and audit", hint: "e.g. RBI data localisation, audit trail kept 8 years" },
  { key: "budget", label: "Budget and timeline", hint: "e.g. go-live in 5 months, run cost under 2 lakh a month" },
  { key: "notes", label: "Other notes", hint: "Anything else. Notes you give in the Krama chat are added here." },
];
export type ArchInputs = Record<string, string>;

/** Development areas the Tech Architect picks from before Krama recommends technology for each. */
export const DEV_AREAS: { key: string; label: string; examples: string }[] = [
  { key: "backend", label: "Backend development", examples: ".NET Core, Java Spring Boot, Node.js" },
  { key: "frontend", label: "Frontend development", examples: "React.js, Next.js, Angular" },
  { key: "mobile", label: "Mobile application development", examples: "Flutter, React Native, native iOS and Android" },
  { key: "cms", label: "CMS development", examples: "Sitefinity, headless CMS" },
  { key: "database", label: "Database", examples: "PostgreSQL, Microsoft SQL Server, MySQL" },
  { key: "cloud", label: "Cloud and infrastructure", examples: "Azure, AWS, GCP" },
  { key: "api", label: "API and integration", examples: "REST APIs, GraphQL" },
];

/** One technology option for one development area. */
export interface AreaOption { name: string; fit: "BEST" | "GOOD" | "POSSIBLE"; why: string; tradeoffs: string; risks: string }
export interface AreaRecommendation { area: string; label: string; summary: string; recommended: string[]; options: AreaOption[] }

/** What the architect chose: the areas, the technologies in each (AI-recommended or their own) and whether it is final. */
export interface StackPick { name: string; source: "AI" | "CUSTOM"; note?: string }
export interface StackSelection {
  areas: string[];
  customAreas: { key: string; label: string }[];
  picks: Record<string, StackPick[]>;
  finalisedAt?: string | null;
  finalisedBy?: string | null;
}

export interface StackOption {
  name: string;
  /** The nearest stack in Krama's catalogue: the guardrails pack is built for it. */
  catalogueKey: string;
  /** What differs from that catalogue stack (extra services, a different database, and so on). */
  adjustments: string;
  layers: Record<string, string>;
  fit: "BEST" | "GOOD" | "POSSIBLE";
  why: string;
  tradeoffs: string;
  risks: string;
  costNote: string;
}
export interface StackRecommendation {
  generatedAt: string;
  provider: string;
  model: string;
  summary: string;
  /** Index into options of the one Krama advises. */
  recommended: number;
  options: StackOption[];
  /** Per development area options, when the architect selected areas first. */
  areas?: AreaRecommendation[];
  basis: { brd: number | null; fsd: number | null; designScreens: number };
}

export interface ArchComponent { id: string; name: string; tech: string; responsibility: string }
export interface ArchLayer { name: string; components: ArchComponent[] }
export interface ArchEdge { from: string; to: string; label?: string }
export interface Architecture {
  generatedAt: string;
  provider: string;
  model: string;
  stackKey: string | null;
  summary: string;
  layers: ArchLayer[];
  edges: ArchEdge[];
  flows: { name: string; steps: string[] }[];
  dataStores: { name: string; tech: string; holds: string }[];
  integrations: { name: string; kind: string; fallback: string }[];
  security: string[];
  deployment: string[];
  nonFunctional: string[];
  risks: string[];
  basis: { brd: number | null; fsd: number | null; designScreens: number };
}

const s = (v: unknown, max = 600) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const list = (v: unknown, max = 40, len = 400) => (Array.isArray(v) ? v.map((x) => s(x, len)).filter(Boolean).slice(0, max) : []);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

type Meta = { provider: string; model: string; basis: StackRecommendation["basis"] };

export function normaliseStackRecommendation(raw: unknown, catalogueKeys: string[], meta: Meta): StackRecommendation | null {
  const r = rec(raw);
  const options: StackOption[] = arr(r.options).slice(0, 5).map((o) => {
    const x = rec(o);
    const layers: Record<string, string> = {};
    for (const [k, v] of Object.entries(rec(x.layers)).slice(0, 12)) if (s(v, 200)) layers[s(k, 40)] = s(v, 200);
    const key = s(x.catalogueKey, 60);
    const fit = ["BEST", "GOOD", "POSSIBLE"].includes(s(x.fit)) ? (s(x.fit) as StackOption["fit"]) : "GOOD";
    return { name: s(x.name, 120), catalogueKey: catalogueKeys.includes(key) ? key : (catalogueKeys[0] ?? ""), adjustments: s(x.adjustments, 800), layers, fit, why: s(x.why, 1500), tradeoffs: s(x.tradeoffs, 1000), risks: s(x.risks, 800), costNote: s(x.costNote, 500) };
  }).filter((o) => o.name && o.catalogueKey);
  const areas: AreaRecommendation[] = arr(r.areaOptions).slice(0, 14).map((a) => {
    const x = rec(a);
    const opts: AreaOption[] = arr(x.options).slice(0, 8).map((o) => {
      const y = rec(o);
      const fit = ["BEST", "GOOD", "POSSIBLE"].includes(s(y.fit)) ? (s(y.fit) as AreaOption["fit"]) : "GOOD";
      return { name: s(y.name, 120), fit, why: s(y.why, 1200), tradeoffs: s(y.tradeoffs, 800), risks: s(y.risks, 800) };
    }).filter((o) => o.name);
    const names = opts.map((o) => o.name);
    return { area: s(x.area, 60), label: s(x.label, 100), summary: s(x.summary, 800), recommended: list(x.recommended, 4, 120).filter((n) => names.includes(n)), options: opts };
  }).filter((a) => a.area && a.options.length);
  if (!options.length && !areas.length) return null;
  const idx = Number(r.recommended);
  return { generatedAt: new Date().toISOString(), ...meta, summary: s(r.summary, 1500), recommended: Number.isInteger(idx) && idx >= 0 && idx < options.length ? idx : 0, options, ...(areas.length ? { areas } : {}) };
}

export function normaliseArchitecture(raw: unknown, stackKey: string | null, meta: Meta): Architecture | null {
  const r = rec(raw);
  const seen = new Set<string>();
  const layers: ArchLayer[] = arr(r.layers).slice(0, 10).map((l, li) => {
    const x = rec(l);
    const components: ArchComponent[] = arr(x.components).slice(0, 12).map((c, ci) => {
      const y = rec(c);
      let id = s(y.id, 40).replace(/[^A-Za-z0-9_-]/g, "") || `c${li + 1}-${ci + 1}`;
      while (seen.has(id)) id += "x";
      seen.add(id);
      return { id, name: s(y.name, 100), tech: s(y.tech, 120), responsibility: s(y.responsibility, 400) };
    }).filter((c) => c.name);
    return { name: s(x.name, 80), components };
  }).filter((l) => l.name && l.components.length);
  if (!layers.length) return null;
  const edges: ArchEdge[] = arr(r.edges).slice(0, 80).map((e) => { const x = rec(e); return { from: s(x.from, 40), to: s(x.to, 40), ...(s(x.label, 60) ? { label: s(x.label, 60) } : {}) }; }).filter((e) => seen.has(e.from) && seen.has(e.to) && e.from !== e.to);
  return {
    generatedAt: new Date().toISOString(), ...meta, stackKey, summary: s(r.summary, 2000), layers, edges,
    flows: arr(r.flows).slice(0, 12).map((f) => { const x = rec(f); return { name: s(x.name, 120), steps: list(x.steps, 20, 300) }; }).filter((f) => f.name && f.steps.length),
    dataStores: arr(r.dataStores).slice(0, 12).map((d) => { const x = rec(d); return { name: s(x.name, 100), tech: s(x.tech, 100), holds: s(x.holds, 300) }; }).filter((d) => d.name),
    integrations: arr(r.integrations).slice(0, 20).map((d) => { const x = rec(d); return { name: s(x.name, 100), kind: s(x.kind, 80), fallback: s(x.fallback, 300) }; }).filter((d) => d.name),
    security: list(r.security), deployment: list(r.deployment), nonFunctional: list(r.nonFunctional), risks: list(r.risks),
  };
}

/** The labels of the selected areas, built-in ones first. */
export function selectedAreas(sel: Pick<StackSelection, "areas" | "customAreas">): { key: string; label: string }[] {
  return [
    ...DEV_AREAS.filter((a) => sel.areas.includes(a.key)).map((a) => ({ key: a.key, label: a.label })),
    ...sel.customAreas.map((a) => ({ key: a.key, label: a.label })),
  ];
}

/** The proposed stack as one line per area, for the page, the model and the generated code. */
export function consolidateStack(sel: StackSelection): { key: string; label: string; technologies: string[] }[] {
  return selectedAreas(sel).map((a) => ({ ...a, technologies: (sel.picks[a.key] ?? []).map((p) => p.name) }));
}

/** Cleans a selection coming from the page: known areas only, trimmed names, no duplicates. */
export function normaliseSelection(raw: unknown, previous?: StackSelection | null): StackSelection {
  const r = rec(raw);
  const customAreas = arr(r.customAreas).slice(0, 6).map((c, i) => {
    const x = rec(c);
    const label = s(x.label, 80);
    return { key: s(x.key, 40).replace(/[^a-z0-9_-]/gi, "") || `custom-${i + 1}`, label };
  }).filter((c) => c.label);
  const known = new Set([...DEV_AREAS.map((a) => a.key), ...customAreas.map((c) => c.key)]);
  const areas = [...new Set(list(r.areas, 20, 40).filter((k) => DEV_AREAS.some((a) => a.key === k)))];
  const active = new Set([...areas, ...customAreas.map((c) => c.key)]);
  const picks: Record<string, StackPick[]> = {};
  for (const [k, v] of Object.entries(rec(r.picks))) {
    if (!known.has(k) || !active.has(k)) continue;
    const seen = new Set<string>();
    picks[k] = arr(v).slice(0, 8).map((p) => {
      const x = rec(p);
      return { name: s(x.name, 120), source: s(x.source) === "CUSTOM" ? ("CUSTOM" as const) : ("AI" as const), ...(s(x.note, 400) ? { note: s(x.note, 400) } : {}) };
    }).filter((p) => p.name && !seen.has(p.name.toLowerCase()) && (seen.add(p.name.toLowerCase()), true));
  }
  return { areas, customAreas, picks, finalisedAt: previous?.finalisedAt ?? null, finalisedBy: previous?.finalisedBy ?? null };
}
