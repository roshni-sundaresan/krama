"""Temporal activities served on task queue "ai".

Names match packages/workflows/src/types.ts (AiActivities). Payloads are plain JSON dicts with camelCase
keys shared with the TypeScript side. Input text is already masked by the API (IN-G01).
Post-processing enforces Krama's invariants regardless of the model (BRD-DG-06):
  * a requirement without a valid citation is dropped,
  * a functional requirement without Given/When/Then keeps an empty list (flagged by BA-G05 at submission),
  * a document statement without citations is marked aiSuggested.
"""

from __future__ import annotations

import re
from typing import Any

from temporalio import activity

from krama_ai.gateway import ModelGateway
from krama_ai.instructions import InstructionSource
from krama_ai.prompts import SYSTEM, build_prompt
from krama_ai.providers.router import TASK_CAPABILITY

LENSES = {"L1", "L2", "L3", "L4", "L5", "L6"}
SEVERITIES = {"LOW", "MEDIUM", "HIGH"}
# Output scan (BRD-DG-07 / FSD DG-07): personal identifiers must never come back from the model.
PII = [
    re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"),
    re.compile(r"\b[A-Z]{5}[0-9]{4}[A-Z]\b"),
    re.compile(r"\b[6-9]\d{4}[\s-]?\d{5}\b"),
    re.compile(r"\b[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}\b"),
]


def scrub(text: str) -> str:
    for rx in PII:
        text = rx.sub("[REMOVED]", text)
    return text


def _source_ids(payload: dict[str, Any]) -> set[str]:
    return {str(s["id"]) for s in payload.get("sources", [])}


def _valid_citations(citations: list[dict[str, Any]], known: set[str]) -> list[dict[str, Any]]:
    return [c for c in citations if str(c.get("sourceItemId")) in known and c.get("quote")]


def _clean(value: Any) -> Any:
    """Output scan on every string the model returned."""
    if isinstance(value, str):
        return scrub(value)
    if isinstance(value, list):
        return [_clean(v) for v in value]
    if isinstance(value, dict):
        return {k: _clean(v) for k, v in value.items()}
    return value


STATUSES = {"READY_FOR_FSD", "NEEDS_CLARIFICATION", "BLOCKED_HIGH_RISK"}
SEVERITIES_AUDIT = {"CRITICAL_BLOCKER", "HIGH_COST_OR_TIMELINE_IMPACT", "MEDIUM_UX_OR_OPERATIONAL_GAP"}


def _enum(value: Any, allowed: set[str], default: str) -> str:
    v = re.sub(r"[^A-Z]+", "_", str(value or "").upper()).strip("_")
    if v in allowed:
        return v
    for a in allowed:  # "BLOCKED" -> BLOCKED_HIGH_RISK, "CRITICAL" -> CRITICAL_BLOCKER, "READY" -> READY_FOR_FSD
        if v and (a.startswith(v) or v.startswith(a.split("_")[0])):
            return a
    return default


def normalise_audit(report: dict[str, Any]) -> dict[str, Any]:
    """Real models do not always follow the schema to the letter; coerce the fields Krama relies on instead of
    failing the whole audit. A missing or unknown status counts as NEEDS_CLARIFICATION (never as ready)."""
    ra = report.get("readiness_assessment") or {}
    if not isinstance(ra, dict):
        ra = {}
    try:
        score = float(ra.get("confidence_score", 0) or 0)
    except (TypeError, ValueError):
        score = 0.0
    report["readiness_assessment"] = {
        **ra,
        "status": _enum(ra.get("status"), STATUSES, "NEEDS_CLARIFICATION"),
        "confidence_score": max(0, min(100, round(score * 100 if 0 < score <= 1 else score))),
        "estimation_risk_level": _enum(
            ra.get("estimation_risk_level"), {"LOW", "MEDIUM", "HIGH", "CRITICAL"}, "MEDIUM"
        ),
        "executive_summary": scrub(str(ra.get("executive_summary") or "")),
    }
    gaps = []
    for i, g in enumerate(report.get("adversarial_gap_matrix") or []):
        if not isinstance(g, dict) or not g.get("brd_ref"):
            continue  # Rule 4 of the blueprint: a finding with no reference is discarded.
        gaps.append(
            {
                **{k: scrub(v) if isinstance(v, str) else v for k, v in g.items()},
                "gap_id": str(g.get("gap_id") or f"GAP-{i + 1:03d}"),
                "severity": _enum(g.get("severity"), SEVERITIES_AUDIT, "MEDIUM_UX_OR_OPERATIONAL_GAP"),
            }
        )
    report["adversarial_gap_matrix"] = gaps
    questions = []
    for i, q in enumerate(report.get("sign_off_blocker_questions") or []):
        if isinstance(q, dict) and q.get("question"):
            questions.append(
                {
                    "priority_rank": int(q.get("priority_rank") or i + 1),
                    "question": scrub(str(q["question"])),
                    "gap_ids": [str(x) for x in (q.get("gap_ids") or [])],
                    "why_it_blocks_estimation": scrub(str(q.get("why_it_blocks_estimation") or "")),
                }
            )
    report["sign_off_blocker_questions"] = questions
    return report


class AiActivities:
    def __init__(self, gateway: ModelGateway, instructions: InstructionSource | None = None) -> None:
        self.gateway = gateway
        self.instructions = instructions

    def _call(self, task: str, payload: dict[str, Any]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        if not isinstance(payload, dict):
            raise ValueError("activity input must be a JSON object")
        if self.instructions is not None:
            memory = self.instructions.get(str(payload.get("projectId") or ""), TASK_CAPABILITY.get(task, "brd"))
            if memory:
                payload = {**payload, "instructions": memory}
        data, usage = self.gateway.complete(task, SYSTEM[task], build_prompt(task, payload), payload)
        return data, [usage.to_dict()]

    @activity.defn(name="extractRequirements")
    def extract_requirements(self, payload: dict[str, Any]) -> dict[str, Any]:
        data, usage = self._call("extract_requirements", payload)
        return {"requirements": self._requirements(data, payload), "usage": usage}

    @activity.defn(name="fixRequirements")
    def fix_requirements(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Guardrail fix: rewrites the flagged requirements (same codes) and adds missing ones."""
        data, usage = self._call("fix_requirements", payload)
        return {"requirements": self._requirements(data, payload), "usage": usage}

    def _requirements(self, data: dict[str, Any], payload: dict[str, Any]) -> list[dict[str, Any]]:
        known = _source_ids(payload)
        requirements = []
        for req in data.get("requirements", []):
            citations = _valid_citations(req.get("citations", []), known)
            if not citations:
                activity.logger.warning("dropping uncited requirement %s", req.get("code"))
                continue
            requirements.append(
                {
                    **req,
                    "description": scrub(str(req.get("description", ""))),
                    "title": scrub(str(req.get("title", ""))),
                    "citations": citations,
                    "acceptanceCriteria": req.get("acceptanceCriteria") or [],
                }
            )
        return requirements

    @activity.defn(name="lensFindings")
    def lens_findings(self, payload: dict[str, Any]) -> dict[str, Any]:
        data, usage = self._call("lens_findings", payload)
        findings = []
        for f in data.get("findings", []):
            if f.get("lens") not in LENSES or f.get("severity") not in SEVERITIES:
                continue
            if not f.get("question") or not f.get("proposedDefault"):
                continue  # every finding must be a question with a default (L6)
            related = f.get("relatedRequirementCodes") or []
            findings.append({**f, "relatedRequirementCodes": related, "blocking": bool(f.get("blocking"))})
        return {"findings": findings, "usage": usage}

    @activity.defn(name="draftBrd")
    def draft_brd(self, payload: dict[str, Any]) -> dict[str, Any]:
        data, usage = self._call("draft_brd", payload)
        known = _source_ids(payload)
        document = data.get("document", {"title": "BRD", "sections": []})
        for section in document.get("sections", []):
            for st in section.get("statements", []):
                st["text"] = scrub(str(st.get("text", "")))
                st["citations"] = _valid_citations(st.get("citations", []), known)
                st.setdefault("requirementCodes", [])
                st["aiSuggested"] = not st["citations"] or bool(st.get("aiSuggested"))
        return {"document": document, "usage": usage}

    @activity.defn(name="draftFsd")
    def draft_fsd(self, payload: dict[str, Any]) -> dict[str, Any]:
        data, usage = self._call("draft_fsd", payload)
        fsd = data.get("fsd")
        if not isinstance(fsd, dict):
            return {"fsd": None, "usage": usage}

        return {"fsd": _clean(fsd), "usage": usage}

    @activity.defn(name="runTask")
    def run_task(self, payload: dict[str, Any]) -> dict[str, Any]:
        """One model task for a later phase (UI/UX brief, API specification, test cases). The API normalises it."""
        task = str(payload.get("task", ""))
        if task not in {"draft_fsd", "draft_design", "draft_screen_visual", "draft_api_spec", "draft_test_cases", "chat", "recommend_stack", "draft_architecture", "generate_scaffold"}:
            raise ValueError(f"unknown task {task!r}")
        data, usage = self._call(task, {k: v for k, v in payload.items() if k != "task"})
        return {"data": _clean(data), "usage": usage}

    @activity.defn(name="deepAudit")
    def deep_audit(self, payload: dict[str, Any]) -> dict[str, Any]:
        data, usage = self._call("deep_audit", payload)
        report = data.get("report", data)
        if not isinstance(report, dict):
            raise ValueError("The Deep Audit answer was not a JSON object; run it again or choose another model")
        return {"report": normalise_audit(report), "usage": usage}

    def all(self) -> list[Any]:
        return [
            self.extract_requirements,
            self.fix_requirements,
            self.lens_findings,
            self.draft_brd,
            self.draft_fsd,
            self.run_task,
            self.deep_audit,
        ]
