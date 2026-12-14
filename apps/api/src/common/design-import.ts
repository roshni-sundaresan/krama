import AdmZip from "adm-zip";
import { cleanVisualHtml } from "./visual.js";

/** One screen read from an upload, ready to store as a viewable look. */
export interface UploadedScreen { id?: string; title: string; html: string; source: string }

const IMAGES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml" };
const MAX_HTML = 600_000;
const MAX_IMAGE = 3 * 1024 * 1024;
const MAX_TOTAL = 40 * 1024 * 1024;
const MAX_SCREENS = 60;
const MAX_ENTRIES = 400;

const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const short = (v: string) => (v.length > 80 ? `${v.slice(0, 77)}…` : v);
const ext = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
const base = (name: string) => name.split(/[\\/]/).pop() ?? name;

/** "DSN-004-loan-application.png" → { id: "DSN-004", title: "Loan application" } */
function fromFileName(name: string) {
  const stem = base(name).replace(/\.[a-z0-9]+$/i, "");
  const id = /^(DSN-\d{3,})[-_ ]/i.exec(stem)?.[1]?.toUpperCase();
  const t = stem.replace(/^DSN-\d{3,}[-_ ]/i, "").replace(/[-_]+/g, " ").trim();
  return { id, title: t ? t.charAt(0).toUpperCase() + t.slice(1) : "Uploaded screen" };
}

const wrapImage = (title: string, mime: string, data: Buffer) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>html,body{margin:0;background:#fff}img{display:block;width:100%;height:auto}</style></head><body><img alt="${esc(title)}" src="data:${mime};base64,${data.toString("base64")}"></body></html>`;

/**
 * Reads what the team uploads: the "Drawn screens" .zip exported from Krama (design.json names the screens),
 * single .html files, or exported images. Scripts, frames, forms and external files are stripped from HTML;
 * images are shown through an <img> tag only, so nothing in an upload can run.
 */
export function readDesignUploads(files: { originalname: string; buffer: Buffer }[]) {
  const screens: UploadedScreen[] = [];
  const skipped: string[] = [];
  let lookAndFeel: string | undefined;
  let designSystem: string | undefined;
  let total = 0;

  const addOne = (name: string, data: Buffer, source: string, meta?: { id?: string; title?: string }) => {
    const e = ext(name);
    const guess = fromFileName(name);
    const title = (meta?.title ?? guess.title).trim().slice(0, 200) || "Uploaded screen";
    const id = meta?.id ?? guess.id;
    total += data.length;
    if (total > MAX_TOTAL) { skipped.push(`${short(base(name))}: the upload is over 40 MB in total`); return; }
    if (screens.length >= MAX_SCREENS) { skipped.push(`${short(base(name))}: only ${MAX_SCREENS} screens at a time`); return; }
    if (e === "html" || e === "htm") {
      if (data.length > MAX_HTML) { skipped.push(`${short(base(name))}: larger than 600 KB`); return; }
      const text = data.toString("utf8");
      const t = meta?.title ?? /<title[^>]*>([^<]{1,200})/i.exec(text)?.[1]?.trim() ?? title;
      let html = cleanVisualHtml(text, MAX_HTML);
      if (!/<[a-z]/i.test(html)) { skipped.push(`${short(base(name))}: no page content`); return; }
      if (!/<body/i.test(html)) html = `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body>${html}</body></html>`;
      screens.push({ id, title: t.slice(0, 200), html, source });
    } else if (IMAGES[e]) {
      if (data.length > MAX_IMAGE) { skipped.push(`${short(base(name))}: image larger than 3 MB`); return; }
      screens.push({ id, title, html: wrapImage(title, IMAGES[e]!, data), source });
    } else {
      skipped.push(`${short(base(name))}: not a .zip, .html or image file`);
    }
  };

  for (const f of files) {
    const e = ext(f.originalname);
    if (e !== "zip") { addOne(f.originalname, f.buffer, base(f.originalname)); continue; }
    let zip: AdmZip;
    try { zip = new AdmZip(f.buffer); } catch { skipped.push(`${short(base(f.originalname))}: not a valid .zip`); continue; }
    const entries = zip.getEntries().filter((x) => !x.isDirectory && !/(^|\/)(__MACOSX|\.)/.test(x.entryName));
    if (entries.length > MAX_ENTRIES) { skipped.push(`${short(base(f.originalname))}: more than ${MAX_ENTRIES} files inside`); continue; }
    // design.json (written by Krama's "Drawn screens" export) names each screen and its file.
    const meta = new Map<string, { id?: string; title?: string }>();
    const dj = entries.find((x) => base(x.entryName).toLowerCase() === "design.json");
    if (dj && dj.header.size < 2_000_000) {
      try {
        const j = JSON.parse(dj.getData().toString("utf8")) as { lookAndFeel?: unknown; designSystem?: unknown; screens?: { id?: unknown; title?: unknown; file?: unknown }[] };
        if (typeof j.lookAndFeel === "string") lookAndFeel ??= j.lookAndFeel.slice(0, 2000);
        if (typeof j.designSystem === "string" && /^https?:\/\//i.test(j.designSystem)) designSystem ??= j.designSystem.slice(0, 500);
        for (const s of j.screens ?? []) if (typeof s.file === "string") meta.set(s.file.toLowerCase(), { id: typeof s.id === "string" && /^DSN-\d+$/i.test(s.id) ? s.id.toUpperCase() : undefined, title: typeof s.title === "string" ? s.title : undefined });
      } catch { /* an unreadable design.json is ignored: the files are still read by name */ }
    }
    for (const x of entries.sort((a, b) => a.entryName.localeCompare(b.entryName))) {
      const n = x.entryName;
      const e2 = ext(n);
      if (!(e2 === "html" || e2 === "htm" || IMAGES[e2])) continue;
      if (/^index\.html?$/i.test(n)) continue; // the gallery page, not a screen
      if (x.header.size > (IMAGES[e2] ? MAX_IMAGE : MAX_HTML)) { skipped.push(`${short(base(n))}: too large`); continue; }
      addOne(n, x.getData(), `${base(f.originalname)} › ${base(n)}`, meta.get(n.toLowerCase()));
    }
  }
  return { screens, skipped, lookAndFeel, designSystem };
}
