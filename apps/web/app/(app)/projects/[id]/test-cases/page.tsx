import Link from "next/link";
import { PageTabs } from "@/components/page-tabs";
import { LiveFilter } from "@/components/live-filter";
import { ChatPanel } from "@/components/chat-panel";
import { AiRun } from "@/components/ai-run";
import { PendingButton } from "@/components/pending-button";
import { outOfScope } from "@/components/scope";
import { canManageVertical } from "@krama/shared";
import { DEFAULT_TEST_SELECTION, EXEC_STATUSES, testBasisLabel, testCategoryLabel, TEST_GROUPS, TEST_PRIORITIES, TEST_SEVERITIES, TEST_TYPE_LABEL, TEST_TYPES, type TestCase, type TestCaseContent, type ValidationSummary } from "@krama/shared";
import { addTestCase, confirmAllTests, decideTestCases, generateTestCasesAction, recordTestResult, assignTestCases, remindTests, resolveTestReview, reviewTestCase, removeTestCase, saveTestCase, submitTestCases } from "@/app/actions";
import { DownloadMenu, wordPdf } from "@/components/menu";
import { ApprovalStatusNote, loadApprovals, SendForApprovalInline } from "@/components/approvals";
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
    <form action={generateTestCasesAction.bind(null, id)} className="col" style={{ gap: 10 }}>
      <input type="hidden" name="confirmTokens" value="yes" />
      <div className="col" style={{ gap: 6 }}>
        {TEST_GROUPS.map((g) => {
          const n = g.items.filter((i) => selected.includes(i.key)).length;
          return (
            <details key={g.key} open={n > 0 && g.key === "A"} className="card" style={{ padding: "8px 12px" }}>
              <summary className="small" style={{ cursor: "pointer" }}><b>{g.key}. {g.label}</b> <span className="muted">· {n} selected</span></summary>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(210px,1fr))", gap: 6, marginTop: 8 }}>
                {g.items.map((i) => <label key={i.key} className="small row" style={{ gap: 6 }}><input type="checkbox" name="types" value={i.key} defaultChecked={selected.includes(i.key)} />{i.label}</label>)}
              </div>
            </details>
          );
        })}
      </div>
      <label className="f">Additional instructions (optional)<textarea name="instructions" className="input" rows={3} defaultValue={instructions} placeholder="For example: focus on the approval journey; include Indian mobile number formats; skip PDF export." /></label>
      {regenerate && (
        <div className="row small" style={{ gap: 16, flexWrap: "wrap" }}>
          <label className="row" style={{ gap: 6 }}><input type="radio" name="mode" value="add" defaultChecked />Add new cases, keep the existing ones</label>
          <label className="row" style={{ gap: 6 }}><input type="radio" name="mode" value="replace" />Replace all cases</label>
        </div>
      )}
      <PendingButton className="btn primary" pendingText="Generating…" style={{ alignSelf: "flex-start" }}>{regenerate ? "Regenerate test cases" : "Generate test cases"}</PendingButton>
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
  const shown = c.cases.filter((t) => (one(sp.view) !== "mine" || t.assigneeId === user.id) && (!type || t.type === type) && (!stat || (t.execStatus ?? "NOT_RUN") === stat) && (!search || [t.id, t.title, t.traces.join(" "), t.steps.join(" "), t.testData ?? ""].join(" ").toLowerCase().includes(search)));
  const q = [type && `type=${type}`, search && `q=${encodeURIComponent(search)}`, stat && `status=${stat}`].filter(Boolean).join("&");
  const qs = q ? `?${q}` : "";
  const canRun = can(user, "tests.edit") && doc.status !== "SUPERSEDED";
  const sum = ws.summary;
  const isLead = can(user, "tests.approve");
  const mineCount = c.cases.filter((t) => t.assigneeId === user.id).length;
  const view = ["validation", "regenerate", "approval", "mine", ...(isLead ? ["dashboard", "assign"] : [])].includes(one(sp.view) ?? "") ? one(sp.view)! : "cases";
  const [dash, testers] = isLead && (view === "dashboard" || view === "assign")
    ? await Promise.all([load<Dash | null>(`/projects/${id}/test-cases/dashboard`).catch(() => null), load<Tester[]>(`/projects/${id}/test-cases/testers`).catch(() => [] as Tester[])])
    : [null, [] as Tester[]];
  const openComments = c.cases.filter((t) => t.reviewNote && !t.reviewResolved).length;
  const counts = TEST_TYPES.map((t) => [t, c.cases.filter((x) => x.type === t).length] as const).filter(([, n]) => n > 0);
  const apiNewer = api && api.version !== c.apiVersion;
  const approval = (await loadApprovals(id))?.items.find((x) => x.type === "TEST_CASES");
  const approverList = approval?.document?.approver ? [approval.document.approver, ...(approval.document.alsoApprovers ?? [])] : [];

  return (
    <>
      <PageHead eyebrow={head} title={<StageTitle name="Test cases" version={doc.version} status={doc.status} findings={ws.findings} />}>
        <DownloadMenu label="Export" items={[{ label: "Excel", hint: ".xlsx", path: `/test-cases/${doc.id}/export?format=xlsx` }, { label: "CSV", hint: ".csv", path: `/test-cases/${doc.id}/export?format=csv` }, ...wordPdf(`/test-cases/${doc.id}/export`)]} />
        {editable && (
          <Link className="btn primary" href={`/projects/${id}/test-cases?view=approval`}>{doc.status === "CHANGES_REQUESTED" ? "Resubmit for approval" : "Submit for approval"}</Link>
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
        ...(can(user, "tests.edit") ? [{ key: "mine", label: `My cases (${mineCount})` }] : []),
        ...(isLead ? [{ key: "dashboard", label: "Dashboard" }, { key: "assign", label: "Assign" }] : []),
        { key: "validation", label: "Validation", count: blocks, hideZero: true },
        { key: "regenerate", label: "Refine and regenerate" },
        { key: "approval", label: "Approval and history" },
      ]} />
      {go && can(user, "tests.edit") && doc.status !== "IN_REVIEW" && view !== "regenerate" && <div className="card"><PlanRun /></div>}
      {view === "validation" && (
        <section className="col" style={{ gap: 12, maxWidth: 820 }}>
          <div className="card col" style={{ gap: 4 }}>
            <b>Approver</b>
            {approverList.length
              ? <span className="small">{approverList.map((x, i) => <span key={x.id}>{i ? " or " : ""}<b>{x.name}</b> <span className="muted">({x.email})</span></span>)} (Lead Tester){approval?.document?.status === "IN_REVIEW" ? ". The approval email was sent here; waiting for a decision" : ""}{(approval?.document?.status === "APPROVED" || approval?.document?.approvedAt) && (approval?.document?.approvedBy ?? approval?.document?.approver) ? `. Approved by ${(approval?.document?.approvedBy ?? approval?.document?.approver)!.name} (${(approval?.document?.approvedBy ?? approval?.document?.approver)!.email})` : ""}.</span>
              : doc.status === "IN_REVIEW"
                ? <span className="small muted">Sent before a specific Lead Tester was chosen, so any Lead Tester can decide. To name one, ask for changes (or wait for the decision) and resubmit from the <Link href={`/projects/${id}/test-cases?view=approval`}>Approval tab</Link>.</span>
                : <span className="small muted">Not sent yet. Choose the Lead Tester on the <Link href={`/projects/${id}/test-cases?view=approval`}>Approval tab</Link>.</span>}
          </div>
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
          {canManageVertical(user.roles, "TESTING") && <p className="tiny muted" style={{ margin: 0 }}>These rules come from the Testing guardrails. As Lead Tester you can edit them, add rules or upload a revised document in <Link href="/guardrails">Guardrail management</Link>.</p>}
          <ApprovalCard approvers={approverList} approverLabel="Lead Tester" status={doc.status} approvedBy={ws.approvedBy} reviewNote={doc.reviewNote} canDecide={can(user, "tests.approve")} action={decideTestCases.bind(null, id, doc.id)} approveLabel="Approve test cases"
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
      {view === "dashboard" && isLead && <Dashboard id={id} doc={doc} dash={dash} />}
      {view === "assign" && isLead && <AssignPanel id={id} doc={doc} cases={c.cases} testers={testers ?? []} />}
      {view === "approval" && (
        <section className="col" style={{ gap: 12, maxWidth: 820 }}>
          <ApprovalStatusNote projectId={id} item={approval} />
          {editable && <SendForApprovalInline item={approval} action={submitTestCases.bind(null, id, doc.id)} blockedHref={`/projects/${id}/test-cases?view=validation`} blocked={blocks ? `Clear the ${blocks} blocking rule${blocks === 1 ? "" : "s"} first` : undefined} />}
<ApprovalCard approvers={approverList} approverLabel="Lead Tester" status={doc.status} approvedBy={ws.approvedBy} reviewNote={doc.reviewNote} canDecide={can(user, "tests.approve")} action={decideTestCases.bind(null, id, doc.id)} approveLabel="Approve test cases"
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
      {(view === "cases" || view === "mine") && (
      <div>
        <section className="col" style={{ gap: 12 }}>
          <div className="between" style={{ gap: 8, flexWrap: "wrap" }}>
            <div className="tabs" role="tablist" aria-label="Filter by type">
              <Link role="tab" aria-selected={!type} className={`tab ${!type ? "on" : ""}`} href={`/projects/${id}/test-cases`}>All {c.cases.length}</Link>
              {counts.map(([t, n]) => <Link key={t} role="tab" aria-selected={type === t} className={`tab ${type === t ? "on" : ""}`} href={`/projects/${id}/test-cases?type=${t}`}>{TYPE_LABEL[t]} {n}</Link>)}
            </div>
            {editable && unconfirmed > 0 && <form action={confirmAllTests.bind(null, id, doc.id)}><button className="btn sm">Confirm all {unconfirmed}</button></form>}
          </div>
          <LiveFilter className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            {type && <input type="hidden" name="type" value={type} />}
            <input name="q" className="input" defaultValue={search} placeholder="Search ID, scenario, reference, data" style={{ flex: "1 1 240px" }} aria-label="Search test cases" />
            <select name="status" className="input" defaultValue={stat} style={{ width: 150 }} aria-label="Execution status"><option value="">Any status</option>{EXEC_STATUSES.map((x) => <option key={x} value={x}>{x.replace("_", " ").toLowerCase()}</option>)}</select>
            <button className="btn sm" type="submit">Search</button>
            {(search || stat) && <Link className="btn sm" href={`/projects/${id}/test-cases${type ? `?type=${type}` : ""}`}>Clear</Link>}
            <span className="tiny muted">{shown.length} of {c.cases.length} shown</span>
          </LiveFilter>


          <section className="card flush">
            <table className="t">
              <thead><tr><th style={{ width: 70 }}>ID</th><th>Test scenario</th><th style={{ width: 130 }}>Category</th><th style={{ width: 140 }}>Reference</th><th style={{ width: 90 }}>Status</th><th style={{ width: 95 }} /></tr></thead>
              <tbody>
                {shown.map((t) => (
                  <tr key={t.id} id={t.id}>
                    <td className="small" style={{ whiteSpace: "nowrap" }}><b>{t.id}</b></td>
                    <td className="small">
                      <details>
                        <summary style={{ cursor: "pointer" }}>{t.title}{t.reviewNote && !t.reviewResolved && <> <Chip tone="warn">Review comment</Chip></>}{t.assigneeName && <span className="tiny muted"> · {t.assigneeName}</span>}</summary>
                        <div className="col" style={{ gap: 4, marginTop: 6 }}>
                          {t.reviewNote && (
                            <div className={`notice ${t.reviewResolved ? "" : "warn"} small`}>
                              <b>{t.reviewBy ?? "Lead Tester"}:</b> {t.reviewNote}{t.reviewResolved && <span className="muted"> (resolved)</span>}
                              {!t.reviewResolved && can(user, "tests.edit") && doc.status !== "SUPERSEDED" && <form action={resolveTestReview.bind(null, id, doc.id, t.id, qs)} style={{ display: "inline", marginLeft: 8 }}><button className="btn sm">Mark resolved</button></form>}
                            </div>
                          )}
                          {isLead && doc.status !== "SUPERSEDED" && (
                            <details>
                              <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>{t.reviewNote ? "Change review comment" : "Add review comment"}</summary>
                              <form action={reviewTestCase.bind(null, id, doc.id, t.id, qs)} className="col" style={{ gap: 6, marginTop: 6 }}>
                                <textarea name="note" className="input" rows={2} defaultValue={t.reviewNote} placeholder="What should the tester change? Leave empty to clear." aria-label="Review comment" />
                                <button className="btn sm primary" style={{ alignSelf: "flex-start" }}>Save comment</button>
                              </form>
                            </details>
                          )}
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

interface Tester { id: string; name: string; email: string; onProject: boolean }
interface Counts { total: number; notRun: number; passed: number; failed: number; blocked: number }
interface Dash {
  document: { id: string; version: number; status: string; submittedAt: string | null; waitingDays: number | null };
  approvers: { name: string; email: string }[];
  totals: Counts; unassigned: number;
  testers: (Counts & { id: string; name: string; lastActivity: string | null; idleDays: number | null })[];
  failed: { id: string; title: string; assignee: string | null; severity: string | null }[];
  openComments: { id: string; title: string; note: string; by: string | null; assignee: string | null }[];
}

/** Lead Tester: approval state, progress by tester, failed cases and open review comments, with manual reminders. */
function Dashboard({ id, doc, dash }: { id: string; doc: { id: string; status: string }; dash: Dash | null }) {
  if (!dash) return <div className="notice">No test cases yet.</div>;
  const done = dash.totals.total ? Math.round(((dash.totals.passed + dash.totals.failed) / dash.totals.total) * 100) : 0;
  const idle = dash.testers.filter((x) => x.notRun > 0 && (x.idleDays ?? 0) >= 2);
  return (
    <section className="col" style={{ gap: 12, maxWidth: 900 }}>
      <div className="card col" style={{ gap: 6 }}>
        <div className="between"><h3 style={{ margin: 0 }}>Approval</h3><Chip tone={dash.document.status === "APPROVED" ? "ok" : dash.document.status === "IN_REVIEW" ? "info" : "grey"}>{dash.document.status.replace(/_/g, " ").toLowerCase()}</Chip></div>
        <p className="small" style={{ margin: 0 }}>Version {dash.document.version}.{" "}
          {dash.approvers.length ? <>Approver: {dash.approvers.map((a, i) => <span key={a.email}>{i ? " or " : ""}<b>{a.name}</b> <span className="muted">({a.email})</span></span>)}.</> : "No approver chosen yet."}
          {dash.document.waitingDays !== null && <> Waiting {dash.document.waitingDays} day{dash.document.waitingDays === 1 ? "" : "s"}.</>}</p>
        {doc.status === "IN_REVIEW" && <form action={remindTests.bind(null, id, doc.id, "approver")}><button className="btn sm">Remind the approver</button></form>}
      </div>
      <div className="grid4" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: 8, textAlign: "center" }}>
        {([["Cases", dash.totals.total], ["Not run", dash.totals.notRun], ["Passed", dash.totals.passed], ["Failed", dash.totals.failed], ["Blocked", dash.totals.blocked], ["Unassigned", dash.unassigned]] as const).map(([l, v]) => <div key={l} className="card"><b style={{ fontSize: 20 }}>{v}</b><div className="tiny muted">{l}</div></div>)}
      </div>
      <p className="tiny muted" style={{ margin: 0 }}>{done}% of cases have a pass or fail result.{dash.unassigned > 0 && <> <Link href={`/projects/${id}/test-cases?view=assign`}>Assign the {dash.unassigned} unassigned</Link>.</>}</p>
      <section className="card flush">
        <div className="between" style={{ padding: "12px 16px" }}><h3 style={{ margin: 0 }}>Progress by tester</h3>{idle.length > 0 && <form action={remindTests.bind(null, id, doc.id, "testers")}><button className="btn sm">Remind testers with cases left</button></form>}</div>
        {dash.testers.length === 0 ? <p className="small muted" style={{ padding: "0 16px 12px", margin: 0 }}>No cases are assigned yet.</p> : (
          <table className="t"><thead><tr><th>Tester</th><th>Assigned</th><th>Not run</th><th>Passed</th><th>Failed</th><th>Blocked</th><th>Last activity</th></tr></thead>
            <tbody>{dash.testers.map((x) => <tr key={x.id}><td className="small"><b>{x.name}</b></td><td>{x.total}</td><td>{x.notRun}</td><td>{x.passed}</td><td>{x.failed}</td><td>{x.blocked}</td><td className="tiny">{x.lastActivity ? new Date(x.lastActivity).toLocaleDateString("en-GB", { day: "2-digit", month: "short" }) : "none yet"}{x.notRun > 0 && (x.idleDays ?? 0) >= 2 ? <> <Chip tone="warn">idle {x.idleDays}d</Chip></> : null}</td></tr>)}</tbody></table>
        )}
      </section>
      {dash.failed.length > 0 && (
        <section className="card col" style={{ gap: 6 }}>
          <h3 style={{ margin: 0 }}>Failed cases ({dash.failed.length})</h3>
          <ul className="small" style={{ margin: 0, paddingLeft: 16 }}>{dash.failed.map((f) => <li key={f.id}><Link href={`/projects/${id}/test-cases#${f.id}`}>{f.id}</Link> {f.title}{f.severity ? ` · ${f.severity.toLowerCase()}` : ""}{f.assignee ? ` · ${f.assignee}` : ""}</li>)}</ul>
        </section>
      )}
      {dash.openComments.length > 0 && (
        <section className="card col" style={{ gap: 6 }}>
          <h3 style={{ margin: 0 }}>Open review comments ({dash.openComments.length})</h3>
          <ul className="small" style={{ margin: 0, paddingLeft: 16 }}>{dash.openComments.map((o) => <li key={o.id}><Link href={`/projects/${id}/test-cases#${o.id}`}>{o.id}</Link> {o.note}{o.assignee ? ` · for ${o.assignee}` : ""}</li>)}</ul>
        </section>
      )}
    </section>
  );
}

/** Lead Tester: give chosen cases, a whole test type, or everything unassigned to a tester. */
function AssignPanel({ id, doc, cases, testers }: { id: string; doc: { id: string; status: string }; cases: TestCase[]; testers: Tester[] }) {
  if (doc.status === "SUPERSEDED") return <div className="notice">This version was replaced; assign on the latest version.</div>;
  const types = TEST_TYPES.map((t) => [t, cases.filter((x) => x.type === t).length] as const).filter(([, n]) => n > 0);
  const unassigned = cases.filter((x) => !x.assigneeId).length;
  return (
    <section className="col" style={{ gap: 12, maxWidth: 900 }}>
      <form action={assignTestCases.bind(null, id, doc.id)} className="card col" style={{ gap: 10 }}>
        <h3 style={{ margin: 0 }}>Assign test cases</h3>
        <p className="small muted" style={{ margin: 0 }}>Tick cases below, or pick a whole group. The tester is emailed. Choose "No one" to take cases back.</p>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <select name="assigneeId" className="input" style={{ minWidth: 260 }} aria-label="Tester">
            <option value="">No one (unassign)</option>
            {testers.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.email}){x.onProject ? "" : " · not on this project"}</option>)}
          </select>
          <select name="scope" className="input" style={{ minWidth: 220 }} aria-label="Which cases (used when none are ticked)">
            <option value="unassigned">All unassigned ({unassigned})</option>
            {types.map(([t, n]) => <option key={t} value={t}>{TYPE_LABEL[t]} ({n})</option>)}
          </select>
          <button className="btn primary">Assign</button>
        </div>
        {testers.length === 0 && <span className="tiny" style={{ color: "var(--danger)" }}>No Tester or Lead Tester users exist yet. A Super Admin adds them in Access administration.</span>}
        <div style={{ maxHeight: 420, overflow: "auto", borderTop: "1px solid var(--line)" }}>
          <table className="t"><tbody>{cases.map((t) => <tr key={t.id}><td style={{ width: 28 }}><input type="checkbox" name="tc" value={t.id} aria-label={`Select ${t.id}`} /></td><td className="small" style={{ whiteSpace: "nowrap" }}><b>{t.id}</b></td><td className="small">{t.title}</td><td className="tiny muted">{TYPE_LABEL[t.type]}</td><td className="tiny">{t.assigneeName ?? <span className="muted">unassigned</span>}</td></tr>)}</tbody></table>
        </div>
      </form>
    </section>
  );
}
