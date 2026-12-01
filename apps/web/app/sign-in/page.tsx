import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getToken } from "next-auth/jwt";
import { auth } from "@/auth";
import { MOCK_USERS, ROLE_LABELS } from "@krama/shared";
import { devSignIn, entraSignIn } from "@/app/actions";
import { KramaIcon } from "@/components/brand";

const API_URL = process.env.KRAMA_API_URL ?? "http://localhost:4000";

/** True only when the session's API token is still accepted (the person may since have been switched off). */
async function sessionStillValid(): Promise<boolean> {
  const h = await headers();
  const secureCookie = (process.env.AUTH_URL ?? "").startsWith("https://");
  const jwt = await getToken({ req: { headers: h }, secret: process.env.AUTH_SECRET, secureCookie });
  if (!jwt?.apiToken) return false;
  try {
    const res = await fetch(`${API_URL}/api/auth/me`, { headers: { authorization: `Bearer ${jwt.apiToken}` }, cache: "no-store" });
    return res.ok;
  } catch {
    return false;
  }
}

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  // Go straight in only with a session the API still accepts; otherwise show sign-in (no redirect loop).
  const stale = Boolean((await auth())?.user) && !(await sessionStillValid());
  if ((await auth())?.user && !stale) redirect("/projects");
  const { error } = await searchParams;
  const entra = Boolean(process.env.AUTH_MICROSOFT_ENTRA_ID_ID);
  const dev = process.env.NEXT_PUBLIC_DEV_LOGIN === "true";

  return (
    <main style={{ minHeight: "100vh", display: "grid", gridTemplateColumns: "minmax(0,1fr) minmax(0,1fr)" }} className="signin">
      <section style={{ background: "#1e2226", color: "#fff", padding: "48px 56px", display: "flex", flexDirection: "column", justifyContent: "center", gap: 20 }}>
        <div className="row" style={{ gap: 12 }}>
          <KramaIcon size={48} />
          <span className="col" style={{ gap: 0 }}>
            <span style={{ fontWeight: 700, fontSize: 24 }}>Krama</span>
            <span style={{ fontSize: 13, color: "#9aa1a9" }}>Idealake AI Engineering Framework</span>
          </span>
        </div>
        <p style={{ fontSize: 28, fontWeight: 700, margin: 0 }}>Engineering, The Intelligent Way.</p>
        <p style={{ color: "#c9ced4", margin: 0, maxWidth: 460 }}>Requirements, specifications, guardrails and testing for every Idealake project, in one governed flow.</p>
      </section>
      <section style={{ display: "flex", alignItems: "center", justifyContent: "center", padding: 32 }}>
        <div className="card col" style={{ width: "100%", maxWidth: 420, gap: 16, padding: 28 }}>
          <h1 style={{ fontSize: 22 }}>Sign in</h1>
          <p className="muted small" style={{ margin: 0 }}>Use your Idealake Microsoft account. Krama does not have its own passwords.</p>
          {stale && !error && <div role="status" className="notice warn">Your previous session has ended. Sign in again.</div>}
          {error && (
            <div role="alert" className="notice err">
              {error === "AccessDenied"
                ? "Access is limited to Idealake accounts. Sign in with your @idealake.com account."
                : error === "CredentialsSignin"
                  ? "This email has not been given access. Ask the Super Admin to add it in Access administration."
                  : "Sign-in did not complete. Try again, or contact IT if it keeps failing."}
            </div>
          )}
          <form action={entraSignIn}>
            <button className="btn primary" style={{ width: "100%" }} disabled={!entra} aria-disabled={!entra}>
              Sign in with Microsoft
            </button>
          </form>
          {!entra && <p className="tiny muted" style={{ margin: 0 }}>Microsoft sign-in is not set up on this machine (AUTH_MICROSOFT_ENTRA_ID_* in .env).</p>}
          <p className="tiny muted" style={{ margin: 0 }}>Only @idealake.com accounts can sign in. Your role decides what you can see and change.</p>
          {dev && (
            <form action={devSignIn} className="col" style={{ borderTop: "1px solid var(--line)", paddingTop: 16 }}>
              <span className="chip warn" style={{ alignSelf: "flex-start" }}>Local development only</span>
              <label className="f">
                Work email
                <input name="email" type="email" className="input" required autoComplete="email" placeholder="firstname.lastname@idealake.com" />
              </label>
              <span className="tiny muted">Only emails the Super Admin has added in Access administration can sign in.</span>
              <button className="btn">Continue</button>
            </form>
          )}
          {dev && (
            <details className="col" style={{ borderTop: "1px solid var(--line)", paddingTop: 12 }}>
              <summary className="small" style={{ cursor: "pointer", fontWeight: 600 }}>Test accounts: one per role (development and testing only)</summary>
              <form action={devSignIn} className="col" style={{ gap: 6, marginTop: 10 }}>
                {MOCK_USERS.map((m) => (
                  <button key={m.email} name="email" value={m.email} className="btn sm" style={{ justifyContent: "space-between" }}>
                    <span>{ROLE_LABELS[m.role]}</span><span className="tiny muted">{m.email}</span>
                  </button>
                ))}
              </form>
              <span className="tiny muted" style={{ display: "block", marginTop: 8 }}>These accounts work only while developer sign-in is on (AUTH_DEV_LOGIN=true). A Super Admin adds them to projects from each project&apos;s team page. Switch developer sign-in off before go-live.</span>
            </details>
          )}
        </div>
      </section>
    </main>
  );
}
