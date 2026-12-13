# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Bower 2.0 is a local-first visual inspiration archive, AI reverse-prompting studio, and standalone Windows desktop application. Users capture images (global `Ctrl+V`, drag-and-drop, upload, or Chromium MV3 extension), organize boards, and run multi-provider AI vision analysis to extract bilingual summaries, reverse prompts, style tags, and hex color palettes.

The stack is **Next.js 15 App Router + Tailwind CSS v4 + SmoothUI/KokonutUI + `motion/react` (frontend)**, **Python FastAPI + SQLite + SHA-256 CAS (backend)**, and **Electron 45 + PyInstaller + `electron-builder` (Windows desktop shell)**.

## Development Commands

### Install dependencies
```bash
npm run sync:server                  # Create/update apps/server/.venv via uv (requires uv)
npm run install:web                  # Install @bower/web frontend deps
npm install --prefix apps/desktop    # Install Electron desktop shell & electron-builder deps
```

### Start dev servers & desktop shell
```bash
npm run dev          # Concurrent FastAPI (8000) + Next.js (3000)
npm run dev:server   # FastAPI backend only on http://127.0.0.1:8000
npm run dev:web      # Next.js frontend only on http://127.0.0.1:3000
npm run desktop      # Launch Electron desktop shell (add -- --web for Edge/Chrome --app)
```

OpenAPI docs are available at `http://127.0.0.1:8000/docs` when the server is running.

### Frontend typecheck & production build
```bash
npm --prefix apps/web run typecheck  # Strict TypeScript check (`tsc --noEmit` in apps/web; or `npm run typecheck:web`)
npm run build                        # Next.js standalone production build (`node scripts/build-release.mjs --web-only`)
```
> Note: `apps/web/package.json` defines `"lint": "next lint"`, though standalone ESLint configuration is not bundled in `apps/web/`.

### Windows desktop & release packaging
```bash
npm run build:release                              # Stage Next.js standalone + ICO + extension ZIP + Electron package
node scripts/build-release.mjs --with-pyinstaller  # Full release build including frozen bower-server.exe
npm --prefix apps/desktop run pack:win             # Run electron-builder for Windows x64 NSIS + portable ZIP
```

### Backend tests
`apps/server/pyproject.toml` lists runtime dependencies only, so pass `--with pytest --with httpx` via `uv`:
```bash
uv run --directory apps/server --with pytest --with httpx pytest -v
uv run --directory apps/server --with pytest --with httpx pytest tests/test_inspirations_api.py
uv run --directory apps/server --with pytest --with httpx pytest tests/test_inspirations_api.py::test_name
```

## Environment Variables

### Runtime & Packaging Overrides (Backend / Desktop)
- `BOWER_DATA_DIR`: Overrides the data root containing `meta.db` and `store/` (defaults to `<repo_root>/data` in dev, or `%LOCALAPPDATA%\Bower\data` when packaged on Windows).
- `BOWER_EXTENSION_SOURCE_DIR`: Overrides the unpacked `browser-extension/` directory served by `/api/v1/system/*` (defaults to `<repo_root>/browser-extension` in dev, or `resources/browser-extension` when packaged).
- `BOWER_HOST` / `BOWER_PORT`: Override backend bind host/port in `apps/server/pyinstaller_entry.py`.

### AI Providers (`apps/server/.env` — see `.env.example`)
AI provider config is managed via the in-app settings UI at `/settings/ai` (persisted locally in SQLite with masked reads). Legacy environment variables remain supported as fallback:

| Provider | `BOWER_AI_PROVIDER` | Key var | Model var |
|----------|---------------------|---------|-----------|
| OpenAI | `openai` | `BOWER_OPENAI_API_KEY` | `BOWER_OPENAI_MODEL` (`gpt-4.1-mini`) |
| Anthropic | `anthropic` | `BOWER_ANTHROPIC_API_KEY` | `BOWER_ANTHROPIC_MODEL` (`claude-3-5-haiku-latest`) |
| Google AI Studio | `google` | `BOWER_GOOGLE_API_KEY` or `BOWER_GEMINI_API_KEY` | `BOWER_GOOGLE_MODEL` or `BOWER_GEMINI_MODEL` (`gemini-2.5-flash`) |
| ByteDance Volcano / Ark | `volcengine` | `BOWER_VOLCENGINE_API_KEY` or `BOWER_ARK_API_KEY` | `BOWER_VOLCENGINE_MODEL` or `BOWER_ARK_MODEL` |

OpenAI also accepts `BOWER_OPENAI_BASE_URL` for proxy/compatible endpoints.

### Frontend (`apps/web/.env.local`)
```env
NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:8000/api/v1
```

## Architecture

### Monorepo layout
- `apps/web/` — Next.js 15 App Router frontend (`output: "standalone"`, `images: { unoptimized: true }`)
- `apps/server/` — Python FastAPI backend + SQLite (`meta.db`) + SHA-256 CAS (`store/`) + PyInstaller entrypoint (`pyinstaller_entry.py`)
- `apps/desktop/` — Electron 45 Windows desktop wrapper (`main.cjs`, `preload.cjs`, `electron-builder.yml`)
- `browser-extension/` — Chromium Manifest V3 extension (`v0.2.0`) for Chrome and Microsoft Edge
- `packaging/` — Pure-Python multi-resolution `.ico` generator (`generate-icon.py`) and `BowerLogo.ico`
- `scripts/` — Dev/desktop/release orchestrators (`dev.mjs`, `bower-desktop.mjs`, `build-release.mjs`)
- `docs/Architecture.md` — Authoritative Bower 2.0 system architecture
- `docs/DesignSystem.md` — Apple Studio Light & Pro Display Dark design tokens, font stacks, glass & motion specs

### Backend layers (`apps/server/app/`)
```text
api/routes/        → HTTP endpoints (inspirations, image_analysis, boards, account, settings_ai, settings_preferences, system_hub, system_logs)
services/          → Business logic (inspirations.py, image_analysis.py, diagnostics.py, ai_settings.py, boards.py, preferences.py, account.py)
db/sqlite.py       → sqlite3 connections (PRAGMA foreign_keys = ON), BOWER_DATA_DIR resolution, startup migrations
storage/local_files.py → Content-addressable file store (SHA-256 sharded paths under <data_dir>/store/)
models/            → Python dataclasses (internal records)
schemas/           → Pydantic schemas (API validation + envelope serialization)
errors.py          → AppError class with status_code, SCREAMING_SNAKE_CASE code, and message
main.py            → FastAPI app, /health, /ws/events, CORS, /api/v1 router registration
```

All `/api/v1/*` routes return envelopes: `{ "data": ... }` for success, `{ "error": { "code": "...", "message": "..." } }` for errors (unhandled server exceptions write redacted crash snapshots and return `500` with `INTERNAL_SERVER_ERROR` and `request_id`).
System hub endpoints under `/api/v1/system`: `GET /extension-info`, `GET /extension-download`, `POST /open-browser-extensions`, and `POST /seed-demo`.
Diagnostics & observability endpoints under `/api/v1/system/logs`: `GET /settings`, `PUT /settings`, `POST /ingest` (`frontend` / `extension` / `desktop` / `backend`), `GET /entries`, `POST /crash-test`, `GET /export` (`bundle_type=full|normal|crash`), `POST /open-folder` (`logs` / `crashes` / `bundles`), and `DELETE /clear` (`logs` / `crashes` / `all`).

### Observability & Crash Isolation (`<data_dir>/logs/` vs `<data_dir>/crashes/`)
- Routine telemetry and runtime logs live in `<data_dir>/logs/` (configurable `log_level`, `record_diagnostics`, and `max_size_mb` size cap `10..20480` MB with automatic oldest-file pruning).
- Technical crash snapshots are isolated in `<data_dir>/crashes/` (`auto_save_crash_logs` + Electron `writeDesktopCrashSnapshot` on `uncaughtException`, `unhandledRejection`, `render-process-gone`, `child-process-gone`, and unexpected non-zero child exits, capturing 60-line tails of `desktop-main.log`, `bower-server.log`, and `nextjs-web.log` with 5 MiB log rotation).
- `/settings` lets users adjust retention/levels, open `<data_dir>/logs/` or `<data_dir>/crashes/` (also exposed in the Electron tray menu), inspect entries, and export a **Normal Diagnostic Bundle** or isolated **Crash Report Bundle** ZIP.

### Frontend layers (`apps/web/`)
```text
app/               → App Router pages (/inspirations, /inspirations/[id], /upload, /settings, /settings/ai)
components/        → smoothui/, kokonutui/, archive/, collections/, timeline/, diagnostics/, extension/, layout/, ui/
lib/api.ts         → Typed fetch wrapper + API endpoint functions
lib/telemetry.ts   → Client error, long-task/freeze, and route breadcrumb collector
lib/format.ts      → Date/URL formatting utilities
```

### Data flow for image upload & clipping
1. Frontend posts `multipart/form-data` to `POST /api/v1/inspirations` (or extension posts to `POST /api/v1/image-analysis/clip`).
2. Backend validates MIME type from magic bytes (`PNG` / `JPEG` / `WEBP`, max 10 MiB).
3. File is stored at `<data_dir>/store/<sha256[0:2]>/<sha256[2:4]>/<full-sha256>`.
4. Metadata is inserted into SQLite `inspirations` table and returned as `InspirationDetailEnvelope`.

### AI analysis flow
`POST /api/v1/inspirations/{id}/analyze` (or ephemeral `POST /api/v1/image-analysis/analyze`) → reads image bytes → base64 encodes → dispatches to configured provider (OpenAI Responses API / Anthropic Messages API / Google `generateContent` / Volcengine Chat Completions) → returns bilingual structured output (`summary`, `summary_en`, `summary_zh`, `prompt_en`, `prompt_zh`, `tags_en`, `tags_zh`, `colors`) → persists updated columns and `analysis_status` / `analyzed_at` in SQLite.

## Key Conventions

- **API responses** always use the envelope pattern — never return bare objects.
- **Error codes** are `SCREAMING_SNAKE_CASE` strings (e.g., `INSPIRATION_NOT_FOUND`, `FILE_TOO_LARGE`).
- **Frontend styling & motion**: Uses **Tailwind CSS v4** (`apps/web/app/globals.css`), `radix-ui` primitives, `lucide-react`, SmoothUI/KokonutUI components, and `motion/react` spring physics following `docs/DesignSystem.md`. Keep font stacks 100% offline/system-native (no external Google Fonts fetches) for deterministic desktop builds.
- **TypeScript strict mode** is enabled; avoid `any`.
- **Trunk-Based Development**: short-lived `feat/*` / `fix/*` branches off `main`, PRs back to `main` (verified by `.github/workflows/ci.yml`); push `v*` tags to trigger automated Windows GitHub Releases (`.github/workflows/release.yml`).
- **Commit messages**: Conventional Commits format — `feat(scope): description`.
