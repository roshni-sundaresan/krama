import Link from "next/link";
import { Fragment } from "react";
import { ARCH_INPUT_FIELDS, consolidateStack, DEV_AREAS, selectedAreas, type StackSelection, DOMAINS, DOMAIN_LABELS, ENTITY_LABELS, ENTITY_TYPES, VERTICAL_LABELS, type ArchInputs, type Architecture, type StackRecommendation, type Vertical, hasEntityType } from "@krama/shared";
import { outOfScope } from "@/components/scope";
import { addMember, draftArchitecture, finaliseStack, saveStackAreas, saveStackPicks, packDecision, recommendStack, regeneratePack, saveArchInputs, selectStack } from "@/app/actions";
import { AiRun } from "@/components/ai-run";
import { ArchDiagram } from "@/components/arch-diagram";
import { ARCH_TABS, ArchTabs, type ArchTab } from "@/components/arch-tabs";
import { ChatPanel } from "@/components/chat-panel";
import { CodeTab } from "./code-tab";
import { DownloadMenu, wordPdf } from "@/components/menu";
import { Chip, Empty, Flash, NotFound, PageHead, one, type SP, type Tone } from "@/components/ui";
import { api, load } from "@/lib/api";
import { fmtDate, fmtDay } from "@/lib/format";
import { can, requireUser } from "@/lib/session";
import type { Adr, Pack, PackRule, Person, Project, StackDef } from "@/lib/types";

const PACK_TONE: Record<string, Tone> = { DRAFT: "grey", SUBMITTED: "warn", APPROVED: "ok", REJECTED: "block", SUPERSEDED: "grey", WITHDRAWN: "grey" };
const PACK_LABEL: Record<string, string> = { DRAFT: "Draft", SUBMITTED: "Waiting for approval", APPROVED: "Approved", REJECTED: "Rejected", SUPERSEDED: "Superseded", WITHDRAWN: "Withdrawn" };

interface ArchWorkspace {
  inputs: ArchInputs;
  recommendation: StackRecommendation | null;
  architecture: Architecture | null;
  selection: StackSelection | null;
  stackKey: string | null;
  basis: { brd: number | null; fsd: number | null; designScreens: number };
  engine: { provider: string; providerLabel?: string; model: string | null };
  updatedAt: string | null;
}
const FIT_TONE: Record<string, Tone> = { BEST: "ok", GOOD: "info", POSSIBLE: "grey" };
const basisText = (b: ArchWorkspace["basis"]) => [b.brd ? `BRD v${b.brd}` : null, b.fsd ? `FSD v${b.fsd}` : null, b.designScreens ? `${b.designScreens} design screens` : null].filter(Boolean).join(", ") || "no documents yet";

function counts(rules: PackRule[]) {
  const n = (l: string) => rules.filter((r) => r.level === l).length;
  return `Non-waivable ${n("NON_WAIVABLE")} · Block ${n("BLOCK")} · Warn ${n("WARN")}`;
}

export default async function StackPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const blocked = await outOfScope(id, "stack");
  if (blocked) return blocked;
  const user = await requireUser();
  const p = await load<Project>(`/projects/${id}`);
  if (!p) return <NotFound />;
  const architect = can(user, "stack.select");
  const [stacks, packsRes, brd, people, ws] = await Promise.all([
    api<StackDef[]>("/stacks"),
    api<{ packs: Pack[]; decisions: Adr[] }>(`/projects/${id}/packs`),
    api<{ document: { status: string } | null }>(`/projects/${id}/brd`),
    can(user, "project.assign") ? api<Person[]>("/people") : Promise.resolve([] as Person[]),
    load<ArchWorkspace>(`/projects/${id}/architecture`),
  ]);
  const brdApproved = (p as { stackOpen?: boolean }).stackOpen ?? (brd.document && ["APPROVED", "CLIENT_SIGNED_OFF"].includes(brd.document.status));
  const sp = await searchParams;
  const tabParam = one(sp.tab);
  const tab: ArchTab = ARCH_TABS.some((t) => t.key === tabParam) ? (tabParam as ArchTab) : "areas";
  const rec = ws?.recommendation ?? null;
  const opt = rec && /^\d+$/.test(one(sp.opt) ?? "") ? rec.options[Number(one(sp.opt))] : undefined;
  const base = `/projects/${id}/stack`;
  const pick = one(sp.stack) ?? opt?.catalogueKey ?? p.stackKey ?? stacks.find((s) => s.platforms.some((x) => p.platforms.includes(x)))?.key ?? stacks[0]!.key;
  const domain = one(sp.domain) ?? p.domain;
  const entity = one(sp.entityType) ?? p.entityType ?? "";
  const preview = architect && brdApproved
    ? await api<{ rules: PackRule[]; regulations: { id: string; name: string; version: string }[]; checklist: StackDef["checklist"] }>(
        `/projects/${id}/packs/preview?stackKey=${pick}&domain=${domain}${hasEntityType(domain) && entity ? `&entityType=${entity}` : ""}`,
      ).catch(() => null)
    : null;
  const current = packsRes.packs.find((pk) => pk.status !== "SUPERSEDED") ?? packsRes.packs[0];
  const verticals = current ? ([...new Set(current.content.rules.map((r) => r.vertical))] as Vertical[]) : [];
  const memberIds = new Set(p.members.map((m) => m.userId));
  const assignable = people.filter((u) => !memberIds.has(u.id));
  const stackName = stacks.find((s) => s.key === p.stackKey)?.name;

  const stackName2 = (key: string | null | undefined) => stacks.find((x) => x.key === key)?.name ?? key ?? "";
  const aiNote = ws && ws.engine.provider === "rules" ? <span className="tiny muted">Krama&apos;s advice needs a model key (Profile → AI keys). You can still choose the stack and write the inputs yourself.</span> : null;

  const recPanel = architect && ws && (
    <section className="card col" style={{ gap: 12 }}>
      <div className="between" style={{ flexWrap: "wrap", gap: 8 }}>
        <h2>Krama&apos;s stack advice</h2>
        <span className="tiny muted">Reads {basisText(ws.basis)} and your Inputs</span>
      </div>
      <p className="small muted" style={{ margin: 0 }}>Optional. Ask Krama for options, or ignore this and choose the stack yourself below. Advice uses your own AI tokens, and you confirm before anything is spent. You can also ask in the Krama chat on this page.</p>
      <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <AiRun projectId={id} task="architecture" label={rec ? "Ask Krama again" : "Recommend a stack"} action={recommendStack.bind(null, id)} back={`${base}?tab=stack`} searchParams={searchParams} dialogKey="rec" primary={!rec} feedback={{ label: "What should Krama consider? (optional)", placeholder: "e.g. reuse the client's .NET team, keep the run cost low, must run on Azure India" }} />
        {aiNote}
      </div>
      {rec && (
        <div className="col" style={{ gap: 10 }}>
          <p style={{ margin: 0 }}>{rec.summary}</p>
          <div className="grid3">
            {rec.options.map((o, i) => (
              <div key={`${o.name}-${i}`} className="stmt" style={{ borderColor: i === rec.recommended ? "var(--blue)" : undefined }}>
                <span className="row" style={{ gap: 6, flexWrap: "wrap" }}><b>{o.name}</b><Chip tone={FIT_TONE[o.fit]}>{i === rec.recommended ? "Krama's pick" : o.fit.toLowerCase()}</Chip></span>
                <span className="tiny">{Object.entries(o.layers).map(([k, v]) => `${k}: ${v}`).join(" · ")}</span>
                <span className="tiny muted">Nearest catalogue stack: {stackName2(o.catalogueKey)}{o.adjustments ? `; adjusted: ${o.adjustments}` : ""}</span>
                <span className="small">{o.why}</span>
                <details className="small"><summary style={{ cursor: "pointer" }}>Trade-offs, risks and cost</summary>
                  <p style={{ margin: "6px 0 0" }}><b>Trade-offs:</b> {o.tradeoffs}</p>
                  <p style={{ margin: "6px 0 0" }}><b>Risks:</b> {o.risks}</p>
                  <p style={{ margin: "6px 0 0" }}><b>Cost:</b> {o.costNote}</p>
                </details>
                {brdApproved ? <Link className="btn sm" href={`${base}?tab=stack&opt=${i}#choose-stack`}>Use this option</Link> : <span className="tiny muted">Selecting opens when the BRD is approved.</span>}
              </div>
            ))}
          </div>
          <span className="tiny muted">Advice from {rec.model || rec.provider} on {fmtDay(rec.generatedAt)}, based on {basisText(rec.basis)}. It is advice only: the choice is yours.</span>
        </div>
      )}
    </section>
  );


  const sel = ws?.selection ?? null;
  const areaList = sel ? selectedAreas(sel) : [];
  const finalised = !!sel?.finalisedAt;
  const missing = areaList.filter((a) => !(sel?.picks[a.key] ?? []).length);
  const stepParam = Number(one(sp.step));
  const step = [1, 2, 3, 4].includes(stepParam) ? stepParam : !architect ? 4 : !sel || !areaList.length ? 1 : finalised ? 4 : rec?.areas?.length || Object.values(sel.picks).some((a) => (a as unknown[]).length) ? 3 : 2;
  const STEPS = ["Areas", "Krama's options", "Choose technologies", "Proposed stack"];
  const areasView = ws && (
    <>
      {finalised && <div className="notice ok small">Stack finalised by <b>{sel!.finalisedBy}</b> on {fmtDay(sel!.finalisedAt!)}. Changing a choice reopens it.</div>}
      <nav className="ptabs" aria-label="Steps">
        {STEPS.map((label, i) => (
          <Link key={label} className={`ptab${step === i + 1 ? " on" : ""}`} aria-current={step === i + 1 ? "step" : undefined} href={`${base}?tab=areas&step=${i + 1}`} scroll={false}>
            {i + 1}. {label}
            {i === 0 && areaList.length > 0 && <Chip tone="ok">{areaList.length}</Chip>}
            {i === 2 && areaList.length > 0 && (missing.length ? <Chip tone="warn">{areaList.length - missing.length}/{areaList.length}</Chip> : <Chip tone="ok">done</Chip>)}
            {i === 3 && finalised && <Chip tone="ok">final</Chip>}
          </Link>
        ))}
      </nav>
      {step === 1 && (architect ? (
        <form action={saveStackAreas.bind(null, id)} className="card col" style={{ gap: 10 }}>
          <h2 style={{ margin: 0 }}>1. Development areas</h2>
          <p className="small muted" style={{ margin: 0 }}>Tick every area this project needs. Krama recommends technology for each of them from the latest BRD, FSD and designs.</p>
          <div className="grid2">
            {DEV_AREAS.map((a) => (
              <label key={a.key} className="row small" style={{ gap: 8, alignItems: "flex-start" }}>
                <input type="checkbox" name="area" value={a.key} defaultChecked={sel?.areas.includes(a.key)} />
                <span><b>{a.label}</b><br /><span className="tiny muted">e.g. {a.examples}</span></span>
              </label>
            ))}
            {(sel?.customAreas ?? []).map((c) => (
              <label key={c.key} className="row small" style={{ gap: 8, alignItems: "flex-start" }}>
                <input type="checkbox" name="customKeep" value={c.key} defaultChecked />
                <span><b>{c.label}</b><br /><span className="tiny muted">your own area</span></span>
              </label>
            ))}
          </div>
          <label className="f">Any other development area (separate several with commas)
            <input name="customArea" className="input" placeholder="e.g. Data analytics, Search, DevOps" />
          </label>
          <div className="row"><button className="btn primary">Save areas</button></div>
        </form>
      ) : null)}

      {step === 2 && areaList.length > 0 && architect && (
        <section className="card col" style={{ gap: 10 }}>
          <div className="between" style={{ flexWrap: "wrap", gap: 8 }}>
            <h2 style={{ margin: 0 }}>2. Krama&apos;s options for these areas</h2>
            <span className="tiny muted">Reads {basisText(ws.basis)} and your Inputs</span>
          </div>
          <p className="small muted" style={{ margin: 0 }}>Optional: you can skip this and type your own technologies in step 3. It uses your own AI tokens, and you confirm before anything is spent.</p>
          <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <AiRun projectId={id} task="architecture" label={rec?.areas?.length ? "Ask Krama again" : "Recommend technologies for these areas"} action={recommendStack.bind(null, id)} back={`${base}?tab=areas&step=2`} searchParams={searchParams} dialogKey="rec-areas" primary={!rec?.areas?.length} feedback={{ label: "Anything Krama should consider? (optional)", placeholder: "e.g. the team knows .NET; keep hosting on Azure", required: false }} />
            {aiNote}
          </div>
          {rec?.areas?.length ? <span className="tiny muted">Options from {rec.model || rec.provider} on {fmtDay(rec.generatedAt)}, based on {basisText(rec.basis)}.</span> : null}
        </section>
      )}

      {step === 3 && areaList.length > 0 && architect && (
        <form action={saveStackPicks.bind(null, id)} className="col" style={{ gap: 12 }}>
          <h2 style={{ margin: "4px 0 0" }}>3. Choose the technologies</h2>
          <p className="small muted" style={{ margin: 0 }}>Tick one or more options in each area, and add your own below each list (separate several with commas) when Krama&apos;s options do not cover what you need.</p>
          {areaList.map((a) => {
            const r = rec?.areas?.find((x) => x.area === a.key);
            const picked = sel?.picks[a.key] ?? [];
            const optionNames = new Set((r?.options ?? []).map((o) => o.name));
            const own = picked.filter((x) => !optionNames.has(x.name)).map((x) => x.name).join(", ");
            return (
              <section key={a.key} className="card col" style={{ gap: 8 }}>
                <div className="between" style={{ flexWrap: "wrap", gap: 6 }}>
                  <h3 style={{ margin: 0 }}>{a.label}</h3>
                  {picked.length ? <Chip tone="ok">{picked.map((x) => x.name).join(" + ")}</Chip> : <Chip tone="warn">Nothing chosen yet</Chip>}
                </div>
                {r?.summary && <p className="small muted" style={{ margin: 0 }}>{r.summary}</p>}
                {r?.options.map((o) => (
                  <label key={o.name} className="stmt row" style={{ gap: 10, alignItems: "flex-start", borderColor: r.recommended.includes(o.name) ? "var(--blue)" : undefined }}>
                    <input type="checkbox" name={`pick:${a.key}`} value={o.name} defaultChecked={picked.some((x) => x.name === o.name)} />
                    <span className="col" style={{ gap: 4 }}>
                      <span className="row" style={{ gap: 6, flexWrap: "wrap" }}><b>{o.name}</b><Chip tone={FIT_TONE[o.fit]}>{r.recommended.includes(o.name) ? "Krama's pick" : o.fit.toLowerCase()}</Chip></span>
                      <span className="small">{o.why}</span>
                      <details className="small"><summary style={{ cursor: "pointer" }}>Trade-offs and risks</summary>
                        <p style={{ margin: "6px 0 0" }}><b>Trade-offs:</b> {o.tradeoffs}</p>
                        <p style={{ margin: "6px 0 0" }}><b>Risks:</b> {o.risks}</p>
                      </details>
                    </span>
                  </label>
                ))}
                {!r && <span className="tiny muted">No options from Krama for this area yet. Type your own below, or ask Krama in step 2.</span>}
                <label className="f">Your own technology (optional)
                  <input name={`custom:${a.key}`} className="input" defaultValue={own} placeholder={DEV_AREAS.find((d) => d.key === a.key)?.examples ?? "Name the technology or framework"} />
                </label>
              </section>
            );
          })}
          <div className="row"><button className="btn primary">Save my choices</button></div>
        </form>
      )}

      {step === 4 && sel && areaList.length > 0 && (
        <section className="card col" style={{ gap: 10 }}>
          <div className="between" style={{ flexWrap: "wrap", gap: 8 }}>
            <h2 style={{ margin: 0 }}>4. Proposed technology stack</h2>
            {finalised ? <Chip tone="ok">Finalised</Chip> : <Chip tone="warn">Draft</Chip>}
          </div>
          <table className="t">
            <thead><tr><th>Development area</th><th>Technologies</th></tr></thead>
            <tbody>
              {consolidateStack(sel).map((r) => (
                <tr key={r.key}><td><b>{r.label}</b></td><td>{r.technologies.length ? r.technologies.join(" + ") : <span className="muted">not chosen yet</span>}</td></tr>
              ))}
            </tbody>
          </table>
          {architect && !finalised && (
            <form action={finaliseStack.bind(null, id)} className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <button className="btn primary" disabled={missing.length > 0}>Finalise this stack</button>
              {missing.length > 0 && <span className="tiny muted">Choose a technology for {missing.map((m) => m.label).join(", ")} first (save your choices above).</span>}
            </form>
          )}
          {finalised && <div className="row" style={{ gap: 8 }}><Link className="btn sm" href={`${base}?tab=architecture`}>Next: draft the architecture</Link><Link className="btn sm" href={`${base}?tab=stack#choose-stack`}>Choose the guardrails stack</Link></div>}
          <span className="tiny muted">This stack is sent to Krama when it drafts the architecture and writes the code. For the guardrails pack, also choose the nearest Krama catalogue stack on the Tech stack tab.</span>
        </section>
      )}
      {step === 4 && !(sel && areaList.length > 0) && <section className="card"><Empty>No areas chosen yet. Start with step 1.</Empty></section>}
    </>
  );

  const arch = ws?.architecture ?? null;
  const diagramMode: "simple" | "detailed" = one(sp.view) === "simple" ? "simple" : "detailed";
  const list = (title: string, items: string[]) => items.length > 0 && (
    <section className="card col" style={{ gap: 6 }}><h3 style={{ margin: 0 }}>{title}</h3><ul className="small" style={{ margin: 0, paddingLeft: 18 }}>{items.map((x, i) => <li key={i}>{x}</li>)}</ul></section>
  );
  const archView = (
    <>
      <section className="card col" style={{ gap: 10 }}>
        <div className="between" style={{ flexWrap: "wrap", gap: 8 }}>
          <h2>End-to-end architecture</h2>
          {arch && (
            <DownloadMenu
              label="Download architecture"
              items={(["simple", "detailed"] as const).flatMap((lv) => ([0, 1] as const).flatMap((ex) => (["docx", "pdf"] as const).map((fm) => ({
                label: `${lv === "simple" ? "Simplified" : "Detailed"}${ex ? " with explanation" : ""} (${fm === "docx" ? "Word" : "PDF"})`,
                path: `/projects/${id}/architecture/export?level=${lv}&explain=${ex}&format=${fm}`,
              }))))}
            />
          )}
          {arch && <span className="tiny muted">For {stackName2(arch.stackKey)} · {arch.model || arch.provider} · {fmtDay(arch.generatedAt)} · from {basisText(arch.basis)}</span>}
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          Krama designs it from the chosen stack{p.stackKey ? "" : " (or its recommended option, until you choose one)"}, the BRD, FSD, design screens and your Inputs. {p.existingProduction ? "This is a change to a running system, so the design shows how the new parts fit around what exists. " : ""}Ask for changes any time, here or in the Krama chat.
        </p>
        {architect ? (
          <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <AiRun projectId={id} task="architecture" label={arch ? "Redraw with a change" : "Draft the architecture"} action={draftArchitecture.bind(null, id)} back={`${base}?tab=architecture`} searchParams={searchParams} dialogKey="arch" primary={!arch} feedback={{ label: arch ? "What should change?" : "Anything Krama should include? (optional)", placeholder: "e.g. add a message queue between the loan service and the core banking adapter; show the DR site" }} />
            {aiNote}
          </div>
        ) : <span className="small muted">Only the Tech Architect drafts or changes the architecture.</span>}
      </section>
      {!arch ? (
        <section className="card"><Empty>No architecture yet. {architect ? "Choose the tech stack (or ask Krama to recommend one), then draft the architecture." : "The Tech Architect drafts it."}</Empty></section>
      ) : (
        <>
          <section className="card col" style={{ gap: 10 }}>
            <p style={{ margin: 0 }}>{arch.summary}</p>
            <div className="row" style={{ gap: 6, alignItems: "center", flexWrap: "wrap" }}>
              <b className="small">Diagram:</b>
              <Link className={`btn sm${diagramMode === "simple" ? " primary" : ""}`} href={`${base}?tab=architecture&view=simple`}>Simplified</Link>
              <Link className={`btn sm${diagramMode === "detailed" ? " primary" : ""}`} href={`${base}?tab=architecture&view=detailed`}>Detailed</Link>
            </div>
            <ArchDiagram arch={arch} mode={diagramMode} />
            <span className="tiny muted">{diagramMode === "simple" ? "One box per layer. Switch to Detailed for every component and connection." : "Hover a box for what it does."} Layers run from what the user touches (top) down to data and platform. The downloads include this diagram.</span>
          </section>
          <section className="card col" style={{ gap: 8 }}>
            <h3 style={{ margin: 0 }}>Components</h3>
            <table className="t">
              <thead><tr><th>Layer</th><th>Component</th><th>Technology</th><th>Responsibility</th></tr></thead>
              <tbody>{arch.layers.flatMap((l) => l.components.map((c, i) => <tr key={c.id}><td className="small">{i === 0 ? <b>{l.name}</b> : ""}</td><td><b>{c.name}</b></td><td className="small">{c.tech}</td><td className="small">{c.responsibility}</td></tr>))}</tbody>
            </table>
          </section>
          {arch.flows.length > 0 && (
            <section className="card col" style={{ gap: 8 }}>
              <h3 style={{ margin: 0 }}>Main flows</h3>
              {arch.flows.map((f) => <details key={f.name} className="stmt" open={arch.flows.length <= 2}><summary style={{ cursor: "pointer", fontWeight: 600 }}>{f.name}</summary><ol className="small" style={{ margin: "6px 0 0", paddingLeft: 20 }}>{f.steps.map((st, i) => <li key={i}>{st}</li>)}</ol></details>)}
            </section>
          )}
          <div className="grid2">
            {arch.dataStores.length > 0 && (
              <section className="card col" style={{ gap: 6 }}><h3 style={{ margin: 0 }}>Data stores</h3>
                <table className="t"><thead><tr><th>Store</th><th>Technology</th><th>Holds</th></tr></thead><tbody>{arch.dataStores.map((d) => <tr key={d.name}><td><b>{d.name}</b></td><td className="small">{d.tech}</td><td className="small">{d.holds}</td></tr>)}</tbody></table>
              </section>
            )}
            {arch.integrations.length > 0 && (
              <section className="card col" style={{ gap: 6 }}><h3 style={{ margin: 0 }}>Integrations</h3>
                <table className="t"><thead><tr><th>System</th><th>Kind</th><th>If it fails</th></tr></thead><tbody>{arch.integrations.map((d) => <tr key={d.name}><td><b>{d.name}</b></td><td className="small">{d.kind}</td><td className="small">{d.fallback}</td></tr>)}</tbody></table>
              </section>
            )}
          </div>
          <div className="grid2">{list("Security", arch.security)}{list("Deployment and environments", arch.deployment)}{list("Non-functional measures", arch.nonFunctional)}{list("Risks", arch.risks)}</div>
        </>
      )}
    </>
  );

  const inputsView = (
    <section className="card col" style={{ gap: 12 }}>
      <h2>Inputs for Krama</h2>
      <p className="small muted" style={{ margin: 0 }}>
        What Krama should know beyond the documents. Fill in only what you know. These are read when Krama recommends a stack or drafts the architecture. You can also just tell the Krama chat on this page (&quot;we must stay on Azure India&quot;) and it adds the note here.
      </p>
      {architect ? (
        <form action={saveArchInputs.bind(null, id)} className="col" style={{ gap: 12 }}>
          {ARCH_INPUT_FIELDS.map((f) => (
            <label key={f.key} className="f">{f.label}
              <textarea name={f.key} className="input" rows={f.key === "notes" ? 5 : 3} maxLength={6000} defaultValue={ws?.inputs?.[f.key] ?? ""} placeholder={f.hint} />
            </label>
          ))}
          <button className="btn primary" style={{ alignSelf: "flex-start" }}>Save inputs</button>
        </form>
      ) : (
        <dl className="kv small">{ARCH_INPUT_FIELDS.filter((f) => ws?.inputs?.[f.key]).map((f) => <Fragment key={f.key}><dt>{f.label}</dt><dd style={{ whiteSpace: "pre-line" }}>{ws?.inputs?.[f.key]}</dd></Fragment>)}</dl>
      )}
    </section>
  );

  return (
    <>
      <PageHead
        eyebrow={`${p.name} · Build · ${DOMAIN_LABELS[p.domain]}${p.domainConfirmed ? "" : " (domain not confirmed)"}`}
        title="Tech stack and guardrails pack"
      >
        {packsRes.decisions[0] && <Chip tone="info">ADR-P{String(packsRes.decisions[0].number).padStart(2, "0")} recorded</Chip>}
      </PageHead>
      <Flash searchParams={searchParams} />
      <ArchTabs base={base} active={tab} />
      {tab === "areas" && areasView}
      {tab === "stack" && (
      <>
      {recPanel}
      {opt && <div className="notice ok small">Filled in from Krama&apos;s option <b>{opt.name}</b>: review the stack, domain and rationale below, then save.</div>}
      {!brdApproved && <div className="notice warn">Tech stack selection starts once the BA Lead approves the BRD.</div>}

      {architect && brdApproved && (
        <section id="choose-stack" className="card col" style={{ gap: 16 }}>
          <div className="between">
            <h2>{p.stackKey ? `Selected: ${stackName}` : "Choose the stack"}</h2>
            {p.stackKey && <span className="small muted">Changing the stack records a new ADR and a new pack version.</span>}
          </div>
          <form method="get" className="col" style={{ gap: 12 }}>
            <input type="hidden" name="tab" value="stack" />
            <div className="grid3">
              {stacks.map((s) => (
                <label key={s.key} className="stmt" style={{ cursor: "pointer", borderColor: s.key === pick ? "var(--blue)" : undefined, background: s.key === pick ? "var(--info-bg)" : undefined }}>
                  <span className="row" style={{ gap: 8 }}>
                    <input type="radio" name="stack" value={s.key} defaultChecked={s.key === pick} />
                    <b>{s.name}</b>
                    {s.key === p.stackKey && <Chip tone="ok">Selected</Chip>}
                  </span>
                  <span className="small muted">{s.summary}</span>
                  <span className="tiny">{Object.values(s.layers).join(" · ")}</span>
                  <span className="tiny muted">Fits: {s.platforms.join(", ")}</span>
                </label>
              ))}
            </div>
            <div className="row">
              <label className="f" style={{ minWidth: 220 }}>
                Domain (confirm)
                <select name="domain" className="input" defaultValue={domain}>{DOMAINS.map((d) => <option key={d} value={d}>{DOMAIN_LABELS[d]}</option>)}</select>
              </label>
              <label className="f" style={{ minWidth: 280 }}>
                Regulated entity
                <select name="entityType" className="input" defaultValue={entity}>
                  <option value="">Not applicable</option>
                  {ENTITY_TYPES.map((e) => <option key={e} value={e}>{ENTITY_LABELS[e]}</option>)}
                </select>
              </label>
              <button className="btn" style={{ alignSelf: "flex-end" }}>Preview the pack</button>
            </div>
          </form>
          {preview && (
            <div className="notice ok small">
              Preview for {stacks.find((s) => s.key === pick)?.name}, {DOMAIN_LABELS[domain as keyof typeof DOMAIN_LABELS]}: {preview.rules.length} rules ({counts(preview.rules)}), {preview.regulations.length} regulations, {preview.checklist.length} checklist items.
            </div>
          )}
          <form action={selectStack.bind(null, id)} className="col" style={{ gap: 10 }}>
            <input type="hidden" name="stackKey" value={pick} />
            <input type="hidden" name="domain" value={domain} />
            <input type="hidden" name="entityType" value={entity} />
            <label className="f">
              Decision rationale (goes into the ADR)
              <textarea name="rationale" className="input" required minLength={10} defaultValue={pick === p.stackKey ? (p.stackRationale ?? "") : opt && opt.catalogueKey === pick ? `${opt.why}${opt.adjustments ? `\n\nAdjustments to the catalogue stack: ${opt.adjustments}` : ""}` : ""} placeholder="Why this stack fits: integrations, team skills, platforms" />
            </label>
            <label className="row small" style={{ gap: 6 }}>
              <input type="checkbox" required /> I confirm the domain is {DOMAIN_LABELS[domain as keyof typeof DOMAIN_LABELS]}{entity ? ` (${ENTITY_LABELS[entity as keyof typeof ENTITY_LABELS]})` : ""}.
            </label>
            <button className="btn primary" style={{ alignSelf: "flex-start" }}>Save stack, record ADR and generate pack</button>
          </form>
        </section>
      )}

      {!architect && p.stackKey && (
        <section className="card col">
          <h2>Selected stack</h2>
          <span>{stackName}</span>
          <span className="small muted">{p.stackRationale}</span>
        </section>
      )}

      <section className="card flush">
        <div className="between" style={{ padding: "16px 20px" }}>
          <div className="col" style={{ gap: 2 }}>
            <h2>Guardrails pack{current ? ` v${current.version}` : ""}</h2>
            {current && <span className="tiny muted">{current.content.stack.name} · {DOMAIN_LABELS[current.domain as keyof typeof DOMAIN_LABELS]}{current.entityType ? ` · ${ENTITY_LABELS[current.entityType as keyof typeof ENTITY_LABELS]}` : ""} · {current.content.rules.length} rules · project code {p.code}</span>}
          </div>
          {current && (
            <div className="row">
              <Chip tone={PACK_TONE[current.status]}>{PACK_LABEL[current.status]}</Chip>
              {current.status === "APPROVED" && <DownloadMenu label="Download full pack" items={wordPdf(`/projects/${id}/packs/${current.id}/download?kind=guardrails`)} />}
            </div>
          )}
        </div>
        {!current ? (
          <div style={{ padding: "0 20px 20px" }}><Empty>No pack yet. Krama generates it when the Tech Architect saves the stack.</Empty></div>
        ) : (
          <>
            {current.status !== "APPROVED" && (
              <div className="notice warn" style={{ margin: "0 20px 12px" }}>Downloads open once the Tech Architect approves this pack.</div>
            )}
            <table className="t">
              <thead><tr><th>Document</th><th>Version</th><th>Rules</th><th>Actions</th></tr></thead>
              <tbody>
                {verticals.map((v) => {
                  const rules = current.content.rules.filter((r) => r.vertical === v);
                  return (
                    <tr key={v}>
                      <td><b>{VERTICAL_LABELS[v]} guardrails</b><div className="tiny muted">{[...new Set(rules.map((r) => r.topic))].join(", ")}</div></td>
                      <td>v{current.version}</td>
                      <td className="small">{counts(rules)}</td>
                      <td>{current.status === "APPROVED" ? <DownloadMenu items={wordPdf(`/projects/${id}/packs/${current.id}/download?kind=guardrails&vertical=${v}`)} /> : <span className="tiny muted">After approval</span>}</td>
                    </tr>
                  );
                })}
                {[
                  ["Blueprints", `${current.content.blueprints.length} blueprints: structure, patterns and ways of working`, "blueprints", "docx"],
                  ["Rules pack for AI coding agents", "AGENTS.md to add to the repository", "rules", "md"],
                  ["Required software checklist", `${current.content.checklist.length} tools with approved versions`, "checklist", "docx"],
                  ["Machine-checkable rules", "guardrails.json for CI or the optional project check", "ci", "md"],
                ].map(([t, d, k, f]) => (
                  <tr key={k}>
                    <td><b>{t}</b><div className="tiny muted">{d}</div></td>
                    <td>v{current.version}</td>
                    <td className="small">{k === "ci" ? `${current.content.rules.filter((r) => r.check).length} checks` : "—"}</td>
                    <td>{current.status === "APPROVED" ? <DownloadMenu items={f === "docx" ? wordPdf(`/projects/${id}/packs/${current.id}/download?kind=${k}`) : [{ label: k === "rules" ? "AGENTS.md" : "guardrails.json", hint: k === "rules" ? "Markdown" : "JSON", path: `/projects/${id}/packs/${current.id}/download?kind=${k}&format=${f}` }]} /> : <span className="tiny muted">After approval</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="col" style={{ padding: 20, gap: 10 }}>
              <span className="small"><b>Regulations in this pack:</b> {current.content.regulations.map((r) => `${r.name} (${r.version})`).join("; ") || "None"}</span>
              {current.decisionNote && <span className="small muted">Decision note: {current.decisionNote}</span>}
              {can(user, "pack.approve") && (current.status === "SUBMITTED" || current.status === "DRAFT") && (
                <form action={packDecision.bind(null, id, current.id)} className="row">
                  <input name="note" className="input" placeholder="Note (optional)" aria-label="Decision note" style={{ maxWidth: 360 }} />
                  <button className="btn primary" name="decision" value="APPROVE">Approve pack</button>
                  <button className="btn" name="decision" value="REJECT">Reject</button>
                </form>
              )}
              {can(user, "pack.approve") && current.status === "APPROVED" && (
                <div className="row">
                  <form action={regeneratePack.bind(null, id)}><button className="btn sm">Regenerate from the latest master</button></form>
                  <form action={packDecision.bind(null, id, current.id)}><input type="hidden" name="note" value="Withdrawn by Tech Architect" /><button className="btn sm danger" name="decision" value="WITHDRAW">Withdraw pack</button></form>
                </div>
              )}
              {can(user, "pack.generate") && current.status === "REJECTED" && (
                <form action={regeneratePack.bind(null, id)}><button className="btn sm">Generate a new version</button></form>
              )}
            </div>
          </>
        )}
      </section>

      </>
      )}
      {tab === "team" && (
        <>
      <div className="grid2">
        <section className="card col">
          <h2>Architecture decisions</h2>
          {packsRes.decisions.length === 0 ? (
            <Empty>No ADR yet.</Empty>
          ) : (
            packsRes.decisions.map((d) => (
              <details key={d.id} className="stmt">
                <summary style={{ cursor: "pointer", fontWeight: 600 }}>ADR-P{String(d.number).padStart(2, "0")} · {d.title} <span className="tiny muted">({fmtDay(d.createdAt)})</span></summary>
                <dl className="kv small" style={{ marginTop: 8 }}>
                  <dt>Context</dt><dd>{d.context}</dd>
                  <dt>Decision</dt><dd>{d.decision}</dd>
                  <dt>Consequences</dt><dd>{d.consequences}</dd>
                </dl>
              </details>
            ))
          )}
        </section>
        <section className="card col">
          <div className="between"><h2>Project team</h2><span className="tiny muted">Developers see only projects they are assigned to</span></div>
          <table className="t">
            <thead><tr><th>Name</th><th>Roles</th><th>Added</th></tr></thead>
            <tbody>
              {p.members.map((m) => (
                <tr key={m.userId}><td>{m.user.name}</td><td className="small">{m.user.roles.join(", ")}</td><td className="small muted">{fmtDate((m as unknown as { createdAt: string }).createdAt)}</td></tr>
              ))}
            </tbody>
          </table>
          {can(user, "project.assign") && assignable.length > 0 && (
            <form action={addMember.bind(null, id, `/projects/${id}/stack`)} className="row">
              <label className="sr-only" htmlFor="userId">Person</label>
              <select id="userId" name="userId" className="input" style={{ maxWidth: 320 }}>
                {assignable.map((u) => <option key={u.id} value={u.id}>{u.name} · {u.roles.join(", ")}</option>)}
              </select>
              <button className="btn">Assign to project</button>
            </form>
          )}
        </section>
      </div>
        </>
      )}
      {tab === "architecture" && archView}
      {tab === "inputs" && inputsView}
      {tab === "code" && <CodeTab projectId={id} base={base} searchParams={searchParams} architect={architect} canPush={can(user, "code.push")} canCode={can(user, "code.generate")} />}
      <ChatPanel projectId={id} page="stack" path={tab === "areas" ? base : `${base}?tab=${tab}`} />
    </>
  );
}
