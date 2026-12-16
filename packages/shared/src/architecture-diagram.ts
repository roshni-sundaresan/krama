// Draws an architecture as a layered diagram. One layout feeds the web page, the Word file (as SVG) and the PDF
// (vector drawing), so what the architect sees is what is downloaded.
import type { Architecture } from "./architecture.js";

export type DiagramMode = "simple" | "detailed";

export interface DiagramBox { id: string; x: number; y: number; w: number; h: number; lines: string[]; tip: string }
/** pts: [x1,y1,x2,y2] for a straight line, or [x1,y1,c1x,c1y,c2x,c2y,x2,y2] for a curve. */
export interface DiagramEdge { pts: number[]; label?: string; lx: number; ly: number }
export interface DiagramBand { name: string; y: number; h: number; shade: boolean }
export interface DiagramLayout { mode: DiagramMode; width: number; height: number; labelW: number; bands: DiagramBand[]; boxes: DiagramBox[]; edges: DiagramEdge[] }

const cut = (v: string, n: number) => (v.length > n ? `${v.slice(0, n - 1)}…` : v);

export function layoutArchitecture(arch: Architecture, mode: DiagramMode): DiagramLayout {
  const PAD = 16, LEFT = 128;
  if (mode === "simple") {
    // One box per layer, arrows between neighbouring layers.
    const W = 420, H = 66, GY = 44;
    const rowH = H + GY;
    const width = LEFT + W + PAD * 2;
    const height = arch.layers.length * rowH + PAD;
    const bands: DiagramBand[] = [], boxes: DiagramBox[] = [], edges: DiagramEdge[] = [];
    arch.layers.forEach((l, row) => {
      const y = PAD / 2 + row * rowH + GY / 2;
      bands.push({ name: l.name, y: row * rowH + PAD / 2, h: rowH, shade: row % 2 === 0 });
      const names = l.components.map((c) => c.name);
      const shown = names.slice(0, 4).join(", ") + (names.length > 4 ? ` +${names.length - 4} more` : "");
      const techs = [...new Set(l.components.map((c) => c.tech).filter(Boolean))].slice(0, 4).join(" · ");
      boxes.push({ id: `layer-${row}`, x: LEFT + PAD, y, w: W, h: H, lines: [cut(l.name, 40), cut(shown, 58), cut(techs, 62)].filter(Boolean), tip: l.components.map((c) => `${c.name} (${c.tech})`).join("; ") });
      if (row > 0) {
        const x = LEFT + PAD + W / 2;
        edges.push({ pts: [x, y - GY, x, y], lx: x, ly: y - GY / 2 });
      }
    });
    return { mode, width, height, labelW: LEFT, bands, boxes, edges };
  }
  const W = 168, H = 58, GX = 22, GY = 52;
  const widest = Math.max(1, ...arch.layers.map((l) => l.components.length));
  const rowW = widest * (W + GX) - GX;
  const width = LEFT + rowW + PAD * 2;
  const rowH = H + GY;
  const height = arch.layers.length * rowH + PAD;
  const pos = new Map<string, { x: number; y: number; row: number }>();
  const bands: DiagramBand[] = [], boxes: DiagramBox[] = [], edges: DiagramEdge[] = [];
  arch.layers.forEach((l, row) => {
    bands.push({ name: l.name, y: row * rowH + PAD / 2, h: rowH, shade: row % 2 === 0 });
    const w = l.components.length * (W + GX) - GX;
    const x0 = LEFT + PAD + (rowW - w) / 2;
    l.components.forEach((c, i) => {
      const p = { x: x0 + i * (W + GX), y: PAD / 2 + row * rowH + GY / 2, row };
      pos.set(c.id, p);
      boxes.push({ id: c.id, x: p.x, y: p.y, w: W, h: H, lines: [cut(c.name, 24), cut(c.tech, 28)], tip: `${c.name} (${c.tech}): ${c.responsibility}` });
    });
  });
  for (const e of arch.edges) {
    const a = pos.get(e.from), b = pos.get(e.to);
    if (!a || !b) continue;
    if (a.row === b.row) {
      const right = b.x > a.x;
      const x1 = right ? a.x + W : a.x, x2 = right ? b.x : b.x + W, y = a.y + H / 2;
      edges.push({ pts: [x1, y, x2, y], label: e.label, lx: (x1 + x2) / 2, ly: y - 3 });
    } else {
      const down = b.row > a.row;
      const x1 = a.x + W / 2, x2 = b.x + W / 2, y1 = down ? a.y + H : a.y, y2 = down ? b.y : b.y + H, ym = (y1 + y2) / 2;
      edges.push({ pts: [x1, y1, x1, ym, x2, ym, x2, y2], label: e.label, lx: (x1 + x2) / 2, ly: ym - 3 });
    }
  }
  return { mode, width, height, labelW: LEFT, bands, boxes, edges };
}

const x = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const f = (n: number) => Math.round(n * 10) / 10;

/** A standalone SVG (white background) of the layout, for the page and for Word. */
export function layoutToSvg(l: DiagramLayout): string {
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${f(l.width)} ${f(l.height)}" width="${f(l.width)}" height="${f(l.height)}" font-family="Arial, Helvetica, sans-serif" role="img" aria-label="Architecture diagram">`,
    `<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="#6b7f7e"/></marker></defs>`,
    `<rect width="${f(l.width)}" height="${f(l.height)}" fill="#ffffff"/>`,
  ];
  for (const b of l.bands) {
    if (b.shade) out.push(`<rect x="0" y="${f(b.y)}" width="${f(l.width)}" height="${f(b.h)}" fill="#0b6b6b" fill-opacity="0.05"/>`);
    out.push(`<text x="16" y="${f(b.y + b.h / 2 + 4)}" font-size="12" font-weight="700" fill="#16302f">${x(cut(b.name, 16))}</text>`);
  }
  for (const e of l.edges) {
    const p = e.pts;
    const d = p.length === 4 ? `M${f(p[0]!)} ${f(p[1]!)} L${f(p[2]!)} ${f(p[3]!)}` : `M${f(p[0]!)} ${f(p[1]!)} C${f(p[2]!)} ${f(p[3]!)}, ${f(p[4]!)} ${f(p[5]!)}, ${f(p[6]!)} ${f(p[7]!)}`;
    out.push(`<path d="${d}" fill="none" stroke="#6b7f7e" stroke-width="1.3" marker-end="url(#ah)" opacity="0.85"/>`);
    if (e.label) out.push(`<text x="${f(e.lx)}" y="${f(e.ly)}" font-size="9.5" fill="#44605f" text-anchor="middle" stroke="#ffffff" stroke-width="3" paint-order="stroke">${x(cut(e.label, 26))}</text>`);
  }
  for (const b of l.boxes) {
    out.push(`<g><title>${x(b.tip)}</title><rect x="${f(b.x)}" y="${f(b.y)}" width="${f(b.w)}" height="${f(b.h)}" rx="8" fill="#ffffff" stroke="#0b6b6b" stroke-width="1.4"/>`);
    const n = b.lines.length, step = n === 1 ? 0 : n === 2 ? 18 : 16, start = b.y + b.h / 2 - ((n - 1) * step) / 2 + 4;
    b.lines.forEach((t, i) => out.push(`<text x="${f(b.x + b.w / 2)}" y="${f(start + i * step)}" font-size="${i === 0 ? 12 : 10.5}" font-weight="${i === 0 ? 700 : 400}" fill="${i === 0 ? "#16302f" : "#44605f"}" text-anchor="middle">${x(t)}</text>`));
    out.push("</g>");
  }
  out.push("</svg>");
  return out.join("");
}
