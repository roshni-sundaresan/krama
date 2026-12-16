import Link from "next/link";

export const metadata = { title: "Privacy policy — Krama" };

const UPDATED = "1 December 2026";

/** Privacy notice for Krama users and the client data handled in it. Public: linked from sign-in and the profile. */
export default function PrivacyPage() {
  return (
    <main style={{ maxWidth: 820, margin: "0 auto", padding: "40px 20px 80px", display: "flex", flexDirection: "column", gap: 18, lineHeight: 1.6 }}>
      <Link href="/profile" className="small">← Back to Krama</Link>
      <header className="col" style={{ gap: 6 }}>
        <h1>Privacy policy</h1>
        <p className="muted small" style={{ margin: 0 }}>Krama, the Idealake AI Engineering Framework · last updated {UPDATED}</p>
        <div className="notice warn">Draft for review by Idealake&apos;s legal and information security teams before Krama is rolled out.</div>
      </header>

      <Section title="1. Who this covers">
        <p>Krama is an internal Idealake tool. This policy covers Idealake employees who sign in to Krama, and the client information Idealake teams upload to it while delivering projects.</p>
      </Section>

      <Section title="2. Information about you">
        <ul>
          <li><b>Account:</b> your name, your Idealake work email, the roles a Super Admin gives you, and the projects you are added to.</li>
          <li><b>Sign-in:</b> you sign in with your Microsoft (Entra ID) Idealake account. Krama does not see or store your password. Only @idealake.com accounts are accepted.</li>
          <li><b>Activity:</b> Krama records what you do, such as approvals, sign-offs, uploads, downloads and changes, with the time. This audit log cannot be edited or deleted. It exists for accountability and for client and regulatory audits.</li>
          <li><b>Preferences:</b> your light or dark mode choice, kept in a cookie in your browser.</li>
        </ul>
      </Section>

      <Section title="3. Client information">
        <ul>
          <li>Documents uploaded to a project (SOWs, minutes, requirements, designs) are scanned for malware before they are stored.</li>
          <li>Krama looks for personal data in each document (email addresses, phone numbers, PAN and Aadhaar numbers, card and bank account numbers, and IFSC codes) and masks it. A person confirms the masking. <b>Only the masked copy is ever sent to an AI service</b> (guardrail IN-G01, which cannot be waived).</li>
          <li>Krama shows a project only to the people on its team, and to Super Admins.</li>
          <li>Files are stored on Idealake-managed infrastructure. Every download carries a footer naming the project, the version and the person who downloaded it.</li>
        </ul>
      </Section>

      <Section title="4. How information is used">
        <ul>
          <li>To let you work on your projects and to show you what is waiting on you.</li>
          <li>To control access: what you can see and do depends on your roles and your project teams.</li>
          <li>To send security emails: when Super Admin or Tech Architect rights are given or removed, the person and every Super Admin are emailed.</li>
          <li>To keep an audit trail of decisions for Idealake and its clients.</li>
        </ul>
        <p>Krama has no advertising, does no profiling for marketing, and uses no third-party analytics or tracking cookies.</p>
      </Section>

      <Section title="5. AI processing">
        <p>Krama uses AI only through services approved by Idealake, for example to draft requirements, the BRD and the FSD. AI receives masked text only. People review every AI draft before it is approved. Krama records each AI step, including the model used, for traceability.</p>
      </Section>

      <Section title="6. Cookies">
        <ul>
          <li><b>Session cookie:</b> keeps you signed in. It is needed for Krama to work.</li>
          <li><b>krama-theme, krama-size, krama-font, krama-density:</b> remember your light, dark or device mode, text size, font and spacing.</li>
        </ul>
      </Section>

      <Section title="7. Keeping and deleting information">
        <ul>
          <li>Project records are kept while the project is active, and afterwards for the period Idealake agrees with the client.</li>
          <li>When a Super Admin deletes a project, it disappears for everyone, but its records and audit trail are kept for compliance.</li>
          <li>When you leave Idealake, a Super Admin disables your account. Your past actions stay in the audit log.</li>
        </ul>
      </Section>

      <Section title="8. Your rights">
        <p>Under the Digital Personal Data Protection Act, 2023 and Idealake&apos;s policies, you can ask to see the personal data Krama holds about you and to correct it. Ask a Krama Super Admin, or contact Idealake&apos;s data protection contact (to be named before rollout).</p>
      </Section>

      <Section title="9. Changes">
        <p>Idealake will update this policy when Krama changes how it handles information. The date at the top shows the latest version.</p>
      </Section>
    </main>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="card col" style={{ gap: 6 }}>
      <h2>{title}</h2>
      <div className="small bul" style={{ fontSize: 14 }}>{children}</div>
    </section>
  );
}
