const LANGUAGE_STORAGE_KEY = "uiLanguage";
const ANALYSIS_CACHE_STORAGE_KEY = "analysisCache";
const API_BASE_URL_KEY = "bowerApiBaseUrl";
const WEB_BASE_URL_KEY = "bowerWebBaseUrl";
const DEFAULT_API_BASE_URL = "http://127.0.0.1:8000";
const DEFAULT_WEB_BASE_URL = "http://localhost:3000";

const UI_TEXT = {
  zh: {
    eyebrow: "Bower 2.0 扩展",
    title: "控制中心",
    subhead: "在任意网页右键图片即可触发视觉逆向分析、提取 Prompt 与色板，并一键摘录到 Bower 档案库。",
    openWorkspace: "打开工作台",
    engineTitle: "本地 AI 引擎",
    engineChecking: "检测中",
    engineOnline: "已连接",
    engineOffline: "未启动",
    engineOfflineHint: "请先运行 Bower 桌面端或本地服务端",
    engineRetry: "重试",
    cacheLabel: "最近分析缓存",
    clearCache: "清空",
    cacheEmpty: "暂无缓存记录。在任意网页右键图片选择「分析图片」即可在此快速复用 Prompt。",
    copyPrompt: "复制 Prompt",
    copied: "已复制",
    languageLabel: "界面语言",
    languageDescription: "控制扩展面板与右键菜单提示文案的显示语言；结果内部仍可独立切换中英文。",
    optionAutoTitle: "跟随浏览器",
    optionAutoDescription: "根据浏览器当前语言自动匹配中文或 English。",
    optionZhTitle: "简体中文",
    optionZhDescription: "固定使用中文界面。",
    optionEnTitle: "English",
    optionEnDescription: "Always use an English interface.",
    saved: "系统语言已更新。",
    endpointLabel: "服务端地址",
    endpointHint: "自定义 Bower 本地后端 API 地址（默认 http://127.0.0.1:8000）。",
    endpointSave: "保存",
    endpointReset: "重置",
    endpointSaved: "服务端地址已保存，正在重新检测连接。",
    endpointResetDone: "已恢复默认地址 http://127.0.0.1:8000。",
    endpointInvalid: "请输入有效的 http:// 或 https:// 地址。",
  },
  en: {
    eyebrow: "Bower 2.0 Extension",
    title: "Control Center",
    subhead: "Right-click any web image to reverse-engineer style prompts, extract palettes, and clip directly to Bower.",
    openWorkspace: "Open Bower Workspace",
    engineTitle: "Local Engine",
    engineChecking: "Checking",
    engineOnline: "Connected",
    engineOffline: "Offline",
    engineOfflineHint: "Start Bower desktop or local server first",
    engineRetry: "Retry",
    cacheLabel: "Recent Analysis Cache",
    clearCache: "Clear Cache",
    cacheEmpty: "No cached items yet. Right-click any image on the web to analyze and reuse prompts here.",
    copyPrompt: "Copy Prompt",
    copied: "Copied",
    languageLabel: "System Language",
    languageDescription: "Controls extension UI copy and floating panel chrome; analysis content still toggles independently.",
    optionAutoTitle: "Follow Browser",
    optionAutoDescription: "Automatically choose Chinese or English from browser preferences.",
    optionZhTitle: "中文",
    optionZhDescription: "Always use a Chinese interface.",
    optionEnTitle: "English",
    optionEnDescription: "Always use an English interface.",
    saved: "System language updated.",
    endpointLabel: "Server Endpoint",
    endpointHint: "Customize the local Bower backend API URL (default: http://127.0.0.1:8000).",
    endpointSave: "Save",
    endpointReset: "Reset",
    endpointSaved: "Endpoint saved. Checking connection...",
    endpointResetDone: "Restored default http://127.0.0.1:8000.",
    endpointInvalid: "Please enter a valid http:// or https:// URL.",
  },
};

const popupState = {
  language: "en",
  apiBaseUrl: DEFAULT_API_BASE_URL,
  webBaseUrl: DEFAULT_WEB_BASE_URL,
  engineStatus: "checking",
  cacheEntries: [],
};

function getStorage(keys) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(keys, (result) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(result);
    });
  });
}

function setStorage(values) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set(values, () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve();
    });
  });
}

function removeStorage(keys) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.remove(keys, () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve();
    });
  });
}

function detectLanguage(storedLanguage) {
  if (storedLanguage === "zh" || storedLanguage === "en") {
    return storedLanguage;
  }
  return navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
}

function selectedValue(storedLanguage) {
  return storedLanguage === "zh" || storedLanguage === "en" ? storedLanguage : "auto";
}

function normalizeUrl(rawUrl, fallbackUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return fallbackUrl;
  }
  return rawUrl.trim().replace(/\/+$/, "");
}

function validateHttpUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, "");
  } catch (_error) {
    return null;
  }
}

function escapeHtml(value) {
  return String(value ?? "")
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

function openUrlInTab(url) {
  if (chrome.tabs?.create) {
    chrome.tabs.create({ url });
    return;
  }
  window.open(url, "_blank", "noopener");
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
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    try {
      const ok = document.execCommand("copy");
      textarea.remove();
      if (ok) {
        resolve();
      } else {
        reject(new Error("Copy failed"));
      }
    } catch (error) {
      textarea.remove();
      reject(error);
    }
  });
}

function getEntryDisplayFields(entry, language) {
  const result = entry?.result && typeof entry.result === "object" ? entry.result : {};
  const isZh = language === "zh";
  const summary = isZh
    ? result.summary_zh || result.summary || result.summary_en || ""
    : result.summary_en || result.summary || result.summary_zh || "";
  const prompt = isZh
    ? result.prompt_zh || result.prompt_en || summary
    : result.prompt_en || result.prompt_zh || summary;
  const colors = Array.isArray(result.colors) ? result.colors.slice(0, 5).map(sanitizeColor) : [];
  return {
    summary: String(summary || "").trim() || "(Untitled analysis)",
    prompt: String(prompt || "").trim(),
    colors,
  };
}

function renderEngineCard() {
  const text = UI_TEXT[popupState.language];
  const dot = document.getElementById("engine-dot");
  const title = document.getElementById("engine-title");
  const badge = document.getElementById("engine-badge");
  const meta = document.getElementById("engine-meta");
  const retryBtn = document.getElementById("engine-retry-btn");

  title.textContent = text.engineTitle;
  retryBtn.textContent = text.engineRetry;
  dot.classList.remove("is-online", "is-offline");
  badge.classList.remove("is-online", "is-offline");

  if (popupState.engineStatus === "online") {
    dot.classList.add("is-online");
    badge.classList.add("is-online");
    badge.textContent = text.engineOnline;
    meta.innerHTML = `<code id="engine-url">${escapeHtml(popupState.apiBaseUrl)}</code>`;
  } else if (popupState.engineStatus === "offline") {
    dot.classList.add("is-offline");
    badge.classList.add("is-offline");
    badge.textContent = text.engineOffline;
    meta.textContent = text.engineOfflineHint;
  } else {
    badge.textContent = text.engineChecking;
    meta.innerHTML = `<code id="engine-url">${escapeHtml(popupState.apiBaseUrl)}</code>`;
  }
}

function renderCacheList() {
  const text = UI_TEXT[popupState.language];
  const listNode = document.getElementById("cache-list");
  const clearBtn = document.getElementById("clear-cache-btn");
  const recent = popupState.cacheEntries.slice(0, 3);

  clearBtn.textContent = text.clearCache;
  clearBtn.disabled = popupState.cacheEntries.length === 0;

  if (recent.length === 0) {
    listNode.innerHTML = `<div class="cache-empty">${escapeHtml(text.cacheEmpty)}</div>`;
    return;
  }

  listNode.innerHTML = recent
    .map((entry, index) => {
      const fields = getEntryDisplayFields(entry, popupState.language);
      const dotsHtml = fields.colors
        .map((hex) => `<span class="swatch-dot" style="background:${hex}" title="${escapeHtml(hex)}"></span>`)
        .join("");

      return `
        <article class="cache-item">
          <p class="cache-snippet">${escapeHtml(fields.summary)}</p>
          <div class="cache-footer">
            <div class="cache-swatches">${dotsHtml}</div>
            <button
              type="button"
              class="mini-btn"
              data-cache-copy-index="${index}"
              ${fields.prompt ? "" : "disabled"}
            >
              ${escapeHtml(text.copyPrompt)}
            </button>
          </div>
        </article>
      `;
    })
    .join("");
}

function render(language) {
  popupState.language = language;
  const text = UI_TEXT[language];
  document.getElementById("eyebrow").textContent = text.eyebrow;
  document.getElementById("title").textContent = text.title;
  document.getElementById("subhead").textContent = text.subhead;
  document.getElementById("open-workspace-label").textContent = text.openWorkspace;
  document.getElementById("cache-label").textContent = text.cacheLabel;
  document.getElementById("language-label").textContent = text.languageLabel;
  document.getElementById("language-description").textContent = text.languageDescription;
  document.getElementById("option-auto-title").textContent = text.optionAutoTitle;
  document.getElementById("option-auto-description").textContent = text.optionAutoDescription;
  document.getElementById("option-zh-title").textContent = text.optionZhTitle;
  document.getElementById("option-zh-description").textContent = text.optionZhDescription;
  document.getElementById("option-en-title").textContent = text.optionEnTitle;
  document.getElementById("option-en-description").textContent = text.optionEnDescription;
  document.getElementById("endpoint-summary-label").textContent = text.endpointLabel;
  document.getElementById("endpoint-summary-pill").textContent = popupState.apiBaseUrl;
  document.getElementById("endpoint-hint").textContent = text.endpointHint;
  document.getElementById("endpoint-save-btn").textContent = text.endpointSave;
  document.getElementById("endpoint-reset-btn").textContent = text.endpointReset;

  renderEngineCard();
  renderCacheList();
}

async function pingLocalEngine() {
  popupState.engineStatus = "checking";
  renderEngineCard();

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 2800);

  try {
    const response = await fetch(`${popupState.apiBaseUrl}/health`, {
      method: "GET",
      cache: "no-store",
      signal: controller.signal,
    });
    window.clearTimeout(timeoutId);
    if (!response.ok) {
      popupState.engineStatus = "offline";
      renderEngineCard();
      return;
    }
    const payload = await response.json().catch(() => null);
    popupState.engineStatus = payload?.status === "ok" || response.ok ? "online" : "offline";
  } catch (_error) {
    window.clearTimeout(timeoutId);
    popupState.engineStatus = "offline";
  }

  renderEngineCard();
}

function showEndpointFeedback(message, kind) {
  const feedbackNode = document.getElementById("endpoint-feedback");
  feedbackNode.textContent = message;
  feedbackNode.classList.remove("is-ok", "is-error");
  if (kind === "ok") {
    feedbackNode.classList.add("is-ok");
  } else if (kind === "error") {
    feedbackNode.classList.add("is-error");
  }
}

async function initialize() {
  const storage = await getStorage([
    LANGUAGE_STORAGE_KEY,
    ANALYSIS_CACHE_STORAGE_KEY,
    API_BASE_URL_KEY,
    WEB_BASE_URL_KEY,
  ]);
  const storedLanguage = storage[LANGUAGE_STORAGE_KEY];
  const language = detectLanguage(storedLanguage);
  const currentValue = selectedValue(storedLanguage);
  const status = document.getElementById("status");
  const endpointInput = document.getElementById("endpoint-input");

  popupState.apiBaseUrl = normalizeUrl(storage[API_BASE_URL_KEY], DEFAULT_API_BASE_URL);
  popupState.webBaseUrl = normalizeUrl(storage[WEB_BASE_URL_KEY], DEFAULT_WEB_BASE_URL);
  popupState.cacheEntries = Array.isArray(storage[ANALYSIS_CACHE_STORAGE_KEY])
    ? storage[ANALYSIS_CACHE_STORAGE_KEY]
    : [];

  endpointInput.value = popupState.apiBaseUrl;
  render(language);
  void pingLocalEngine();

  document.getElementById("open-workspace-btn").addEventListener("click", () => {
    openUrlInTab(`${popupState.webBaseUrl}/inspirations`);
  });

  document.getElementById("engine-retry-btn").addEventListener("click", () => {
    void pingLocalEngine();
  });

  document.getElementById("clear-cache-btn").addEventListener("click", async () => {
    await setStorage({ [ANALYSIS_CACHE_STORAGE_KEY]: [] });
    popupState.cacheEntries = [];
    renderCacheList();
  });

  document.getElementById("cache-list").addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-cache-copy-index]") : null;
    if (!button) {
      return;
    }
    const index = Number(button.getAttribute("data-cache-copy-index"));
    const entry = popupState.cacheEntries[index];
    if (!entry) {
      return;
    }
    const { prompt } = getEntryDisplayFields(entry, popupState.language);
    if (!prompt) {
      return;
    }

    void writeClipboard(prompt).then(() => {
      const text = UI_TEXT[popupState.language];
      button.textContent = `✓ ${text.copied}`;
      button.classList.add("is-copied");
      window.setTimeout(() => {
        if (!button.isConnected) {
          return;
        }
        button.textContent = UI_TEXT[popupState.language].copyPrompt;
        button.classList.remove("is-copied");
      }, 1200);
    });
  });

  document.getElementById("endpoint-save-btn").addEventListener("click", async () => {
    const text = UI_TEXT[popupState.language];
    const validated = validateHttpUrl(endpointInput.value);
    if (!validated) {
      showEndpointFeedback(text.endpointInvalid, "error");
      return;
    }

    popupState.apiBaseUrl = validated;
    endpointInput.value = validated;
    await setStorage({ [API_BASE_URL_KEY]: validated });
    document.getElementById("endpoint-summary-pill").textContent = validated;
    showEndpointFeedback(text.endpointSaved, "ok");
    void pingLocalEngine();
  });

  endpointInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      document.getElementById("endpoint-save-btn").click();
    }
  });

  document.getElementById("endpoint-reset-btn").addEventListener("click", async () => {
    const text = UI_TEXT[popupState.language];
    popupState.apiBaseUrl = DEFAULT_API_BASE_URL;
    endpointInput.value = DEFAULT_API_BASE_URL;
    await removeStorage([API_BASE_URL_KEY]);
    document.getElementById("endpoint-summary-pill").textContent = DEFAULT_API_BASE_URL;
    showEndpointFeedback(text.endpointResetDone, "ok");
    void pingLocalEngine();
  });

  if (chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local") {
        return;
      }
      if (changes[ANALYSIS_CACHE_STORAGE_KEY]) {
        const nextEntries = changes[ANALYSIS_CACHE_STORAGE_KEY].newValue;
        popupState.cacheEntries = Array.isArray(nextEntries) ? nextEntries : [];
        renderCacheList();
      }
    });
  }

  const radios = Array.from(document.querySelectorAll('input[name="ui-language"]'));
  for (const radio of radios) {
    radio.checked = radio.value === currentValue;
    radio.addEventListener("change", async () => {
      const nextValue = radio.value;
      await setStorage({
        [LANGUAGE_STORAGE_KEY]: nextValue,
      });
      const nextLanguage = detectLanguage(nextValue);
      render(nextLanguage);
      status.textContent = UI_TEXT[nextLanguage].saved;
      status.classList.add("is-saved");
      window.setTimeout(() => {
        status.textContent = "";
        status.classList.remove("is-saved");
      }, 1400);
    });
  }
}

void initialize();
