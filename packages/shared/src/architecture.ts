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
  if (!options.length) return null;
  const idx = Number(r.recommended);
  return { generatedAt: new Date().toISOString(), ...meta, summary: s(r.summary, 1500), recommended: Number.isInteger(idx) && idx >= 0 && idx < options.length ? idx : 0, options };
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
