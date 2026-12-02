import { redirect } from "next/navigation";

/** Krama chat lives in the section below the BRD, FSD, UI/UX, API specification and test-case pages. */
export default async function ChatRedirect({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/projects/${id}/brd#krama-chat`);
}
