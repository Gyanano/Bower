import { defineConfig } from "vitepress";

export default defineConfig({
  lang: "zh-CN",
  title: "Bower",
  description: "免登录、本地优先的视觉灵感与微交互组件工作台",
  appearance: "dark",
  cleanUrls: true,
  srcExclude: ["architecture-v3.md"],
  head: [["link", { rel: "icon", type: "image/png", href: "/favicon.png" }]],
  markdown: {
    config(md) {
      const defaultImageRule = md.renderer.rules.image;
      md.renderer.rules.image = (tokens, idx, options, env, self) => {
        const rendered = defaultImageRule
          ? defaultImageRule(tokens, idx, options, env, self)
          : self.renderToken(tokens, idx, options);
        const token = tokens[idx];
        if (!token) {
          return rendered;
        }
        const classAttr = token.attrGet("class") ?? "";
        if (classAttr.split(/\s+/).includes("no-lightbox")) {
          return rendered;
        }
        let linkDepth = 0;
        for (let i = 0; i < idx; i += 1) {
          const prev = tokens[i];
          if (prev?.type === "link_open") {
            linkDepth += 1;
          } else if (prev?.type === "link_close" && linkDepth > 0) {
            linkDepth -= 1;
          }
        }
        if (linkDepth > 0) {
          return rendered;
        }
        const rawAlt = token.children
          ? self.renderInlineAsText(token.children, options, env)
          : token.content;
        const trimmedAlt = rawAlt.trim();
        const ariaLabel = md.utils.escapeHtml(
          trimmedAlt ? `放大查看截图：${trimmedAlt}` : "放大查看截图",
        );
        return `<button type="button" class="bower-shot-trigger" data-bower-lightbox-trigger aria-label="${ariaLabel}">${rendered}</button>`;
      };
    },
  },
  themeConfig: {
    logo: "/logo.png",
    siteTitle: "Bower",
    nav: [
      { text: "快速开始", link: "/guide/quick-start" },
      { text: "使用指南", link: "/guide/workflow" },
      { text: "快捷键与排查", link: "/reference/shortcuts" },
      { text: "下载桌面端", link: "https://github.com/Gyanano/Bower/releases" },
    ],
    sidebar: [
      {
        text: "起步",
        items: [
          { text: "3 分钟快速开始", link: "/guide/quick-start" },
          { text: "核心功能导览", link: "/guide/workflow" },
        ],
      },
      {
        text: "核心工作流",
        items: [
          { text: "多格式素材收集与沉浸浏览", link: "/guide/collecting-media" },
          { text: "浏览器扩展安装与配对", link: "/guide/browser-extension" },
          { text: "审美基因与实时风格标本", link: "/guide/taste-dna" },
          { text: "微交互组件工坊", link: "/guide/component-studio" },
        ],
      },
      {
        text: "数据主权与进阶",
        items: [
          { text: "本地库目录与云同步指南", link: "/guide/vault-and-sync" },
          { text: "快捷键速查表", link: "/reference/shortcuts" },
          { text: "常见问题排查（FAQ）", link: "/reference/faq" },
        ],
      },
    ],
    socialLinks: [{ icon: "github", link: "https://github.com/Gyanano/Bower" }],
    outline: {
      level: [2, 3],
      label: "本页目录",
    },
    docFooter: {
      prev: "上一篇",
      next: "下一篇",
    },
    returnToTopLabel: "回到顶部",
    sidebarMenuLabel: "目录菜单",
    darkModeSwitchLabel: "主题外观",
    lightModeSwitchTitle: "切换至浅色画廊",
    darkModeSwitchTitle: "切换至摄影棚暗色",
    search: {
      provider: "local",
      options: {
        locales: {
          root: {
            translations: {
              button: {
                buttonText: "搜索文档",
                buttonAriaLabel: "搜索文档",
              },
              modal: {
                displayDetails: "显示详细摘要",
                resetButtonTitle: "清除搜索关键词",
                backButtonTitle: "关闭搜索",
                noResultsText: "未找到相关内容：",
                footer: {
                  selectText: "选择",
                  selectKeyAriaLabel: "回车键",
                  navigateText: "切换",
                  navigateUpKeyAriaLabel: "向上箭头",
                  navigateDownKeyAriaLabel: "向下箭头",
                  closeText: "关闭",
                  closeKeyAriaLabel: "ESC 键",
                },
              },
            },
          },
        },
        miniSearch: {
          options: {
            tokenize: (text: string): string[] => {
              if (!text) return [];
              const tokens: string[] = [];
              const asciiMatches = text.match(/[a-zA-Z0-9._-]+/g);
              if (asciiMatches) {
                for (const word of asciiMatches) {
                  tokens.push(word);
                  const parts = word.match(/[a-zA-Z0-9]+/g);
                  if (parts && parts.length > 1) {
                    for (const part of parts) {
                      tokens.push(part);
                    }
                  }
                }
              }
              const cjkMatches = text.match(/[\u4e00-\u9fff]+/g);
              if (cjkMatches) {
                for (const run of cjkMatches) {
                  if (run.length === 1) {
                    tokens.push(run);
                    continue;
                  }
                  const maxGram = Math.min(4, run.length);
                  for (let n = 2; n <= maxGram; n += 1) {
                    for (let i = 0; i <= run.length - n; i += 1) {
                      tokens.push(run.slice(i, i + n));
                    }
                  }
                  if (run.length > 4) {
                    tokens.push(run);
                  }
                }
              }
              return tokens;
            },
          },
          searchOptions: {
            fuzzy: 0.2,
            prefix: true,
            boost: { title: 4, text: 2, titles: 1 },
          },
        },
      },
    },
  },
});
