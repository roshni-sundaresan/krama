import Link from "next/link";
import { outOfScope } from "@/components/scope";
import { DocView, type RenderDoc, type VersionRow } from "@/components/doc-view";
import { Flash, NotFound, PageHead, one, type SP } from "@/components/ui";
import { api, load } from "@/lib/api";
import { requireUser } from "@/lib/session";

/** The whole FSD, read inline, with every earlier version. */
export default async function FsdViewPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const blocked = await outOfScope(id, "fsd");
  if (blocked) return blocked;
  await requireUser();
  const ws = await load<{ project: { name: string }; versions: VersionRow[] }>(`/projects/${id}/fsd`);
  if (!ws) return <NotFound />;
  const docId = one((await searchParams).doc) ?? ws.versions[0]?.id;
  if (!docId) return (<><PageHead eyebrow={`${ws.project.name} · Specification`} title="FSD" /><p className="muted">No FSD yet. It is drafted with the BRD. <Link href={`/projects/${id}/fsd`}>Open the FSD workspace.</Link></p></>);
  const doc = await api<RenderDoc>(`/fsd/${docId}/export?format=json`);
  return (
    <>
      <PageHead eyebrow={`${ws.project.name} · Specification`} title="Read the FSD">
        <Link className="btn" href={`/projects/${id}/fsd`}>Back to FSD workspace</Link>
        <Link className="btn" href={`/projects/${id}/brd/view`}>Read the BRD</Link>
      </PageHead>
      <Flash searchParams={searchParams} />
      <DocView
        doc={doc}
        versions={ws.versions}
        currentId={docId}
        viewHref={(d) => `/projects/${id}/fsd/view?doc=${d}`}
        downloads={[
          { label: "FSD · Word", hint: ".docx", path: `/fsd/${docId}/export?format=docx` },
          { label: "FSD · PDF", hint: ".pdf", path: `/fsd/${docId}/export?format=pdf` },
          { label: "FSD · Markdown", hint: ".md", path: `/fsd/${docId}/export?format=md` },
          { label: "BRD + FSD · Word", hint: ".zip", path: `/projects/${id}/documents/bundle?format=docx` },
          { label: "BRD + FSD · PDF", hint: ".zip", path: `/projects/${id}/documents/bundle?format=pdf` },
        ]}
      />
    </>
  );
}
