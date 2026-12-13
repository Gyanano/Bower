from __future__ import annotations

import io
import json
import math
import os
import re
import shutil
import sqlite3
import struct
import subprocess
import sys
import unicodedata
import zipfile
import zlib
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, Body, Query, Response
from pydantic import BaseModel, Field

import app.db.sqlite as sqlite_db
from app.errors import AppError
from app.schemas.inspiration import ErrorEnvelope
from app.services import inspirations as inspiration_service
from app.storage import local_files

router = APIRouter(prefix="/system", tags=["system"])

_FILE_PATH = Path(__file__).resolve()
_REPO_ROOT = _FILE_PATH.parents[5] if len(_FILE_PATH.parents) > 5 else _FILE_PATH.parent
_INITIAL_SQLITE_DATA_DIR = sqlite_db.DATA_DIR
_INITIAL_SQLITE_BASE_DIR = sqlite_db.BASE_DIR
_INITIAL_LOCAL_STORE_DIR = local_files.STORE_DIR

_IGNORED_DIR_NAMES = {"__pycache__", ".git", "node_modules", ".venv", ".pytest_cache"}
_IGNORED_FILE_NAMES = {".DS_Store", "Thumbs.db", "desktop.ini"}
_IGNORED_FILE_SUFFIXES = {".pyc", ".pyo", ".tmp", ".log"}

_CHROME_EXTENSIONS_URL = "chrome://extensions"
_EDGE_EXTENSIONS_URL = "edge://extensions"


class ExtensionInfoData(BaseModel):
    name: str
    version: str
    description: str = ""
    unpacked_dir: str
    zip_filename: str
    zip_path: str
    download_url_chrome: str
    download_url_edge: str
    chrome_extensions_url: str
    edge_extensions_url: str
    files: list[str] = Field(default_factory=list)


class ExtensionInfoEnvelope(BaseModel):
    data: ExtensionInfoData


class OpenBrowserExtensionsRequest(BaseModel):
    browser: Literal["chrome", "edge"]
    reveal_folder: bool = True


class OpenBrowserExtensionsData(BaseModel):
    browser: Literal["chrome", "edge"]
    launched_browser: bool
    opened_folder: bool
    extension_dir: str
    zip_filename: str
    extensions_url: str
    steps: list[str] = Field(default_factory=list)


class OpenBrowserExtensionsEnvelope(BaseModel):
    data: OpenBrowserExtensionsData


class SeedDemoRequest(BaseModel):
    force: bool = False


class SeededBoardInfo(BaseModel):
    id: str
    name: str
    slug: str


class SeedDemoData(BaseModel):
    seeded: int
    skipped: bool
    total_active: int
    boards: list[SeededBoardInfo] | None = None
    inspiration_ids: list[str] | None = None


class SeedDemoEnvelope(BaseModel):
    data: SeedDemoData


@dataclass(frozen=True, slots=True)
class _CuratedBoardSpec:
    id: str
    name: str
    slug: str


@dataclass(frozen=True, slots=True)
class _DemoInspirationSpec:
    id: str
    board_id: str
    title: str
    notes: str
    source_url: str
    original_filename: str
    width: int
    height: int
    theme_key: str
    analysis_summary: str
    analysis_prompt_en: str
    analysis_prompt_zh: str
    analysis_tags_en: tuple[str, ...]
    analysis_tags_zh: tuple[str, ...]
    analysis_colors: tuple[str, ...]


_CURATED_BOARDS: tuple[_CuratedBoardSpec, ...] = (
    _CuratedBoardSpec(id="board_apple_motion", name="Apple 交互动效", slug="apple-motion"),
    _CuratedBoardSpec(id="board_bento_layout", name="Bento 卡片排版", slug="bento-layout"),
    _CuratedBoardSpec(id="board_ai_components", name="AI 界面组件", slug="ai-components"),
    _CuratedBoardSpec(id="board_dark_glass", name="暗黑毛玻璃", slug="dark-glassmorphism"),
)

_DEMO_INSPIRATIONS: tuple[_DemoInspirationSpec, ...] = (
    _DemoInspirationSpec(
        id="ins_demo_dynamic_island",
        board_id="board_apple_motion",
        title="Dynamic Island Spring Pill · 灵动岛弹簧微交互",
        notes="Focus on spring damping (stiffness 380, damping 30), pill-to-card morph continuity, and crisp 1px specular glass edge highlights.",
        source_url="https://designbookmark.com/motion",
        original_filename="bower-demo-dynamic-island.png",
        width=960,
        height=1200,
        theme_key="dynamic_island",
        analysis_summary="Dark macOS Sequoia Dynamic Island pill and floating frosted glass media module with cobalt-mint ambient lighting — 暗夜灵动岛胶囊与悬浮毛玻璃媒体卡片交互动效",
        analysis_prompt_en=(
            "A sleek Apple macOS Sequoia UI concept showcasing an expanded Dynamic Island capsule and floating translucent frosted glass media card over a deep obsidian-cobalt gradient backdrop with luminous azure and mint ambient glow, crisp 1px specular borders, waveform audio bars, and clean SF-style pill hierarchy."
        ),
        analysis_prompt_zh=(
            "极具苹果 macOS Sequoia 质感的交互界面概念设计，深邃黑曜石钴蓝渐变背景搭配青蓝与薄荷绿柔光晕染，画面上方展示展开态灵动岛胶囊与音频波形条，中央悬浮带 1px 高光描边的半透明毛玻璃控制卡片，层级克制清晰。"
        ),
        analysis_tags_en=(
            "Dynamic Island",
            "Spring Physics",
            "macOS Sequoia",
            "Frosted Glass",
            "Micro-interaction",
            "Dark UI",
            "Apple Studio",
        ),
        analysis_tags_zh=(
            "灵动岛",
            "弹簧动效",
            "macOS 质感",
            "毛玻璃",
            "微交互",
            "深色界面",
            "苹果设计语言",
        ),
        analysis_colors=("#0B0F19", "#1B253B", "#0A84FF", "#5AC8FA", "#30D158"),
    ),
    _DemoInspirationSpec(
        id="ins_demo_bento_studio",
        board_id="board_bento_layout",
        title="Apple Studio Bento Grid · 模块化便当盒排版系统",
        notes="Asymmetric 24px-radius card rhythm combining an elevated white canvas, activity progress ring, color swatch strip, and one high-contrast obsidian anchor tile.",
        source_url="https://developer.apple.com/design/human-interface-guidelines/",
        original_filename="bower-demo-bento-studio.png",
        width=1200,
        height=900,
        theme_key="bento_studio",
        analysis_summary="Clean Apple Studio light Bento grid composition pairing elevated alabaster cards, an indigo activity ring, and a high-contrast obsidian tile — Apple Studio 浅色高精度便当盒卡片排版系统",
        analysis_prompt_en=(
            "A crisp Apple Studio light-mode Bento grid interface mockup arranged on a soft platinum #F5F5F7 canvas, featuring elevated pure white rounded cards with soft ambient shadows, a geometric indigo-to-blue activity progress ring, five vivid palette swatch circles, and a single dark obsidian contrast card."
        ),
        analysis_prompt_zh=(
            "纯净的 Apple Studio 浅色模式 Bento 便当盒界面排版展示，柔和铂金灰画布上错落排列带有细腻投影的纯白圆角卡片，融合靛蓝渐变圆环进度指示器、高饱和色板圆点与一块深邃黑曜石高对比功能卡片。"
        ),
        analysis_tags_en=(
            "Bento Grid",
            "Apple Studio",
            "Light Mode",
            "Modular Layout",
            "Activity Ring",
            "Color Swatches",
            "High Contrast",
        ),
        analysis_tags_zh=(
            "Bento 排版",
            "苹果浅色美学",
            "模块化网格",
            "圆环进度",
            "色彩提取",
            "高对比卡片",
            "极简主义",
        ),
        analysis_colors=("#F5F5F7", "#FFFFFF", "#0071E3", "#5856D6", "#1D1D1F"),
    ),
    _DemoInspirationSpec(
        id="ins_demo_ai_copilot",
        board_id="board_ai_components",
        title="Spotlight AI Command HUD · 智能上下文指令浮窗",
        notes="Centered Cmd+K spotlight glass modal with segmented provider pills, prompt preview capsule, and subtle violet-azure neural aura.",
        source_url="https://designbookmark.com/motion",
        original_filename="bower-demo-ai-copilot.png",
        width=900,
        height=1200,
        theme_key="ai_copilot",
        analysis_summary="Centered AI command palette HUD bathed in violet-blue ambient glow with segmented controls and shimmering prompt tags — 紫蓝神经网络光晕下的 Spotlight AI 指令浮窗组件",
        analysis_prompt_en=(
            "A refined AI assistant command palette interface floating over a deep indigo-violet canvas illuminated by orchid, electric violet, and sky-blue radial blooms, highlighting a centered frosted glass modal with segmented pill tabs, glowing AI status ring, and structured prompt tag capsules."
        ),
        analysis_prompt_zh=(
            "悬浮于深靛紫背景上的精致 AI 指令面板组件，背景透出兰花紫与天蓝径向光晕，中央毛玻璃弹窗内含分段胶囊切换器、发光 AI 状态圆环以及结构化提示词标签条，兼顾可读性与未来感。"
        ),
        analysis_tags_en=(
            "AI Interface",
            "Command Palette",
            "Spotlight HUD",
            "Segmented Pill",
            "Neural Glow",
            "Glass Modal",
            "Prompt UX",
        ),
        analysis_tags_zh=(
            "AI 界面组件",
            "指令面板",
            "聚焦浮窗",
            "分段胶囊",
            "神经光晕",
            "玻璃弹窗",
            "提示词体验",
        ),
        analysis_colors=("#0E0B1E", "#6E56CF", "#2997FF", "#FF6B9D", "#E9ECF5"),
    ),
    _DemoInspirationSpec(
        id="ins_demo_spatial_glass",
        board_id="board_dark_glass",
        title="VisionOS Spatial Glass Stack · 暗黑空间毛玻璃层叠",
        notes="Multi-plane z-depth glassmorphism with translucent layers, warm amber + cyan rim lighting, and quiet dark charcoal canvas.",
        source_url="https://developer.apple.com/visionos/",
        original_filename="bower-demo-spatial-glass.png",
        width=1200,
        height=840,
        theme_key="spatial_glass",
        analysis_summary="Layered VisionOS-inspired dark glassmorphism panels illuminated by cyan, amethyst, and warm amber depth orbs — VisionOS 空间计算暗黑毛玻璃多维层叠卡片",
        analysis_prompt_en=(
            "A widescreen spatial computing UI composition in Pro Display dark mode, featuring three overlapping translucent frosted glass cards over luminous cyan, amethyst, and warm amber background orbs, complete with razor-thin specular edge strokes, soft deep shadows, and concentric spatial rings."
        ),
        analysis_prompt_zh=(
            "宽屏空间计算风格的 Pro Display 暗黑界面构图，三层错落叠加的半透明毛玻璃卡片悬浮在青色、紫晶与琥珀暖光球体之上，边缘勾勒极细镜面高光线并配合深沉环境阴影与同心圆光环。"
        ),
        analysis_tags_en=(
            "Dark Glassmorphism",
            "VisionOS",
            "Spatial UI",
            "Layered Depth",
            "Specular Border",
            "Pro Display",
            "Ambient Orbs",
        ),
        analysis_tags_zh=(
            "暗黑毛玻璃",
            "空间交互",
            "多层景深",
            "高光描边",
            "暗黑模式",
            "环境光球",
            "视觉层次",
        ),
        analysis_colors=("#0A0A0C", "#181B24", "#64D2FF", "#BF5AF2", "#FF9F0A"),
    ),
    _DemoInspirationSpec(
        id="ins_demo_magnetic_dock",
        board_id="board_apple_motion",
        title="Magnetic Control Dock · 磁吸悬浮控制栏动效",
        notes="Tactile magnetic pull button cluster with generous negative space, soft coral-blue bokeh, and crisp rounded indicator capsule.",
        source_url="https://designbookmark.com/motion",
        original_filename="bower-demo-magnetic-dock.png",
        width=1024,
        height=1024,
        theme_key="magnetic_dock",
        analysis_summary="Minimalist square light-glass studio showcasing a floating magnetic control dock with vibrant circular action pills — 极简浅色画布中的磁吸悬浮控制栏与高亮交互圆钮",
        analysis_prompt_en=(
            "A minimalist square UI study featuring an airy silver-white backdrop accented by soft coral-pink and Apple-blue translucent bokeh spheres, framing a central floating frosted dock capsule containing crisp circular action buttons, an active blue spring highlight ring, and balanced negative space."
        ),
        analysis_prompt_zh=(
            "方形极简 UI 动效研究作品，通透银白画布中点缀珊瑚粉与苹果蓝柔焦光斑，居中悬浮一条高透毛玻璃控制栏胶囊，内部排列精致圆形功能按钮与激活态蓝色弹簧高光环，留白舒展。"
        ),
        analysis_tags_en=(
            "Magnetic Dock",
            "Tactile UI",
            "Floating Capsule",
            "Minimalist",
            "Light Glass",
            "Micro-motion",
            "Square Ratio",
        ),
        analysis_tags_zh=(
            "磁吸控制栏",
            "触感微交互",
            "悬浮胶囊",
            "极简留白",
            "浅色玻璃",
            "流畅动效",
            "方形构图",
        ),
        analysis_colors=("#EEF2F7", "#FFFFFF", "#007AFF", "#FF375F", "#1D1D1F"),
    ),
    _DemoInspirationSpec(
        id="ins_demo_neural_inspector",
        board_id="board_ai_components",
        title="AI Color & Prompt Inspector · 智能色彩与提示词面板",
        notes="Split-view inspector inspiration displaying dual-language reverse prompt block, extracted 5-swatch palette circles, and emerald-teal glass glow.",
        source_url="https://designbookmark.com/motion",
        original_filename="bower-demo-neural-inspector.png",
        width=880,
        height=1160,
        theme_key="neural_inspector",
        analysis_summary="Vertical dark-slate AI inspector mockup pairing emerald-cyan ambient lighting, color extraction rings, and prompt tokens — 深青翡翠光晕的 AI 色彩提取与逆向提示词检查器面板",
        analysis_prompt_en=(
            "A tall vertical dark-slate AI design inspector interface illuminated by emerald green and electric teal radial glows, combining an upper glass preview frame, an array of five anti-aliased color extraction circles, and crisp monospace-style prompt container bars."
        ),
        analysis_prompt_zh=(
            "竖向深石板灰 AI 设计检查器界面构图，翡翠绿与电光青柔光映衬上方玻璃预览框、五枚抗锯齿色彩提取圆点以及等宽字体风格的提示词容器条，呈现高效率生产力工具质感。"
        ),
        analysis_tags_en=(
            "Inspector Drawer",
            "Color Extraction",
            "Reverse Prompt",
            "Emerald Glow",
            "Dark Slate",
            "AI Copilot",
            "Vertical Card",
        ),
        analysis_tags_zh=(
            "侧边检查器",
            "色板提取",
            "逆向提示词",
            "翡翠光晕",
            "深石板灰",
            "AI 助手",
            "竖版构图",
        ),
        analysis_colors=("#091318", "#13232B", "#10B981", "#38BDF8", "#F1F5F9"),
    ),
)


def _resolve_repo_root() -> Path:
    if sqlite_db.BASE_DIR != _INITIAL_SQLITE_BASE_DIR:
        return Path(sqlite_db.BASE_DIR)
    return _REPO_ROOT


def _resolve_data_dir() -> Path:
    if sqlite_db.DATA_DIR != _INITIAL_SQLITE_DATA_DIR:
        return Path(sqlite_db.DATA_DIR)
    if sqlite_db.BASE_DIR != _INITIAL_SQLITE_BASE_DIR:
        return Path(sqlite_db.BASE_DIR) / "data"
    return sqlite_db.resolve_data_dir()


def _resolve_store_dir() -> Path:
    if local_files.STORE_DIR != _INITIAL_LOCAL_STORE_DIR:
        return Path(local_files.STORE_DIR)
    if inspiration_service.STORE_DIR != _INITIAL_LOCAL_STORE_DIR:
        return Path(inspiration_service.STORE_DIR)
    return _resolve_data_dir() / "store"


def _resolve_extension_source_dir() -> Path:
    env_source_dir = os.environ.get("BOWER_EXTENSION_SOURCE_DIR", "").strip()
    if env_source_dir:
        return Path(env_source_dir).expanduser()
    if sqlite_db.BASE_DIR != _INITIAL_SQLITE_BASE_DIR:
        return Path(sqlite_db.BASE_DIR) / "browser-extension"
    if getattr(sys, "frozen", False):
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            meipass_candidate = Path(meipass) / "browser-extension"
            if meipass_candidate.exists():
                return meipass_candidate
        exe_candidate = Path(sys.executable).resolve().parent / "browser-extension"
        if exe_candidate.exists():
            return exe_candidate
    candidate = _resolve_repo_root() / "browser-extension"
    if candidate.exists():
        return candidate
    return _REPO_ROOT / "browser-extension"


def _is_ignored_extension_path(rel_path: Path) -> bool:
    for part in rel_path.parts[:-1]:
        if part in _IGNORED_DIR_NAMES or part.startswith("."):
            return True
    name = rel_path.name
    if name in _IGNORED_FILE_NAMES or name.startswith("._"):
        return True
    if rel_path.suffix.lower() in _IGNORED_FILE_SUFFIXES:
        return True
    return False


def _collect_extension_files(source_dir: Path) -> list[tuple[Path, str]]:
    manifest_path = source_dir / "manifest.json"
    if not source_dir.is_dir() or not manifest_path.is_file():
        raise AppError(404, "EXTENSION_SOURCE_NOT_FOUND", "Browser extension manifest.json was not found")

    collected: list[tuple[Path, str]] = []
    for path in source_dir.rglob("*"):
        if not path.is_file():
            continue
        rel = path.relative_to(source_dir)
        if _is_ignored_extension_path(rel):
            continue
        collected.append((path, rel.as_posix()))

    collected.sort(key=lambda item: item[1])
    return collected


def _read_extension_manifest(source_dir: Path) -> dict[str, object]:
    manifest_path = source_dir / "manifest.json"
    if not manifest_path.is_file():
        raise AppError(404, "EXTENSION_SOURCE_NOT_FOUND", "Browser extension manifest.json was not found")
    try:
        parsed = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise AppError(500, "EXTENSION_MANIFEST_INVALID", f"Failed to read extension manifest.json: {exc}") from exc

    if not isinstance(parsed, dict):
        raise AppError(500, "EXTENSION_MANIFEST_INVALID", "Extension manifest.json must be a JSON object")
    return parsed


def _build_extension_zip_bytes(files: list[tuple[Path, str]]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, mode="w", compression=zipfile.ZIP_DEFLATED) as archive:
        for file_path, arcname in files:
            archive.write(file_path, arcname=arcname)
    return buffer.getvalue()


def _sync_unpacked_extension(source_files: list[tuple[Path, str]], unpacked_dir: Path) -> None:
    unpacked_dir.mkdir(parents=True, exist_ok=True)
    expected_rel_paths = {rel_posix for _, rel_posix in source_files}

    for root, dirs, files in os.walk(unpacked_dir, topdown=False):
        root_path = Path(root)
        for filename in files:
            candidate = root_path / filename
            rel_posix = candidate.relative_to(unpacked_dir).as_posix()
            if rel_posix not in expected_rel_paths:
                candidate.unlink(missing_ok=True)
        for dirname in dirs:
            dir_path = root_path / dirname
            try:
                if not any(dir_path.iterdir()):
                    dir_path.rmdir()
            except OSError:
                pass

    for src_path, rel_posix in source_files:
        dest_path = unpacked_dir / rel_posix
        dest_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src_path, dest_path)


def _prepare_extension_artifacts() -> tuple[dict[str, object], Path, Path, str, list[str]]:
    source_dir = _resolve_extension_source_dir()
    manifest = _read_extension_manifest(source_dir)
    source_files = _collect_extension_files(source_dir)
    version = str(manifest.get("version") or "0.1.0").strip() or "0.1.0"

    data_dir = _resolve_data_dir()
    unpacked_dir = data_dir / "browser-extension" / "bower-extension-unpacked"
    downloads_dir = data_dir / "downloads"
    zip_filename = f"bower-chrome-edge-extension-v{version}.zip"
    zip_path = downloads_dir / zip_filename

    try:
        _sync_unpacked_extension(source_files, unpacked_dir)
        downloads_dir.mkdir(parents=True, exist_ok=True)
        zip_bytes = _build_extension_zip_bytes(source_files)
        zip_path.write_bytes(zip_bytes)
    except OSError as exc:
        raise AppError(500, "EXTENSION_SYNC_FAILED", f"Failed to prepare extension bundle: {exc}") from exc

    file_names = [rel_posix for _, rel_posix in source_files]
    return manifest, unpacked_dir, zip_path, zip_filename, file_names


def _should_skip_os_launch() -> bool:
    if os.environ.get("PYTEST_CURRENT_TEST") or "pytest" in sys.modules:
        return True
    if os.environ.get("BOWER_HEADLESS") == "1":
        return True
    if sys.platform.startswith("linux") and not (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
        return True
    return False


def _find_browser_executable(browser: Literal["chrome", "edge"]) -> str | None:
    if sys.platform == "win32":
        program_files = os.environ.get("PROGRAMFILES", r"C:\Program Files")
        program_files_x86 = os.environ.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)")
        local_app_data = os.environ.get("LOCALAPPDATA", "")

        if browser == "chrome":
            which_names = ("chrome.exe", "chrome")
            rel_paths = (
                Path(program_files) / "Google" / "Chrome" / "Application" / "chrome.exe",
                Path(program_files_x86) / "Google" / "Chrome" / "Application" / "chrome.exe",
            )
            if local_app_data:
                rel_paths = (*rel_paths, Path(local_app_data) / "Google" / "Chrome" / "Application" / "chrome.exe")
        else:
            which_names = ("msedge.exe", "msedge")
            rel_paths = (
                Path(program_files_x86) / "Microsoft" / "Edge" / "Application" / "msedge.exe",
                Path(program_files) / "Microsoft" / "Edge" / "Application" / "msedge.exe",
            )
            if local_app_data:
                rel_paths = (*rel_paths, Path(local_app_data) / "Microsoft" / "Edge" / "Application" / "msedge.exe")

        for name in which_names:
            resolved = shutil.which(name)
            if resolved:
                return resolved
        for candidate in rel_paths:
            if candidate.is_file():
                return str(candidate)
        return None

    if sys.platform == "darwin":
        app_subpath = (
            "Google Chrome.app/Contents/MacOS/Google Chrome"
            if browser == "chrome"
            else "Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
        )
        candidates = (
            Path("/Applications") / app_subpath,
            Path.home() / "Applications" / app_subpath,
        )
        for candidate in candidates:
            if candidate.is_file():
                return str(candidate)
        return None

    which_candidates = (
        ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser")
        if browser == "chrome"
        else ("microsoft-edge", "microsoft-edge-stable")
    )
    for cmd in which_candidates:
        resolved = shutil.which(cmd)
        if resolved:
            return resolved
    return None


def _spawn_detached(command: list[str]) -> bool:
    try:
        kwargs: dict[str, object] = {
            "stdin": subprocess.DEVNULL,
            "stdout": subprocess.DEVNULL,
            "stderr": subprocess.DEVNULL,
        }
        if sys.platform == "win32":
            detached = getattr(subprocess, "DETACHED_PROCESS", 0)
            new_group = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            kwargs["creationflags"] = detached | new_group
        else:
            kwargs["start_new_session"] = True
        subprocess.Popen(command, **kwargs)  # noqa: S603
        return True
    except (OSError, ValueError, RuntimeError):
        return False


def _launch_browser_extensions(browser: Literal["chrome", "edge"], extensions_url: str) -> bool:
    executable = _find_browser_executable(browser)
    if not executable:
        return False
    return _spawn_detached([executable, extensions_url])


def _reveal_directory(directory: Path) -> bool:
    if sys.platform == "win32":
        explorer = shutil.which("explorer.exe") or "explorer.exe"
        if _spawn_detached([explorer, str(directory)]):
            return True
        startfile = getattr(os, "startfile", None)
        if callable(startfile):
            try:
                startfile(str(directory))
                return True
            except OSError:
                return False
        return False

    if sys.platform == "darwin":
        return _spawn_detached(["open", str(directory)])

    return _spawn_detached(["xdg-open", str(directory)])


@router.get(
    "/extension-info",
    response_model=ExtensionInfoEnvelope,
    responses={404: {"model": ErrorEnvelope}, 500: {"model": ErrorEnvelope}},
)
def get_extension_info() -> ExtensionInfoEnvelope:
    manifest, unpacked_dir, zip_path, zip_filename, files = _prepare_extension_artifacts()
    name = str(manifest.get("name") or "Bower Image Analyzer")
    version = str(manifest.get("version") or "0.1.0")
    description = str(manifest.get("description") or "")

    return ExtensionInfoEnvelope(
        data=ExtensionInfoData(
            name=name,
            version=version,
            description=description,
            unpacked_dir=str(unpacked_dir),
            zip_filename=zip_filename,
            zip_path=str(zip_path),
            download_url_chrome="/api/v1/system/extension-download?browser=chrome",
            download_url_edge="/api/v1/system/extension-download?browser=edge",
            chrome_extensions_url=_CHROME_EXTENSIONS_URL,
            edge_extensions_url=_EDGE_EXTENSIONS_URL,
            files=files,
        )
    )


@router.get(
    "/extension-download",
    responses={404: {"model": ErrorEnvelope}, 422: {"model": ErrorEnvelope}, 500: {"model": ErrorEnvelope}},
)
def download_extension_bundle(browser: Literal["chrome", "edge"] = "chrome") -> Response:
    source_dir = _resolve_extension_source_dir()
    manifest = _read_extension_manifest(source_dir)
    source_files = _collect_extension_files(source_dir)
    version = str(manifest.get("version") or "0.1.0").strip() or "0.1.0"
    zip_bytes = _build_extension_zip_bytes(source_files)
    filename = f"bower-extension-{browser}-v{version}.zip"

    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


@router.post(
    "/open-browser-extensions",
    response_model=OpenBrowserExtensionsEnvelope,
    responses={404: {"model": ErrorEnvelope}, 422: {"model": ErrorEnvelope}, 500: {"model": ErrorEnvelope}},
)
def open_browser_extensions(payload: OpenBrowserExtensionsRequest) -> OpenBrowserExtensionsEnvelope:
    _, unpacked_dir, _, zip_filename, _ = _prepare_extension_artifacts()
    extensions_url = _CHROME_EXTENSIONS_URL if payload.browser == "chrome" else _EDGE_EXTENSIONS_URL

    launched_browser = False
    opened_folder = False
    if not _should_skip_os_launch():
        launched_browser = _launch_browser_extensions(payload.browser, extensions_url)
        if payload.reveal_folder:
            opened_folder = _reveal_directory(unpacked_dir)

    browser_label = "Google Chrome" if payload.browser == "chrome" else "Microsoft Edge"
    steps = [
        f"打开 {browser_label} 地址栏并访问 {extensions_url}，开启右上角「开发者模式 (Developer mode)」。",
        f"点击「加载已解压的扩展程序 (Load unpacked)」，选择目录：{unpacked_dir}（或解压下载包 {zip_filename}）。",
        "在任意网页右键点击图片选择「Analyze Image」，即可自动完成 AI 分析并一键收藏至 Bower 灵感库。",
    ]

    return OpenBrowserExtensionsEnvelope(
        data=OpenBrowserExtensionsData(
            browser=payload.browser,
            launched_browser=launched_browser,
            opened_folder=opened_folder,
            extension_dir=str(unpacked_dir),
            zip_filename=zip_filename,
            extensions_url=extensions_url,
            steps=steps,
        )
    )


def _hex_to_rgb(hex_color: str) -> tuple[int, int, int]:
    cleaned = hex_color.lstrip("#")
    return (int(cleaned[0:2], 16), int(cleaned[2:4], 16), int(cleaned[4:6], 16))


def _clamp_byte(value: float) -> int:
    if value <= 0.0:
        return 0
    if value >= 255.0:
        return 255
    return int(value + 0.5)


def _lerp_rgb(c1: tuple[int, int, int], c2: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    t = max(0.0, min(1.0, t))
    return (
        _clamp_byte(c1[0] + (c2[0] - c1[0]) * t),
        _clamp_byte(c1[1] + (c2[1] - c1[1]) * t),
        _clamp_byte(c1[2] + (c2[2] - c1[2]) * t),
    )


def _build_blend_lut(target_channel: int, alpha: float) -> bytes:
    inv = 1.0 - alpha
    offset = target_channel * alpha
    return bytes(_clamp_byte(value * inv + offset) for value in range(256))


class _PurePngCanvas:
    """Fast pure-Python planar RGB canvas with anti-aliased vector primitives and PNG encoder."""

    def __init__(self, width: int, height: int) -> None:
        self.width = width
        self.height = height
        size = width * height
        self.r = bytearray(size)
        self.g = bytearray(size)
        self.b = bytearray(size)

    def _blend_pixel(self, x: int, y: int, rgb: tuple[int, int, int], alpha: float) -> None:
        if x < 0 or x >= self.width or y < 0 or y >= self.height or alpha <= 0.0:
            return
        if alpha >= 0.999:
            idx = y * self.width + x
            self.r[idx] = rgb[0]
            self.g[idx] = rgb[1]
            self.b[idx] = rgb[2]
            return
        idx = y * self.width + x
        inv = 1.0 - alpha
        self.r[idx] = _clamp_byte(self.r[idx] * inv + rgb[0] * alpha)
        self.g[idx] = _clamp_byte(self.g[idx] * inv + rgb[1] * alpha)
        self.b[idx] = _clamp_byte(self.b[idx] * inv + rgb[2] * alpha)

    def _fill_span(
        self,
        y: int,
        x0: int,
        x1: int,
        rgb: tuple[int, int, int],
        alpha: float,
        luts: tuple[bytes, bytes, bytes] | None = None,
    ) -> None:
        if y < 0 or y >= self.height:
            return
        left = max(0, x0)
        right = min(self.width, x1)
        if left >= right:
            return
        start = y * self.width + left
        end = y * self.width + right
        span_len = right - left

        if alpha >= 0.999:
            self.r[start:end] = bytes((rgb[0],)) * span_len
            self.g[start:end] = bytes((rgb[1],)) * span_len
            self.b[start:end] = bytes((rgb[2],)) * span_len
            return

        if luts is None:
            luts = (
                _build_blend_lut(rgb[0], alpha),
                _build_blend_lut(rgb[1], alpha),
                _build_blend_lut(rgb[2], alpha),
            )
        self.r[start:end] = self.r[start:end].translate(luts[0])
        self.g[start:end] = self.g[start:end].translate(luts[1])
        self.b[start:end] = self.b[start:end].translate(luts[2])

    def fill_vertical_gradient(self, stops: list[tuple[float, tuple[int, int, int]]]) -> None:
        height_denom = max(1, self.height - 1)
        for y in range(self.height):
            t = y / height_denom
            color = stops[-1][1]
            for idx in range(len(stops) - 1):
                t0, c0 = stops[idx]
                t1, c1 = stops[idx + 1]
                if t <= t1 or idx == len(stops) - 2:
                    local = (t - t0) / max(1e-6, t1 - t0)
                    color = _lerp_rgb(c0, c1, local)
                    break
            start = y * self.width
            end = start + self.width
            self.r[start:end] = bytes((color[0],)) * self.width
            self.g[start:end] = bytes((color[1],)) * self.width
            self.b[start:end] = bytes((color[2],)) * self.width

    def draw_soft_glow(self, cx: int, cy: int, max_radius: int, rgb: tuple[int, int, int], peak_alpha: float) -> None:
        steps = 90
        for step in range(steps, 0, -1):
            frac = step / steps
            rad = int(max_radius * frac)
            if rad <= 0:
                continue
            weight = 1.0 - frac
            step_alpha = max(0.002, min(0.14, peak_alpha * (0.014 + 0.052 * weight) * (36.0 / steps)))
            luts = (
                _build_blend_lut(rgb[0], step_alpha),
                _build_blend_lut(rgb[1], step_alpha),
                _build_blend_lut(rgb[2], step_alpha),
            )
            r2 = rad * rad
            y0 = max(0, cy - rad)
            y1 = min(self.height, cy + rad + 1)
            for y in range(y0, y1):
                dy = y - cy
                dx = int(math.sqrt(max(0, r2 - dy * dy)))
                self._fill_span(y, cx - dx, cx + dx + 1, rgb, step_alpha, luts=luts)

    def draw_circle(self, cx: float, cy: float, radius: float, rgb: tuple[int, int, int], alpha: float = 1.0) -> None:
        if radius <= 0 or alpha <= 0:
            return
        luts = (
            _build_blend_lut(rgb[0], alpha),
            _build_blend_lut(rgb[1], alpha),
            _build_blend_lut(rgb[2], alpha),
        )
        y_min = max(0, int(math.floor(cy - radius - 1.5)))
        y_max = min(self.height - 1, int(math.ceil(cy + radius + 1.5)))
        inner_r = max(0.0, radius - 0.75)

        for y in range(y_min, y_max + 1):
            dy = y - cy
            dy2 = dy * dy
            outer_lim = radius + 0.75
            if dy2 > outer_lim * outer_lim:
                continue
            outer_dx = math.sqrt(max(0.0, outer_lim * outer_lim - dy2))
            x_outer_start = max(0, int(math.floor(cx - outer_dx)))
            x_outer_end = min(self.width - 1, int(math.ceil(cx + outer_dx)))

            if abs(dy) < inner_r:
                inner_dx = math.sqrt(max(0.0, inner_r * inner_r - dy2))
                x_inner_start = max(0, int(math.ceil(cx - inner_dx)))
                x_inner_end = min(self.width, int(math.floor(cx + inner_dx)))
            else:
                x_inner_start = x_outer_end + 1
                x_inner_end = x_outer_start - 1

            if x_inner_start < x_inner_end:
                self._fill_span(y, x_inner_start, x_inner_end, rgb, alpha, luts=luts)
                left_end = min(x_inner_start - 1, x_outer_end)
                for x in range(x_outer_start, left_end + 1):
                    dist = math.hypot(x - cx, dy)
                    cov = max(0.0, min(1.0, radius + 0.5 - dist))
                    if cov > 0.0:
                        self._blend_pixel(x, y, rgb, alpha * cov)
                right_start = max(x_inner_end, x_outer_start)
                for x in range(right_start, x_outer_end + 1):
                    dist = math.hypot(x - cx, dy)
                    cov = max(0.0, min(1.0, radius + 0.5 - dist))
                    if cov > 0.0:
                        self._blend_pixel(x, y, rgb, alpha * cov)
            else:
                for x in range(x_outer_start, x_outer_end + 1):
                    dist = math.hypot(x - cx, dy)
                    cov = max(0.0, min(1.0, radius + 0.5 - dist))
                    if cov > 0.0:
                        self._blend_pixel(x, y, rgb, alpha * cov)

    def draw_ring(
        self,
        cx: float,
        cy: float,
        radius: float,
        thickness: float,
        rgb: tuple[int, int, int],
        alpha: float = 1.0,
        start_deg: float = 0.0,
        sweep_deg: float = 360.0,
    ) -> None:
        half_t = thickness * 0.5
        outer_r = radius + half_t + 1.2
        y_min = max(0, int(math.floor(cy - outer_r)))
        y_max = min(self.height - 1, int(math.ceil(cy + outer_r)))
        x_min = max(0, int(math.floor(cx - outer_r)))
        x_max = min(self.width - 1, int(math.ceil(cx + outer_r)))
        full_circle = sweep_deg >= 359.9
        start_rad = math.radians(start_deg)
        sweep_rad = math.radians(sweep_deg)

        for y in range(y_min, y_max + 1):
            dy = y - cy
            for x in range(x_min, x_max + 1):
                dx = x - cx
                dist_center = math.hypot(dx, dy)
                ring_dist = abs(dist_center - radius)
                if ring_dist > half_t + 0.8:
                    continue
                cov = max(0.0, min(1.0, half_t + 0.5 - ring_dist))
                if not full_circle:
                    angle = (math.atan2(dy, dx) - start_rad) % (2.0 * math.pi)
                    if angle > sweep_rad:
                        continue
                if cov > 0.0:
                    self._blend_pixel(x, y, rgb, alpha * cov)

        if not full_circle:
            end_rad = start_rad + sweep_rad
            self.draw_circle(cx + radius * math.cos(start_rad), cy + radius * math.sin(start_rad), half_t, rgb, alpha)
            self.draw_circle(cx + radius * math.cos(end_rad), cy + radius * math.sin(end_rad), half_t, rgb, alpha)

    def draw_rounded_rect(
        self,
        x: int,
        y: int,
        w: int,
        h: int,
        radius: int,
        rgb: tuple[int, int, int],
        alpha: float = 1.0,
    ) -> None:
        if w <= 0 or h <= 0 or alpha <= 0:
            return
        r = max(0, min(radius, w // 2, h // 2))
        luts = (
            _build_blend_lut(rgb[0], alpha),
            _build_blend_lut(rgb[1], alpha),
            _build_blend_lut(rgb[2], alpha),
        )

        # Flat interior band
        body_y0 = max(0, y + r)
        body_y1 = min(self.height, y + h - r)
        for py in range(body_y0, body_y1):
            self._fill_span(py, x, x + w, rgb, alpha, luts=luts)

        # Top and bottom rounded corner bands
        for corner_y in range(max(0, y - 1), min(self.height, y + r)):
            dy = (y + r) - corner_y
            inner_dx = math.sqrt(max(0.0, (r - 0.5) * (r - 0.5) - dy * dy)) if dy < r else 0.0
            span_l = int(math.ceil(x + r - inner_dx))
            span_r = int(math.floor(x + w - r + inner_dx))
            if span_l < span_r:
                self._fill_span(corner_y, span_l, span_r, rgb, alpha, luts=luts)
            for px in range(max(0, x - 1), min(self.width, span_l)):
                dist = math.hypot((x + r) - px, dy)
                cov = max(0.0, min(1.0, r + 0.5 - dist))
                if cov > 0.0:
                    self._blend_pixel(px, corner_y, rgb, alpha * cov)
            for px in range(max(0, span_r), min(self.width, x + w + 1)):
                dist = math.hypot(px - (x + w - r - 1), dy)
                cov = max(0.0, min(1.0, r + 0.5 - dist))
                if cov > 0.0:
                    self._blend_pixel(px, corner_y, rgb, alpha * cov)

        for corner_y in range(max(0, y + h - r), min(self.height, y + h + 1)):
            dy = corner_y - (y + h - r - 1)
            inner_dx = math.sqrt(max(0.0, (r - 0.5) * (r - 0.5) - dy * dy)) if dy < r else 0.0
            span_l = int(math.ceil(x + r - inner_dx))
            span_r = int(math.floor(x + w - r + inner_dx))
            if span_l < span_r:
                self._fill_span(corner_y, span_l, span_r, rgb, alpha, luts=luts)
            for px in range(max(0, x - 1), min(self.width, span_l)):
                dist = math.hypot((x + r) - px, dy)
                cov = max(0.0, min(1.0, r + 0.5 - dist))
                if cov > 0.0:
                    self._blend_pixel(px, corner_y, rgb, alpha * cov)
            for px in range(max(0, span_r), min(self.width, x + w + 1)):
                dist = math.hypot(px - (x + w - r - 1), dy)
                cov = max(0.0, min(1.0, r + 0.5 - dist))
                if cov > 0.0:
                    self._blend_pixel(px, corner_y, rgb, alpha * cov)

    def draw_rounded_rect_border(
        self,
        x: int,
        y: int,
        w: int,
        h: int,
        radius: int,
        thickness: float,
        rgb: tuple[int, int, int],
        alpha: float = 1.0,
    ) -> None:
        r = float(max(0, min(radius, w // 2, h // 2)))
        half_w = w * 0.5
        half_h = h * 0.5
        cx = x + half_w
        cy = y + half_h
        inner_bx = max(0.0, half_w - r)
        inner_by = max(0.0, half_h - r)
        half_t = thickness * 0.5
        pad = int(math.ceil(half_t + 1.5))
        cap_band = int(math.ceil(r + half_t + 2.0))

        y0 = max(0, y - pad)
        y1 = min(self.height - 1, y + h + pad)
        x0 = max(0, x - pad)
        x1 = min(self.width - 1, x + w + pad)

        for py in range(y0, y1 + 1):
            in_cap = py <= y + cap_band or py >= y + h - cap_band
            if in_cap:
                x_ranges = ((x0, x1 + 1),)
            else:
                x_ranges = (
                    (x0, min(x1 + 1, x + pad + 2)),
                    (max(x0, x + w - pad - 2), x1 + 1),
                )

            ady = abs(py + 0.5 - cy) - inner_by
            oy = max(ady, 0.0)
            for rx0, rx1 in x_ranges:
                for px in range(rx0, rx1):
                    adx = abs(px + 0.5 - cx) - inner_bx
                    ox = max(adx, 0.0)
                    sdf = math.hypot(ox, oy) + min(max(adx, ady), 0.0) - r
                    dist = abs(sdf)
                    if dist <= half_t + 0.7:
                        cov = max(0.0, min(1.0, half_t + 0.5 - dist))
                        if cov > 0.0:
                            self._blend_pixel(px, py, rgb, alpha * cov)

    def draw_soft_shadow(self, x: int, y: int, w: int, h: int, radius: int, spread: int = 24, max_alpha: float = 0.28) -> None:
        steps = 6
        step_alpha = max_alpha / steps
        for idx in range(steps, 0, -1):
            grow = int(spread * idx / steps)
            y_shift = int(grow * 0.45)
            self.draw_rounded_rect(
                x - grow,
                y - grow + y_shift,
                w + grow * 2,
                h + grow * 2,
                radius + grow,
                (4, 7, 15),
                alpha=step_alpha,
            )

    def draw_glass_card(
        self,
        x: int,
        y: int,
        w: int,
        h: int,
        radius: int,
        fill_rgb: tuple[int, int, int],
        fill_alpha: float,
        border_rgb: tuple[int, int, int] = (255, 255, 255),
        border_alpha: float = 0.32,
        shadow_alpha: float = 0.25,
    ) -> None:
        if shadow_alpha > 0:
            self.draw_soft_shadow(x, y, w, h, radius, spread=20, max_alpha=shadow_alpha)
        self.draw_rounded_rect(x, y, w, h, radius, fill_rgb, alpha=fill_alpha)
        if border_alpha > 0:
            self.draw_rounded_rect_border(x, y, w, h, radius, 1.5, border_rgb, alpha=border_alpha)

    def encode_png(self) -> bytes:
        stride = self.width * 3 + 1
        raw = bytearray(stride * self.height)
        for y in range(self.height):
            rs = y * stride + 1
            s = y * self.width
            e = s + self.width
            raw[rs : rs + self.width * 3 : 3] = self.r[s:e]
            raw[rs + 1 : rs + self.width * 3 : 3] = self.g[s:e]
            raw[rs + 2 : rs + self.width * 3 : 3] = self.b[s:e]

        compressed = zlib.compress(raw, level=3)
        ihdr = struct.pack(">IIBBBBB", self.width, self.height, 8, 2, 0, 0, 0)
        return b"".join(
            (
                b"\x89PNG\r\n\x1a\n",
                _png_chunk(b"IHDR", ihdr),
                _png_chunk(b"IDAT", compressed),
                _png_chunk(b"IEND", b""),
            )
        )


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def _render_demo_artwork(spec: _DemoInspirationSpec) -> bytes:
    w, h = spec.width, spec.height
    canvas = _PurePngCanvas(w, h)
    palette = [_hex_to_rgb(c) for c in spec.analysis_colors]

    if spec.theme_key == "dynamic_island":
        canvas.fill_vertical_gradient(
            [
                (0.0, (10, 14, 24)),
                (0.5, (18, 26, 46)),
                (1.0, (9, 13, 22)),
            ]
        )
        canvas.draw_soft_glow(int(w * 0.25), int(h * 0.22), 340, palette[2], 0.52)
        canvas.draw_soft_glow(int(w * 0.78), int(h * 0.68), 320, palette[4], 0.36)
        canvas.draw_soft_glow(int(w * 0.5), int(h * 0.48), 260, palette[3], 0.28)

        # Top Dynamic Island pill
        pill_w, pill_h = 440, 88
        pill_x = (w - pill_w) // 2
        pill_y = 110
        canvas.draw_glass_card(pill_x, pill_y, pill_w, pill_h, 44, (14, 18, 28), 0.92, (255, 255, 255), 0.24, 0.36)
        canvas.draw_circle(pill_x + 48, pill_y + 44, 22, palette[2], 1.0)
        canvas.draw_ring(pill_x + 48, pill_y + 44, 28, 3.5, palette[3], 0.85, -90, 255)
        bar_heights = (20, 34, 46, 28, 40, 22)
        for idx, bh in enumerate(bar_heights):
            bx = pill_x + pill_w - 134 + idx * 16
            by = pill_y + (pill_h - bh) // 2
            canvas.draw_rounded_rect(bx, by, 8, bh, 4, palette[4] if idx % 2 == 0 else palette[3], 0.95)

        # Main frosted glass stage card
        card_x, card_y, card_w, card_h = 104, 268, w - 208, 670
        canvas.draw_glass_card(card_x, card_y, card_w, card_h, 40, (255, 255, 255), 0.12, (255, 255, 255), 0.34, 0.35)
        canvas.draw_circle(w * 0.5, card_y + 225, 118, palette[2], 0.28)
        canvas.draw_circle(w * 0.5, card_y + 225, 84, palette[3], 0.9)
        canvas.draw_ring(w * 0.5, card_y + 225, 134, 10.0, palette[4], 0.95, -90, 280)
        # Skeleton bars & progress bar
        canvas.draw_rounded_rect(card_x + 96, card_y + 408, card_w - 192, 22, 11, (255, 255, 255), 0.86)
        canvas.draw_rounded_rect(card_x + 170, card_y + 452, card_w - 340, 14, 7, (255, 255, 255), 0.42)
        canvas.draw_rounded_rect(card_x + 78, card_y + 528, card_w - 156, 12, 6, (255, 255, 255), 0.2)
        canvas.draw_rounded_rect(card_x + 78, card_y + 528, int((card_w - 156) * 0.64), 12, 6, palette[2], 0.98)
        # Palette swatch dots at bottom
        for idx, swatch in enumerate(palette):
            canvas.draw_circle(w * 0.5 - 120 + idx * 60, h - 135, 18, swatch, 0.98)
            canvas.draw_ring(w * 0.5 - 120 + idx * 60, h - 135, 19.5, 2.0, (255, 255, 255), 0.45)

    elif spec.theme_key == "bento_studio":
        canvas.fill_vertical_gradient(
            [
                (0.0, (245, 246, 250)),
                (0.6, (238, 241, 247)),
                (1.0, (229, 234, 244)),
            ]
        )
        canvas.draw_soft_glow(int(w * 0.18), int(h * 0.2), 340, palette[2], 0.22)
        canvas.draw_soft_glow(int(w * 0.82), int(h * 0.78), 320, palette[3], 0.20)

        # Left tall card
        canvas.draw_glass_card(90, 96, 460, 708, 36, (255, 255, 255), 0.92, (255, 255, 255), 0.95, 0.14)
        canvas.draw_ring(320, 330, 118, 22.0, (225, 232, 242), 1.0)
        canvas.draw_ring(320, 330, 118, 22.0, palette[2], 1.0, -90, 265)
        canvas.draw_ring(320, 330, 82, 18.0, palette[3], 0.95, -90, 200)
        canvas.draw_rounded_rect(146, 520, 240, 22, 11, (29, 29, 31), 0.85)
        canvas.draw_rounded_rect(146, 562, 340, 14, 7, (110, 118, 134), 0.52)
        canvas.draw_rounded_rect(146, 628, 176, 48, 24, palette[2], 0.98)

        # Top-right wide dark contrast tile
        canvas.draw_glass_card(586, 96, 524, 334, 36, (22, 24, 31), 0.98, (255, 255, 255), 0.18, 0.24)
        canvas.draw_soft_glow(960, 210, 160, palette[2], 0.42)
        canvas.draw_rounded_rect(632, 152, 160, 34, 17, (255, 255, 255), 0.14)
        canvas.draw_rounded_rect(632, 224, 340, 24, 12, (255, 255, 255), 0.92)
        canvas.draw_rounded_rect(632, 266, 250, 14, 7, (255, 255, 255), 0.48)
        for idx, swatch in enumerate(palette[2:]):
            canvas.draw_circle(660 + idx * 54, 356, 18, swatch, 1.0)

        # Bottom-right two Bento tiles
        canvas.draw_glass_card(586, 466, 244, 338, 34, (255, 255, 255), 0.94, (255, 255, 255), 0.95, 0.14)
        canvas.draw_circle(708, 602, 58, palette[3], 0.92)
        canvas.draw_rounded_rect(634, 706, 148, 16, 8, (29, 29, 31), 0.72)

        canvas.draw_glass_card(866, 466, 244, 338, 34, (255, 255, 255), 0.94, (255, 255, 255), 0.95, 0.14)
        for idx, height_val in enumerate((90, 140, 110, 165)):
            canvas.draw_rounded_rect(908 + idx * 42, 680 - height_val, 24, height_val, 12, palette[2] if idx == 3 else (210, 219, 232), 0.95)

    elif spec.theme_key == "ai_copilot":
        canvas.fill_vertical_gradient(
            [
                (0.0, (14, 11, 30)),
                (0.55, (23, 18, 52)),
                (1.0, (11, 12, 26)),
            ]
        )
        canvas.draw_soft_glow(int(w * 0.25), int(h * 0.28), 350, palette[1], 0.56)
        canvas.draw_soft_glow(int(w * 0.78), int(h * 0.42), 300, palette[2], 0.46)
        canvas.draw_soft_glow(int(w * 0.48), int(h * 0.76), 280, palette[3], 0.36)

        # Centered Spotlight Command Modal
        mx, my, mw, mh = 96, 190, w - 192, 760
        canvas.draw_glass_card(mx, my, mw, mh, 38, (255, 255, 255), 0.11, (255, 255, 255), 0.32, 0.38)
        # Search bar pill inside modal
        canvas.draw_rounded_rect(mx + 38, my + 42, mw - 76, 82, 22, (255, 255, 255), 0.14)
        canvas.draw_ring(mx + 86, my + 83, 18, 4.5, palette[2], 1.0, -90, 285)
        canvas.draw_rounded_rect(mx + 128, my + 73, 290, 20, 10, (255, 255, 255), 0.85)
        # Segmented pills
        canvas.draw_rounded_rect(mx + 38, my + 158, mw - 76, 58, 29, (12, 10, 24), 0.55)
        canvas.draw_rounded_rect(mx + 46, my + 166, 190, 42, 21, palette[1], 0.92)
        canvas.draw_rounded_rect(mx + 258, my + 166, 170, 42, 21, (255, 255, 255), 0.12)
        # Output cards
        for idx, accent in enumerate((palette[2], palette[1], palette[3])):
            ry = my + 252 + idx * 144
            canvas.draw_rounded_rect(mx + 38, ry, mw - 76, 118, 24, (255, 255, 255), 0.08 if idx else 0.14)
            canvas.draw_circle(mx + 92, ry + 59, 26, accent, 0.94)
            canvas.draw_rounded_rect(mx + 142, ry + 36, 320, 18, 9, (255, 255, 255), 0.86)
            canvas.draw_rounded_rect(mx + 142, ry + 68, 220, 12, 6, (255, 255, 255), 0.44)
        for idx, swatch in enumerate(palette):
            canvas.draw_circle(w * 0.5 - 120 + idx * 60, h - 120, 16, swatch, 0.98)

    elif spec.theme_key == "spatial_glass":
        canvas.fill_vertical_gradient(
            [
                (0.0, (10, 10, 12)),
                (0.5, (18, 20, 28)),
                (1.0, (10, 11, 16)),
            ]
        )
        canvas.draw_soft_glow(280, 280, 310, palette[2], 0.48)
        canvas.draw_soft_glow(660, 460, 320, palette[3], 0.44)
        canvas.draw_soft_glow(940, 260, 260, palette[4], 0.36)

        # Back glass card
        canvas.draw_glass_card(110, 140, 560, 500, 38, (255, 255, 255), 0.09, (255, 255, 255), 0.24, 0.32)
        canvas.draw_ring(280, 320, 86, 12.0, palette[2], 0.85, -45, 260)
        # Middle glass card
        canvas.draw_glass_card(340, 210, 580, 470, 38, (255, 255, 255), 0.13, (255, 255, 255), 0.34, 0.36)
        canvas.draw_circle(485, 380, 72, palette[3], 0.86)
        canvas.draw_rounded_rect(385, 505, 200, 20, 10, (255, 255, 255), 0.84)
        canvas.draw_rounded_rect(385, 542, 145, 14, 7, (255, 255, 255), 0.45)
        # Front highlight glass card
        canvas.draw_glass_card(620, 120, 470, 560, 38, (255, 255, 255), 0.16, (255, 255, 255), 0.42, 0.38)
        canvas.draw_ring(855, 320, 96, 16.0, palette[2], 0.96, -90, 290)
        canvas.draw_circle(855, 320, 52, palette[4], 0.92)
        canvas.draw_rounded_rect(690, 480, 330, 20, 10, (255, 255, 255), 0.90)
        canvas.draw_rounded_rect(735, 522, 240, 14, 7, (255, 255, 255), 0.50)
        for idx, swatch in enumerate(palette):
            canvas.draw_circle(715 + idx * 70, 610, 18, swatch, 0.98)

    elif spec.theme_key == "magnetic_dock":
        canvas.fill_vertical_gradient(
            [
                (0.0, (239, 243, 249)),
                (0.5, (246, 248, 252)),
                (1.0, (232, 238, 246)),
            ]
        )
        canvas.draw_soft_glow(280, 310, 320, palette[2], 0.28)
        canvas.draw_soft_glow(740, 690, 300, palette[3], 0.24)

        # Elevated studio frame
        canvas.draw_glass_card(120, 140, w - 240, 560, 42, (255, 255, 255), 0.88, (255, 255, 255), 0.95, 0.16)
        canvas.draw_circle(w * 0.5, 370, 126, palette[2], 0.15)
        canvas.draw_circle(w * 0.5, 370, 82, palette[2], 0.94)
        canvas.draw_circle(w * 0.5 + 148, 286, 46, palette[3], 0.88)
        canvas.draw_rounded_rect(260, 558, 504, 22, 11, (29, 29, 31), 0.82)
        canvas.draw_rounded_rect(352, 600, 320, 14, 7, (115, 125, 142), 0.50)

        # Floating Magnetic Dock Capsule
        dock_w, dock_h = 680, 136
        dock_x = (w - dock_w) // 2
        dock_y = 758
        canvas.draw_glass_card(dock_x, dock_y, dock_w, dock_h, 68, (255, 255, 255), 0.94, (255, 255, 255), 0.98, 0.18)
        dock_colors = (palette[4], palette[2], palette[3], (88, 86, 214), (48, 209, 88))
        for idx, dcol in enumerate(dock_colors):
            cx = dock_x + 92 + idx * 124
            cy = dock_y + 68
            if idx == 1:
                canvas.draw_circle(cx, cy, 44, dcol, 0.20)
            canvas.draw_circle(cx, cy, 34, dcol, 0.98)

    else:  # neural_inspector
        canvas.fill_vertical_gradient(
            [
                (0.0, (9, 19, 24)),
                (0.5, (15, 30, 38)),
                (1.0, (8, 15, 20)),
            ]
        )
        canvas.draw_soft_glow(220, 260, 320, palette[2], 0.45)
        canvas.draw_soft_glow(690, 740, 340, palette[3], 0.42)

        cx, cy, cw, ch = 88, 108, w - 176, h - 216
        canvas.draw_glass_card(cx, cy, cw, ch, 38, (255, 255, 255), 0.10, (255, 255, 255), 0.28, 0.34)
        # Inner preview artwork
        canvas.draw_rounded_rect(cx + 42, cy + 44, cw - 84, 340, 26, (10, 20, 26), 0.72)
        canvas.draw_ring(w * 0.5, cy + 214, 96, 16.0, palette[2], 0.96, -90, 250)
        canvas.draw_ring(w * 0.5, cy + 214, 64, 14.0, palette[3], 0.96, -90, 290)
        # Color extraction row
        for idx, swatch in enumerate(palette):
            sx = cx + 102 + idx * 125
            canvas.draw_circle(sx, cy + 462, 34, swatch, 0.98)
            canvas.draw_ring(sx, cy + 462, 35.5, 2.0, (255, 255, 255), 0.35)
        # Prompt code container bars
        canvas.draw_rounded_rect(cx + 42, cy + 544, cw - 84, 240, 24, (8, 16, 22), 0.65)
        for line_idx, line_w in enumerate((0.82, 0.90, 0.74, 0.60)):
            canvas.draw_rounded_rect(
                cx + 76,
                cy + 584 + line_idx * 44,
                int((cw - 152) * line_w),
                16,
                8,
                palette[2] if line_idx == 0 else (241, 245, 249),
                0.86 if line_idx == 0 else 0.68,
            )
        # Action pills at bottom
        canvas.draw_rounded_rect(cx + 42, cy + 826, (cw - 104) // 2, 68, 22, palette[2], 0.95)
        canvas.draw_rounded_rect(cx + 62 + (cw - 104) // 2, cy + 826, (cw - 104) // 2, 68, 22, (255, 255, 255), 0.14)

    return canvas.encode_png()


def _slugify(value: str) -> str:
    normalized = unicodedata.normalize("NFKD", value)
    ascii_value = normalized.encode("ascii", "ignore").decode("ascii").lower()
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_value).strip("-")
    return slug or "board"


def _ensure_tables_ready() -> None:
    with sqlite_db.get_connection() as connection:
        row = connection.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='inspirations'"
        ).fetchone()
    if row is None:
        sqlite_db.initialize_database()


def _ensure_curated_boards(connection: sqlite3.Connection, now_iso: str) -> tuple[dict[str, str], list[SeededBoardInfo]]:
    board_id_map: dict[str, str] = {}
    ensured_boards: list[SeededBoardInfo] = []

    for spec in _CURATED_BOARDS:
        existing = connection.execute(
            "SELECT id, name, slug FROM boards WHERE id = ? OR lower(name) = lower(?) LIMIT 1",
            (spec.id, spec.name),
        ).fetchone()
        if existing is not None:
            board_id_map[spec.id] = str(existing["id"])
            ensured_boards.append(
                SeededBoardInfo(id=str(existing["id"]), name=str(existing["name"]), slug=str(existing["slug"]))
            )
            continue

        base_slug = spec.slug or _slugify(spec.name)
        existing_slugs = {
            row["slug"]
            for row in connection.execute(
                "SELECT slug FROM boards WHERE slug = ? OR slug GLOB ?",
                (base_slug, f"{base_slug}-*"),
            ).fetchall()
        }
        slug = base_slug
        suffix = 2
        while slug in existing_slugs:
            slug = f"{base_slug}-{suffix}"
            suffix += 1

        connection.execute(
            "INSERT INTO boards (id, name, slug, created_at) VALUES (?, ?, ?, ?)",
            (spec.id, spec.name, slug, now_iso),
        )
        board_id_map[spec.id] = spec.id
        ensured_boards.append(SeededBoardInfo(id=spec.id, name=spec.name, slug=slug))

    return board_id_map, ensured_boards


def _write_cas_file(store_dir: Path, payload: bytes) -> str:
    import hashlib

    content_hash = hashlib.sha256(payload).hexdigest()
    storage_key = f"store/{content_hash[:2]}/{content_hash[2:4]}/{content_hash}-{uuid4().hex[:8]}"
    destination = store_dir / Path(storage_key).relative_to("store")
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(payload)
    return storage_key


@router.post(
    "/seed-demo",
    response_model=SeedDemoEnvelope,
    response_model_exclude_none=True,
    responses={422: {"model": ErrorEnvelope}, 500: {"model": ErrorEnvelope}},
)
def seed_demo_library(
    force: bool = Query(default=False),
    payload: SeedDemoRequest | None = Body(default=None),
) -> SeedDemoEnvelope:
    _ensure_tables_ready()
    effective_force = force or (payload.force if payload is not None else False)

    with sqlite_db.get_connection() as connection:
        active_count = int(
            connection.execute("SELECT COUNT(*) FROM inspirations WHERE status = 'active'").fetchone()[0]
        )

    if active_count > 0 and not effective_force:
        return SeedDemoEnvelope(
            data=SeedDemoData(
                seeded=0,
                skipped=True,
                total_active=active_count,
            )
        )

    store_dir = _resolve_store_dir()
    base_time = datetime.now(timezone.utc).replace(microsecond=0)
    persisted_paths: list[Path] = []
    old_storage_keys_to_cleanup: list[str] = []

    try:
        with sqlite_db.get_connection() as connection:
            now_iso = base_time.isoformat().replace("+00:00", "Z")
            board_id_map, ensured_boards = _ensure_curated_boards(connection, now_iso)
            seeded_ids: list[str] = []

            for index, spec in enumerate(_DEMO_INSPIRATIONS):
                png_bytes = _render_demo_artwork(spec)
                storage_key = _write_cas_file(store_dir, png_bytes)
                persisted_paths.append(store_dir / Path(storage_key).relative_to("store"))

                existing_row = connection.execute(
                    "SELECT storage_key FROM inspirations WHERE id = ?",
                    (spec.id,),
                ).fetchone()
                if existing_row is not None and existing_row["storage_key"] != storage_key:
                    old_storage_keys_to_cleanup.append(str(existing_row["storage_key"]))

                item_ts = (base_time - timedelta(minutes=index)).isoformat().replace("+00:00", "Z")
                target_board_id = board_id_map[spec.board_id]
                tags_en = list(spec.analysis_tags_en)
                tags_zh = list(spec.analysis_tags_zh)
                colors = list(spec.analysis_colors)

                connection.execute(
                    """
                    INSERT INTO inspirations (
                        id,
                        board_id,
                        title,
                        notes,
                        source_url,
                        analysis_summary,
                        analysis_tags_json,
                        analysis_prompt_en,
                        analysis_prompt_zh,
                        analysis_tags_en_json,
                        analysis_tags_zh_json,
                        analysis_colors_json,
                        analysis_status,
                        analysis_error,
                        original_filename,
                        mime_type,
                        file_size_bytes,
                        storage_key,
                        created_at,
                        updated_at,
                        status,
                        analyzed_at,
                        archived_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', NULL, ?, 'image/png', ?, ?, ?, ?, 'active', ?, NULL)
                    ON CONFLICT(id) DO UPDATE SET
                        board_id = excluded.board_id,
                        title = excluded.title,
                        notes = excluded.notes,
                        source_url = excluded.source_url,
                        analysis_summary = excluded.analysis_summary,
                        analysis_tags_json = excluded.analysis_tags_json,
                        analysis_prompt_en = excluded.analysis_prompt_en,
                        analysis_prompt_zh = excluded.analysis_prompt_zh,
                        analysis_tags_en_json = excluded.analysis_tags_en_json,
                        analysis_tags_zh_json = excluded.analysis_tags_zh_json,
                        analysis_colors_json = excluded.analysis_colors_json,
                        analysis_status = 'completed',
                        analysis_error = NULL,
                        original_filename = excluded.original_filename,
                        mime_type = 'image/png',
                        file_size_bytes = excluded.file_size_bytes,
                        storage_key = excluded.storage_key,
                        updated_at = excluded.updated_at,
                        status = 'active',
                        analyzed_at = excluded.analyzed_at,
                        archived_at = NULL
                    """,
                    (
                        spec.id,
                        target_board_id,
                        spec.title,
                        spec.notes,
                        spec.source_url,
                        spec.analysis_summary,
                        json.dumps(tags_en),
                        spec.analysis_prompt_en,
                        spec.analysis_prompt_zh,
                        json.dumps(tags_en),
                        json.dumps(tags_zh),
                        json.dumps(colors),
                        spec.original_filename,
                        len(png_bytes),
                        storage_key,
                        item_ts,
                        item_ts,
                        item_ts,
                    ),
                )
                seeded_ids.append(spec.id)

            connection.commit()
            total_active = int(
                connection.execute("SELECT COUNT(*) FROM inspirations WHERE status = 'active'").fetchone()[0]
            )
    except AppError:
        raise
    except Exception as exc:
        for file_path in persisted_paths:
            file_path.unlink(missing_ok=True)
        raise AppError(500, "SAVE_FAILED", f"Failed to seed demo inspirations: {exc}") from exc

    for old_key in old_storage_keys_to_cleanup:
        try:
            old_path = store_dir / Path(old_key).relative_to("store")
            old_path.unlink(missing_ok=True)
        except OSError:
            pass

    return SeedDemoEnvelope(
        data=SeedDemoData(
            seeded=len(seeded_ids),
            skipped=False,
            total_active=total_active,
            boards=ensured_boards,
            inspiration_ids=seeded_ids,
        )
    )
