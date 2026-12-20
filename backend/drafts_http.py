"""HTTP routes for drafts."""

from fastapi import APIRouter
from fastapi.responses import FileResponse
from sqlalchemy import select
from . import service
from . import draft, batch, draft_export, text_facts
from . import field_catalog, worksheet_query, task_control, project_files
from . import knowledge, capabilities
from . import external_effects
from .db import Experience, Proposal, Session, obj, require

router = APIRouter()


@router.get("/api/drafts/{did}/fields")
def fields_read(did: str):
    return field_catalog.read(did)


@router.post("/api/drafts/{did}/fields/suggest")
def fields_suggest(did: str):
    return field_catalog.suggest(did)


@router.post("/api/drafts/{did}/fields/confirm")
def fields_confirm(did: str, body: dict):
    return field_catalog.confirm(did, body["fields"], body["revision"])


@router.post("/api/drafts/{did}/query")
def query_rows(did: str, body: dict):
    return worksheet_query.query(
        did,
        body.get("filters"),
        body.get("search", ""),
        body.get("facet"),
        body.get("save", False),
        body.get("job_id"),
    )


@router.post("/api/drafts/{did}/source-labels")
def adopt_source_label(did: str, body: dict):
    from .source_labels import adopt

    return adopt(did, body)


@router.get("/api/drafts/{did}/source-label-profile")
def source_label_profile(did: str, header: str):
    from .source_label_inference import profile

    return profile(did, header)


@router.get("/api/drafts/{did}/source-label-drafts")
def source_label_drafts(did: str):
    from .source_label_inference import listing

    return listing(did)


@router.post("/api/drafts/{did}/source-label-drafts")
def source_label_draft_create(did: str, body: dict):
    from .source_label_inference import create

    return create(did, body)


@router.get("/api/drafts/{did}/source-label-drafts/{ident}")
def source_label_draft_read(did: str, ident: str):
    from .source_label_inference import read

    return read(did, ident)


@router.patch("/api/drafts/{did}/source-label-drafts/{ident}")
def source_label_draft_update(did: str, ident: str, body: dict):
    from .source_label_inference import update

    return update(did, ident, body)


@router.post("/api/drafts/{did}/source-label-drafts/{ident}/analyze")
def source_label_draft_analyze(did: str, ident: str, body: dict):
    from .source_label_inference import analyze

    job = analyze(did, ident, body)
    batch.launch(job["id"])
    return job


@router.get("/api/drafts/{did}/source-label-drafts/{ident}/expansion-estimate")
def source_label_draft_expansion_estimate(did: str, ident: str, target_limit: int = 60):
    from .source_label_inference import expansion_estimate

    return expansion_estimate(did, ident, target_limit)


@router.post("/api/drafts/{did}/source-label-drafts/{ident}/expand")
def source_label_draft_expand(did: str, ident: str, body: dict):
    from .source_label_inference import analyze

    job = analyze(did, ident, body, expansion=True)
    batch.launch(job["id"])
    return job


@router.post("/api/drafts/{did}/source-label-drafts/{ident}/recovery")
def source_label_draft_recovery(did: str, ident: str, body: dict):
    from .source_label_inference import recover_from_attempt

    return recover_from_attempt(did, ident, body.get("attempt_id"))


@router.post("/api/drafts/{did}/source-label-drafts/{ident}/baseline")
def source_label_draft_baseline(did: str, ident: str, body: dict):
    from .source_label_inference import program_baseline

    return program_baseline(did, ident)


@router.post("/api/drafts/{did}/source-label-drafts/{ident}/answers")
def source_label_draft_answers(did: str, ident: str, body: dict):
    from .source_label_inference import answer_questions

    return answer_questions(did, ident, body.get("answers") or [])


@router.post("/api/drafts/{did}/source-label-drafts/{ident}/confirm")
def source_label_draft_confirm(did: str, ident: str, body: dict):
    from .source_label_inference import confirm

    return confirm(did, ident, body)


@router.post("/api/drafts/{did}/source-labels/{column_id}")
def source_label_status(did: str, column_id: str, body: dict):
    from .source_labels import set_active

    return set_active(did, column_id, body.get("active"))


@router.get("/api/drafts/{did}/profile")
def data_profile(did: str):
    return worksheet_query.profile(did)


@router.post("/api/drafts/{did}/profile/observe")
def data_observe(did: str, body: dict):
    capabilities.require_visual_tagging()
    return worksheet_query.visual_overview(did, body.get("goal", ""), body.get("limit", 24))


@router.get("/api/drafts/{did}/knowledge")
def knowledge_read(did: str):
    return knowledge.read(did)


@router.post("/api/drafts/{did}/knowledge")
def knowledge_research(did: str, body: dict):
    return knowledge.research(
        did, body.get("query", ""), body.get("urls"), body.get("scope", ""), body.get("refresh", False)
    )


@router.patch("/api/drafts/{did}/knowledge/{ident}")
def knowledge_review(did: str, ident: str, body: dict):
    return knowledge.review(did, ident, body.get("correction", ""), body.get("confirmed", False))


@router.get("/api/jobs/{jid}")
def job_detail(jid: str):
    return task_control.detail(jid)


@router.post("/api/drafts/{did}/jobs/{jid}/repair")
def job_repair(did: str, jid: str, body: dict):
    return task_control.repair(
        did,
        jid,
        body.get("tokens"),
        body.get("definitions"),
        body.get("refresh_images", False),
        body.get("repair_scope_id"),
    )


@router.post("/api/drafts/{did}/repair-scopes")
def repair_scope_create(did: str, body: dict):
    return task_control.create_repair_scope(did, body.get("job_ids"), body.get("tokens"))


@router.get("/api/drafts/{did}/repair-scopes/{rid}")
def repair_scope_read(did: str, rid: str):
    return task_control.get_repair_scope(did, rid)


@router.post("/api/drafts/{did}/repair-scopes/{rid}/propose")
def repair_scope_propose(did: str, rid: str, body: dict):
    return task_control.repair(
        did,
        definitions=body.get("definitions"),
        refresh_images=body.get("refresh_images", False),
        repair_scope_id=rid,
    )


@router.post("/api/drafts/{did}/jobs/{jid}/disposition")
def job_disposition(did: str, jid: str, body: dict):
    return task_control.disposition(did, jid, body["action"])


@router.get("/api/datasets")
def datasets():
    return service.list_datasets()


@router.get("/api/drafts/{did}/text-records")
def text_records(did: str, offset: int = 0, limit: int = 50):
    return text_facts.records(did, offset, limit)


@router.post("/api/drafts/{did}/text-records/extract")
def text_extract(did: str, body: dict):
    task = text_facts.prepare(did, body.get("text_model"))
    if task["status"] == "queued" and task["id"] not in batch.active:
        batch.launch(task["id"])
    return task


@router.get("/api/experiences")
def experiences():
    with Session() as s:
        return [obj(x) for x in s.scalars(select(Experience).order_by(Experience.created_at.desc()))]


@router.get("/api/drafts/{did}")
def draft_state(did: str):
    return draft.state(did)


@router.get("/api/drafts/{did}/sheet")
def draft_sheet(did: str, version: str | None = None):
    return draft.sheet(did, version)


@router.post("/api/drafts/{did}/proposals")
def draft_propose(did: str, body: dict):
    return draft.propose(did, body.get("title", "变更提案"), body["changes"])


@router.post("/api/drafts/{did}/proposals/{pid}/confirm")
def draft_confirm(did: str, pid: str, body: dict):
    # Confirming a local schema/field change is safe offline. Proposal changes marked as
    # ``execute`` create model-backed batch work and must pass the same explicit policy gate.
    with Session() as s:
        proposal = require(s, Proposal, pid)
        if proposal.dataset_id != did:
            raise ValueError("提案不属于当前数据集")
        if any(
            isinstance(change, dict) and change.get("kind") == "execute"
            for change in (proposal.changes or [])
        ):
            external_effects.assert_allowed("model_api")
    result = draft.confirm(
        did,
        pid,
        body.get("product_ids"),
        body.get("sample", False),
        body.get("text_model"),
        body.get("vision_model"),
        body.get("confirmation_key"),
        body.get("text_credential_id"),
        body.get("vision_credential_id"),
    )
    for j in result:
        batch.launch(j["id"])
    return result


@router.post("/api/drafts/{did}/proposals/{pid}/reject")
def draft_reject(did: str, pid: str):
    with draft.WRITE_LOCK, Session.begin() as s:
        p = require(s, Proposal, pid)
        if p.dataset_id != did or p.status != "pending":
            raise ValueError("提案不可撤回")
        p.status = "rejected"
        draft.emit(s, did, "proposal", obj(p))
        draft.emit(s, did, "proposal_group", obj(p))
        return obj(p)


@router.patch("/api/drafts/{did}/cells/{product_id}/{column_id}")
def draft_correct(did: str, product_id: str, column_id: str, body: dict):
    return draft.correct(did, product_id, column_id, body.get("value"), body.get("expected_edit"))


@router.post("/api/drafts/{did}/versions")
def draft_version(did: str):
    item = draft.save_version(did)
    data = draft.sheet(did, item["id"])
    workspace_id = (data.get("dataset") or {}).get("workspace_id")
    if workspace_id:
        # Data X is the project's reusable tagged dataset. Unknown/unjudged values
        # must remain genuinely blank instead of becoming a literal tag value.
        export_path = draft_export.export(
            did, [column["id"] for column in data.get("columns", [])], item["id"], unknown_as_blank=True
        )
        item["project_artifact"] = project_files.register_file(
            workspace_id,
            "data_x",
            export_path,
            source_type="data_x_snapshot",
            source_id=item["id"],
            name=f"Data-X-V{item['version']}.xlsx",
            metadata={"dataset_id": did, "version": item["version"]},
        )
    return item


@router.get("/api/drafts/{did}/compare")
def draft_compare(did: str, left: str, right: str | None = None):
    return draft.compare(did, left, right)


@router.post("/api/jobs/{jid}/stop")
def batch_stop(jid: str):
    return batch.stop(jid)


@router.post("/api/jobs/{jid}/resume")
def batch_resume(jid: str):
    batch.resume(jid)
    return {"resuming": True}


@router.post("/api/jobs/{jid}/cancel")
def batch_cancel(jid: str):
    return batch.stop(jid, cancel=True)


@router.post("/api/drafts/{did}/export")
def draft_download(did: str, body: dict):
    return FileResponse(
        draft_export.export(did, body.get("columns", []), body.get("version")), filename="商品打标结果.xlsx"
    )
