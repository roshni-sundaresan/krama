"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

export interface VisualScreen { id: string; title: string; has: boolean }
type Step = (dsnId: string, feedback?: string) => Promise<{ ok: boolean; error?: string; html?: string }>;

/**
 * Draws the look of the screens one at a time, then the next, with progress. Each screen is its own model run on the
 * person's key; the page refreshes after every screen so the new preview shows up straight away. Stop at any time.
 */
export function DrawScreens({ screens, step, run, setRun }: { screens: VisualScreen[]; step: Step; run?: { active: boolean; heartbeat: string; total: number }; setRun: (active: boolean, total: number) => Promise<void> }) {
  const router = useRouter();
  const stop = useRef(false);
  const [state, setState] = useState<{ running: boolean; i: number; total: number; title: string; done: number; error?: string; finished?: boolean }>({ running: false, i: 0, total: 0, title: "", done: 0 });
  const [drawn, setDrawn] = useState<{ id: string; title: string; html: string }[]>([]);
  const todo = screens.filter((s) => !s.has && !drawn.some((d) => d.id === s.id));

  async function go(list: VisualScreen[]) {
    stop.current = false;
    let done = 0;
    await setRun(true, list.length);
    for (let i = 0; i < list.length; i++) {
      if (stop.current) { await setRun(false, list.length); setState((s) => ({ ...s, running: false })); return; }
      const sc = list[i]!;
      setState({ running: true, i: i + 1, total: list.length, title: sc.title, done });
      const r: Awaited<ReturnType<Step>> = await step(sc.id).catch((e): Awaited<ReturnType<Step>> => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));
      if (!r.ok) { await setRun(false, list.length); setState({ running: false, i: i + 1, total: list.length, title: sc.title, done, error: `${sc.title}: ${r.error ?? "the model returned nothing usable"}` }); router.refresh(); return; }
      done++;
      if (r.html) setDrawn((d) => [...d.filter((x) => x.id !== sc.id), { id: sc.id, title: sc.title, html: r.html! }]);
      router.refresh();
    }
    await setRun(false, list.length);
    setState({ running: false, i: list.length, total: list.length, title: "", done, finished: true });
  }

  // An interrupted run (refresh, rebuild, closed tab) carries on by itself where it stopped; screens already drawn are kept.
  const resumed = useRef(false);
  const [wasResumed, setWasResumed] = useState(false);
  useEffect(() => {
    if (resumed.current || !run?.active || todo.length === 0) return;
    if (Date.now() - Date.parse(run.heartbeat) < 5 * 60_000) return; // another tab is still drawing
    resumed.current = true;
    setWasResumed(true);
    void go(todo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pct = state.total ? Math.round(((state.running ? state.i - 1 : state.done) / state.total) * 100) : 0;
  return (
    <section className="card col" style={{ gap: 8 }}>
      <div className="between">
        <h3 style={{ margin: 0 }}>Look and feel preview</h3>
        <span className="small muted">{screens.length - todo.length} of {screens.length} screens drawn</span>
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        Krama draws how each screen will look, one screen at a time, from the design brief and your look-and-feel notes. It works from drafts: no approval is needed. Each screen is one run on your AI key.
      </p>
      {state.running && (
        <>
          <div role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} style={{ height: 8, borderRadius: 4, background: "var(--line, #e3e8e8)", overflow: "hidden" }}>
            <div style={{ width: `${pct}%`, height: "100%", background: "var(--blue, #0b6b6b)", transition: "width .3s" }} />
          </div>
          <p className="small" style={{ margin: 0 }}>Drawing screen {state.i} of {state.total}: <b>{state.title}</b> ({state.done} done). This takes a minute or so per screen.</p>
        </>
      )}
      {wasResumed && state.running && <div className="notice small">Resumed after an interruption: the screens already drawn were kept; carrying on with the rest.</div>}
      {state.error && <div className="notice warn small"><b>Stopped.</b> {state.error}</div>}
      {state.finished && <div className="notice small">All {state.total} screens drawn.</div>}
      {screens.some((x) => x.has && !drawn.some((d) => d.id === x.id)) && (
        <div className="col" style={{ gap: 4 }}>
          <b className="small">Already drawn — jump to the preview</b>
          <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
            {screens.filter((x) => x.has && !drawn.some((d) => d.id === x.id)).map((x) => <a key={x.id} className="btn sm" href={`#${x.id}`} title={x.title}>{x.id} · {x.title.length > 28 ? `${x.title.slice(0, 28)}…` : x.title} ↓</a>)}
          </div>
        </div>
      )}
      {drawn.length > 0 && (
        <div className="col" style={{ gap: 6 }}>
          <b className="small">Drawn in this run — open one to see how it looks</b>
          {drawn.map((d) => (
            <details key={d.id} className="card" style={{ padding: 8 }}>
              <summary className="small" style={{ cursor: "pointer" }}>{d.id} · {d.title} <span className="tiny muted">(view preview)</span></summary>
              <div style={{ marginTop: 8 }}><ScreenPreview html={d.html} title={d.title} /></div>
            </details>
          ))}
        </div>
      )}
      <div className="row" style={{ gap: 8 }}>
        {!state.running && todo.length > 0 && <button className="btn primary" onClick={() => go(todo)}>{state.error ? "Continue with the next screens" : todo.length === screens.length ? `Draw all ${screens.length} screens, one by one` : `Draw the remaining ${todo.length} screens`}</button>}
        {!state.running && todo.length === 0 && screens.length > 0 && <button className="btn" onClick={() => go(screens)}>Redraw all screens</button>}
        {state.running && <button className="btn" onClick={() => { stop.current = true; }}>Stop after this screen</button>}
      </div>
    </section>
  );
}

const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><meta name="viewport" content="width=device-width,initial-scale=1">`;

/** Renders the drawing to a PNG in the browser (no server round trip) at the chosen width and downloads it. */
async function png(html: string, title: string, width: number) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const probe = document.createElement("iframe");
  probe.setAttribute("sandbox", "allow-same-origin");
  probe.style.cssText = `position:fixed;left:-9999px;top:0;width:${width}px;height:800px;border:0`;
  probe.srcdoc = html;
  document.body.appendChild(probe);
  await new Promise((r) => { probe.onload = () => r(null); });
  const height = Math.min(Math.max(probe.contentDocument?.documentElement.scrollHeight ?? 800, 400), 6000);
  probe.remove();
  doc.documentElement.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
  const xhtml = new XMLSerializer().serializeToString(doc.documentElement);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${xhtml}</foreignObject></svg>`;
  const img = new Image();
  await new Promise((res, rej) => { img.onload = () => res(null); img.onerror = () => rej(new Error("the browser could not draw it")); img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`; });
  const canvas = document.createElement("canvas");
  canvas.width = width * 2; canvas.height = height * 2;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(2, 2); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, width, height); ctx.drawImage(img, 0, 0);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  if (!blob) throw new Error("the image could not be saved");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "screen"}-${width}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/** The drawn screen in a locked-down frame (no scripts, no network), with a desktop / phone width switch. */
export function ScreenPreview({ html, title }: { html: string; title: string }) {
  const [w, setW] = useState<"desktop" | "tablet" | "phone">("desktop");
  const width = w === "desktop" ? 1280 : w === "tablet" ? 768 : 390;
  const [box, setBox] = useState(0);
  const scale = box && width > box ? box / width : 1;
  return (
    <div className="col" style={{ gap: 6 }}>
      <div className="row" style={{ gap: 6 }}>
        <button type="button" className="btn sm" onClick={() => png(html, title, width).catch((e) => alert(`Could not make the PNG in this browser (${e instanceof Error ? e.message : e}). Use Export → Drawn screens instead.`))} title="Saves this screen as an image you can drag into Figma">Download PNG</button>
        {(["desktop", "tablet", "phone"] as const).map((k) => <button key={k} type="button" className={`btn sm${w === k ? " primary" : ""}`} onClick={() => setW(k)}>{k}</button>)}
      </div>
      <div ref={(el) => { if (el && el.clientWidth !== box) setBox(el.clientWidth); }} style={{ width: "100%", height: 520 * scale + 2, overflow: "hidden", border: "1px solid var(--line, #d7dede)", borderRadius: 8, background: "#fff" }}>
        <iframe title={`${title} preview`} sandbox="" srcDoc={CSP + html} style={{ width, height: 520 / scale, border: 0, transform: `scale(${scale})`, transformOrigin: "0 0", display: "block" }} />
      </div>
    </div>
  );
}
