"use client";

import { useMemo, useState } from "react";

export interface PickFile { path: string; status: "new" | "modified" | "unchanged"; size: number }
interface Node { name: string; path: string; children?: Node[]; file?: PickFile }

function build(files: PickFile[]): Node[] {
  const root: Node = { name: "", path: "", children: [] };
  for (const f of files) {
    const parts = f.path.split("/").filter(Boolean);
    let cur = root;
    parts.forEach((part, i) => {
      const last = i === parts.length - 1;
      const path = parts.slice(0, i + 1).join("/");
      let n = cur.children!.find((c) => c.name === part && !!c.children === !last);
      if (!n) { n = last ? { name: part, path, file: f } : { name: part, path, children: [] }; cur.children!.push(n); }
      cur = n;
    });
  }
  const sort = (l: Node[]) => { l.sort((a, b) => Number(!!b.children) - Number(!!a.children) || a.name.localeCompare(b.name)); l.forEach((n) => n.children && sort(n.children)); };
  sort(root.children!);
  return root.children!;
}
const leaves = (n: Node): string[] => (n.children ? n.children.flatMap(leaves) : [n.path]);
const TAG: Record<PickFile["status"], string> = { new: "new", modified: "modified", unchanged: "unchanged" };

/** Choose which files and folders go into the commit. Sends each ticked path as a `path` field of the form. */
export function PathPicker({ files, diffBase }: { files: PickFile[]; diffBase?: string }) {
  const [on, setOn] = useState<Set<string>>(() => new Set(files.filter((f) => f.status !== "unchanged").map((f) => f.path)));
  const tree = useMemo(() => build(files), [files]);
  const toggle = (paths: string[], to: boolean) => setOn((s) => { const n = new Set(s); paths.forEach((p) => (to ? n.add(p) : n.delete(p))); return n; });
  const render = (nodes: Node[], depth: number) => (
    <ul style={{ listStyle: "none", margin: 0, paddingLeft: depth ? 16 : 0 }}>
      {nodes.map((n) => {
        if (n.children) {
          const all = leaves(n);
          const count = all.filter((p) => on.has(p)).length;
          return (
            <li key={n.path}>
              <details open={depth === 0}>
                <summary className="small" style={{ cursor: "pointer", fontFamily: "monospace" }}>
                  <input type="checkbox" checked={count === all.length} ref={(el) => { if (el) el.indeterminate = count > 0 && count < all.length; }} onChange={(e) => toggle(all, e.target.checked)} onClick={(e) => e.stopPropagation()} aria-label={`Select folder ${n.path}`} /> {n.name}/ <span className="tiny muted">{count}/{all.length}</span>
                </summary>
                {render(n.children, depth + 1)}
              </details>
            </li>
          );
        }
        return (
          <li key={n.path} className="small" style={{ fontFamily: "monospace", display: "flex", gap: 6, alignItems: "center" }}>
            <input type="checkbox" checked={on.has(n.path)} onChange={(e) => toggle([n.path], e.target.checked)} aria-label={`Select ${n.path}`} />
            <span style={{ overflowWrap: "anywhere" }}>{n.name}</span>
            {diffBase && n.file!.status !== "unchanged" && <a className="tiny" href={`${diffBase}&diff=${encodeURIComponent(n.path)}#diff`} target="_blank" rel="noreferrer">view diff</a>}
            <span className="tiny" style={{ color: n.file!.status === "new" ? "var(--ok, #0a7a4b)" : n.file!.status === "modified" ? "var(--warn, #b45309)" : "var(--muted)" }}>{TAG[n.file!.status]}</span>
          </li>
        );
      })}
    </ul>
  );
  return (
    <div className="col" style={{ gap: 8 }}>
      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
        <button type="button" className="btn sm" onClick={() => setOn(new Set(files.filter((f) => f.status !== "unchanged").map((f) => f.path)))}>Select changed</button>
        <button type="button" className="btn sm" onClick={() => setOn(new Set(files.map((f) => f.path)))}>Select all</button>
        <button type="button" className="btn sm" onClick={() => setOn(new Set())}>Select none</button>
        <span className="tiny muted" style={{ alignSelf: "center" }}>{on.size} of {files.length} selected</span>
      </div>
      <div style={{ maxHeight: 360, overflow: "auto", border: "1px solid var(--line)", borderRadius: 8, padding: 8 }}>{render(tree, 0)}</div>
      {[...on].map((p) => <input key={p} type="hidden" name="path" value={p} />)}
    </div>
  );
}
