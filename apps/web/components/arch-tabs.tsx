import Link from "next/link";

export const ARCH_TABS = [
  { key: "areas", label: "Areas and options" },
  { key: "stack", label: "Tech stack" },
  { key: "architecture", label: "Architecture" },
  { key: "inputs", label: "Inputs for Krama" },
  { key: "code", label: "Git and code" },
] as const;
export type ArchTab = (typeof ARCH_TABS)[number]["key"];

/** The Tech Architect's pages: one topic per tab, so nothing is crowded onto one page. */
export function ArchTabs({ base, active }: { base: string; active: ArchTab }) {
  return (
    <nav className="row" style={{ gap: 6, borderBottom: "1px solid var(--line)", paddingBottom: 8, flexWrap: "wrap" }} aria-label="Tech Architect pages">
      {ARCH_TABS.map((t) => (
        <Link key={t.key} className={`btn sm${active === t.key ? " primary" : ""}`} href={`${base}?tab=${t.key}`} aria-current={active === t.key ? "page" : undefined}>{t.label}</Link>
      ))}
    </nav>
  );
}
