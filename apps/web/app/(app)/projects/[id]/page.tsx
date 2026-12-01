import { redirect } from "next/navigation";
import { pagesInScope, type ProjectPage } from "@krama/shared";
import { NotFound } from "@/components/ui";
import { load } from "@/lib/api";

const PAGE: Record<string, ProjectPage> = { INTAKE: "intake", BRD: "brd", CLIENT_SIGNOFF: "audit", FSD: "fsd", DESIGN: "design", API_SPEC: "api-spec", STACK: "stack", DEVELOPMENT: "development", TESTING: "testing" };

export default async function ProjectHome({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const p = await load<{ currentPhase: string; projectType: string; brandFlow: string | null }>(`/projects/${id}`);
  if (!p) return <NotFound />;
  const scope = pagesInScope(p);
  let page: ProjectPage = PAGE[p.currentPhase] ?? "intake";
  if (page === "brd" && scope.includes("brand-brief")) page = "brand-brief";
  redirect(`/projects/${id}/${scope.includes(page) ? page : "intake"}`);
}
