"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { signOutAction } from "@/app/actions";
import { KramaIcon } from "@/components/brand";
import { pagesInScope, PROJECT_PAGES, PROJECT_TYPE_LABELS, type ProjectType } from "@krama/shared";

const PROJECT_KEYS = new Set<string>(PROJECT_PAGES);

interface Item { key: string; label: string; role?: string; href?: string; later?: boolean }

export function Nav({ user, projects }: { user: { name: string; roleLabel: string; canAll?: boolean; mock?: boolean }; projects: { id: string; code: string; name: string; clientName: string; projectType?: string; brandFlow?: string | null }[] }) {
  const path = usePathname();
  // Close open dropdowns (menus, multi-selects) on an outside click or Escape.
  useEffect(() => {
    const close = (e: Event) => {
      document.querySelectorAll<HTMLDetailsElement>("details.menu[open], details.ms[open]").forEach((d) => {
        if (e instanceof KeyboardEvent ? e.key === "Escape" : !d.contains(e.target as Node)) d.open = false;
      });
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("click", close); document.removeEventListener("keydown", close); };
  }, []);
  const m = path.match(/^\/projects\/([^/]+)\/?([^/]*)/);
  const projectId = m && m[1] !== "new" ? m[1] : null;
  const project = projectId ? projects.find((p) => p.id === projectId) : undefined;
  const p = (s: string) => (projectId ? `/projects/${projectId}/${s}` : undefined);

  const canAll = !!user.canAll;
  const groups: { label: string; items: Item[] }[] = [
    { label: "Overview", items: [{ key: "projects", label: canAll ? "All projects" : "My projects", href: "/projects" }, { key: "library", label: "Blueprints & guardrails", href: "/library" }, { key: "approvals-inbox", label: "Pending approvals", href: "/approvals" }, { key: "overview", label: "Project overview", href: projectId ? `/projects/${projectId}` : undefined }, { key: "approvals", label: "Approvals", href: p("approvals") }, { key: "team", label: "Project team", href: p("team") }, { key: "memory", label: "Krama memory", href: "/memory" }] },
    {
      label: "Requirements",
      items: [
        { key: "intake", label: "Intake pack", role: "BA", href: p("intake") },
        { key: "brd", label: "BRD", role: "BA", href: p("brd") },
        { key: "brand-brief", label: "Brand brief", role: "BA", href: p("brand-brief") },
        { key: "audit", label: "Deep Audit & approval", role: "BA Lead", href: p("audit") },
      ],
    },
    {
      label: "Specification",
      items: [
        { key: "fsd", label: "FSD", role: "BA", href: p("fsd") },
        { key: "documents", label: "Review & download", role: "BA", href: p("documents") },
        { key: "design", label: "UI/UX design", role: "UI/UX Lead", href: p("design") },
        { key: "api-spec", label: "API specification", role: "Tech Architect", href: p("api-spec") },
      ],
    },
    {
      label: "Build",
      items: [
        { key: "stack", label: "Tech stack & guardrails", role: "Tech Architect", href: p("stack") },
        { key: "development", label: "Development", role: "Developer", href: p("development") },
      ],
    },
    {
      label: "Quality",
      items: [
        { key: "test-cases", label: "Test case generator", role: "Lead Tester", href: p("test-cases") },
        { key: "testing", label: "Testing tracker", role: "Lead Tester", href: p("testing") },
      ],
    },
    { label: "Admin", items: [{ key: "guardrails", label: "Guardrail management", role: "Tech Architect · leads", href: "/guardrails" }, { key: "access", label: "Access administration", role: "Super Admin", href: "/access" }] },
  ];

  // With a project open, show only the phases that are part of its engagement type.
  const scope = project ? (pagesInScope(project) as string[]) : null;
  const shown = groups
    .map((g) => ({ ...g, items: g.items.filter((it) => (it.key === "team" || it.key === "overview" || it.key === "approvals" ? !!project : it.key === "documents" ? !!scope?.includes("brd") : !PROJECT_KEYS.has(it.key) || (scope ? scope.includes(it.key) : it.key !== "brand-brief"))) }))
    .filter((g) => g.items.length > 0);

  const active = (it: Item) =>
    it.key === "projects" ? path === "/projects" || path === "/projects/new" : it.key === "overview" ? path === it.href : it.href ? path === it.href || path.startsWith(`${it.href}/`) : false;

  return (
    <nav aria-label="Krama" className="side">
      <Link href="/projects" className="row" style={{ gap: 10, padding: "0 8px", color: "var(--ink)" }}>
        <KramaIcon size={34} />
        <span className="col" style={{ gap: 0 }}>
          <span style={{ fontWeight: 700, fontSize: 18 }}>Krama</span>
          <span style={{ fontSize: 11, color: "var(--side-muted)" }}>Idealake AI Engineering Framework</span>
        </span>
      </Link>
      <div style={{ background: "var(--teal-soft)", border: "1px solid var(--line)", borderRadius: 8, padding: "10px 12px", display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 11, color: "var(--side-muted)" }}>Project</span>
        <span style={{ fontSize: 14, fontWeight: 600 }}>{project ? project.name : "No project open"}</span>
        <span style={{ fontSize: 11, color: "var(--side-muted)" }}>{project ? `${project.code} · ${project.clientName}` : "Open a project to see its phases"}</span>
        {project?.projectType && project.projectType !== "STANDARD" && <span style={{ fontSize: 11, color: "var(--blue)", fontWeight: 600 }}>{PROJECT_TYPE_LABELS[project.projectType as ProjectType]}{project.projectType === "BRAND_REFRESH" ? ` · ${project.brandFlow === "FULL" ? "full flow" : "light flow"}` : ""}</span>}
      </div>
      {shown.map((g) => (
        <div key={g.label} className="col" style={{ gap: 2 }}>
          <span className="navgroup">{g.label}</span>
          {g.items.map((it) =>
            it.href && !it.later ? (
              <Link key={it.key} href={it.href} className={`navlink ${active(it) ? "on" : ""}`} aria-current={active(it) ? "page" : undefined}>
                <span>{it.label}</span>
                {it.role && <span className="r">{it.role}</span>}
              </Link>
            ) : (
              <span key={it.key} className="navlink off" aria-disabled="true" title={it.later ? "Coming in the next release" : "Open a project first"}>
                <span>{it.label}</span>
                {it.role && <span className="r">{it.role}</span>}
              </span>
            ),
          )}
        </div>
      ))}
      <div style={{ marginTop: "auto", borderTop: "1px solid var(--line)", padding: "14px 10px 0", display: "flex", flexDirection: "column", gap: 4 }}>
        <span style={{ fontSize: 11, color: "var(--side-muted)" }}>Signed in{user.mock && <span className="chip warn" style={{ marginLeft: 6, padding: "1px 8px", fontSize: 10 }}>Test account</span>}</span>
        <Link href="/profile" style={{ fontSize: 14, fontWeight: 600, color: path === "/profile" ? "var(--blue-d)" : "var(--ink)" }} title="My profile">{user.name}</Link>
        <span style={{ fontSize: 12, color: "var(--side-muted)" }}>{user.roleLabel}</span>
        <div className="row" style={{ gap: 6, marginTop: 6 }}>
          <Link href="/profile" className="btn sm">My profile</Link>
          <form action={signOutAction}><button className="btn sm">Sign out</button></form>
        </div>
        <Link href="/privacy" style={{ fontSize: 11, color: "var(--side-muted)", marginTop: 4 }}>Privacy policy</Link>
      </div>
    </nav>
  );
}

/** Refreshes server data every few seconds while a background job runs. */
export function AutoRefresh({ every = 2000 }: { every?: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), every);
    return () => clearInterval(t);
  }, [router, every]);
  return null;
}
