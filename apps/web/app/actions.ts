"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { ARCH_INPUT_FIELDS, CreateProjectSchema, hasEntityType, type AcceptanceCriterion } from "@krama/shared";
import { AuthError } from "next-auth";
import { signIn, signOut } from "@/auth";
import { api, patch, post } from "@/lib/api";

/** Run an API mutation, then go back with a success or error notice. */
async function mutate(back: string, ok: string | ((result: unknown) => string), fn: () => Promise<unknown>): Promise<never> {
  let error: string | undefined;
  let result: unknown;
  try {
    result = await fn();
    if (typeof ok === "function") ok = ok(result);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  const [path, hash] = back.split("#");
  revalidatePath(path!.split("?")[0]!);
  const sep = path!.includes("?") ? "&" : "?";
  const q = error ? `error=${encodeURIComponent(error)}` : ok === "" ? "" : `ok=${encodeURIComponent(typeof ok === "string" ? ok : "Done")}`;
  redirect(`${path}${q ? `${sep}${q}` : ""}${hash ? `#${hash}` : ""}`);
}

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
/** A form value, or undefined when the field is empty or the form is absent. */
/** Backup approvers ticked on the send form. */
const also = (fd: FormData | undefined) => (fd ? fd.getAll("alsoApproverIds").map(String).filter(Boolean) : []);
const str0 = (fd: FormData | undefined, k: string) => (fd ? String(fd.get(k) ?? "").trim() || undefined : undefined);
/** The person ticked "use my tokens" on the confirmation card (see components/ai-run.tsx). */
const consentOf = (fd?: FormData) => {
  const feedback = String(fd?.get("feedback") ?? "").trim();
  return { confirmTokens: fd?.get("confirmTokens") === "yes", ...(feedback ? { feedback } : {}) };
};
/** Notice after a model-backed generation: says when the model failed and the rules were used instead. */
const aiDone = (what: string) => (r: unknown) => {
  const e = (r as { aiError?: string } | null)?.aiError;
  return e ? `${what} with the placeholder rules: the AI step failed (${e})` : `${what}`;
};
const bool = (fd: FormData, k: string) => fd.get(k) === "on" || fd.get(k) === "true";

// ---------- auth ----------
export async function devSignIn(fd: FormData) {
  try {
    await signIn("dev", { email: str(fd, "email").toLowerCase(), redirectTo: "/projects" });
  } catch (e) {
    // A refused email is an AuthError; anything else (including Next's redirect) passes through.
    if (e instanceof AuthError) redirect(`/sign-in?error=${e.type === "CredentialsSignin" ? "CredentialsSignin" : "SignInFailed"}`);
    throw e;
  }
}
export async function entraSignIn() {
  await signIn("microsoft-entra-id", { redirectTo: "/projects" });
}
export async function signOutAction() {
  await signOut({ redirectTo: "/sign-in" });
}

// ---------- projects and intake ----------
function intakeFromForm(fd: FormData) {
  return {
    name: str(fd, "name"),
    code: str(fd, "code").toUpperCase(),
    clientName: str(fd, "clientName"),
    description: str(fd, "description") || undefined,
    domain: str(fd, "domain"),
    entityType: str(fd, "entityType") || null,
    platforms: fd.getAll("platforms").map(String),
    government: bool(fd, "government"),
    existingProduction: bool(fd, "existingProduction"),
    accessibilityRequired: bool(fd, "accessibilityRequired"),
    sowReference: str(fd, "sowReference") || undefined,
    clientSignoffOwner: str(fd, "clientSignoffOwner"),
    regulations: str(fd, "regulations") || undefined,
    integrations: str(fd, "integrations") || undefined,
    projectType: str(fd, "projectType") || "STANDARD",
    brandFlow: str(fd, "projectType") === "BRAND_REFRESH" ? str(fd, "brandFlow") || "LIGHT" : null,
  };
}

export async function createProject(fd: FormData) {
  const parsed = CreateProjectSchema.safeParse(intakeFromForm(fd));
  if (!parsed.success) redirect(`/projects/new?error=${encodeURIComponent(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "))}`);
  let id = "";
  try {
    id = (await post<{ id: string }>("/projects", parsed.data)).id;
  } catch (e) {
    redirect(`/projects/new?error=${encodeURIComponent(e instanceof Error ? e.message : String(e))}`);
  }
  redirect(`/projects/${id}/intake?ok=Project+created`);
}

export async function updateIntake(projectId: string, fd: FormData) {
  const { code: _c, ...data } = intakeFromForm(fd);
  await mutate(`/projects/${projectId}/intake`, "Intake form saved", () => patch(`/projects/${projectId}/intake`, data));
}

export async function uploadSource(projectId: string, fd: FormData) {
  const files = fd.getAll("file").filter((f): f is File => f instanceof File && f.size > 0);
  await mutate(`/projects/${projectId}/intake#inputs`, files.length > 1 ? `${files.length} files uploaded and scanned. Tag each one.` : "File uploaded and scanned. Tag it.", async () => {
    if (!files.length) throw new Error("Choose at least one file to upload");
    const failed: string[] = [];
    for (const file of files) {
      const body = new FormData();
      body.set("file", file, file.name);
      await post(`/projects/${projectId}/sources/upload`, body).catch((e: unknown) => failed.push(`${file.name}: ${e instanceof Error ? e.message : String(e)}`));
    }
    if (failed.length) throw new Error(`${files.length - failed.length} of ${files.length} uploaded. Not uploaded: ${failed.join("; ")}`);
  });
}

export async function replaceSource(projectId: string, sourceId: string, fd: FormData) {
  const file = fd.get("file");
  await mutate(`/projects/${projectId}/intake#inputs`, "File replaced; the newer copy keeps the tags with a higher version. Regenerate the BRD and FSD to use it.", async () => {
    if (!(file instanceof File) || file.size === 0) throw new Error("Choose the newer file");
    const body = new FormData();
    body.set("file", file, file.name);
    await post(`/projects/${projectId}/sources/${sourceId}/replace`, body);
  });
}

export async function removeSource(projectId: string, sourceId: string) {
  await mutate(`/projects/${projectId}/intake#inputs`, (r) => ((r as { keptForHistory?: boolean })?.keptForHistory ? "Removed. Earlier BRD versions still show it as their source." : "Removed."), () => post(`/projects/${projectId}/sources/${sourceId}/remove`));
}

export async function importIdhi(projectId: string, fd: FormData) {
  await mutate(`/projects/${projectId}/intake`, "Meeting imported from iDhi", () => post(`/projects/${projectId}/sources/idhi-import`, { meetingId: str(fd, "meetingId") }));
}

export async function tagSource(projectId: string, sourceId: string, fd: FormData) {
  await mutate(`/projects/${projectId}/intake`, "Document tagged", () =>
    post(`/projects/${projectId}/sources/${sourceId}/tag`, {
      docType: str(fd, "docType"), version: str(fd, "version"), docDate: str(fd, "docDate"), provider: str(fd, "provider"), personalData: bool(fd, "personalData"),
    }),
  );
}

export async function addIntakeNote(projectId: string, fd: FormData) {
  await mutate(`/projects/${projectId}/intake#inputs`, "Added to the intake pack. Regenerate the BRD and FSD to use it.", () => post(`/projects/${projectId}/sources/notes`, { title: str(fd, "title"), text: str(fd, "text") }));
}

export async function updateIntakeNote(projectId: string, sourceId: string, fd: FormData) {
  await mutate(`/projects/${projectId}/intake#inputs`, "Note updated. Regenerate the BRD and FSD to use the change.", () => post(`/projects/${projectId}/sources/${sourceId}/note`, { title: str(fd, "title"), text: str(fd, "text") }));
}

export async function excludeSource(projectId: string, sourceId: string, excluded: boolean) {
  await mutate(`/projects/${projectId}/intake#inputs`, excluded ? "Left out of drafting. Regenerate to apply." : "Included in drafting again. Regenerate to apply.", () => post(`/projects/${projectId}/sources/${sourceId}/exclude`, { excluded }));
}

export async function confirmMasking(projectId: string, sourceId: string) {
  await mutate(`/projects/${projectId}/intake`, "Masking confirmed", () => post(`/projects/${projectId}/sources/${sourceId}/confirm-masking`));
}

// ---------- BRD ----------
export async function startDraft(projectId: string, fd?: FormData) {
  await mutate(
    `/projects/${projectId}/brd`,
    (r) => ((r as { engine?: string })?.engine && (r as { engine?: string }).engine !== "rules"
      ? "The AI is writing the BRD and FSD from the masked intake pack. This can take a few minutes."
      : "Krama is drafting the BRD and FSD with the placeholder rules. Add your AI key on your profile for a full AI draft."),
    () => post(`/projects/${projectId}/brd/draft`, consentOf(fd)),
  );
}

/** Quick draft: requirements and the BRD only, for a fast first read (the FSD is generated later from its page). */
export async function startQuickDraft(projectId: string, fd?: FormData) {
  await mutate(
    `/projects/${projectId}/brd`,
    (r) => ((r as { engine?: string })?.engine && (r as { engine?: string }).engine !== "rules"
      ? "Quick draft started: the AI is writing the requirements and the BRD (no FSD, no separate client-question pass)."
      : "Krama is drafting the BRD with the placeholder rules."),
    () => post(`/projects/${projectId}/brd/draft`, { ...consentOf(fd), mode: "quick" }),
  );
}

/** A new BRD version that changes only what the guardrail check flagged. */
export async function fixGuardrails(projectId: string, fd?: FormData) {
  await mutate(
    `/projects/${projectId}/brd`,
    "The AI is fixing the guardrail issues: only the flagged requirements and sections are rewritten.",
    () => post(`/projects/${projectId}/brd/draft`, { confirmTokens: fd?.get("confirmTokens") === "yes", mode: "fix" }),
  );
}

export async function pauseDraft(projectId: string) {
  await mutate(`/projects/${projectId}/brd`, (r) => {
    const k = (r as { kept?: { requirements: number; questions: number } } | null)?.kept;
    return `Drafting paused${k?.requirements ? `: ${k.requirements} requirements${k.questions ? ` and ${k.questions} client questions` : ""} are kept` : ""}. Change the model on your profile if you like, then resume; it continues from where it stopped.`;
  }, () => post(`/projects/${projectId}/brd/pause`));
}

export async function updateRequirement(projectId: string, requirementId: string, back: string, fd: FormData) {
  const gwt: AcceptanceCriterion[] = [];
  const given = fd.getAll("given").map(String), when = fd.getAll("when").map(String), then = fd.getAll("then").map(String);
  given.forEach((g, i) => {
    if (g.trim() || when[i]?.trim() || then[i]?.trim()) gwt.push({ given: g.trim(), when: (when[i] ?? "").trim(), then: (then[i] ?? "").trim() });
  });
  const confirmed = str(fd, "intent") === "confirm" ? true : undefined;
  await mutate(back, confirmed ? "Requirement confirmed" : "Requirement saved", () =>
    patch(`/requirements/${requirementId}`, { description: str(fd, "description") || undefined, acceptanceCriteria: gwt, confirmed }),
  );
}

export async function confirmAllRequirements(projectId: string, documentId: string, back: string) {
  await mutate(back, "All requirements confirmed", () => post(`/documents/${documentId}/requirements/confirm-all`));
}

/** Confirms every AI-drafted statement and requirement in the BRD in one step (after the BA has read them). */
export async function confirmDrafts(projectId: string, documentId: string, back: string) {
  await mutate(back, (r) => {
    const x = r as { statements?: number; requirements?: number };
    return `Confirmed ${x.statements ?? 0} statement${x.statements === 1 ? "" : "s"} and ${x.requirements ?? 0} requirement${x.requirements === 1 ? "" : "s"}.`;
  }, () => post(`/documents/${documentId}/confirm-drafts`));
}

/** Confirms one AI-drafted requirement (the BA has read it). */
export async function confirmRequirement(projectId: string, requirementId: string, back: string) {
  await mutate(back, "Requirement confirmed", () => patch(`/requirements/${requirementId}`, { confirmed: true }));
}

/** Applies every correction Krama can make without AI: confirms AI-drafted content, accepts proposed defaults on the given questions, records Deep Audit defaults. */
async function applyAutomaticBrdFixes(documentId: string, findingIds: string[]) {
  let statements = 0, requirements = 0;
  try {
    const drafts = await post<{ statements?: number; requirements?: number }>(`/documents/${documentId}/confirm-drafts`);
    statements = drafts.statements ?? 0;
    requirements = drafts.requirements ?? 0;
  } catch { /* nothing to confirm */ }
  let questions = 0;
  for (const id of findingIds) {
    try { await post(`/findings/${id}`, { action: "acceptDefault" }); questions++; } catch { /* already answered */ }
  }
  let gaps = 0;
  try { gaps = (await post<{ resolved?: number }>(`/documents/${documentId}/audit/resolve-all`)).resolved ?? 0; } catch { /* no current Deep Audit */ }
  return { statements, requirements, questions, gaps };
}

const fixSummary = (x: { statements: number; requirements: number; questions: number; gaps: number }) => {
  const parts = [
    x.statements ? `${x.statements} statement${x.statements === 1 ? "" : "s"}` : "",
    x.requirements ? `${x.requirements} requirement${x.requirements === 1 ? "" : "s"} confirmed` : "",
    x.questions ? `${x.questions} client question${x.questions === 1 ? "" : "s"} defaulted` : "",
    x.gaps ? `${x.gaps} Deep Audit finding${x.gaps === 1 ? "" : "s"} defaulted` : "",
  ].filter(Boolean);
  return parts.length ? `Applied automatic fixes: ${parts.join(", ")}.` : "Nothing to fix automatically.";
};

/** Guided correction tab: fixes every blocker that needs no AI (confirm drafts, default the blocking questions and audit findings). */
export async function fixAllBrdBlockers(projectId: string, documentId: string, back: string, fd?: FormData) {
  const ids = fd ? fd.getAll("findingId").map(String).filter(Boolean) : [];
  await mutate(back, (r) => `${fixSummary(r as { statements: number; requirements: number; questions: number; gaps: number })} Next: save and revalidate.`, () =>
    applyAutomaticBrdFixes(documentId, ids),
  );
}

/** Guided correction tab: fixes what it can without AI, then starts the AI rewrite of the remaining flagged parts as a new BRD version. */
export async function fixAllWithAi(projectId: string, documentId: string, back: string, fd?: FormData) {
  const ids = fd ? fd.getAll("findingId").map(String).filter(Boolean) : [];
  await mutate(back, (r) => `${fixSummary(r as { statements: number; requirements: number; questions: number; gaps: number })} Krama is now rewriting the flagged parts with AI as a new BRD version; this page refreshes when it finishes.`, async () => {
    const done = await applyAutomaticBrdFixes(documentId, ids);
    await post(`/projects/${projectId}/brd/draft`, { ...consentOf(fd), mode: "fix" });
    return done;
  });
}

/** Guided correction tab: saves the guardrail check and runs the Deep Audit to verify every blocker is resolved. */
export async function saveAndRevalidateBrd(projectId: string, documentId: string, back: string, fd?: FormData) {
  await mutate(back, (r) => {
    const a = r as { status?: string; criticalCount?: number };
    return a.status === "BLOCKED_HIGH_RISK"
      ? `Revalidation found ${a.criticalCount ?? 0} critical finding${a.criticalCount === 1 ? "" : "s"} still blocking. Fix them, then revalidate again.`
      : "Revalidation passed: the Deep Audit is clear. You can send the BRD for approval now.";
  }, async () => {
    await post(`/documents/${documentId}/guardrails/check`, {});
    return post(`/documents/${documentId}/audit`, consentOf(fd));
  });
}

/** Guided correction tab: records one Deep Audit decision without leaving the tab. */
export async function resolveGapHere(projectId: string, documentId: string, back: string, fd: FormData) {
  await mutate(back, "Decision added to the BRD. Revalidate to re-check the Deep Audit.", () =>
    post(`/documents/${documentId}/audit/resolve`, { gapId: str(fd, "gapId"), resolution: str(fd, "resolution") }),
  );
}

/** Guided correction tab: accepts every proposed Deep Audit default, then runs the audit again. */
export async function acceptAuditDefaultsHere(projectId: string, documentId: string, back: string, fd?: FormData) {
  await mutate(back, "Defaults recorded in the BRD and the Deep Audit re-ran", async () => {
    await post(`/documents/${documentId}/audit/resolve-all`);
    return post(`/documents/${documentId}/audit`, consentOf(fd));
  });
}

export async function statementAction(projectId: string, documentId: string, back: string, fd: FormData) {
  const stmt = str(fd, "statement");
  await mutate(back, "Saved", () =>
    post(`/documents/${documentId}/statements`, { section: Number(str(fd, "section")), statement: stmt === "" ? undefined : Number(stmt), action: str(fd, "op"), text: str(fd, "text") || undefined }),
  );
}

export async function findingAction(projectId: string, findingId: string, back: string, fd: FormData) {
  await mutate(back, "Question updated", () => post(`/findings/${findingId}`, { action: str(fd, "op"), answer: str(fd, "answer") || undefined }));
}

export async function submitBrd(projectId: string, documentId: string, back: string, fd?: FormData) {
  let error: string | undefined;
  let result: { submitted: boolean; message?: string; self?: boolean } | undefined;
  try {
    result = await post<{ submitted: boolean; message?: string; self?: boolean }>(`/documents/${documentId}/submit`, { ...consentOf(fd), approverId: str0(fd, "approverId"), alsoApproverIds: also(fd) });
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  revalidatePath(`/projects/${projectId}/brd`);
  revalidatePath(`/projects/${projectId}/brd/fix`);
  if (error) redirect(`${back}?error=${encodeURIComponent(error)}`);
  if (!result!.submitted) redirect(`${back}?error=${encodeURIComponent(result!.message ?? "Submission blocked")}`);
  redirect(`/projects/${projectId}/approvals?ok=${encodeURIComponent(result!.self ? "Deep Audit passed the gate. The BRD is waiting for your own approval" : "Deep Audit passed the gate. BRD sent for approval; the approver has been emailed")}`);
}

export async function runAudit(projectId: string, documentId: string, fd?: FormData) {
  await mutate(`/projects/${projectId}/audit`, "Deep Audit finished", () => post(`/documents/${documentId}/audit`, consentOf(fd)));
}

/** Records the BA's decision for one critical Deep Audit finding in the BRD. */
export async function resolveGap(projectId: string, documentId: string, fd: FormData) {
  await mutate(`/projects/${projectId}/audit#fix`, "Decision added to the BRD. Re-check when you are done.", () =>
    post(`/documents/${documentId}/audit/resolve`, { gapId: str(fd, "gapId"), resolution: str(fd, "resolution") }),
  );
}

/** Hands one critical finding to a BA on the project. */
export async function assignGap(projectId: string, documentId: string, fd: FormData) {
  await mutate(`/projects/${projectId}/audit#fix`, (r) => `Assigned to ${(r as { assigned?: string }).assigned ?? "the BA"}. They were emailed.`, () =>
    post(`/documents/${documentId}/audit/assign`, { gapId: str(fd, "gapId"), assigneeId: str(fd, "assigneeId"), note: str(fd, "note") || undefined }),
  );
}

/** Accepts every proposed default for the open critical findings, then runs the Deep Audit again. */
export async function resolveAllAndRecheck(projectId: string, documentId: string, fd?: FormData) {
  await mutate(`/projects/${projectId}/audit`, "Defaults recorded in the BRD and the Deep Audit re-ran", async () => {
    await post(`/documents/${documentId}/audit/resolve-all`);
    return post(`/documents/${documentId}/audit`, consentOf(fd));
  });
}

export async function decideBrd(projectId: string, documentId: string, fd: FormData) {
  const decision = str(fd, "decision");
  await mutate(`/projects/${projectId}/audit`, decision === "APPROVE" ? "BRD approved" : "Changes requested", () =>
    post(`/documents/${documentId}/decision`, { decision, note: str(fd, "note") || undefined }),
  );
}

export async function recordSignoff(projectId: string, documentId: string, fd: FormData) {
  await mutate(`/projects/${projectId}/audit`, "Client sign-off recorded; the FSD phase is unlocked", async () => {
    const body = new FormData();
    for (const k of ["signedByName", "signedByEmail", "signedOn", "note"]) if (str(fd, k)) body.set(k, str(fd, k));
    const ev = fd.get("evidence");
    if (ev instanceof File && ev.size > 0) body.set("evidence", ev, ev.name);
    await post(`/documents/${documentId}/signoff`, body);
  });
}

export async function withdrawSignoff(projectId: string, documentId: string, fd: FormData) {
  await mutate(`/projects/${projectId}/audit`, "Sign-off withdrawn; the next phase is locked again", () => post(`/documents/${documentId}/signoff/withdraw`, { note: str(fd, "note") }));
}

// ---------- stack and packs ----------
export async function selectStack(projectId: string, fd: FormData) {
  const domain = str(fd, "domain");
  await mutate(`/projects/${projectId}/stack`, "Stack saved, ADR recorded and guardrails pack generated for approval", () =>
    post(`/projects/${projectId}/stack`, { stackKey: str(fd, "stackKey"), domain, entityType: hasEntityType(domain) ? str(fd, "entityType") || null : null, rationale: str(fd, "rationale") }),
  );
}

export async function regeneratePack(projectId: string) {
  await mutate(`/projects/${projectId}/stack`, "Pack regenerated", () => post(`/projects/${projectId}/packs/regenerate`));
}

export async function packDecision(projectId: string, packId: string, fd: FormData) {
  const d = str(fd, "decision");
  await mutate(`/projects/${projectId}/stack`, d === "APPROVE" ? "Pack approved; downloads are open" : d === "REJECT" ? "Pack rejected" : "Pack withdrawn", () =>
    post(`/packs/${packId}/decision`, { decision: d, note: str(fd, "note") || undefined }),
  );
}

export async function addMember(projectId: string, back: string, fd: FormData) {
  await mutate(back, "Assigned to the project", () => post(`/projects/${projectId}/members`, { userId: str(fd, "userId") }));
}

// ---------- development ----------
export async function confirmChecklist(projectId: string, fd: FormData) {
  await mutate(`/projects/${projectId}/development`, "Checklist confirmed", () => post(`/projects/${projectId}/checklist`, { ticked: fd.getAll("ticked").map(String) }));
}

export async function checkUpload(projectId: string, fd: FormData) {
  const file = fd.get("file");
  await mutate(`/projects/${projectId}/development?view=check#check`, "Project check finished", async () => {
    if (!(file instanceof File) || file.size === 0) throw new Error("Choose a ZIP of your project");
    const body = new FormData();
    body.set("file", file, file.name);
    await post(`/projects/${projectId}/checks/upload`, body);
  });
}

export async function checkRepo(projectId: string, fd: FormData) {
  await mutate(`/projects/${projectId}/development?view=check#check`, "Project check finished", () => post(`/projects/${projectId}/checks/repo`, { repoUrl: str(fd, "repoUrl") }));
}

export async function requestException(projectId: string, fd: FormData) {
  const days = Number(str(fd, "days") || "14");
  await mutate(`/projects/${projectId}/development?view=exceptions#exceptions`, "Exception requested", () =>
    post(`/exceptions`, { projectId, ruleId: str(fd, "ruleId"), reason: str(fd, "reason"), compensatingControl: str(fd, "compensatingControl"), expiresAt: new Date(Date.now() + days * 86400000).toISOString() }),
  );
}

export async function decideException(projectId: string, id: string, fd: FormData) {
  await mutate(`/projects/${projectId}/development?view=exceptions#exceptions`, "Exception updated", () => post(`/exceptions/${id}/decision`, { decision: str(fd, "decision"), note: str(fd, "note") || undefined }));
}

// ---------- access ----------
/** Adds the email notice to the confirmation when admin rights changed. */
const accessMsg = (base: string) => (r: unknown) => {
  const n = (r as { notice?: { emailed: boolean; driver: string } | null } | null)?.notice;
  if (!n) return base;
  if (!n.emailed) return `${base}. The admin-rights email could not be sent; see the access log`;
  return n.driver === "log" ? `${base}. Admin-rights email written to the server log (email sending is not set up yet)` : `${base}. The person and all Super Admins have been emailed`;
};

export async function addUser(fd: FormData) {
  await mutate(`/access`, accessMsg("Access granted"), () => post(`/access/users`, { email: str(fd, "email"), name: str(fd, "name"), roles: fd.getAll("roles").map(String) }));
}

export async function updateUser(id: string, fd: FormData) {
  const active = str(fd, "active");
  await mutate(`/access`, accessMsg("Access updated"), () =>
    patch(`/access/users/${id}`, { roles: fd.has("rolesSent") ? fd.getAll("roles").map(String) : undefined, active: active ? active === "true" : undefined }),
  );
}

// ---------- guardrail management ----------
export async function createGuardrailDraft(vertical: string) {
  let id = "";
  try {
    id = (await post<{ id: string }>(`/guardrails/${vertical}/drafts`)).id;
  } catch (e) {
    redirect(`/guardrails?error=${encodeURIComponent(e instanceof Error ? e.message : String(e))}`);
  }
  redirect(`/guardrails/${id}?ok=${encodeURIComponent("New draft started from the live rules")}`);
}

/** Rule rows are posted as r<i>_<field>; rows with no title are ignored (empty "add a rule" rows). */
function rulesFromForm(fd: FormData) {
  const n = Number(fd.get("n") ?? 0);
  const rules = [];
  for (let i = 0; i < n; i++) {
    const title = str(fd, `r${i}_title`);
    if (!title) continue;
    rules.push({
      id: str(fd, `r${i}_id`) || undefined,
      topic: str(fd, `r${i}_topic`),
      title,
      text: str(fd, `r${i}_text`),
      level: str(fd, `r${i}_level`),
      sources: str(fd, `r${i}_sources`).split(",").map((s) => s.trim()).filter(Boolean),
      retired: bool(fd, `r${i}_retired`) || undefined,
    });
  }
  return rules;
}

export async function saveGuardrailDraft(id: string, fd: FormData) {
  await mutate(`/guardrails/${id}`, "Draft saved", () => patch(`/guardrails/versions/${id}`, { changeNote: str(fd, "changeNote"), rules: rulesFromForm(fd) }));
}

export async function uploadGuardrailDocument(id: string, fd: FormData) {
  const file = fd.get("file");
  await mutate(`/guardrails/${id}`, "Document uploaded and scanned", async () => {
    if (!(file instanceof File) || file.size === 0) throw new Error("Choose a Word (.docx) or PDF file");
    const body = new FormData();
    body.set("file", file, file.name);
    await post(`/guardrails/versions/${id}/document`, body);
  });
}

export async function publishGuardrails(id: string, fd: FormData) {
  await mutate(`/guardrails/${id}`, "Published. New and regenerated packs now use this version.", () => post(`/guardrails/versions/${id}/publish`, { changeNote: str(fd, "changeNote") }));
}

export async function discardGuardrailDraft(id: string) {
  let error: string | undefined;
  try {
    await post(`/guardrails/versions/${id}/discard`);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  revalidatePath("/guardrails");
  redirect(error ? `/guardrails/${id}?error=${encodeURIComponent(error)}` : "/guardrails?ok=Draft+discarded");
}

// ---------- FSD ----------
const linesOf = (fd: FormData, k: string) => str(fd, k).split("\n").map((l) => l.trim()).filter(Boolean);
const listOf = (fd: FormData, k: string) => str(fd, k).split(",").map((l) => l.trim()).filter(Boolean);
const fsdBack = (projectId: string, tab?: string) => `/projects/${projectId}/fsd${tab ? `?t=${tab}` : ""}`;

export async function draftFsdAction(projectId: string, fd?: FormData) {
  const changed = String(fd?.get("feedback") ?? "").trim();
  await mutate(fsdBack(projectId), (r) => {
    const x = r as { version?: number; aiError?: string } | null;
    return x?.aiError ? `FSD v${x.version} drafted with the placeholder rules: the AI step failed (${x.aiError})` : `FSD v${x?.version ?? ""} ${changed ? "regenerated with your changes" : "drafted from the BRD"}`;
  }, () => post(`/projects/${projectId}/fsd/draft`, consentOf(fd)));
}

export async function saveFsdFunction(projectId: string, docId: string, fnId: string, fd: FormData) {
  const confirm = str(fd, "intent") === "confirm";
  await mutate(`${fsdBack(projectId, "functions")}#${fnId}`, confirm ? `${fnId} confirmed` : `${fnId} saved`, () =>
    patch(`/fsd/${docId}/functions/${fnId}`, {
      title: str(fd, "title"), trigger: str(fd, "trigger"), steps: linesOf(fd, "steps"), outcome: str(fd, "outcome"),
      exceptions: linesOf(fd, "exceptions"), roles: listOf(fd, "roles"), brdIds: listOf(fd, "brdIds"), ...(confirm ? { confirmed: true } : {}),
    }),
  );
}

export async function confirmAllFsd(projectId: string, docId: string) {
  await mutate(fsdBack(projectId, "functions"), "All functions confirmed", () => post(`/fsd/${docId}/functions/confirm-all`));
}

/** Fields are one per line: name | type | required (yes/no) | VAL-id */
export async function saveFsdScreen(projectId: string, docId: string, scrId: string, fd: FormData) {
  await mutate(`${fsdBack(projectId, "screens")}#${scrId}`, `${scrId} saved`, async () => {
    const fields = linesOf(fd, "fields").map((l) => {
      const [name = "", type = "", req = "", val = ""] = l.split("|").map((x) => x.trim());
      return { name, type, mandatory: /^(y|yes|true|required)$/i.test(req), ...(val ? { validationId: val.toUpperCase() } : {}) };
    });
    if (fields.some((f) => !f.name || !f.type)) throw new Error("Each field line needs at least a name and a type: name | type | yes/no | VAL-001");
    await patch(`/fsd/${docId}/screens/${scrId}`, { title: str(fd, "title"), designLink: str(fd, "designLink") || undefined, fields });
  });
}

export async function addFsdValidation(projectId: string, docId: string, fd: FormData) {
  await mutate(fsdBack(projectId, "validations"), "Validation and message added", () => post(`/fsd/${docId}/validations`, { field: str(fd, "field"), rule: str(fd, "rule"), message: str(fd, "message") }));
}

export async function removeFsdValidation(projectId: string, docId: string, valId: string) {
  await mutate(fsdBack(projectId, "validations"), `${valId} removed`, () => api(`/fsd/${docId}/validations/${valId}`, { method: "DELETE" }));
}

export async function saveFsdIntegration(projectId: string, docId: string, intId: string | null, fd: FormData) {
  const body = { system: str(fd, "system"), purpose: str(fd, "purpose"), direction: str(fd, "direction") || "BOTH", data: str(fd, "data"), fallback: str(fd, "fallback") };
  await mutate(fsdBack(projectId, "integrations"), intId ? `${intId} saved` : "Integration added", () => (intId ? patch(`/fsd/${docId}/integrations/${intId}`, body) : post(`/fsd/${docId}/integrations`, body)));
}

// ---------- quick fixes for blocking guardrail issues (BRD and FSD) ----------
const gr = (projectId: string, kind: "brd" | "fsd", tab?: string) => `${kind === "brd" ? `/projects/${projectId}/brd?view=issues` : `${fsdBack(projectId, tab)}${tab ? "&" : "?"}view=issues`}#guardrails`;

/** FSD-G02: give a function its BRD IDs, or mark it technical. */
export async function fixFsdFunction(projectId: string, docId: string, fnId: string, tab: string, fd: FormData) {
  const brdIds = listOf(fd, "brdIds").map((x) => x.toUpperCase());
  const technical = bool(fd, "technical");
  await mutate(gr(projectId, "fsd", tab), `${fnId} fixed`, async () => {
    if (!brdIds.length && !technical) throw new Error("Enter the BRD IDs (for example FR-001, FR-002) or tick technical");
    await patch(`/fsd/${docId}/functions/${fnId}`, { brdIds: technical ? [] : brdIds, technical });
  });
}

/** The person says which design counts for a screen (Figma or the one made in Krama) and confirms it. */
export async function setFsdDesignRef(projectId: string, docId: string, scrId: string, tab: string, back: "guardrails" | "screen", fd: FormData) {
  const source = str(fd, "source");
  const link = str(fd, "designLink");
  const dest = back === "guardrails" ? gr(projectId, "fsd", tab) : `${fsdBack(projectId, tab)}#${scrId}`;
  await mutate(dest, `${scrId}: ${source === "KRAMA" ? "the Krama design" : "the Figma design"} is confirmed as its design`, async () => {
    if (source !== "FIGMA" && source !== "KRAMA") throw new Error("Choose Figma or the Krama design");
    if (source === "FIGMA" && !/^https?:\/\//i.test(link)) throw new Error("Paste the Figma link (it starts with https://)");
    await patch(`/fsd/${docId}/screens/${scrId}`, { designSource: source, designConfirmed: true, ...(source === "FIGMA" ? { designLink: link } : {}) });
  });
}

/** FSD-G05: link one screen (or every screen listed) to its design. */
export async function fixFsdScreenLink(projectId: string, docId: string, scrIds: string[], tab: string, fd: FormData) {
  const link = str(fd, "designLink");
  await mutate(gr(projectId, "fsd", tab), scrIds.length === 1 ? `${scrIds[0]} linked to its design` : `${scrIds.length} screens linked to the design`, async () => {
    if (!/^https?:\/\//i.test(link)) throw new Error("Paste the design link (it starts with https://)");
    for (const id of scrIds) await patch(`/fsd/${docId}/screens/${id}`, { designLink: link, designSource: "FIGMA", designConfirmed: true });
  });
}

/** FSD-G06: record the fallback for an integration. */
export async function fixFsdFallback(projectId: string, docId: string, intId: string, tab: string, fd: FormData) {
  const fallback = str(fd, "fallback");
  await mutate(gr(projectId, "fsd", tab), `${intId} fallback saved`, async () => {
    if (fallback.length < 3 || /to be confirmed/i.test(fallback)) throw new Error("State what happens when the other system is down (not “to be confirmed”)");
    await patch(`/fsd/${docId}/integrations/${intId}`, { fallback });
  });
}

/** FSD-G13: confirm every AI-drafted function, then stay on the guardrail list. */
export async function confirmFsdHere(projectId: string, docId: string, tab: string) {
  await mutate(gr(projectId, "fsd", tab), "All functions confirmed", () => post(`/fsd/${docId}/functions/confirm-all`));
}

export async function submitFsd(projectId: string, docId: string, fd?: FormData) {
  await mutate(`/projects/${projectId}/approvals`, (r) => ((r as { self?: boolean })?.self ? "FSD is waiting for your own approval" : "FSD sent for approval; the approver has been emailed"), () => post(`/fsd/${docId}/submit`, { approverId: str0(fd, "approverId"), alsoApproverIds: also(fd) }));
}

export async function recheckGuardrails(projectId: string, kind: "brd" | "fsd", docId: string, back: string) {
  if (!projectId) return;
  await mutate(back, "Guardrail check re-run and recorded", () =>
    post(kind === "brd" ? `/documents/${docId}/guardrails/check` : `/fsd/${docId}/guardrails/check`, {}),
  );
}

export async function reviewFsd(projectId: string, docId: string, fd: FormData) {
  const verdict = str(fd, "verdict") === "CHANGES" ? "CHANGES" : "OK";
  await mutate(fsdBack(projectId), verdict === "OK" ? "Review recorded: OK" : "Review recorded: changes requested", () => post(`/fsd/${docId}/review`, { verdict, note: str(fd, "note") || undefined, role: str(fd, "role") || undefined }));
}

export async function decideFsd(projectId: string, docId: string, fd: FormData) {
  const decision = str(fd, "decision") === "CHANGES" ? "CHANGES" : "APPROVE";
  await mutate(fsdBack(projectId), decision === "APPROVE" ? "FSD approved" : "Changes requested", () => post(`/fsd/${docId}/decision`, { decision, note: str(fd, "note") || undefined }));
}

export async function signoffFsd(projectId: string, docId: string, fd: FormData, back?: string) {
  await mutate(back ?? fsdBack(projectId), "Client approval recorded; UI/UX design and API specification are open", () => post(`/fsd/${docId}/signoff`, signoffForm(fd)));
}

/** The client-approval form as multipart, with the optional evidence file (the client's approval email). */
function signoffForm(fd: FormData) {
  const body = new FormData();
  for (const k of ["signedByName", "signedByEmail", "signedOn", "note"]) if (str(fd, k)) body.set(k, str(fd, k));
  const ev = fd.get("evidence");
  if (ev instanceof File && ev.size > 0) body.set("evidence", ev, ev.name);
  return body;
}

// ---------- approvals (spec 11) ----------
const approvalsBack = (projectId: string) => `/projects/${projectId}/approvals`;
const DECIDE_PATH: Record<string, (id: string) => string> = { BRD: (id) => `/documents/${id}/decision`, FSD: (id) => `/fsd/${id}/decision`, UIUX_DESIGN: (id) => `/design/${id}/decision`, TEST_CASES: (id) => `/test-cases/${id}/decision` };

/** Approve or request rework from the approval page (assigned approver, self-approval or Super Admin). */
export async function decideApproval(projectId: string, type: string, docId: string, fd: FormData) {
  const decision = str(fd, "decision") === "CHANGES" ? "CHANGES" : "APPROVE";
  const path = DECIDE_PATH[type];
  await mutate(approvalsBack(projectId), decision === "APPROVE" ? (type === "TEST_CASES" ? "Approved. Next: start the testing rounds" : "Approved. Next: record the client's approval when it arrives") : "Rework requested; the team has been emailed", async () => {
    if (!path) throw new Error("This document has no approval step");
    return post(path(docId), { decision, note: str(fd, "note") || undefined });
  });
}

export async function reassignApprover(projectId: string, docId: string, fd: FormData) {
  await mutate(approvalsBack(projectId), "Approver changed; they have been emailed", () => post(`/documents/${docId}/approver`, { approverId: str(fd, "approverId"), note: str(fd, "note") || undefined }));
}

/** Records the client's approval (received outside Krama) from the approval page. */
export async function recordClientApproval(projectId: string, type: string, docId: string, fd: FormData) {
  const back = approvalsBack(projectId);
  if (type === "BRD") {
    await mutate(back, "Client approval of the BRD recorded; the FSD can be sent for approval", () => post(`/documents/${docId}/signoff`, signoffForm(fd)));
  } else if (type === "FSD") {
    await signoffFsd(projectId, docId, fd, back);
  } else {
    await mutate(back, "Client approval of the design recorded", () => post(`/design/${docId}/signoff`, signoffOf(fd)));
  }
}

export async function saveApprovalSettings(fd: FormData) {
  await mutate("/access", "Approval settings saved", () => patch(`/approvals/settings`, { superAdminCanApprove: fd.get("superAdminCanApprove") === "on" }));
}

// ---------- shared review helpers for later phases ----------
const decisionOf = (fd: FormData) => ({ decision: str(fd, "decision") === "CHANGES" ? ("CHANGES" as const) : ("APPROVE" as const), note: str(fd, "note") || undefined });
const signoffOf = (fd: FormData) => ({ signedByName: str(fd, "signedByName"), signedByEmail: str(fd, "signedByEmail"), signedOn: str(fd, "signedOn"), note: str(fd, "note") || undefined });

// ---------- UI/UX design ----------
const designBack = (projectId: string) => `/projects/${projectId}/design`;

export async function startDesign(projectId: string, fd?: FormData) {
  const basis = str0(fd, "basis");
  await mutate(designBack(projectId), aiDone("Design hand-off started"), () => post(`/projects/${projectId}/design/start`, { ...consentOf(fd), ...(basis ? { basis } : {}) }));
}

/** Upload designs the team already has (Krama's "Drawn screens" .zip, .html files or exported images) and view them as screens. */
export async function importDesigns(projectId: string, fd: FormData) {
  const files = fd.getAll("file").filter((f): f is File => f instanceof File && f.size > 0);
  await mutate(designBack(projectId), (r) => {
    const x = r as { added?: number; updated?: number; skipped?: string[] };
    const parts = [x.added ? `${x.added} new` : "", x.updated ? `${x.updated} updated` : ""].filter(Boolean).join(", ");
    return `Uploaded: ${parts || "nothing new"}. The screens are below.${x.skipped?.length ? ` Not used: ${x.skipped.join("; ")}` : ""}`;
  }, async () => {
    if (!files.length) throw new Error("Choose at least one file to upload");
    const body = new FormData();
    for (const f of files) body.append("file", f, f.name);
    return post(`/projects/${projectId}/design/import`, body);
  });
}

const stackBack = (projectId: string, tab: string) => `/projects/${projectId}/stack?tab=${tab}`;

/** Tech Architect: the facts and constraints Krama should design from (one block per topic). */
export async function saveArchInputs(projectId: string, fd: FormData) {
  const inputs = Object.fromEntries(ARCH_INPUT_FIELDS.map((f) => [f.key, str(fd, f.key)]));
  await mutate(stackBack(projectId, "inputs"), "Inputs saved. Krama uses them the next time you ask for a stack recommendation or the architecture.", () =>
    api(`/projects/${projectId}/architecture/inputs`, { method: "PUT", body: JSON.stringify({ inputs }) }));
}

type Sel = { areas: string[]; customAreas: { key: string; label: string }[]; picks: Record<string, { name: string; source: "AI" | "CUSTOM"; note?: string }[]> };
const loadSelection = async (projectId: string): Promise<Sel> =>
  (await api<{ selection: Sel | null }>(`/projects/${projectId}/architecture`)).selection ?? { areas: [], customAreas: [], picks: {} };
const saveSel = (projectId: string, sel: Sel) => api(`/projects/${projectId}/architecture/selection`, { method: "PUT", body: JSON.stringify(sel) });

/** Step 1: the development areas that apply (built-in ones ticked, plus any the architect adds). Picks of areas that stay are kept. */
export async function saveStackAreas(projectId: string, fd: FormData) {
  const prev = await loadSelection(projectId);
  const areas = fd.getAll("area").map(String);
  const kept = prev.customAreas.filter((c) => fd.getAll("customKeep").map(String).includes(c.key));
  const extra = str(fd, "customArea").split(",").map((x) => x.trim()).filter(Boolean).map((label) => ({ key: `custom-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 30)}`, label }));
  const customAreas = [...kept, ...extra.filter((e) => !kept.some((k) => k.key === e.key))];
  const keep = new Set([...areas, ...customAreas.map((c) => c.key)]);
  const picks = Object.fromEntries(Object.entries(prev.picks).filter(([k]) => keep.has(k)));
  await mutate(`${stackBack(projectId, "areas")}&step=2`, "Development areas saved. Ask Krama for options, or add your own technologies.", () => saveSel(projectId, { areas, customAreas, picks }));
}

/** Step 3: the technologies chosen per area: ticked Krama options plus the architect's own (comma separated). */
export async function saveStackPicks(projectId: string, fd: FormData) {
  const prev = await loadSelection(projectId);
  const picks: Sel["picks"] = {};
  for (const key of [...prev.areas, ...prev.customAreas.map((c) => c.key)]) {
    const ai = fd.getAll(`pick:${key}`).map(String).map((name) => ({ name, source: "AI" as const }));
    const own = str(fd, `custom:${key}`).split(",").map((x) => x.trim()).filter(Boolean).map((name) => ({ name, source: "CUSTOM" as const }));
    picks[key] = [...ai, ...own];
  }
  await mutate(`${stackBack(projectId, "areas")}&step=4`, "Your technology choices are saved.", () => saveSel(projectId, { ...prev, picks }));
}

/** Step 4: the architect finalises the proposed stack. */
export async function finaliseStack(projectId: string) {
  await mutate(`${stackBack(projectId, "areas")}&step=4`, "The technology stack is finalised. Draft the architecture next.", () => post(`/projects/${projectId}/architecture/selection/finalise`));
}

/** Ask Krama to recommend the stack from the BRD, FSD and designs (uses the architect's own tokens). */
export async function recommendStack(projectId: string, fd?: FormData) {
  await mutate(`${stackBack(projectId, "areas")}&step=3`, "Krama's options for each area are ready below.", () =>
    post(`/projects/${projectId}/architecture/recommend`, { confirmTokens: fd?.get("confirmTokens") === "yes", ...(str0(fd, "feedback") ? { change: str0(fd, "feedback") } : {}) }));
}

/** Ask Krama to draft the end-to-end architecture for the chosen (or recommended) stack. */
export async function draftArchitecture(projectId: string, fd?: FormData) {
  await mutate(stackBack(projectId, "architecture"), "The architecture is drafted.", () =>
    post(`/projects/${projectId}/architecture/draft`, { confirmTokens: fd?.get("confirmTokens") === "yes", ...(str0(fd, "feedback") ? { change: str0(fd, "feedback") } : {}) }));
}

const codeBack = (projectId: string) => `/projects/${projectId}/stack?tab=code`;

/** Tech Architect: link the project's git repository (the token is checked, then stored encrypted). */
export async function linkGit(projectId: string, fd: FormData) {
  await mutate(codeBack(projectId), "Repository linked.", () =>
    api(`/projects/${projectId}/git`, { method: "PUT", body: JSON.stringify({ repoUrl: str(fd, "repoUrl"), branch: str0(fd, "branch"), token: str0(fd, "token") }) }));
}
export async function unlinkGit(projectId: string) {
  await mutate(codeBack(projectId), "Repository unlinked. Its token was deleted.", () => api(`/projects/${projectId}/git`, { method: "DELETE" }));
}
export async function testGit(projectId: string) {
  await mutate(codeBack(projectId), "Connection checked.", () => post(`/projects/${projectId}/git/test`));
}
export async function saveGitMcp(projectId: string, fd: FormData) {
  await mutate(codeBack(projectId), "MCP server saved and checked.", () =>
    api(`/projects/${projectId}/git/mcp`, { method: "PUT", body: JSON.stringify({ name: str0(fd, "name"), url: str(fd, "url"), token: str0(fd, "token") }) }));
}
export async function removeGitMcp(projectId: string) {
  await mutate(codeBack(projectId), "MCP server removed.", () => api(`/projects/${projectId}/git/mcp`, { method: "DELETE" }));
}
export async function testGitMcp(projectId: string) {
  await mutate(codeBack(projectId), "MCP server checked.", () => post(`/projects/${projectId}/git/mcp/test`));
}

/** Ask Krama to write the project scaffold for the chosen stack and the drafted architecture. */
export async function generateCode(projectId: string, fd?: FormData) {
  // Starts the run and returns at once: the page shows the progress and the download when it is done.
  await mutate(`${codeBack(projectId)}#progress`, "Code generation started. Follow the progress below; you can leave this page and come back.", () => post(`/projects/${projectId}/code/generate`, { confirmTokens: fd?.get("confirmTokens") === "yes", ...(str0(fd, "feedback") ? { change: str0(fd, "feedback") } : {}) }));
}

/** Generate the code for ONE development layer (frontend, backend, mobile ...) of the selected stack. */
export async function generateLayerCode(projectId: string, layer: string, fd?: FormData) {
  await mutate(`${codeBack(projectId)}&layer=${encodeURIComponent(layer)}#progress`, "Code generation started for this layer. Follow the progress below; you can leave this page and come back.", () =>
    post(`/projects/${projectId}/code/generate`, { confirmTokens: fd?.get("confirmTokens") === "yes", layer, ...(str0(fd, "feedback") ? { change: str0(fd, "feedback") } : {}) }));
}

/** Commit the chosen files of a generated layer and push them to the layer's working branch. */
export async function pushLayerCode(projectId: string, layer: string, bundleId: string, fd: FormData) {
  const merge = fd.get("onMoved") === "merge";
  const policy = str0(fd, "conflictPolicy");
  await mutate(`${codeBack(projectId)}&layer=${encodeURIComponent(layer)}&bundle=${bundleId}#push`, (r) => {
    const x = r as { branch?: string; files?: number; commitSha?: string; skippedIdentical?: number; merged?: string[]; resolved?: string[] };
    const plural = (n: number) => `${n} file${n === 1 ? "" : "s"}`;
    const extra = [
      x.skippedIdentical ? `${plural(x.skippedIdentical)} already identical and skipped.` : "",
      x.merged?.length ? `The branch had moved: ${plural(x.merged.length)} merged with the newer repository changes (${x.merged.slice(0, 4).join(", ")}${x.merged.length > 4 ? "…" : ""}).` : "",
      x.resolved?.length ? `Conflicting lines resolved by your choice in ${plural(x.resolved.length)} (${x.resolved.slice(0, 4).join(", ")}${x.resolved.length > 4 ? "…" : ""}): read them in the repository.` : "",
    ].filter(Boolean).join(" ");
    return `Committed and pushed ${plural(x.files ?? 0)} to ${x.branch} (commit ${String(x.commitSha ?? "").slice(0, 7)}).${extra ? ` ${extra}` : ""}`;
  }, () => post(`/projects/${projectId}/code/layers/${encodeURIComponent(layer)}/push`, {
    bundleId, paths: fd.getAll("path").map(String), message: str(fd, "message"),
    ...(str0(fd, "expectedHead") ? { expectedHead: str0(fd, "expectedHead") } : {}),
    ...(merge ? { onMoved: "merge", conflictPolicy: policy === "ours" || policy === "theirs" ? policy : "stop" } : {}),
  }));
}

const viewerBack = (projectId: string, layer: string, bundleId: string, path: string, edit = false) =>
  `${codeBack(projectId)}&layer=${encodeURIComponent(layer)}&bundle=${bundleId}&file=${encodeURIComponent(path)}${edit ? "&edit=1" : ""}#viewer`;

/** Save a developer's edit to one generated file before it is committed. */
export async function saveCodeFile(projectId: string, layer: string, bundleId: string, fd: FormData) {
  const path = str(fd, "path");
  // Browsers send line breaks in a text area as CR LF; the repository keeps LF.
  const content = String(fd.get("content") ?? "").replace(/\r\n/g, "\n");
  await mutate(viewerBack(projectId, layer, bundleId, path), "File saved. It is committed only when you push.", () =>
    api(`/projects/${projectId}/code/${bundleId}/file`, { method: "PUT", body: JSON.stringify({ path, content }) }));
}

/** Put back the text Krama generated for a file that was edited or regenerated. */
export async function restoreCodeFile(projectId: string, layer: string, bundleId: string, fd: FormData) {
  const path = str(fd, "path");
  await mutate(viewerBack(projectId, layer, bundleId, path), "The generated text of this file is back.", () => post(`/projects/${projectId}/code/${bundleId}/file/restore`, { path }));
}

/** The model rewrites one file following the developer's request. */
export async function regenerateCodeFile(projectId: string, layer: string, bundleId: string, path: string, fd: FormData) {
  await mutate(viewerBack(projectId, layer, bundleId, path), "File regenerated. Read it, edit it if needed, and push when you are happy.", () =>
    post(`/projects/${projectId}/code/${bundleId}/file/regenerate`, { path, change: str(fd, "feedback"), confirmTokens: fd.get("confirmTokens") === "yes" }));
}

/** Map a layer to its own repository and working branch. */
export async function saveLayerRepo(projectId: string, layer: string, fd: FormData) {
  const auth = ["TOKEN", "OAUTH", "APP"].includes(str(fd, "authMode")) ? `&auth=${str(fd, "authMode").toLowerCase()}` : "";
  await mutate(`${codeBack(projectId)}&layer=${encodeURIComponent(layer)}${auth}#repo`, "Repository mapped for this layer and checked.", () =>
    api(`/projects/${projectId}/code/layers/${encodeURIComponent(layer)}/repo`, { method: "PUT", body: JSON.stringify({ repoUrl: str(fd, "repoUrl"), branch: str(fd, "branch"), ...(str0(fd, "token") ? { token: str0(fd, "token") } : {}), ...(["TOKEN", "OAUTH", "APP"].includes(str(fd, "authMode")) ? { authMode: str(fd, "authMode") } : {}) }) }));
}
/** Send the developer to GitHub or Microsoft to approve Krama; they come back through /git/callback/<provider>. */
export async function connectGitAccount(projectId: string, layer: string, provider: "github" | "azure") {
  const back = `${codeBack(projectId)}&layer=${encodeURIComponent(layer)}&auth=oauth`;
  let url: string;
  try {
    url = (await post<{ url: string }>(`/git/oauth/${provider}/start`, { returnTo: back })).url;
  } catch (e) {
    redirect(`${back}&error=${encodeURIComponent(e instanceof Error ? e.message : "Could not start the sign-in")}#repo`);
  }
  redirect(url);
}
export async function disconnectGitAccount(projectId: string, layer: string, provider: "github" | "azure") {
  await mutate(`${codeBack(projectId)}&layer=${encodeURIComponent(layer)}&auth=oauth#repo`, "Account disconnected. Its saved sign-in was deleted.", () => api(`/git/oauth/${provider}`, { method: "DELETE" }));
}
export async function testLayerRepo(projectId: string, layer: string, auth = "") {
  await mutate(`${codeBack(projectId)}&layer=${encodeURIComponent(layer)}${auth ? `&auth=${auth}` : ""}#repo`, "Repository checked.", () => post(`/projects/${projectId}/code/layers/${encodeURIComponent(layer)}/repo/test`));
}
export async function removeLayerRepo(projectId: string, layer: string, auth = "") {
  await mutate(`${codeBack(projectId)}&layer=${encodeURIComponent(layer)}${auth ? `&auth=${auth}` : ""}#repo`, "Repository mapping and token removed.", () => api(`/projects/${projectId}/code/layers/${encodeURIComponent(layer)}/repo`, { method: "DELETE" }));
}

/** Push a generated version to a NEW branch of the linked GitHub repository and open a draft pull request. */
export async function pushCode(projectId: string, bundleId: string, fd: FormData) {
  await mutate(`${codeBack(projectId)}&bundle=${bundleId}`, (r) => {
    const x = r as { branch?: string; prUrl?: string | null; note?: string | null };
    return `Pushed to the new branch ${x.branch}.${x.prUrl ? " A draft pull request is open." : ""}${x.note ? ` ${x.note}` : ""} Details are under the version below.`;
  }, () => post(`/projects/${projectId}/code/${bundleId}/push`, { branch: str0(fd, "branch"), openPr: fd.get("openPr") === "on" }));
}

export async function saveDesignScreen(projectId: string, docId: string, dsnId: string, fd: FormData) {
  const ready = str(fd, "intent") === "ready";
  await mutate(`${designBack(projectId)}#${dsnId}`, ready ? `${dsnId} marked ready` : `${dsnId} saved`, () =>
    patch(`/design/${docId}/screens/${dsnId}`, {
      link: str(fd, "link"), prototypeLink: str(fd, "prototypeLink"),
      states: { empty: bool(fd, "st_empty"), loading: bool(fd, "st_loading"), error: bool(fd, "st_error"), success: bool(fd, "st_success") },
      tokensOnly: bool(fd, "tokensOnly"), a11yNotes: str(fd, "a11yNotes"), ...(ready ? { ready: true } : {}),
    }),
  );
}

const FIXED: Record<string, string> = { "DES-G01": "All screens confirmed as tokens-only", "DES-G02": "All four states confirmed on every screen", "DES-G03": "Design link added to the screens that had none", "DES-G05": "Design system link saved", "DES-G06": "All screens marked ready for hand-off" };
export async function fixDesignRule(projectId: string, docId: string, rule: string, fd: FormData) {
  const value = str(fd, "value");
  await mutate(`${designBack(projectId)}?view=issues`, FIXED[rule] ?? "Fixed", () => post(`/design/${docId}/fix`, { rule, ...(value ? { value } : {}) }));
}

/** One screen drawn from the progress runner; returns instead of redirecting so the next screen can follow. */
export async function drawDesignStep(projectId: string, docId: string, dsnId: string, feedback?: string): Promise<{ ok: boolean; error?: string; html?: string }> {
  try {
    const r = await post<{ html?: string }>(`/design/${docId}/screens/${dsnId}/visual`, { confirmTokens: true, ...(feedback?.trim() ? { feedback: feedback.trim() } : {}) });
    revalidatePath(`${designBack(projectId)}?view=issues`);
    return { ok: true, html: r?.html };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Remembers that a drawing run started or ended, so it can resume after an interruption. */
export async function setDrawRun(docId: string, active: boolean, total: number): Promise<void> {
  try { await post(`/design/${docId}/draw-run`, { active, total }); } catch { /* best effort: the screens drawn are saved either way */ }
}

/** Redraw one screen with a change request. */
export async function redrawDesignScreen(projectId: string, docId: string, dsnId: string, fd: FormData) {
  await mutate(`${`${designBack(projectId)}?view=issues`}#${dsnId}`, `${dsnId} redrawn`, () => post(`/design/${docId}/screens/${dsnId}/visual`, { confirmTokens: true, feedback: str(fd, "feedback") }));
}

/** Quick fix on the design page: applies every ticked blocking rule (and the link for DES-G03) in one go. */
export async function fixDesignBlocking(projectId: string, docId: string, fd: FormData) {
  const rules = fd.getAll("rule").map(String).filter((r) => ["DES-G01", "DES-G02", "DES-G06"].includes(r));
  const link = str(fd, "link");
  if (!rules.length && !link) await mutate(`${designBack(projectId)}?view=issues`, () => "", async () => { throw new Error("Tick a rule to confirm, or paste a design link"); });
  await mutate(`${designBack(projectId)}?view=issues`, `Fixed: ${[...(link ? ["design links"] : []), ...rules].join(", ")}`, async () => {
    if (link) await post(`/design/${docId}/fix`, { rule: "DES-G03", value: link });
    for (const rule of rules) await post(`/design/${docId}/fix`, { rule });
  });
}

export async function saveDesignSettings(projectId: string, docId: string, fd: FormData) {
  await mutate(designBack(projectId), "Design setup saved", () => patch(`/design/${docId}/settings`, { designSystem: str(fd, "designSystem"), figmaFile: str(fd, "figmaFile"), lookAndFeel: str(fd, "lookAndFeel") }));
}

/** Saves the edits on a design screen (or the design setup) and sends the design for approval in one step. */
export async function saveAndSendDesign(projectId: string, docId: string, target: string, fd: FormData) {
  let saved = false;
  let error: string | undefined;
  try {
    if (target === "settings") await patch(`/design/${docId}/settings`, { designSystem: str(fd, "designSystem"), figmaFile: str(fd, "figmaFile"), lookAndFeel: str(fd, "lookAndFeel") });
    else await patch(`/design/${docId}/screens/${target}`, {
      link: str(fd, "link"), prototypeLink: str(fd, "prototypeLink"),
      states: { empty: bool(fd, "st_empty"), loading: bool(fd, "st_loading"), error: bool(fd, "st_error"), success: bool(fd, "st_success") },
      tokensOnly: bool(fd, "tokensOnly"), a11yNotes: str(fd, "a11yNotes"),
    });
    saved = true;
    await post(`/design/${docId}/submit`, { approverId: str0(fd, "approverId"), alsoApproverIds: also(fd) });
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  revalidatePath(designBack(projectId));
  if (error) redirect(`${designBack(projectId)}?error=${encodeURIComponent(saved ? `Your changes are saved, but the design was not sent for approval: ${error}` : error)}`);
  redirect(`/projects/${projectId}/approvals?ok=${encodeURIComponent("Changes saved and the design sent for approval; the approver has been emailed")}`);
}

export async function submitDesign(projectId: string, docId: string, fd?: FormData) {
  await mutate(`/projects/${projectId}/approvals`, "Design sent for approval; the UI/UX Lead has been emailed", () => post(`/design/${docId}/submit`, { approverId: str0(fd, "approverId"), alsoApproverIds: also(fd) }));
}

export async function decideDesign(projectId: string, docId: string, fd: FormData) {
  const d = decisionOf(fd);
  await mutate(designBack(projectId), d.decision === "APPROVE" ? "Design approved" : "Changes requested", () => post(`/design/${docId}/decision`, d));
}

export async function signoffDesign(projectId: string, docId: string, fd: FormData) {
  await mutate(designBack(projectId), "Client sign-off on the design recorded", () => post(`/design/${docId}/signoff`, signoffOf(fd)));
}

// ---------- API specification ----------
const apiBack = (projectId: string) => `/projects/${projectId}/api-spec`;

/** Fields are one per line: name | type | yes/no | VAL-id */
function apiFields(fd: FormData, k: string) {
  return linesOf(fd, k).map((l) => {
    const [name = "", type = "string", req = "", val = ""] = l.split("|").map((x) => x.trim());
    return { name, type: type.toLowerCase(), required: /^(y|yes|true|required)$/i.test(req), ...(val ? { validationId: val.toUpperCase() } : {}) };
  });
}
/** Errors are one per line: status | CODE | message */
function apiErrors(fd: FormData) {
  return linesOf(fd, "errors").map((l) => {
    const [status = "", code = "", ...msg] = l.split("|").map((x) => x.trim());
    return { status: Number(status), code, message: msg.join(" | ") };
  });
}

export async function draftApiSpecAction(projectId: string, fd?: FormData) {
  await mutate(apiBack(projectId), aiDone("API specification drafted from the signed-off FSD"), () => post(`/projects/${projectId}/api-spec/draft`, consentOf(fd)));
}

export async function saveApiEndpoint(projectId: string, docId: string, epId: string, fd: FormData) {
  const confirm = str(fd, "intent") === "confirm";
  await mutate(`${apiBack(projectId)}#${epId}`, confirm ? `${epId} confirmed` : `${epId} saved`, () =>
    patch(`/api-spec/${docId}/endpoints/${epId}`, {
      method: str(fd, "method"), path: str(fd, "path"), summary: str(fd, "summary"), functionIds: listOf(fd, "functionIds").map((x) => x.toUpperCase()),
      roles: listOf(fd, "roles"), request: apiFields(fd, "request"), response: apiFields(fd, "response"), errors: apiErrors(fd), ...(confirm ? { confirmed: true } : {}),
    }),
  );
}

export async function addApiEndpoint(projectId: string, docId: string, fd: FormData) {
  await mutate(apiBack(projectId), "Endpoint added", () => post(`/api-spec/${docId}/endpoints`, { method: str(fd, "method"), path: str(fd, "path"), summary: str(fd, "summary"), functionIds: listOf(fd, "functionIds").map((x) => x.toUpperCase()) }));
}

export async function removeApiEndpoint(projectId: string, docId: string, epId: string) {
  await mutate(apiBack(projectId), `${epId} removed`, () => api(`/api-spec/${docId}/endpoints/${epId}`, { method: "DELETE" }));
}

export async function confirmAllApi(projectId: string, docId: string) {
  await mutate(apiBack(projectId), "All endpoints confirmed", () => post(`/api-spec/${docId}/endpoints/confirm-all`));
}

export async function saveApiSettings(projectId: string, docId: string, fd: FormData) {
  await mutate(apiBack(projectId), "Base URL and authentication saved", () => patch(`/api-spec/${docId}/settings`, { baseUrl: str(fd, "baseUrl"), auth: str(fd, "auth") }));
}

export async function submitApiSpec(projectId: string, docId: string) {
  await mutate(apiBack(projectId), "API specification sent to the Tech Architect for approval", () => post(`/api-spec/${docId}/submit`));
}

export async function decideApiSpec(projectId: string, docId: string, fd: FormData) {
  const d = decisionOf(fd);
  await mutate(apiBack(projectId), d.decision === "APPROVE" ? "API specification approved" : "Changes requested", () => post(`/api-spec/${docId}/decision`, d));
}

// ---------- test cases ----------
const testsBack = (projectId: string, q = "") => `/projects/${projectId}/test-cases${q}`;

export async function generateTestCasesAction(projectId: string, fd?: FormData) {
  const types = fd ? fd.getAll("types").map(String).filter(Boolean) : [];
  const instructions = str(fd ?? new FormData(), "instructions");
  const mode = fd?.get("mode") === "add" ? "add" : "replace";
  await mutate(testsBack(projectId), aiDone(mode === "add" ? "New test cases added in a new version" : "Test cases generated"), () =>
    post(`/projects/${projectId}/test-cases/generate`, { confirmTokens: fd?.get("confirmTokens") === "yes", ...(types.length ? { types } : {}), ...(instructions ? { instructions } : {}), mode }),
  );
}

/** Actual result, status and remarks recorded while running a case. */
export async function recordTestResult(projectId: string, docId: string, tcId: string, q: string, fd: FormData) {
  await mutate(`${testsBack(projectId, q)}#${tcId}`, `${tcId} result saved`, () =>
    patch(`/test-cases/${docId}/cases/${tcId}/execution`, { actual: str(fd, "actual"), execStatus: str(fd, "execStatus"), remarks: str(fd, "remarks") }),
  );
}

/** The Lead Tester hands cases to a tester: ticked cases, or every case of a type, or every unassigned case. */
export async function assignTestCases(projectId: string, docId: string, fd: FormData) {
  const picked = fd.getAll("tc").map(String).filter(Boolean);
  const scope = str(fd, "scope");
  const body: Record<string, unknown> = { assigneeId: str0(fd, "assigneeId") ?? null };
  if (picked.length) body.tcIds = picked;
  else if (scope && scope !== "unassigned") body.type = scope;
  await mutate(`${testsBack(projectId)}?view=assign`, "Test cases assigned; the tester has been emailed", () => post(`/test-cases/${docId}/assign`, body));
}

/** Lead Tester's comment on one case (an empty comment clears it). */
export async function reviewTestCase(projectId: string, docId: string, tcId: string, q: string, fd: FormData) {
  await mutate(`${testsBack(projectId, q)}#${tcId}`, `${tcId} comment saved`, () => post(`/test-cases/${docId}/cases/${tcId}/review`, { note: str(fd, "note") }));
}

export async function resolveTestReview(projectId: string, docId: string, tcId: string, q: string) {
  await mutate(`${testsBack(projectId, q)}#${tcId}`, `${tcId} comment marked resolved`, () => post(`/test-cases/${docId}/cases/${tcId}/review`, { resolved: true }));
}

/** A manual nudge to the approver, or to testers with cases still to run. */
export async function remindTests(projectId: string, docId: string, target: "approver" | "testers") {
  await mutate(`${testsBack(projectId)}?view=dashboard`, target === "approver" ? "Reminder sent to the approver" : "Reminder sent to the testers with cases left to run", () => post(`/test-cases/${docId}/remind`, { target }));
}

export async function saveTestCase(projectId: string, docId: string, tcId: string, q: string, fd: FormData) {
  const confirm = str(fd, "intent") === "confirm";
  await mutate(`${testsBack(projectId, q)}#${tcId}`, confirm ? `${tcId} confirmed` : `${tcId} saved`, () =>
    patch(`/test-cases/${docId}/cases/${tcId}`, {
      title: str(fd, "title"), type: str(fd, "type"), priority: str(fd, "priority"), traces: listOf(fd, "traces").map((x) => x.toUpperCase()),
      preconditions: str(fd, "preconditions"), steps: linesOf(fd, "steps"), expected: str(fd, "expected"), testData: str(fd, "testData"), severity: str(fd, "severity") || undefined, ...(confirm ? { confirmed: true } : {}),
    }),
  );
}

export async function addTestCase(projectId: string, docId: string, fd: FormData) {
  await mutate(testsBack(projectId), "Test case added", () =>
    post(`/test-cases/${docId}/cases`, { title: str(fd, "title"), type: str(fd, "type"), priority: str(fd, "priority"), traces: listOf(fd, "traces").map((x) => x.toUpperCase()), preconditions: str(fd, "preconditions"), steps: linesOf(fd, "steps"), expected: str(fd, "expected"), testData: str(fd, "testData"), severity: str(fd, "severity") || undefined }),
  );
}

export async function removeTestCase(projectId: string, docId: string, tcId: string, q: string) {
  await mutate(testsBack(projectId, q), `${tcId} removed`, () => api(`/test-cases/${docId}/cases/${tcId}`, { method: "DELETE" }));
}

export async function confirmAllTests(projectId: string, docId: string) {
  await mutate(testsBack(projectId), "All test cases confirmed", () => post(`/test-cases/${docId}/cases/confirm-all`));
}

export async function submitTestCases(projectId: string, docId: string, fd?: FormData) {
  await mutate(`${testsBack(projectId)}?view=validation`, "Test cases sent to the Lead Tester for approval; they have been emailed", () => post(`/test-cases/${docId}/submit`, { approverId: str0(fd, "approverId"), alsoApproverIds: also(fd) }));
}

export async function decideTestCases(projectId: string, docId: string, fd: FormData) {
  const d = decisionOf(fd);
  await mutate(testsBack(projectId), d.decision === "APPROVE" ? "Test cases approved; rounds can start" : "Changes requested", () => post(`/test-cases/${docId}/decision`, d));
}

// ---------- testing tracker ----------
const testingBack = (projectId: string, roundId?: string) => `/projects/${projectId}/testing${roundId ? `?round=${roundId}` : ""}`;

export async function startRound(projectId: string, fd: FormData) {
  await mutate(testingBack(projectId), "Round started", () => post(`/projects/${projectId}/testing/rounds`, { kind: str(fd, "kind"), build: str(fd, "build"), defectLink: str(fd, "defectLink") || undefined }));
}

/** One form for the whole round: status_TC-001, defect_TC-001, note_TC-001 ... Only changed rows are sent. */
export async function saveRoundResults(projectId: string, roundId: string, fd: FormData) {
  const results: { tcId: string; status: string; defectRef?: string; note?: string }[] = [];
  for (const [k, v] of fd.entries()) {
    if (!k.startsWith("status_")) continue;
    const tcId = k.slice(7);
    const status = String(v);
    const prev = str(fd, `prev_${tcId}`);
    const defectRef = str(fd, `defect_${tcId}`);
    const note = str(fd, `note_${tcId}`);
    if (status === prev && defectRef === str(fd, `prevd_${tcId}`) && note === str(fd, `prevn_${tcId}`)) continue;
    results.push({ tcId, status, ...(defectRef ? { defectRef } : {}), ...(note ? { note } : {}) });
  }
  await mutate(testingBack(projectId, roundId), results.length ? `${results.length} result${results.length === 1 ? "" : "s"} saved` : "No changes to save", async () => {
    if (results.length) await patch(`/testing/rounds/${roundId}/results`, { results });
  });
}

export async function closeRound(projectId: string, roundId: string) {
  await mutate(testingBack(projectId, roundId), "Round closed", () => post(`/testing/rounds/${roundId}/close`));
}

export async function addVapt(projectId: string, fd: FormData) {
  await mutate(`${testingBack(projectId)}#vapt`, "VAPT finding recorded", () =>
    post(`/projects/${projectId}/testing/vapt`, { title: str(fd, "title"), severity: str(fd, "severity"), status: str(fd, "status") || "OPEN", reference: str(fd, "reference") || undefined }),
  );
}

export async function updateVapt(projectId: string, vaptId: string, fd: FormData) {
  await mutate(`${testingBack(projectId)}#vapt`, "VAPT finding updated", () => patch(`/testing/vapt/${vaptId}`, { status: str(fd, "status"), note: str(fd, "note") || undefined }));
}

export async function giveQcSignoff(projectId: string, fd: FormData) {
  await mutate(testingBack(projectId), "QC sign-off given; the build can go to the client", () => post(`/projects/${projectId}/testing/qc-signoff`, { note: str(fd, "note") || undefined }));
}

export async function revokeQc(projectId: string, qcId: string, fd: FormData) {
  await mutate(testingBack(projectId), "QC sign-off revoked", () => post(`/testing/qc/${qcId}/revoke`, { note: str(fd, "note") }));
}

// ---------- brand brief (brand refresh, light flow) ----------
const briefBack = (projectId: string) => `/projects/${projectId}/brand-brief`;
const pipeRows = (fd: FormData, k: string) => linesOf(fd, k).map((l) => l.split("|").map((x) => x.trim()));

export async function startBrandBrief(projectId: string) {
  await mutate(briefBack(projectId), "Brand brief started", () => post(`/projects/${projectId}/brand-brief`));
}

export async function saveBrandBrief(projectId: string, docId: string, fd: FormData) {
  await mutate(briefBack(projectId), "Brand brief saved", () =>
    api(`/brand-brief/${docId}`, {
      method: "PUT",
      body: JSON.stringify({
        currentGuidelines: str(fd, "currentGuidelines"), newGuidelines: str(fd, "newGuidelines"), logoLink: str(fd, "logoLink"), appIconLink: str(fd, "appIconLink"),
        colours: pipeRows(fd, "colours").map(([name = "", hex = "", use = ""]) => ({ name, hex: hex.startsWith("#") ? hex : `#${hex}`, use })),
        fonts: pipeRows(fd, "fonts").map(([family = "", use = "", lic = ""]) => ({ family, use, licensed: /^(y|yes|true|licensed)$/i.test(lic) })),
        channels: fd.getAll("channels").map(String),
        screens: pipeRows(fd, "screens").map(([name = "", area = ""]) => ({ name, area })),
        criticalFunctions: pipeRows(fd, "criticalFunctions").map(([name = "", howVerified = ""]) => ({ name, howVerified })),
        noFunctionalChange: bool(fd, "noFunctionalChange"),
        outOfScope: str(fd, "outOfScope"), rollout: str(fd, "rollout") || "FLAGGED", rollbackPlan: str(fd, "rollbackPlan"),
      }),
    }),
  );
}

export async function submitBrandBrief(projectId: string, docId: string) {
  await mutate(briefBack(projectId), "Brand brief sent to the BA Lead for approval", () => post(`/brand-brief/${docId}/submit`));
}

export async function decideBrandBrief(projectId: string, docId: string, fd: FormData) {
  const d = decisionOf(fd);
  await mutate(briefBack(projectId), d.decision === "APPROVE" ? "Brand brief approved" : "Changes requested", () => post(`/brand-brief/${docId}/decision`, d));
}

export async function signoffBrandBrief(projectId: string, docId: string, fd: FormData) {
  await mutate(briefBack(projectId), "Client sign-off recorded; UI/UX design and test cases can start", () => post(`/brand-brief/${docId}/signoff`, signoffOf(fd)));
}

export async function addDesignScreen(projectId: string, docId: string, fd: FormData) {
  await mutate(`/projects/${projectId}/design`, "Screen added", () => post(`/design/${docId}/screens`, { title: str(fd, "title"), ref: str(fd, "ref") || undefined }));
}

/** Blueprint text: "## Heading" lines start a section; "- item" lines (or plain lines) are its items. */
function blueprintFromText(title: string, text: string, key?: string) {
  const sections: { heading: string; items: string[] }[] = [];
  for (const raw of text.split("\n")) {
    const l = raw.trim();
    if (!l) continue;
    if (l.startsWith("#")) sections.push({ heading: l.replace(/^#+\s*/, ""), items: [] });
    else {
      if (!sections.length) sections.push({ heading: "General", items: [] });
      sections[sections.length - 1]!.items.push(l.replace(/^[-*•]\s*/, ""));
    }
  }
  return { ...(key ? { key } : {}), title, sections: sections.filter((s) => s.heading) };
}

export async function saveGuardrailBlueprints(id: string, fd: FormData) {
  const n = Number(str(fd, "bn")) || 0;
  const blueprints = Array.from({ length: n }, (_, i) => blueprintFromText(str(fd, `b${i}_title`), str(fd, `b${i}_text`), str(fd, `b${i}_key`) || undefined)).filter((b) => b.title && b.sections.length);
  await mutate(`/guardrails/${id}#blueprints`, "Blueprints saved in the draft", () => patch(`/guardrails/versions/${id}`, { blueprints }));
}

// ---------- project team and status (Super Admin) ----------
export async function removeMember(projectId: string, userId: string, back: string) {
  await mutate(back, "Removed from the project", () => api(`/projects/${projectId}/members/${userId}`, { method: "DELETE" }));
}

export async function closeProject(projectId: string, fd: FormData) {
  const status = str(fd, "status") === "CANCELLED" ? "CANCELLED" : "CLOSED";
  await mutate(`/projects/${projectId}/team`, status === "CLOSED" ? "Project closed; it is now read-only" : "Project cancelled; it is now read-only", () =>
    post(`/projects/${projectId}/close`, { status, reason: str(fd, "reason") }),
  );
}

export async function reopenProject(projectId: string, fd: FormData) {
  await mutate(`/projects/${projectId}/team`, "Project reopened", () => post(`/projects/${projectId}/reopen`, { reason: str(fd, "reason") }));
}

export async function deleteProject(projectId: string, fd: FormData) {
  let error: string | undefined;
  try {
    await post(`/projects/${projectId}/delete`, { reason: str(fd, "reason"), confirmCode: str(fd, "confirmCode") });
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  revalidatePath("/projects");
  redirect(error ? `/projects/${projectId}/team?error=${encodeURIComponent(error)}` : "/projects?ok=Project+deleted");
}

// ---------- profile ----------
export async function saveAiKey(fd: FormData) {
  const provider = str(fd, "provider");
  await mutate(
    "/profile#ai",
    (r) => ((r as { verified?: boolean })?.verified ? "API key saved and checked with the provider" : "API key saved. Krama could not reach the provider to check it; it is checked on the first run."),
    () => api("/me/ai/keys", { method: "PUT", body: JSON.stringify({ provider, apiKey: str(fd, "apiKey"), baseUrl: str(fd, "baseUrl") || undefined, model: str(fd, "model") || undefined }) }),
  );
}

export async function testAiKey(provider: string) {
  let r: { ok: boolean; message: string };
  try {
    r = await post<{ ok: boolean; message: string }>(`/me/ai/keys/${encodeURIComponent(provider)}/test`);
  } catch (e) {
    r = { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  redirect(`/profile?${r.ok ? "ok" : "error"}=${encodeURIComponent(r.message)}#ai`);
}

export async function saveFigmaToken(fd: FormData) {
  await mutate("/profile#figma", "Figma connected. Krama can now read the Figma file linked on a design.", () => api("/me/figma", { method: "PUT", body: JSON.stringify({ token: str(fd, "token") }) }));
}
export async function removeFigmaToken() {
  await mutate("/profile#figma", "Figma disconnected and the token deleted.", () => api("/me/figma", { method: "DELETE" }));
}
export async function syncDesignFigma(projectId: string, docId: string) {
  await mutate(designBack(projectId), (r) => {
    const x = r as { matched: number; frames: number; missing: string[] };
    return `Read ${x.frames} frames from Figma and linked ${x.matched} screen${x.matched === 1 ? "" : "s"}.${x.missing.length ? ` No matching frame for: ${x.missing.slice(0, 5).join(", ")}${x.missing.length > 5 ? "…" : ""}.` : ""}`;
  }, () => post(`/design/${docId}/figma/sync`));
}

export async function removeAiKey(provider: string) {
  await mutate("/profile#ai", "API key removed. Tasks that used it now use the next saved key, or the placeholder rules.", () => api(`/me/ai/keys/${encodeURIComponent(provider)}`, { method: "DELETE" }));
}

export async function saveAiRouting(capabilities: string[], fd: FormData) {
  const routing = Object.fromEntries(capabilities.map((c) => {
    const [provider, model] = str(fd, `route_${c}`).split("::");
    return [c, { provider: provider || "rules", model: str(fd, `custom_${c}`) || model || "" }];
  }));
  await mutate("/profile#ai-tasks", "Model choices saved", () => api("/me/ai/routing", { method: "PUT", body: JSON.stringify({ routing }) }));
}

/** Display settings kept in cookies on this device: theme, text size, font and density. */
export async function setTheme(fd: FormData) {
  const pick = <T extends string>(k: string, allowed: readonly T[], dflt: T): T => { const v = str(fd, k); return (allowed as readonly string[]).includes(v) ? (v as T) : dflt; };
  const jar = await cookies();
  const opts = { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" as const, httpOnly: false };
  jar.set("krama-theme", pick("theme", ["light", "dark", "system"], "light"), opts);
  jar.set("krama-size", pick("size", ["sm", "md", "lg", "xl"], "md"), opts);
  jar.set("krama-font", pick("font", ["inter", "system", "serif", "readable"], "inter"), opts);
  jar.set("krama-density", pick("density", ["comfortable", "compact"], "comfortable"), opts);
  revalidatePath("/", "layout");
  redirect(`/profile?ok=${encodeURIComponent("Display settings saved")}#display`);
}

// ---------- Krama chat and memory ----------
const chatBack = (projectId: string) => `/projects/${projectId}/chat#chat-end`;

export async function sendChat(projectId: string, back: string, page: string, fd: FormData) {
  const message = str(fd, "message");
  if (!message) redirect(back);
  await mutate(back, "", () => post(`/projects/${projectId}/chat`, { message, consent: fd.get("consent") === "on", page }));
}

export async function chatAct(projectId: string, back: string, messageId: string, index: number, decision: "APPROVE" | "REJECT", fd?: FormData) {
  const scope = String(fd?.get("scope") ?? "");
  await mutate(back, (r) => (r as { result?: string })?.result ?? "Done", () =>
    post(`/projects/${projectId}/chat/${messageId}/actions/${index}`, { decision, ...(scope === "ORG" || scope === "PROJECT" ? { scope } : {}) }),
  );
}

export async function stopDraft(projectId: string, back?: string) {
  await mutate(back ?? `/projects/${projectId}/brd`, "Drafting stopped. What it found is kept; Try again continues from there.", () => post(`/projects/${projectId}/brd/stop`));
}

export async function pauseFromChat(projectId: string) {
  await mutate(chatBack(projectId), "Drafting paused; what it found is kept.", () => post(`/projects/${projectId}/brd/pause`));
}

export async function createMemory(back: string, fd: FormData) {
  const scope = str(fd, "scope") === "ORG" ? "ORG" : "PROJECT";
  await mutate(back, "Saved to Krama memory. It applies to the next AI steps.", () =>
    post("/memory", { scope, projectId: scope === "PROJECT" ? str(fd, "projectId") || undefined : undefined, text: str(fd, "text"), capabilities: fd.getAll("capabilities").map(String) }),
  );
}

export async function updateMemory(id: string, back: string, fd: FormData) {
  await mutate(back, "Instruction updated (new version saved)", () => patch(`/memory/${id}`, { text: str(fd, "text"), capabilities: fd.getAll("capabilities").map(String) }));
}

export async function toggleMemory(id: string, active: boolean, back: string) {
  await mutate(back, active ? "Instruction turned on" : "Instruction turned off", () => patch(`/memory/${id}`, { active }));
}

export async function deleteMemory(id: string, back: string) {
  await mutate(back, "Instruction deleted (kept in the history)", () => api(`/memory/${id}`, { method: "DELETE" }));
}
