---
layout: home

hero:
  name: Bower
  text: 把散落的视觉灵感，炼成你的个人设计系统与组件库
  tagline: 免登录、本地优先的桌面视觉工作台。收图与动效、1 图提炼审美基因、零密钥编写并导出可复用 React + Tailwind 组件——全部数据安静留在你的硬盘里。
  actions:
    - theme: brand
      text: 3 分钟快速开始
      link: /guide/quick-start
    - theme: alt
      text: 核心功能导览
      link: /guide/workflow
    - theme: alt
      text: 下载桌面端
      link: https://github.com/Gyanano/Bower/releases

features:
  - title: 多格式收集，顺滑如摄影棚审片
    details: 拖拽、粘贴截图或用浏览器扩展一键采图，原生支持静态图、GIF 悬停动效、MP4/WebM 视频播停与超长网页全页丝滑纵滚。断网也能流畅浏览与检索。
  - title: 1 张图点亮你的「审美基因」
    details: 基于更贴近人眼色彩感知的 OKLab 色彩空间自动去重提取主色锚点，搭配留白、圆角、层级与色温四组实时标本控制。一键复制 DESIGN.md 与 CSS 变量给 Cursor、Claude Code 或 Codex。
  - title: 零密钥可用的微交互组件工坊
    details: 无需配置 AI Key 即可手工新建、对照参考 MP4 50/50 分屏调校、在离线 Tailwind 沙盒中实时预览，并导出双击即可离线打开的静态预览包；配置密钥后还可按需 AI 复刻与微调。
---

<div class="bower-hero-showcase">
  <img
    src="/screenshots/hero-gallery-dark.png"
    alt="Bower 暗色摄影棚主工作台：顶置审美名片与多格式灵感画廊"
    class="bower-shot bower-shot-dark"
  />
  <img
    src="/screenshots/hero-gallery-light.png"
    alt="Bower 浅色画廊主工作台：暖纸编辑风格与高留白画廊"
    class="bower-shot bower-shot-light"
  />
  <p class="bower-shot-caption">
    默认打开即进入零色偏「摄影棚暗色」，一键切换至温润「浅色画廊」——点击文档右上角主题开关即可预览双色气质。
  </p>
</div>

## 从收集到代码，三步形成你的审美复利

大多数灵感工具只走到「收藏夹吃灰」就停住了。Bower 把碎片化的好看画面，串成一条顺手的本地创作链路：

| 阶段            | 你在 Bower 里做什么                                                               | 你立刻得到什么                                                                   |
| :-------------- | :-------------------------------------------------------------------------------- | :------------------------------------------------------------------------------- |
| **1. 收集素材** | 拖入文件、`Ctrl/⌘ + V` 粘贴截图，或用浏览器扩展一键剪藏网页图与 MP4 动效          | 按画板、关键词、关注维度与相似色系瞬间检索的本地视觉资产库                       |
| **2. 提炼审美** | 挑一个顺眼的主色锚点，微调留白、圆角、表面层级与纸面色温，写下 2 条个人审美原则   | 实时可见的风格标本，以及一键复制给 AI Coding 工具的 `DESIGN.md` 与 `tokens.json` |
| **3. 沉淀组件** | 在「我的组件库」对照参考素材手工编写或用 AI 复刻，并在离线沙盒里切换亮/暗画布验收 | 可直接复制进项目的 React + Tailwind 源码，以及发给队友双击即看的离线静态预览包   |

## 你的数据，只属于你

- **免登录、打开即用**：没有注册墙、没有订阅锁，安装好就能把第一张灵感拖进来。
- **明文文件夹存储**：所有灵感元信息、设计规范与组件源码均以干净的 JSON、Markdown 和 `.tsx` 存放在你自选的本地灵感库目录（Vault）中，随时用 iCloud Drive、OneDrive 或 Git 同步备份。
- **密钥永不落盘入库**：如按需启用 AI 能力，你的 API Key 只加密保存在系统钥匙串（Windows 凭据保护 / macOS Keychain），绝不写入灵感库目录。

<div class="bower-home-cta">
  <a href="/guide/quick-start" class="bower-cta-primary">立即开始 3 分钟上手 →</a>
  <a href="/guide/vault-and-sync" class="bower-cta-secondary">了解本地目录与云同步</a>
</div>
