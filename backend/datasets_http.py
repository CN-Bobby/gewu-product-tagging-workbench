"""HTTP routes for datasets."""

from fastapi import APIRouter
import json
from fastapi import UploadFile, File, Form
from fastapi.responses import FileResponse
from . import importer, service, jobs
from .exporter import export_run
from . import batch, text_facts
from . import worksheet_query
from . import external_effects
from .db import Asset, Session, require

router = APIRouter()


async def upload_bytes(file):
    if not (file.filename or "").lower().endswith(".xlsx"):
        raise ValueError("请上传 .xlsx 文件")
    data = await file.read(100 * 1024 * 1024 + 1)
    if len(data) > 100 * 1024 * 1024:
        raise ValueError("文件超过 100 MB")
    return data


@router.post("/api/import/inspect")
async def inspect(file: UploadFile = File(...), sheet: str = Form("")):
    return importer.inspect(await upload_bytes(file), sheet or None)


@router.post("/api/import")
async def import_data(
    file: UploadFile = File(...),
    sheet: str = Form(""),
    workspace_id: str = Form(""),
    mapping: str = Form("{}"),
):
    dataset = importer.import_file(
        await upload_bytes(file), file.filename, sheet or None, workspace_id or None, json.loads(mapping)
    )
    task = text_facts.prepare(dataset["id"]) if external_effects.effects_allowed("model_api") else None
    if task and task["status"] == "queued":
        batch.launch(task["id"])
    return {
        **dataset,
        "text_job_id": task["id"] if task else None,
        "profile": worksheet_query.profile(dataset["id"]),
    }


@router.get("/api/datasets/{dataset_id}")
def state(dataset_id: str):
    return service.state(dataset_id)


@router.get("/api/datasets/{dataset_id}/products")
def products(dataset_id: str, offset: int = 0, limit: int = 50):
    return service.products(dataset_id, max(0, offset), max(1, limit))


@router.post("/api/datasets/{dataset_id}/images")
async def images(dataset_id: str, files: list[UploadFile] = File(...)):
    inputs = []
    for f in files:
        data = await f.read(25 * 1024 * 1024 + 1)
        if len(data) > 25 * 1024 * 1024:
            raise ValueError("单张图片超过 25 MB")
        inputs.append((f.filename, data))
    return importer.attach_images(dataset_id, inputs)


@router.post("/api/datasets/{dataset_id}/images/download")
def download_dataset_images(dataset_id: str):
    external_effects.assert_allowed("other_external_tasks")
    task = text_facts.prepare_images(dataset_id)
    if task["status"] == "queued" and task["id"] not in batch.active:
        batch.launch(task["id"])
    return task


@router.get("/api/assets/{asset_id}")
def asset(asset_id: str):
    with Session() as s:
        a = require(s, Asset, asset_id)
        if not a.path:
            raise ValueError("外部图片尚未缓存")
        return FileResponse(a.path)


@router.get("/api/datasets/{did}/conversations")
def conversations_list(did: str):
    from .chat_threads import listing

    return listing(did)


@router.post("/api/datasets/{did}/conversations")
def conversations_create(did: str, body: dict):
    from .chat_threads import create

    return create(did, body.get("name", "新对话"))


@router.post("/api/datasets/{did}/conversations/{cid}")
def conversations_update(did: str, cid: str, body: dict):
    from .chat_threads import update

    return update(did, cid, body)


@router.delete("/api/datasets/{did}/conversations/{cid}")
def conversations_delete(did: str, cid: str):
    from .chat_threads import destroy

    return destroy(did, cid)


@router.post("/api/datasets/{did}/conversations/{cid}/attachments")
async def conversation_attachments(did: str, cid: str, files: list[UploadFile] = File(...)):
    from .chat_images import upload, MAX_FILE

    payload = []
    for f in files:
        data = await f.read(MAX_FILE + 1)
        payload.append((f.filename, data))
    return upload(did, cid, payload)


@router.get("/api/datasets/{did}/conversations/{cid}/attachments/{aid}")
def conversation_attachment(did: str, cid: str, aid: str, thumbnail: bool = False):
    from .chat_images import require_attachment

    with Session() as s:
        item = require_attachment(s, did, cid, aid)
        path = item.data["thumb_path" if thumbnail else "path"]
        mime = "image/jpeg" if thumbnail else item.data["mime"]
    return FileResponse(path, media_type=mime)


@router.post("/api/datasets/{did}/conversations/{cid}/attachments/{aid}/bind")
def conversation_attachment_bind(did: str, cid: str, aid: str, body: dict):
    from .chat_images import bind

    return bind(did, cid, aid, body.get("product_id", ""))


@router.post("/api/datasets/{dataset_id}/schemas")
def propose(dataset_id: str, body: dict):
    return service.propose(dataset_id, body.get("goal", ""), body.get("definitions", []))


@router.post("/api/schemas/{schema_id}/approve")
def approve(schema_id: str):
    return service.approve_schema(schema_id)


@router.post("/api/datasets/{dataset_id}/runs")
def start_run(dataset_id: str, body: dict):
    raise ValueError("旧版逐商品 Agent 执行入口已停用，请刷新页面，在持续草稿中安排打标")


@router.get("/api/runs/{run_id}/results")
def results(run_id: str):
    return service.run_results(run_id)


@router.get("/api/runs/{run_id}/distribution")
def distribution(run_id: str):
    return service.distribution(run_id)


@router.post("/api/runs/{run_id}/stop")
def stop(run_id: str):
    return jobs.stop_run(run_id)


@router.post("/api/runs/{run_id}/resume")
def resume(run_id: str):
    raise ValueError("旧任务仅保留查询，请在持续草稿中安排未完成标签")


@router.post("/api/tags/{tag_id}/review")
def review(tag_id: str, body: dict):
    return service.review_tag(tag_id, body.get("values"), body.get("note", ""))


@router.post("/api/runs/{run_id}/approve")
def approve_sample(run_id: str):
    return service.approve_sample(run_id)


@router.post("/api/runs/{run_id}/transforms")
def transform(run_id: str, body: dict):
    return service.propose_transform(
        run_id,
        body["source_key"],
        body["output_key"],
        body["definition"],
        body["mapping"],
        body.get("type", "INTERPRETATION"),
    )


@router.post("/api/transforms/{ident}/approve")
def approve_transform(ident: str):
    return service.approve_transform(ident)


@router.get("/api/runs/{run_id}/export")
def export(run_id: str):
    return FileResponse(
        export_run(run_id),
        filename="商品打标结果.xlsx",
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
