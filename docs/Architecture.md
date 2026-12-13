# Bower 2.0 Architecture

> Local-first visual inspiration archive, AI reverse-prompting studio, and standalone Windows desktop application.

---

## 1. Design Philosophy

Bower 2.0 is architected around four practical principles:

1. **Local-First & Sovereign Storage**: Every inspiration image, extracted palette, reverse prompt, board, preference, and API key lives on the user's machine. Metadata is stored in a single SQLite file (`meta.db`) and original image binaries live in a deduplicated SHA-256 content-addressable filesystem (`store/`). In development both live under `data/`; in packaged Windows builds they live under `%LOCALAPPDATA%\Bower\data` (or any custom `BOWER_DATA_DIR`).
2. **Zero-Friction Capture & Reuse**: Adding visual references should feel instantaneous. Users can press `Ctrl+V` anywhere in the workspace, drag files onto the full-window dropzone, right-click any web image with the Chromium Manifest V3 extension, or seed 6 curated demo items with one click. Extracted analysis outputs export in one click as raw prompts or formatted briefs for **Claude** and **Codex**.
3. **Apple Studio Aesthetic**: The web workspace and browser extension share an Apple Studio Light (`#F5F5F7`) / Pro Display Dark (`#0A0A0C`) surface system with translucent glass (`backdrop-filter`), `motion/react` spring physics, and offline Windows/Apple native font stacks — zero external font downloads so offline desktop startups stay deterministic. See [DesignSystem.md](DesignSystem.md).
4. **Windows-First Desktop Experience**: While the web and FastAPI stack runs cross-platform on Windows, macOS, and Linux, first-class packaging targets Windows 10/11 end users with a zero-terminal Electron shell (`Bower.exe`), frozen Python backend (`bower-server.exe` via PyInstaller), Next.js `standalone` runtime, system tray integration, and NSIS / portable ZIP installers.

---

## 2. Monorepo Layout

```text
Bower/
├── apps/
│   ├── web/                        # Next.js 15 App Router + Tailwind CSS v4 frontend (@bower/web)
│   │   ├── app/                    # App Router routes: /inspirations, /inspirations/[id], /upload, /settings, /settings/ai
│   │   ├── components/             # smoothui/, kokonutui/, archive/, collections/, timeline/, diagnostics/, extension/, layout/, ui/
│   │   ├── lib/                    # Typed API wrapper (api.ts), client telemetry (telemetry.ts), bilingual i18n dictionary, date/URL helpers
│   │   └── next.config.ts          # output: "standalone" + images: { unoptimized: true }
│   ├── server/                     # Python FastAPI backend (bower-server)
│   │   ├── app/
│   │   │   ├── api/routes/         # Thin HTTP routers under /api/v1/*
│   │   │   ├── services/           # Business logic & multi-provider AI vision pipeline
│   │   │   ├── db/                 # sqlite.py schema init & startup migrations
│   │   │   ├── storage/            # local_files.py SHA-256 CAS file store
│   │   │   ├── models/             # Internal Python dataclasses
│   │   │   ├── schemas/            # Pydantic request/response contracts & envelopes
│   │   │   ├── errors.py           # AppError (SCREAMING_SNAKE_CASE error codes)
│   │   │   └── main.py             # FastAPI app, lifespan, CORS, /health, /ws/events
│   │   ├── tests/                  # pytest + httpx API test suite
│   │   ├── pyinstaller_entry.py    # Standalone --noconsole PyInstaller server entrypoint
│   │   └── pyproject.toml          # uv-managed Python >= 3.11 project config
│   └── desktop/                    # Electron 45 Windows desktop wrapper (@bower/desktop)
│       ├── main.cjs                # Single-instance Electron shell, tray, backend/web supervisor
│       ├── preload.cjs             # Sandboxed contextBridge preload script
│       └── electron-builder.yml    # Windows x64 NSIS setup + portable zip configuration
├── browser-extension/              # Chromium Manifest V3 extension (Chrome & Microsoft Edge)
│   ├── manifest.json               # MV3 manifest (v0.2.0)
│   ├── background.js               # Context menus, SHA-256 cache, backend analyze/clip bridge
│   ├── content.js                  # In-page floating analysis overlay & 1-click clip UI
│   └── popup.html / popup.js       # Extension settings & quick-launch popup
├── packaging/
│   ├── generate-icon.py            # Pure-Python multi-resolution PNG/BMP -> .ico builder
│   └── BowerLogo.ico               # Generated Windows app/installer icon
├── scripts/
│   ├── dev.mjs                     # Concurrent local dev orchestrator (uv uvicorn + next dev)
│   ├── bower-desktop.mjs           # Desktop launcher (Electron default, Edge/Chrome --app fallback)
│   └── build-release.mjs           # End-to-end Next.js + PyInstaller + Electron release builder
├── docs/
│   ├── Architecture.md             # This document
│   └── DesignSystem.md             # Color tokens, typography stacks, glass & motion specs
└── .github/workflows/
    ├── ci.yml                      # PR/main checks: backend pytest, tsc + next build, Windows staging check
    └── release.yml                 # Automated Windows NSIS + Portable + Extension GitHub Releases on v*
```

---

## 3. Frontend (`apps/web/`)

### Stack & Runtime Configuration
- **Framework**: Next.js `15.3` (App Router), React `19`, TypeScript strict mode.
- **Offline Standalone Build**: `apps/web/next.config.ts` sets `output: "standalone"` and `images: { unoptimized: true }`, bundling a self-contained Node server (`server.js`) so the Electron shell serves the production UI locally without external CDN or font requests.
- **Styling & Theme System**: Tailwind CSS v4 (`@tailwindcss/postcss`, `@theme inline`) in `apps/web/app/globals.css`, toggling `.dark` on `<html>` via `localStorage` key `bower-theme` (`light` / `dark` with `prefers-color-scheme` fallback).
- **Motion & UI Primitives**: `motion` (`motion/react` v14) for spring physics (`layoutId` morphs, `AnimatePresence`, `useReducedMotion`), `radix-ui` accessible primitives, and `lucide-react` icons.

### Interactive Component Architecture
- **SmoothUI (`apps/web/components/smoothui/`)**:
  - `DynamicIsland`: Compact top-bar status pill (`idle`, `uploading`, `analyzing`, `copied`, `extension`, `error`) with floating popover details and `Ctrl+K` hint.
  - `CommandPalette`: `Ctrl+K` (`⌘K` on macOS) solid-card Spotlight modal searching inspirations, boards, hex swatches, theme switches, paste uploads, routes, and extension installation.
  - `QuickLookModal`: `Space`-triggered lightbox with zoom toggle, `ArrowLeft` / `ArrowRight` / `Escape` navigation, clickable hex swatch pills, and prompt copy controls.
  - `CopyPromptButton`: Exports extracted inspiration metadata in `prompt`, `claude`, `codex`, and `compact` Markdown formats.
  - `MagneticButton` & `SegmentedControl`: Restrained enterprise button and shared-`layoutId` view tabs (`150ms–180ms` transitions, no cursor-chasing motion).
- **KokonutUI (`apps/web/components/kokonutui/`)**:
  - `FileDropzone`: Drag-and-drop and clipboard paste dropzone with MIME/size validation (`PNG` / `JPEG` / `WEBP`, max 10 MiB) and image preview.
  - `AiStatusRing`: SVG activity ring (`idle`, `processing`, `completed`, `failed`) with structured tag reveal.

### Key Application Routes
- `/` → redirects or enters `/inspirations`
- `/inspirations` (`ArchiveView`): Masonry / Grid workspace switching between Library, Collections, and Timeline views, with color-swatch search, docked Split-View Inspector Drawer, global `Ctrl+V` paste upload, full-window drag-and-drop, and empty-library 6-item demo loader.
- `/inspirations/[id]`: Full detail inspector for metadata editing, AI analysis triggering, prompt copying, archiving, and deletion.
- `/upload` (`UploadPagePanel`): Dedicated upload and metadata tagging workspace.
- `/settings` & `/settings/ai`: Preferences (`ui_language`), diagnostics/logging & crash bundle center (`DiagnosticsSettingsCard`), and AI provider configuration (`/preview` and `/login` redirect cleanly to `/inspirations`).

---

## 4. Backend, Storage & AI Pipeline (`apps/server/`)

### API Architecture (`app/main.py` & `app/api/routes/`)
All HTTP routes under `/api/v1` return standardized JSON envelopes (`{ "data": ... }` on success, `{ "error": { "code": "...", "message": "..." } }` on errors via `AppError` and `SCREAMING_SNAKE_CASE` error codes):

| Router Module | Prefix / Path | Responsibilities |
|---|---|---|
| `main.py` | `/health`, `/ws/events` | Service health check (`{"status": "ok"}`) & ready-state event WebSocket |
| `inspirations.py` | `/api/v1/inspirations` | Multipart upload (`POST`), filterable list (`GET`), detail (`GET /{id}`), metadata patch (`PATCH /{id}`), archive (`POST /{id}/archive`), AI analyze (`POST /{id}/analyze`), delete (`DELETE /{id}`), raw image stream (`GET /{id}/file`) |
| `image_analysis.py` | `/api/v1/image-analysis` | Ephemeral web image analysis (`POST /analyze`) & extension 1-click clip persistence (`POST /clip`) |
| `boards.py` | `/api/v1/boards` | List and create collection boards |
| `settings_ai.py` | `/api/v1/settings/ai` | Read/save/test provider credentials (`openai`, `anthropic`, `google`, `volcengine`) with masked secret responses |
| `settings_preferences.py` | `/api/v1/settings/preferences` | Read/update UI language (`zh-CN` / `en`) |
| `account.py` | `/api/v1/settings/account` | Local single-user registration, login, profile update, account removal (`bcrypt` + `pyjwt`) |
| `system_hub.py` | `/api/v1/system` | Extension hub (`GET /extension-info`, `GET /extension-download`, `POST /open-browser-extensions`) & idempotent starter data (`POST /seed-demo`) |
| `system_logs.py` | `/api/v1/system/logs` | Observability settings (`GET`/`PUT /settings`), multi-source log ingestion (`POST /ingest`), log/crash listing (`GET /entries`), synthetic crash test (`POST /crash-test`), ZIP bundle export (`GET /export`), folder opener (`POST /open-folder`), log clearing (`DELETE /clear`) |

CORS allows localhost/127.0.0.1 dev servers (`3000`, `3001`), arbitrary local ports, `app://*` Electron origins, and `null` extension/file origins (`allow_origin_regex=r"^(https?://(localhost|127\.0\.0\.1)(:\d+)?|app://.*|null)$"`).

### SQLite Metadata Store (`app/db/sqlite.py`)
- Uses Python's standard `sqlite3` module with `PRAGMA foreign_keys = ON` on every connection.
- `resolve_data_dir()` and `resolve_database_path()` honor `BOWER_DATA_DIR` (falling back to `<repo_root>/data` in development) and store relational state in `<data_dir>/meta.db`.
- Startup lifespan (`initialize_database()`) idempotently creates `boards`, `inspirations`, `ai_provider_settings`, `app_preferences`, and `local_user`, and executes additive `ALTER TABLE` + backfill migrations for bilingual analysis fields and status tracking.

### Content-Addressable File Store (`app/storage/local_files.py`)
1. Reads uploaded bytes and verifies image signatures (`PNG`, `JPEG`, `WEBP`) via magic bytes (`detect_supported_image_mime_type`) rather than trusting filenames or MIME headers.
2. Enforces `MAX_FILE_SIZE_BYTES` (`10 * 1024 * 1024` bytes / 10 MiB).
3. Computes the SHA-256 digest and writes payloads to `<data_dir>/store/<sha256[0:2]>/<sha256[2:4]>/<sha256>`, storing `storage_key` (`store/...`) in SQLite for automatic binary deduplication.

### Multi-Provider Vision AI Pipeline (`app/services/image_analysis.py`)
1. Resolves active provider settings from SQLite `ai_provider_settings` (with legacy `BOWER_AI_PROVIDER` / `BOWER_*` env vars as fallback).
2. Base64-encodes the image from CAS (or ephemeral upload) and sends a structured bilingual extraction prompt (`ANALYSIS_PROMPT` / `ANALYSIS_SCHEMA`) to the configured backend:
   - **OpenAI**: Responses API (`https://api.openai.com`, or custom `BOWER_OPENAI_BASE_URL` compatible proxy)
   - **Anthropic**: Messages API (`https://api.anthropic.com/v1/messages`)
   - **Google AI Studio**: `generateContent` (`https://generativelanguage.googleapis.com/v1beta`)
   - **ByteDance Volcano / Ark**: Chat Completions (`https://ark.cn-beijing.volces.com/api/v3/chat/completions`)
3. Normalizes output into `{ summary, summary_en, summary_zh, prompt_en, prompt_zh, tags_en, tags_zh, colors }` (5–10 tags per language, up to 6 `#RRGGBB` hex colors) and persists results back to `inspirations`.

---

## 5. Standalone Windows Desktop Packaging

```text
Bower.exe (Electron 45 main.cjs, appId: app.bower.desktop)
  ├── Spawns resources/server/bower-server.exe  ──▶ FastAPI + SQLite (%LOCALAPPDATA%\Bower\data)
  ├── Spawns bundled Node / Next.js standalone  ──▶ http://127.0.0.1:<port>
  ├── Polls /health + triggers /api/v1/system/seed-demo when library is empty
  └── Loads BrowserWindow (/inspirations) + System Tray
```

- **Electron Main Process (`apps/desktop/main.cjs` & `preload.cjs`)**:
  - Enforces a single instance (`requestSingleInstanceLock`), installs an OS tray icon + menu (including quick shortcuts for **Open Data Folder**, **Open Logs & Diagnostics Folder**, and **Open Crash Reports Folder**), opens renderer windows with `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true`, and redirects external links via `shell.openExternal`.
  - Resolves `BOWER_DATA_DIR` to `%LOCALAPPDATA%\Bower\data` when packaged on Windows (or `data/` in repo dev mode) and sets `BOWER_EXTENSION_SOURCE_DIR` to `resources/browser-extension` in packaged builds.
  - Dynamically picks available ports near `8000` (API) and `3000` (Web) so multiple dev processes never block desktop launch, tearing down child processes cleanly on `before-quit` / `window-all-closed`.
  - **Desktop Crash Dump Supervisor (`writeDesktopCrashSnapshot`)**: Hooks `process.on("uncaughtException")`, `process.on("unhandledRejection")`, `app.on("render-process-gone")`, `app.on("child-process-gone")`, and unexpected non-zero child exits (`!isQuitting && code !== 0`) in `spawnManagedProcess` to write isolated redacted snapshots (`<data_dir>/crashes/crash-desktop-<YYYYMMDD-HHMMSS>-<id>.json`) containing OS/Electron/app metadata, active ports, stack trace/exit code, and the last 60 lines of `desktop-main.log`, `bower-server.log`, and `nextjs-web.log`, while rotating logs above 5 MiB.
- **PyInstaller Backend (`apps/server/pyinstaller_entry.py`)**:
  - Wraps `app.main:app` with Uvicorn for `--noconsole` Windows execution (`sys.stdout`/`sys.stderr` null guards, explicit protocol/lifespan/auth imports) and accepts `--host`, `--port`, `--data-dir`, and `--log-level`.
- **Multi-Resolution Windows Icon (`packaging/generate-icon.py`)**:
  - Pure-Python generator (stdlib `zlib` + `struct`, no Pillow dependency) encoding `BowerLogo.png` into `packaging/BowerLogo.ico`.
- **Build & Dev Orchestrators (`scripts/`)**:
  - `scripts/bower-desktop.mjs` (`npm run desktop`): launches the Electron desktop app in repo mode (or Edge/Chrome `--app=` window when passed `--web`; supports `--preview`, `--dev`, `--status`, `--stop`).
  - `scripts/build-release.mjs` (`npm run build:release`): runs Next.js standalone build + asset staging, generates `BowerLogo.ico`, freezes `bower-server.exe` when passed `--with-pyinstaller` (or `CI=true`), builds `release/bower-extension-chrome-edge-v{version}.zip`, and invokes `electron-builder` (`apps/desktop/electron-builder.yml`) to output:
    - `release/Bower-Setup-Windows-x64-v{version}.exe` (NSIS installer with optional install directory, Desktop & Start Menu shortcuts)
    - `release/Bower-Portable-Windows-x64-v{version}.zip` (portable unpacked distribution)

---

## 6. Browser Extension (`browser-extension/`)

- **Manifest V3 (`manifest.json`, v`0.2.0`)**: Targets Chrome and Microsoft Edge with `contextMenus`, `storage`, and `scripting` permissions.
- **Service Worker (`background.js`)**:
  - Registers right-click context menus (`Analyze Image` on images and `Open Bower Workspace` on pages/images).
  - Fetches target image bytes, hashes them with SHA-256 (`crypto.subtle.digest`), checks an LRU-capped `analysisCache` in `chrome.storage.local` (up to 5 recent entries) to avoid redundant AI calls, and posts images to `POST /api/v1/image-analysis/analyze`.
- **In-Page Overlay (`content.js`)**:
  - Renders a draggable/pinnable **Pro Display Dark** frosted-glass overlay (`blur(32px)`, `#0071E3` / `#2997FF` / `#5856D6` accents) inside active tabs with bilingual visual summaries, reverse prompts, clickable `#HEX` color swatch copy pills, and an AI Prompt Quick-Copy Bar (`copy-prompt`, `copy-claude` Markdown reference brief, `copy-codex` UI spec with CSS palette variables).
  - Provides 1-click **Clip to Bower** (`POST /api/v1/image-analysis/clip`), an **Open in Bower** button after clipping, and `Escape` dismissal when unpinned.
- **Extension Control Center & In-App Installer (`popup.html`, `popup.js`, `system_hub.py`)**:
  - Pings `/health` on open for live local engine status, provides a quick-launch button for **Bower Workspace** (`/inspirations`), shows recent `analysisCache` items with 1-click prompt copy, allows configuring UI language (`auto` / `zh` / `en`) and `bowerApiBaseUrl` (`http://127.0.0.1:8000` default).
  - Inside Bower Web/Desktop, `/api/v1/system/open-browser-extensions` opens `chrome://extensions` or `edge://extensions` alongside the unpacked `browser-extension/` directory for zero-hunting developer-mode loading, or serves a direct ZIP download via `/api/v1/system/extension-download`.

---

## 7. Full-Stack Observability, Diagnostics & Isolated Crash Vault

Bower 2.0 separates routine operational telemetry from crash forensics under `<data_dir>` so users and contributors can troubleshoot issues locally without leaking images, prompt inputs, or API keys:

### Storage Isolation (`<data_dir>/logs/` vs `<data_dir>/crashes/`)
- **`<data_dir>/logs/`** — Routine structured logs and local diagnostics:
  - Controlled by `log_level` (`off | error | warn | info | debug | trace`), `record_diagnostics` toggle, and `max_size_mb` storage cap (`10..20480` MB, default `1024` MB) with 5 MiB rotation and automatic oldest-file pruning.
  - Collects backend request/error/latency records, frontend & browser-extension telemetry via `POST /api/v1/system/logs/ingest`, and Electron process logs (`desktop-main.log`, `bower-server.log`, `nextjs-web.log`).
- **`<data_dir>/crashes/`** — Isolated Crash Snapshot Vault:
  - Controlled by `auto_save_crash_logs` (enabled by default) plus unconditional main-process crash trapping in `apps/desktop/main.cjs` (`writeDesktopCrashSnapshot`).
  - Stores standalone redacted technical snapshots (backend/frontend/desktop crashes without image blobs, user text, or API credentials).
- **`<data_dir>/diagnostics-bundles/`** — Staging location for exported support ZIP bundles.

### `/api/v1/system/logs/*` API & `/settings` Export Workflow
| Endpoint | Purpose |
|---|---|
| `GET / PUT /api/v1/system/logs/settings` | Read and update `log_level`, `max_size_mb`, `record_diagnostics`, `auto_save_crash_logs`, and live storage stats (`DiagnosticsStorage`) |
| `POST /api/v1/system/logs/ingest` | Batch ingest client events (`frontend`, `extension`, `desktop`, `backend`) with level filtering and crash elevation (`is_crash`) |
| `GET /api/v1/system/logs/entries` | Inspect recent filtered log entries and isolated crash snapshots from `/settings` |
| `POST /api/v1/system/logs/crash-test` | Generate a synthetic crash snapshot in `<data_dir>/crashes/` to verify recovery & bundle export |
| `GET /api/v1/system/logs/export?bundle_type=full\|normal\|crash` | Stream `Normal Diagnostic Bundle` (`bower-diagnostic-bundle-YYYYMMDD-HHMMSS.zip`, excluding crashes for `normal`) or `Crash Report Bundle` (`bower-crash-report-YYYYMMDD-HHMMSS.zip`, isolated crashes + environment metadata + log tails) |
| `POST /api/v1/system/logs/open-folder` | Open `<data_dir>/logs`, `<data_dir>/crashes`, or `<data_dir>/diagnostics-bundles` locally |
| `DELETE /api/v1/system/logs/clear?target=logs\|crashes\|all` | Prune routine logs, crash snapshots, or both on demand |

In the `/settings` UI (and Electron tray menu), users can inspect live logs/crashes, open the logs or crash reports directories directly, adjust retention caps, or download either a **Normal Diagnostic Bundle** or an isolated **Crash Report Bundle**.

---

## 8. CI/CD & Trunk-Based Release Pipeline (`.github/workflows/`)

Bower follows **Trunk-Based Development**: short-lived `feat/*` and `fix/*` branches off `main`, merged back to `main` via pull requests.

- **Continuous Integration (`ci.yml`, triggers on push/PR to `main`)**:
  - `server-test` (`ubuntu-latest`): installs Python 3.12 via `uv`, runs `uv sync --directory apps/server` and `uv run --directory apps/server --with pytest --with httpx pytest -v`.
  - `web-build` (`ubuntu-latest`): installs `@bower/web`, runs strict `npm --prefix apps/web run typecheck`, and verifies `npm run build` (`next build` standalone).
  - `desktop-check` (`windows-latest`): compiles Python scripts (`pyinstaller_entry.py`, `generate-icon.py`), runs `node --check` on desktop scripts (`main.cjs`, `preload.cjs`, `bower-desktop.mjs`, `build-release.mjs`), and verifies unpacked Electron staging (`--dir`).
- **Windows Release Pipeline (`release.yml`, triggers on `v*` tag push or manual `workflow_dispatch`)**:
  - Runs backend tests + frontend typecheck, builds the standalone Windows bundle with PyInstaller (`node scripts/build-release.mjs --with-pyinstaller --version=...`), verifies `release/Bower-Setup-Windows-x64-v<version>.exe`, `release/Bower-Portable-Windows-x64-v<version>.zip`, and `release/bower-extension-chrome-edge-v<version>.zip`, and attaches them to a GitHub Release on `v*` tags.
