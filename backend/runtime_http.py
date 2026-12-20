"""HTTP routes for runtime."""

from fastapi import APIRouter
import json
import os
from pathlib import Path
from fastapi import Request, HTTPException
from sqlalchemy import select
from . import harness
from . import storage_management, model_settings, capabilities, update_service, usage
from .keyword_research import routes as keyword_research_routes
from .keyword_research import registry as keyword_registry
from .xunlongjue import home_summary as xunlongjue_home_summary
from .build_info import VERSION, build_info
from . import external_effects
from .db import BatchJob, Dataset, ROOT, Run, STORAGE, Session

router = APIRouter()


@router.get("/api/health")
def health():
    return {
        "status": "ok",
        "application": "product-tagging-workbench",
        "storage": str(STORAGE),
        "capabilities": capabilities.public(),
        **build_info(),
    }


@router.get("/api/updates/check")
def check_for_updates():
    external_effects.assert_allowed("other_external_tasks")
    try:
        return update_service.check_for_update()
    except update_service.UpdateCheckError as exc:
        raise HTTPException(status_code=502, detail={"code": exc.code, "message": str(exc)}) from exc


@router.get("/api/runtime/status")
def runtime_status(request: Request):
    """Read-only runtime identity and policy; secret values are never returned."""
    import hashlib

    info = build_info()
    try:
        from .credential_vault import credential_status

        credentials = credential_status(profile=external_effects.profile())
    except (ImportError, OSError, ValueError, RuntimeError):
        credentials = {
            "vault": "unavailable",
            "model": False,
            "sellersprite": False,
            "sorftime": False,
            "brightdata": False,
        }
    reports_dir = Path(os.environ.get("GEWU_REPORTS_DIR", str(STORAGE / "reports"))).resolve()
    report = None
    if reports_dir.is_dir():
        candidates = sorted(reports_dir.glob("*.json"), key=lambda item: item.stat().st_mtime, reverse=True)
        for candidate in candidates:
            try:
                raw = candidate.read_bytes()
                data = json.loads(raw.decode("utf-8-sig"))
                report = {
                    "name": candidate.name,
                    "sha256": hashlib.sha256(raw).hexdigest(),
                    "status": data.get("status") or data.get("result") or "recorded",
                    "build_id": data.get("build_id"),
                    "commit": data.get("commit"),
                    "created_at": data.get("created_at") or data.get("finished_at"),
                    "fixture_version": data.get("fixture_version"),
                }
                break
            except (OSError, json.JSONDecodeError):
                continue
    backend_url = os.environ.get("GEWU_API_URL") or str(request.base_url).rstrip("/")
    frontend_url = os.environ.get("GEWU_FRONTEND_URL") or request.headers.get("origin")
    return {
        "profile": external_effects.profile(),
        "instance_id": os.environ.get("GEWU_INSTANCE_ID", ""),
        "addresses": {"frontend": frontend_url, "backend": backend_url},
        "source": {
            "version": info.get("version", VERSION),
            "build_id": info.get("build_id"),
            "commit": info.get("commit"),
            "branch": info.get("branch"),
            "dirty": info.get("dirty"),
            "source_sha256": info.get("source_sha256"),
            "manifest_sha256": info.get("manifest_sha256"),
            "release_status": info.get("release_status"),
            "build_mode": info.get("build_mode"),
        },
        "data": {
            "path": str(STORAGE),
            "identity": hashlib.sha256(os.path.normcase(str(STORAGE)).encode("utf-8")).hexdigest()[:12],
        },
        "credentials": credentials,
        "external_effects": external_effects.public_status(),
        "latest_test_report": report,
    }


@router.get("/api/home/summary")
def home_summary():
    """Small landing-page snapshot; configuration summaries never include secret values."""
    settings = model_settings.read()
    providers = []
    for provider in settings.get("providers", []):
        providers.append(
            {
                "name": provider.get("name"),
                "models": provider.get("model_refs", []),
                "credentials": [
                    {
                        "id": item.get("id"),
                        "name": item.get("name"),
                        "enabled": item.get("enabled", True),
                        "authorized": item.get("authorized", False),
                    }
                    for item in provider.get("credentials", [])
                ],
            }
        )
    with Session() as s:
        tagging = []
        for job in s.scalars(select(BatchJob).order_by(BatchJob.created_at.desc()).limit(5)):
            dataset = s.get(Dataset, job.dataset_id)
            tagging.append(
                {
                    "id": job.id,
                    "dataset_id": job.dataset_id,
                    "dataset_name": dataset.name if dataset else "",
                    "status": job.status,
                    "created_at": job.created_at,
                    "kind": (job.spec or {}).get("kind", "labels"),
                }
            )
        recent_runs = []
        for run in s.scalars(select(Run).order_by(Run.created_at.desc()).limit(5)):
            dataset = s.get(Dataset, run.dataset_id)
            recent_runs.append(
                {
                    "id": run.id,
                    "dataset_id": run.dataset_id,
                    "dataset_name": dataset.name if dataset else "",
                    "status": run.status,
                    "created_at": run.created_at,
                    "kind": run.kind,
                }
            )
    keywords = []
    for item in keyword_registry.list_runs(limit=5)[0]:
        summary = keyword_registry.public_summary(item)
        keywords.append(
            {
                "run_id": item["run_id"],
                "display_name": item.get("display_name") or "",
                "status": item.get("status"),
                "stage": item.get("stage"),
                "created_at": item.get("created_at"),
                "input_summary": summary["input_summary"],
                "budget": summary["budget"],
            }
        )
    xunlongjue = xunlongjue_home_summary()
    return {
        "configuration": {
            "models_configured": bool(settings.get("configured")),
            "default_model": settings.get("default_model"),
            "providers": providers,
            "sellersprite": keyword_research_routes.credentials.status(),
            "xunlongjue": {"key_configured": xunlongjue["key_configured"]},
        },
        "recent_tagging_tasks": tagging,
        "recent_keyword_tasks": keywords,
        "recent_xunlongjue_runs": xunlongjue["recent_runs"],
        "recent_tagging_runs": recent_runs,
    }


@router.get("/api/settings/models")
def settings_models():
    return {**model_settings.read(), "defaults": model_settings.defaults()}


@router.post("/api/settings/models")
def settings_models_save(body: dict):
    return model_settings.save(body)


@router.get("/api/settings/sorftime")
def settings_sorftime():
    from .xunlongjue import settings as sorftime_settings

    return sorftime_settings.status()


@router.put("/api/settings/sorftime")
def settings_sorftime_save(body: dict):
    from .xunlongjue import settings as sorftime_settings

    try:
        return sorftime_settings.save((body or {}).get("endpoint"), (body or {}).get("api_key"))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


@router.delete("/api/settings/sorftime")
def settings_sorftime_clear():
    from .xunlongjue import settings as sorftime_settings

    sorftime_settings.clear_key()
    return sorftime_settings.status()


@router.get("/api/settings/brightdata")
def settings_brightdata():
    from .amazon_reviews import brightdata_settings

    return brightdata_settings.status()


@router.put("/api/settings/brightdata")
def settings_brightdata_save(body: dict):
    from .amazon_reviews import brightdata_settings

    try:
        return brightdata_settings.save((body or {}).get("api_key"))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


@router.delete("/api/settings/brightdata")
def settings_brightdata_clear():
    from .amazon_reviews import brightdata_settings

    return brightdata_settings.clear_key()


@router.get("/api/settings/workbench")
def settings_workbench():
    from . import workbench_config

    return {
        "data_dir": workbench_config.data_dir_status(str(STORAGE)),
        "agent": harness.presence(),
    }


@router.put("/api/settings/workbench/data-dir")
def settings_workbench_data_dir(body: dict):
    from . import workbench_config

    try:
        workbench_config.save_data_dir((body or {}).get("data_dir"))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    return {
        "data_dir": workbench_config.data_dir_status(str(STORAGE)),
        "agent": harness.presence(),
        "restart_script": str(ROOT / "scripts" / "local-dev.ps1"),
    }


@router.put("/api/settings/workbench/reasonix")
def settings_workbench_reasonix(body: dict):
    from . import workbench_config

    try:
        return workbench_config.save_reasonix_exe((body or {}).get("path"))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None


@router.post("/api/settings/models/{provider}/credentials/{credential_id}/{action}")
def settings_credential_action(provider: str, credential_id: str, action: str):
    return model_settings.credential_action(provider, credential_id, action)


@router.get("/api/storage")
def storage_usage():
    return storage_management.usage()


@router.get("/api/usage/summary")
def usage_summary(request: Request):
    return usage.summary(dict(request.query_params))


@router.get("/api/usage/events")
def usage_events(request: Request):
    return usage.events(dict(request.query_params))


@router.put("/api/usage/tasks/{module}/{task_id}/project")
def usage_task_project(module: str, task_id: str, body: dict):
    return usage.set_task_project(module, task_id, (body or {}).get("workspace_id"))


@router.post("/api/storage/clear-cache")
def cache_clear():
    return storage_management.clear()


@router.post("/api/server/stop")
async def stop_server(request: Request):
    import asyncio, signal

    request.app.state.stopping = True
    asyncio.get_running_loop().call_later(0.2, lambda: signal.raise_signal(signal.SIGINT))
    return {"stopping": True}


@router.post("/api/runtime/exit")
async def exit_workbench(request: Request):
    """Ask the owning Run Center to stop both DEV listeners; otherwise stop this app."""
    if (
        os.name == "nt"
        and os.environ.get("GEWU_PROFILE", "").lower() == "dev"
        and os.environ.get("GEWU_INSTANCE_ID", "").upper() == "DEV"
    ):
        local_app_data = os.environ.get("LOCALAPPDATA")
        if local_app_data:
            run_center = Path(local_app_data) / "GeWuWorkbench" / "RunCenter" / "run-center.ps1"
            if run_center.is_file():
                import subprocess

                powershell = (
                    Path(os.environ.get("WINDIR", r"C:\Windows"))
                    / "System32"
                    / "WindowsPowerShell"
                    / "v1.0"
                    / "powershell.exe"
                )
                log_path = run_center.parent / "logs" / "DEV" / "ui-exit.log"
                log_path.parent.mkdir(parents=True, exist_ok=True)
                run_center_arg = str(run_center).replace("'", "''")
                powershell_arg = str(powershell).replace("'", "''")
                launch_command = (
                    "$stopArgs = @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',"
                    f"'{run_center_arg}','-Profile','DEV','-Action','Stop','-NoOpen'); "
                    f"Start-Process -FilePath '{powershell_arg}' -ArgumentList $stopArgs -WindowStyle Hidden"
                )
                with log_path.open("ab") as log:
                    log.write(b"Exit request: launching Run Center Stop.\n")
                    process = subprocess.Popen(
                        [
                            str(powershell),
                            "-NoProfile",
                            "-NonInteractive",
                            "-ExecutionPolicy",
                            "Bypass",
                            "-Command",
                            launch_command,
                        ],
                        cwd=str(run_center.parent),
                        stdin=subprocess.DEVNULL,
                        stdout=log,
                        stderr=subprocess.STDOUT,
                        creationflags=(
                            subprocess.CREATE_NO_WINDOW | getattr(subprocess, "CREATE_BREAKAWAY_FROM_JOB", 0)
                        ),
                    )
                    log.write(f"Run Center Stop process started: pid={process.pid}.\n".encode("ascii"))
                    log.flush()

                def record_stop_launcher_status():
                    try:
                        exit_code = process.wait(timeout=20)
                        status = (
                            f"Run Center Stop process exited: pid={process.pid}, exit_code={exit_code}.\n"
                        )
                    except subprocess.TimeoutExpired:
                        status = (
                            f"Run Center Stop process still running after 20 seconds: pid={process.pid}.\n"
                        )
                    try:
                        with log_path.open("ab") as status_log:
                            status_log.write(status.encode("ascii"))
                    except OSError:
                        pass

                import threading

                threading.Thread(target=record_stop_launcher_status, daemon=True).start()
                return {"stopping": True, "managed_by": "Run Center"}
    import asyncio, signal

    request.app.state.stopping = True
    asyncio.get_running_loop().call_later(0.2, lambda: signal.raise_signal(signal.SIGINT))
    return {"stopping": True}


@router.get("/api/harness")
def harness_status():
    return harness.status()
