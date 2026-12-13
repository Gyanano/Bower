from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Body, Query, Response
from pydantic import BaseModel, Field

from app.errors import AppError
from app.services.diagnostics import (
    BundleType,
    ClearTarget,
    EventLevel,
    FolderTarget,
    LogLevel,
    LogSource,
    build_diagnostic_bundle_zip,
    clear_diagnostic_logs,
    get_diagnostic_log_entries,
    get_diagnostics_settings,
    ingest_log_events,
    open_diagnostics_folder,
    record_backend_log,
    record_crash_snapshot,
    update_diagnostics_settings,
)

router = APIRouter(prefix="/system/logs", tags=["system-logs"])

ALLOWED_SOURCES = {"backend", "frontend", "extension", "desktop"}
ALLOWED_EVENT_LEVELS = {"trace", "debug", "info", "warn", "error", "fatal"}


class DiagnosticsStorageSchema(BaseModel):
    logs_dir: str
    crashes_dir: str
    bundles_dir: str
    logs_size_bytes: int
    crashes_size_bytes: int
    bundles_size_bytes: int
    total_size_bytes: int
    total_size_mb: float
    log_file_count: int
    crash_count: int
    latest_crash_at: str | None = None


class DiagnosticsSettingsSchema(BaseModel):
    log_level: LogLevel
    max_size_mb: int
    record_diagnostics: bool
    auto_save_crash_logs: bool
    updated_at: str
    storage: DiagnosticsStorageSchema


class DiagnosticsSettingsEnvelope(BaseModel):
    data: DiagnosticsSettingsSchema


class DiagnosticsSettingsUpdateRequest(BaseModel):
    log_level: LogLevel | None = None
    max_size_mb: int | None = Field(default=None, ge=10, le=20480)
    record_diagnostics: bool | None = None
    auto_save_crash_logs: bool | None = None


class LogIngestEvent(BaseModel):
    timestamp: str | None = None
    source: LogSource = "frontend"
    level: EventLevel = "info"
    category: str | None = "general"
    message: str = ""
    context: dict[str, Any] | None = None
    stack_trace: str | None = None
    duration_ms: float | None = None
    is_crash: bool = False
    request_id: str | None = None
    exception_type: str | None = None


class LogIngestRequest(BaseModel):
    events: list[LogIngestEvent] = Field(default_factory=list, max_length=500)


class LogIngestResult(BaseModel):
    accepted: int
    dropped_by_level: int
    crash_snapshots_created: int


class LogIngestEnvelope(BaseModel):
    data: LogIngestResult


class DiagnosticLogEntrySchema(BaseModel):
    id: str
    timestamp: str
    source: str
    level: str
    category: str
    message: str
    context: dict[str, Any] | None = None
    duration_ms: float | None = None
    stack_trace: str | None = None
    request_id: str | None = None


class CrashSnapshotSummarySchema(BaseModel):
    crash_id: str
    file_name: str
    zip_file_name: str | None = None
    source: str
    severity: str
    exception_type: str | None = None
    message: str
    created_at: str
    size_bytes: int
    stack_trace: str | None = None


class DiagnosticLogEntriesData(BaseModel):
    entries: list[DiagnosticLogEntrySchema]
    crashes: list[CrashSnapshotSummarySchema]


class DiagnosticLogEntriesEnvelope(BaseModel):
    data: DiagnosticLogEntriesData


class CrashTestRequest(BaseModel):
    source: LogSource = "backend"
    message: str | None = None


class CrashTestData(BaseModel):
    crash_id: str
    file_name: str
    zip_file_name: str
    crashes_dir: str


class CrashTestEnvelope(BaseModel):
    data: CrashTestData


class OpenFolderRequest(BaseModel):
    target: FolderTarget


class OpenFolderData(BaseModel):
    target: FolderTarget
    path: str
    opened: bool


class OpenFolderEnvelope(BaseModel):
    data: OpenFolderData


@router.get("/settings", response_model=DiagnosticsSettingsEnvelope)
def get_system_logs_settings() -> DiagnosticsSettingsEnvelope:
    return DiagnosticsSettingsEnvelope(data=get_diagnostics_settings())


@router.put("/settings", response_model=DiagnosticsSettingsEnvelope)
def put_system_logs_settings(payload: DiagnosticsSettingsUpdateRequest) -> DiagnosticsSettingsEnvelope:
    updated = update_diagnostics_settings(
        log_level=payload.log_level,
        max_size_mb=payload.max_size_mb,
        record_diagnostics=payload.record_diagnostics,
        auto_save_crash_logs=payload.auto_save_crash_logs,
    )
    return DiagnosticsSettingsEnvelope(data=updated)


@router.post("/ingest", response_model=LogIngestEnvelope)
def post_system_logs_ingest(payload: LogIngestRequest) -> LogIngestEnvelope:
    result = ingest_log_events([event.model_dump() for event in payload.events])
    return LogIngestEnvelope(data=result)


@router.get("/entries", response_model=DiagnosticLogEntriesEnvelope)
def get_system_logs_entries(
    source: str | None = Query(default=None),
    level: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
) -> DiagnosticLogEntriesEnvelope:
    cleaned_source = (source or "").strip().lower()
    if cleaned_source and cleaned_source != "all" and cleaned_source not in ALLOWED_SOURCES:
        raise AppError(422, "INVALID_LOG_FILTER", f"Unsupported log source filter: {source}")

    cleaned_level = (level or "").strip().lower()
    if cleaned_level and cleaned_level != "all" and cleaned_level not in ALLOWED_EVENT_LEVELS:
        raise AppError(422, "INVALID_LOG_FILTER", f"Unsupported log level filter: {level}")

    data = get_diagnostic_log_entries(
        source=cleaned_source or None,
        level=cleaned_level or None,
        limit=limit,
    )
    return DiagnosticLogEntriesEnvelope(data=data)


@router.post("/crash-test", response_model=CrashTestEnvelope)
def post_system_logs_crash_test(
    payload: CrashTestRequest = Body(default_factory=CrashTestRequest),
) -> CrashTestEnvelope:
    message = (payload.message or "").strip() or "Manual simulated crash snapshot test"
    stack_trace = (
        'Traceback (most recent call last):\n'
        '  File "app/api/routes/system_logs.py", line 1, in post_system_logs_crash_test\n'
        f'RuntimeError: {message}'
    )
    record_backend_log(
        "fatal",
        "crash_test",
        f"Triggered diagnostic crash snapshot test ({payload.source}): {message}",
        stack_trace=stack_trace,
        force_backend_file=True,
    )
    snapshot = record_crash_snapshot(
        source=payload.source,
        message=message,
        exception_type="SimulatedCrashTest",
        stack_trace=stack_trace,
        severity="fatal",
        context={"triggered_by": "crash-test"},
        force=True,
    )
    assert snapshot is not None
    return CrashTestEnvelope(data=snapshot)


@router.get("/export")
def get_system_logs_export(
    bundle_type: BundleType = Query(default="full"),
) -> Response:
    filename, payload = build_diagnostic_bundle_zip(bundle_type)
    return Response(
        content=payload,
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


@router.post("/open-folder", response_model=OpenFolderEnvelope)
def post_system_logs_open_folder(payload: OpenFolderRequest) -> OpenFolderEnvelope:
    result = open_diagnostics_folder(payload.target)
    return OpenFolderEnvelope(data=result)


@router.delete("/clear", response_model=DiagnosticsSettingsEnvelope)
def delete_system_logs_clear(
    target: ClearTarget = Query(default="logs"),
) -> DiagnosticsSettingsEnvelope:
    settings = clear_diagnostic_logs(target)
    return DiagnosticsSettingsEnvelope(data=settings)
