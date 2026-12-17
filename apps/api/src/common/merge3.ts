/**
 * A line-based three-way merge: the file as it was when the developer reviewed it (base), Krama's version (ours) and
 * the version now on the branch (theirs). Changes that do not touch the same lines are combined; where both sides
 * changed the same lines differently the result is a conflict, left to the caller's policy.
 */
interface Hunk { start: number; end: number; lines: string[] } // base[start,end) is replaced by lines

function hunksOf(a: string[], b: string[]): Hunk[] {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const ma = a.slice(s, ea), mb = b.slice(s, eb);
  if (!ma.length && !mb.length) return [];
  if (ma.length * mb.length > 4_000_000) return [{ start: s, end: ea, lines: mb }];
  const n = ma.length, m = mb.length, w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i * w + j] = ma[i] === mb[j] ? dp[(i + 1) * w + j + 1]! + 1 : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!);
  const out: Hunk[] = [];
  let i = 0, j = 0, cur: Hunk | null = null;
  const flush = () => { if (cur) { out.push(cur); cur = null; } };
  while (i < n || j < m) {
    if (i < n && j < m && ma[i] === mb[j]) { flush(); i++; j++; continue; }
    cur ??= { start: s + i, end: s + i, lines: [] };
    if (j < m && (i >= n || dp[i * w + j + 1]! >= dp[(i + 1) * w + j]!)) { cur.lines.push(mb[j]!); j++; }
    else { cur.end = s + i + 1; i++; }
  }
  flush();
  return out;
}

const apply = (base: string[], from: number, to: number, hunks: Hunk[]): string[] => {
  const out: string[] = [];
  let at = from;
  for (const h of hunks) { out.push(...base.slice(at, h.start), ...h.lines); at = h.end; }
  out.push(...base.slice(at, to));
  return out;
};

export function merge3(base: string, ours: string, theirs: string): { text: string; conflict: boolean } {
  if (ours === theirs) return { text: ours, conflict: false };
  if (base === ours) return { text: theirs, conflict: false };
  if (base === theirs) return { text: ours, conflict: false };
  const a = base.split("\n"), o = ours.split("\n"), t = theirs.split("\n");
  const ho = hunksOf(a, o).map((h) => ({ ...h, side: "o" as const }));
  const ht = hunksOf(a, t).map((h) => ({ ...h, side: "t" as const }));
  const all = [...ho, ...ht].sort((x, y) => x.start - y.start || x.end - y.end);
  const out: string[] = [];
  let conflict = false;
  let at = 0;
  let k = 0;
  while (k < all.length) {
    // Gather the hunks that touch each other (from either side) into one group.
    const group = [all[k]!];
    let gEnd = all[k]!.end;
    k++;
    while (k < all.length && all[k]!.start <= gEnd) { gEnd = Math.max(gEnd, all[k]!.end); group.push(all[k]!); k++; }
    const gStart = group[0]!.start;
    out.push(...a.slice(at, gStart));
    const mine = group.filter((h) => h.side === "o");
    const theirsH = group.filter((h) => h.side === "t");
    if (!theirsH.length) out.push(...apply(a, gStart, gEnd, mine));
    else if (!mine.length) out.push(...apply(a, gStart, gEnd, theirsH));
    else {
      const x = apply(a, gStart, gEnd, mine), y = apply(a, gStart, gEnd, theirsH);
      if (x.join("\n") === y.join("\n")) out.push(...x);
      else { conflict = true; out.push("<<<<<<< krama", ...x, "=======", ...y, ">>>>>>> repository"); }
    }
    at = gEnd;
  }
  out.push(...a.slice(at));
  return { text: out.join("\n"), conflict };
}
