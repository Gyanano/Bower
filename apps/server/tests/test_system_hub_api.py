from __future__ import annotations

import io
import json
import re
import sqlite3
import struct
import zipfile
import zlib
from pathlib import Path
from tempfile import TemporaryDirectory

import pytest
from fastapi.testclient import TestClient

from app.api.routes import system_hub as system_hub_route
from app.db import sqlite
from app.main import app
from app.services import inspirations as inspiration_service
from app.storage import local_files

PNG_BYTES = b"\x89PNG\r\n\x1a\nminimal-png-payload"
HEX_COLOR_RE = re.compile(r"^#[0-9A-F]{6}$")


@pytest.fixture()
def isolated_env(monkeypatch):
    monkeypatch.delenv("BOWER_DATA_DIR", raising=False)
    monkeypatch.delenv("BOWER_EXTENSION_SOURCE_DIR", raising=False)
    with TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir_name:
        temp_dir = Path(temp_dir_name)
        data_dir = temp_dir / "data"
        store_dir = data_dir / "store"

        monkeypatch.setattr(sqlite, "DATA_DIR", data_dir)
        monkeypatch.setattr(sqlite, "DATABASE_PATH", data_dir / "meta.db")
        monkeypatch.setattr(local_files, "STORE_DIR", store_dir)
        monkeypatch.setattr(inspiration_service, "STORE_DIR", store_dir)

        with TestClient(app) as test_client:
            yield test_client, temp_dir, data_dir, store_dir


def _parse_png_dimensions(payload: bytes) -> tuple[int, int]:
    assert payload.startswith(b"\x89PNG\r\n\x1a\n")
    length, chunk_type = struct.unpack(">I4s", payload[8:16])
    assert chunk_type == b"IHDR"
    assert length == 13
    width, height = struct.unpack(">II", payload[16:24])
    return width, height


def _verify_png_decodable(payload: bytes) -> None:
    pos = 8
    idat_parts: list[bytes] = []
    seen_iend = False
    while pos < len(payload):
        length, chunk_type = struct.unpack(">I4s", payload[pos : pos + 8])
        chunk_data = payload[pos + 8 : pos + 8 + length]
        expected_crc = struct.unpack(">I", payload[pos + 8 + length : pos + 12 + length])[0]
        actual_crc = zlib.crc32(chunk_type + chunk_data) & 0xFFFFFFFF
        assert actual_crc == expected_crc
        if chunk_type == b"IDAT":
            idat_parts.append(chunk_data)
        elif chunk_type == b"IEND":
            seen_iend = True
        pos += 12 + length

    assert seen_iend is True
    assert len(idat_parts) >= 1
    decompressed = zlib.decompress(b"".join(idat_parts))
    width, height = _parse_png_dimensions(payload)
    assert len(decompressed) == height * (width * 3 + 1)


def test_cors_allows_dynamic_local_ports_and_rejects_external_origins(isolated_env):
    client, _, _, _ = isolated_env

    for origin in (
        "http://localhost:3000",
        "http://localhost:4173",
        "http://127.0.0.1:5173",
        "https://localhost:8443",
        "http://127.0.0.1",
        "app://bower-desktop",
        "null",
    ):
        response = client.options(
            "/api/v1/system/extension-info",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "GET",
            },
        )
        assert response.status_code == 200
        assert response.headers.get("access-control-allow-origin") == origin
        assert response.headers.get("access-control-allow-credentials") == "true"

    rejected = client.options(
        "/api/v1/system/extension-info",
        headers={
            "Origin": "https://evil.example.com",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert "access-control-allow-origin" not in rejected.headers


def test_extension_info_syncs_unpacked_dir_and_builds_zip(isolated_env):
    client, _, data_dir, _ = isolated_env

    unpacked_dir = data_dir / "browser-extension" / "bower-extension-unpacked"
    stale_dir = unpacked_dir / "stale-subdir"
    stale_dir.mkdir(parents=True, exist_ok=True)
    stale_file = stale_dir / "obsolete.txt"
    stale_file.write_text("old", encoding="utf-8")

    response = client.get("/api/v1/system/extension-info")
    assert response.status_code == 200
    payload = response.json()["data"]

    repo_root = Path(__file__).resolve().parents[3]
    manifest = json.loads((repo_root / "browser-extension" / "manifest.json").read_text(encoding="utf-8"))
    version = manifest["version"]

    assert payload["name"] == manifest["name"]
    assert payload["version"] == version
    assert payload["unpacked_dir"] == str(unpacked_dir)
    assert payload["download_url_chrome"] == "/api/v1/system/extension-download?browser=chrome"
    assert payload["download_url_edge"] == "/api/v1/system/extension-download?browser=edge"
    assert payload["chrome_extensions_url"] == "chrome://extensions"
    assert payload["edge_extensions_url"] == "edge://extensions"
    assert "manifest.json" in payload["files"]
    assert "background.js" in payload["files"]

    assert not stale_file.exists()
    assert not stale_dir.exists()
    assert (unpacked_dir / "manifest.json").is_file()

    zip_path = data_dir / "downloads" / f"bower-chrome-edge-extension-v{version}.zip"
    assert zip_path.is_file()
    with zipfile.ZipFile(zip_path, "r") as archive:
        names = set(archive.namelist())
        assert "manifest.json" in names
        assert set(payload["files"]).issubset(names)


def test_extension_download_builds_clean_zip_preserving_relative_paths(isolated_env, monkeypatch):
    client, temp_dir, _, _ = isolated_env

    fake_repo = temp_dir / "repo"
    ext_dir = fake_repo / "browser-extension"
    (ext_dir / "icons").mkdir(parents=True, exist_ok=True)
    (ext_dir / "__pycache__").mkdir(parents=True, exist_ok=True)
    (ext_dir / "manifest.json").write_text(
        json.dumps({"manifest_version": 3, "name": "Bower Custom", "version": "2.4.1"}),
        encoding="utf-8",
    )
    (ext_dir / "icons" / "icon.png").write_bytes(PNG_BYTES)
    (ext_dir / ".DS_Store").write_bytes(b"junk")
    (ext_dir / "__pycache__" / "cache.pyc").write_bytes(b"junk")

    monkeypatch.setattr(sqlite, "BASE_DIR", fake_repo)

    chrome_resp = client.get("/api/v1/system/extension-download")
    assert chrome_resp.status_code == 200
    assert chrome_resp.headers["content-type"] == "application/zip"
    assert chrome_resp.headers["content-disposition"] == 'attachment; filename="bower-extension-chrome-v2.4.1.zip"'

    edge_resp = client.get("/api/v1/system/extension-download?browser=edge")
    assert edge_resp.status_code == 200
    assert edge_resp.headers["content-disposition"] == 'attachment; filename="bower-extension-edge-v2.4.1.zip"'

    with zipfile.ZipFile(io.BytesIO(edge_resp.content), "r") as archive:
        names = set(archive.namelist())
        assert names == {"manifest.json", "icons/icon.png"}

    invalid_resp = client.get("/api/v1/system/extension-download?browser=safari")
    assert invalid_resp.status_code == 422
    assert invalid_resp.json()["error"]["code"] == "INVALID_REQUEST"


def test_extension_info_returns_404_when_manifest_missing(isolated_env, monkeypatch):
    client, temp_dir, _, _ = isolated_env
    fake_repo = temp_dir / "empty_repo"
    (fake_repo / "browser-extension").mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(sqlite, "BASE_DIR", fake_repo)

    response = client.get("/api/v1/system/extension-info")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "EXTENSION_SOURCE_NOT_FOUND"


def test_open_browser_extensions_is_safe_under_pytest_and_prepares_artifacts(isolated_env):
    client, _, data_dir, _ = isolated_env

    chrome_resp = client.post(
        "/api/v1/system/open-browser-extensions",
        json={"browser": "chrome", "reveal_folder": True},
    )
    assert chrome_resp.status_code == 200
    chrome_data = chrome_resp.json()["data"]
    assert chrome_data["browser"] == "chrome"
    assert chrome_data["launched_browser"] is False
    assert chrome_data["opened_folder"] is False
    assert chrome_data["extensions_url"] == "chrome://extensions"
    assert chrome_data["extension_dir"] == str(data_dir / "browser-extension" / "bower-extension-unpacked")
    assert (Path(chrome_data["extension_dir"]) / "manifest.json").is_file()
    assert (data_dir / "downloads" / chrome_data["zip_filename"]).is_file()
    assert len(chrome_data["steps"]) >= 2

    edge_resp = client.post(
        "/api/v1/system/open-browser-extensions",
        json={"browser": "edge", "reveal_folder": False},
    )
    assert edge_resp.status_code == 200
    assert edge_resp.json()["data"]["extensions_url"] == "edge://extensions"

    invalid_resp = client.post(
        "/api/v1/system/open-browser-extensions",
        json={"browser": "firefox"},
    )
    assert invalid_resp.status_code == 422
    assert invalid_resp.json()["error"]["code"] == "INVALID_REQUEST"


def test_open_browser_extensions_launches_and_handles_os_errors_when_enabled(isolated_env, monkeypatch):
    client, _, data_dir, _ = isolated_env
    spawned: list[list[str]] = []

    monkeypatch.setattr(system_hub_route, "_should_skip_os_launch", lambda: False)
    monkeypatch.setattr(system_hub_route, "_find_browser_executable", lambda browser: f"C:/Fake/{browser}.exe")

    def fake_popen(cmd, **kwargs):
        spawned.append(list(cmd))
        return object()

    monkeypatch.setattr(system_hub_route.subprocess, "Popen", fake_popen)

    ok_resp = client.post(
        "/api/v1/system/open-browser-extensions",
        json={"browser": "edge", "reveal_folder": True},
    )
    assert ok_resp.status_code == 200
    ok_data = ok_resp.json()["data"]
    assert ok_data["launched_browser"] is True
    assert ok_data["opened_folder"] is True
    assert spawned[0] == ["C:/Fake/edge.exe", "edge://extensions"]
    assert spawned[1][1] == str(data_dir / "browser-extension" / "bower-extension-unpacked")

    spawned.clear()
    no_folder = client.post(
        "/api/v1/system/open-browser-extensions",
        json={"browser": "chrome", "reveal_folder": False},
    )
    assert no_folder.status_code == 200
    assert no_folder.json()["data"]["launched_browser"] is True
    assert no_folder.json()["data"]["opened_folder"] is False
    assert len(spawned) == 1

    def failing_popen(*args, **kwargs):
        raise OSError("spawn blocked")

    monkeypatch.setattr(system_hub_route.subprocess, "Popen", failing_popen)
    monkeypatch.setattr(system_hub_route.os, "startfile", lambda *_: (_ for _ in ()).throw(OSError("no shell")), raising=False)

    err_resp = client.post(
        "/api/v1/system/open-browser-extensions",
        json={"browser": "chrome", "reveal_folder": True},
    )
    assert err_resp.status_code == 200
    assert err_resp.json()["data"]["launched_browser"] is False
    assert err_resp.json()["data"]["opened_folder"] is False


def test_seed_demo_creates_boards_and_rich_png_inspirations_and_skips_when_active(isolated_env):
    client, _, data_dir, store_dir = isolated_env

    seed_resp = client.post("/api/v1/system/seed-demo")
    assert seed_resp.status_code == 200
    seed_data = seed_resp.json()["data"]
    assert seed_data["seeded"] == 6
    assert seed_data["skipped"] is False
    assert seed_data["total_active"] == 6
    assert len(seed_data["inspiration_ids"]) == 6

    boards_resp = client.get("/api/v1/boards")
    assert boards_resp.status_code == 200
    board_names = {item["name"] for item in boards_resp.json()["data"]}
    assert {"Apple 交互动效", "Bento 卡片排版", "AI 界面组件", "暗黑毛玻璃"}.issubset(board_names)

    listed = client.get("/api/v1/inspirations?limit=20")
    assert listed.status_code == 200
    assert listed.json()["meta"]["total"] == 6

    dimensions: set[tuple[int, int]] = set()
    for item in listed.json()["data"]:
        detail_resp = client.get(f"/api/v1/inspirations/{item['id']}")
        assert detail_resp.status_code == 200
        detail = detail_resp.json()["data"]

        assert detail["analysis_status"] == "completed"
        assert detail["status"] == "active"
        assert detail["analysis_summary"]
        assert detail["analysis_prompt_en"]
        assert detail["analysis_prompt_zh"]
        assert len(detail["analysis_tags_en"]) >= 5
        assert len(detail["analysis_tags_zh"]) >= 5
        assert len(detail["analysis_colors"]) >= 4
        assert all(HEX_COLOR_RE.match(color) for color in detail["analysis_colors"])

        stored_path = store_dir / Path(detail["storage_key"]).relative_to("store")
        assert stored_path.is_file()
        assert data_dir in stored_path.parents

        file_resp = client.get(detail["file_url"])
        assert file_resp.status_code == 200
        assert file_resp.headers["content-type"] == "image/png"
        _verify_png_decodable(file_resp.content)
        dimensions.add(_parse_png_dimensions(file_resp.content))

    assert len(dimensions) >= 4

    second_resp = client.post("/api/v1/system/seed-demo")
    assert second_resp.status_code == 200
    assert second_resp.json() == {"data": {"seeded": 0, "skipped": True, "total_active": 6}}


def test_seed_demo_force_preserves_user_items_and_restores_archived_demos(isolated_env):
    client, _, _, _ = isolated_env

    user_upload = client.post(
        "/api/v1/inspirations",
        data={"title": "User Custom Upload"},
        files={"file": ("user.png", PNG_BYTES, "image/png")},
    )
    assert user_upload.status_code == 201
    user_id = user_upload.json()["data"]["id"]

    skipped_resp = client.post("/api/v1/system/seed-demo", json={"force": False})
    assert skipped_resp.status_code == 200
    assert skipped_resp.json() == {"data": {"seeded": 0, "skipped": True, "total_active": 1}}

    forced_body_resp = client.post("/api/v1/system/seed-demo", json={"force": True})
    assert forced_body_resp.status_code == 200
    forced_data = forced_body_resp.json()["data"]
    assert forced_data["seeded"] == 6
    assert forced_data["skipped"] is False
    assert forced_data["total_active"] == 7

    user_detail = client.get(f"/api/v1/inspirations/{user_id}")
    assert user_detail.status_code == 200
    assert user_detail.json()["data"]["title"] == "User Custom Upload"

    demo_id = forced_data["inspiration_ids"][0]
    archive_resp = client.post(f"/api/v1/inspirations/{demo_id}/archive")
    assert archive_resp.status_code == 200
    assert archive_resp.json()["data"]["status"] == "archived"

    forced_query_resp = client.post("/api/v1/system/seed-demo?force=true")
    assert forced_query_resp.status_code == 200
    assert forced_query_resp.json()["data"]["total_active"] == 7

    restored = client.get(f"/api/v1/inspirations/{demo_id}")
    assert restored.status_code == 200
    assert restored.json()["data"]["status"] == "active"

    with sqlite3.connect(sqlite.DATABASE_PATH) as conn:
        active_count = conn.execute("SELECT COUNT(*) FROM inspirations WHERE status = 'active'").fetchone()[0]
    assert active_count == 7


def test_extension_info_returns_500_on_invalid_manifest(isolated_env, monkeypatch):
    client, temp_dir, _, _ = isolated_env
    fake_repo = temp_dir / "bad_manifest_repo"
    ext_dir = fake_repo / "browser-extension"
    ext_dir.mkdir(parents=True, exist_ok=True)
    (ext_dir / "manifest.json").write_text("{not-valid-json", encoding="utf-8")
    monkeypatch.setattr(sqlite, "BASE_DIR", fake_repo)

    response = client.get("/api/v1/system/extension-info")
    assert response.status_code == 500
    assert response.json()["error"]["code"] == "EXTENSION_MANIFEST_INVALID"


def test_seed_demo_respects_sqlite_data_dir_monkeypatch_only(monkeypatch):
    with TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir_name:
        temp_dir = Path(temp_dir_name)
        data_dir = temp_dir / "isolated_only_data"

        monkeypatch.setattr(sqlite, "DATA_DIR", data_dir)
        monkeypatch.setattr(sqlite, "DATABASE_PATH", data_dir / "meta.db")

        with TestClient(app) as client:
            resp = client.post("/api/v1/system/seed-demo")
            assert resp.status_code == 200
            assert resp.json()["data"]["seeded"] == 6

        store_files = list((data_dir / "store").rglob("*"))
        assert len([path for path in store_files if path.is_file()]) == 6


def test_find_browser_executable_checks_windows_standard_locations(monkeypatch):
    with TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir_name:
        root = Path(temp_dir_name)
        chrome_exe = root / "local" / "Google" / "Chrome" / "Application" / "chrome.exe"
        edge_exe = root / "pf86" / "Microsoft" / "Edge" / "Application" / "msedge.exe"
        chrome_exe.parent.mkdir(parents=True, exist_ok=True)
        edge_exe.parent.mkdir(parents=True, exist_ok=True)
        chrome_exe.write_bytes(b"")
        edge_exe.write_bytes(b"")

        monkeypatch.setattr(system_hub_route.sys, "platform", "win32")
        monkeypatch.setattr(system_hub_route.shutil, "which", lambda _: None)
        monkeypatch.setenv("PROGRAMFILES", str(root / "pf"))
        monkeypatch.setenv("PROGRAMFILES(X86)", str(root / "pf86"))
        monkeypatch.setenv("LOCALAPPDATA", str(root / "local"))

        assert system_hub_route._find_browser_executable("chrome") == str(chrome_exe)
        assert system_hub_route._find_browser_executable("edge") == str(edge_exe)


def test_bower_data_dir_and_extension_source_dir_env_overrides(monkeypatch):
    import os
    import subprocess
    import sys

    with TemporaryDirectory(ignore_cleanup_errors=True) as temp_dir_name:
        root = Path(temp_dir_name)
        env_data_dir = root / "appdata-bower" / "data"
        env_ext_dir = root / "resources" / "browser-extension"
        env_ext_dir.mkdir(parents=True, exist_ok=True)
        (env_ext_dir / "manifest.json").write_text(
            json.dumps({"manifest_version": 3, "name": "Bower Packaged Ext", "version": "3.1.4"}),
            encoding="utf-8",
        )
        (env_ext_dir / "popup.html").write_text("<html></html>", encoding="utf-8")

        monkeypatch.setenv("BOWER_DATA_DIR", str(env_data_dir))
        monkeypatch.setenv("BOWER_EXTENSION_SOURCE_DIR", str(env_ext_dir))

        assert sqlite.resolve_data_dir() == env_data_dir
        assert sqlite.resolve_database_path() == env_data_dir / "meta.db"
        assert local_files.resolve_store_dir() == env_data_dir / "store"

        local_files.persist_upload(PNG_BYTES, "store/aa/bb/test.png")
        assert (env_data_dir / "store" / "aa" / "bb" / "test.png").is_file()

        with TestClient(app) as client:
            ext_resp = client.get("/api/v1/system/extension-info")
            assert ext_resp.status_code == 200
            ext_data = ext_resp.json()["data"]
            assert ext_data["name"] == "Bower Packaged Ext"
            assert ext_data["version"] == "3.1.4"
            assert ext_data["unpacked_dir"] == str(env_data_dir / "browser-extension" / "bower-extension-unpacked")
            assert (env_data_dir / "downloads" / "bower-chrome-edge-extension-v3.1.4.zip").is_file()

            seed_resp = client.post("/api/v1/system/seed-demo")
            assert seed_resp.status_code == 200
            assert seed_resp.json()["data"]["seeded"] == 6

        assert (env_data_dir / "meta.db").is_file()
        store_files = [path for path in (env_data_dir / "store").rglob("*") if path.is_file()]
        assert len(store_files) == 7

        # Verify import-time resolution when BOWER_DATA_DIR is set before importing sqlite/local_files
        proc = subprocess.run(
            [
                sys.executable,
                "-c",
                "from app.db import sqlite; from app.storage import local_files; "
                "print(sqlite.DATA_DIR); print(sqlite.DATABASE_PATH); print(local_files.STORE_DIR)",
            ],
            cwd=str(Path(__file__).resolve().parents[1]),
            env={**os.environ, "BOWER_DATA_DIR": str(env_data_dir)},
            capture_output=True,
            text=True,
            check=True,
        )
        lines = [line.strip() for line in proc.stdout.strip().splitlines()]
        assert lines == [str(env_data_dir), str(env_data_dir / "meta.db"), str(env_data_dir / "store")]
