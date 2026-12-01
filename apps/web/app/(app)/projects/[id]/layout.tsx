import { load } from "@/lib/api";
import { fmtDate } from "@/lib/format";

/** Every page of a closed or cancelled project shows that it is read-only. */
export default async function ProjectLayout({ children, params }: { children: React.ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params;
  const p = await load<{ status: string; closedAt: string | null; closeReason: string | null }>(`/projects/${id}`);
  return (
    <>
      {p && p.status !== "ACTIVE" && (
        <div className="notice warn" role="status">
          <b>This project is {p.status === "CLOSED" ? "closed" : "cancelled"}{p.closedAt ? ` (${fmtDate(p.closedAt)})` : ""} and read-only.</b> {p.closeReason}
        </div>
      )}
      {children}
    </>
  );
}
