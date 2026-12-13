import io
import json
import sqlite3
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient

from app.api.routes import image_analysis as image_analysis_route
from app.db import sqlite
from app.main import app
from app.services import diagnostics as diagnostics_service
from app.services import image_analysis
from app.services import inspirations as inspiration_service
from app.storage import local_files

PNG_BYTES = b"\x89PNG\r\n\x1a\nminimal-png-payload"


@pytest.fixture()
def isolated_client(monkeypatch):
    monkeypatch.delenv("BOWER_DATA_DIR", raising=False)
    monkeypatch.setenv("BOWER_HEADLESS", "1")
    with TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir_name:
        temp_dir = Path(temp_dir_name)
        data_dir = temp_dir / "data"
        store_dir = data_dir / "store"

        monkeypatch.setattr(sqlite, "DATA_DIR", data_dir)
        monkeypatch.setattr(sqlite, "DATABASE_PATH", data_dir / "meta.db")
        monkeypatch.setattr(local_files, "STORE_DIR", store_dir)
        monkeypatch.setattr(inspiration_service, "STORE_DIR", store_dir)

        with TestClient(app) as client:
            yield client, data_dir


def test_diagnostics_settings_defaults_update_and_validation(isolated_client):
    client, data_dir = isolated_client

    res = client.get("/api/v1/system/logs/settings")
    assert res.status_code == 200
    assert "X-Request-Id" in res.headers

    data = res.json()["data"]
    assert data["log_level"] == "info"
    assert data["max_size_mb"] == 1024
    assert data["record_diagnostics"] is True
    assert data["auto_save_crash_logs"] is True
    assert data["storage"]["logs_dir"] == str(data_dir / "logs")
    assert data["storage"]["crashes_dir"] == str(data_dir / "crashes")
    assert data["storage"]["bundles_dir"] == str(data_dir / "diagnostics-bundles")
    assert data["storage"]["crash_count"] == 0
    assert data["storage"]["latest_crash_at"] is None

    update_res = client.put(
        "/api/v1/system/logs/settings",
        json={
            "log_level": "debug",
            "max_size_mb": 512,
            "record_diagnostics": False,
            "auto_save_crash_logs": False,
        },
    )
    assert update_res.status_code == 200
    updated = update_res.json()["data"]
    assert updated["log_level"] == "debug"
    assert updated["max_size_mb"] == 512
    assert updated["record_diagnostics"] is False
    assert updated["auto_save_crash_logs"] is False

    # Verify persisted in SQLite across requests
    with sqlite3.connect(sqlite.resolve_database_path()) as conn:
        row = conn.execute(
            "SELECT log_level, max_size_mb, record_diagnostics, auto_save_crash_logs FROM diagnostics_settings WHERE id = 1"
        ).fetchone()
    assert row == ("debug", 512, 0, 0)

    # Validation checks: max_size_mb out of [10, 20480] or invalid level
    low_res = client.put("/api/v1/system/logs/settings", json={"max_size_mb": 5})
    assert low_res.status_code == 422
    assert low_res.json()["error"]["code"] == "INVALID_REQUEST"

    high_res = client.put("/api/v1/system/logs/settings", json={"max_size_mb": 20481})
    assert high_res.status_code == 422
    assert high_res.json()["error"]["code"] == "INVALID_REQUEST"

    lvl_res = client.put("/api/v1/system/logs/settings", json={"log_level": "verbose"})
    assert lvl_res.status_code == 422
    assert lvl_res.json()["error"]["code"] == "INVALID_REQUEST"


def test_ingest_level_filtering_diagnostics_toggle_and_secret_redaction(isolated_client):
    client, data_dir = isolated_client

    # Restrict level to warn and disable diagnostics recording
    assert (
        client.put(
            "/api/v1/system/logs/settings",
            json={"log_level": "warn", "record_diagnostics": False},
        ).status_code
        == 200
    )

    ingest_res = client.post(
        "/api/v1/system/logs/ingest",
        json={
            "events": [
                {"source": "frontend", "level": "trace", "message": "trace skipped"},
                {"source": "frontend", "level": "debug", "message": "debug skipped"},
                {"source": "frontend", "level": "info", "message": "info skipped"},
                {
                    "source": "frontend",
                    "level": "warn",
                    "category": "diagnostics",
                    "message": "slow frame dropped because record_diagnostics is false",
                    "duration_ms": 140.5,
                },
                {
                    "source": "frontend",
                    "level": "error",
                    "category": "ui",
                    "message": "Request failed with Authorization: Bearer top_secret_jwt_123 and Bearer standalone_token_456 and sk-proj-supersecretkey999",
                    "context": {
                        "api_key": "raw-api-key-value",
                        "jwt_secret": "raw-jwt-secret-value",
                        "password": "hunter2-password",
                        "has_api_key": True,
                        "api_key_mask": "****9999",
                        "note": "api_key=inline_secret_abc",
                    },
                    "stack_trace": "Error at auth: sk-ant-secret1234567890\n  password=mysecretpass",
                },
                {
                    "source": "extension",
                    "level": "fatal",
                    "category": "clip",
                    "message": "Clip failed critically",
                    "is_crash": True,
                },
            ]
        },
    )
    assert ingest_res.status_code == 200
    ingest_data = ingest_res.json()["data"]
    assert ingest_data["accepted"] == 2  # frontend error + extension fatal
    assert ingest_data["dropped_by_level"] == 3  # trace, debug, info
    assert ingest_data["crash_snapshots_created"] == 1

    # diagnostics.jsonl must not exist when record_diagnostics=False
    assert not (data_dir / "logs" / "diagnostics.jsonl").exists()
    assert (data_dir / "logs" / "frontend.jsonl").is_file()
    assert (data_dir / "logs" / "extension.jsonl").is_file()

    # Check entries endpoint + filter + redaction
    entries_res = client.get("/api/v1/system/logs/entries?source=frontend&level=error&limit=50")
    assert entries_res.status_code == 200
    entries = entries_res.json()["data"]["entries"]
    assert len(entries) == 1
    entry = entries[0]
    assert "top_secret_jwt_123" not in entry["message"]
    assert "standalone_token_456" not in entry["message"]
    assert "sk-proj-supersecretkey999" not in entry["message"]
    assert "Authorization: [REDACTED]" in entry["message"]
    assert "Bearer [REDACTED]" in entry["message"]
    assert "sk-[REDACTED]" in entry["message"]
    assert entry["context"]["api_key"] == "[REDACTED]"
    assert entry["context"]["jwt_secret"] == "[REDACTED]"
    assert entry["context"]["password"] == "[REDACTED]"
    assert entry["context"]["has_api_key"] is True
    assert entry["context"]["api_key_mask"] == "****9999"
    assert "inline_secret_abc" not in entry["context"]["note"]
    assert "sk-ant-secret1234567890" not in entry["stack_trace"]
    assert "mysecretpass" not in entry["stack_trace"]

    # Enable record_diagnostics and verify diagnostics.jsonl records diagnostic event
    assert client.put("/api/v1/system/logs/settings", json={"record_diagnostics": True, "log_level": "info"}).status_code == 200
    diag_res = client.post(
        "/api/v1/system/logs/ingest",
        json={
            "events": [
                {
                    "source": "frontend",
                    "level": "info",
                    "category": "performance",
                    "message": "Long task observed",
                    "duration_ms": 88.2,
                },
                {
                    "source": "frontend",
                    "level": "warn",
                    "category": "perf.longtask",
                    "message": "Main thread blocked",
                    "duration_ms": 310.0,
                },
                {
                    "source": "frontend",
                    "level": "info",
                    "category": "api.request",
                    "message": "GET /inspirations -> 200",
                    "duration_ms": 14.2,
                },
            ]
        },
    )
    assert diag_res.status_code == 200
    assert diag_res.json()["data"]["accepted"] == 3
    diag_file = data_dir / "logs" / "diagnostics.jsonl"
    assert diag_file.is_file()
    diag_text = diag_file.read_text(encoding="utf-8")
    assert "perf.longtask" in diag_text
    assert "api.request" in diag_text

    # Off level blocks log writes while auto_save_crash_logs still protects crashes
    assert client.put("/api/v1/system/logs/settings", json={"log_level": "off"}).status_code == 200
    off_res = client.post(
        "/api/v1/system/logs/ingest",
        json={
            "events": [
                {"source": "frontend", "level": "error", "message": "ignored normal log"},
                {"source": "frontend", "level": "fatal", "message": "fatal crash while off", "is_crash": True},
            ]
        },
    )
    assert off_res.status_code == 200
    assert off_res.json()["data"]["accepted"] == 0
    assert off_res.json()["data"]["dropped_by_level"] == 2
    assert off_res.json()["data"]["crash_snapshots_created"] == 1


def test_log_rotation_and_storage_limit_pruning_preserve_crashes(isolated_client, monkeypatch):
    client, data_dir = isolated_client
    monkeypatch.setattr(diagnostics_service, "MAX_SINGLE_LOG_FILE_BYTES", 512)

    assert client.put("/api/v1/system/logs/settings", json={"log_level": "trace"}).status_code == 200

    # Create a crash first to guarantee pruning never deletes crashes/
    crash_res = client.post("/api/v1/system/logs/crash-test", json={"message": "Keep isolated crash"})
    assert crash_res.status_code == 200
    crash_file = data_dir / "crashes" / crash_res.json()["data"]["file_name"]
    assert crash_file.is_file()

    # Ingest enough events to trigger multiple rotations at 512 bytes
    events = [
        {
            "source": "frontend",
            "level": "info",
            "category": "ui",
            "message": f"Event payload #{idx} " + ("x" * 120),
        }
        for idx in range(25)
    ]
    assert client.post("/api/v1/system/logs/ingest", json={"events": events}).status_code == 200

    logs_dir = data_dir / "logs"
    rotated_files = sorted(logs_dir.glob("frontend.*.jsonl"))
    assert len(rotated_files) >= 3
    assert (logs_dir / "frontend.jsonl").is_file()

    # Prune logs down to 1200 bytes directly via internal helper and verify oldest files vanish first
    oldest_name = rotated_files[0].name
    removed = diagnostics_service._prune_logs_to_bytes(logs_dir, 1200)
    assert removed >= 1
    total_after = sum(p.stat().st_size for p in logs_dir.rglob("*") if p.is_file())
    assert total_after <= 1200
    assert not (logs_dir / oldest_name).exists()
    assert crash_file.is_file()

    # Also test 10 MB enforcement via enforce_log_storage_limit & PUT /settings
    big_old = logs_dir / "backend.20200101-000000-old001.jsonl"
    big_old.write_bytes(b"a" * (6 * 1024 * 1024))
    big_mid = logs_dir / "backend.20210101-000000-mid002.jsonl"
    big_mid.write_bytes(b"b" * (6 * 1024 * 1024))
    assert (big_old.stat().st_size + big_mid.stat().st_size) > 10 * 1024 * 1024

    cap_res = client.put("/api/v1/system/logs/settings", json={"max_size_mb": 10})
    assert cap_res.status_code == 200
    assert not big_old.exists()
    assert cap_res.json()["data"]["storage"]["logs_size_bytes"] <= 10 * 1024 * 1024
    assert crash_file.is_file()


def test_crash_test_breadcrumbs_masked_ai_and_unhandled_middleware(isolated_client):
    client, data_dir = isolated_client

    # Configure dummy AI provider key so we can assert crash snapshot only contains masked key
    ai_put = client.put(
        "/api/v1/settings/ai",
        json={
            "provider": "openai",
            "model_id": "gpt-4.1-mini",
            "api_key": "sk-live-very-secret-test-key-9876",
        },
    )
    assert ai_put.status_code == 200

    # Generate > 80 log breadcrumbs to check 80-item cap
    assert client.put("/api/v1/system/logs/settings", json={"log_level": "info"}).status_code == 200
    events = [
        {"source": "backend", "level": "info", "category": "audit", "message": f"crumb-{idx:03d}"}
        for idx in range(95)
    ]
    assert client.post("/api/v1/system/logs/ingest", json={"events": events}).status_code == 200

    crash_res = client.post(
        "/api/v1/system/logs/crash-test",
        json={"source": "backend", "message": "Simulated boom with sk-secret-leak-123456"},
    )
    assert crash_res.status_code == 200
    crash_data = crash_res.json()["data"]
    json_path = data_dir / "crashes" / crash_data["file_name"]
    zip_path = data_dir / "crashes" / crash_data["zip_file_name"]
    assert json_path.is_file()
    assert zip_path.is_file()

    snapshot = json.loads(json_path.read_text(encoding="utf-8"))
    assert snapshot["crash_id"] == crash_data["crash_id"]
    assert "sk-secret-leak-123456" not in snapshot["message"]
    assert "sk-live-very-secret-test-key-9876" not in json.dumps(snapshot)
    assert snapshot["ai_config"]["has_api_key"] is True
    assert snapshot["ai_config"]["api_key_mask"].endswith("9876")
    assert snapshot["sqlite_summary"]["quick_check"] == "ok"
    assert "counts" in snapshot["sqlite_summary"]
    assert snapshot["environment"]["python_version"]
    assert len(snapshot["breadcrumbs"]) == 80
    assert snapshot["breadcrumbs"][-1]["message"].startswith("Triggered diagnostic crash snapshot test") or any(
        "crumb-094" in b["message"] for b in snapshot["breadcrumbs"]
    )

    with ZipFile(zip_path, "r") as zf:
        names = set(zf.namelist())
        assert crash_data["file_name"] in names
        assert "environment.json" in names
        assert "db_summary.json" in names
        assert "breadcrumbs.jsonl" in names

    # Test unhandled exception middleware + X-Request-Id + auto_save_crash_logs toggle
    @app.get("/api/v1/_test_unhandled_boom")
    def _boom_route():
        raise RuntimeError("boom Authorization: Bearer leaked_token_xyz")

    try:
        boom_res = client.get("/api/v1/_test_unhandled_boom", headers={"X-Request-Id": "req-crash-42"})
        assert boom_res.status_code == 500
        assert boom_res.headers["X-Request-Id"] == "req-crash-42"
        assert boom_res.json() == {
            "error": {
                "code": "INTERNAL_SERVER_ERROR",
                "message": "Internal server error",
                "request_id": "req-crash-42",
            }
        }
        entries_after = client.get("/api/v1/system/logs/entries").json()["data"]
        assert len(entries_after["crashes"]) == 2
        latest = entries_after["crashes"][0]
        assert "leaked_token_xyz" not in latest["message"]

        # Disable auto_save_crash_logs and verify no 3rd automatic crash snapshot is saved
        assert client.put("/api/v1/system/logs/settings", json={"auto_save_crash_logs": False}).status_code == 200
        boom_res2 = client.get("/api/v1/_test_unhandled_boom")
        assert boom_res2.status_code == 500
        assert len(client.get("/api/v1/system/logs/entries").json()["data"]["crashes"]) == 2
    finally:
        app.router.routes[:] = [
            route for route in app.router.routes if getattr(route, "path", None) != "/api/v1/_test_unhandled_boom"
        ]


def test_export_bundles_open_folder_and_clear_targets(isolated_client):
    client, data_dir = isolated_client

    # Populate backend, frontend, diagnostics, desktop-main.log, and 1 crash
    assert client.put("/api/v1/system/logs/settings", json={"log_level": "info", "record_diagnostics": True}).status_code == 200
    backend_events = [
        {"source": "backend", "level": "info", "category": "audit", "message": f"backend-line-{idx}"}
        for idx in range(210)
    ]
    frontend_events = [
        {"source": "frontend", "level": "warn", "category": "ui", "message": f"frontend-line-{idx}"}
        for idx in range(180)
    ]
    diag_events = [
        {"source": "frontend", "level": "info", "category": "diagnostics", "message": f"diag-line-{idx}", "duration_ms": 12.5}
        for idx in range(10)
    ]
    assert client.post("/api/v1/system/logs/ingest", json={"events": backend_events + frontend_events + diag_events}).status_code == 200

    desktop_log = data_dir / "logs" / "desktop-main.log"
    desktop_lines = [f"[2026-11-16T06:00:{idx % 60:02d}.000Z] [INFO] desktop-line-{idx}" for idx in range(190)]
    desktop_log.write_text("\n".join(desktop_lines) + "\n", encoding="utf-8")

    # Verify entries supports ?source=desktop from desktop-main.log
    desktop_entries = client.get("/api/v1/system/logs/entries?source=desktop&limit=20")
    assert desktop_entries.status_code == 200
    assert len(desktop_entries.json()["data"]["entries"]) == 20

    crash_res = client.post("/api/v1/system/logs/crash-test", json={"message": "Export test crash"})
    assert crash_res.status_code == 200

    # 1. normal bundle: has logs + environment + db_summary, NO crashes
    normal_res = client.get("/api/v1/system/logs/export?bundle_type=normal")
    assert normal_res.status_code == 200
    assert normal_res.headers["content-type"] == "application/zip"
    assert "bower-diagnostic-bundle-" in normal_res.headers["content-disposition"]
    with ZipFile(io.BytesIO(normal_res.content), "r") as zf:
        names = set(zf.namelist())
        assert "environment.json" in names
        assert "db_summary.json" in names
        assert "manifest.json" in names
        assert "logs/backend.jsonl" in names
        assert "logs/diagnostics.jsonl" in names
        assert not any(name.startswith("crashes/") for name in names)

    # 2. full bundle: includes logs AND crashes
    full_res = client.get("/api/v1/system/logs/export?bundle_type=full")
    assert full_res.status_code == 200
    assert "bower-diagnostic-bundle-" in full_res.headers["content-disposition"]
    with ZipFile(io.BytesIO(full_res.content), "r") as zf:
        names = set(zf.namelist())
        assert "logs/backend.jsonl" in names
        assert any(name.startswith("crashes/") for name in names)

    # 3. crash bundle: bower-crash-report-*.zip, includes crashes + env + max 150-line tails
    crash_bundle_res = client.get("/api/v1/system/logs/export?bundle_type=crash")
    assert crash_bundle_res.status_code == 200
    assert "bower-crash-report-" in crash_bundle_res.headers["content-disposition"]
    with ZipFile(io.BytesIO(crash_bundle_res.content), "r") as zf:
        names = set(zf.namelist())
        assert "environment.json" in names
        assert "manifest.json" in names
        assert any(name.startswith("crashes/") for name in names)
        for tailed in ("logs/backend.jsonl", "logs/frontend.jsonl", "logs/desktop-main.log"):
            assert tailed in names
            tail_lines = zf.read(tailed).decode("utf-8").splitlines()
            assert len(tail_lines) == 150
        assert "logs/diagnostics.jsonl" not in names

    # 4. open-folder stays pytest/headless safe (opened=False)
    for target, expected_dir in [
        ("logs", data_dir / "logs"),
        ("crashes", data_dir / "crashes"),
        ("bundles", data_dir / "diagnostics-bundles"),
    ]:
        open_res = client.post("/api/v1/system/logs/open-folder", json={"target": target})
        assert open_res.status_code == 200
        open_data = open_res.json()["data"]
        assert open_data == {"target": target, "path": str(expected_dir), "opened": False}
        assert expected_dir.is_dir()

    # 5. clear?target=logs keeps crashes isolated
    clear_logs_res = client.delete("/api/v1/system/logs/clear?target=logs")
    assert clear_logs_res.status_code == 200
    assert clear_logs_res.json()["data"]["storage"]["logs_size_bytes"] == 0
    assert clear_logs_res.json()["data"]["storage"]["crash_count"] == 1

    # 6. clear?target=crashes removes crashes only
    clear_crashes_res = client.delete("/api/v1/system/logs/clear?target=crashes")
    assert clear_crashes_res.status_code == 200
    assert clear_crashes_res.json()["data"]["storage"]["crash_count"] == 0

    # 7. clear?target=all zeroes logs + crashes + bundles
    assert client.post("/api/v1/system/logs/crash-test").status_code == 200
    clear_all_res = client.delete("/api/v1/system/logs/clear?target=all")
    assert clear_all_res.status_code == 200
    assert clear_all_res.json()["data"]["storage"]["total_size_bytes"] == 0


def test_upload_and_ai_analysis_instrumentation(isolated_client, monkeypatch):
    client, _ = isolated_client

    upload_res = client.post(
        "/api/v1/inspirations",
        files={"file": ("panel.png", PNG_BYTES, "image/png")},
        data={"title": "Glass UI"},
    )
    assert upload_res.status_code == 201
    inspiration_id = upload_res.json()["data"]["id"]

    # Configure AI key and mock _analyze_with_openai error echoing secret to check redaction + logging
    assert (
        client.put(
            "/api/v1/settings/ai",
            json={"provider": "openai", "model_id": "gpt-4.1-mini", "api_key": "sk-test-ai-key-4321"},
        ).status_code
        == 200
    )
    monkeypatch.setattr(image_analysis_route, "analyze_image", image_analysis.analyze_image)

    with patch(
        "app.services.image_analysis._analyze_with_openai",
        side_effect=image_analysis._error(502, "AI_ANALYSIS_FAILED", "Invalid key sk-test-ai-key-4321"),
    ):
        fail_res = client.post(f"/api/v1/inspirations/{inspiration_id}/analyze")
        assert fail_res.status_code == 502

    entries = client.get("/api/v1/system/logs/entries?source=backend&limit=50").json()["data"]["entries"]
    categories = {entry["category"] for entry in entries}
    assert "upload" in categories
    assert "ai_analysis" in categories

    upload_entry = next(entry for entry in entries if entry["category"] == "upload")
    assert upload_entry["context"]["mime_type"] == "image/png"
    assert upload_entry["context"]["file_size_bytes"] == len(PNG_BYTES)
    assert upload_entry["context"]["storage_key"].startswith("store/")

    ai_entry = next(entry for entry in entries if entry["category"] == "ai_analysis")
    assert ai_entry["level"] == "error"
    assert ai_entry["context"]["provider"] == "openai"
    assert ai_entry["context"]["model_id"] == "gpt-4.1-mini"
    assert "sk-test-ai-key-4321" not in json.dumps(ai_entry)
