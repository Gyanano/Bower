# Bower

**免登录、本地优先的视觉灵感与微交互组件工作台。**

把散落在硬盘和浏览器里的视觉参考，沉淀为个人审美基因（Taste DNA），再转化为可实时预览、可一键复制、可离线导出的 React + Tailwind 组件库。

<p align="center">
  <a href="https://bower-web-gyanano.vercel.app/">官网</a>
  ·
  <a href="https://bower-web-gyanano.vercel.app/docs"><strong>阅读完整文档（快速开始与使用指南）→</strong></a>
  ·
  <a href="https://github.com/Gyanano/Bower/releases">下载 Windows x64 桌面端（安装版 / 便携版）与浏览器扩展（macOS 桌面端包暂未发布）</a>
  ·
  <a href="https://bower-web-gyanano.vercel.app/docs/guide/browser-extension">浏览器扩展</a>
</p>

![Bower 摄影棚暗色工作台](docs/public/screenshots/hero-gallery-dark.png#gh-dark-mode-only)
![Bower 浅色画廊工作台](docs/public/screenshots/hero-gallery-light.png#gh-light-mode-only)

## 为什么是 Bower

- **多格式顺滑收集**：支持图片、GIF 悬停动效、MP4/WebM 微交互录屏（`Space` 播停）与超长网页全页丝滑纵滚；搭配免登录加密浏览器扩展，断网也能先存队列后同步。
- **1 张图提炼「审美基因」**：在更贴近人眼感知的 OKLab 色彩空间自动去重提取主色锚点，四组离散风格旋钮联动活体标本，一键复制 `DESIGN.md` / `tokens.json` 给 Cursor、Claude Code 或 Codex。
- **零密钥组件工坊**：不配 AI Key 也能手工新建、50/50「对照参考」分屏调校、在离线 Tailwind 沙盒中实时预览，并导出双击 `index.html` 即可演示的静态预览包；按需配置 Gemini / OpenAI 兼容模型（含本机 Ollama）即可开启 AI 复刻与微调。
- **数据主权完全归你**：明文文件夹（Vault 本地灵感库目录）存储，适合 iCloud / OneDrive / Git 同步；缓存与索引自动隔离在系统缓存目录，API Key 仅加密保存在系统钥匙串。

## 3 步快速开始

1. 前往 [Releases](https://github.com/Gyanano/Bower/releases) 下载并安装 Windows x64 桌面端（`.exe` 安装版或 `.zip` 便携版；免登录、打开即自动建库），也可下载浏览器扩展（`bower-extension-v0.3.0.zip`，在 Chrome / Edge 中以「加载已解压的扩展程序」方式加载，详见[浏览器扩展文档](https://bower-web-gyanano.vercel.app/docs/guide/browser-extension)）；macOS 桌面端包暂未发布，暂无 macOS 发布包。
2. 拖入你的第一批灵感图、MP4 动效或按 `Ctrl/⌘ + V` 粘贴截图，30 秒点亮顶部「我的审美名片」。
3. 进入左侧「我的组件库」，直接点击 **「+ 新建组件」** 或选素材 **「对照参考」** 编写并导出离线预览包。

查看图文并茂的 **[3 分钟快速开始](https://bower-web-gyanano.vercel.app/docs/guide/quick-start)**、**[浏览器扩展配对](https://bower-web-gyanano.vercel.app/docs/guide/browser-extension)** 与 **[云同步最佳实践](https://bower-web-gyanano.vercel.app/docs/guide/vault-and-sync)**。

## 本地开发（贡献者）

前置条件：Node.js `>= 22.14`，启用 Corepack（统一使用 `corepack pnpm`）。

```bash
corepack pnpm install
corepack pnpm dev        # 启动桌面端开发环境
corepack pnpm test       # 运行单元测试
corepack pnpm build      # 全量构建
```

深入架构设计（桌面与渲染解耦、三层物理存储边界、本地加密桥接与离线沙盒协议）请参阅 [docs/architecture-v3.md](docs/architecture-v3.md)。

### 账号会话存储与旧版 preload 兼容（桌面端）

- 受保护的会话清理依赖主进程原子原语 `auth.storageRemoveSessionIfMatches`（preload 暴露 `storageRemoveSessionIfMatches`）。桌面端 renderer 与 preload 必须同包升级。
- 若旧版 preload 缺少该原语，renderer 采用 fail-closed：不会回退到非原子 `removeItem` 盲删，而是保留持久化的旧会话和 `sb-*-auth-token-user`（避免误删并发新登录）；受影响用户需升级到新版桌面端，或通过显式退出登录（global sign-out / `storageClear`）后重新登录。
- 显式 `signOut({ scope: "global" })` 是用户发起的全量本地清理，与受保护本地清理共用串行链，并有意清空本账号的 session（含畸形记录）、`-user` 与 PKCE verifier；`scope: "others"` 仅撤销服务端其他会话、不删除本地会话，因此不纳入本地清理上下文。

## License

[MIT](LICENSE)
