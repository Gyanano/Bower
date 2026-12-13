from __future__ import annotations

import io
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import threading
import tomllib
import traceback
from contextvars import ContextVar
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile

from app.db import sqlite as sqlite_db
from app.utils import utc_now

LogLevel = Literal["off", "error", "warn", "info", "debug", "trace"]
EventLevel = Literal["trace", "debug", "info", "warn", "error", "fatal"]
LogSource = Literal["frontend", "extension", "desktop", "backend"]
BundleType = Literal["full", "normal", "crash"]
FolderTarget = Literal["logs", "crashes", "bundles"]
ClearTarget = Literal["logs", "crashes", "all"]

MAX_SINGLE_LOG_FILE_BYTES = 5 * 1024 * 1024
MAX_SAVED_BUNDLES = 20

CONFIG_LEVEL_VERBOSITY: dict[str, int] = {
    "off": 0,
    "error": 10,
    "warn": 20,
    "info": 30,
    "debug": 40,
    "trace": 50,
}

EVENT_LEVEL_VERBOSITY: dict[str, int] = {
    "fatal": 5,
    "error": 10,
    "warn": 20,
    "info": 30,
    "debug": 40,
    "trace": 50,
}

EVENT_LEVEL_ALIASES: dict[str, EventLevel] = {
    "trace": "trace",
    "debug": "debug",
    "info": "info",
    "warn": "warn",
    "warning": "warn",
    "error": "error",
    "fatal": "fatal",
    "critical": "fatal",
}

DIAGNOSTIC_CATEGORIES: frozenset[str] = frozenset(
    {
        "diagnostics",
        "diagnostic",
        "performance",
        "perf",
        "latency",
        "api_latency",
        "input_latency",
        "long_task",
        "longtask",
        "ui_freeze",
        "connection",
        "http_timing",
    }
)

SOURCE_LOG_FILES: dict[str, str] = {
    "backend": "backend.jsonl",
    "frontend": "frontend.jsonl",
    "extension": "extension.jsonl",
    "desktop": "desktop.jsonl",
}

PRIMARY_LOG_FILES: frozenset[str] = frozenset(
    {
        "backend.jsonl",
        "frontend.jsonl",
        "extension.jsonl",
        "desktop.jsonl",
        "diagnostics.jsonl",
        "desktop-main.log",
        "bower-server.log",
        "nextjs-web.log",
    }
)

SENSITIVE_DICT_KEYS: frozenset[str] = frozenset(
    {
        "api_key",
        "apikey",
        "authorization",
        "jwt_secret",
        "password",
        "passwd",
        "secret",
        "secret_key",
        "token",
        "access_token",
        "refresh_token",
        "x_api_key",
        "x_goog_api_key",
        "cookie",
        "set_cookie",
    }
)

_BEARER_RE = re.compile(r"(?i)\bBearer\s+[A-Za-z0-9\-._~+/]+=*")
_AUTH_HEADER_RE = re.compile(r'(?i)\bAuthorization\s*["\']?\s*[:=]\s*["\']?(?:Bearer\s+)?[A-Za-z0-9\-._~+/=]{6,}')
_SK_KEY_RE = re.compile(r"\bsk-(?:proj-|ant-|or-v1-)?[A-Za-z0-9_-]{6,}\b")
_GOOGLE_KEY_RE = re.compile(r"\bAIza[0-9A-Za-z_-]{16,}\b")
_INLINE_SECRET_RE = re.compile(
    r"(?i)(?<![A-Za-z0-9_])"
    r"(api[_-]?key|apikey|jwt[_-]?secret|password|passwd|x-api-key|x-goog-api-key|access[_-]?token|refresh[_-]?token|secret[_-]?key)"
    r"(?![A-Za-z0-9_])"
    r'(\s*["\']?\s*[:=]\s*["\']?)'
    r'([^\s"\',}\]]+)'
)
_PLAIN_LOG_LINE_RE = re.compile(
    r"^\[(?P<ts>[^\]]+)\]\s+\[(?P<lvl>[A-Za-z]+)\]\s*(?P<msg>.*)$"
)

_LOG_LOCK = threading.Lock()
_REQUEST_ID_CTX: ContextVar[str | None] = ContextVar("bower_request_id", default=None)
_DESKTOP_PLAIN_LOGS: tuple[tuple[str, str], ...] = (
    ("desktop-main.log", "desktop"),
    ("bower-server.log", "backend"),
    ("nextjs-web.log", "frontend"),
)


def set_current_request_id(request_id: str | None) -> Any:
    """Bind the active HTTP request ID into async/thread context."""
    return _REQUEST_ID_CTX.set(request_id)


def reset_current_request_id(token: Any) -> None:
    """Restore the previous HTTP request ID context token."""
    _REQUEST_ID_CTX.reset(token)


def get_current_request_id() -> str | None:
    """Return the active HTTP request ID if executing inside a request."""
    return _REQUEST_ID_CTX.get()


def _iso_now_ms() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _stamp_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")


def resolve_logs_dir() -> Path:
    """Resolve `<data_dir>/logs` dynamically for runtime and isolated test suites."""
    return sqlite_db.resolve_data_dir() / "logs"


def resolve_crashes_dir() -> Path:
    """Resolve `<data_dir>/crashes` dynamically for isolated crash snapshots."""
    return sqlite_db.resolve_data_dir() / "crashes"


def resolve_bundles_dir() -> Path:
    """Resolve `<data_dir>/diagnostics-bundles` dynamically."""
    return sqlite_db.resolve_data_dir() / "diagnostics-bundles"


def ensure_diagnostics_dirs() -> tuple[Path, Path, Path]:
    """Create logs, crashes, and diagnostics-bundles directories if absent."""
    logs_dir = resolve_logs_dir()
    crashes_dir = resolve_crashes_dir()
    bundles_dir = resolve_bundles_dir()
    logs_dir.mkdir(parents=True, exist_ok=True)
    crashes_dir.mkdir(parents=True, exist_ok=True)
    bundles_dir.mkdir(parents=True, exist_ok=True)
    return logs_dir, crashes_dir, bundles_dir


def _normalize_event_level(level: str | None) -> EventLevel:
    candidate = (level or "info").strip().lower()
    return EVENT_LEVEL_ALIASES.get(candidate, "info")


def _normalize_log_level(level: str | None) -> LogLevel:
    candidate = (level or "info").strip().lower()
    if candidate in CONFIG_LEVEL_VERBOSITY:
        return candidate  # type: ignore[return-value]
    return "info"


def should_record_level(event_level: str, configured_level: LogLevel) -> bool:
    """Return True when `event_level` meets the configured verbosity threshold."""
    config_rank = CONFIG_LEVEL_VERBOSITY.get(configured_level, 30)
    if config_rank <= 0:
        return False
    event_rank = EVENT_LEVEL_VERBOSITY.get(_normalize_event_level(event_level), 30)
    return event_rank <= config_rank


def redact_sensitive_text(text: str) -> str:
    """Scrub API keys, Bearer tokens, JWT secrets, and passwords from free-form text."""
    redacted = _AUTH_HEADER_RE.sub("Authorization: [REDACTED]", text)
    redacted = _BEARER_RE.sub("Bearer [REDACTED]", redacted)
    redacted = _SK_KEY_RE.sub("sk-[REDACTED]", redacted)
    redacted = _GOOGLE_KEY_RE.sub("AIza[REDACTED]", redacted)
    redacted = _INLINE_SECRET_RE.sub(r"\1\2[REDACTED]", redacted)
    return redacted


def redact_sensitive_data(value: Any, *, _key_hint: str | None = None) -> Any:
    """Recursively redact sensitive keys and secret patterns in structured payloads."""
    if _key_hint is not None:
        normalized_key = _key_hint.strip().lower().replace("-", "_")
        if normalized_key in SENSITIVE_DICT_KEYS:
            if value is None or isinstance(value, bool):
                return value
            return "[REDACTED]"

    if isinstance(value, dict):
        return {
            str(k): redact_sensitive_data(v, _key_hint=str(k))
            for k, v in value.items()
        }
    if isinstance(value, list):
        return [redact_sensitive_data(item) for item in value]
    if isinstance(value, tuple):
        return [redact_sensitive_data(item) for item in value]
    if isinstance(value, str):
        return redact_sensitive_text(value)
    return value


def _ensure_diagnostics_table_exists(connection: Any) -> None:
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS diagnostics_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            log_level TEXT NOT NULL DEFAULT 'info',
            max_size_mb INTEGER NOT NULL DEFAULT 1024,
            record_diagnostics INTEGER NOT NULL DEFAULT 1,
            auto_save_crash_logs INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL
        )
        """
    )
    connection.execute(
        """
        INSERT INTO diagnostics_settings (
            id, log_level, max_size_mb, record_diagnostics, auto_save_crash_logs, updated_at
        )
        VALUES (1, 'info', 1024, 1, 1, ?)
        ON CONFLICT(id) DO NOTHING
        """,
        (utc_now(),),
    )
    connection.commit()


def _read_settings_row() -> dict[str, Any]:
    with sqlite_db.get_connection() as connection:
        _ensure_diagnostics_table_exists(connection)
        row = connection.execute(
            """
            SELECT log_level, max_size_mb, record_diagnostics, auto_save_crash_logs, updated_at
            FROM diagnostics_settings
            WHERE id = 1
            """
        ).fetchone()
    if row is None:
        return {
            "log_level": "info",
            "max_size_mb": 1024,
            "record_diagnostics": True,
            "auto_save_crash_logs": True,
            "updated_at": utc_now(),
        }
    return {
        "log_level": _normalize_log_level(row["log_level"]),
        "max_size_mb": int(row["max_size_mb"]),
        "record_diagnostics": bool(row["record_diagnostics"]),
        "auto_save_crash_logs": bool(row["auto_save_crash_logs"]),
        "updated_at": str(row["updated_at"]),
    }


def _directory_bytes_and_files(directory: Path) -> tuple[int, list[Path]]:
    if not directory.exists():
        return 0, []
    files = [path for path in directory.rglob("*") if path.is_file()]
    total_size = 0
    for path in files:
        try:
            total_size += path.stat().st_size
        except OSError:
            continue
    return total_size, files


def _read_json_file_safe(path: Path) -> dict[str, Any] | None:
    try:
        loaded = json.loads(path.read_text(encoding="utf-8"))
        return loaded if isinstance(loaded, dict) else None
    except (OSError, json.JSONDecodeError, UnicodeDecodeError):
        return None


def _list_crash_summaries(crashes_dir: Path) -> list[dict[str, Any]]:
    if not crashes_dir.exists():
        return []

    summaries: list[dict[str, Any]] = []
    for json_path in crashes_dir.glob("*.json"):
        if not json_path.is_file():
            continue
        payload = _read_json_file_safe(json_path) or {}
        try:
            json_stat = json_path.stat()
            json_size = json_stat.st_size
            mtime_iso = (
                datetime.fromtimestamp(json_stat.st_mtime, tz=timezone.utc)
                .isoformat(timespec="milliseconds")
                .replace("+00:00", "Z")
            )
        except OSError:
            json_size = 0
            mtime_iso = _iso_now_ms()

        zip_candidate_name = payload.get("zip_file_name")
        zip_path: Path | None = None
        if isinstance(zip_candidate_name, str) and zip_candidate_name.strip():
            candidate = crashes_dir / Path(zip_candidate_name).name
            if candidate.is_file():
                zip_path = candidate
        if zip_path is None:
            sibling_zip = json_path.with_suffix(".zip")
            if sibling_zip.is_file():
                zip_path = sibling_zip

        zip_size = 0
        if zip_path is not None:
            try:
                zip_size = zip_path.stat().st_size
            except OSError:
                zip_size = 0

        raw_source = str(
            payload.get("source")
            or ("desktop" if "desktop" in json_path.name.lower() else "backend")
        ).strip().lower()
        if raw_source not in SOURCE_LOG_FILES:
            raw_source = "desktop" if "desktop" in json_path.name.lower() else "backend"

        raw_message = str(payload.get("message") or payload.get("reason") or "Unhandled crash")
        raw_stack = payload.get("stack_trace") or payload.get("stack")
        created_at = str(payload.get("created_at") or payload.get("timestamp") or mtime_iso)

        summaries.append(
            {
                "crash_id": str(payload.get("crash_id") or payload.get("id") or json_path.stem),
                "file_name": json_path.name,
                "zip_file_name": zip_path.name if zip_path is not None else None,
                "source": raw_source,
                "severity": str(payload.get("severity") or payload.get("level") or "fatal"),
                "exception_type": (
                    str(payload["exception_type"])
                    if payload.get("exception_type") is not None
                    else (str(payload["reason"]) if payload.get("reason") is not None else None)
                ),
                "message": redact_sensitive_text(raw_message),
                "created_at": created_at,
                "size_bytes": json_size + zip_size,
                "stack_trace": redact_sensitive_text(str(raw_stack)) if raw_stack else None,
            }
        )

    summaries.sort(key=lambda item: (item["created_at"], item["file_name"]), reverse=True)
    return summaries


def get_storage_stats() -> dict[str, Any]:
    """Compute disk usage and file counts across logs, isolated crashes, and bundles."""
    logs_dir, crashes_dir, bundles_dir = ensure_diagnostics_dirs()
    logs_size_bytes, log_files = _directory_bytes_and_files(logs_dir)
    crashes_size_bytes, _ = _directory_bytes_and_files(crashes_dir)
    bundles_size_bytes, _ = _directory_bytes_and_files(bundles_dir)
    crashes = _list_crash_summaries(crashes_dir)

    total_size_bytes = logs_size_bytes + crashes_size_bytes + bundles_size_bytes
    return {
        "logs_dir": str(logs_dir),
        "crashes_dir": str(crashes_dir),
        "bundles_dir": str(bundles_dir),
        "logs_size_bytes": logs_size_bytes,
        "crashes_size_bytes": crashes_size_bytes,
        "bundles_size_bytes": bundles_size_bytes,
        "total_size_bytes": total_size_bytes,
        "total_size_mb": round(total_size_bytes / (1024 * 1024), 2),
        "log_file_count": len(log_files),
        "crash_count": len(crashes),
        "latest_crash_at": crashes[0]["created_at"] if crashes else None,
    }


def get_diagnostics_settings() -> dict[str, Any]:
    """Return persisted diagnostics settings paired with live storage statistics."""
    row = _read_settings_row()
    return {
        **row,
        "storage": get_storage_stats(),
    }


def _truncate_file_tail(path: Path, max_bytes: int) -> None:
    if max_bytes <= 0:
        try:
            path.unlink()
        except PermissionError:
            path.write_bytes(b"")
        except OSError:
            pass
        return

    try:
        raw = path.read_bytes()
    except OSError:
        return

    if len(raw) <= max_bytes:
        return

    tail = raw[-max_bytes:]
    newline_index = tail.find(b"\n")
    if newline_index != -1 and newline_index + 1 < len(tail):
        tail = tail[newline_index + 1 :]
    try:
        path.write_bytes(tail)
    except OSError:
        pass


def _prune_logs_to_bytes(logs_dir: Path, max_bytes: int) -> int:
    if not logs_dir.exists():
        return 0

    candidates: list[tuple[int, float, str, int, Path]] = []
    total_bytes = 0
    for path in logs_dir.rglob("*"):
        if not path.is_file():
            continue
        try:
            stat = path.stat()
        except OSError:
            continue
        is_primary = 1 if path.name in PRIMARY_LOG_FILES else 0
        total_bytes += stat.st_size
        candidates.append((is_primary, stat.st_mtime, path.name, stat.st_size, path))

    if total_bytes <= max_bytes:
        return 0

    # Delete oldest rotated/secondary log files first; preserve active primary tails until necessary.
    candidates.sort(key=lambda item: (item[0], item[1], item[2]))
    removed_count = 0

    for is_primary, _, _, file_size, path in candidates:
        if total_bytes <= max_bytes:
            break
        if is_primary == 1 and file_size > max_bytes:
            _truncate_file_tail(path, max_bytes)
            try:
                new_size = path.stat().st_size if path.exists() else 0
            except OSError:
                new_size = 0
            total_bytes -= max(0, file_size - new_size)
            continue

        try:
            path.unlink()
            total_bytes -= file_size
            removed_count += 1
        except PermissionError:
            try:
                path.write_bytes(b"")
                total_bytes -= file_size
            except OSError:
                pass
        except OSError:
            continue

    return removed_count


def enforce_log_storage_limit(
    *,
    max_size_mb: int | None = None,
    logs_dir: Path | None = None,
) -> int:
    """Enforce the configured byte limit in `<data_dir>/logs/` without touching `crashes/`."""
    target_dir = logs_dir or resolve_logs_dir()
    resolved_max_mb = max_size_mb if max_size_mb is not None else int(_read_settings_row()["max_size_mb"])
    max_bytes = max(1, resolved_max_mb) * 1024 * 1024
    with _LOG_LOCK:
        return _prune_logs_to_bytes(target_dir, max_bytes)


def update_diagnostics_settings(
    *,
    log_level: LogLevel | None = None,
    max_size_mb: int | None = None,
    record_diagnostics: bool | None = None,
    auto_save_crash_logs: bool | None = None,
) -> dict[str, Any]:
    """Update diagnostics configuration in SQLite and enforce storage cap immediately."""
    current = _read_settings_row()
    next_log_level = _normalize_log_level(log_level) if log_level is not None else current["log_level"]
    next_max_size_mb = int(max_size_mb) if max_size_mb is not None else int(current["max_size_mb"])
    next_record_diagnostics = (
        bool(record_diagnostics) if record_diagnostics is not None else bool(current["record_diagnostics"])
    )
    next_auto_save_crash = (
        bool(auto_save_crash_logs)
        if auto_save_crash_logs is not None
        else bool(current["auto_save_crash_logs"])
    )
    updated_at = utc_now()

    with sqlite_db.get_connection() as connection:
        _ensure_diagnostics_table_exists(connection)
        connection.execute(
            """
            UPDATE diagnostics_settings
            SET
                log_level = ?,
                max_size_mb = ?,
                record_diagnostics = ?,
                auto_save_crash_logs = ?,
                updated_at = ?
            WHERE id = 1
            """,
            (
                next_log_level,
                next_max_size_mb,
                1 if next_record_diagnostics else 0,
                1 if next_auto_save_crash else 0,
                updated_at,
            ),
        )
        connection.commit()

    enforce_log_storage_limit(max_size_mb=next_max_size_mb)
    return get_diagnostics_settings()


def _rotate_if_needed(target_path: Path, next_bytes_len: int) -> None:
    if not target_path.exists():
        return
    try:
        current_size = target_path.stat().st_size
    except OSError:
        return
    if current_size <= 0 or current_size + next_bytes_len <= MAX_SINGLE_LOG_FILE_BYTES:
        return

    rotated_name = f"{target_path.stem}.{_stamp_now()}-{uuid4().hex[:6]}{target_path.suffix}"
    rotated_path = target_path.with_name(rotated_name)
    try:
        target_path.replace(rotated_path)
    except OSError:
        pass


def _write_log_line_locked(
    *,
    logs_dir: Path,
    filename: str,
    entry: dict[str, Any],
    max_size_mb: int,
) -> None:
    logs_dir.mkdir(parents=True, exist_ok=True)
    target_path = logs_dir / filename
    serialized = (json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
    _rotate_if_needed(target_path, len(serialized))
    with target_path.open("ab") as handle:
        handle.write(serialized)
    _prune_logs_to_bytes(logs_dir, max(1, max_size_mb) * 1024 * 1024)


def _build_log_entry(
    *,
    source: str,
    level: str,
    category: str | None,
    message: str,
    context: dict[str, Any] | None = None,
    duration_ms: float | None = None,
    stack_trace: str | None = None,
    request_id: str | None = None,
    timestamp: str | None = None,
) -> dict[str, Any]:
    normalized_source = source.strip().lower()
    if normalized_source not in SOURCE_LOG_FILES:
        normalized_source = "backend"
    normalized_level = _normalize_event_level(level)
    normalized_category = (category or "general").strip() or "general"
    clean_message = redact_sensitive_text(str(message).strip() or "-")
    clean_stack = redact_sensitive_text(str(stack_trace)) if stack_trace else None
    clean_context = (
        redact_sensitive_data(context)
        if isinstance(context, dict) and context
        else None
    )
    resolved_request_id = request_id if request_id is not None else get_current_request_id()
    rounded_duration = round(float(duration_ms), 2) if duration_ms is not None else None

    return {
        "id": f"log_{uuid4().hex[:12]}",
        "timestamp": (timestamp or "").strip() or _iso_now_ms(),
        "source": normalized_source,
        "level": normalized_level,
        "category": normalized_category,
        "message": clean_message,
        "context": clean_context,
        "duration_ms": rounded_duration,
        "stack_trace": clean_stack,
        "request_id": resolved_request_id,
    }


def _target_log_filename(source: str, category: str) -> tuple[str, bool]:
    normalized = category.strip().lower()
    is_diagnostic = (
        normalized in DIAGNOSTIC_CATEGORIES
        or normalized == "api.request"
        or normalized.startswith(("perf.", "diagnostics.", "diagnostic.", "latency."))
    )
    if is_diagnostic:
        return "diagnostics.jsonl", True
    return SOURCE_LOG_FILES.get(source, "backend.jsonl"), False


def ingest_log_events(events: list[dict[str, Any]]) -> dict[str, int]:
    """Filter, redact, rotate, and persist incoming structured log events."""
    settings = _read_settings_row()
    logs_dir = resolve_logs_dir()
    configured_level: LogLevel = settings["log_level"]
    record_diagnostics = bool(settings["record_diagnostics"])
    auto_save_crash = bool(settings["auto_save_crash_logs"])
    max_size_mb = int(settings["max_size_mb"])

    accepted = 0
    dropped_by_level = 0
    crash_snapshots_created = 0

    for raw in events:
        source = str(raw.get("source") or "frontend")
        level = _normalize_event_level(str(raw.get("level") or "info"))
        category = str(raw.get("category") or "general")
        message = str(raw.get("message") or "").strip() or "Event"
        context = raw.get("context") if isinstance(raw.get("context"), dict) else None
        stack_trace = str(raw["stack_trace"]) if raw.get("stack_trace") else None
        raw_duration = raw.get("duration_ms")
        duration_ms = float(raw_duration) if raw_duration is not None else None
        request_id = str(raw["request_id"]) if raw.get("request_id") else None
        timestamp = str(raw["timestamp"]) if raw.get("timestamp") else None
        is_crash = bool(raw.get("is_crash", False)) or level == "fatal"

        if is_crash and auto_save_crash:
            snapshot = record_crash_snapshot(
                source=source if source in SOURCE_LOG_FILES else "frontend",
                message=message,
                exception_type=str(raw.get("exception_type") or f"{source.title()}Crash"),
                stack_trace=stack_trace,
                severity=level if level in ("error", "fatal") else "fatal",
                request_id=request_id,
                context={
                    **(context or {}),
                    "category": category,
                    **({"duration_ms": duration_ms} if duration_ms is not None else {}),
                },
            )
            if snapshot is not None:
                crash_snapshots_created += 1

        if not should_record_level(level, configured_level):
            dropped_by_level += 1
            continue

        filename, is_diagnostic = _target_log_filename(source, category)
        if is_diagnostic and not record_diagnostics:
            continue

        entry = _build_log_entry(
            source=source,
            level=level,
            category=category,
            message=message,
            context=context,
            duration_ms=duration_ms,
            stack_trace=stack_trace,
            request_id=request_id,
            timestamp=timestamp,
        )
        with _LOG_LOCK:
            _write_log_line_locked(
                logs_dir=logs_dir,
                filename=filename,
                entry=entry,
                max_size_mb=max_size_mb,
            )
        accepted += 1

    return {
        "accepted": accepted,
        "dropped_by_level": dropped_by_level,
        "crash_snapshots_created": crash_snapshots_created,
    }


def record_backend_log(
    level: EventLevel,
    category: str,
    message: str,
    *,
    context: dict[str, Any] | None = None,
    duration_ms: float | None = None,
    stack_trace: str | None = None,
    request_id: str | None = None,
    force_backend_file: bool = False,
) -> bool:
    """Record a backend operational or diagnostic log entry when permitted by settings."""
    try:
        settings = _read_settings_row()
        if not should_record_level(level, settings["log_level"]):
            return False

        filename, is_diagnostic = _target_log_filename("backend", category)
        if force_backend_file:
            filename = "backend.jsonl"
        elif is_diagnostic and not settings["record_diagnostics"]:
            return False

        entry = _build_log_entry(
            source="backend",
            level=level,
            category=category,
            message=message,
            context=context,
            duration_ms=duration_ms,
            stack_trace=stack_trace,
            request_id=request_id,
        )
        logs_dir = resolve_logs_dir()
        with _LOG_LOCK:
            _write_log_line_locked(
                logs_dir=logs_dir,
                filename=filename,
                entry=entry,
                max_size_mb=int(settings["max_size_mb"]),
            )
        return True
    except Exception:
        return False


def _read_jsonl_entries(logs_dir: Path) -> list[tuple[str, int, dict[str, Any]]]:
    entries: list[tuple[str, int, dict[str, Any]]] = []
    if not logs_dir.exists():
        return entries

    jsonl_files = sorted(
        (path for path in logs_dir.glob("*.jsonl") if path.is_file()),
        key=lambda p: (p.stat().st_mtime if p.exists() else 0.0, p.name),
    )

    seq_counter = 0
    for path in jsonl_files:
        try:
            lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        for line in lines:
            stripped = line.strip()
            if not stripped:
                continue
            try:
                parsed = json.loads(stripped)
            except json.JSONDecodeError:
                continue
            if not isinstance(parsed, dict):
                continue
            seq_counter += 1
            ts = str(parsed.get("timestamp") or "")
            entries.append((ts, seq_counter, parsed))
    return entries


def _read_plain_log_entries(logs_dir: Path) -> list[tuple[str, int, dict[str, Any]]]:
    entries: list[tuple[str, int, dict[str, Any]]] = []
    if not logs_dir.exists():
        return entries

    seq_counter = 0
    for filename, default_source in _DESKTOP_PLAIN_LOGS:
        path = logs_dir / filename
        if not path.is_file():
            continue
        try:
            lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        # Only parse trailing plain lines to keep viewer snappy even on multi-MB runtime logs.
        for idx, raw_line in enumerate(lines[-250:]):
            stripped = raw_line.strip()
            if not stripped:
                continue
            seq_counter += 1
            match = _PLAIN_LOG_LINE_RE.match(stripped)
            if match:
                ts = match.group("ts").strip()
                lvl = _normalize_event_level(match.group("lvl"))
                msg = redact_sensitive_text(match.group("msg").strip() or stripped)
            else:
                ts = ""
                lvl = "info"
                msg = redact_sensitive_text(stripped)

            entries.append(
                (
                    ts,
                    seq_counter,
                    {
                        "id": f"plain_{default_source}_{idx}",
                        "timestamp": ts or _iso_now_ms(),
                        "source": default_source,
                        "level": lvl,
                        "category": filename,
                        "message": msg,
                        "context": None,
                        "duration_ms": None,
                        "stack_trace": None,
                        "request_id": None,
                    },
                )
            )
    return entries


def _read_recent_breadcrumbs(logs_dir: Path, max_items: int = 80) -> list[dict[str, Any]]:
    combined = _read_jsonl_entries(logs_dir)
    combined.sort(key=lambda item: (item[0], item[1]))
    tail = combined[-max_items:]
    return [redact_sensitive_data(item[2]) for item in tail]


def get_diagnostic_log_entries(
    *,
    source: str | None = None,
    level: str | None = None,
    limit: int = 100,
) -> dict[str, Any]:
    """Query recent structured logs (newest first) and isolated crash snapshots."""
    logs_dir, crashes_dir, _ = ensure_diagnostics_dirs()
    normalized_source = (source or "").strip().lower()
    if normalized_source in ("", "all"):
        normalized_source = ""
    normalized_level = (level or "").strip().lower()
    if normalized_level in ("", "all"):
        normalized_level = ""

    allowed_levels: set[str] | None = None
    if normalized_level:
        canonical = _normalize_event_level(normalized_level)
        if canonical == "error":
            allowed_levels = {"error", "fatal"}
        else:
            allowed_levels = {canonical}

    raw_items = _read_jsonl_entries(logs_dir) + _read_plain_log_entries(logs_dir)
    filtered: list[tuple[str, int, dict[str, Any]]] = []
    for ts, seq, entry in raw_items:
        entry_source = str(entry.get("source") or "backend").strip().lower()
        entry_level = _normalize_event_level(str(entry.get("level") or "info"))
        if normalized_source and entry_source != normalized_source:
            continue
        if allowed_levels is not None and entry_level not in allowed_levels:
            continue
        filtered.append((ts, seq, entry))

    filtered.sort(key=lambda item: (item[0], item[1]), reverse=True)
    selected = [
        {
            "id": str(item[2].get("id") or f"log_{idx}"),
            "timestamp": str(item[2].get("timestamp") or ""),
            "source": str(item[2].get("source") or "backend"),
            "level": _normalize_event_level(str(item[2].get("level") or "info")),
            "category": str(item[2].get("category") or "general"),
            "message": redact_sensitive_text(str(item[2].get("message") or "")),
            "context": redact_sensitive_data(item[2].get("context")) if item[2].get("context") is not None else None,
            "duration_ms": item[2].get("duration_ms"),
            "stack_trace": (
                redact_sensitive_text(str(item[2]["stack_trace"]))
                if item[2].get("stack_trace")
                else None
            ),
            "request_id": item[2].get("request_id"),
        }
        for idx, item in enumerate(filtered[:limit])
    ]

    crashes = _list_crash_summaries(crashes_dir)
    return {
        "entries": selected,
        "crashes": crashes,
    }


def _get_bower_version() -> str:
    pyproject_path = Path(__file__).resolve().parents[2] / "pyproject.toml"
    if pyproject_path.is_file():
        try:
            parsed = tomllib.loads(pyproject_path.read_text(encoding="utf-8"))
            project = parsed.get("project")
            if isinstance(project, dict) and isinstance(project.get("version"), str):
                return project["version"].strip()
        except Exception:
            pass
    return "0.2.0"


def _collect_environment_info() -> dict[str, Any]:
    return {
        "bower_version": _get_bower_version(),
        "os": platform.system(),
        "os_release": platform.release(),
        "os_version": platform.version(),
        "machine": platform.machine(),
        "python_version": platform.python_version(),
        "frozen": bool(getattr(sys, "frozen", False)),
        "data_dir": str(sqlite_db.resolve_data_dir()),
        "hostname": platform.node(),
        "pid": os.getpid(),
        "captured_at": _iso_now_ms(),
    }


def _collect_masked_ai_config() -> dict[str, Any]:
    try:
        from app.services.ai_settings import get_ai_settings

        ai_payload = get_ai_settings().data.model_dump()
        return redact_sensitive_data(ai_payload)
    except Exception as exc:
        return {"error": redact_sensitive_text(str(exc))}


def _collect_db_summary() -> dict[str, Any]:
    db_path = sqlite_db.resolve_database_path()
    db_exists = db_path.is_file()
    db_size = db_path.stat().st_size if db_exists else 0

    counts = {
        "inspirations_total": 0,
        "inspirations_active": 0,
        "inspirations_archived": 0,
        "inspirations_analyzed": 0,
        "inspirations_failed": 0,
        "boards": 0,
    }
    quick_check = "missing"
    diagnostics_cfg: dict[str, Any] = {}

    if db_exists:
        try:
            with sqlite_db.get_connection() as connection:
                check_rows = connection.execute("PRAGMA quick_check").fetchall()
                quick_check = ", ".join(str(row[0]) for row in check_rows) if check_rows else "ok"
                counts["boards"] = int(connection.execute("SELECT COUNT(*) FROM boards").fetchone()[0])
                counts["inspirations_total"] = int(
                    connection.execute("SELECT COUNT(*) FROM inspirations").fetchone()[0]
                )
                counts["inspirations_active"] = int(
                    connection.execute(
                        "SELECT COUNT(*) FROM inspirations WHERE status = 'active'"
                    ).fetchone()[0]
                )
                counts["inspirations_archived"] = int(
                    connection.execute(
                        "SELECT COUNT(*) FROM inspirations WHERE status = 'archived'"
                    ).fetchone()[0]
                )
                counts["inspirations_analyzed"] = int(
                    connection.execute(
                        "SELECT COUNT(*) FROM inspirations WHERE analysis_status = 'completed'"
                    ).fetchone()[0]
                )
                counts["inspirations_failed"] = int(
                    connection.execute(
                        "SELECT COUNT(*) FROM inspirations WHERE analysis_status = 'failed'"
                    ).fetchone()[0]
                )
            diagnostics_cfg = _read_settings_row()
        except Exception as exc:
            quick_check = f"error: {redact_sensitive_text(str(exc))}"

    return {
        "sqlite_summary": {
            "database_path": str(db_path),
            "database_exists": db_exists,
            "database_size_bytes": db_size,
            "quick_check": quick_check,
            "counts": counts,
        },
        "ai_config": _collect_masked_ai_config(),
        "diagnostics_settings": diagnostics_cfg,
    }


def record_crash_snapshot(
    *,
    source: str = "backend",
    message: str = "Unhandled application error",
    exception: BaseException | None = None,
    exception_type: str | None = None,
    stack_trace: str | None = None,
    severity: str = "fatal",
    request_id: str | None = None,
    context: dict[str, Any] | None = None,
    force: bool = False,
) -> dict[str, Any] | None:
    """Create paired `.json` and `.zip` crash artifacts in `<data_dir>/crashes/`."""
    settings = _read_settings_row()
    if not force and not settings["auto_save_crash_logs"]:
        return None

    logs_dir, crashes_dir, _ = ensure_diagnostics_dirs()
    normalized_source = source.strip().lower()
    if normalized_source not in SOURCE_LOG_FILES:
        normalized_source = "backend"

    resolved_stack = stack_trace
    if not resolved_stack and exception is not None:
        resolved_stack = "".join(
            traceback.format_exception(type(exception), exception, exception.__traceback__)
        )

    resolved_exc_type = exception_type
    if not resolved_exc_type and exception is not None:
        resolved_exc_type = type(exception).__name__

    crash_id = f"crash_{uuid4().hex[:12]}"
    created_at = _iso_now_ms()
    basename = f"crash-{normalized_source}-{_stamp_now()}-{crash_id[-6:]}"
    json_path = crashes_dir / f"{basename}.json"
    zip_path = crashes_dir / f"{basename}.zip"

    environment = _collect_environment_info()
    db_summary = _collect_db_summary()
    breadcrumbs = _read_recent_breadcrumbs(logs_dir, max_items=80)

    snapshot_payload: dict[str, Any] = {
        "crash_id": crash_id,
        "created_at": created_at,
        "source": normalized_source,
        "severity": _normalize_event_level(severity),
        "exception_type": resolved_exc_type or "CrashEvent",
        "message": redact_sensitive_text(message),
        "stack_trace": redact_sensitive_text(resolved_stack) if resolved_stack else None,
        "request_id": request_id if request_id is not None else get_current_request_id(),
        "context": redact_sensitive_data(context) if context else None,
        "file_name": json_path.name,
        "zip_file_name": zip_path.name,
        "environment": environment,
        "ai_config": db_summary["ai_config"],
        "sqlite_summary": db_summary["sqlite_summary"],
        "breadcrumbs": breadcrumbs,
    }

    json_bytes = json.dumps(snapshot_payload, ensure_ascii=False, indent=2).encode("utf-8")
    json_path.write_bytes(json_bytes)

    breadcrumbs_jsonl = "\n".join(
        json.dumps(item, ensure_ascii=False, separators=(",", ":"))
        for item in breadcrumbs
    )
    with ZipFile(zip_path, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr(json_path.name, json_bytes)
        archive.writestr(
            "environment.json",
            json.dumps(environment, ensure_ascii=False, indent=2).encode("utf-8"),
        )
        archive.writestr(
            "db_summary.json",
            json.dumps(db_summary, ensure_ascii=False, indent=2).encode("utf-8"),
        )
        archive.writestr(
            "breadcrumbs.jsonl",
            (breadcrumbs_jsonl + ("\n" if breadcrumbs_jsonl else "")).encode("utf-8"),
        )

    return {
        "crash_id": crash_id,
        "file_name": json_path.name,
        "zip_file_name": zip_path.name,
        "crashes_dir": str(crashes_dir),
    }


def _tail_redacted_lines(path: Path, max_lines: int = 150) -> bytes:
    lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    selected = lines[-max_lines:]
    redacted_lines = [redact_sensitive_text(line) for line in selected]
    if not redacted_lines:
        return b""
    return ("\n".join(redacted_lines) + "\n").encode("utf-8")


def _prune_old_bundles(bundles_dir: Path, keep_latest: int = MAX_SAVED_BUNDLES) -> None:
    if not bundles_dir.exists():
        return
    zips = sorted(
        (path for path in bundles_dir.glob("*.zip") if path.is_file()),
        key=lambda p: p.stat().st_mtime if p.exists() else 0.0,
    )
    excess = len(zips) - keep_latest
    for old_zip in zips[: max(0, excess)]:
        try:
            old_zip.unlink()
        except OSError:
            pass


def build_diagnostic_bundle_zip(bundle_type: BundleType = "full") -> tuple[str, bytes]:
    """Package diagnostic logs, environment metadata, and/or crashes into a ZIP archive."""
    logs_dir, crashes_dir, bundles_dir = ensure_diagnostics_dirs()
    stamp = _stamp_now()
    if bundle_type == "crash":
        filename = f"bower-crash-report-{stamp}.zip"
    else:
        filename = f"bower-diagnostic-bundle-{stamp}.zip"

    environment = _collect_environment_info()
    db_summary = _collect_db_summary()
    written_files: list[str] = []

    buffer = io.BytesIO()
    with ZipFile(buffer, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr(
            "environment.json",
            json.dumps(environment, ensure_ascii=False, indent=2).encode("utf-8"),
        )
        written_files.append("environment.json")

        if bundle_type in ("normal", "full"):
            archive.writestr(
                "db_summary.json",
                json.dumps(db_summary, ensure_ascii=False, indent=2).encode("utf-8"),
            )
            written_files.append("db_summary.json")

            for file_path in sorted(logs_dir.rglob("*")):
                if not file_path.is_file():
                    continue
                arcname = f"logs/{file_path.relative_to(logs_dir).as_posix()}"
                if file_path.suffix.lower() == ".log":
                    raw_text = file_path.read_text(encoding="utf-8", errors="replace")
                    archive.writestr(arcname, redact_sensitive_text(raw_text).encode("utf-8"))
                else:
                    archive.write(file_path, arcname=arcname)
                written_files.append(arcname)

            if bundle_type == "full":
                for crash_path in sorted(crashes_dir.rglob("*")):
                    if not crash_path.is_file():
                        continue
                    arcname = f"crashes/{crash_path.relative_to(crashes_dir).as_posix()}"
                    archive.write(crash_path, arcname=arcname)
                    written_files.append(arcname)
        else:
            for crash_path in sorted(crashes_dir.rglob("*")):
                if not crash_path.is_file():
                    continue
                arcname = f"crashes/{crash_path.relative_to(crashes_dir).as_posix()}"
                archive.write(crash_path, arcname=arcname)
                written_files.append(arcname)

            for tail_filename in ("backend.jsonl", "frontend.jsonl", "desktop-main.log"):
                source_path = logs_dir / tail_filename
                if source_path.is_file():
                    arcname = f"logs/{tail_filename}"
                    archive.writestr(arcname, _tail_redacted_lines(source_path, max_lines=150))
                    written_files.append(arcname)

        manifest = {
            "bundle_type": bundle_type,
            "generated_at": _iso_now_ms(),
            "bower_version": environment["bower_version"],
            "files": written_files + ["manifest.json"],
        }
        archive.writestr(
            "manifest.json",
            json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"),
        )

    payload = buffer.getvalue()
    try:
        (bundles_dir / filename).write_bytes(payload)
        _prune_old_bundles(bundles_dir)
    except OSError:
        pass
    return filename, payload


def _should_skip_os_launch() -> bool:
    if os.environ.get("PYTEST_CURRENT_TEST"):
        return True
    if "pytest" in sys.modules:
        return True
    headless = os.environ.get("BOWER_HEADLESS", "").strip().lower()
    return headless in {"1", "true", "yes"}


def _reveal_directory(directory: Path) -> bool:
    if _should_skip_os_launch():
        return False
    try:
        if sys.platform == "win32":
            os.startfile(str(directory))  # type: ignore[attr-defined]
            return True
        if sys.platform == "darwin":
            subprocess.Popen(
                ["open", str(directory)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
            return True
        subprocess.Popen(
            ["xdg-open", str(directory)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        return True
    except OSError:
        return False


def open_diagnostics_folder(target: FolderTarget) -> dict[str, Any]:
    """Ensure the requested diagnostics directory exists and reveal it when interactive."""
    logs_dir, crashes_dir, bundles_dir = ensure_diagnostics_dirs()
    mapping: dict[FolderTarget, Path] = {
        "logs": logs_dir,
        "crashes": crashes_dir,
        "bundles": bundles_dir,
    }
    target_dir = mapping[target]
    target_dir.mkdir(parents=True, exist_ok=True)
    opened = _reveal_directory(target_dir)
    return {
        "target": target,
        "path": str(target_dir),
        "opened": opened,
    }


def _clear_directory_contents(directory: Path) -> None:
    if not directory.exists():
        directory.mkdir(parents=True, exist_ok=True)
        return
    for entry in list(directory.iterdir()):
        try:
            if entry.is_dir():
                shutil.rmtree(entry, ignore_errors=True)
            else:
                entry.unlink()
        except PermissionError:
            try:
                entry.write_bytes(b"")
            except OSError:
                pass
        except OSError:
            pass


def clear_diagnostic_logs(target: ClearTarget = "logs") -> dict[str, Any]:
    """Clear logs, isolated crashes, or all diagnostics artifacts and return updated settings."""
    logs_dir, crashes_dir, bundles_dir = ensure_diagnostics_dirs()
    with _LOG_LOCK:
        if target in ("logs", "all"):
            _clear_directory_contents(logs_dir)
        if target in ("crashes", "all"):
            _clear_directory_contents(crashes_dir)
        if target == "all":
            _clear_directory_contents(bundles_dir)
    return get_diagnostics_settings()
