"""HTTP routes for projects."""

from fastapi import APIRouter
from fastapi import UploadFile, File, Form, HTTPException
from fastapi.responses import FileResponse, PlainTextResponse
from . import project_files, project_library
from . import templates
from .db import ProjectArtifact, Session, require

router = APIRouter()


@router.get("/api/projects")
def project_list():
    return templates.projects()


@router.get("/api/projects/trash")
def project_trash_list():
    return templates.trashed_projects()


@router.post("/api/projects")
def project_create(body: dict):
    return templates.create_project(body.get("name"))


@router.patch("/api/projects/{wid}")
def project_rename(wid: str, body: dict):
    return templates.rename_project(wid, (body or {}).get("name"))


@router.delete(
    "/api/projects/{wid}", operation_id="project_trash_api_projects__wid__delete", summary="Project Trash"
)
def project_move_to_trash(wid: str):
    return templates.trash_project(wid)


@router.post("/api/projects/{wid}/restore")
def project_restore(wid: str):
    return templates.restore_project(wid)


@router.get("/api/projects/{wid}/artifacts")
def project_artifacts(wid: str, kind: str | None = None):
    return project_files.list_artifacts(wid, kind)


@router.get("/api/projects/{wid}/artifacts/{artifact_id}/download")
def project_artifact_download(wid: str, artifact_id: str):
    path = project_files.artifact_path(wid, artifact_id)
    with Session() as s:
        item = require(s, ProjectArtifact, artifact_id)
    return FileResponse(path, filename=item.name)


@router.get("/api/projects/{wid}/files")
def project_files_index(wid: str):
    project = project_files.public_project(wid)
    artifacts = project_files.list_artifacts(wid)
    folders = [
        {"kind": kind, "path": path, "count": sum(1 for item in artifacts if item["kind"] == kind)}
        for kind, path in project_files.FOLDERS.items()
    ]
    return {"project": project, "folders": folders, "artifacts": artifacts}


@router.get("/api/projects/{wid}/library")
def project_library_index(wid: str):
    return project_library.list_library(wid)


@router.post("/api/projects/{wid}/library/upload")
async def project_library_upload(wid: str, file: UploadFile = File(...), kind: str = Form("other")):
    try:
        data = await file.read(100 * 1024 * 1024 + 1)
        if len(data) > 100 * 1024 * 1024:
            raise ValueError("文件超过 100 MB")
        return project_files.upload(wid, file.filename or "", data, kind)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.patch("/api/projects/{wid}/library/{artifact_id}")
def project_library_update(wid: str, artifact_id: str, body: dict):
    value = body or {}
    try:
        return project_files.update(
            wid,
            artifact_id,
            name=value.get("name"),
            kind=value.get("kind"),
            target_workspace_id=value.get("workspace_id"),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/api/projects/{wid}/library/{artifact_id}")
def project_library_recycle(wid: str, artifact_id: str):
    try:
        return project_files.recycle(wid, artifact_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get(
    "/api/projects/{wid}/trash",
    operation_id="project_trash_api_projects__wid__trash_get",
    summary="Project Trash",
)
def project_artifact_trash(wid: str):
    try:
        return {"items": project_files.list_trash(wid)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/api/projects/{wid}/trash/{artifact_id}/restore")
def project_trash_restore(wid: str, artifact_id: str):
    try:
        return project_files.restore(wid, artifact_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/api/projects/{wid}/library/{artifact_id}/workbook")
def project_library_workbook(
    wid: str, artifact_id: str, sheet: str = "", offset: int = 0, limit: int = 50, query: str = ""
):
    return project_library.workbook_page(
        wid, artifact_id, sheet=sheet, offset=offset, limit=limit, query=query
    )


@router.get("/api/projects/{wid}/library/{artifact_id}/images/{image_id}")
def project_library_image(wid: str, artifact_id: str, image_id: str):
    return project_library.image_thumbnail(wid, artifact_id, image_id)


@router.get("/api/projects/{wid}/library/{artifact_id}/html")
def project_library_html(wid: str, artifact_id: str):
    return PlainTextResponse(
        project_library.html_text(wid, artifact_id),
        media_type="text/plain; charset=utf-8",
        headers={"X-Content-Type-Options": "nosniff"},
    )


@router.get("/api/projects/{wid}/templates")
def template_list(wid: str):
    return templates.list_templates(wid)


@router.post("/api/drafts/{did}/templates")
def template_save(did: str, body: dict):
    return templates.save(did, body.get("name"), body.get("columns"), body.get("template_id"))


@router.post("/api/drafts/{did}/templates/copy")
def template_copy(did: str, body: dict):
    return templates.propose_copy(
        did, body["revision_id"], body.get("execute", False), body.get("product_ids")
    )
