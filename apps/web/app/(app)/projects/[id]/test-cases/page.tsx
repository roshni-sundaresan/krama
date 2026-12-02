import Link from "next/link";
import { ChatPanel } from "@/components/chat-panel";
import { AiRun } from "@/components/ai-run";
import { outOfScope } from "@/components/scope";
import { testBasisLabel, TEST_PRIORITIES, TEST_TYPES, type TestCase, type TestCaseContent } from "@krama/shared";
import { addTestCase, confirmAllTests, decideTestCases, generateTestCasesAction, removeTestCase, saveTestCase, submitTestCases } from "@/app/actions";
import { DownloadMenu, wordPdf } from "@/components/menu";
import { ApprovalCard, editableStatus, NotYet, RuleChecks, StageTitle, type Finding } from "@/components/stage";
import { Chip, Flash, NotFound, one, PageHead, type SP } from "@/components/ui";
import { load } from "@/lib/api";
import { can, requireUser } from "@/lib/session";

interface Workspace {
  project: { id: string; name: string };
  fsd: { id: string; version: number } | null;
  basis: { kind: "FSD" | "BRIEF" | "NONE"; version?: number } | null;
  api: { id: string; version: number } | null;
  document: { id: string; version: number; status: string; reviewNote: string | null; content: TestCaseContent } | null;
  findings: Finding[];
  approvedBy: string | null;
}

const TYPE_LABEL: Record<string, string> = { VISUAL: "Visual", FUNCTIONAL: "Functional", NEGATIVE: "Negative", VALIDATION: "Validation", API: "API", SECURITY: "Security", ACCESSIBILITY: "Accessibility", PERFORMANCE: "Performance" };

function CaseForm({ action, t, submit }: { action: (fd: FormData) => Promise<void>; t?: TestCase; submit: React.ReactNode }) {
  return (
    <form action={action} className="col" style={{ gap: 8, marginTop: 8 }}>
      <label className="f">Title<input name="title" className="input" defaultValue={t?.title} required minLength={3} /></label>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <label className="f" style={{ flex: "1 1 140px" }}>Type<select name="type" className="input" defaultValue={t?.type ?? "FUNCTIONAL"}>{TEST_TYPES.map((x) => <option key={x} value={x}>{TYPE_LABEL[x]}</option>)}</select></label>
        <label className="f" style={{ flex: "1 1 110px" }}>Priority<select name="priority" className="input" defaultValue={t?.priority ?? "MEDIUM"}>{TEST_PRIORITIES.map((x) => <option key={x}>{x}</option>)}</select></label>
        <label className="f" style={{ flex: "2 1 220px" }}>Traces to (comma-separated IDs)<input name="traces" className="input" defaultValue={t?.traces.join(", ")} required placeholder="FR-001, FN-001" /></label>
      </div>
      <label className="f">Preconditions<input name="preconditions" className="input" defaultValue={t?.preconditions} /></label>
      <label className="f">Steps (one per line)<textarea name="steps" className="input" rows={3} defaultValue={t?.steps.join("\n")} required /></label>
      <label className="f">Expected result<input name="expected" className="input" defaultValue={t?.expected} required /></label>
      {submit}
    </form>
  );
}

export default async function TestCasesPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const blocked = await outOfScope(id, "test-cases");
  if (blocked) return blocked;
  const user = await requireUser();
  const sp = await searchParams;
  const ws = await load<Workspace>(`/projects/${id}/test-cases`);
  if (!ws) return <NotFound />;
  const { project: p, basis, api, document: doc } = ws;
  const head = `${p.name} · Quality`;

  if (!doc) {
    return (
      <>
        <PageHead eyebrow={head} title="Test case generator" />
        <Flash searchParams={searchParams} />
        {basis?.kind === "NONE" ? (
          <section className="card col" style={{ maxWidth: 760 }}>
            <h2>Write the test cases</h2>
            <p className="muted" style={{ margin: 0 }}>This is a testing-only engagement. Start an empty set and add cases from the client&apos;s requirement documents. Trace each case to the client&apos;s requirement ID (for example REQ-12). Approved cases feed the testing tracker.</p>
            {can(user, "tests.edit") ? <form action={generateTestCasesAction.bind(null, id)}><button className="btn primary">Start test cases</button></form> : <p className="small muted" style={{ margin: 0 }}>The Lead Tester or a tester starts these.</p>}
          </section>
        ) : basis?.kind === "BRIEF" ? (
          <section className="card col" style={{ maxWidth: 760 }}>
            <h2>Ready to generate brand refresh test cases</h2>
            <p className="muted" style={{ margin: 0 }}>From brand brief v{basis.version}, Krama writes the cases. Each critical function gets a check that it works exactly as before. Every screen gets a visual regression check, and assets are checked per channel, along with fonts and rollback. Accessibility cases are added only when the project&apos;s accessibility flag is set.</p>
            {can(user, "tests.edit") ? <form action={generateTestCasesAction.bind(null, id)}><button className="btn primary">Generate test cases</button></form> : <p className="small muted" style={{ margin: 0 }}>The Lead Tester or a tester generates these.</p>}
          </section>
        ) : (p as { projectType?: string }).projectType === "BRAND_REFRESH" && !basis ? (
          <NotYet title="Test cases are generated after the client signs off the brand brief" text="Complete the brand brief, get it approved and record the client's sign-off first." href={`/projects/${id}/brand-brief`} linkLabel="Open brand brief" />
        ) : basis ? (
          <section className="card col" style={{ maxWidth: 760 }}>
            <h2>Ready to generate test cases</h2>
            <p className="muted" style={{ margin: 0 }}>
              Krama writes test cases from BRD acceptance criteria, FSD functions and exceptions, validations{api ? ` and the API specification v${api.version}` : ""}. It also covers the security rules in your guardrails, plus accessibility when the project requires it. Every case is traced to the IDs it proves.
            </p>
            {!api && <p className="small" style={{ margin: 0 }}><Chip tone="warn">No approved API spec yet</Chip> API test cases are added when you regenerate after the Tech Architect approves it.</p>}
            {can(user, "tests.edit") ? <AiRun projectId={id} task="testcases" label="Generate test cases" action={generateTestCasesAction.bind(null, id)} back={`/projects/${id}/test-cases`} searchParams={searchParams} /> : <p className="small muted" style={{ margin: 0 }}>The Lead Tester or a tester generates these.</p>}
          </section>
        ) : (
          <NotYet title="Test cases are generated after the client signs off the FSD" text="Get the FSD reviewed, approved by the BA Lead and signed off by the client first." href={`/projects/${id}/fsd`} linkLabel="Open FSD" />
        )}
        {/* the chat is available before the document exists too */}
        <ChatPanel projectId={id} page="test-cases" path={`/projects/${id}/test-cases`} />
      </>
    );
  }

  const c = doc.content;
  const editable = can(user, "tests.edit") && editableStatus(doc.status);
  const blocks = ws.findings.filter((f) => f.level === "BLOCK").length;
  const unconfirmed = c.cases.filter((t) => t.aiDrafted && !t.confirmed).length;
  const type = one(sp.type);
  const shown = type ? c.cases.filter((t) => t.type === type) : c.cases;
  const q = type ? `?type=${type}` : "";
  const counts = TEST_TYPES.map((t) => [t, c.cases.filter((x) => x.type === t).length] as const).filter(([, n]) => n > 0);
  const apiNewer = api && api.version !== c.apiVersion;

  return (
    <>
      <PageHead eyebrow={head} title={<StageTitle name="Test cases" version={doc.version} status={doc.status} findings={ws.findings} />}>
        <DownloadMenu label="Export" items={[{ label: "Excel", hint: ".xlsx", path: `/test-cases/${doc.id}/export?format=xlsx` }, { label: "CSV", hint: ".csv", path: `/test-cases/${doc.id}/export?format=csv` }, ...wordPdf(`/test-cases/${doc.id}/export`)]} />
        {editable && (
          <form action={submitTestCases.bind(null, id, doc.id)}>
            <button className="btn primary" disabled={blocks > 0} aria-disabled={blocks > 0} title={blocks ? "Clear the blocking rules first" : undefined}>Submit for approval</button>
          </form>
        )}
      </PageHead>
      <p className="muted" style={{ margin: "-10px 0 0" }}>{c.cases.length} cases from {testBasisLabel(c)}.</p>
      <Flash searchParams={searchParams} />
      {doc.status === "CHANGES_REQUESTED" && doc.reviewNote && <div className="notice warn"><b>Changes requested:</b> {doc.reviewNote}</div>}
      {apiNewer && can(user, "tests.edit") && doc.status !== "IN_REVIEW" && (
        <div className="notice warn between">
          <span>API specification v{api.version} is approved, but these cases were not built from it. Regenerate to add its contract and auth tests (TST-G03). This creates v{doc.version + 1}{doc.status === "APPROVED" ? " for the Lead Tester to approve again; rounds already run keep their results" : ""}.</span>
          <AiRun projectId={id} task="testcases" label="Regenerate" primary={false} action={generateTestCasesAction.bind(null, id)} back={`/projects/${id}/test-cases`} searchParams={searchParams} />
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 320px", gap: 20, alignItems: "start" }} className="brdgrid">
        <section className="col" style={{ gap: 12 }}>
          <div className="between" style={{ gap: 8, flexWrap: "wrap" }}>
            <div className="tabs" role="tablist" aria-label="Filter by type">
              <Link role="tab" aria-selected={!type} className={`tab ${!type ? "on" : ""}`} href={`/projects/${id}/test-cases`}>All {c.cases.length}</Link>
              {counts.map(([t, n]) => <Link key={t} role="tab" aria-selected={type === t} className={`tab ${type === t ? "on" : ""}`} href={`/projects/${id}/test-cases?type=${t}`}>{TYPE_LABEL[t]} {n}</Link>)}
            </div>
            {editable && unconfirmed > 0 && <form action={confirmAllTests.bind(null, id, doc.id)}><button className="btn sm">Confirm all {unconfirmed}</button></form>}
          </div>

          <section className="card flush">
            <table className="t">
              <thead><tr><th style={{ width: 70 }}>ID</th><th>Test case</th><th style={{ width: 110 }}>Type</th><th style={{ width: 150 }}>Traces</th><th style={{ width: 95 }} /></tr></thead>
              <tbody>
                {shown.map((t) => (
                  <tr key={t.id} id={t.id}>
                    <td className="small" style={{ whiteSpace: "nowrap" }}><b>{t.id}</b></td>
                    <td className="small">
                      <details>
                        <summary style={{ cursor: "pointer" }}>{t.title}</summary>
                        <div className="col" style={{ gap: 4, marginTop: 6 }}>
                          {t.preconditions && <span className="tiny"><b>Pre:</b> {t.preconditions}</span>}
                          <ol className="tiny" style={{ margin: 0, paddingLeft: 18 }}>{t.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
                          <span className="tiny"><b>Expected:</b> {t.expected}</span>
                          {editable && (
                            <details style={{ marginTop: 4 }}>
                              <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit</summary>
                              <CaseForm action={saveTestCase.bind(null, id, doc.id, t.id, q)} t={t} submit={
                                <div className="row" style={{ gap: 8 }}>
                                  <button className="btn sm" name="intent" value="save">Save</button>
                                  <button className="btn sm primary" name="intent" value="confirm">Save and confirm</button>
                                  <button className="btn sm danger" formAction={removeTestCase.bind(null, id, doc.id, t.id, q)} formNoValidate style={{ marginLeft: "auto" }}>Remove</button>
                                </div>
                              } />
                            </details>
                          )}
                        </div>
                      </details>
                    </td>
                    <td className="small">{TYPE_LABEL[t.type]}<div className="tiny muted">{t.priority.toLowerCase()}</div></td>
                    <td className="tiny">{t.traces.join(", ")}</td>
                    <td>{t.aiDrafted && !t.confirmed ? <Chip tone="warn">Drafted</Chip> : <Chip tone="ok">Confirmed</Chip>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {editable && (
            <details className="card">
              <summary className="small" style={{ cursor: "pointer", color: "var(--blue)" }}>Add a test case</summary>
              <CaseForm action={addTestCase.bind(null, id, doc.id)} submit={<button className="btn sm primary" style={{ alignSelf: "flex-start" }}>Add test case</button>} />
            </details>
          )}
        </section>

        <aside className="col" style={{ gap: 16 }}>
          <RuleChecks findings={ws.findings} passText="All testing rules pass." />
          <ApprovalCard approverLabel="Lead Tester" status={doc.status} approvedBy={ws.approvedBy} reviewNote={doc.reviewNote} canDecide={can(user, "tests.approve")} action={decideTestCases.bind(null, id, doc.id)} approveLabel="Approve test cases"
            after={doc.status === "APPROVED" ? <Link className="btn sm" href={`/projects/${id}/testing`} style={{ alignSelf: "flex-start" }}>Open testing tracker</Link> : null} />
        </aside>
      </div>
      <ChatPanel projectId={id} page="test-cases" path={`/projects/${id}/test-cases`} />
    </>
  );
}
