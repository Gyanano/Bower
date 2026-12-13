if (!globalThis.__BOWER_ANALYZER_CONTENT_LOADED__) {
globalThis.__BOWER_ANALYZER_CONTENT_LOADED__ = true;

const BOWER_PANEL_ID = "bower-image-analysis-panel";
const COPY_ICON = `
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d="M9 9h9v11H9z"></path>
    <path d="M6 4h9v2H8v9H6z"></path>
  </svg>
`;
const CHECK_ICON = `
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d="M9.2 16.6L4.9 12.3l1.4-1.4 2.9 2.9 8.5-8.5 1.4 1.4z"></path>
  </svg>
`;
const EXTERNAL_ICON = `
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d="M14 4h6v6h-2V7.4l-7.3 7.3-1.4-1.4L16.6 6H14V4zM5 6h6v2H7v9h9v-4h2v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z"></path>
  </svg>
`;
const PIN_ICON = `
  <svg viewBox="0 0 1024 1024" aria-hidden="true" focusable="false">
    <path d="M878.3 392.1L631.9 145.7c-6.5-6.5-15-9.7-23.5-9.7s-17 3.2-23.5 9.7L423.8 306.9c-12.2-1.4-24.5-2-36.8-2-73.2 0-146.4 24.1-206.5 72.3-15.4 12.3-16.7 35.4-2.7 49.4l181.7 181.7-215.4 215.2c-2.6 2.6-4.3 6.1-4.6 9.8l-3.4 37.2c-0.9 9.4 6.6 17.4 15.9 17.4 0.5 0 1 0 1.5-0.1l37.2-3.4c3.7-0.3 7.2-2 9.8-4.6l215.4-215.4 181.7 181.7c6.5 6.5 15 9.7 23.5 9.7 9.7 0 19.3-4.2 25.9-12.4 56.3-70.3 79.7-158.3 70.2-243.4l161.1-161.1c12.9-12.8 12.9-33.8 0-46.8zM666.2 549.3l-24.5 24.5 3.8 34.4c3.7 33.7 1 67.2-8.2 99.7-5.4 19-12.8 37.1-22.2 54.2L262 408.8c12.9-7.1 26.3-13.1 40.3-17.9 27.2-9.4 55.7-14.1 84.7-14.1 9.6 0 19.3 0.5 28.9 1.6l34.4 3.8 24.5-24.5L608.5 224 800 415.5 666.2 549.3z"></path>
  </svg>
`;

const CONTENT_TEXT = {
  zh: {
    stage_initial: "准备分析图片",
    stage_downloading: "正在读取图片数据",
    stage_cache: "正在检查缓存",
    stage_analyzing: "正在发送到 Bower AI",
    stage_finishing: "正在整理结果",
    stage_cached: "已命中缓存",
    stage_error: "分析失败",
    stage_hint: "耗时受模型和网络环境影响。",
    stage_hint_cached: "使用最近缓存的分析结果。",
    result_title: "视觉逆向解析",
    result_cached: "缓存",
    result_live: "实时",
    summary: "视觉摘要",
    prompt: "逆向 PROMPT",
    tags: "风格标签",
    colors: "色板",
    copy_prompt: "复制 Prompt",
    copy_prompt_zh: "复制中文",
    copy_prompt_en: "复制英文",
    copy_all_tags: "复制全部标签",
    copy_all_colors: "复制全部色值",
    copy_card: "复制",
    copy_hex_hint: "点击复制色值",
    clip_save: "摘录到 Bower",
    clip_saving: "正在摘录...",
    clip_saved: "已存至档案",
    clip_retry: "重试摘录",
    clip_failed: "摘录失败",
    open_bower: "打开 Bower",
    lang_zh: "中文",
    lang_en: "EN",
    pin: "固定面板",
    unpin: "取消固定",
    close: "关闭 (Esc)",
    copied: "已复制",
    empty: "暂无可显示结果",
  },
  en: {
    stage_initial: "Preparing image analysis",
    stage_downloading: "Loading image data",
    stage_cache: "Checking cache",
    stage_analyzing: "Analyzing with Bower AI",
    stage_finishing: "Formatting output",
    stage_cached: "Cache hit",
    stage_error: "Analysis failed",
    stage_hint: "Processing speed depends on model and network latency.",
    stage_hint_cached: "Loaded instantly from local analysis cache.",
    result_title: "Visual Breakdown",
    result_cached: "Cached",
    result_live: "Live",
    summary: "SUMMARY",
    prompt: "REVERSE PROMPT",
    tags: "STYLE TAGS",
    colors: "PALETTE",
    copy_prompt: "Copy Prompt",
    copy_prompt_zh: "Copy ZH",
    copy_prompt_en: "Copy EN",
    copy_all_tags: "Copy All Tags",
    copy_all_colors: "Copy Palette",
    copy_card: "Copy",
    copy_hex_hint: "Click to copy hex",
    clip_save: "Clip to Bower",
    clip_saving: "Clipping...",
    clip_saved: "Saved to Bower",
    clip_retry: "Retry Clip",
    clip_failed: "Clip failed",
    open_bower: "Open in Bower",
    lang_zh: "中文",
    lang_en: "EN",
    pin: "Pin panel",
    unpin: "Unpin panel",
    close: "Close (Esc)",
    copied: "Copied",
    empty: "No analysis result to display",
  },
};

const state = {
  requestId: null,
  uiLanguage: detectLanguage(),
  contentLanguage: detectLanguage(),
  currentStage: "initial",
  progress: 0,
  progressTimer: null,
  progressPause: false,
  lastContextImage: null,
  panel: null,
  result: null,
  cached: false,
  pinned: false,
  sourceUrl: "",
  clipState: "idle",
  clipError: "",
  clippedInspirationId: null,
};

function detectLanguage(explicitLanguage) {
  if (explicitLanguage === "zh" || explicitLanguage === "en") {
    return explicitLanguage;
  }
  return navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sanitizeColor(color) {
  const normalized = String(color || "").trim().toUpperCase();
  return /^#[0-9A-F]{6}$/.test(normalized) ? normalized : "#8E8E93";
}

function getLocalizedFields() {
  if (!state.result) {
    return {
      title: "",
      summary: "",
      prompt: "",
      tags: [],
      colors: [],
    };
  }

  const isZh = state.contentLanguage === "zh";
  const summary = isZh
    ? state.result.summary_zh || state.result.summary || state.result.summary_en || ""
    : state.result.summary_en || state.result.summary || state.result.summary_zh || "";
  const prompt = isZh
    ? state.result.prompt_zh || state.result.prompt_en || ""
    : state.result.prompt_en || state.result.prompt_zh || "";
  const rawTags = isZh
    ? state.result.tags_zh || state.result.tags_en || []
    : state.result.tags_en || state.result.tags_zh || [];
  const tags = Array.isArray(rawTags) ? rawTags.map((item) => String(item || "").trim()).filter(Boolean) : [];
  const rawColors = Array.isArray(state.result.colors) ? state.result.colors : [];
  const colors = rawColors.map((item) => sanitizeColor(item));

  return {
    title: clipTitleFromResult(),
    summary: String(summary || "").trim(),
    prompt: String(prompt || "").trim(),
    tags,
    colors,
  };
}

function getPromptCopyText(variant) {
  if (!state.result) {
    return "";
  }
  if (variant === "zh") {
    return String(state.result.prompt_zh || state.result.prompt_en || "").trim();
  }
  if (variant === "en") {
    return String(state.result.prompt_en || state.result.prompt_zh || "").trim();
  }
  const fields = getLocalizedFields();
  return fields.prompt || fields.summary;
}

function rememberContextImage(event) {
  const target = event.target instanceof Element ? event.target.closest("img") : null;
  if (!target) {
    state.lastContextImage = null;
    return;
  }

  state.lastContextImage = {
    srcUrl: target.currentSrc || target.src || "",
    filename: target.getAttribute("alt") || "",
    x: event.clientX,
    y: event.clientY,
  };
}

function findImageCandidate(srcUrl) {
  if (state.lastContextImage?.srcUrl === srcUrl) {
    return state.lastContextImage;
  }

  const images = Array.from(document.images || []);
  for (const image of images) {
    const currentSrc = image.currentSrc || image.src || "";
    if (currentSrc !== srcUrl) {
      continue;
    }

    const rect = image.getBoundingClientRect();
    return {
      srcUrl: currentSrc,
      filename: image.getAttribute("alt") || "",
      x: rect.left + Math.min(rect.width, 36),
      y: rect.top + Math.min(rect.height, 36),
    };
  }

  return null;
}

function ensurePanel() {
  if (state.panel) {
    return state.panel;
  }

  const panel = document.createElement("section");
  panel.id = BOWER_PANEL_ID;
  panel.setAttribute("aria-live", "polite");
  panel.innerHTML = `
    <div class="bower-utility-buttons">
      <button class="bower-pin" type="button" data-action="pin" aria-label="Pin">
        ${PIN_ICON}
      </button>
      <button class="bower-close" type="button" data-action="close" aria-label="Close">×</button>
    </div>
    <div class="bower-shell">
      <div class="bower-glow"></div>
      <div class="bower-compact">
        <div class="bower-status-row">
          <div class="bower-status-badge" aria-hidden="true"></div>
          <div class="bower-status-copy">
            <div class="bower-status-title"></div>
            <div class="bower-status-hint"></div>
          </div>
        </div>
        <div class="bower-progress-shell">
          <div class="bower-progress-value">0%</div>
          <div class="bower-progress-track">
            <div class="bower-progress-bar"></div>
          </div>
        </div>
      </div>
      <div class="bower-expanded">
        <div class="bower-expanded-header">
          <div class="bower-expanded-copy">
            <div class="bower-result-title-row">
              <div class="bower-result-title"></div>
              <span class="bower-result-badge"></span>
            </div>
            <div class="bower-result-subtitle"></div>
          </div>
          <div class="bower-controls">
            <button class="bower-open-bower" type="button" data-action="open-bower" hidden></button>
            <button class="bower-clip-action" type="button" data-action="clip-save"></button>
            <div class="bower-language-toggle">
              <button type="button" data-action="language" data-language="zh"></button>
              <button type="button" data-action="language" data-language="en"></button>
            </div>
          </div>
        </div>
        <div class="bower-result-content"></div>
      </div>
    </div>
  `;

  const style = document.createElement("style");
  style.textContent = `
    #${BOWER_PANEL_ID},
    #${BOWER_PANEL_ID} * {
      box-sizing: border-box;
    }

    #${BOWER_PANEL_ID} {
      position: fixed;
      z-index: 2147483647;
      width: min(372px, calc(100vw - 24px));
      opacity: 0;
      transform: translate3d(0, 16px, 0) scale(0.96);
      transform-origin: top left;
      transition:
        opacity 220ms cubic-bezier(0.22, 1, 0.36, 1),
        transform 340ms cubic-bezier(0.22, 1, 0.36, 1),
        width 340ms cubic-bezier(0.22, 1, 0.36, 1),
        max-height 340ms cubic-bezier(0.22, 1, 0.36, 1);
      pointer-events: none;
      max-height: 184px;
      color: #F5F5F7;
      text-align: left;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "Segoe UI Variable Display", "PingFang SC", "Microsoft YaHei UI", sans-serif;
      -webkit-font-smoothing: antialiased;
    }

    #${BOWER_PANEL_ID}.is-visible {
      opacity: 1;
      transform: translate3d(0, 0, 0) scale(1);
      pointer-events: auto;
    }

    #${BOWER_PANEL_ID}.is-expanded {
      width: min(580px, calc(100vw - 24px));
      max-height: min(82vh, 780px);
    }

    #${BOWER_PANEL_ID} .bower-shell {
      position: relative;
      overflow: hidden;
      border-radius: 24px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background:
        radial-gradient(circle at 12% 0%, rgba(0, 113, 227, 0.28), transparent 52%),
        radial-gradient(circle at 90% 100%, rgba(88, 86, 214, 0.14), transparent 52%),
        linear-gradient(165deg, rgba(24, 24, 29, 0.88), rgba(12, 12, 16, 0.94));
      box-shadow:
        0 28px 80px -16px rgba(0, 0, 0, 0.58),
        0 0 0 1px rgba(0, 0, 0, 0.28),
        inset 0 1px 0 rgba(255, 255, 255, 0.12);
      backdrop-filter: blur(32px) saturate(180%);
      -webkit-backdrop-filter: blur(32px) saturate(180%);
    }

    #${BOWER_PANEL_ID} .bower-glow {
      position: absolute;
      inset: -14% auto auto -10%;
      width: 240px;
      height: 240px;
      border-radius: 999px;
      background: radial-gradient(circle, rgba(0, 113, 227, 0.28), rgba(88, 86, 214, 0.14) 48%, transparent 72%);
      pointer-events: none;
      filter: blur(10px);
      transition: background 240ms ease;
    }

    #${BOWER_PANEL_ID}.is-error .bower-glow {
      background: radial-gradient(circle, rgba(255, 69, 58, 0.26), transparent 68%);
    }

    #${BOWER_PANEL_ID} .bower-utility-buttons {
      position: absolute;
      top: 14px;
      right: 14px;
      z-index: 3;
      display: grid;
      grid-auto-flow: column;
      grid-auto-columns: 28px;
      align-items: center;
      gap: 6px;
    }

    #${BOWER_PANEL_ID} .bower-pin,
    #${BOWER_PANEL_ID} .bower-close {
      width: 28px;
      height: 28px;
      margin: 0;
      display: grid;
      place-items: center;
      padding: 0;
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.08);
      color: rgba(245, 245, 247, 0.78);
      font-family: inherit;
      font-size: 16px;
      line-height: 1;
      cursor: pointer;
      opacity: 0;
      transform: translateY(-4px);
      transition:
        opacity 180ms cubic-bezier(0.22, 1, 0.36, 1),
        transform 200ms cubic-bezier(0.22, 1, 0.36, 1),
        background 160ms ease,
        color 160ms ease,
        border-color 160ms ease;
    }

    #${BOWER_PANEL_ID} .bower-pin {
      font-size: 0;
    }

    #${BOWER_PANEL_ID} .bower-pin svg {
      width: 13px;
      height: 13px;
      fill: currentColor;
    }

    #${BOWER_PANEL_ID}.is-visible:hover .bower-close,
    #${BOWER_PANEL_ID}.is-visible:hover .bower-pin,
    #${BOWER_PANEL_ID}.is-expanded .bower-close,
    #${BOWER_PANEL_ID}.is-expanded .bower-pin,
    #${BOWER_PANEL_ID}.is-pinned .bower-close,
    #${BOWER_PANEL_ID}.is-pinned .bower-pin,
    #${BOWER_PANEL_ID}.is-error .bower-close {
      opacity: 1;
      transform: translateY(0);
    }

    #${BOWER_PANEL_ID} .bower-pin.is-active {
      background: rgba(41, 151, 255, 0.22);
      border-color: rgba(41, 151, 255, 0.45);
      color: #2997FF;
      opacity: 1;
      transform: translateY(0);
    }

    #${BOWER_PANEL_ID} .bower-pin:hover,
    #${BOWER_PANEL_ID} .bower-close:hover {
      background: rgba(255, 255, 255, 0.16);
      color: #FFFFFF;
    }

    #${BOWER_PANEL_ID} .bower-compact {
      position: relative;
      z-index: 1;
      padding: 18px 20px 16px;
      transition: opacity 220ms ease, transform 320ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    #${BOWER_PANEL_ID}.is-expanded .bower-compact {
      padding-bottom: 12px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    }

    #${BOWER_PANEL_ID} .bower-status-row {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      padding-right: 76px;
    }

    #${BOWER_PANEL_ID} .bower-status-badge {
      margin-top: 4px;
      width: 9px;
      height: 9px;
      flex: none;
      border-radius: 999px;
      background: #2997FF;
      box-shadow: 0 0 0 4px rgba(41, 151, 255, 0.2);
      transition: background 200ms ease, box-shadow 200ms ease;
    }

    #${BOWER_PANEL_ID}.is-expanded .bower-status-badge {
      background: #30D158;
      box-shadow: 0 0 0 4px rgba(48, 209, 88, 0.18);
    }

    #${BOWER_PANEL_ID}.is-error .bower-status-badge {
      background: #FF453A;
      box-shadow: 0 0 0 4px rgba(255, 69, 58, 0.22);
    }

    #${BOWER_PANEL_ID} .bower-status-title {
      font-size: 14.5px;
      font-weight: 600;
      line-height: 1.35;
      letter-spacing: -0.015em;
      color: #F5F5F7;
    }

    #${BOWER_PANEL_ID}.is-error .bower-status-title {
      color: #FF6961;
    }

    #${BOWER_PANEL_ID} .bower-status-hint {
      margin-top: 4px;
      color: #98989D;
      font-size: 12px;
      line-height: 1.45;
    }

    #${BOWER_PANEL_ID} .bower-progress-shell {
      position: relative;
      margin-top: 14px;
      padding-top: 20px;
    }

    #${BOWER_PANEL_ID}.is-expanded .bower-progress-shell,
    #${BOWER_PANEL_ID}.is-error .bower-progress-shell {
      display: none;
    }

    #${BOWER_PANEL_ID} .bower-progress-value {
      position: absolute;
      top: 0;
      right: 2px;
      font-family: "Cascadia Mono", "SF Mono", "JetBrains Mono", "Consolas", monospace;
      font-size: 11px;
      font-weight: 600;
      color: #AEAEB2;
      white-space: nowrap;
    }

    #${BOWER_PANEL_ID} .bower-progress-track {
      height: 6px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.1);
      overflow: hidden;
      position: relative;
    }

    #${BOWER_PANEL_ID} .bower-progress-track::after {
      content: "";
      position: absolute;
      inset: 0;
      background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.18), transparent);
      transform: translateX(-100%);
      animation: bower-progress-sheen 1.6s linear infinite;
      pointer-events: none;
    }

    #${BOWER_PANEL_ID} .bower-progress-bar {
      height: 100%;
      width: 0%;
      border-radius: inherit;
      background: linear-gradient(90deg, #0071E3, #2997FF 52%, #5856D6);
      box-shadow: 0 0 18px rgba(0, 113, 227, 0.48);
      transition: width 220ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    #${BOWER_PANEL_ID} .bower-expanded {
      position: relative;
      z-index: 1;
      display: grid;
      gap: 14px;
      padding: 0 18px;
      opacity: 0;
      max-height: 0;
      overflow: hidden;
      transform: translateY(10px);
      transition:
        opacity 240ms cubic-bezier(0.22, 1, 0.36, 1),
        max-height 340ms cubic-bezier(0.22, 1, 0.36, 1),
        transform 340ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    #${BOWER_PANEL_ID}.is-expanded .bower-expanded {
      opacity: 1;
      max-height: min(64vh, 600px);
      transform: translateY(0);
      overflow-y: auto;
      padding: 14px 18px 20px;
    }

    #${BOWER_PANEL_ID} .bower-expanded::-webkit-scrollbar {
      width: 8px;
    }

    #${BOWER_PANEL_ID} .bower-expanded::-webkit-scrollbar-thumb {
      background: rgba(255, 255, 255, 0.16);
      border-radius: 999px;
    }

    #${BOWER_PANEL_ID} .bower-expanded-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
    }

    #${BOWER_PANEL_ID} .bower-result-title-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    #${BOWER_PANEL_ID} .bower-result-title {
      font-size: 15px;
      font-weight: 700;
      line-height: 1.35;
      letter-spacing: -0.02em;
      color: #F5F5F7;
    }

    #${BOWER_PANEL_ID} .bower-result-badge {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: 999px;
      background: rgba(41, 151, 255, 0.16);
      border: 1px solid rgba(41, 151, 255, 0.32);
      color: #70B8FF;
      font-size: 10.5px;
      font-weight: 600;
      letter-spacing: 0.02em;
    }

    #${BOWER_PANEL_ID} .bower-result-badge.is-cached {
      background: rgba(48, 209, 88, 0.14);
      border-color: rgba(48, 209, 88, 0.28);
      color: #30D158;
    }

    #${BOWER_PANEL_ID} .bower-result-subtitle {
      margin-top: 3px;
      color: #8E8E93;
      font-size: 11.5px;
      line-height: 1.45;
    }

    #${BOWER_PANEL_ID} .bower-controls {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      justify-content: flex-end;
    }

    #${BOWER_PANEL_ID} .bower-language-toggle {
      display: inline-flex;
      gap: 2px;
      padding: 3px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.1);
      background: rgba(255, 255, 255, 0.06);
    }

    #${BOWER_PANEL_ID} button {
      font-family: inherit;
    }

    #${BOWER_PANEL_ID} .bower-language-toggle button,
    #${BOWER_PANEL_ID} .bower-copy-all,
    #${BOWER_PANEL_ID} .bower-icon-button,
    #${BOWER_PANEL_ID} .bower-clip-action,
    #${BOWER_PANEL_ID} .bower-open-bower,
    #${BOWER_PANEL_ID} .bower-quick-copy-btn,
    #${BOWER_PANEL_ID} .bower-color-pill {
      margin: 0;
      border: 0;
      cursor: pointer;
      transition:
        background 180ms cubic-bezier(0.22, 1, 0.36, 1),
        border-color 180ms ease,
        color 160ms ease,
        opacity 160ms ease,
        transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
      color: inherit;
    }

    #${BOWER_PANEL_ID} .bower-language-toggle button {
      min-width: 44px;
      padding: 5px 9px;
      border-radius: 999px;
      background: transparent;
      color: #98989D;
      font-size: 11.5px;
      font-weight: 600;
    }

    #${BOWER_PANEL_ID} .bower-language-toggle button.is-active {
      background: rgba(255, 255, 255, 0.16);
      color: #FFFFFF;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.25);
    }

    #${BOWER_PANEL_ID} .bower-clip-action {
      padding: 7px 13px;
      border-radius: 999px;
      background: #0071E3;
      color: #FFFFFF;
      font-size: 12px;
      font-weight: 600;
      letter-spacing: -0.01em;
      box-shadow: 0 4px 14px rgba(0, 113, 227, 0.35);
    }

    #${BOWER_PANEL_ID} .bower-clip-action:hover {
      background: #2997FF;
      transform: translateY(-1px);
    }

    #${BOWER_PANEL_ID} .bower-clip-action.is-busy,
    #${BOWER_PANEL_ID} .bower-clip-action:disabled {
      cursor: default;
      transform: none;
      opacity: 0.9;
    }

    #${BOWER_PANEL_ID} .bower-clip-action.is-saved {
      background: rgba(48, 209, 88, 0.18);
      border: 1px solid rgba(48, 209, 88, 0.35);
      color: #30D158;
      box-shadow: none;
    }

    #${BOWER_PANEL_ID} .bower-clip-action.is-error {
      background: rgba(255, 69, 58, 0.18);
      border: 1px solid rgba(255, 69, 58, 0.35);
      color: #FF6961;
      box-shadow: none;
    }

    #${BOWER_PANEL_ID} .bower-open-bower {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 7px 12px;
      border-radius: 999px;
      background: rgba(41, 151, 255, 0.16);
      border: 1px solid rgba(41, 151, 255, 0.34);
      color: #70B8FF;
      font-size: 12px;
      font-weight: 600;
    }

    #${BOWER_PANEL_ID} .bower-open-bower[hidden] {
      display: none;
    }

    #${BOWER_PANEL_ID} .bower-open-bower:hover {
      background: rgba(41, 151, 255, 0.24);
      color: #FFFFFF;
      transform: translateY(-1px);
    }

    #${BOWER_PANEL_ID} .bower-open-bower svg {
      width: 12px;
      height: 12px;
      fill: currentColor;
    }

    #${BOWER_PANEL_ID} .bower-result-content {
      display: grid;
      gap: 11px;
    }

    #${BOWER_PANEL_ID} .bower-card,
    #${BOWER_PANEL_ID} .bower-section {
      position: relative;
      border-radius: 18px;
      border: 1px solid rgba(255, 255, 255, 0.1);
      background: rgba(255, 255, 255, 0.045);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05);
    }

    #${BOWER_PANEL_ID} .bower-card {
      padding: 15px 16px;
    }

    #${BOWER_PANEL_ID} .bower-card-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }

    #${BOWER_PANEL_ID} .bower-card-label,
    #${BOWER_PANEL_ID} .bower-section-label {
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.09em;
      text-transform: uppercase;
      color: #8E8E93;
    }

    #${BOWER_PANEL_ID} .bower-card-copy {
      margin-top: 10px;
      padding-right: 26px;
      font-size: 13.5px;
      line-height: 1.65;
      color: #F5F5F7;
      white-space: pre-wrap;
      word-break: break-word;
    }

    #${BOWER_PANEL_ID} .bower-prompt-copy {
      padding-right: 0;
    }

    #${BOWER_PANEL_ID} .bower-quick-copy-bar {
      display: inline-flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
    }

    #${BOWER_PANEL_ID} .bower-quick-copy-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 5px 10px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: rgba(255, 255, 255, 0.06);
      color: #E5E5EA;
      font-size: 11px;
      font-weight: 600;
      line-height: 1.2;
    }

    #${BOWER_PANEL_ID} .bower-quick-copy-btn.is-accent {
      border-color: rgba(41, 151, 255, 0.3);
      background: rgba(0, 113, 227, 0.16);
      color: #86C5FF;
    }

    #${BOWER_PANEL_ID} .bower-quick-copy-btn:hover {
      background: rgba(255, 255, 255, 0.14);
      color: #FFFFFF;
      transform: translateY(-1px);
    }

    #${BOWER_PANEL_ID} .bower-quick-copy-btn.is-copied {
      background: rgba(48, 209, 88, 0.18);
      border-color: rgba(48, 209, 88, 0.42);
      color: #30D158;
    }

    #${BOWER_PANEL_ID} .bower-quick-copy-btn svg {
      width: 12px;
      height: 12px;
      fill: currentColor;
      flex: none;
    }

    #${BOWER_PANEL_ID} .bower-card > .bower-icon-button {
      position: absolute;
      top: 13px;
      right: 13px;
    }

    #${BOWER_PANEL_ID} .bower-section {
      padding: 14px 16px;
    }

    #${BOWER_PANEL_ID} .bower-section-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }

    #${BOWER_PANEL_ID} .bower-copy-all {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 5px 10px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.1);
      background: rgba(255, 255, 255, 0.06);
      color: #D1D1D6;
      font-size: 11px;
      font-weight: 600;
    }

    #${BOWER_PANEL_ID} .bower-copy-all:hover,
    #${BOWER_PANEL_ID} .bower-icon-button:hover {
      background: rgba(255, 255, 255, 0.14);
      color: #FFFFFF;
      transform: translateY(-1px);
    }

    #${BOWER_PANEL_ID} .bower-copy-all.is-copied {
      background: rgba(48, 209, 88, 0.18);
      border-color: rgba(48, 209, 88, 0.4);
      color: #30D158;
    }

    #${BOWER_PANEL_ID} .bower-icon-button {
      width: 26px;
      height: 26px;
      display: grid;
      place-items: center;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.08);
      color: #AEAEB2;
      opacity: 0;
      transform: translateY(3px);
    }

    #${BOWER_PANEL_ID} .bower-card:hover .bower-icon-button,
    #${BOWER_PANEL_ID} .bower-pill:hover .bower-icon-button,
    #${BOWER_PANEL_ID} .bower-icon-button.is-copied {
      opacity: 1;
      transform: translateY(0);
    }

    #${BOWER_PANEL_ID} .bower-icon-button.is-copied {
      background: rgba(48, 209, 88, 0.2);
      color: #30D158;
    }

    #${BOWER_PANEL_ID} .bower-icon-button svg,
    #${BOWER_PANEL_ID} .bower-color-copy-mark svg {
      width: 13px;
      height: 13px;
      fill: currentColor;
    }

    #${BOWER_PANEL_ID} .bower-chip-list {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 11px;
    }

    #${BOWER_PANEL_ID} .bower-pill {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      max-width: 100%;
      padding: 6px 8px 6px 11px;
      border-radius: 12px;
      border: 1px solid rgba(255, 255, 255, 0.08);
      background: rgba(255, 255, 255, 0.06);
      color: #F5F5F7;
      font-size: 12px;
      line-height: 1.35;
    }

    #${BOWER_PANEL_ID} .bower-color-pill {
      padding: 6px 10px 6px 8px;
    }

    #${BOWER_PANEL_ID} .bower-color-pill:hover {
      background: rgba(255, 255, 255, 0.12);
      border-color: rgba(255, 255, 255, 0.2);
      transform: translateY(-1px);
    }

    #${BOWER_PANEL_ID} .bower-color-pill.is-copied {
      background: rgba(48, 209, 88, 0.18);
      border-color: rgba(48, 209, 88, 0.42);
      color: #30D158;
    }

    #${BOWER_PANEL_ID} .bower-color-pill .bower-pill-text {
      font-family: "Cascadia Mono", "SF Mono", "JetBrains Mono", "Consolas", monospace;
      font-size: 11.5px;
      font-weight: 600;
      letter-spacing: 0.02em;
    }

    #${BOWER_PANEL_ID} .bower-color-copy-mark {
      display: grid;
      place-items: center;
      width: 14px;
      height: 14px;
      color: #8E8E93;
      transition: color 160ms ease, transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    #${BOWER_PANEL_ID} .bower-color-pill:hover .bower-color-copy-mark {
      color: #FFFFFF;
    }

    #${BOWER_PANEL_ID} .bower-color-pill.is-copied .bower-color-copy-mark {
      color: #30D158;
      transform: scale(1.1);
    }

    #${BOWER_PANEL_ID} .bower-pill-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    #${BOWER_PANEL_ID} .bower-color-swatch {
      width: 15px;
      height: 15px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.24);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.22);
      flex: none;
    }

    #${BOWER_PANEL_ID} .bower-empty {
      padding: 20px 0 4px;
      color: #8E8E93;
      font-size: 13.5px;
      line-height: 1.55;
    }

    @keyframes bower-progress-sheen {
      to {
        transform: translateX(100%);
      }
    }

    @media (max-width: 720px) {
      #${BOWER_PANEL_ID},
      #${BOWER_PANEL_ID}.is-expanded {
        width: min(94vw, 580px);
      }

      #${BOWER_PANEL_ID} .bower-expanded-header {
        flex-direction: column;
      }

      #${BOWER_PANEL_ID} .bower-controls {
        width: 100%;
        justify-content: flex-start;
      }
    }
  `;

  document.documentElement.appendChild(style);
  document.documentElement.appendChild(panel);
  panel.addEventListener("click", handlePanelClick);
  state.panel = panel;
  return panel;
}

function handlePanelClick(event) {
  const actionTarget = event.target instanceof Element ? event.target.closest("[data-action]") : null;
  if (!actionTarget) {
    return;
  }

  const action = actionTarget.getAttribute("data-action");
  if (action === "close") {
    hidePanel();
    return;
  }

  if (action === "language") {
    const language = actionTarget.getAttribute("data-language");
    state.contentLanguage = detectLanguage(language);
    renderExpandedResult();
    return;
  }

  if (action === "pin") {
    state.pinned = !state.pinned;
    syncUtilityButtons();
    return;
  }

  if (action === "clip-save") {
    void triggerClipSave();
    return;
  }

  if (action === "open-bower") {
    openClippedInBower();
    return;
  }

  if (action === "copy") {
    const value = actionTarget.getAttribute("data-copy") || "";
    copyText(value, actionTarget);
    return;
  }

  if (action === "copy-prompt" && state.result) {
    copyText(getPromptCopyText("active"), actionTarget);
    return;
  }

  if (action === "copy-prompt-zh" && state.result) {
    copyText(getPromptCopyText("zh"), actionTarget);
    return;
  }

  if (action === "copy-prompt-en" && state.result) {
    copyText(getPromptCopyText("en"), actionTarget);
    return;
  }

  if (action === "copy-all-tags" && state.result) {
    const { tags } = getLocalizedFields();
    copyText(tags.join(", "), actionTarget);
    return;
  }

  if (action === "copy-all-colors" && state.result) {
    const { colors } = getLocalizedFields();
    copyText(colors.join(", "), actionTarget);
  }
}

function writeClipboard(value) {
  const payload = String(value ?? "");
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(payload).catch(() => fallbackCopyText(payload));
  }
  return fallbackCopyText(payload);
}

function fallbackCopyText(value) {
  return new Promise((resolve, reject) => {
    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "-9999px";
    textarea.style.left = "-9999px";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.focus({ preventScroll: true });
    textarea.select();

    try {
      const copied = document.execCommand("copy");
      textarea.remove();
      if (copied) {
        resolve();
      } else {
        reject(new Error("Clipboard copy rejected"));
      }
    } catch (error) {
      textarea.remove();
      reject(error);
    }
  });
}

function copyText(value, trigger) {
  void writeClipboard(value).then(() => {
    if (!trigger) {
      return;
    }

    const copiedText = CONTENT_TEXT[state.uiLanguage].copied;
    const originalTitle = trigger.dataset.originalTitle ?? (trigger.getAttribute("title") || "");
    trigger.dataset.originalTitle = originalTitle;
    trigger.setAttribute("title", copiedText);
    trigger.classList.add("is-copied");

    const mode = trigger.getAttribute("data-copy-mode");
    if (mode === "swatch") {
      const markNode = trigger.querySelector(".bower-color-copy-mark");
      if (markNode) {
        markNode.innerHTML = CHECK_ICON;
      }
    } else if (mode === "button") {
      const labelNode = trigger.querySelector(".bower-btn-label");
      const iconNode = trigger.querySelector(".bower-btn-icon");
      if (labelNode) {
        if (!trigger.dataset.originalLabel) {
          trigger.dataset.originalLabel = labelNode.textContent || "";
        }
        labelNode.textContent = copiedText;
      }
      if (iconNode) {
        if (!trigger.dataset.originalIcon) {
          trigger.dataset.originalIcon = iconNode.innerHTML;
        }
        iconNode.innerHTML = CHECK_ICON;
      }
    } else if (trigger.classList.contains("bower-icon-button")) {
      trigger.innerHTML = CHECK_ICON;
    }

    if (trigger.dataset.copyTimerId) {
      window.clearTimeout(Number(trigger.dataset.copyTimerId));
    }

    const timerId = window.setTimeout(() => {
      if (!trigger.isConnected) {
        return;
      }
      trigger.setAttribute("title", trigger.dataset.originalTitle || "");
      trigger.classList.remove("is-copied");

      if (mode === "swatch") {
        const markNode = trigger.querySelector(".bower-color-copy-mark");
        if (markNode) {
          markNode.innerHTML = COPY_ICON;
        }
      } else if (mode === "button") {
        const labelNode = trigger.querySelector(".bower-btn-label");
        const iconNode = trigger.querySelector(".bower-btn-icon");
        if (labelNode && trigger.dataset.originalLabel) {
          labelNode.textContent = trigger.dataset.originalLabel;
        }
        if (iconNode && trigger.dataset.originalIcon) {
          iconNode.innerHTML = trigger.dataset.originalIcon;
        }
      } else if (trigger.classList.contains("bower-icon-button")) {
        trigger.innerHTML = COPY_ICON;
      }
    }, 1250);

    trigger.dataset.copyTimerId = String(timerId);
  });
}

function openClippedInBower() {
  chrome.runtime.sendMessage(
    {
      type: "analysis:open-bower",
      path: "/inspirations",
      inspirationId: state.clippedInspirationId || "",
    },
    (response) => {
      if (chrome.runtime.lastError || !response?.ok) {
        window.open("http://localhost:3000/inspirations", "_blank", "noopener");
      }
    }
  );
}

function syncUtilityButtons() {
  const panel = ensurePanel();
  const pinButton = panel.querySelector(".bower-pin");
  const closeButton = panel.querySelector(".bower-close");
  const text = CONTENT_TEXT[state.uiLanguage];
  pinButton.classList.toggle("is-active", state.pinned);
  pinButton.setAttribute("aria-label", state.pinned ? text.unpin : text.pin);
  pinButton.setAttribute("title", state.pinned ? text.unpin : text.pin);
  closeButton.setAttribute("aria-label", text.close);
  closeButton.setAttribute("title", text.close);
  panel.classList.toggle("is-pinned", state.pinned);
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function clipTitleFromResult() {
  if (!state.result) {
    return "";
  }

  const preferred =
    state.contentLanguage === "zh"
      ? state.result.summary_zh || state.result.summary || state.result.summary_en || ""
      : state.result.summary_en || state.result.summary || state.result.summary_zh || "";
  const normalized = String(preferred || "").replace(/\s+/g, " ").trim();
  return normalized.length > 88 ? `${normalized.slice(0, 88).trim()}…` : normalized;
}

function positionPanel(expanded = false) {
  const panel = ensurePanel();
  const anchor = state.lastContextImage || { x: window.innerWidth - 380, y: 80 };
  const width = Math.min(expanded ? 580 : 372, window.innerWidth - 24);
  const estimatedHeight = expanded ? Math.min(window.innerHeight * 0.82, 780) : 184;
  const left = clamp(anchor.x + 14, 12, window.innerWidth - width - 12);
  const top = clamp(anchor.y + 18, 12, window.innerHeight - estimatedHeight - 12);
  panel.style.left = `${left}px`;
  panel.style.top = `${top}px`;
}

function clearProgressTimer() {
  if (state.progressTimer) {
    window.clearInterval(state.progressTimer);
    state.progressTimer = null;
  }
}

function updateProgress(progress) {
  const panel = ensurePanel();
  const progressBar = panel.querySelector(".bower-progress-bar");
  const progressValue = panel.querySelector(".bower-progress-value");
  state.progress = clamp(progress, 0, 1);
  progressBar.style.width = `${Math.round(state.progress * 1000) / 10}%`;
  progressValue.textContent = `${Math.round(state.progress * 100)}%`;
}

function stageText(stage, language, cached) {
  const text = CONTENT_TEXT[language];
  const titleMap = {
    initial: text.stage_initial,
    downloading: text.stage_downloading,
    cache: text.stage_cache,
    analyzing: text.stage_analyzing,
    finishing: text.stage_finishing,
    error: text.stage_error,
  };

  return {
    title: cached ? text.stage_cached : titleMap[stage] || text.stage_initial,
    hint: cached ? text.stage_hint_cached : text.stage_hint,
  };
}

function updateCompactStatus() {
  const panel = ensurePanel();
  const titleNode = panel.querySelector(".bower-status-title");
  const hintNode = panel.querySelector(".bower-status-hint");
  const labels = stageText(state.currentStage, state.uiLanguage, state.cached);
  titleNode.textContent = labels.title;
  hintNode.textContent = labels.hint;
}

function syncClipButton() {
  const panel = ensurePanel();
  const button = panel.querySelector(".bower-clip-action");
  const openButton = panel.querySelector(".bower-open-bower");
  const text = CONTENT_TEXT[state.uiLanguage];
  const clipLabels = {
    idle: text.clip_save,
    saving: text.clip_saving,
    saved: text.clip_saved,
    error: text.clip_retry,
  };
  const stateKey = clipLabels[state.clipState] ? state.clipState : "idle";
  button.textContent = clipLabels[stateKey];
  button.disabled = !state.result || state.clipState === "saving" || state.clipState === "saved";
  button.classList.toggle("is-busy", state.clipState === "saving");
  button.classList.toggle("is-saved", state.clipState === "saved");
  button.classList.toggle("is-error", state.clipState === "error");
  button.setAttribute("title", state.clipState === "error" && state.clipError ? state.clipError : button.textContent);

  if (openButton) {
    openButton.hidden = state.clipState !== "saved";
    openButton.innerHTML = `${EXTERNAL_ICON}<span>${escapeHtml(text.open_bower)}</span>`;
  }
}

function startProgressSimulation() {
  clearProgressTimer();
  state.progressPause = false;
  updateProgress(0.08);
  state.progressTimer = window.setInterval(() => {
    if (state.progressPause || state.progress >= 0.95) {
      return;
    }

    let increment = 0.024;
    if (state.progress >= 0.55) {
      increment = 0.012;
    }
    if (state.progress >= 0.78) {
      increment = 0.004;
    }
    if (state.progress >= 0.9) {
      increment = 0.0015;
    }

    updateProgress(Math.min(0.95, state.progress + increment));
  }, 120);
}

function showPanel() {
  const panel = ensurePanel();
  positionPanel(false);
  panel.classList.remove("is-expanded", "is-error");
  panel.classList.add("is-visible");
  syncUtilityButtons();
}

function hidePanel() {
  clearProgressTimer();
  const panel = ensurePanel();
  panel.classList.remove("is-visible", "is-expanded", "is-error");
}

function renderTagPill(value) {
  const safeValue = escapeHtml(value);
  return `
    <span class="bower-pill">
      <span class="bower-pill-text">${safeValue}</span>
      <button
        class="bower-icon-button"
        type="button"
        data-action="copy"
        data-copy="${escapeHtml(value)}"
        title="${escapeHtml(CONTENT_TEXT[state.uiLanguage].copy_card)}"
      >
        ${COPY_ICON}
      </button>
    </span>
  `;
}

function renderColorPill(color) {
  const safeColor = sanitizeColor(color);
  return `
    <button
      class="bower-pill bower-color-pill"
      type="button"
      data-action="copy"
      data-copy="${escapeHtml(safeColor)}"
      data-copy-mode="swatch"
      title="${escapeHtml(CONTENT_TEXT[state.uiLanguage].copy_hex_hint)}: ${escapeHtml(safeColor)}"
    >
      <span class="bower-color-swatch" style="background:${safeColor}"></span>
      <span class="bower-pill-text">${escapeHtml(safeColor)}</span>
      <span class="bower-color-copy-mark" aria-hidden="true">${COPY_ICON}</span>
    </button>
  `;
}

function renderSummaryCard(label, value) {
  return `
    <article class="bower-card">
      <div class="bower-card-label">${escapeHtml(label)}</div>
      <button
        class="bower-icon-button"
        type="button"
        data-action="copy"
        data-copy="${escapeHtml(value)}"
        title="${escapeHtml(CONTENT_TEXT[state.uiLanguage].copy_card)}"
      >
        ${COPY_ICON}
      </button>
      <div class="bower-card-copy">${escapeHtml(value)}</div>
    </article>
  `;
}

function renderPromptCard(label, value, text) {
  const promptZh = String(state.result?.prompt_zh || "").trim();
  const promptEn = String(state.result?.prompt_en || "").trim();
  const hasBilingualPrompts = Boolean(promptZh && promptEn && promptZh !== promptEn);

  const buttonsHtml = hasBilingualPrompts
    ? `
      <button
        class="bower-quick-copy-btn"
        type="button"
        data-action="copy-prompt-zh"
        data-copy-mode="button"
      >
        <span class="bower-btn-icon" aria-hidden="true">${COPY_ICON}</span>
        <span class="bower-btn-label">${escapeHtml(text.copy_prompt_zh)}</span>
      </button>
      <button
        class="bower-quick-copy-btn is-accent"
        type="button"
        data-action="copy-prompt-en"
        data-copy-mode="button"
      >
        <span class="bower-btn-icon" aria-hidden="true">${COPY_ICON}</span>
        <span class="bower-btn-label">${escapeHtml(text.copy_prompt_en)}</span>
      </button>
    `
    : `
      <button
        class="bower-quick-copy-btn"
        type="button"
        data-action="copy-prompt"
        data-copy-mode="button"
      >
        <span class="bower-btn-icon" aria-hidden="true">${COPY_ICON}</span>
        <span class="bower-btn-label">${escapeHtml(text.copy_prompt)}</span>
      </button>
    `;

  return `
    <article class="bower-card">
      <div class="bower-card-header">
        <div class="bower-card-label">${escapeHtml(label)}</div>
        <div class="bower-quick-copy-bar">${buttonsHtml}</div>
      </div>
      <div class="bower-card-copy bower-prompt-copy">${escapeHtml(value)}</div>
    </article>
  `;
}

function renderExpandedResult() {
  const panel = ensurePanel();
  const text = CONTENT_TEXT[state.uiLanguage];
  const contentNode = panel.querySelector(".bower-result-content");
  const titleNode = panel.querySelector(".bower-result-title");
  const badgeNode = panel.querySelector(".bower-result-badge");
  const subtitleNode = panel.querySelector(".bower-result-subtitle");
  const zhButton = panel.querySelector('[data-language="zh"]');
  const enButton = panel.querySelector('[data-language="en"]');
  syncUtilityButtons();
  syncClipButton();
  zhButton.textContent = text.lang_zh;
  enButton.textContent = text.lang_en;
  zhButton.classList.toggle("is-active", state.contentLanguage === "zh");
  enButton.classList.toggle("is-active", state.contentLanguage === "en");

  titleNode.textContent = text.result_title;
  badgeNode.textContent = state.cached ? text.result_cached : text.result_live;
  badgeNode.classList.toggle("is-cached", state.cached);
  subtitleNode.textContent = state.cached ? text.stage_hint_cached : text.stage_hint;

  if (!state.result) {
    contentNode.innerHTML = `<div class="bower-empty">${escapeHtml(text.empty)}</div>`;
    return;
  }

  const { summary, prompt, tags, colors } = getLocalizedFields();

  contentNode.innerHTML = [
    renderSummaryCard(text.summary, summary),
    renderPromptCard(text.prompt, prompt, text),
    `
      <section class="bower-section">
        <div class="bower-section-header">
          <div class="bower-section-label">${escapeHtml(text.tags)}</div>
          <button class="bower-copy-all" type="button" data-action="copy-all-tags" data-copy-mode="button">
            <span class="bower-btn-label">${escapeHtml(text.copy_all_tags)}</span>
          </button>
        </div>
        <div class="bower-chip-list">${tags.map((tag) => renderTagPill(tag)).join("")}</div>
      </section>
    `,
    `
      <section class="bower-section">
        <div class="bower-section-header">
          <div class="bower-section-label">${escapeHtml(text.colors)}</div>
          <button class="bower-copy-all" type="button" data-action="copy-all-colors" data-copy-mode="button">
            <span class="bower-btn-label">${escapeHtml(text.copy_all_colors)}</span>
          </button>
        </div>
        <div class="bower-chip-list">${colors.map((color) => renderColorPill(color)).join("")}</div>
      </section>
    `,
  ].join("");
}

function completeAndExpand(cached) {
  state.cached = Boolean(cached);
  state.currentStage = cached ? "cache" : "finishing";
  updateCompactStatus();
  clearProgressTimer();
  updateProgress(1);

  window.setTimeout(() => {
    const panel = ensurePanel();
    panel.classList.add("is-expanded");
    positionPanel(true);
    renderExpandedResult();
  }, 220);
}

function showError(detail) {
  state.currentStage = "error";
  state.cached = false;
  clearProgressTimer();
  const panel = ensurePanel();
  panel.classList.add("is-visible", "is-error");
  panel.classList.remove("is-expanded");
  positionPanel(false);
  updateCompactStatus();
  panel.querySelector(".bower-status-title").textContent = `${CONTENT_TEXT[state.uiLanguage].stage_error}`;
  panel.querySelector(".bower-status-hint").textContent = detail || "";
}

function handleAnalysisStart(message) {
  state.requestId = message.requestId;
  state.uiLanguage = detectLanguage(message.language);
  state.contentLanguage = state.uiLanguage;
  state.currentStage = "initial";
  state.cached = false;
  state.result = null;
  state.sourceUrl = message.sourceUrl || "";
  state.clipState = "idle";
  state.clipError = "";
  state.clippedInspirationId = null;
  state.lastContextImage = findImageCandidate(state.sourceUrl) || state.lastContextImage;
  showPanel();
  updateCompactStatus();
  startProgressSimulation();
}

function handleAnalysisStage(message) {
  if (message.requestId !== state.requestId) {
    return;
  }
  state.uiLanguage = detectLanguage(message.language || state.uiLanguage);
  state.currentStage = message.stage || "analyzing";
  updateCompactStatus();
}

function handleAnalysisResult(message) {
  if (message.requestId !== state.requestId) {
    return;
  }
  state.uiLanguage = detectLanguage(message.language || state.uiLanguage);
  state.result = message.result || null;
  state.clipState = "idle";
  state.clipError = "";
  state.clippedInspirationId = null;
  completeAndExpand(message.cached);
}

function handleAnalysisError(message) {
  if (message.requestId !== state.requestId) {
    return;
  }
  state.uiLanguage = detectLanguage(message.language || state.uiLanguage);
  showError(message.detail || "");
}

function handleDocumentPointerDown(event) {
  if (state.pinned || !state.panel || !state.panel.classList.contains("is-visible")) {
    return;
  }

  const target = event.target;
  if (target instanceof Node && state.panel.contains(target)) {
    return;
  }

  hidePanel();
}

function handleDocumentKeyDown(event) {
  if (event.key !== "Escape" || state.pinned || !state.panel || !state.panel.classList.contains("is-visible")) {
    return;
  }

  hidePanel();
}

async function imageToBase64(srcUrl) {
  const response = await fetch(srcUrl);
  if (!response.ok) {
    throw new Error(`Unable to read page image (${response.status})`);
  }

  const blob = await response.blob();
  const arrayBuffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  let binary = "";
  for (let index = 0; index < bytes.byteLength; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }

  return {
    base64: btoa(binary),
    mimeType: blob.type || "application/octet-stream",
  };
}

function requestClipSave(payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(
      {
        type: "analysis:clip-save",
        ...payload,
      },
      (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }

        if (!response?.ok) {
          reject(new Error(response?.error || CONTENT_TEXT[state.uiLanguage].clip_failed));
          return;
        }

        resolve(response.data);
      }
    );
  });
}

async function triggerClipSave() {
  if (!state.result || !state.sourceUrl || state.clipState === "saving" || state.clipState === "saved") {
    return;
  }

  state.clipState = "saving";
  state.clipError = "";
  syncClipButton();

  try {
    const saved = await requestClipSave({
      sourceUrl: state.sourceUrl,
      title: clipTitleFromResult(),
      result: state.result,
    });
    state.clipState = "saved";
    state.clippedInspirationId = saved?.id || null;
    state.clipError = "";
  } catch (error) {
    state.clipState = "error";
    state.clipError = error instanceof Error ? error.message : String(error);
  }

  syncClipButton();
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== "object") {
    return false;
  }

  if (message.type === "analysis:ping") {
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === "analysis:start") {
    handleAnalysisStart(message);
    return false;
  }

  if (message.type === "analysis:stage") {
    handleAnalysisStage(message);
    return false;
  }

  if (message.type === "analysis:result") {
    handleAnalysisResult(message);
    return false;
  }

  if (message.type === "analysis:error") {
    handleAnalysisError(message);
    return false;
  }

  if (message.type === "analysis:extract-image") {
    const imageCandidate = findImageCandidate(message.srcUrl);
    if (!imageCandidate) {
      sendResponse({ ok: false, error: "Selected image is no longer available on the page" });
      return false;
    }

    state.lastContextImage = imageCandidate;
    imageToBase64(imageCandidate.srcUrl)
      .then(({ base64, mimeType }) => {
        sendResponse({
          ok: true,
          base64,
          mimeType,
          filename: imageCandidate.filename || "",
        });
      })
      .catch((error) => {
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      });

    return true;
  }

  return false;
});

window.addEventListener("resize", () => {
  if (state.panel && state.panel.classList.contains("is-visible")) {
    positionPanel(state.panel.classList.contains("is-expanded"));
  }
});

document.addEventListener("contextmenu", rememberContextImage, true);
document.addEventListener("pointerdown", handleDocumentPointerDown, true);
document.addEventListener("keydown", handleDocumentKeyDown, true);
}
