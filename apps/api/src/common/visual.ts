/**
 * Makes the model's HTML safe to store and show: no scripts, frames, forms posting out, event handlers,
 * external files or javascript: links. The page is also shown in a sandboxed frame with a strict CSP.
 */
export function cleanVisualHtml(raw: string, max = 120_000): string {
  let h = String(raw ?? "").slice(0, max);
  h = h.replace(/<!--[\s\S]*?-->/g, "");
  // Paired tags are removed with their content; void or unclosed ones (meta, link, base) only as the tag itself.
  h = h.replace(/<(script|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  h = h.replace(/<\/?(script|iframe|object|embed|link|base|meta|form)\b[^>]*>/gi, "");
  h = h.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  h = h.replace(/\s(href|src|action|formaction|xlink:href)\s*=\s*("\s*(?:javascript|data|https?:)[^"]*"|'\s*(?:javascript|data|https?:)[^']*')/gi, ' $1="#"');
  h = h.replace(/url\(\s*['"]?\s*(?:https?:|\/\/|javascript:)[^)]*\)/gi, "none");
  h = h.replace(/@import[^;]*;/gi, "");
  return h.trim();
}
