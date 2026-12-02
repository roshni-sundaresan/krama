import Link from "next/link";
import { AI_CAPABILITY_LABELS, type AiCapability } from "@krama/shared";
import { createMemory, deleteMemory, toggleMemory, updateMemory } from "@/app/actions";
import { MemoryFields } from "@/components/memory-form";
import { PendingButton } from "@/components/pending-button";
import { Chip, Empty, Flash, PageHead, one, type SP } from "@/components/ui";
import { api, load } from "@/lib/api";
import { requireUser } from "@/lib/session";

interface Memory {
  id: string; scope: "ORG" | "PROJECT"; text: string; capabilities: string[]; active: boolean; version: number; updatedAt: string; updatedBy: string;
  project: { id: string; name: string; code: string } | null;
}
interface Version { id: string; version: number; action: string; text: string; capabilities: string[]; active: boolean; changedBy: string; changedAt: string }

const caps = (c: string[]) => (c.length ? c.map((x) => AI_CAPABILITY_LABELS[x as AiCapability]?.split(" (")[0] ?? x).join(", ") : "Every AI step");
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Krama memory manager: standing instructions for all projects and for each project, with their history. */
export default async function MemoryPage({ searchParams }: { searchParams: SP }) {
  await requireUser();
  const sp = await searchParams;
  const [data, projects] = await Promise.all([
    load<{ items: Memory[]; canEditOrg: boolean }>("/memory"),
    api<{ id: string; name: string; code: string }[]>("/projects").catch(() => []),
  ]);
  const items = data?.items ?? [];
  const historyId = one(sp.history);
  const editId = one(sp.edit);
  const history = historyId ? await load<{ versions: Version[] }>(`/memory/${historyId}/history`) : null;
  const back = "/memory";
  const groups: [string, Memory[]][] = [
    ["All projects (organisation)", items.filter((m) => m.scope === "ORG")],
    ...[...new Map(items.filter((m) => m.project).map((m) => [m.project!.id, m.project!])).values()].map((p) => [`${p.name} (${p.code})`, items.filter((m) => m.project?.id === p.id)] as [string, Memory[]]),
  ];

  return (
    <>
      <PageHead eyebrow="Krama" title="Krama memory" />
      <Flash searchParams={searchParams} />
      <p className="muted" style={{ margin: "-8px 0 0", maxWidth: 820 }}>
        Standing instructions Krama follows in every AI step: BRD, FSD, Deep Audit, UI/UX, API specification, test cases and the chat. Organisation-wide ones are kept by the leads and Super Admins; project ones by the project team. Every change is kept in the history. Guardrails always win over an instruction.
      </p>
      <div className="grid2" style={{ gridTemplateColumns: "minmax(0,3fr) minmax(0,2fr)", alignItems: "start" }}>
        <div className="col" style={{ gap: 16 }}>
          {items.length === 0 && <Empty>No instructions yet. Add one on the right, or say “remember: …” in a project&apos;s Krama chat.</Empty>}
          {groups.filter(([, list]) => list.length).map(([title, list]) => (
            <section key={title} className="card col" style={{ gap: 10 }}>
              <h2 style={{ margin: 0 }}>{title}</h2>
              {list.map((m) => (
                <div key={m.id} className="col" style={{ gap: 6, borderTop: "1px solid var(--line)", paddingTop: 10, opacity: m.active ? 1 : 0.6 }}>
                  {editId === m.id ? (
                    <form action={updateMemory.bind(null, m.id, back)} className="col" style={{ gap: 8 }}>
                      <MemoryFields text={m.text} capabilities={m.capabilities} />
                      <div className="row" style={{ gap: 8 }}><PendingButton className="btn sm primary">Save new version</PendingButton><Link className="btn sm" href={back}>Cancel</Link></div>
                    </form>
                  ) : (
                    <>
                      <span className="small" style={{ whiteSpace: "pre-wrap" }}>{m.text}</span>
                      <span className="tiny muted">{caps(m.capabilities)} · v{m.version} · {m.updatedBy}, {when(m.updatedAt)} {!m.active && <Chip tone="grey">Off</Chip>}</span>
                      <div className="row" style={{ gap: 6 }}>
                        <Link className="btn sm" href={`${back}?edit=${m.id}`}>Edit</Link>
                        <form action={toggleMemory.bind(null, m.id, !m.active, back)}><button className="btn sm">{m.active ? "Turn off" : "Turn on"}</button></form>
                        <Link className="btn sm" href={`${back}?history=${m.id}`}>History</Link>
                        <form action={deleteMemory.bind(null, m.id, back)}><button className="btn sm">Delete</button></form>
                      </div>
                    </>
                  )}
                  {historyId === m.id && history && (
                    <ol className="col tiny" style={{ margin: 0, paddingLeft: 18, gap: 4 }}>
                      {history.versions.map((v) => <li key={v.id}><b>v{v.version} {v.action}</b> by {v.changedBy}, {when(v.changedAt)}: {v.text} <span className="muted">({caps(v.capabilities)}{v.active ? "" : ", off"})</span></li>)}
                    </ol>
                  )}
                </div>
              ))}
            </section>
          ))}
        </div>
        <section className="card col" style={{ gap: 10 }}>
          <h2 style={{ margin: 0 }}>Add an instruction</h2>
          <form action={createMemory.bind(null, back)} className="col" style={{ gap: 8 }}>
            <label className="f">For
              <select name="scope" className="input" defaultValue={data?.canEditOrg ? "ORG" : "PROJECT"}>
                {data?.canEditOrg && <option value="ORG">All projects (organisation)</option>}
                <option value="PROJECT">One project</option>
              </select>
            </label>
            <label className="f">Project (when “One project”)
              <select name="projectId" className="input" defaultValue="">
                <option value="">Choose…</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.code})</option>)}
              </select>
            </label>
            <MemoryFields />
            <PendingButton className="btn primary">Save to memory</PendingButton>
          </form>
          <p className="tiny muted" style={{ margin: 0 }}>Examples: “Use the standard Idealake FSD structure.” · “Include API request/response specifications in the FSD.” · “Use React Native with Clean Architecture for mobile apps.”</p>
        </section>
      </div>
    </>
  );
}
