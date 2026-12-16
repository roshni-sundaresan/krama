import { PageTabs } from "@/components/page-tabs";
import { API_METHODS, type ApiField, type ApiSpecContent } from "@krama/shared";
import { ChatPanel } from "@/components/chat-panel";
import { AiRun } from "@/components/ai-run";
import { outOfScope } from "@/components/scope";
import { addApiEndpoint, confirmAllApi, decideApiSpec, draftApiSpecAction, removeApiEndpoint, saveApiEndpoint, saveApiSettings, submitApiSpec } from "@/app/actions";
import { DownloadMenu, wordPdf } from "@/components/menu";
import { ApprovalCard, editableStatus, NotYet, red, RuleChecks, StageTitle, type Finding } from "@/components/stage";
import { Chip, Flash, NotFound, one, PageHead, type SP } from "@/components/ui";
import { load } from "@/lib/api";
import { can, requireUser } from "@/lib/session";

interface Workspace {
  project: { id: string; name: string };
  fsd: { id: string; version: number; functions: { id: string; title: string }[]; validations: string[] } | null;
  document: { id: string; version: number; status: string; reviewNote: string | null; content: ApiSpecContent } | null;
  findings: Finding[];
  approvedBy: string | null;
}

const METHOD_TONE: Record<string, "ok" | "info" | "warn" | "block" | "grey"> = { GET: "ok", POST: "info", PUT: "warn", PATCH: "warn", DELETE: "block" };
const fieldLines = (f: ApiField[]) => f.map((x) => `${x.name} | ${x.type} | ${x.required ? "yes" : "no"}${x.validationId ? ` | ${x.validationId}` : ""}`).join("\n");

function Fields({ title, fields }: { title: string; fields: ApiField[] }) {
  return (
    <div className="col" style={{ gap: 2, minWidth: 0 }}>
      <span className="tiny muted">{title}</span>
      {fields.length ? (
        <code className="small" style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
          {fields.map((f) => `${f.name}${f.required ? "" : "?"}: ${f.type}${f.validationId ? `  (${f.validationId})` : ""}`).join("\n")}
        </code>
      ) : <span className="small muted">none</span>}
    </div>
  );
}

export default async function ApiSpecPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const blocked = await outOfScope(id, "api-spec");
  if (blocked) return blocked;
  const user = await requireUser();
  const ws = await load<Workspace>(`/projects/${id}/api-spec`);
  if (!ws) return <NotFound />;
  const { project: p, fsd, document: doc } = ws;
  const head = `${p.name} · Specification`;

  if (!doc) {
    return (
      <>
        <PageHead eyebrow={head} title="API specification" />
        <Flash searchParams={searchParams} />
        {fsd ? (
          <section className="card col" style={{ maxWidth: 760 }}>
            <h2>Ready to draft the API specification</h2>
            <p className="muted" style={{ margin: 0 }}>Krama drafts one endpoint for each FSD function, with its fields taken from the linked screens. It also drafts one contract for each integration, plus standard error responses. You confirm each endpoint. The result exports as OpenAPI 3.1.</p>
            {can(user, "api.edit") ? <AiRun projectId={id} task="apispec" label={`Draft from FSD v${fsd.version}`} action={draftApiSpecAction.bind(null, id)} back={`/projects/${id}/api-spec`} searchParams={searchParams} /> : <p className="small muted" style={{ margin: 0 }}>The Tech Architect or a developer starts this.</p>}
          </section>
        ) : (
          <NotYet title="The API specification starts after the client signs off the FSD" text="Get the FSD reviewed, approved by the BA Lead and signed off by the client first." href={`/projects/${id}/fsd`} linkLabel="Open FSD" />
        )}
        {/* the chat is available before the document exists too */}
        <ChatPanel projectId={id} page="api-spec" path={`/projects/${id}/api-spec`} />
      </>
    );
  }

  const c = doc.content;
  const editable = can(user, "api.edit") && editableStatus(doc.status);
  const view = ["validation", "approval"].includes(one((await searchParams).view) ?? "") ? one((await searchParams).view)! : "endpoints";
  const blocks = ws.findings.filter((f) => f.level === "BLOCK").length;
  const unconfirmed = c.endpoints.filter((e) => e.aiDrafted && !e.confirmed).length;

  return (
    <>
      <PageHead eyebrow={head} title={<StageTitle name="API spec" version={doc.version} status={doc.status} findings={ws.findings} />}>
        <DownloadMenu label="Export" items={[{ label: "OpenAPI 3.1", hint: ".json", path: `/api-spec/${doc.id}/export?format=openapi` }, ...wordPdf(`/api-spec/${doc.id}/export`)]} />
        {editable && (
          <form action={submitApiSpec.bind(null, id, doc.id)}>
            <button className="btn primary" disabled={blocks > 0} aria-disabled={blocks > 0} title={blocks ? "Clear the blocking rules first" : undefined}>Submit for approval</button>
          </form>
        )}
      </PageHead>
      <p className="muted" style={{ margin: "-10px 0 0" }}>Built from FSD v{c.fsdVersion}. {c.endpoints.length} endpoints · base URL {c.baseUrl}</p>
      <Flash searchParams={searchParams} />
      {doc.status === "CHANGES_REQUESTED" && doc.reviewNote && <div className="notice warn"><b>Changes requested:</b> {doc.reviewNote}</div>}
      {editable && unconfirmed > 0 && <div className="notice warn">{unconfirmed} drafted endpoint{unconfirmed === 1 ? "" : "s"} still need confirming (API-G06).</div>}

      <PageTabs base={`/projects/${id}/api-spec`} active={view} tabs={[
        { key: "endpoints", label: `Endpoints (${c.endpoints.length})` },
        { key: "validation", label: "Validation", count: blocks, hideZero: true },
        { key: "approval", label: "Approval" },
      ]} />
      {view === "validation" && <section className="col" style={{ gap: 12, maxWidth: 820 }}>
          <RuleChecks findings={ws.findings} passText="All API rules pass. The spec validates as OpenAPI 3.1." />
</section>}
      {view === "approval" && <section className="col" style={{ gap: 12, maxWidth: 820 }}>
          <ApprovalCard approverLabel="Tech Architect" status={doc.status} approvedBy={ws.approvedBy} reviewNote={doc.reviewNote} canDecide={can(user, "api.approve")} action={decideApiSpec.bind(null, id, doc.id)} approveLabel="Approve API spec"
            after={doc.status === "APPROVED" ? <p className="tiny muted" style={{ margin: 0 }}>Approved. Developers build against the OpenAPI export, and the test case generator now includes API tests.</p> : null} />
</section>}
      {view === "endpoints" && (
      <div>
        <section className="col" style={{ gap: 12 }}>
          {editable && (
            <div className="row" style={{ gap: 8, justifyContent: "flex-end" }}>
              <details className="menu">
                <summary className="btn sm">Base URL and auth</summary>
                <form action={saveApiSettings.bind(null, id, doc.id)} className="menu-list col" style={{ gap: 8, padding: 12, width: 360 }}>
                  <label className="f">Base URL<input name="baseUrl" type="url" className="input" defaultValue={c.baseUrl} required /></label>
                  <label className="f">Authentication<input name="auth" className="input" defaultValue={c.auth} required /></label>
                  <button className="btn sm primary" style={{ alignSelf: "flex-start" }}>Save</button>
                </form>
              </details>
              {unconfirmed > 0 && <form action={confirmAllApi.bind(null, id, doc.id)}><button className="btn sm">Confirm all endpoints</button></form>}
            </div>
          )}

          {c.endpoints.map((e) => (
            <details key={e.id} id={e.id} className="card" style={{ padding: "12px 16px", borderColor: e.aiDrafted && !e.confirmed ? "var(--ai-border)" : undefined }}>
              <summary className="between" style={{ gap: 8, cursor: "pointer" }}>
                <h3 style={{ minWidth: 0, wordBreak: "break-word", fontSize: 15 }}>{e.id} · <Chip tone={METHOD_TONE[e.method] ?? "grey"}>{e.method}</Chip> <code>{e.path}</code></h3>
                <span className="row" style={{ gap: 6, flexShrink: 0 }}>
                  {e.functionIds.map((f) => <Chip key={f} tone="info">{f}</Chip>)}
                  {e.intId && <Chip tone="info">{e.intId}</Chip>}
                  {e.aiDrafted && !e.confirmed ? <Chip tone="warn">AI-drafted</Chip> : <Chip tone="ok">Confirmed</Chip>}
                </span>
              </summary>
              <div className="col" style={{ gap: 8, marginTop: 10 }}>
              <p className="small" style={{ margin: 0 }}>{e.summary} · <b>Roles:</b> {e.roles.join(", ") || red("none (API-G03)")}</p>
              <div className="grid2" style={{ gap: 12 }}>
                <Fields title="Request" fields={e.request} />
                <Fields title="Response (200)" fields={e.response} />
              </div>
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                {e.errors.map((x) => <span key={x.status} className="tiny" title={x.message}><Chip tone="grey">{x.status} {x.code}</Chip></span>)}
              </div>
              {editable && (
                <details>
                  <summary className="small" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit or confirm</summary>
                  <form action={saveApiEndpoint.bind(null, id, doc.id, e.id)} className="col" style={{ gap: 8, marginTop: 8 }}>
                    <div className="row" style={{ gap: 8 }}>
                      <label className="f" style={{ width: 120 }}>Method<select name="method" className="input" defaultValue={e.method}>{API_METHODS.map((m) => <option key={m}>{m}</option>)}</select></label>
                      <label className="f" style={{ flex: 1 }}>Path<input name="path" className="input" defaultValue={e.path} required /></label>
                    </div>
                    <label className="f">Summary<input name="summary" className="input" defaultValue={e.summary} required /></label>
                    <div className="grid2" style={{ gap: 8 }}>
                      <label className="f">Implements functions (comma-separated)<input name="functionIds" className="input" defaultValue={e.functionIds.join(", ")} /></label>
                      <label className="f">Roles allowed (comma-separated)<input name="roles" className="input" defaultValue={e.roles.join(", ")} placeholder="Customer, Credit officer" /></label>
                    </div>
                    <div className="grid2" style={{ gap: 8 }}>
                      <label className="f">Request fields: name | type | required | VAL-id<textarea name="request" className="input" rows={4} defaultValue={fieldLines(e.request)} placeholder="pan | string | yes | VAL-001" /></label>
                      <label className="f">Response fields: name | type | required<textarea name="response" className="input" rows={4} defaultValue={fieldLines(e.response)} /></label>
                    </div>
                    <label className="f">Errors: status | CODE | message<textarea name="errors" className="input" rows={4} defaultValue={e.errors.map((x) => `${x.status} | ${x.code} | ${x.message}`).join("\n")} /></label>
                    <span className="tiny muted">Types: string, number, integer, boolean, date, date-time, object, array.</span>
                    <div className="row" style={{ gap: 8 }}>
                      <button className="btn sm" name="intent" value="save">Save</button>
                      <button className="btn sm primary" name="intent" value="confirm">Save and confirm</button>
                      <button className="btn sm danger" formAction={removeApiEndpoint.bind(null, id, doc.id, e.id)} formNoValidate style={{ marginLeft: "auto" }}>Remove endpoint</button>
                    </div>
                  </form>
                </details>
              )}
              </div>
            </details>
          ))}

          {editable && (
            <details className="card">
              <summary className="small" style={{ cursor: "pointer", color: "var(--blue)" }}>Add an endpoint</summary>
              <form action={addApiEndpoint.bind(null, id, doc.id)} className="col" style={{ gap: 8, marginTop: 8 }}>
                <div className="row" style={{ gap: 8 }}>
                  <label className="f" style={{ width: 120 }}>Method<select name="method" className="input" defaultValue="GET">{API_METHODS.map((m) => <option key={m}>{m}</option>)}</select></label>
                  <label className="f" style={{ flex: 1 }}>Path<input name="path" className="input" required placeholder="/api/v1/applications/{id}" /></label>
                </div>
                <label className="f">Summary<input name="summary" className="input" required minLength={3} /></label>
                <label className="f">Implements functions (comma-separated)<input name="functionIds" className="input" placeholder={ws.fsd?.functions[0]?.id ?? "FN-001"} /></label>
                <button className="btn sm primary" style={{ alignSelf: "flex-start" }}>Add endpoint</button>
              </form>
            </details>
          )}
        </section>
      </div>
      )}
      <ChatPanel projectId={id} page="api-spec" path={`/projects/${id}/api-spec`} />
    </>
  );
}
