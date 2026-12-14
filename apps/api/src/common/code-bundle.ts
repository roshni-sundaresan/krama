export interface CodeFile { path: string; content: string }

const MAX_FILES = 120;
const MAX_FILE = 200_000;
const MAX_TOTAL = 3_000_000;
const SECRETS = [/-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/, /\bAKIA[0-9A-Z]{16}\b/, /\bghp_[A-Za-z0-9]{30,}\b/, /\bsk-ant-[A-Za-z0-9_-]{20,}\b/, /\bxox[bpa]-[A-Za-z0-9-]{20,}\b/];

/**
 * Makes the model's files safe to store, show, zip and push: relative paths only, no .git or real .env files,
 * no obvious secrets, bounded size. Anything dropped is reported, never silently kept.
 */
export function cleanCodeFiles(raw: unknown): { files: CodeFile[]; skipped: string[] } {
  const out = new Map<string, string>();
  const skipped: string[] = [];
  let total = 0;
  for (const f of Array.isArray(raw) ? raw : []) {
    const o = (f && typeof f === "object" ? f : {}) as Record<string, unknown>;
    if (typeof o.path !== "string" || typeof o.content !== "string") continue;
    const path = o.path.replace(/\\/g, "/").replace(/^(\.\/)+/, "").replace(/^\/+/, "").trim();
    const name = path.split("/").pop() ?? "";
    const bad =
      !path || path.length > 200 || !/^[\w@.+\- /]+$/.test(path) || path.split("/").some((s) => s === ".." || s === "." || s === "" || s === ".git") ||
      /^\.env(\..+)?$/i.test(name) && !/\.(example|sample|template)$/i.test(name);
    if (bad) { skipped.push(`${path.slice(0, 80) || "(empty path)"}: not an allowed path`); continue; }
    if (o.content.length > MAX_FILE) { skipped.push(`${path}: larger than ${MAX_FILE / 1000} KB`); continue; }
    if (SECRETS.some((r) => r.test(o.content as string))) { skipped.push(`${path}: looked like it contained a secret`); continue; }
    if (!out.has(path) && out.size >= MAX_FILES) { skipped.push(`${path}: more than ${MAX_FILES} files`); continue; }
    total += o.content.length - (out.get(path)?.length ?? 0);
    if (total > MAX_TOTAL) { skipped.push(`${path}: the scaffold is larger than ${MAX_TOTAL / 1_000_000} MB`); total -= o.content.length; continue; }
    out.set(path, o.content);
  }
  return { files: [...out].map(([path, content]) => ({ path, content })), skipped };
}
