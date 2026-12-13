# Bower

<p align="right">
  <strong>简体中文</strong> | <a href="./README.en.md">English</a>
</p>

<p align="center">
  <img src="./BowerLogo.png" alt="Bower logo" width="144" height="144" />
</p>

<p align="center">
  <strong>Bower 2.0</strong> — 本地优先的设计灵感归档工作台、AI 视觉反推引擎与开箱即用的 Windows 桌面应用。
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
  <a href="#overview">概览</a> ·
  <a href="#workflows">核心体验</a> ·
  <a href="#quick-start">快速开始</a> ·
  <a href="#browser-extension">浏览器扩展</a> ·
  <a href="#ai-setup">AI 配置</a> ·
  <a href="#tech-stack">技术栈</a> ·
  <a href="#development">开发与构建</a>
</p>

---

<a id="overview"></a>

## 概览

Bower 将零散的截图、网页参考和配色灵感收敛到同一个本地优先工作区：

- **Apple Studio 双主题美学**：提供 **Apple Studio Light**（`#F5F5F7`）与 **Pro Display Dark**（`#0A0A0C`）视觉体系，使用 `Segoe UI Variable` / `PingFang SC` / `Microsoft YaHei UI` / `Cascadia Mono` 原生系统字体栈，无外部字体依赖，离线桌面启动零阻塞。
- **桌面级顺滑交互**：集成 SmoothUI、KokonutUI 与 `motion/react` 弹簧物理动效，提供应用内 `DynamicIsland` 状态胶囊、`Ctrl+K` Spotlight 全局命令面板、`Space` 键 Quick Look 大图预览、侧边分栏 Inspector 抽屉与一键 **Prompt / Claude / Codex** 提示词导出。
- **开箱即用 Windows 桌面端**：通过 Electron + PyInstaller 冻结后端（`bower-server.exe`）+ Next.js `standalone` 打包为独立客户端（支持 NSIS 安装包与便携 ZIP），双端数据统一保存在本机。

---

<a id="workflows"></a>

## Bower 2.0 核心体验

| 特性 / 快捷键 | 说明 |
|---|---|
| **全局 `Ctrl+V` 剪贴板秒传 & 全窗口拖拽** | 在工作区任意页面直接粘贴截图或拖入图片（`PNG` / `JPEG` / `WEBP`，最大 10 MB），即时入库 |
| **应用内灵动岛 `DynamicIsland`** | 顶栏自适应状态胶囊，实时展示上传、AI 解析波形、复制完成与扩展连接状态 |
| **`Ctrl+K` Spotlight 命令面板** | 秒搜灵感条目、画板、色板 Hex 值，快速跳转路由、切换明暗主题或打开扩展安装中心 |
| **Split-View Inspector & `Space` Quick Look** | 点击卡片展开右侧分栏属性抽屉；按 `Space` 进入沉浸式预览，支持 `←` / `→` 切换与 `Esc` 关闭 |
| **一键 AI 工程化复制 (`CopyPromptButton`)** | 支持 **Copy Prompt**、**Copy for Claude**（结构化 Markdown 参考块）与 **Copy for Codex**（含色板变量的 UI 复刻规范） |
| **6 组精选起步灵感** | 首次启动空库时自动或一键加载 6 组内置视觉参考与看板，开箱即可体验筛选与 AI 提示词复制 |

---

<a id="quick-start"></a>

## 快速开始

### 方式一：Windows 独立桌面版（推荐终端用户，零配置）

无需安装 Python、Node.js 或 `uv`，直接从 [GitHub Releases](https://github.com/Gyanano/Bower/releases) 下载最新构建：

1. **安装版**：下载 `Bower-Setup-Windows-x64-v<version>.exe`（NSIS 向导，自动创建桌面与开始菜单快捷方式）。
2. **便携版**：下载 `Bower-Portable-Windows-x64-v<version>.zip`，解压后直接运行 `Bower.exe`。

桌面端会自动在后台静默拉起 `bower-server.exe` 与内置前端服务（支持系统托盘与自动端口探测）；若当前媒体库为空，首次启动会自动写入 6 组精选演示灵感。桌面端数据默认持久化在 `%LOCALAPPDATA%\Bower\data`。

---

### 方式二：开发者源码运行（Windows / macOS / Linux）

#### 环境前置
- **Node.js** `22+`（附带 `npm`）
- **Python** `3.11+`
- **[uv](https://docs.astral.sh/uv/)**（管理 FastAPI 后端虚拟环境）

#### 1. 安装依赖

```bash
npm run sync:server
npm run install:web
npm install --prefix apps/desktop   # 如需本地运行或打包 Electron 桌面端
```

#### 2. 配置前端环境变量（Web 开发模式）

创建 `apps/web/.env.local`：

```env
NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:8000/api/v1
```

#### 3. 启动开发环境

```bash
# 方式 A：单终端一键同时启动 FastAPI + Next.js
npm run dev

# 方式 B：以桌面壳（Electron，或通过 --web 回退到 Edge/Chrome --app 窗口）启动
npm run desktop
```

也可在两个独立终端分别启动：

```bash
npm run dev:server   # FastAPI 后端：http://127.0.0.1:8000 (Swagger: /docs)
npm run dev:web      # Next.js 前端：http://127.0.0.1:3000/inspirations
```

---

<a id="browser-extension"></a>

## Chrome / Edge 浏览器扩展（Manifest V3）

`browser-extension/` 提供与本地引擎直连的 Manifest V3 扩展（`v0.2.0`）：

1. **应用内一键引导安装**（推荐）：在 Bower 顶部栏或命令面板打开 **扩展中心**，选择 Chrome 或 Microsoft Edge：
   - 应用通过 `/api/v1/system/open-browser-extensions` 自动打开 `chrome://extensions` / `edge://extensions` 并弹出解包目录，开启「开发者模式」后点击「加载已解压的扩展程序」即可完成安装。
   - 也可直接通过 `/api/v1/system/extension-download?browser=chrome|edge` 或 GitHub Releases 中的 `bower-extension-chrome-edge-v<version>.zip` 下载离线安装包。
2. **右键即用 & Pro Display Dark 浮层**：
   - 在任意网页图片上右键 **分析图片 / Analyze Image**，在半透明深色毛玻璃浮层中实时获取中英双语视觉总结、反推 Prompt 与点击即复制的 Hex 色卡，支持 **Copy Prompt / Copy for Claude / Copy for Codex** 一键导出、SHA-256 本地防重复缓存、一键 **收入 Bower**（`POST /api/v1/image-analysis/clip`）并在保存后直达工作台。
   - 点击扩展图标可在弹窗中查看本地引擎实时健康状态（`/health`）、一键打开 **Bower 工作台** (`/inspirations`)、回看最近分析缓存，以及自定义本地 API 地址。

---

<a id="ai-setup"></a>

## AI 模型配置（`/settings/ai`）

进入应用内的 **设置 → AI 提供商**（`http://127.0.0.1:3000/settings/ai`）即可配置视觉分析模型，支持连通性测试与本地 SQLite 脱敏展示：

| 提供商 | 说明 |
|---|---|
| **OpenAI** | Responses API，支持自定义兼容代理地址（`base_url`） |
| **Anthropic** | Messages API 多模态视觉解析 |
| **Google AI Studio** | Gemini `generateContent` 视觉结构化提取 |
| **火山引擎 / Ark** | ByteDance Ark Chat Completions 视觉模型 |

> 仍兼容传统环境变量回退方式（`BOWER_AI_PROVIDER` 及对应 `BOWER_*_API_KEY` / `BOWER_*_MODEL`，见 `apps/server/.env.example`），但优先推荐在 `/settings/ai` 界面管理。

---

<a id="data--privacy"></a>

## 本地存储与隐私边界

- **结构化数据库**：`<data_dir>/meta.db`（SQLite，启外键约束与启动自动迁移，保存灵感元数据、双语分析结果、画板、偏好、本地账户、脱敏后的 AI 设置与诊断配置）。
- **内容寻址图片仓库（CAS）**：`<data_dir>/store/<sha256[0:2]>/<sha256[2:4]>/<sha256>`，上传与剪藏均通过文件魔数校验（仅允许 PNG/JPEG/WEBP，单文件上限 10 MB），按 SHA-256 自动去重。
- **日志与独立崩溃保险箱（`/settings` 诊断中心）**：
  - 常规日志存放在 `<data_dir>/logs/`（支持在 `/settings` 调整 `off / error / warn / info / debug / trace` 日志级别、诊断记录开关与 `10–20480 MB` 总容量上限，超限自动按最旧文件轮转清理；Electron 桌面壳同步将 `desktop-main.log`、`bower-server.log`、`nextjs-web.log` 写入此目录）。
  - 崩溃与卡顿快照隔离保存在 `<data_dir>/crashes/`（Electron 主进程/渲染进程/子进程异常退出由 `writeDesktopCrashSnapshot` 自动落盘，所有记录自动脱敏，不包含图片内容与 API 密钥）。
  - 可在 `/settings` 一键打开日志或崩溃目录，实时查看日志流，并分别导出 **常规诊断包**（`bower-diagnostic-bundle-*.zip`）、**独立崩溃报告包**（`bower-crash-report-*.zip`）或完整诊断包（底层由 `/api/v1/system/logs/*` 与系统托盘快捷菜单支撑）。
- **默认数据目录**：开发模式下位于仓库根目录 `data/`；Windows 打包版位于 `%LOCALAPPDATA%\Bower\data`；可通过环境变量 `BOWER_DATA_DIR` 覆盖。

---

<a id="tech-stack"></a>

## 技术栈与架构索引

- **前端**：Next.js `15.3` App Router、React `19`、TypeScript（严格模式）、Tailwind CSS v4、`motion/react`、`radix-ui`、`lucide-react`
- **后端**：Python `3.11+`、FastAPI、Uvicorn、Pydantic、`sqlite3`、PyInstaller（独立可执行打包）
- **桌面壳**：Electron `45` + `electron-builder`（Windows x64 NSIS Setup & Portable ZIP）
- **设计规范与架构文档**：[`docs/Architecture.md`](./docs/Architecture.md) · [`docs/DesignSystem.md`](./docs/DesignSystem.md) · [`CONTRIBUTING.md`](./CONTRIBUTING.md)

---

<a id="development"></a>

## 开发测试与发布流水线

### 验证命令

```bash
# 后端 API 与存储测试（需 --with pytest --with httpx）
uv run --directory apps/server --with pytest --with httpx pytest -v

# 前端 TypeScript 类型检查与 Next.js standalone 生产构建
npm --prefix apps/web run typecheck
npm run build
```

### 本地构建 Windows 独立发布包

```bash
# 全流程：Next.js standalone + Windows ICO + 扩展 ZIP + Electron 安装包/便携 ZIP（加 --with-pyinstaller 冻结后端）
node scripts/build-release.mjs --with-pyinstaller

# 或使用根脚本快速生成前端与 Electron 打包产物
npm run build:release
```

### Trunk-Based Release 流程

仓库采用 **Trunk-Based Development**：从 `main` 拉取短期 `feat/*` / `fix/*` 分支并通过 PR 合回 `main`（由 `.github/workflows/ci.yml` 自动校验）。推送 `v*` 标签（如 `git tag v0.2.0 && git push origin v0.2.0`）将触发 `.github/workflows/release.yml` 自动构建并发布 Windows NSIS 安装包、便携 ZIP 与浏览器扩展 ZIP 至 GitHub Releases。

---

<a id="license"></a>

## 许可证

本仓库基于 `MIT` License 开源发布，详见 [`LICENSE`](./LICENSE)。

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=Gyanano/Bower&type=Date)](https://www.star-history.com/#Gyanano/Bower&Date)
