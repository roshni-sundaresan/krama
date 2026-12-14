import Link from "next/link";
import { Chip } from "@/components/ui";

/** The page's two views: the document itself, and its blocking guardrail issues on their own tab. */
export function IssuesTabs({ base, active, blocking }: { base: string; active: "doc" | "issues"; blocking: number }) {
  const issues = `${base}${base.includes("?") ? "&" : "?"}view=issues`;
  return (
    <nav className="row" style={{ gap: 6, borderBottom: "1px solid var(--line)", paddingBottom: 8 }} aria-label="Page views">
      <Link className={`btn sm${active === "doc" ? " primary" : ""}`} href={base} aria-current={active === "doc" ? "page" : undefined}>Document</Link>
      <Link className={`btn sm${active === "issues" ? " primary" : ""}`} href={issues} aria-current={active === "issues" ? "page" : undefined}>
        Blocking issues {blocking > 0 ? <Chip tone="block">{blocking}</Chip> : <Chip tone="ok">none</Chip>}
      </Link>
    </nav>
  );
}

/** Shown on the document view while blocking issues stop it being sent for approval. */
export function BlockedNote({ base, blocking, what }: { base: string; blocking: number; what: string }) {
  if (!blocking) return null;
  return (
    <div className="notice warn between" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      <span className="small"><b>Cannot be sent for approval yet:</b> {blocking} blocking issue{blocking === 1 ? "" : "s"} on the {what}.</span>
      <Link className="btn sm primary" href={`${base}${base.includes("?") ? "&" : "?"}view=issues`}>Fix the blocking issues →</Link>
    </div>
  );
}
