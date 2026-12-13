import asyncio
import traceback
from contextlib import asynccontextmanager
from time import perf_counter
from uuid import uuid4

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api.routes.account import router as account_router
from app.api.routes.boards import router as boards_router
from app.api.routes.image_analysis import router as image_analysis_router
from app.api.routes.inspirations import router as inspirations_router
from app.api.routes.settings_ai import router as settings_ai_router
from app.api.routes.settings_preferences import router as settings_preferences_router
from app.api.routes.system_hub import router as system_hub_router
from app.api.routes.system_logs import router as system_logs_router
from app.db.sqlite import initialize_database
from app.errors import AppError, app_error_handler, request_validation_error_handler
from app.services.diagnostics import (
    record_backend_log,
    record_crash_snapshot,
    reset_current_request_id,
    set_current_request_id,
)


@asynccontextmanager
async def lifespan(_: FastAPI):
    initialize_database()
    record_backend_log(
        "info",
        "lifecycle",
        "Bower backend initialized",
        force_backend_file=True,
    )
    yield


app = FastAPI(title="Bower API", lifespan=lifespan)
app.add_exception_handler(AppError, app_error_handler)
app.add_exception_handler(RequestValidationError, request_validation_error_handler)


@app.middleware("http")
async def diagnostics_http_middleware(request: Request, call_next):
    raw_request_id = (request.headers.get("X-Request-Id") or "").strip()
    request_id = raw_request_id[:64] if raw_request_id else uuid4().hex[:16]
    request.state.request_id = request_id
    token = set_current_request_id(request_id)
    started = perf_counter()
    path = request.url.path
    method = request.method

    try:
        response = await call_next(request)
    except Exception as exc:
        duration_ms = round((perf_counter() - started) * 1000.0, 2)
        record_backend_log(
            "fatal",
            "unhandled_exception",
            f"Unhandled exception in {method} {path}: {exc}",
            context={"method": method, "path": path, "exception_type": type(exc).__name__},
            duration_ms=duration_ms,
            stack_trace=traceback.format_exc(),
            request_id=request_id,
            force_backend_file=True,
        )
        record_crash_snapshot(
            source="backend",
            message=f"Unhandled exception on {method} {path}: {exc}",
            exception=exc,
            severity="fatal",
            request_id=request_id,
            context={
                "method": method,
                "path": path,
                "query": str(request.url.query),
                "duration_ms": duration_ms,
            },
        )
        return JSONResponse(
            status_code=500,
            content={
                "error": {
                    "code": "INTERNAL_SERVER_ERROR",
                    "message": "Internal server error",
                    "request_id": request_id,
                }
            },
            headers={"X-Request-Id": request_id},
        )
    finally:
        reset_current_request_id(token)

    duration_ms = round((perf_counter() - started) * 1000.0, 2)
    response.headers["X-Request-Id"] = request_id

    if not getattr(request.state, "error_logged", False):
        status_code = response.status_code
        is_noise_path = path == "/health" or path in {
            "/api/v1/system/logs/entries",
            "/api/v1/system/logs/settings",
            "/api/v1/system/logs/ingest",
        }
        if status_code >= 500:
            record_backend_log(
                "error",
                "http_request",
                f"{method} {path} -> {status_code}",
                context={"method": method, "path": path, "status_code": status_code},
                duration_ms=duration_ms,
                request_id=request_id,
                force_backend_file=True,
            )
        elif status_code >= 400:
            record_backend_log(
                "warn",
                "http_request",
                f"{method} {path} -> {status_code}",
                context={"method": method, "path": path, "status_code": status_code},
                duration_ms=duration_ms,
                request_id=request_id,
                force_backend_file=True,
            )
        else:
            record_backend_log(
                "trace" if is_noise_path else "info",
                "http_timing",
                f"{method} {path} -> {status_code}",
                context={"method": method, "path": path, "status_code": status_code},
                duration_ms=duration_ms,
                request_id=request_id,
            )

    return response


app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:3001",
        "http://127.0.0.1:3001",
    ],
    allow_origin_regex=r"^(https?://(localhost|127\.0\.0\.1)(:\d+)?|app://.*|null)$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def healthcheck():
    return {"status": "ok"}


@app.websocket("/ws/events")
async def events_socket(websocket: WebSocket):
    await websocket.accept()
    await websocket.send_json({"type": "ready"})
    try:
        while True:
            await websocket.receive()
    except WebSocketDisconnect:
        return
    except RuntimeError:
        await asyncio.sleep(0)


app.include_router(inspirations_router, prefix="/api/v1")
app.include_router(image_analysis_router, prefix="/api/v1")
app.include_router(boards_router, prefix="/api/v1")
app.include_router(account_router, prefix="/api/v1")
app.include_router(settings_ai_router, prefix="/api/v1")
app.include_router(settings_preferences_router, prefix="/api/v1")
app.include_router(system_hub_router, prefix="/api/v1")
app.include_router(system_logs_router, prefix="/api/v1")
