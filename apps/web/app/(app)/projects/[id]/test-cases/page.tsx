import Link from "next/link";
import { PageTabs } from "@/components/page-tabs";
import { ChatPanel } from "@/components/chat-panel";
import { AiRun } from "@/components/ai-run";
import { outOfScope } from "@/components/scope";
import { DEFAULT_TEST_SELECTION, EXEC_STATUSES, testBasisLabel, testCategoryLabel, TEST_GROUPS, TEST_PRIORITIES, TEST_SEVERITIES, TEST_TYPE_LABEL, TEST_TYPES, type TestCase, type TestCaseContent, type ValidationSummary } from "@krama/shared";
import { addTestCase, confirmAllTests, decideTestCases, generateTestCasesAction, recordTestResult, removeTestCase, saveTestCase, submitTestCases } from "@/app/actions";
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
  summary: ValidationSummary | null;
  history: { id: string; version: number; status: string; createdAt: string; count: number; added: number; removed: number; selection: string[] | null; instructions: string | null; mode: string | null }[];
}

const many = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? [v] : []);
const STATUS_TONE: Record<string, "ok" | "warn" | "block" | undefined> = { PASS: "ok", FAIL: "block", BLOCKED: "warn" };

/** Test type choice (four collapsible categories), tester instructions and, for a regeneration, how to merge. A GET form: the choice rides in the address, then the token confirmation opens. */
function TestPlan({ id, selected, instructions, regenerate }: { id: string; selected: string[]; instructions: string; regenerate?: boolean }) {
  return (
    <form method="get" action={`/projects/${id}/test-cases`} className="col" style={{ gap: 10 }}>
      <input type="hidden" name="go" value="1" />
      <input type="hidden" name="ai" value="testcases" />
      <div className="col" style={{ gap: 6 }}>
        {TEST_GROUPS.map((g) => {
          const n = g.items.filter((i) => selected.includes(i.key)).length;
          return (
            <details key={g.key} open={n > 0 && g.key === "A"} className="card" style={{ padding: "8px 12px" }}>
              <summary className="small" style={{ cursor: "pointer" }}><b>{g.key}. {g.label}</b> <span className="muted">· {n} selected</span></summary>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(210px,1fr))", gap: 6, marginTop: 8 }}>
                {g.items.map((i) => <label key={i.key} className="small row" style={{ gap: 6 }}><input type="checkbox" name="t" value={i.key} defaultChecked={selected.includes(i.key)} />{i.label}</label>)}
              </div>
            </details>
          );
        })}
      </div>
      <label className="f">Additional instructions (optional)<textarea name="instr" className="input" rows={3} defaultValue={instructions} placeholder="For example: focus on the approval journey; include Indian mobile number formats; skip PDF export." /></label>
      {regenerate && (
        <div className="row small" style={{ gap: 16, flexWrap: "wrap" }}>
          <label className="row" style={{ gap: 6 }}><input type="radio" name="mode" value="add" defaultChecked />Add new cases, keep the existing ones</label>
          <label className="row" style={{ gap: 6 }}><input type="radio" name="mode" value="replace" />Replace all cases</label>
        </div>
      )}
      <button className="btn primary" style={{ alignSelf: "flex-start" }}>{regenerate ? "Review and regenerate" : "Review and generate"}</button>
    </form>
  );
}

const TYPE_LABEL: Record<string, string> = TEST_TYPE_LABEL;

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
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <label className="f" style={{ flex: "3 1 240px" }}>Test data<input name="testData" className="input" defaultValue={t?.testData} /></label>
        <label className="f" style={{ flex: "1 1 120px" }}>Severity<select name="severity" className="input" defaultValue={t?.severity ?? "MINOR"}>{TEST_SEVERITIES.map((x) => <option key={x}>{x}</option>)}</select></label>
      </div>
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
  // The test plan rides in the address: chosen types (t), instructions (instr), merge mode.
  const picked = many(sp.t);
  const selected = picked.length ? picked : doc?.content.selection?.length ? doc.content.selection : DEFAULT_TEST_SELECTION;
  const instr = one(sp.instr) ?? "";
  const mode = one(sp.mode) === "replace" ? "replace" : "add";
  const go = one(sp.go) === "1";
  const planParams = new URLSearchParams();
  for (const k of selected) planParams.append("t", k);
  if (instr) planParams.set("instr", instr);
  planParams.set("go", "1");
  if (doc) planParams.set("mode", mode);
  const PlanRun = () => (
    <div className="col" style={{ gap: 8 }}>
      <p className="small" style={{ margin: 0 }}><b>{selected.length}</b> testing types selected{instr ? " with your instructions" : ""}{doc ? `; ${mode === "add" ? "new cases are added to the existing ones" : "all cases are replaced"}` : ""}.</p>
      <div className="row" style={{ gap: 8 }}>
        <AiRun projectId={id} task="testcases" label={doc ? "Regenerate test cases" : "Generate test cases"} action={generateTestCasesAction.bind(null, id)} back={`/projects/${id}/test-cases?${planParams.toString()}`} searchParams={searchParams} dialogKey="testcases"
          fields={<>{selected.map((k) => <input key={k} type="hidden" name="types" value={k} />)}<input type="hidden" name="instructions" value={instr} /><input type="hidden" name="mode" value={mode} /></>} />
        <Link className="btn" href={`/projects/${id}/test-cases`}>Change the plan</Link>
      </div>
    </div>
  );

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
            {can(user, "tests.edit") ? (go ? <PlanRun /> : <TestPlan id={id} selected={selected} instructions={instr} />) : <p className="small muted" style={{ margin: 0 }}>The Lead Tester or a tester generates these.</p>}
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
  const search = (one(sp.q) ?? "").trim().toLowerCase();
  const stat = one(sp.status) ?? "";
  const shown = c.cases.filter((t) => (!type || t.type === type) && (!stat || (t.execStatus ?? "NOT_RUN") === stat) && (!search || [t.id, t.title, t.traces.join(" "), t.steps.join(" "), t.testData ?? ""].join(" ").toLowerCase().includes(search)));
  const q = [type && `type=${type}`, search && `q=${encodeURIComponent(search)}`, stat && `status=${stat}`].filter(Boolean).join("&");
  const qs = q ? `?${q}` : "";
  const canRun = can(user, "tests.edit") && doc.status !== "SUPERSEDED";
  const sum = ws.summary;
  const view = ["validation", "regenerate", "approval"].includes(one(sp.view) ?? "") ? one(sp.view)! : "cases";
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

      <PageTabs base={`/projects/${id}/test-cases`} active={view} tabs={[
        { key: "cases", label: `Test cases (${c.cases.length})` },
        { key: "validation", label: "Validation", count: blocks, hideZero: true },
        { key: "regenerate", label: "Refine and regenerate" },
        { key: "approval", label: "Approval and history" },
      ]} />
      {go && can(user, "tests.edit") && doc.status !== "IN_REVIEW" && view !== "regenerate" && <div className="card"><PlanRun /></div>}
      {view === "validation" && (
        <section className="col" style={{ gap: 12, maxWidth: 820 }}>
          {sum && (
            <section className="card col" style={{ gap: 8 }}>
              <h3 style={{ margin: 0 }}>Validation summary</h3>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 8, textAlign: "center" }}>
                <div><b style={{ fontSize: 20 }}>{sum.total}</b><div className="tiny muted">generated</div></div>
                <div><b style={{ fontSize: 20, color: "var(--ok, #0a7a4b)" }}>{sum.validated}</b><div className="tiny muted">validated</div></div>
                <div><b style={{ fontSize: 20, color: sum.needReview ? "var(--warn, #b45309)" : undefined }}>{sum.needReview}</b><div className="tiny muted">need review</div></div>
              </div>
              {sum.reviewIds.length > 0 && <p className="tiny" style={{ margin: 0 }}><b>Review:</b> {sum.reviewIds.slice(0, 20).map((x) => <a key={x} href={`#${x}`} style={{ marginRight: 6 }}>{x}</a>)}{sum.reviewIds.length > 20 ? `and ${sum.reviewIds.length - 20} more` : ""}</p>}
              {sum.gaps.length > 0 ? (
                <details open>
                  <summary className="small" style={{ cursor: "pointer" }}><b>{sum.gaps.length}</b> coverage gap{sum.gaps.length === 1 ? "" : "s"}</summary>
                  <ul className="tiny" style={{ margin: "6px 0 0", paddingLeft: 16 }}>{sum.gaps.map((g) => <li key={g.ruleId}>{g.detail}: {g.refs.slice(0, 8).join(", ")}{g.refs.length > 8 ? ` and ${g.refs.length - 8} more` : ""}</li>)}</ul>
                </details>
              ) : <p className="tiny muted" style={{ margin: 0 }}>No requirement coverage gaps. Failing cases are never dropped; they are listed for you.</p>}
            </section>
          )}
          <RuleChecks findings={ws.findings} passText="All testing rules pass." />
          <ApprovalCard approverLabel="Lead Tester" status={doc.status} approvedBy={ws.approvedBy} reviewNote={doc.reviewNote} canDecide={can(user, "tests.approve")} action={decideTestCases.bind(null, id, doc.id)} approveLabel="Approve test cases"
            after={doc.status === "APPROVED" ? <Link className="btn sm" href={`/projects/${id}/testing`} style={{ alignSelf: "flex-start" }}>Open testing tracker</Link> : null} />
        </section>
      )}
      {view === "regenerate" && can(user, "tests.edit") && doc.status !== "IN_REVIEW" && (
        <section className="col" style={{ gap: 12, maxWidth: 820 }}>
          {go && <div className="card"><PlanRun /></div>}
          {can(user, "tests.edit") && doc.status !== "IN_REVIEW" && (
            <section className="card col" style={{ gap: 8 }}>
              <h2 style={{ margin: 0 }}>Refine and regenerate</h2>
              <TestPlan id={id} selected={selected} instructions={instr} regenerate />
            </section>
          )}
        </section>
      )}
      {view === "approval" && (
        <section className="col" style={{ gap: 12, maxWidth: 820 }}>
<ApprovalCard approverLabel="Lead Tester" status={doc.status} approvedBy={ws.approvedBy} reviewNote={doc.reviewNote} canDecide={can(user, "tests.approve")} action={decideTestCases.bind(null, id, doc.id)} approveLabel="Approve test cases"
            after={doc.status === "APPROVED" ? <Link className="btn sm" href={`/projects/${id}/testing`} style={{ alignSelf: "flex-start" }}>Open testing tracker</Link> : null} />
          {ws.history.length > 1 && (
            <section className="card col" style={{ gap: 6 }}>
              <h2 style={{ margin: 0 }}>Version history ({ws.history.length})</h2>
              <ul className="tiny" style={{ margin: "8px 0 0", paddingLeft: 16 }}>
                {ws.history.map((h) => <li key={h.id}><b>v{h.version}</b> · {h.count} cases{h.version > 1 ? ` (+${h.added} / −${h.removed})` : ""} · {h.status.replace(/_/g, " ").toLowerCase()}{h.mode === "add" ? " · added" : ""}{h.instructions ? ` · “${h.instructions.slice(0, 60)}”` : ""}</li>)}
              </ul>
            </section>
          )}
        </section>
      )}
      {view === "cases" && (
      <div>
        <section className="col" style={{ gap: 12 }}>
          <div className="between" style={{ gap: 8, flexWrap: "wrap" }}>
            <div className="tabs" role="tablist" aria-label="Filter by type">
              <Link role="tab" aria-selected={!type} className={`tab ${!type ? "on" : ""}`} href={`/projects/${id}/test-cases`}>All {c.cases.length}</Link>
              {counts.map(([t, n]) => <Link key={t} role="tab" aria-selected={type === t} className={`tab ${type === t ? "on" : ""}`} href={`/projects/${id}/test-cases?type=${t}`}>{TYPE_LABEL[t]} {n}</Link>)}
            </div>
            {editable && unconfirmed > 0 && <form action={confirmAllTests.bind(null, id, doc.id)}><button className="btn sm">Confirm all {unconfirmed}</button></form>}
          </div>
          <form method="get" action={`/projects/${id}/test-cases`} className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            {type && <input type="hidden" name="type" value={type} />}
            <input name="q" className="input" defaultValue={search} placeholder="Search ID, scenario, reference, data" style={{ flex: "1 1 240px" }} aria-label="Search test cases" />
            <select name="status" className="input" defaultValue={stat} style={{ width: 150 }} aria-label="Execution status"><option value="">Any status</option>{EXEC_STATUSES.map((x) => <option key={x} value={x}>{x.replace("_", " ").toLowerCase()}</option>)}</select>
            <button className="btn sm">Filter</button>
            {(search || stat) && <Link className="btn sm" href={`/projects/${id}/test-cases${type ? `?type=${type}` : ""}`}>Clear</Link>}
            <span className="tiny muted">{shown.length} of {c.cases.length} shown</span>
          </form>


          <section className="card flush">
            <table className="t">
              <thead><tr><th style={{ width: 70 }}>ID</th><th>Test scenario</th><th style={{ width: 130 }}>Category</th><th style={{ width: 140 }}>Reference</th><th style={{ width: 90 }}>Status</th><th style={{ width: 95 }} /></tr></thead>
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
                          {t.testData && <span className="tiny"><b>Test data:</b> {t.testData}</span>}
                          <span className="tiny"><b>Expected:</b> {t.expected}</span>
                          <span className="tiny muted">Priority {t.priority.toLowerCase()} · Severity {(t.severity ?? "MINOR").toLowerCase()} · {testCategoryLabel(t.type)}</span>
                          {canRun && (
                            <details style={{ marginTop: 4 }}>
                              <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Record result</summary>
                              <form action={recordTestResult.bind(null, id, doc.id, t.id, qs)} className="col" style={{ gap: 6, marginTop: 6 }}>
                                <label className="f">Execution status<select name="execStatus" className="input" defaultValue={t.execStatus ?? "NOT_RUN"}>{EXEC_STATUSES.map((x) => <option key={x} value={x}>{x.replace("_", " ").toLowerCase()}</option>)}</select></label>
                                <label className="f">Actual result<textarea name="actual" className="input" rows={2} defaultValue={t.actual} /></label>
                                <label className="f">Remarks<input name="remarks" className="input" defaultValue={t.remarks} /></label>
                                <button className="btn sm primary" style={{ alignSelf: "flex-start" }}>Save result</button>
                              </form>
                            </details>
                          )}
                          {editable && (
                            <details style={{ marginTop: 4 }}>
                              <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit</summary>
                              <CaseForm action={saveTestCase.bind(null, id, doc.id, t.id, qs)} t={t} submit={
                                <div className="row" style={{ gap: 8 }}>
                                  <button className="btn sm" name="intent" value="save">Save</button>
                                  <button className="btn sm primary" name="intent" value="confirm">Save and confirm</button>
                                  <button className="btn sm danger" formAction={removeTestCase.bind(null, id, doc.id, t.id, qs)} formNoValidate style={{ marginLeft: "auto" }}>Remove</button>
                                </div>
                              } />
                            </details>
                          )}
                        </div>
                      </details>
                    </td>
                    <td className="small">{TYPE_LABEL[t.type]}<div className="tiny muted">{t.priority.toLowerCase()}</div></td>
                    <td className="tiny">{t.traces.join(", ")}</td>
                    <td className="tiny"><Chip tone={STATUS_TONE[t.execStatus ?? "NOT_RUN"]}>{(t.execStatus ?? "NOT_RUN").replace("_", " ").toLowerCase()}</Chip></td>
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
      </div>
      )}
      <ChatPanel projectId={id} page="test-cases" path={`/projects/${id}/test-cases`} />
    </>
  );
}
