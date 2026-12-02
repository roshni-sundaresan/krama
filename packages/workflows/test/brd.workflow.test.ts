import { fileURLToPath } from "node:url";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AI_TASK_QUEUE, ORCHESTRATION_TASK_QUEUE, type AiActivities, type ProjectContext, type RunEvent } from "../src/index.js";

// Runs the real workflows on Temporal's time-skipping test server with mocked activities.
// Set KRAMA_SKIP_TEMPORAL_TESTS=1 to skip when offline.
const skip = process.env.KRAMA_SKIP_TEMPORAL_TESTS === "1";

const project: ProjectContext = {
  code: "LOP", name: "Loan Origination", clientName: "Client A", domain: "BFSI", entityType: "COMMERCIAL_BANK",
  platforms: ["Web"], government: false, existingProduction: false, accessibilityRequired: false, integrations: null, regulations: null,
};

let env: TestWorkflowEnvironment;
const events: RunEvent[] = [];
let failExtract = false;

const ai: AiActivities = {
  async extractRequirements(input) {
    if (failExtract) throw new Error("ValueError: bad input");
    return {
      requirements: [{ code: "FR-001", title: "Login", description: "Users must log in", type: "FUNCTIONAL", priority: "MUST",
        citations: [{ sourceItemId: input.sources[0]!.id, quote: "must log in" }], acceptanceCriteria: [] }],
      usage: [],
    };
  },
  async lensFindings() {
    return { findings: [{ lens: "L4", category: "governance", description: "No retention", severity: "HIGH", question: "How long?", proposedDefault: "3 years", relatedRequirementCodes: [], blocking: false }], usage: [] };
  },
  async fixRequirements(input) {
    return { requirements: input.requirements.map((r) => ({ ...r, acceptanceCriteria: [{ given: "a user", when: "they log in", then: "they see the dashboard" }] })), usage: [] };
  },
  async draftBrd(input) {
    return { document: { title: `BRD v${input.version}`, sections: [] }, usage: [] };
  },
  async draftFsd(input) {
    return { fsd: { title: `FSD from BRD v${input.brdVersion}`, functions: [{ id: "FN-001", title: "Login", brdIds: ["FR-001"] }] }, usage: [] };
  },
  async runTask(input) {
    return { data: { task: input.task, cases: [] }, usage: [] };
  },
  async deepAudit() {
    return { report: { readiness_assessment: { status: "NEEDS_CLARIFICATION", confidence_score: 70, estimation_risk_level: "MEDIUM", executive_summary: "ok" }, adversarial_gap_matrix: [], sign_off_blocker_questions: [] }, usage: [] };
  },
};

describe.skipIf(skip)("BRD workflows", () => {
  let workers: Worker[] = [];
  let running: Promise<void>[] = [];
  beforeAll(async () => {
    env = await TestWorkflowEnvironment.createTimeSkipping();
    const { nativeConnection } = env;
    workers = [
      await Worker.create({ connection: nativeConnection, taskQueue: ORCHESTRATION_TASK_QUEUE,
        workflowsPath: fileURLToPath(new URL("../src/workflows/index.ts", import.meta.url)),
        activities: { recordRunEvent: async (_id: string, e: RunEvent) => void events.push(e) } }),
      await Worker.create({ connection: nativeConnection, taskQueue: AI_TASK_QUEUE, activities: ai }),
    ];
    running = workers.map((w) => w.run());
  }, 120_000);
  afterAll(async () => {
    workers.forEach((w) => w.shutdown());
    await Promise.allSettled(running);
    await env?.teardown();
  });

  it("drafts requirements, lens findings, the BRD and the FSD in order", async () => {
    events.length = 0;
    await env.client.workflow.execute("brdDraftWorkflow", {
      taskQueue: ORCHESTRATION_TASK_QUEUE, workflowId: "t1",
      args: [{ tenantId: "t", projectId: "p", runId: "r1", version: 1, project, sources: [{ id: "s1", title: "MOM", kind: "UPLOAD", docType: "MOM", version: "1", text: "Users must log in." }] }],
    });
    expect(events.map((e) => e.type)).toEqual(["stage", "requirements", "stage", "findings", "stage", "brd", "stage", "document"]);
    const doc = events.at(-1) as Extract<RunEvent, { type: "document" }>;
    expect(doc.fsd?.title).toBe("FSD from BRD v1");
  });

  it("resumes from the saved stage: extraction and lenses are skipped", async () => {
    events.length = 0;
    await env.client.workflow.execute("brdDraftWorkflow", {
      taskQueue: ORCHESTRATION_TASK_QUEUE, workflowId: "t1b",
      args: [{ tenantId: "t", projectId: "p", runId: "r1b", version: 1, project, sources: [{ id: "s1", title: "MOM", kind: "UPLOAD", docType: "MOM", version: "1", text: "x" }],
        resume: { requirements: [{ code: "FR-001", title: "Login", description: "Users must log in", type: "FUNCTIONAL", priority: "MUST", citations: [{ sourceItemId: "s1", quote: "log in" }], acceptanceCriteria: [] }], findings: [] } }],
    });
    expect(events.map((e) => e.type === "stage" ? e.stage : e.type)).toEqual(["DRAFTING", "brd", "DRAFTING_FSD", "document"]);
  });

  it("quick draft: requirements and the BRD only, no lens pass and no FSD", async () => {
    events.length = 0;
    await env.client.workflow.execute("brdDraftWorkflow", {
      taskQueue: ORCHESTRATION_TASK_QUEUE, workflowId: "tq",
      args: [{ tenantId: "t", projectId: "p", runId: "rq", version: 1, mode: "quick", project, sources: [{ id: "s1", title: "MOM", kind: "UPLOAD", docType: "MOM", version: "1", text: "Users must log in." }] }],
    });
    expect(events.map((e) => e.type === "stage" ? e.stage : e.type)).toEqual(["EXTRACTING", "requirements", "DRAFTING", "brd", "document"]);
    expect((events.at(-1) as Extract<RunEvent, { type: "document" }>).skipFsd).toBe(true);
  });

  it("fix: rewrites only the flagged requirements and sections, keeps the rest", async () => {
    events.length = 0;
    const req = (code: string, description: string) => ({ code, title: code, description, type: "FUNCTIONAL" as const, priority: "MUST" as const, citations: [{ sourceItemId: "s1", quote: "x" }], acceptanceCriteria: [] });
    const previous = { title: "BRD", sections: [{ heading: "Scope", statements: [{ text: "kept", citations: [], requirementCodes: [], aiSuggested: true }] }] };
    await env.client.workflow.execute("brdDraftWorkflow", {
      taskQueue: ORCHESTRATION_TASK_QUEUE, workflowId: "tf",
      args: [{ tenantId: "t", projectId: "p", runId: "rf", version: 2, mode: "fix", project, previousDocument: previous, previousVersion: 1,
        sources: [{ id: "s1", title: "MOM", kind: "UPLOAD", docType: "MOM", version: "1", text: "x" }],
        resume: { requirements: [req("FR-001", "Users log in"), req("FR-002", "Users log out")], findings: [] },
        fix: { issues: [{ rule: "BA-G05", refs: ["FR-002"], text: "no GWT" }], requirementCodes: ["FR-002"], sections: ["Glossary"] } }],
    });
    expect(events.map((e) => e.type === "stage" ? e.stage : e.type)).toEqual(["FIXING_REQUIREMENTS", "requirements", "findings", "FIXING_SECTIONS", "brd", "document"]);
    const reqs = (events[1] as Extract<RunEvent, { type: "requirements" }>).requirements;
    expect(reqs.map((r) => [r.code, r.acceptanceCriteria.length])).toEqual([["FR-001", 0], ["FR-002", 1]]);
    const doc = (events.at(-1) as Extract<RunEvent, { type: "document" }>);
    expect(doc.skipFsd).toBe(true);
    expect(doc.document.sections).toHaveLength(20);
    expect(doc.document.sections.find((x) => x.heading === "Scope")?.statements[0]?.text).toBe("kept");
  });

  it("records a failure event when the AI step fails", async () => {
    events.length = 0;
    failExtract = true;
    await expect(env.client.workflow.execute("brdDraftWorkflow", {
      taskQueue: ORCHESTRATION_TASK_QUEUE, workflowId: "t2",
      args: [{ tenantId: "t", projectId: "p", runId: "r2", version: 1, project, sources: [{ id: "s1", title: "MOM", kind: "UPLOAD", docType: "MOM", version: "1", text: "x" }] }],
    })).rejects.toThrow();
    failExtract = false;
    expect(events.at(-1)?.type).toBe("failed");
  }, 60_000);

  it("runs a single AI task and returns its data", async () => {
    const out = await env.client.workflow.execute("aiTaskWorkflow", {
      taskQueue: ORCHESTRATION_TASK_QUEUE, workflowId: "t4",
      args: [{ runId: "x1", input: { task: "draft_test_cases", tenantId: "t", projectId: "p", project } }],
    });
    expect(out.data.task).toBe("draft_test_cases");
  });

  it("returns the Deep Audit report", async () => {
    const out = await env.client.workflow.execute("deepAuditWorkflow", {
      taskQueue: ORCHESTRATION_TASK_QUEUE, workflowId: "t3",
      args: [{ runId: "a1", tenantId: "t", projectId: "p", project, version: 1, document: { title: "BRD", sections: [] }, requirements: [], findings: [] }],
    });
    expect(out.report.readiness_assessment.status).toBe("NEEDS_CLARIFICATION");
  });
});
