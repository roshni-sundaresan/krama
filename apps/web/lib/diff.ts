export type DiffLine = { kind: "same" | "add" | "del"; text: string; oldNo?: number; newNo?: number };

/** A line diff (longest common subsequence). Very large files fall back to "all lines changed" so the page stays fast. */
export function lineDiff(oldText: string | null, newText: string): DiffLine[] {
  const a = oldText === null ? [] : oldText.split("\n");
  const b = newText.split("\n");
  if (oldText === null) return b.map((text, i) => ({ kind: "add" as const, text, newNo: i + 1 }));
  // Trim the common start and end first: most edits touch only a small part of a file.
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const midA = a.slice(s, ea), midB = b.slice(s, eb);
  const out: DiffLine[] = [];
  for (let i = 0; i < s; i++) out.push({ kind: "same", text: a[i]!, oldNo: i + 1, newNo: i + 1 });
  if (midA.length * midB.length > 4_000_000) {
    midA.forEach((t, i) => out.push({ kind: "del", text: t, oldNo: s + i + 1 }));
    midB.forEach((t, i) => out.push({ kind: "add", text: t, newNo: s + i + 1 }));
  } else {
    const n = midA.length, m = midB.length;
    const w = m + 1;
    const dp = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i * w + j] = midA[i] === midB[j] ? dp[(i + 1) * w + j + 1]! + 1 : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) { out.push({ kind: "same", text: midA[i]!, oldNo: s + i + 1, newNo: s + j + 1 }); i++; j++; }
      else if (dp[(i + 1) * w + j]! >= dp[i * w + j + 1]!) { out.push({ kind: "del", text: midA[i]!, oldNo: s + i + 1 }); i++; }
      else { out.push({ kind: "add", text: midB[j]!, newNo: s + j + 1 }); j++; }
    }
    while (i < n) { out.push({ kind: "del", text: midA[i]!, oldNo: s + i + 1 }); i++; }
    while (j < m) { out.push({ kind: "add", text: midB[j]!, newNo: s + j + 1 }); j++; }
  }
  for (let k = 0; k < a.length - ea; k++) out.push({ kind: "same", text: a[ea + k]!, oldNo: ea + k + 1, newNo: eb + k + 1 });
  return out;
}

/** Keep a few lines of context around each change, collapsing long unchanged stretches. */
export function withContext(lines: DiffLine[], context = 3): (DiffLine | { gap: number })[] {
  const keep = new Array(lines.length).fill(false) as boolean[];
  lines.forEach((l, i) => { if (l.kind !== "same") for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep[k] = true; });
  const out: (DiffLine | { gap: number })[] = [];
  let gap = 0;
  lines.forEach((l, i) => { if (keep[i]) { if (gap) { out.push({ gap }); gap = 0; } out.push(l); } else gap++; });
  if (gap) out.push({ gap });
  return out;
}
