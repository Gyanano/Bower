# Bower v3

Bower 是一个**免登录、单机优先**的视觉灵感与设计品味工作台。

它把日常收集的视觉灵感沉淀为可检索的个人资产，再从这些灵感中提炼出稳定的审美偏好（Taste），最终把偏好固化为可复用、可复刻、可微调的 React + Tailwind 组件库。整个过程不需要账号、不依赖云端，所有数据都在你自己的磁盘上。

> 当前实现已包含：图片 / GIF / MP4 / WebM 多格式收集与播放、个人审美提炼、封闭沙盒组件预览、AI 复刻与二次微调、摄影棚默认暗色 Eagle 左右分栏工作台、组件静态预览包离线导出与 Windows 打包。

## 核心能力

1. **收集与播放**：截图、粘贴、拖入或浏览器扩展导入图片与 GIF，桌面端支持 MP4 / WebM（魔数校验、时长/尺寸上限、海报四档缩略图与 `Range 206` 流式播放），按画板（Board）与标签组织，支持全文检索与颜色筛选。
2. **沉淀审美**：把多张灵感归纳为一个 Taste（DTCG 设计令牌 + `DESIGN.md` 设计说明 + 版本历史快照），带有可量化对比度护栏与 AI 视觉解析 / 风格蒸馏审批。
3. **组件闭环**：组件以 `Component.tsx` + `meta.json` 为唯一源码事实源；主进程用 `esbuild` 预编译并在 `bower-sandbox://` 封闭 iframe 中活体预览，支持三层级复制代码、用灵感发起 AI 复刻、二次微调提案、编辑本地发布契约，以及导出离线可打开的静态预览包（`index.html` + `bundle.js` + `tokens.css` + `preview-base.css` + `meta.json`）。
4. **桌面体验**：默认摄影棚暗色（`#09090B` 哑光黑曜石基底、外部柔光反射层、1px 渐变发丝光边、AI 运行态 90–120° 七彩棱镜弧光），一键切换回 Direction A 暖纸浅色画廊；Eagle 式可折叠左右分栏主舞台集成素材画廊、组件工作台与审美基因视图。

## 架构底座与三层物理分离（`[P-008]` / `[P-009]`）

- **`[P-008]` 桌面与渲染解耦**：采用 **Electron-TS 单进程 + Vite + React 19 + TypeScript + Tailwind v4** 架构，渲染层通过类型化 **`BowerHostBridge`**（`window.bowerBridge`）与主进程通信，无任何 `electron` / `node:*` 直接依赖。
- **`[P-009]` 三层物理分离**：将 **明文 SSOT Vault**、**OS 外置缓存（`index.sqlite` / 缩略图 / 组件预览编译缓存）** 与 **Electron `safeStorage` 加密凭据** 彻底物理隔离，**互不污染**：

| 层                   | 位置                                                                                                | 内容                                                                            | 是否可重建                              |
| -------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------- |
| **L1 Vault（SSOT）** | 用户自选目录                                                                                        | `vault.json`、明文 JSON 实体、CAS 媒体 blob、Taste 令牌与 `DESIGN.md`、组件源码 | 否，唯一事实源，可直接用 Git / 网盘同步 |
| **L2 OS Cache**      | `%LOCALAPPDATA%\Bower\cache\<vault-id>`（Windows）<br/>`~/Library/Caches/Bower/<vault-id>`（macOS） | `index.sqlite`（WAL + FTS5）、四档 WebP 缩略图、组件预览编译产物、探测缓存      | 是，删掉即可全量重建                    |
| **L3 凭据**          | 系统用户数据目录（Electron `userData/credentials`）                                                 | 经 OS `safeStorage`（Windows DPAPI / macOS Keychain）加密的 AI API Key          | 否，但**永不写入 Vault**                |

硬性约束（由 `@bower/core` 在运行时强制校验）：

- 缓存与凭据目录不得位于 Vault 内（`CACHE_INSIDE_VAULT`）。
- 所有文件路径必须落在 Vault 根目录内（`PATH_TRAVERSAL`），且文件名只能是安全 slug / id / 64 位小写 hex。
- 媒体按内容寻址（`sha256`）存储，天然去重；引用计数归零后才由 GC 回收 blob 与缩略图。
- API Key 明文不会出现在任何 Vault 明文文件里（有专门的泄漏巡检测试）。
- 静态导出产物不包含本机绝对路径、密钥或 Vault 私有信息，且不发起任何外网请求。

详细设计见 [docs/architecture-v3.md](docs/architecture-v3.md)。

## 仓库结构

```
bower/
├── apps/
│   └── desktop/           # Electron 主进程 / preload / Vite + React 19 + Tailwind v4 渲染层
├── browser-extension/     # 去遥测纯净版 Chrome MV3 扩展骨架（深链采集入口）
├── packages/
│   ├── shared/            # 纯类型 + Zod schema + IPC 契约（无 Node/Electron 依赖）
│   └── core/              # 三层存储引擎：atomic-fs / CAS / SQLite / thumbnails / vault
├── docs/
│   └── architecture-v3.md
└── .github/workflows/ci.yml
```

## 本地开发

前置条件：Node.js `>= 22.14`（CI 使用 24），并启用 Corepack。仓库使用 `pnpm@10.17.1`，**裸 `pnpm` 不在 PATH 中，请统一使用 `corepack pnpm`**。

```powershell
# 安装依赖
corepack pnpm install

# 启动桌面端（先构建 shared/core，再起 vite + electron）
corepack pnpm dev
```

> Windows + PowerShell 5.1 下不要使用 bash 风格的 `&&`；需要串联命令时请分开执行，或使用 `corepack pnpm run <script>`。

### 质量门禁

```powershell
corepack pnpm typecheck   # tsc 全量类型检查（shared + core + desktop）
corepack pnpm lint        # Biome：格式 + lint + import 排序
corepack pnpm test        # Vitest 单元测试（存储引擎 / schema / 协议 / 渲染器验收）
corepack pnpm build       # 构建 shared + core + renderer + Electron main
```

### 打包

```powershell
# 生成未签名的 unpacked 目录，用于本地验证（CI 也跑这一条）
$env:CSC_IDENTITY_AUTO_DISCOVERY="false"; corepack pnpm build:desktop:dir

# 生成安装包（本地发布用）
corepack pnpm build:desktop
```

产物位于 `release/win-unpacked/Bower.exe`（Windows），`dist/renderer` 不包含 `.map` 文件，`esbuild` 与 `sharp` 原生依赖通过 `asarUnpack` 解包。CI（`.github/workflows/ci.yml`）在 **Windows + macOS** 双平台矩阵上依次执行 `typecheck → lint → test → build → build:desktop:dir`。

## 版本与分支

- `main`：稳定主线。
- `feat/**`：阶段性功能分支（当前摄影棚与多格式组件库演进位于 `feat/v3-studio-eagle`）。
- `archive/v2-wip-20261116`：v2 WIP 归档分支，只作为历史参考，**不再合并回主线**。

## 许可

[MIT](LICENSE)
