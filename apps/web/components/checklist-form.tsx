"use client";
import { useState } from "react";

export interface CheckItem { id: string; name: string; version: string; verify: string; required: boolean }

/** The software checklist as one list: tick items one by one, or all at once (or only the required ones) with one click. */
export function ChecklistForm({ items, initial, canEdit, action, confirmed, confirmedText }: {
  items: CheckItem[];
  initial: string[];
  canEdit: boolean;
  action: (fd: FormData) => void | Promise<void>;
  confirmed: boolean;
  confirmedText?: string;
}) {
  const [ticked, setTicked] = useState<Set<string>>(new Set(initial));
  const all = items.length > 0 && items.every((i) => ticked.has(i.id));
  const some = ticked.size > 0 && !all;
  const required = items.filter((i) => i.required);
  const set = (ids: string[]) => setTicked(new Set(ids));
  const toggle = (id: string) => setTicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const missing = required.filter((i) => !ticked.has(i.id)).length;

  return (
    <form action={action} className="col">
      {canEdit && (
        <div className="between" style={{ gap: 8, flexWrap: "wrap" }}>
          <label className="row small" style={{ gap: 6, cursor: "pointer" }}>
            <input type="checkbox" checked={all} ref={(el) => { if (el) el.indeterminate = some; }} onChange={(e) => set(e.target.checked ? items.map((i) => i.id) : [])} />
            <b>Select all ({items.length})</b>
          </label>
          <span className="row" style={{ gap: 6 }}>
            <button type="button" className="btn sm" onClick={() => set(required.map((i) => i.id))}>Required only</button>
            <button type="button" className="btn sm" onClick={() => set([])}>Clear</button>
            <span className="tiny muted">{ticked.size} of {items.length} ticked{missing ? ` · ${missing} required left` : ""}</span>
          </span>
        </div>
      )}
      <table className="t">
        <thead><tr><th>Installed</th><th>Item</th><th>Approved version</th><th>Check with</th></tr></thead>
        <tbody>
          {items.map((c) => (
            <tr key={c.id}>
              <td><input type="checkbox" name="ticked" value={c.id} aria-label={c.name} checked={ticked.has(c.id)} onChange={() => toggle(c.id)} disabled={!canEdit} /></td>
              <td>{c.name}{!c.required && <span className="tiny muted"> (optional)</span>}</td>
              <td className="small">{c.version}</td>
              <td><code className="tiny">{c.verify}</code></td>
            </tr>
          ))}
        </tbody>
      </table>
      {canEdit && (
        <div className="between">
          <span className="tiny muted">Krama records who confirmed and when; it does not scan your machine.</span>
          <button className="btn primary">{confirmed ? "Confirm again" : "I have these installed"}</button>
        </div>
      )}
      {confirmed && confirmedText && <span className="small" style={{ color: "var(--ok-fg)" }}>{confirmedText}</span>}
    </form>
  );
}
