"""HTTP routes for amazon."""

from fastapi import APIRouter
from fastapi.responses import FileResponse
from . import amazon_scraper
from .amazon_reviews import service as amazon_reviews

router = APIRouter()


@router.get("/api/amazon-scraper/runtime")
def amazon_scraper_runtime():
    return amazon_scraper.runtime_status()


@router.post("/api/amazon-scraper/preview")
def amazon_scraper_preview(body: dict):
    return amazon_scraper.service.preview(
        body.get("input", ""), body.get("marketplace", "US"), body.get("profile", "balanced")
    )


@router.post("/api/amazon-scraper/jobs")
def amazon_scraper_start(body: dict):
    return amazon_scraper.service.start(
        body.get("input", ""),
        body.get("marketplace", "US"),
        body.get("profile", "balanced"),
        body.get("workspace_id"),
    )


@router.get("/api/amazon-scraper/jobs")
def amazon_scraper_jobs(workspace_id: str = ""):
    return amazon_scraper.service.list_jobs(workspace_id)


@router.get("/api/amazon-scraper/jobs/{job_id}")
def amazon_scraper_job(job_id: str):
    return amazon_scraper.service.get(job_id)


@router.post("/api/amazon-scraper/jobs/{job_id}/cancel")
def amazon_scraper_cancel(job_id: str):
    return amazon_scraper.service.cancel(job_id)


@router.post("/api/amazon-scraper/jobs/{job_id}/retry")
def amazon_scraper_retry(job_id: str):
    return amazon_scraper.service.retry(job_id)


@router.get("/api/amazon-scraper/jobs/{job_id}/download")
def amazon_scraper_download(job_id: str):
    return FileResponse(
        amazon_scraper.service.output_path(job_id),
        filename="Amazon-Listing-图片.xlsx",
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


@router.get("/api/amazon-reviews/settings")
def amazon_reviews_settings():
    return amazon_reviews.model_settings_public()


@router.post("/api/amazon-reviews/jobs")
def amazon_reviews_start(body: dict):
    return amazon_reviews.create(body)


@router.post("/api/amazon-reviews/from-product-archive/{archive_id}")
def amazon_reviews_from_archive(archive_id: str, body: dict):
    from .product_archive import service as archive_service

    body = body or {}
    targets = archive_service.dispatch_targets(
        archive_id, body.get("product_ids") or [], child_only=bool(body.get("child_only", False))
    )
    requested_workspace = str(body.get("workspace_id") or targets.get("workspace_id") or "")
    if requested_workspace != str(targets.get("workspace_id") or ""):
        raise ValueError("档案和选中行不属于同一项目")
    archive = archive_service._read(archive_id)
    auto_voc_policy = body.get("auto_voc_policy", "none")
    site = archive.get("marketplace") or "US"
    collection_source = body.get("collection_source") or ("woot" if str(site).upper() == "US" else "sorftime")
    return amazon_reviews.create(
        {
            "mode": "asins",
            "site": site,
            "collection_source": collection_source,
            "asins": targets["asins"],
            "model": body.get("model"),
            "credential_id": body.get("credential_id"),
            "workspace_id": targets.get("workspace_id"),
            "source_dataset_id": targets.get("dataset_id"),
            "source_archive_id": archive_id,
            "auto_voc_policy": auto_voc_policy,
            "workflow_mode": "combined" if auto_voc_policy not in (None, "", "none") else "reviews_only",
        }
    )


@router.get("/api/amazon-reviews/jobs")
def amazon_reviews_jobs():
    return amazon_reviews.list_jobs()


@router.get("/api/amazon-reviews/jobs/{job_id}")
def amazon_reviews_job(job_id: str):
    return amazon_reviews.get(job_id)


@router.post("/api/amazon-reviews/jobs/{job_id}/cancel")
def amazon_reviews_cancel(job_id: str):
    return amazon_reviews.cancel(job_id)


@router.post("/api/amazon-reviews/jobs/{job_id}/retry")
def amazon_reviews_retry(job_id: str):
    return amazon_reviews.retry(job_id)


@router.get("/api/amazon-reviews/jobs/{job_id}/download")
def amazon_reviews_download(job_id: str):
    return FileResponse(
        amazon_reviews.output_path(job_id),
        filename="Amazon-Reviews.xlsx",
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


@router.get("/api/amazon-reviews/jobs/{job_id}/raw")
def amazon_reviews_raw(job_id: str):
    return FileResponse(
        amazon_reviews.raw_path(job_id), filename="Amazon-Reviews-raw.json", media_type="application/json"
    )
