# Bower v3 架构说明

> 适用范围：`feat/v3-studio-eagle` 及其后续演进分支。
> 本文描述当前已落地的存储边界、跨进程与本地桥接协议、审美引擎、多格式媒体、组件沙盒与 AI 复刻、摄影棚左右分栏、静态导出与 AI 安全护栏。

## 1. 设计目标

Bower v3 是基于 Electron-TS 单进程底座的本地优先设计库，坚持三条不可妥协的架构约束：

1. **免登录、单机优先**：没有账号、没有云端同步与遥测依赖，断网全功能可用。
2. **数据可读、可迁移**：Vault 内所有业务实体均以明文 JSON / Markdown / 原始媒体与组件源码落盘，`schemaVersion = 1` 采用**单向兼容增量演进**（新增可选字段 + 保持 `z.strictObject` 拒收多余/敏感字段）。
3. **可重建的只有缓存**：删除 OS 缓存目录必须 100% 无损恢复；任何缓存或凭据都不得写入 Vault。

由此形成 **[P-008] Electron-TS 单进程 + Vite + React 19 + Tailwind v4 + `BowerHostBridge` 契约解耦** 与 **[P-009] 三层物理分离**，并在此之上落地 **认证加密本地桥接**、**多模态 AI 安全护栏**、**OKLCH 对比度护栏**、**幂等账本与写前预置脏态自愈**、**演练板严格隔离**、**多格式媒体管线**、**组件沙盒预览**、**AI 组件复刻/微调** 与 **摄影棚暗色光学系统**。

---

## 2. [P-009] 三层物理分离与存储边界

### 2.1 架构图

```mermaid
flowchart LR
  subgraph L1["L1 Vault（明文 SSOT，用户自选目录）"]
    V1["vault.json（starterDemoSeeded）"]
    V2["inspirations/meta/*.json（instanceUid, mediaKind, durationMs, dimensions, aiAnalysis）"]
    V3["inspirations/clip-receipts/&lt;clientClipId&gt;.json（幂等账本）"]
    V4["inspirations/blobs/xx/&lt;sha256&gt;.ext（CAS：图片 / GIF / MP4 / WebM）"]
    V5["boards/*.json"]
    V6["tastes/&lt;slug&gt;/{manifest,tokens}.json + DESIGN.md + history/"]
    V7["components/&lt;slug&gt;/{Component.tsx,meta.json}"]
  end

  subgraph L2["L2 OS Cache（SQLite v3，可随时删库重建）"]
    C1["index.sqlite（WAL + FTS5 + inspiration_colors + clip_receipts_index）"]
    C2["thumbs/xx/&lt;sha256&gt;_96|240|480|960.webp"]
    C3["component-previews/&lt;cacheKey&gt;/{index.html,bundle.js,tokens.css,preview-base.css}"]
    C4["media-probe/&lt;probeKey&gt;.json"]
  end

  subgraph L3["L3 Credentials &amp; Settings（永不入 Vault）"]
    S1["credentials/ai-keys.enc.json（OS safeStorage 加密）"]
    S2["credentials/ai-key-origins.json（boundOrigin 绑定）"]
    S3["credentials/bridge-token.enc.json（serverId + bridgeSecret 密文）"]
    S4["settings.json（bridgePort / AI 非密配置 / theme）"]
  end

  CORE["@bower/core VaultManager"]
  CORE -- "写前检 needsReconcile，读写 SSOT" --> L1
  CORE -- "统一 upsertEntityRecord / 可重建" --> L2
  CORE -- "仅密文，禁止明文入库" --> L3
  L1 -. "needsReconcile 自愈 / rebuildFromVault" .-> L2
  L2 -. "禁止反向写入 SSOT" .-> L1
```

### 2.2 三层物理路径与不变量

| 层                            | 物理位置                                                                                                                                   | 内容                                                                                    | 核心不变量                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **L1 Vault**                  | 用户选定目录                                                                                                                               | 全部业务实体明文                                                                        | 唯一事实源；`validateVaultLayoutPaths` 拦截符号链接与类型占位；严禁 `.sqlite` / 缩略图 / 密钥 |
| **L2 OS Cache**               | Windows `%LOCALAPPDATA%\Bower\cache\<vault-id>`<br/>macOS `~/Library/Caches/Bower/<vault-id>`<br/>Linux `$XDG_CACHE_HOME/Bower/<vault-id>` | SQLite v3、四档 WebP 缩略图/海报、组件预览编译产物、视频探测缓存                        | 必须位于 Vault 之外；整体删除后由 Vault 明文无损重建                                          |
| **L3 Credentials & Settings** | Electron `app.getPath("userData")`                                                                                                         | AI Key 密文、`boundOrigin`、`bridge-token.enc.json`、`settings.json`（默认主题 `dark`） | 均启用 `guardVaultDir` 边界守卫；明文凭据只在主进程内存中短暂解密                             |

### 2.3 `schemaVersion = 1` 单向兼容声明与 Vault 目录规范

```text
<vault>/
├── vault.json                              # VaultManifest（含可选 starterDemoSeeded）
├── inspirations/
│   ├── blobs/<sha256[0:2]>/<sha256>.<ext>  # CAS 内容寻址（png/jpg/webp/gif/avif/mp4/webm）
│   ├── meta/<inspiration-id>.json          # instanceUid、mediaKind/durationMs、dimensions、clientClipId、excludedFromTaste、aiAnalysis
│   └── clip-receipts/<clientClipId>.json   # 扩展剪藏 SSOT 幂等回执账本
├── boards/<slug>.json                      # 看板清单（含可选 isDemo）
├── tastes/<slug>/
│   ├── manifest.json                       # instanceUid、version、isDemo、swatchOverrides
│   ├── tokens.json                         # DTCG Tokens（discrete spacing/radius/elevation/warmth + OKLCH）
│   ├── DESIGN.md                           # 上半段由 tokens 派生；Personal Do/Don't 唯一写源；下文逐字节保留
│   └── history/<ISO 时间戳>.json           # 历史快照
└── components/<slug>/
    ├── Component.tsx                       # 唯一源码事实源（单文件 React/Tailwind/CSS）
    └── meta.json                           # 含可选 runtimeDeps/previewParams/aiReplication/publication/tags/origin
```

- **`schemaVersion = 1` 单向兼容策略**：旧文档无需迁移即可直接打开。新增字段（`instanceUid`、`dimensions`、`excludedFromTaste`、`clientClipId`、`aiAnalysis`、`starterDemoSeeded`、`isDemo`、`swatchOverrides`、`mediaKind`、`durationMs`、`frameCount`、`posterSha256`、`runtimeDeps`、`previewParams`、`aiReplication`、`publication`、`tags`、`origin` 等）均声明为**可选字段**；旧库无 `instanceUid` 的实体会在锁内写操作前由 `ensureEntityInstanceUid` 惰性补齐并原子落盘，绝不放行 `undefined === undefined` 匹配。所有 schema 继续使用 `z.strictObject`，阻断任意多余字段或密钥字段落盘。
- **可重建缓存不落 Vault**：组件编译产物、预览缓存与视频探测缓存全部位于 L2；Vault 中组件目录只保留 `Component.tsx` 与 `meta.json` 两份干净文件。

---

## 3. 会话隔离、一致性自愈与演练板保护

### 3.1 会话与乐观锁不变量（[B3] / [B4]）

| 标识符 / 状态         | 生成规则与用途                                                               | 校验位置                                                                                            |
| --------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `vaultInstanceKey`    | `sha256(vaultId + "\0" + canonicalVaultRealPath)`，区分同 `vaultId` 磁盘副本 | `VaultManager.open`、IPC `session` 校验、桥接 `X-Bower-Target-Vault`                                |
| `vaultEpoch`          | 进程级单调递增整数，每次切库/重开递增，防旧渲染帧与并发回写串库              | `VaultEvent`、`VaultSessionRefSchema`                                                               |
| `instanceUid`         | 新建/重建实体分配新 UUIDv4，防止“同会话同 ID/Slug 删后重建”误写新实体        | `applyTasteAiProposal`、`applyInspirationAiAnalysis`、`applyComponentAiProposal`、`upsertComponent` |
| `version`             | Taste 与 Component 每次 `upsert` 与 AI 采纳严格递增                          | `UpsertTasteInputSchema`、`UpsertComponentInputSchema`、AI 采纳契约                                 |
| `demoClearGeneration` | 清空/恢复演练板单调代数，绑定撤销恢复三元组                                  | `clearDemoBoard` / `restoreDemoBoard`                                                               |

### 3.2 写前预置脏态自愈与幂等剪藏（[B4]）

- **写前预置脏态（Fail-Closed）**：多步写入口进入 `runWithContextLock` 时，首先在首个权威落盘前把 `ctx.needsReconcile = true`，仅当全部 SSOT 文件、回执与 SQLite 均成功后置 `false`。若此前写入中途异常导致 `ctx.needsReconcile === true`，下一次写入口自动执行 `reconcileAuthoritativeState(ctx)`：从 SSOT `inspirations/meta/*.json` 补齐缺失的 `clip-receipts/*.json` 并重同步 SQLite，若检测到同 `clientClipId` 冲突保留原件并抛 `VAULT_CONFLICT_DETECTED`。自愈失败直接拒写抛出 `VAULT_RECOVERY_REQUIRED`；自愈成功则发出一次 `vault:reconciled`。
- **扩展剪藏幂等（SSOT 优先）**：`importExtensionClip` 先比对 `clientClipId` 与实际计算的 `contentSha256`（同键异摘要抛 `IDEMPOTENCY_KEY_CONFLICT`）；再查 `clip-receipts/<clientClipId>.json` 命中即返回 `idempotentHit: true`；未命中时仅在活跃个人资产（`isDemo !== true && status !== "archived"`）范围去重，否则新建个人资产并原子写 `meta` + `clip-receipt`。
- **个人首图自动初始化 Taste（[T-B1]）**：导入首张个人素材且 Vault 尚无非 Demo Taste 时，在同锁事务内静默生成 `my-taste`（「我的审美」，`isDemo: false`），基于该素材确定性聚色即时派生 OKLCH Tokens 与 `DESIGN.md`。

### 3.3 SQLite v3 索引引擎与确定性聚色

- **`INDEX_SCHEMA_VERSION = 3`**：保留“候选库准备完成后替换”的原子重建不变量；`inspirations_index` 新增 `media_kind` / `mime_type` / `duration_ms` 列并支持 SQL 级 `mediaKind` 过滤；保留 `clip_receipts_index`、`inspiration_colors (l, a, b)` 联合索引与包含 `dimensions`、`aiAnalysis.{summary, suggestedTags}` 的 `search_fts`。
- **S2 单写源同步**：单实体 `sync*File`、增量 `reconcileFromVault` 与全量 `rebuildFromVault` 共用 `upsertEntityRecord` / `deleteEntityRecord`，保证 3 种同步路径字段完全一致。旧版本索引打开时走 schema mismatch 事务重建，删除缓存后可全量无损恢复。
- **OKLab 色彩筛选**：`filterInspirationsByColor` 先用 `[targetLab ± radius]` 边界框命中 `idx_inspiration_colors_lab` 预筛，再按每张图最接近色块的欧氏平方距离 `min_d2` 聚合与排序；视频/GIF 从海报或首帧提取同结构调色板。
- **确定性聚色**：`inspectAndGenerateThumb` 使用 `sharp(..., { limitInputPixels: 40_000_000, pages: 1 })` 在同一次解码下并行输出 96/240/480/960 WebP 与 `<= 64×64` RGBA 像素，运行零随机最远点 OKLab K-Means++（`K = 6`，聚类间距 `< 0.055` 合并），输出 5–6 个 `oklch(...)` 色块。

### 3.4 演练板隔离（[B5]）

- 固定种子 ID：`starter-demo`、`starter-demo-taste`、`demo-insp-01..05`、`demo-action-bar`、`demo-editorial-card`、`demo-metric-card`。
- `clearDemoBoard()` 先将 `starterDemoSeeded: true` 写入 `vault.json` 防止重启重复播种，再核验 `isDemo === true` 演练板集合并先从个人灵感解绑引用后删除演练实体，最后按全库 `meta` 重算引用计数回收未共享 Blob。
- `restoreDemoBoard(input?)` 核验可选撤销三元组后，在落盘前预检所有固定种子目标路径：**只要任一目标被 `isDemo !== true` 个人资产占用即整组零写入跳过并返回 `DEMO_SEED_OCCUPIED`**。

---

## 4. 多格式媒体管线（GIF / MP4 / WebM）

- **魔数与格式**：`@bower/core` 的 `cas-store` 扩展 `KNOWN_MEDIA_EXTS` 与魔数检测（PNG/JPEG/WebP/GIF/AVIF + MP4 `ftyp` 白名单 + WebM EBML DocType），拒绝 MOV/MKV/未知 EBML；`mediaKind` 由魔数探测决定，绝不信任文件名。图片/GIF 上限 25 MiB，视频上限 200 MiB、时长 `<= 60s`、单边 `<= 3840px`。
- **导入双通道**：图片/GIF 走 `inspirations.importImage`（bytes / bytesBase64 / filePath）；视频走 `inspirations.importMedia({ filePath, ... })`，渲染层通过 preload 暴露的 `webUtils.getPathForFile` 取本机路径。视频由主进程隐藏沙盒窗口（`media-probe.ts`）使用 Chromium 媒体栈探测宽高/时长并抽取首帧/海报，结果缓存于 L2 `media-probe/`。
- **缩略图与播放**：GIF 用 `sharp(..., { pages: 1 })` 取首帧并补 `durationMs/frameCount`；视频用海报 JPEG 走现有 `ThumbWorkerPool`（2 workers、128 队列、ASAR unpack sharp）生成四档 WebP。网格始终只渲染 WebP 海报 `<img>`，全屏最多同时存在 1 个悬停 `<video>` 与 QuickLook 中的 1 个播放器。
- **Range 流式播放**：`bower-media://blob/<sha256>` 支持单段 `Range`（206/416）、`Accept-Ranges`、`If-Range`、`If-None-Match` 304 与 `HEAD`；继续执行 `?v=<sessionKey>` 会话隔离与切库清理 stream。宿主 CSP 同步包含 `media-src 'self' bower-media: blob:` 与 `frame-src 'self' bower-sandbox:`。

---

## 5. OKLCH 对比度护栏与 `DESIGN.md` 单向派生（[B3] / `S3`）

- **纯 TS 颜色与零依赖 Taste 引擎（`@bower/shared`）**：`@bower/shared` 配置 `"types": []`（零 `NodeJS` / `node:*` / `electron` 引用），以纯 TypeScript 实现 `sRGB ↔ linear RGB ↔ OKLab ↔ OKLCH`、保持色相与亮度的 sRGB 色域二分裁切、WCAG 2.1 对比度计算。
- **对比度与极性护栏**：
  - `deriveTasteTokens` 以 `swatchOverrides.background` 明度判定表面极性（`L < 0.52` 为暗色表面配浅字，`L >= 0.52` 为亮色表面配深字）；`neutralWarmth` 仅施加 `C <= 0.014` 微弱色温偏置，**绝不翻转明暗极性**；
  - 按钮/胶囊 `accent.primary` 100% 保留选定原色（绝不强行压暗亮黄或荧光绿），`accent.fg` 在深墨与亮白中自动择高对比度翻转（`>= 4.5:1`）；
  - 文本强调色 `accent.text` 与次级文字色 `text.secondary` 独立沿固定色相 `H` 二分调整 `L` 并执行 sRGB 裁切直至相对 `bg.surface` 达到 `>= 4.5:1`，输出可审计 `contrastAudit` 与可直接复制的 `:root` CSS Variables。
- **S3 `Personal Do / Don't` 单写源与逐字节保留**：`Personal Do / Don't` 仅以 `DESIGN.md` 标记下方 `## Personal Do` / `## Personal Don't` 作为唯一写源（`manifest.json` 不再冗余存 `personalRules`）。`renderTasteDesignMd` 在 Token 更新时**仅重建标记上半段派生区**，对 `DESIGN_MD_DERIVED_END` 之后的换行风格（CRLF/LF）、行尾空格与末尾空行做**零裁剪原样逐字节保留**。

---

## 6. 认证加密本地桥接（[B1] & 浏览器扩展 v0.3.0）

```mermaid
sequenceDiagram
  participant EXT as Browser Extension (MV3)
  participant BR as ExtensionBridgeServer (127.0.0.1)
  participant CORE as VaultManager (SSOT)

  EXT->>BR: GET /v1/health（零 Vault 元数据）
  EXT->>BR: POST /v1/auth/challenge { serverId, clientNonceHex }
  BR-->>EXT: { sessionId, serverNonceHex, serverProofHex = HMAC(...) }
  Note over EXT: 常数时间验签 serverProofHex，否则零泄露中止
  EXT->>BR: POST /v1/pair/verify（或 /v1/session/open）{ sessionId, clientProofHex }
  BR-->>EXT: AEAD(kServerEnc): { vaultOpen, vaultInstanceKey, vaultLabel, pairedAt }
  EXT->>BR: POST /v1/clips + [X-Bower-Session-Id, X-Bower-Seq, X-Idempotency-Key, X-Bower-Target-Vault]
  Note over EXT,BR: 体=[12B IV][AEAD(kClientEnc, AAD, [uint32_be metaLen][metaJson][rawBytes])][16B Tag]
  BR->>CORE: 检查 Vault 匹配，写入 SSOT + clip-receipt + thumb
  BR-->>EXT: AEAD(kServerEnc): receipt 或 409 VAULT_TARGET_MISMATCH
  BR-->>EXT: GET /v1/events（AEAD(kSseEnc) SSE：仅 bridge:status / vault:availability / clip:synced）
```

- **信任与防泄露**：配对码格式 `bower-pair:v1:<port>:<serverId>:<bridgeSecret>`，`bridge-token.enc.json` 落盘于 L3。桥接仅监听 `127.0.0.1`、严格校验 `Host`、`Origin`（扩展协议且绑定已配对 `Origin`）、`X-Bower-Client: bower-extension` 与预读取配额；禁用查询参数传密、禁用 URL fallback。
- **加密与重放防护**：由 HKDF-SHA256 派生 `kClientEnc` / `kServerEnc` / `kSseEnc` 三把独立密钥；IV 采用 RFC 5116 §2.1 `[uint32_be direction][uint64_be seq]`；AAD 绑定 `bower-bridge-v1|sessionId|direction|seq|METHOD|path`；严格单调序号窗口（仅在 AEAD 验签通过后推进）。二进制帧限 `<= 25 MiB` 原始图片（总帧 `<= 26 MiB`）。
- **零内容 SSE 与瞬时轮换断开**：`BridgeSseEventSchema` 仅允许状态布尔与计数增量，严禁标题/URL/笔记；调用 `rotatePairingToken()` 时同步销毁全部会话并 `socket.destroy()` 断开旧 SSE（`< 200ms`），清除配对 `Origin` 并在 L3 轮换密钥。
- **扩展侧可靠离线队列**：MV3 扩展（已删除旧大图并瘦身图标 `< 30 KB`）将凭据限制在 `TRUSTED_CONTEXTS` 的 `chrome.storage.local`，图片字节暂存 IndexedDB `bower_outbox_v1` 并通过单事务 `claimNextDue` / `completeClaimed` 原子租约投递，仅在收到校验一致的成功回执或永久错误时移出队列，遇切库（409）或伪造服务端失败时保留队列并拒绝删队。

---

## 7. 组件 SSOT、封闭沙盒预览与静态导出

- **组件 SSOT**：每个组件仅由 `components/<slug>/{Component.tsx,meta.json}` 两份文件组成；`Component.tsx` 限单文件、`<= 64 KiB`、仅允许 `react` / `react-dom` / `lucide-react` / `motion` 白名单依赖，静态扫描拒绝相对导入、`node:*`、`electron`、`eval`、动态导入、网络与存储访问。`meta.json` 承载版本、`instanceUid`、`runtimeDeps`、`previewParams`、`aiReplication`、`publication` 等声明式字段。
- **主进程编译服务**：`preview-compiler.ts` 使用 `esbuild`（ASAR unpack）在内存中将组件编译为自包含 IIFE + 内嵌 React 运行时；`bower-runtime` 挂载到 `#preview-root` 并把 `ready` / `error` 经受控 `postMessage` 回传宿主。编译产物缓存于 L2 `component-previews/<cacheKey>/`（`index.html`、`bundle.js`、`tokens.css`、`preview-base.css`），按最小最近使用最多保留 256 项，删除缓存可重建。
- **封闭沙盒**：渲染层仅通过 `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" allow="">` 加载 `bower-sandbox://preview/<cacheKey>/index.html`，禁止 `allow-same-origin`/`srcDoc`/Node/preload/IPC。协议 handler 严格校验 64 位小写 hex 路径、执行 canonical path boundary 与 4 MiB 资源上限，并以响应头下发 `default-src 'none'`、`script-src bower-sandbox:`、`style-src bower-sandbox: 'unsafe-inline'`、`connect-src 'none'` 等 CSP；主进程 `webRequest` 纵深取消沙盒帧发出的外部网络请求。
- **一键复制与本地发布契约**：Studio 提供源码、源码 + 依赖说明 Markdown、`meta.json` 三种复制层级；`publication.{visibility,slug,freeCopyQuota,pricingTier}` 仅保存在本地，不做网络提交。
- **静态预览导出（`components.exportBundle`）**：主进程 `component-export.ts` 校验会话与 Vault 匹配、阻止导出目录落入 Vault/缓存、通过原生目录选择对话框接收目标目录（`targetDir` 可省略），复用 `PreviewCompiler` 输出 `<export>/<slug>/` 下的 `index.html`、`bundle.js`、`tokens.css`、`preview-base.css` 与含 `publication` 元数据的 `meta.json`。写入前扫描所有产物拒绝本机绝对路径与疑似凭据；`index.html` 仅引用同目录相对资源，可离线通过 `file://` 打开且不发起任何网络请求。

---

## 8. AI 复刻、二次微调与审美标签闭环

- **Job 种类**：`image-analysis`、`taste-distillation`、`component-replication`、`component-refine`；主进程 `AiJobManager` 统一负责并发 2、单请求 45s、Job 总时长 90s、重试预算 4、取消/切库/关闭自动取消。
- **多模态输入**：源素材 1–4 个（图片/GIF 取首帧；视频复用关键帧与海报，最多 8 图，单图通过 `prepareImageForAi` 缩至长边 `<= 1568px` JPEG `< 1.5 MiB`）+ `brief`（`<= 500` 字）+ 个人 Taste 摘要（tokens 离散档位、`DESIGN.md` Personal Do/Don't、最近已采纳组件标签与摘要）。
- **结构化输出与编译冒烟**：响应经 Zod 校验、静态安全扫描与 `esbuild` 编译冒烟，失败时最多携带具体错误触发 1 次修复；结果仅进入作业提案，不直接写 Vault。`listJobs` 对组件任务裁剪完整源码以控制 IPC 体积。
- **采纳与二次微调**：`components.applyAiProposal` 校验会话、`proposalId`、`expectedInstanceUid`/`expectedVersion` 并发乐观锁与 `isDemo` 写回双闸，写入 `Component.tsx` + `meta.json`、`version` 递增、合并 `aestheticTags` 到 `meta.tags`、记录 `aiReplication` provenance 并广播 `component:upserted`。下一次复刻自动纳入已采纳组件标签频次摘要，形成“收集灵感 → AI 复刻 → 标签沉淀 → 下一次生成更贴近个人偏好”的本地闭环。
- **安全底座**：Provider 仅允许 `gemini`（域名锁定 `https://generativelanguage.googleapis.com`）与 `openai-compatible`（HTTPS 或显式本地回环，拒重定向/嵌入式凭据/元数据 IP），`boundOrigin` 绑定于 L3 `ai-key-origins.json`；密钥仅主进程内存短暂解密，永不入 Vault。

---

## 9. 摄影棚暗色光学系统、Eagle 左右分栏与性能守卫

- **默认摄影棚暗色**：`theme-bootstrap.js`、`settings-store.ts`（`theme` 默认 `dark`）与主进程窗口默认背景色同步锁定 `#09090B`；浅色 Direction A（`#F8F5EF` + `#002B6B`）可一键切换并保持完整可用。宿主语义变量全部位于 `--bower-host-*` 命名空间，与预览标本 `--taste-*` 严格隔离；暗色基底 `#09090B` / 面板 `#0C0C0F` / 表面 `#111115`，所有语义前景/背景对比度 `>= 4.5:1`。
- **外部光与发丝光边**：`StudioAmbientLayer`（`position: fixed; pointer-events: none; aria-hidden="true"`）使用多层径向渐变柔光箱、暗角与细颗粒叠加层；全程零 `backdrop-filter`、零 `filter: blur()`。组件与面板通过 `.studio-hairline` 1px 渐变发丝光边 + 顶部微反光 + 悬停/选中单点聚光反射实现层次。
- **AI 七彩棱镜弧光**：`.ai-rainbow-active` 采用 90–120° 低饱和珍珠棱镜 `conic-gradient` + `mask-composite: exclude` 1px 环，仅以 `@keyframes bower-studio-beam` 的 `transform: rotate()` 合成层动画驱动；`will-change: transform` 仅存在于该选择器。仅在活跃 AI Job（`queued`/`running`）时条件挂载于 `AiStatusRing` 与 Studio 状态丝带/主 AI 按钮的小尺寸圆形元素（同屏最多 2 处，绝不在列表卡片上），空闲/完成/取消/切库立即恢复静态；`prefers-reduced-motion` 下退化为零旋转静态微彩边。
- **Eagle 极简左右分栏**：左侧 `StudioSidebar`（216px，可折叠为 60px 图标栏）提供 `收集素材` 主按钮、`全部素材`、`收件箱`、`微交互与动效`、`我的组件库`、`审美基因`、画板列表（新建/重命名/删除二次确认）与底部设置/主题切换；右侧主舞台由极简顶栏（当前视图标题 + 搜索/筛选 + AI 状态环 + 命令面板入口）和主内容区（虚拟化 `InspirationWorkspace` / `ComponentStudio` 组件工作台 / `TasteWorkbench`）组成；保留 `QuickLookModal`、`InspirationInspectorDrawer`、`AiKeyDrawer`、`AiDiffDrawer`、`ConfirmDialog`、`ToastCenter`、`CommandPalette` 等抽屉与模态编排。主界面零工程黑话，技术细节仅保留在设置页高级诊断折叠区。
- **性能静态守卫**：渲染层全量扫描保持 0 `transition-all`、0 `backdrop-blur` / `backdrop-filter`、0 `setInterval`、0 `electron` / `node:*` / `@bower/core` 直接导入；新增守卫断言所有 `@keyframes` 仅使用 `transform` / `opacity` / `stroke-dasharray` 等合成层属性、`.ai-rainbow-active` 与 `will-change` 仅存在于 AI 运行态条件路径、`AiStatusRing` 空闲为静态 0%、新增光学变量仅归属 `--bower-host-*` 且双主题对比度通过 AA。虚拟化网格保持 `@tanstack/react-virtual` 固定行高 + `overscan: 2` + `content-visibility: auto`，媒体热路径零同步 fs，Toast 进度条与棱镜弧光均为纯 CSS 动画。

---

## 10. [P-008] `BowerHostBridge`、主进程安全边界与 IPC

- **IPC 通道与事件订阅**：`IPC_CHANNELS` 覆及 `app`、`events`、`vault`、`inspirations`（含 `importMedia`）、`boards`、`tastes`、`components`（含 `compilePreview`、`applyAiProposal`、`exportBundle`）、`secrets`、`ai`、`extensionBridge`；所有主进程写后事件（`vault:switched`、`vault:reconciled`、`ai:job:updated`、`component:upserted`、`extension:activity` 等）均附带 `(vaultInstanceKey, vaultEpoch)`，渲染器经 `classifyVaultEvent` 丢弃过期 epoch 事件。
- **深链双门握手（[N1]）**：主进程 `DeepLinkRouter` 使用上限 32 的有界 FIFO 队列同时等待 `did-finish-load` 与渲染器挂载后发出的 `app.signalDeepLinkReady()` 再冲刷；窗口重建自动复位就绪状态。
- **窗口与 CSP 安全**：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true`；`setWindowOpenHandler` 拒绝新窗，`will-navigate` 阻断非允许入口；主进程响应头 CSP 覆盖 `media-src`、`frame-src`、`object-src 'none'` 与 `frame-ancestors 'none'`，开发态同步放宽 Vite 入口。

---

## 11. Milestone 与延后边界

| 阶段              | 状态       | 范围                                                                                                                                                                                                                           |
| ----------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Phase 0**       | 已完成     | pnpm monorepo、三层物理分离、CAS / 缩略图、SQLite WAL+FTS5、深链 / 媒体协议、基础 Electron 壳                                                                                                                                  |
| **Phase 1**       | 已完成     | 纯 TS `@bower/shared`、OKLCH 自动极性 Taste 引擎与 `DESIGN.md` 单写源、认证加密 Loopback 桥接 + MV3 扩展 v0.3.0、`clip-receipts` 幂等与写前自愈、AI 视觉分析/审美蒸馏异步任务与 Diff 审批、3 栏工作台与 5 张演练示范 WebP 资源 |
| **Track A**       | 已完成     | GIF / MP4 / WebM 多格式媒体、MP4/WebM 魔数与视频探测海报、四档缩略图、SQLite v3 媒体列、`bower-media://` Range 206/416 与单实例播放器                                                                                          |
| **Track B**       | 已完成     | 组件 SSOT 扩展字段、`esbuild` 组件预览编译服务、`bower-sandbox://` 封闭 iframe 沙盒协议、一键复制三层级与本地发布契约                                                                                                          |
| **Track C**       | 已完成     | `component-replication` / `component-refine` AI Job、多模态输入与编译冒烟修复、采纳并发锁与 `aiReplication` provenance、审美标签沉淀闭环                                                                                       |
| **Track D**       | 已完成     | 默认摄影棚暗色光学系统（外部光层 + 发丝光边 + AI 七彩棱镜弧光）、Eagle 左右分栏与组件工作台、本地静态预览包导出、性能守卫扩展、双主题打包 GUI 冒烟                                                                             |
| **v2 公开站延后** | 明确不引入 | 账号/登录/云同步/支付/公开组件市场服务端鉴权、遥测、多框架导出、MCP/CLI Registry                                                                                                                                               |

---

## 12. 测试与质量基线

- **工作区与扩展单测**：`corepack pnpm test` 覆盖 `@bower/shared`、`@bower/core`（含 `S2`/`S3`/`N3`、`EXPLAIN QUERY PLAN` 性能基准、多格式媒体与组件契约）、`@bower/desktop`（主进程 AI / DeepLink / Bridge / 媒体协议 / 沙盒 / 静态导出单测、真实 Loopback E2E、渲染器工作台验收、摄影棚光学与性能静态守卫）以及 `browser-extension/vitest.config.ts` 扩展单测。
- **句柄与编码约定**：所有测试临时目录建立在 `os.tmpdir()` 并于 `afterEach` 关闭 HTTP Socket、SQLite 句柄后重试清理；Windows 下 `.cjs` 打包产物、`asarUnpack` 原生依赖（`sharp` / `@img` / `esbuild` / `@esbuild`）及 `extraResources`（`starter-demo/` 5 张 960×640 WebP `< 400 KB`）通过 `build:desktop:dir` 与双主题隔离 GUI 冒烟实测验证；`electron-builder` 的 `afterPack` 钩子将 Windows 打包输出中被标记为 `Low Mandatory Level` 的 `Bower.exe` 与目录提升为 `Medium` 完整性，`verify-packaged-preview.mjs` 在运行前校验打包可执行文件不为低完整性。

---

## 13. 本地开发（贡献者）

前置条件：Node.js `>= 22.14`，启用 Corepack（统一使用 `corepack pnpm`）。

```bash
corepack pnpm install
corepack pnpm dev        # 启动桌面端开发环境
corepack pnpm test       # 运行单元测试
corepack pnpm build      # 全量构建
```

架构设计（桌面与渲染解耦、三层物理存储边界、本地加密桥接与离线沙盒协议）见本文第 2、6、7、10 节。

### 13.1 账号会话存储与旧版 preload 兼容（桌面端）

- 受保护的会话清理依赖主进程原子原语 `auth.storageRemoveSessionIfMatches`（preload 暴露 `storageRemoveSessionIfMatches`）。桌面端 renderer 与 preload 必须同包升级。
- 若旧版 preload 缺少该原语，renderer 采用 fail-closed：不会回退到非原子 `removeItem` 盲删，而是保留持久化的旧会话和 `sb-*-auth-token-user`（避免误删并发新登录）；受影响用户需升级到新版桌面端，或通过显式退出登录（global sign-out / `storageClear`）后重新登录。
- 显式 `signOut({ scope: "global" })` 是用户发起的全量本地清理，与受保护本地清理共用串行链，并有意清空本账号的 session（含畸形记录）、`-user` 与 PKCE verifier；`scope: "others"` 仅撤销服务端其他会话、不删除本地会话，因此不纳入本地清理上下文。
