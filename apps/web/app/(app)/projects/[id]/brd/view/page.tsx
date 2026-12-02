import Link from "next/link";
import { outOfScope } from "@/components/scope";
import { DocView, type RenderDoc, type VersionRow } from "@/components/doc-view";
import { Flash, NotFound, PageHead, one, type SP } from "@/components/ui";
import { api, load } from "@/lib/api";
import { requireUser } from "@/lib/session";

/** The whole BRD, read inline, with every earlier version. */
export default async function BrdViewPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const blocked = await outOfScope(id, "brd");
  if (blocked) return blocked;
  await requireUser();
  const ws = await load<{ project: { name: string }; versions: VersionRow[] }>(`/projects/${id}/brd`);
  if (!ws) return <NotFound />;
  const versions = ws.versions.filter((v) => v.status !== "DRAFTING");
  const docId = one((await searchParams).doc) ?? versions[0]?.id;
  if (!docId) return (<><PageHead eyebrow={`${ws.project.name} · Requirements`} title="BRD" /><p className="muted">No BRD yet. <Link href={`/projects/${id}/intake`}>Generate it from the intake pack.</Link></p></>);
  const doc = await api<RenderDoc>(`/documents/${docId}/export?format=json`);
  return (
    <>
      <PageHead eyebrow={`${ws.project.name} · Requirements`} title="Read the BRD">
        <Link className="btn" href={`/projects/${id}/brd`}>Back to BRD workspace</Link>
        <Link className="btn" href={`/projects/${id}/fsd/view`}>Read the FSD</Link>
      </PageHead>
      <Flash searchParams={searchParams} />
      <DocView
        doc={doc}
        versions={versions}
        currentId={docId}
        viewHref={(d) => `/projects/${id}/brd/view?doc=${d}`}
        downloads={[
          { label: "BRD · Word", hint: ".docx", path: `/documents/${docId}/export?format=docx` },
          { label: "BRD · PDF", hint: ".pdf", path: `/documents/${docId}/export?format=pdf` },
          { label: "BRD · Markdown", hint: ".md", path: `/documents/${docId}/export?format=md` },
          { label: "BRD + FSD · Word", hint: ".zip", path: `/projects/${id}/documents/bundle?format=docx` },
          { label: "BRD + FSD · PDF", hint: ".zip", path: `/projects/${id}/documents/bundle?format=pdf` },
        ]}
      />
    </>
  );
}
