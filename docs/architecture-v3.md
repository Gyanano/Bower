# Bower v3 架构说明

> 适用范围：`feat/v3-clean-slate-phase0` 及其后续 Phase 分支。
> 本文描述 **Phase 0 已落地** 的工程底座与存储边界，并给出 Phase 1 / Phase 2 的边界约定。

## 1. 设计目标

Bower v3 是一次 clean-slate 重写，只有三个不可妥协的约束：

1. **免登录、单机优先**：没有账号、没有云端依赖，断网可用。用户数据是普通目录里的普通文件。
2. **数据可读、可迁移**：Vault 内所有实体都是人类可读的明文 JSON / Markdown / 原始图片，可直接用 Git、网盘、`rsync` 备份与同步。
3. **可重建的只有缓存**：删掉缓存目录必须无损恢复；反过来，任何缓存或凭据都不允许污染 Vault。

由此衍生出两条架构决策：**[P-008] Electron-TS 单进程 + Vite + React 19 + TypeScript + Tailwind v4 + `BowerHostBridge` 解耦** 与 **[P-009] 三层物理分离**。

---

## 2. [P-009] 三层物理分离（明文 SSOT Vault + OS 外置缓存 + Electron `safeStorage` 凭据）

### 2.1 架构图

```mermaid
flowchart LR
  subgraph L1["L1 Vault（SSOT，用户自选目录）"]
    V1["vault.json"]
    V2["inspirations/meta/*.json"]
    V3["inspirations/blobs/xx/&lt;sha256&gt;.ext"]
    V4["boards/*.json"]
    V5["tastes/&lt;slug&gt;/{manifest,tokens}.json + DESIGN.md + history/"]
    V6["components/&lt;slug&gt;/{Component.tsx,meta.json}"]
  end

  subgraph L2["L2 OS Cache（可重建）"]
    C1["index.sqlite（WAL + FTS5）"]
    C2["thumbs/xx/&lt;sha256&gt;_480.webp"]
  end

  subgraph L3["L3 Credentials（永不入 Vault）"]
    S1["ai-keys.enc.json（OS safeStorage 加密）"]
  end

  CORE["@bower/core 存储引擎"]
  CORE -- "读写唯一事实源" --> L1
  CORE -- "可随时删除重建" --> L2
  CORE -- "仅密文，不落明文" --> L3
  L1 -. "增量对账 / 全量重建" .-> L2
  L2 -. "禁止反向写入" .-> L1
```

### 2.2 三层的职责与不变量

| 层                 | 物理位置                                                                                                                                   | 内容                           | 不变量                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ | -------------------------------------------------------------------------------------- |
| **L1 Vault**       | 用户选择的任意目录                                                                                                                         | 全部业务实体（明文）           | 唯一事实源（SSOT）；文件名受 slug/id/sha256 约束；不含 `.sqlite`、不含缩略图、不含密钥 |
| **L2 OS Cache**    | Windows `%LOCALAPPDATA%\Bower\cache\<vault-id>`<br/>macOS `~/Library/Caches/Bower/<vault-id>`<br/>Linux `$XDG_CACHE_HOME/Bower/<vault-id>` | SQLite 索引、480px WebP 缩略图 | 必须位于 Vault 之外；任意时刻可整体删除；重建结果与删除前一致                          |
| **L3 Credentials** | Electron `app.getPath("userData")/credentials`                                                                                             | AI API Key 密文                | 必须位于 Vault 之外；磁盘上只存在密文与 `keyHint`；明文只在主进程内存中短暂存在        |

### 2.3 强制的运行时护栏

| 护栏           | 实现                                                                                                   | 错误码                                           |
| -------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| 路径越界       | `assertPathInside` / `resolveSafeVaultPath`（`path.relative` + Windows 大小写归一 + NUL 字节拦截）     | `PATH_TRAVERSAL`                                 |
| 缓存落入 Vault | `assertCacheOutsideVault`（Vault 自身、子目录、`vault/../vault/...` 全部拒绝）                         | `CACHE_INSIDE_VAULT`                             |
| 非法标识符     | `SAFE_SLUG_REGEX`（1–64 位小写 slug）、`SAFE_ID_REGEX`、`SHA256_HEX_REGEX`（64 位小写 hex）            | `INVALID_SLUG` / `INVALID_ID` / `INVALID_SHA256` |
| 凭据外泄       | `EncryptedFileSecretStore` 持有 `guardVaultDir`，每条读写前复核目录边界；测试递归扫描 Vault 断言零命中 | `SECRET_STORE_UNAVAILABLE`                       |

### 2.4 Vault 目录结构规范

```text
<vault>/
├── vault.json                              # VaultManifest（strict，禁止任何额外字段）
├── inspirations/
│   ├── blobs/
│   │   └── <sha256[0:2]>/<sha256>.<ext>    # CAS：内容寻址，文件名不含 UUID
│   └── meta/
│       └── <inspiration-id>.json            # 1 灵感 = 1 明文 SSOT 文件
├── boards/
│   └── <slug>.json                          # 1 看板 = 1 文件
├── tastes/
│   └── <slug>/
│       ├── manifest.json                    # 名称、来源灵感、版本号
│       ├── tokens.json                      # DTCG 设计令牌（离散档位 + 对比度护栏）
│       ├── DESIGN.md                        # 上半段由 tokens 派生，下半段为用户自定义说明
│       └── history/<ISO 时间戳>.json         # 每次 upsert 前的令牌快照
└── components/
    └── <slug>/
        ├── Component.tsx                    # 固定化组件源码
        └── meta.json                        # 分类、来源 Taste、版本、状态
```

`vault.json` 示例：

```json
{
  "schemaVersion": 1,
  "vaultId": "550e8400-e29b-41d4-a716-446655440000",
  "name": "Bower Vault",
  "createdAt": "2026-12-14T00:00:00.000Z",
  "updatedAt": "2026-12-14T00:00:00.000Z"
}
```

要点：

- **strict schema**：所有实体使用 `z.strictObject`，多余字段直接拒收。这样 `apiKey` / `secret` / `token` 之类的凭据字段永远无法混入 Vault。
- **1 实体 1 文件**：便于 diff、便于 Git 同步、便于用户手工修复。
- **实体内不存二进制**：图片进 CAS，`meta.json` 只记录 `blobSha256` / `mimeType` / `ext` / 尺寸。
- **DESIGN.md 单向派生**：`<!-- bower:derived:start -->` 与 `<!-- bower:derived:end -->` 之间由 `tokens.json` 生成，标记之后的自定义说明在 upsert 时原样保留。

### 2.5 写路径与恢复路径

```text
导入图片
  detectImageFormat(魔数) → computeSha256 → CAS 命中？
    命中：deduplicated = true，不重复落盘
    未命中：writeFileAtomic(blobs/xx/<sha>.ext)   # .tmp.<pid>.<rand> → fsync → rename
  → 生成 480px WebP 到 OS Cache（withoutEnlargement）
  → 写 inspirations/meta/<id>.json（原子替换）
  → SQLite 同步单行 + FTS5 重建该行
```

```text
索引恢复
  reconcileFromVault()  # 增量：mtime + size 变化才解析，删除即摘除
  rebuildFromVault()    # 全量：清表后按 Vault 重新灌入（< 2000ms @ 20+ 实体）
```

删除路径：先删 `meta.json` → 摘除索引行 → 按 `computeRefCountsFromMeta()` 统计引用 → 引用计数为 0 的 blob 与对应缩略图才由 GC 回收。

---

## 3. [P-008] Electron-TS 单进程（Vite + React 19 + TypeScript + Tailwind v4）与 `BowerHostBridge` 解耦

### 3.1 架构图

```mermaid
flowchart LR
  subgraph Renderer["Renderer（sandbox: true, nodeIntegration: false）"]
    UI["React 组件"]
    HB["getHostBridge() → window.bowerBridge"]
  end

  subgraph Preload["Preload（sandbox 兼容，无 node:* 依赖）"]
    CB["contextBridge.exposeInMainWorld('bowerBridge', …)"]
    IPC["invokeIpc&lt;T&gt;(channel, …)"]
  end

  subgraph Main["Electron Main"]
    H["ipc-handlers（Zod 校验 + 可信来源校验 + IpcResult 包装）"]
    MP["media-protocol（bower-media://）"]
    DL["protocol（bower:// 深链）"]
    SS["safe-storage（Electron safeStorage → SecretCipher）"]
  end

  CORE["@bower/core：VaultManager / SqliteIndexManager / CasStore / SecretStore"]
  SHARED["@bower/shared：schema、IPC_CHANNELS、BowerHostBridge 类型"]

  UI --> HB --> CB --> IPC --> H --> CORE
  MP --> CORE
  DL --> SHARED
  SS --> CORE
  SHARED -. "唯一契约来源" .-> Renderer
  SHARED -. "唯一契约来源" .-> Main
```

### 3.2 解耦原则

1. **契约只在 `@bower/shared`**：`BowerHostBridge` 接口、`IPC_CHANNELS` 目录、输入/输出 Zod schema、`BowerError` 与 `IpcResult<T>` 信封全部集中在这里。`@bower/shared` 不得 import `node:*` 或 `electron`，因此渲染层与 preload 可以安全共享。
2. **渲染层零 Node 能力**：`contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`。渲染层只能调用 `window.bowerBridge`；构建脚本会校验 preload bundle 中除 `electron` 外不存在任何 `require(...)`。
3. **一切跨进程输入都过 Zod**：主进程 `ipc-handlers` 对每个 channel 的入参做 `strictObject` 校验，并把 `ZodError` 归一为 `VALIDATION_ERROR`；渲染层拿到的永远是 `IpcResult<T>`，失败时由 preload 反序列化为 `BowerError`。
4. **主进程是唯一特权边界**：文件系统、SQLite、`sharp`、`safeStorage`、深链、自定义协议都只在主进程。凭据 API 只返回 `{ configured, updatedAt, keyHint }`，**永不把明文密钥交给渲染层**。
5. **媒体走专用协议**：渲染层用 `bower-media://blob/<sha256>` / `bower-media://thumb/<sha256>`，由主进程校验 64 位小写 hex 后再从 CAS / OS Cache 读取，避免 `file://` 越权与任意路径读取。
6. **深链可测试**：`parseBowerDeepLink` 是纯函数（`@bower/core`），校验 scheme、动作白名单、路径段数量、`..` 与 NUL；`DeepLinkRouter` 只负责在渲染器就绪前缓冲。
7. **错误可序列化**：`BowerError` 携带稳定 `code`（如 `PATH_TRAVERSAL`、`CACHE_INSIDE_VAULT`、`BLOB_NOT_FOUND`），跨进程后仍可 `instanceof` 语义等价地还原。

### 3.3 IPC 通道分组

`IPC_CHANNELS` 按领域分组：`app` / `vault` / `inspirations` / `boards` / `tastes` / `components` / `secrets`。新增能力时先加共享契约，再加主进程 handler，最后加 preload 方法——三处必须同源。

---

## 4. Phase 里程碑边界

```mermaid
flowchart LR
  P0["Phase 0<br/>工程与存储底座"] --> P1["Phase 1<br/>桌面产品壳"] --> P2["Phase 2<br/>AI 与组件生成"]
  P0 --- P0D["monorepo / 类型 & schema / 三层存储 / SQLite+FTS5 / CAS+缩略图 / Bridge / 深链 / Win+Mac CI / 单测与架构文档"]
  P1 --- P1D["Vault 选择与切换 / 灵感导入与看板 / 全文检索 UI / Taste 编辑器与 DESIGN.md 预览 / 组件浏览"]
  P2 --- P2D["AI Provider（仅 openai-compatible、gemini）/ 从灵感提炼 Taste / 生成固定化组件 / 版本与回滚"]
```

### Phase 0 — 工程与存储底座（已完成）

- pnpm workspace + TypeScript strict + Biome + Vitest。
- `@bower/shared`：schema、校验、IPC 契约、错误模型。
- `@bower/core`：原子写、CAS、缩略图、SQLite WAL + FTS5、增量对账、全量重建、GC、凭据存储。
- `apps/desktop`：Electron 主进程 / preload / 最小渲染壳、`bower://` 深链、`bower-media://` 协议、CSP。
- Win + macOS 双平台 CI 与架构文档。

**验收线**：`typecheck` / `lint` / `test` / `build` / `build:desktop:dir` 全绿；删除 OS Cache 后 20+ 实体 100% 无损重建；API Key 在 Vault 明文文件中零命中。

### Phase 1 — 桌面产品壳

- 主界面：灵感瀑布流、看板管理、标签、FTS5 搜索（中英文与特殊字符）。
- Taste 编辑器：离散档位（spacing / radius / elevation / neutral warmth）+ 对比度护栏 + `DESIGN.md` 上下半段分离编辑。
- 组件库浏览与复制源码。

**边界**：不引入账号、云同步、联网 AI；所有功能必须离线可用。

### Phase 2 — AI 与组件生成

- Provider 严格限定为 `openai-compatible` 与 `gemini`（`AiProviderIdSchema` 只接受这两个值）。
- 从灵感集合提炼 Taste 候选、从 Taste 生成 React + Tailwind 组件草稿。
- 生成结果仍然落地为 Vault 明文文件，可 diff、可回滚。

**边界**：凭据只经 `safeStorage` 加密后存放在 L3；任何 AI 调用失败都不得阻塞本地 CRUD。

---

## 5. 2.0 归档分支说明

- 分支：`archive/v2-wip-20261116`
- 定位：v2 的未完成工作（账号体系、云端同步、旧数据模型）**冻结归档**，仅作历史参考。
- 规则：
  - 不合并回 `main`，也不从中 cherry-pick 代码；
  - 需要考古时使用 `git show archive/v2-wip-20261116:<path>` 只读查看；
  - v3 的所有实现以本仓库当前主线为准，不再兼容 v2 数据结构与接口。

---

## 6. 测试与质量基线

| 关注点        | 覆盖                                                                              |
| ------------- | --------------------------------------------------------------------------------- |
| Schema 严格性 | `VaultManifest` 拒收 `apiKey` / `secret` / `token`；实体 schema 拒收额外字段      |
| 路径安全      | `..` 逃逸、绝对路径越界、NUL 字节、空路径段、大小写归一                           |
| 缓存边界      | Vault 内部 / 等于 Vault 的缓存路径必须抛 `CACHE_INSIDE_VAULT`                     |
| CAS           | 路径严格为 `blobs/<sha[0:2]>/<sha>.<ext>`（无 UUID 后缀）；重复导入只留 1 个 blob |
| 缩略图        | 480px WebP；小图不放大；Vault 内零缩略图                                          |
| 引用计数      | 删首个引用保留 blob，删最后一个引用后 GC 清理 blob 与缩略图                       |
| 索引          | `PRAGMA journal_mode = wal`、`PRAGMA busy_timeout = 5000`                         |
| 检索          | 中文、英文、标签命中；`-` `"` `*` `:` 等特殊字符不崩溃                            |
| 对账          | 磁盘外部修改 / 删除后增量对账精准同步                                             |
| 重建          | 删除整个 cache 目录后 20+ 实体 100% 恢复且 `< 2000ms`                             |
| 凭据隔离      | 递归扫描 Vault 明文文件，API Key 零命中                                           |

所有临时目录均创建在 `os.tmpdir()` 下，并在 `afterEach` 关闭 SQLite 后递归清理，避免 Windows 上的 `EPERM` 句柄锁定。
