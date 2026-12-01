import Link from "next/link";
import { pagesInScope, PROJECT_TYPE_LABELS, type ProjectPage, type ProjectType } from "@krama/shared";
import { PageHead } from "@/components/ui";
import { load } from "@/lib/api";

const NAMES: Record<ProjectPage, string> = {
  intake: "Intake", brd: "BRD", audit: "Deep Audit & approval", "brand-brief": "Brand brief", fsd: "FSD", design: "UI/UX design",
  "api-spec": "API specification", stack: "Tech stack & guardrails", development: "Development", "test-cases": "Test cases", testing: "Testing tracker",
};

/** For a phase outside the project's engagement type, the page to show instead; null when the phase is in scope. */
export async function outOfScope(projectId: string, page: ProjectPage) {
  const p = await load<{ name: string; projectType: ProjectType; brandFlow: string | null }>(`/projects/${projectId}`);
  if (!p || pagesInScope(p).includes(page)) return null;
  const first = pagesInScope(p).find((x) => x !== "intake") ?? "intake";
  return (
    <>
      <PageHead eyebrow={p.name} title={NAMES[page]} />
      <section className="card col" style={{ maxWidth: 760 }}>
        <h2>Not part of this project</h2>
        <p className="muted" style={{ margin: 0 }}>
          This is a <b>{PROJECT_TYPE_LABELS[p.projectType].toLowerCase()}</b>{p.projectType === "BRAND_REFRESH" && p.brandFlow !== "FULL" ? " on the light flow" : ""} project, so {NAMES[page]} is not in its scope.
        </p>
        <Link className="btn" href={`/projects/${projectId}/${first}`} style={{ alignSelf: "flex-start" }}>Open {NAMES[first]}</Link>
      </section>
    </>
  );
}
