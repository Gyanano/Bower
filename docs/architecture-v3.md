# Bower v3 架构说明

> 适用范围：`feat/v3-phase1-collect-taste` 及其后续演进分支。
> 本文描述 **Phase 0 + Phase 1 已落地** 的存储边界、跨进程与本地桥接协议、审美引擎与 AI 安全护栏，以及与 v1.5 延后能力的边界划分。

## 1. 设计目标

Bower v3 是基于 Electron-TS 单进程底座的本地优先设计库，坚持三条不可妥协的架构约束：

1. **免登录、单机优先**：没有账号、没有云端同步与遥测依赖，断网全功能可用。
2. **数据可读、可迁移**：Vault 内所有业务实体均以明文 JSON / Markdown / 原始图片落盘，`schemaVersion = 1` 采用**单向兼容增量演进**（新增可选字段 + 保持 `z.strictObject` 拒收多余/敏感字段）。
3. **可重建的只有缓存**：删除 OS 缓存目录必须 100% 无损恢复；任何缓存或凭据都不得写入 Vault。

由此形成 **[P-008] Electron-TS 单进程 + Vite + React 19 + Tailwind v4 + `BowerHostBridge` 契约解耦** 与 **[P-009] 三层物理分离**，并在此之上于 Phase 1 补齐 **B1 认证加密本地桥接**、**B2 多模态 AI 安全护栏**、**B3 OKLCH 对比度护栏**、**B4 幂等账本与写前预置脏态自愈** 与 **B5 演练板严格隔离**。

---

## 2. [P-009] 三层物理分离与存储边界

### 2.1 架构图

```mermaid
flowchart LR
  subgraph L1["L1 Vault（明文 SSOT，用户自选目录）"]
    V1["vault.json（starterDemoSeeded）"]
    V2["inspirations/meta/*.json（instanceUid, clientClipId, dimensions, aiAnalysis）"]
    V3["inspirations/clip-receipts/&lt;clientClipId&gt;.json（幂等账本）"]
    V4["inspirations/blobs/xx/&lt;sha256&gt;.ext（CAS）"]
    V5["boards/*.json"]
    V6["tastes/&lt;slug&gt;/{manifest,tokens}.json + DESIGN.md + history/"]
    V7["components/&lt;slug&gt;/{Component.tsx,meta.json}"]
  end

  subgraph L2["L2 OS Cache（SQLite v2，可随时删库重建）"]
    C1["index.sqlite（WAL + FTS5 + inspiration_colors + clip_receipts_index）"]
    C2["thumbs/xx/&lt;sha256&gt;_480.webp"]
  end

  subgraph L3["L3 Credentials &amp; Settings（永不入 Vault）"]
    S1["credentials/ai-keys.enc.json（OS safeStorage 加密）"]
    S2["credentials/ai-key-origins.json（boundOrigin 绑定）"]
    S3["credentials/bridge-token.enc.json（serverId + bridgeSecret 密文）"]
    S4["settings.json（bridgePort / AI 非密配置）"]
  end

  CORE["@bower/core VaultManager"]
  CORE -- "写前检 needsReconcile，读写 SSOT" --> L1
  CORE -- "统一 upsertEntityRecord / 可重建" --> L2
  CORE -- "仅密文，禁止明文入库" --> L3
  L1 -. "needsReconcile 自愈 / rebuildFromVault" .-> L2
  L2 -. "禁止反向写入 SSOT" .-> L1
```

### 2.2 三层物理路径与不变量

| 层                            | 物理位置                                                                                                                                   | 内容                                                                 | 核心不变量                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **L1 Vault**                  | 用户选定目录                                                                                                                               | 全部业务实体明文                                                     | 唯一事实源；`validateVaultLayoutPaths` 拦截符号链接与类型占位；严禁 `.sqlite` / 缩略图 / 密钥 |
| **L2 OS Cache**               | Windows `%LOCALAPPDATA%\Bower\cache\<vault-id>`<br/>macOS `~/Library/Caches/Bower/<vault-id>`<br/>Linux `$XDG_CACHE_HOME/Bower/<vault-id>` | SQLite v2、480px WebP 缩略图                                         | 必须位于 Vault 之外；整体删除后 `rebuildFromVault()` 无损恢复                                 |
| **L3 Credentials & Settings** | Electron `app.getPath("userData")`                                                                                                         | AI Key 密文、`boundOrigin`、`bridge-token.enc.json`、`settings.json` | 均启用 `guardVaultDir` 边界守卫；明文凭据只在主进程内存中短暂解密                             |

### 2.3 `schemaVersion = 1` 单向兼容声明与 Vault 目录规范

```text
<vault>/
├── vault.json                              # VaultManifest（含可选 starterDemoSeeded）
├── inspirations/
│   ├── blobs/<sha256[0:2]>/<sha256>.<ext>  # CAS 内容寻址，不含 UUID
│   ├── meta/<inspiration-id>.json          # instanceUid、dimensions、clientClipId、excludedFromTaste、aiAnalysis
│   └── clip-receipts/<clientClipId>.json   # 扩展剪藏 SSOT 幂等回执账本
├── boards/<slug>.json                      # 看板清单（含可选 isDemo）
├── tastes/<slug>/
│   ├── manifest.json                       # instanceUid、version、isDemo、swatchOverrides
│   ├── tokens.json                         # DTCG Tokens（discrete spacing/radius/elevation/warmth + OKLCH）
│   ├── DESIGN.md                           # 上半段由 tokens 派生；Personal Do/Don't 唯一写源；下文逐字节保留
│   └── history/<ISO 时间戳>.json           # 历史快照
└── components/<slug>/
    ├── Component.tsx
    └── meta.json                           # 含可选 isDemo
```

- **`schemaVersion = 1` 单向兼容策略**：Phase 0 既有文档无需迁移即可直接打开。Phase 1 新增字段（如 `instanceUid`、`dimensions`、`excludedFromTaste`、`clientClipId`、`aiAnalysis`、`starterDemoSeeded`、`isDemo`、`swatchOverrides`）均声明为**可选字段**；旧库无 `instanceUid` 的实体会在锁内写操作前由 `ensureEntityInstanceUid` 惰性补齐并原子落盘，绝不放行 `undefined === undefined` 匹配。同时所有 schema 继续使用 `z.strictObject`，阻断任意多余字段或密钥字段落盘。

---

## 3. 会话隔离、一致性自愈与演练板保护

### 3.1 会话与乐观锁不变量（[B3] / [B4]）

| 标识符 / 状态         | 生成规则与用途                                                               | 校验位置                                                             |
| --------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `vaultInstanceKey`    | `sha256(vaultId + "\0" + canonicalVaultRealPath)`，区分同 `vaultId` 磁盘副本 | `VaultManager.open`、IPC `session` 校验、桥接 `X-Bower-Target-Vault` |
| `vaultEpoch`          | 进程级单调递增整数，每次切库/重开递增，防旧渲染帧与并发回写串库              | `VaultEvent`、`VaultSessionRefSchema`                                |
| `instanceUid`         | 新建/重建实体分配新 UUIDv4，防止“同会话同 ID/Slug 删后重建”误写新实体        | `applyTasteAiProposal`、`applyInspirationAiAnalysis`                 |
| `version`             | Taste 每次 `upsert` 与 AI 采纳严格递增                                       | `UpsertTasteInputSchema`、`ApplyTasteAiProposalInputSchema`          |
| `demoClearGeneration` | 清空/恢复演练板单调代数，绑定撤销恢复三元组                                  | `clearDemoBoard` / `restoreDemoBoard`                                |

### 3.2 写前预置脏态自愈与幂等剪藏（[B4]）

- **写前预置脏态（Fail-Closed）**：多步写入口进入 `runWithContextLock` 时，首先在首个权威落盘前把 `ctx.needsReconcile = true`，仅当全部 SSOT 文件、回执与 SQLite 均成功后置 `false`。若此前写入中途异常导致 `ctx.needsReconcile === true`，下一次写入口自动执行 `reconcileAuthoritativeState(ctx)`：从 SSOT `inspirations/meta/*.json` 补齐缺失的 `clip-receipts/*.json` 并重同步 SQLite，若检测到同 `clientClipId` 冲突保留原件并抛 `VAULT_CONFLICT_DETECTED`。自愈失败直接拒写抛出 `VAULT_RECOVERY_REQUIRED`；自愈成功则发出一次 `vault:reconciled`。
- **扩展剪藏幂等（SSOT 优先）**：`importExtensionClip` 先比对 `clientClipId` 与实际计算的 `contentSha256`（同键异摘要抛 `IDEMPOTENCY_KEY_CONFLICT`）；再查 `clip-receipts/<clientClipId>.json` 命中即返回 `idempotentHit: true`；未命中时仅在活跃个人资产（`isDemo !== true && status !== "archived"`）范围去重，否则新建个人资产并原子写 `meta` + `clip-receipt`。
- **个人首图自动初始化 Taste（[T-B1]）**：导入首张个人图片且 Vault 尚无非 Demo Taste 时，在同锁事务内静默生成 `my-taste`（「我的审美」，`isDemo: false`），基于该图确定性聚色即时派生 OKLCH Tokens 与 `DESIGN.md`。

### 3.3 SQLite v2 索引引擎与确定性聚色（`S2`）

- `INDEX_SCHEMA_VERSION = 2`：保留“候选库准备完成后替换”的原子重建不变量；新增 `clip_receipts_index` 与 `inspiration_colors (l, a, b)`（联合索引 `idx_inspiration_colors_lab(l, a, b)`），并将 `dimensions` 与 `aiAnalysis.{summary, suggestedTags}` 纳入 `search_fts`。
- **S2 单写源同步**：单实体 `sync*File`、增量 `reconcileFromVault` 与全量 `rebuildFromVault` 共用 `upsertEntityRecord` / `deleteEntityRecord`，保证 3 种同步路径字段完全一致。
- **OKLab 色彩筛选**：`filterInspirationsByColor` 先用 `[targetLab ± radius]` 边界框命中 `idx_inspiration_colors_lab` 预筛，再按每张图最接近色块的欧氏平方距离 `min_d2` 聚合与排序。
- **确定性聚色**：`inspectAndGenerateThumb` 使用 `sharp(bytes, { limitInputPixels: 40_000_000, pages: 1 })` 在同一次解码下并行输出 `480px` WebP 缩略图与 `<= 64×64` RGBA 像素，运行零随机最远点 OKLab K-Means++（`K = 6`，聚类间距 `< 0.055` 合并），输出 5–6 个 `oklch(...)` 色块。

### 3.4 演练板隔离（[B5]）

- 固定种子 ID：`starter-demo`、`starter-demo-taste`、`demo-insp-01..05`、`demo-action-bar`、`demo-editorial-card`、`demo-metric-card`。
- `clearDemoBoard()` 先将 `starterDemoSeeded: true` 写入 `vault.json` 防止重启重复播种，再核验 `isDemo === true` 演练板集合并先从个人灵感解绑引用后删除演练实体，最后按全库 `meta` 重算引用计数回收未共享 Blob。
- `restoreDemoBoard(input?)` 核验可选撤销三元组后，在落盘前预检所有固定种子目标路径：**只要任一目标被 `isDemo !== true` 个人资产占用即整组零写入跳过并返回 `DEMO_SEED_OCCUPIED`**。

---

## 4. OKLCH 对比度护栏与 `DESIGN.md` 单向派生（[B3] / `S3`）

- **纯 TS 颜色与零依赖 Taste 引擎（`@bower/shared`）**：`@bower/shared` 配置 `"types": []`（零 `NodeJS` / `node:*` / `electron` 引用），以纯 TypeScript 实现 `sRGB ↔ linear RGB ↔ OKLab ↔ OKLCH`、保持色相与亮度的 sRGB 色域二分裁切、WCAG 2.1 对比度计算。
- **对比度与极性护栏**：
  - `deriveTasteTokens` 以 `swatchOverrides.background` 明度判定表面极性（`L < 0.52` 为暗色表面配浅字，`L >= 0.52` 为亮色表面配深字）；`neutralWarmth` 仅施加 `C <= 0.014` 微弱色温偏置，**绝不翻转明暗极性**；
  - 按钮/胶囊 `accent.primary` 100% 保留选定原色（绝不强行压暗亮黄或荧光绿），`accent.fg` 在深墨与亮白中自动择高对比度翻转（`>= 4.5:1`）；
  - 文本强调色 `accent.text` 与次级文字色 `text.secondary` 独立沿固定色相 `H` 二分调整 `L` 并执行 sRGB 裁切直至相对 `bg.surface` 达到 `>= 4.5:1`，输出可审计 `contrastAudit` 与可直接复制的 `:root` CSS Variables。
- **S3 `Personal Do / Don't` 单写源与逐字节保留**：`Personal Do / Don't` 仅以 `DESIGN.md` 标记下方 `## Personal Do` / `## Personal Don't` 作为唯一写源（`manifest.json` 不再冗余存 `personalRules`）。`renderTasteDesignMd` 在 Token 更新时**仅重建标记上半段派生区**，对 `DESIGN_MD_DERIVED_END` 之后的换行风格（CRLF/LF）、行尾空格与末尾空行做**零裁剪原样逐字节保留**。

---

## 5. 认证加密本地桥接（[B1] & 浏览器扩展 v0.3.0）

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

## 6. [P-008] `BowerHostBridge`、主进程安全边界与 AI 护栏

- **IPC 通道与事件订阅**：`IPC_CHANNELS` 覆及 `app`、`events`、`vault`、`inspirations`、`boards`、`tastes`、`components`、`secrets`、`ai`、`extensionBridge`；所有主进程写后事件（`vault:switched`、`vault:reconciled`、`ai:job:updated`、`extension:activity` 等）均附带 `(vaultInstanceKey, vaultEpoch)`，渲染器经 `classifyVaultEvent` 丢弃过期 epoch 事件。
- **深链双门握手（[N1]）**：主进程 `DeepLinkRouter` 使用上限 32 的有界 FIFO 队列同时等待 `did-finish-load` 与渲染器挂载后发出的 `app.signalDeepLinkReady()` 再冲刷；窗口重建自动复位就绪状态。
- **多模态 AI 安全护栏（[B2]）**：
  - Provider 仅允许 `gemini` 与 `openai-compatible`，均强制 `redirect: "error"` 阻断重定向泄露 `Authorization` / `x-goog-api-key`；
  - `gemini` 域名严格锁定 `https://generativelanguage.googleapis.com`；`openai-compatible` 仅允许 `https://` 或显式开启的本地回环（拒嵌入式凭据及 `169.254.169.254` / `fd00:ec2::254` 等元数据地址），且在设置密文时将 `boundOrigin` 写入 L3 `ai-key-origins.json`（改换 Origin 未重新保存密钥直接拒发 `AI_ENDPOINT_ORIGIN_CHANGED`）；
  - 图片由 `sharp` 限长边 `<= 1568px` JPEG 预处理（单图 `< 1.5 MiB`，蒸馏上限 8 张）；响应经 Zod 校验及至多 1 次修复；所有 `isDemo === true` 资产在主进程与核心层双闸拒绝 AI 写回（`DEMO_ASSET_READONLY_FOR_AI`）。

---

## 7. Milestone 与延后边界

| 阶段          | 状态       | 范围                                                                                                                                                                                                                                                                       |
| ------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Phase 0**   | 已完成     | pnpm monorepo、三层物理分离、CAS / 缩略图、SQLite WAL+FTS5、深链 / 媒体协议、基础 Electron 壳                                                                                                                                                                              |
| **Phase 1**   | 已完成     | 纯 TS `@bower/shared`（无 NodeJS）、OKLCH 自动极性 Taste 引擎与 `DESIGN.md` 单写源、认证加密 Loopback 桥接 + MV3 扩展 v0.3.0、`clip-receipts` 幂等与写前自愈、AI 视觉分析/审美蒸馏异步任务与 Diff 审批、3 栏桌面工作台与 5 张演练示范 WebP 资源、Windows 打包与双 GUI 冒烟 |
| **v1.5 延后** | 明确不引入 | Component Studio 在线沙盒、Taste Diff 多维对比矩阵、多轮对话编辑器、扩展 DOM 提取、MCP/CLI Registry、多框架导出、任何账号/登录/云同步系统                                                                                                                                  |

---

## 8. 测试与质量基线

- **工作区与扩展单测**：`corepack pnpm test` 串行覆盖 `@bower/shared`、`@bower/core`（含 `S2`/`S3`/`N3` 与 `EXPLAIN QUERY PLAN` 实测性能基准）、`@bower/desktop`（含主进程 AI / DeepLink / Bridge 单元测试、真实 Loopback E2E、渲染器工作台验收测试）以及 `browser-extension/vitest.config.ts` 扩展全部单测。
- **句柄与编码约定**：所有测试临时目录建立在 `os.tmpdir()` 并于 `afterEach` 关闭 HTTP Socket、SQLite 句柄后重试清理；Windows 下 `.cjs` 打包产物与 `asarUnpack` 原生依赖（`sharp` / `@img`）及 `extraResources`（`starter-demo/` 5 张 960×640 WebP `< 400 KB`）通过 `build:desktop:dir` 与双 GUI 隔离冒烟实测验证。
