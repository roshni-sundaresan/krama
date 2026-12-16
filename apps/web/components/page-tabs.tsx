import Link from "next/link";
import { Chip, type Tone } from "@/components/ui";

/**
 * The views of one page (Content, Issues, Approval ...), so a page shows one job at a time.
 * The first tab is the default and carries no query; the others use ?view=<key>.
 */
export function PageTabs({ base, active, tabs, param = "view" }: { base: string; active: string; param?: string; tabs: { key: string; label: string; count?: number; tone?: Tone; hideZero?: boolean }[] }) {
  return (
    <nav className="ptabs" aria-label="Page sections">
      {tabs.map((t, i) => (
        <Link key={t.key} className={`ptab${active === t.key ? " on" : ""}`} aria-current={active === t.key ? "page" : undefined} href={i === 0 ? base : `${base}${base.includes("?") ? "&" : "?"}${param}=${t.key}`} scroll={false}>
          {t.label}
          {t.count !== undefined && !(t.hideZero && t.count === 0) && <Chip tone={t.tone ?? (t.count > 0 ? "block" : "ok")}>{t.count}</Chip>}
        </Link>
      ))}
    </nav>
  );
}
