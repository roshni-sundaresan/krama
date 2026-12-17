import { NextResponse, type NextRequest } from "next/server";
import { post } from "@/lib/api";

/** Where GitHub or Microsoft sends the developer back after they approve Krama (the "Connect your account" option). */
export async function GET(req: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const q = req.nextUrl.searchParams;
  const base = process.env.AUTH_URL ?? req.nextUrl.origin;
  let result: { returnTo: string; ok?: string; error?: string } = { returnTo: "/", error: q.get("error_description") ?? "The sign-in was cancelled." };
  const code = q.get("code");
  const state = q.get("state");
  if ((provider === "github" || provider === "azure") && code && state) {
    try {
      result = await post<typeof result>(`/git/oauth/${provider}/callback`, { code, state });
    } catch (e) {
      result = { returnTo: "/", error: e instanceof Error ? e.message : "Could not finish connecting the account." };
    }
  }
  const dest = new URL(result.returnTo, base);
  dest.searchParams.set(result.error ? "error" : "ok", result.error ?? result.ok ?? "Connected.");
  dest.hash = "repo";
  return NextResponse.redirect(dest);
}
