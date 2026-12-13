# Bower

<p align="right">
  <a href="./README.md">简体中文</a> | <strong>English</strong>
</p>

<p align="center">
  <img src="./BowerLogo.png" alt="Bower logo" width="144" height="144" />
</p>

<p align="center">
  <strong>Bower 2.0</strong> — Local-first visual inspiration archive, AI reverse-prompting studio, and standalone Windows desktop app.
</p>

<p align="center">
  <a href="#tech-stack">
    <img alt="Tech Stack" src="https://img.shields.io/badge/Bower%202.0-Next.js%2015%20%7C%20FastAPI%20%7C%20Electron-0071E3?style=for-the-badge" />
  </a>
  <a href="#browser-extension">
    <img alt="Browser Extension" src="https://img.shields.io/badge/Extension-MV3%20Chrome%20%26%20Edge-5856D6?style=for-the-badge" />
  </a>
  <a href="#data--privacy">
    <img alt="Local First" src="https://img.shields.io/badge/Privacy-Local--First%20SQLite%20%2B%20CAS-30D158?style=for-the-badge" />
  </a>
  <a href="#license">
    <img alt="License MIT" src="https://img.shields.io/badge/License-MIT-1D1D1F?style=for-the-badge" />
  </a>
</p>

<p align="center">
  <a href="#overview">Overview</a> ·
  <a href="#workflows">Core Experience</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#browser-extension">Browser Extension</a> ·
  <a href="#ai-setup">AI Setup</a> ·
  <a href="#tech-stack">Tech Stack</a> ·
  <a href="#development">Development & Release</a>
</p>

---

<a id="overview"></a>

## Overview

Bower unifies scattered design screenshots, web references, and extracted color palettes inside a fast, sovereign workspace on your own machine:

- **Apple Studio Dual Theme**: Crafted in **Apple Studio Light** (`#F5F5F7`) and **Pro Display Dark** (`#0A0A0C`) using native system font stacks (`Segoe UI Variable`, `PingFang SC`, `Microsoft YaHei UI`, `SF Pro`, `Cascadia Mono`) — zero external font downloads for instant offline desktop startup.
- **Tactile Desktop Ergonomics**: Built with SmoothUI, KokonutUI, and `motion/react` spring physics — featuring an in-app `DynamicIsland` status capsule, `Ctrl+K` Spotlight Command Palette, `Space`-key Quick Look lightbox, Split-View Inspector Drawer, and 1-click **Prompt / Claude / Codex** exports.
- **Zero-Config Windows Desktop Shell**: Ships as a self-contained Electron desktop app bundling a PyInstaller-frozen backend (`bower-server.exe`) and Next.js `standalone` server (both NSIS installer and portable ZIP).

---

<a id="workflows"></a>

## What's New in Bower 2.0

| Feature / Shortcut | Description |
|---|---|
| **Global `Ctrl+V` Paste & Window Dropzone** | Paste clipboard screenshots or drop `PNG` / `JPEG` / `WEBP` images (up to 10 MiB) anywhere in the app |
| **In-App `DynamicIsland`** | Morphing top-bar capsule tracking uploads, AI analysis waveforms, clipboard copies, and extension status |
| **`Ctrl+K` Spotlight Command Palette** | Filter inspirations, boards, and hex colors, switch Light/Dark themes, jump routes, or open Extension Center |
| **Split-View Inspector & `Space` Quick Look** | Click cards to inspect side-by-side; press `Space` for full Quick Look with `←` / `→` navigation and `Esc` close |
| **1-Click AI Handoff (`CopyPromptButton`)** | Export **Copy Prompt**, **Copy for Claude** (structured Markdown brief), and **Copy for Codex** (UI spec + CSS palette tokens) |
| **6 Curated Starter References** | Auto-loads or one-click seeds 6 deterministic sample inspirations and boards on an empty library |

---

<a id="quick-start"></a>

## Quick Start

### Option 1: Standalone Windows Desktop App (Recommended, zero runtime setup)

No Python, Node.js, or `uv` installation needed. Grab the latest release from [GitHub Releases](https://github.com/Gyanano/Bower/releases):

1. **Installer**: Run `Bower-Setup-Windows-x64-v<version>.exe` (NSIS wizard with Desktop and Start Menu shortcuts).
2. **Portable ZIP**: Extract `Bower-Portable-Windows-x64-v<version>.zip` and double-click `Bower.exe`.

The Electron shell starts `bower-server.exe` and the bundled Next.js standalone server silently in the background (with OS tray support and automatic port probing), seeds 6 curated demo references if the library is empty, and stores your data under `%LOCALAPPDATA%\Bower\data`.

---

### Option 2: Developer Setup (Windows / macOS / Linux)

#### Prerequisites
- **Node.js** `22+` (with `npm`)
- **Python** `3.11+`
- **[uv](https://docs.astral.sh/uv/)** (Python environment & FastAPI runner)

#### 1. Install dependencies

```bash
npm run sync:server
npm run install:web
npm install --prefix apps/desktop   # Optional: required for Electron desktop & packaging
```

#### 2. Configure frontend environment (Web dev mode)

Create `apps/web/.env.local`:

```env
NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:8000/api/v1
```

#### 3. Run Bower locally

```bash
# Option A: Start FastAPI + Next.js together in one terminal
npm run dev

# Option B: Launch the desktop shell (Electron by default, or Edge/Chrome --app via --web)
npm run desktop
```

Or run backend and frontend in separate terminals:

```bash
npm run dev:server   # FastAPI on http://127.0.0.1:8000 (Swagger at /docs)
npm run dev:web      # Next.js on http://127.0.0.1:3000/inspirations
```

---

<a id="browser-extension"></a>

## Chrome & Edge Browser Extension (Manifest V3)

The `browser-extension/` package (`v0.2.0`) connects Chromium browsers directly to your local Bower engine:

1. **In-App Quick Install (Recommended)**: Open the **Extension Center** from Bower's top bar or Command Palette and choose Chrome or Microsoft Edge:
   - Bower calls `/api/v1/system/open-browser-extensions` to open `chrome://extensions` or `edge://extensions` alongside the unpacked `browser-extension/` directory — enable **Developer mode** and select **Load unpacked**.
   - Alternatively, download the zip bundle via `/api/v1/system/extension-download?browser=chrome|edge` or `bower-extension-chrome-edge-v<version>.zip` from GitHub Releases.
2. **Right-Click & Pro Display Dark Overlay**:
   - Select **Analyze Image** on any web image to view bilingual visual summaries, reverse prompts, and clickable hex color pills inside a frosted dark glass overlay — complete with **Copy Prompt / Copy for Claude / Copy for Codex** quick actions, SHA-256 duplicate caching, 1-click **Clip to Bower** (`POST /api/v1/image-analysis/clip`), and a direct **Open in Bower** button.
   - Click the extension popup to check live local engine health (`/health`), quick-launch **Bower Workspace** (`/inspirations`), browse recent `analysisCache` results, switch UI language, or customize `bowerApiBaseUrl`.

---

<a id="ai-setup"></a>

## AI Provider Setup (`/settings/ai`)

Configure your vision model directly inside **Settings → AI Providers** (`http://127.0.0.1:3000/settings/ai`), including one-click connection testing and masked secret persistence in SQLite:

| Provider | Notes |
|---|---|
| **OpenAI** | Responses API (supports custom proxy `base_url`) |
| **Anthropic** | Messages API vision analysis |
| **Google AI Studio** | Gemini `generateContent` structured extraction |
| **ByteDance Volcano / Ark** | Ark Chat Completions vision model |

> Legacy environment variable fallback (`BOWER_AI_PROVIDER` plus provider `BOWER_*_API_KEY` / `BOWER_*_MODEL`, see `apps/server/.env.example`) remains supported, though `/settings/ai` is recommended.

---

<a id="data--privacy"></a>

## Local Data & Privacy

- **Relational Metadata**: `<data_dir>/meta.db` (SQLite with `PRAGMA foreign_keys = ON` and automatic startup migrations for inspirations, bilingual AI fields, boards, preferences, local account, masked AI provider settings, and diagnostics settings).
- **Content-Addressable File Store (CAS)**: `<data_dir>/store/<sha256[0:2]>/<sha256[2:4]>/<sha256>`. Uploads and clips are validated via magic bytes (`PNG`, `JPEG`, `WEBP`, max 10 MiB) and deduplicated by SHA-256 digest.
- **Diagnostics Logs & Isolated Crash Vault (`/settings`)**:
  - Routine telemetry and runtime logs live in `<data_dir>/logs/` with configurable levels (`off | error | warn | info | debug | trace`), `record_diagnostics` toggle, and a `10–20480 MB` storage cap (default `1024 MB`) that rotates at 5 MiB and automatically prunes oldest logs (Electron writes `desktop-main.log`, `bower-server.log`, and `nextjs-web.log` here).
  - Crash & freeze snapshots are isolated in `<data_dir>/crashes/` (including Electron `writeDesktopCrashSnapshot` dumps on uncaught errors, renderer/child crashes, and unexpected exits), stripped of secrets and free of personal image contents or prompt inputs.
  - From `/settings` (or the Electron system tray), inspect live entries, open log/crash folders, or export either a **Normal Diagnostic Bundle** (`bower-diagnostic-bundle-*.zip`), an isolated **Crash Report Bundle** (`bower-crash-report-*.zip`), or a full archive via `/api/v1/system/logs/*`.
- **Resolved Data Root**: Uses `<repo_root>/data` in development, `%LOCALAPPDATA%\Bower\data` in packaged Windows builds, or any path set via `BOWER_DATA_DIR`.

---

<a id="tech-stack"></a>

## Tech Stack & Further Reading

- **Frontend**: Next.js `15.3` App Router, React `19`, TypeScript (strict), Tailwind CSS v4, `motion/react`, `radix-ui`, `lucide-react`
- **Backend**: Python `3.11+`, FastAPI, Uvicorn, Pydantic, `sqlite3`, PyInstaller
- **Desktop Packaging**: Electron `45` + `electron-builder` (Windows x64 NSIS Setup & Portable ZIP)
- **Architecture & Design Docs**: [`docs/Architecture.md`](./docs/Architecture.md) · [`docs/DesignSystem.md`](./docs/DesignSystem.md) · [`CONTRIBUTING.md`](./CONTRIBUTING.md)

---

<a id="development"></a>

## Testing, Building & Releases

### Verification Commands

```bash
# Backend API & storage tests (pass --with pytest --with httpx via uv)
uv run --directory apps/server --with pytest --with httpx pytest -v

# Frontend TypeScript check & Next.js standalone production build
npm --prefix apps/web run typecheck
npm run build
```

### Building the Windows Desktop Release Locally

```bash
# Full pipeline: Next.js standalone + Windows ICO + Extension ZIP + PyInstaller server + Electron installer/portable ZIP
node scripts/build-release.mjs --with-pyinstaller

# Or run the root release script (add --with-pyinstaller if freezing Python)
npm run build:release
```

### Trunk-Based Release Workflow

Bower follows **Trunk-Based Development**: short-lived `feat/*` and `fix/*` branches off `main`, merged back via PRs gated by `.github/workflows/ci.yml`. Pushing a `v*` tag (e.g., `git tag v0.2.0 && git push origin v0.2.0`) triggers `.github/workflows/release.yml` to build and publish the Windows NSIS installer, portable ZIP, and browser extension ZIP to GitHub Releases.

---

<a id="license"></a>

## License

Released under the `MIT` License. See [`LICENSE`](./LICENSE).

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=Gyanano/Bower&type=Date)](https://www.star-history.com/#Gyanano/Bower&Date)
