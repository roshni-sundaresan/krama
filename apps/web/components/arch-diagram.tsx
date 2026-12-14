import type { Architecture } from "@krama/shared";

const W = 168, H = 58, GX = 22, GY = 52, LEFT = 128, PAD = 16;
const cut = (v: string, n: number) => (v.length > n ? `${v.slice(0, n - 1)}…` : v);

/**
 * The architecture drawn inline: one band per layer (top = what the user touches, bottom = data and platform),
 * one box per component, an arrow per connection. Pure SVG, so it prints, scales and needs no library.
 */
export function ArchDiagram({ arch }: { arch: Architecture }) {
  const widest = Math.max(...arch.layers.map((l) => l.components.length));
  const rowW = widest * (W + GX) - GX;
  const width = LEFT + rowW + PAD * 2;
  const rowH = H + GY;
  const height = arch.layers.length * rowH + PAD;
  const pos = new Map<string, { x: number; y: number; row: number }>();
  arch.layers.forEach((l, row) => {
    const w = l.components.length * (W + GX) - GX;
    const x0 = LEFT + PAD + (rowW - w) / 2;
    l.components.forEach((c, i) => pos.set(c.id, { x: x0 + i * (W + GX), y: PAD / 2 + row * rowH + GY / 2, row }));
  });
  return (
    <div style={{ overflowX: "auto", border: "1px solid var(--line)", borderRadius: 8, background: "var(--surface)" }}>
      <svg role="img" aria-label="Architecture diagram" viewBox={`0 0 ${width} ${height}`} width={width} height={height} style={{ display: "block", minWidth: 640 }}>
        <defs>
          <marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="#6b7f7e" /></marker>
        </defs>
        {arch.layers.map((l, row) => (
          <g key={l.name}>
            <rect x={0} y={row * rowH + PAD / 2} width={width} height={rowH} fill={row % 2 ? "transparent" : "rgba(11,107,107,0.04)"} />
            <text x={PAD} y={row * rowH + PAD / 2 + rowH / 2 + 4} fontSize={12} fontWeight={700} fill="#16302f">{cut(l.name, 16)}</text>
          </g>
        ))}
        {arch.edges.map((e, i) => {
          const a = pos.get(e.from), b = pos.get(e.to);
          if (!a || !b) return null;
          let x1: number, y1: number, x2: number, y2: number, d: string;
          if (a.row === b.row) {
            const right = b.x > a.x;
            x1 = right ? a.x + W : a.x; x2 = right ? b.x : b.x + W; y1 = a.y + H / 2; y2 = y1;
            d = `M${x1} ${y1} L${x2} ${y2}`;
          } else {
            const down = b.row > a.row;
            x1 = a.x + W / 2; x2 = b.x + W / 2; y1 = down ? a.y + H : a.y; y2 = down ? b.y : b.y + H;
            const ym = (y1 + y2) / 2;
            d = `M${x1} ${y1} C${x1} ${ym}, ${x2} ${ym}, ${x2} ${y2}`;
          }
          return (
            <g key={i}>
              <path d={d} fill="none" stroke="#6b7f7e" strokeWidth={1.3} markerEnd="url(#ah)" opacity={0.85} />
              {e.label && <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 3} fontSize={9.5} fill="#44605f" textAnchor="middle" style={{ paintOrder: "stroke", stroke: "#fff", strokeWidth: 3 }}>{cut(e.label, 22)}</text>}
            </g>
          );
        })}
        {arch.layers.flatMap((l) => l.components).map((c) => {
          const p = pos.get(c.id)!;
          return (
            <g key={c.id}>
              <title>{`${c.name} (${c.tech}): ${c.responsibility}`}</title>
              <rect x={p.x} y={p.y} width={W} height={H} rx={8} fill="#fff" stroke="#0b6b6b" strokeWidth={1.4} />
              <text x={p.x + W / 2} y={p.y + 23} fontSize={12} fontWeight={700} fill="#16302f" textAnchor="middle">{cut(c.name, 24)}</text>
              <text x={p.x + W / 2} y={p.y + 41} fontSize={10.5} fill="#44605f" textAnchor="middle">{cut(c.tech, 28)}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
