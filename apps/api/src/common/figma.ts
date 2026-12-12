// Figma hand-off for a UI/UX design: a ZIP with a local Figma plugin (manifest.json + code.js) that builds one
// frame per screen from the Krama design briefs, the design data itself, and a short README.
// Figma's REST API cannot create a file, so the export ships a development plugin the designer imports once.
import AdmZip from "adm-zip";
import { designBasisLabel, type DesignContent } from "@krama/shared";

interface FigmaExportInput {
  projectName: string;
  projectCode: string;
  version: number;
  status: string;
  content: DesignContent;
}

const PLUGIN_CODE = `// Krama UI/UX design export. Generated from Krama; rebuild the export to refresh this file.
// Run in Figma desktop: Plugins -> Development -> Import plugin from manifest... -> manifest.json -> "Krama design export".
var DESIGN = __DESIGN__;

var INK = { r: 0.06, g: 0.13, b: 0.25 };
var MUTED = { r: 0.29, g: 0.35, b: 0.46 };
var BLUE = { r: 0.12, g: 0.44, b: 0.85 };
var PAPER = { r: 1, g: 1, b: 1 };
var LINE = { r: 0.84, g: 0.87, b: 0.93 };

function solid(color) {
  return [{ type: "SOLID", color: color }];
}

function addText(parent, chars, size, color, font) {
  var t = figma.createText();
  t.fontName = font;
  t.fontSize = size;
  t.characters = chars;
  t.fills = solid(color);
  parent.appendChild(t);
  t.layoutAlign = "STRETCH";
  t.textAutoResize = "HEIGHT";
  return t;
}

function makeFrame(name, x) {
  var f = figma.createFrame();
  f.name = name;
  f.layoutMode = "VERTICAL";
  f.primaryAxisSizingMode = "AUTO";
  f.counterAxisSizingMode = "FIXED";
  f.itemSpacing = 14;
  f.paddingTop = 32;
  f.paddingBottom = 32;
  f.paddingLeft = 32;
  f.paddingRight = 32;
  f.cornerRadius = 16;
  f.fills = solid(PAPER);
  f.strokes = solid(LINE);
  f.strokeWeight = 1;
  f.resize(1200, 100);
  f.x = x;
  f.y = 0;
  return f;
}

function statesLine(s) {
  var names = ["empty", "loading", "error", "success"];
  var on = [];
  for (var i = 0; i < names.length; i++) {
    if (s.states && s.states[names[i]]) on.push(names[i]);
  }
  return "States: " + (on.length ? on.join(", ") : "none recorded") + "  ·  Tokens only: " + (s.tokensOnly ? "yes" : "no");
}

(async function () {
  var regular = { family: "Inter", style: "Regular" };
  var bold = { family: "Inter", style: "Bold" };
  try {
    await figma.loadFontAsync(regular);
  } catch (e) {
    regular = { family: "Roboto", style: "Regular" };
    bold = { family: "Roboto", style: "Bold" };
    await figma.loadFontAsync(regular);
  }
  try {
    await figma.loadFontAsync(bold);
  } catch (e2) {
    bold = regular;
  }

  var page = figma.createPage();
  page.name = "Krama — UI/UX v" + DESIGN.version;
  figma.currentPage = page;

  var cover = makeFrame("Cover — " + DESIGN.project.name, 0);
  addText(cover, DESIGN.project.name + " — UI/UX design v" + DESIGN.version, 28, INK, bold);
  addText(cover, DESIGN.project.code + " · " + DESIGN.status.replace(/_/g, " ").toLowerCase() + " · built from " + DESIGN.basis, 13, MUTED, regular);
  addText(cover, "Design system: " + (DESIGN.designSystem || "not linked"), 13, MUTED, regular);
  addText(cover, "Linked Figma file: " + (DESIGN.figmaFile || "none"), 13, MUTED, regular);
  addText(cover, "Each frame below is the design brief for one screen: layout, components, content, interactions, states and accessibility notes. Imported from Krama.", 13, MUTED, regular);

  var screens = DESIGN.screens || [];
  if (!screens.length) {
    var empty = makeFrame("No screens yet", 1300);
    addText(empty, "No screens in this version", 22, INK, bold);
    addText(empty, "Add the screens in Krama, then export this package again.", 13, MUTED, regular);
  }
  for (var i = 0; i < screens.length; i++) {
    var s = screens[i];
    var f = makeFrame(s.id + " · " + s.scrId + " · " + s.title, (i + 1) * 1300);
    addText(f, s.id + " · " + s.title, 24, INK, bold);
    addText(f, s.scrId + "  ·  " + (s.ready ? "ready for hand-off" : "in design"), 13, BLUE, regular);
    addText(f, statesLine(s), 12, MUTED, regular);
    if (s.brief) {
      var lines = String(s.brief).split("\\n");
      for (var k = 0; k < lines.length; k++) {
        if (lines[k].trim()) addText(f, lines[k], 14, INK, regular);
      }
    } else {
      addText(f, "No design brief recorded yet.", 14, MUTED, regular);
    }
    addText(f, "Accessibility: " + (s.a11yNotes || "no notes recorded"), 13, MUTED, regular);
    if (s.link) addText(f, "Design frame: " + s.link, 12, BLUE, regular);
    if (s.prototypeLink) addText(f, "Prototype: " + s.prototypeLink, 12, BLUE, regular);
  }

  figma.viewport.scrollTo({ x: 0, y: 0, zoom: 0.15 });
  figma.closePlugin("Krama: " + (screens.length || "no") + " screen frame(s) added on a new page");
})().catch(function (e) {
  figma.closePlugin("Krama export failed: " + e.message);
});
`;

const MANIFEST = JSON.stringify(
  {
    name: "Krama design export",
    id: "krama-design-export",
    api: "1.0.0",
    main: "code.js",
    editorType: ["figma"],
  },
  null,
  2,
);

/** The ZIP the designer unpacks and imports in Figma, plus the same design data for other tools. */
export function figmaDesignPackage({ projectName, projectCode, version, status, content }: FigmaExportInput) {
  const basis = designBasisLabel(content);
  const payload = {
    project: { name: projectName, code: projectCode },
    version,
    status,
    basis,
    designSystem: content.designSystem ?? null,
    figmaFile: content.figmaFile ?? null,
    screens: content.screens.map((s) => ({
      id: s.id,
      scrId: s.scrId,
      title: s.title,
      brief: s.brief ?? null,
      a11yNotes: s.a11yNotes,
      states: s.states,
      tokensOnly: s.tokensOnly,
      ready: s.ready,
      link: s.link ?? null,
      prototypeLink: s.prototypeLink ?? null,
    })),
  };
  const code = PLUGIN_CODE.replace("__DESIGN__", JSON.stringify(payload, null, 2));
  const readme = [
    `Krama — UI/UX design v${version}`,
    `${projectName} (${projectCode}) · status ${status.replace(/_/g, " ").toLowerCase()}`,
    `Built from: ${basis}`,
    `Design system: ${content.designSystem ?? "not linked"}`,
    `Linked Figma file: ${content.figmaFile ?? "none"}`,
    "",
    "How to use",
    "1. Unzip this package.",
    "2. In the Figma desktop app, open the file the design belongs to.",
    "3. Plugins → Development → Import plugin from manifest… and choose manifest.json.",
    "4. Run “Krama design export” (Plugins → Development).",
    `5. The plugin adds a page “Krama — UI/UX v${version}” with a frame per screen (${content.screens.length}).`,
    "",
    "The plugin writes the design briefs only: colours, type and spacing come from your design system and token library.",
    "design.json holds the same data if you want to drive another tool.",
  ].join("\n");

  const zip = new AdmZip();
  zip.addFile("manifest.json", Buffer.from(MANIFEST, "utf8"));
  zip.addFile("code.js", Buffer.from(code, "utf8"));
  zip.addFile("design.json", Buffer.from(JSON.stringify(payload, null, 2), "utf8"));
  zip.addFile("README.txt", Buffer.from(readme, "utf8"));
  return { name: `${projectCode}_UIUX_Design_v${version}_figma-plugin.zip`, type: "application/zip", body: zip.toBuffer() };
}
const slug = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "screen";
const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/**
 * The drawn screens as a ZIP: one self-contained HTML file per screen (open it in a browser, or import it into Figma
 * with an HTML-to-Figma plugin), a gallery page, and the design data. Only screens that have a drawing are included.
 */
export function visualsPackage({ projectName, projectCode, version, content }: Pick<FigmaExportInput, "projectName" | "projectCode" | "version" | "content">) {
  const drawn = content.screens.filter((s) => s.visual?.html && /<body/i.test(s.visual.html));
  const zip = new AdmZip();
  const files: { id: string; title: string; file: string }[] = [];
  for (const s of drawn) {
    const file = `screens/${s.id}-${slug(s.title)}.html`;
    const html = s.visual!.html;
    const withMeta = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => `${m}<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`) : `<meta charset="utf-8">${html}`;
    zip.addFile(file, Buffer.from(withMeta, "utf8"));
    files.push({ id: s.id, title: s.title, file });
  }
  const gallery = `<!doctype html><meta charset="utf-8"><title>${esc(projectName)} — screens v${version}</title><style>body{font:16px system-ui;margin:32px;color:#16302f}a{color:#0b6b6b}li{margin:6px 0}</style><h1>${esc(projectName)} (${esc(projectCode)}) — drawn screens, design v${version}</h1><ul>${files.map((f) => `<li><a href="${f.file}">${esc(f.id)} · ${esc(f.title)}</a></li>`).join("")}</ul>`;
  zip.addFile("index.html", Buffer.from(gallery, "utf8"));
  zip.addFile("design.json", Buffer.from(JSON.stringify({ project: { name: projectName, code: projectCode }, version, lookAndFeel: content.lookAndFeel ?? null, designSystem: content.designSystem ?? null, screens: files }, null, 2), "utf8"));
  zip.addFile("README.txt", Buffer.from([
    `Krama — drawn screens, design v${version}`,
    `${projectName} (${projectCode}) · ${files.length} of ${content.screens.length} screens drawn`,
    "",
    "Get them into Figma (pick one)",
    "A. Images: in Krama, open a screen and press “Download PNG”, then drag the PNGs onto a Figma page. Quickest, but flat images.",
    "B. Editable layers: in Figma, install an HTML-to-Figma plugin (for example “html.to.design”), then import each .html file in the screens folder. Text, colours and layout become Figma layers.",
    "C. Open index.html in a browser to review every screen before importing.",
    "",
    "The HTML has no scripts and no external files, so it imports the same way everywhere.",
    "Colours, fonts and spacing are CSS variables at the top of each file, so they can be mapped to your Figma styles.",
  ].join("\n"), "utf8"));
  return { name: `${slug(projectCode)}-screens-v${version}.zip`, type: "application/zip", body: zip.toBuffer(), count: files.length };
}
