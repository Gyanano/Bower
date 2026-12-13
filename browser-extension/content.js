(() => {
  "use strict";

  if (globalThis.__BOWER_CLIPPER_CONTENT__) {
    return;
  }

  const ROOT_ID = "bower-ext-root";
  const DEEP_LINK_COOLDOWN_MS = 5000;
  const TOAST_AUTO_HIDE_MS = 4500;
  const MIN_IMAGE_SIZE_PX = 48;

  const state = {
    host: null,
    shadow: null,
    hoverButton: null,
    toastBox: null,
    activeImage: null,
    lastContextImage: null,
    toastTimer: null,
    lastDeepLinkAt: 0,
  };

  function buildStyles() {
    const style = document.createElement("style");
    style.textContent = `
      :host {
        all: initial;
        position: fixed;
        inset: 0;
        pointer-events: none;
        z-index: 2147483647;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif;
        color: #f5f5f7;
      }

      .bower-float-btn {
        position: fixed;
        display: none;
        align-items: center;
        gap: 6px;
        padding: 6px 12px;
        border-radius: 999px;
        border: 1px solid rgba(255, 255, 255, 0.22);
        background: rgba(18, 18, 22, 0.88);
        color: #ffffff;
        font-family: inherit;
        font-size: 12px;
        font-weight: 600;
        line-height: 1;
        cursor: pointer;
        pointer-events: auto;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.36);
        backdrop-filter: blur(12px);
      }

      .bower-float-btn:hover {
        background: #0071e3;
        border-color: rgba(255, 255, 255, 0.35);
      }

      .bower-float-btn.is-visible {
        display: inline-flex;
      }

      .bower-toast {
        position: fixed;
        right: 20px;
        bottom: 20px;
        display: none;
        align-items: center;
        gap: 10px;
        max-width: min(420px, calc(100vw - 32px));
        padding: 11px 14px;
        border-radius: 14px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: rgba(20, 20, 24, 0.94);
        color: #f5f5f7;
        font-size: 13px;
        line-height: 1.4;
        pointer-events: auto;
        box-shadow: 0 18px 42px rgba(0, 0, 0, 0.42);
        backdrop-filter: blur(16px);
      }

      .bower-toast.is-visible {
        display: flex;
      }

      .bower-toast.is-warning {
        border-color: rgba(245, 158, 11, 0.45);
      }

      .bower-toast.is-error {
        border-color: rgba(255, 69, 58, 0.45);
      }

      .bower-toast-msg {
        flex: 1;
        min-width: 0;
      }

      .bower-toast-link {
        display: inline-flex;
        align-items: center;
        flex-shrink: 0;
        padding: 5px 10px;
        border-radius: 999px;
        background: #0071e3;
        color: #ffffff;
        font-size: 12px;
        font-weight: 600;
        text-decoration: none;
      }

      .bower-toast-link:hover {
        background: #2997ff;
      }

      .bower-toast-close {
        appearance: none;
        border: 0;
        background: transparent;
        color: #98989d;
        font-family: inherit;
        font-size: 15px;
        line-height: 1;
        cursor: pointer;
        padding: 2px 4px;
      }
    `;
    return style;
  }

  function ensureShadowRoot() {
    if (state.shadow && state.host?.isConnected) {
      return state.shadow;
    }

    const existingHost = document.getElementById(ROOT_ID);
    const host = existingHost || document.createElement("div");
    host.id = ROOT_ID;
    if (!host.isConnected) {
      (document.documentElement || document.body).appendChild(host);
    }

    const shadow = host.shadowRoot || host.attachShadow({ mode: "open" });
    while (shadow.firstChild) {
      shadow.removeChild(shadow.firstChild);
    }

    shadow.appendChild(buildStyles());

    const hoverBtn = document.createElement("button");
    hoverBtn.type = "button";
    hoverBtn.className = "bower-float-btn";
    hoverBtn.setAttribute("aria-label", "Clip image to Bower");
    hoverBtn.textContent = "+ 收进 Bower";
    hoverBtn.addEventListener("click", onOverlayButtonClick);
    shadow.appendChild(hoverBtn);

    const toastBox = document.createElement("div");
    toastBox.className = "bower-toast";
    toastBox.setAttribute("role", "status");
    toastBox.setAttribute("aria-live", "polite");
    shadow.appendChild(toastBox);

    state.host = host;
    state.shadow = shadow;
    state.hoverButton = hoverBtn;
    state.toastBox = toastBox;
    return shadow;
  }

  function hideHoverButton() {
    if (state.hoverButton) {
      state.hoverButton.classList.remove("is-visible");
    }
    state.activeImage = null;
  }

  function positionHoverButton(img) {
    ensureShadowRoot();
    if (!img || !img.isConnected) {
      hideHoverButton();
      return;
    }
    const rect = img.getBoundingClientRect();
    if (rect.width < MIN_IMAGE_SIZE_PX || rect.height < MIN_IMAGE_SIZE_PX) {
      hideHoverButton();
      return;
    }
    state.activeImage = img;
    state.hoverButton.style.top = `${Math.max(8, Math.round(rect.top + 10))}px`;
    state.hoverButton.style.left = `${Math.max(8, Math.round(rect.right - 118))}px`;
    state.hoverButton.classList.add("is-visible");
  }

  function buildDeepLinkAnchor(href, label) {
    const anchor = document.createElement("a");
    anchor.className = "bower-toast-link";
    anchor.href = href;
    anchor.textContent = label;
    anchor.addEventListener("click", (event) => {
      const now = Date.now();
      if (now - state.lastDeepLinkAt < DEEP_LINK_COOLDOWN_MS) {
        event.preventDefault();
        return;
      }
      state.lastDeepLinkAt = now;
    });
    return anchor;
  }

  function renderFeedback(feedback) {
    ensureShadowRoot();
    const box = state.toastBox;
    while (box.firstChild) {
      box.removeChild(box.firstChild);
    }
    box.classList.remove("is-visible", "is-warning", "is-error");
    if (state.toastTimer) {
      globalThis.clearTimeout(state.toastTimer);
      state.toastTimer = null;
    }

    const msgEl = document.createElement("span");
    msgEl.className = "bower-toast-msg";

    const count = Number.isInteger(feedback?.pendingCount) ? feedback.pendingCount : 1;
    let actionLink = null;
    let autoHideMs = TOAST_AUTO_HIDE_MS;

    switch (feedback?.state) {
      case "synced":
        msgEl.textContent = "✓ 已收进 Bower";
        break;
      case "deduped":
        msgEl.textContent = "已在库中（自动去重）";
        break;
      case "queued_offline":
        msgEl.textContent = `已暂存（${count} 张）· 打开 Bower 自动入库`;
        actionLink = buildDeepLinkAnchor(
          "bower://open?source=extension&action=sync",
          "打开 Bower",
        );
        autoHideMs = 8000;
        break;
      case "queued_unpaired":
        msgEl.textContent = `已暂存（${count} 张）· 首次使用需配对 1 次`;
        actionLink = buildDeepLinkAnchor("bower://pair?source=extension", "去配对");
        autoHideMs = 9000;
        break;
      case "paused_mismatch":
        msgEl.textContent = "待确认：桌面已切库，请点扩展图标选择投递目标";
        box.classList.add("is-warning");
        autoHideMs = 9000;
        break;
      case "capture_failed":
        msgEl.textContent =
          feedback.message ||
          "该网站限制直接提取原图，请右键复制图片后在 Bower 内 Ctrl+V 粘贴";
        box.classList.add("is-error");
        autoHideMs = 8000;
        break;
      default:
        msgEl.textContent = feedback?.message || "操作完成";
        break;
    }

    box.appendChild(msgEl);
    if (actionLink) {
      box.appendChild(actionLink);
    }

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "bower-toast-close";
    closeBtn.setAttribute("aria-label", "关闭提示");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", () => {
      box.classList.remove("is-visible");
    });
    box.appendChild(closeBtn);
    box.classList.add("is-visible");

    if (autoHideMs > 0) {
      state.toastTimer = globalThis.setTimeout(() => {
        box.classList.remove("is-visible");
      }, autoHideMs);
    }
  }

  function sendClipMessage(img) {
    const imageUrl = img.currentSrc || img.src || "";
    if (!imageUrl) {
      return;
    }
    const payload = {
      type: "bower:clip-image",
      trigger: "overlay-button",
      userAction: true,
      imgBound: true,
      imageUrl,
      pageUrl: location.href,
      title: img.getAttribute("alt") || document.title || "",
    };
    if (!globalThis.chrome?.runtime?.sendMessage) {
      return;
    }
    try {
      const maybePromise = globalThis.chrome.runtime.sendMessage(payload, (response) => {
        void globalThis.chrome?.runtime?.lastError;
        if (response) {
          renderFeedback(response);
        }
      });
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(
          (res) => {
            if (res) {
              renderFeedback(res);
            }
          },
          () => undefined,
        );
      }
    } catch {
      // ignore runtime send errors when extension context reloads
    }
  }

  function onOverlayButtonClick(event) {
    if (event.isTrusted === false && !globalThis.__BOWER_ALLOW_SYNTHETIC_CLICK__) {
      return;
    }
    event.stopPropagation();
    const img = state.activeImage;
    if (!img || !img.isConnected || img.tagName !== "IMG") {
      return;
    }
    sendClipMessage(img);
  }

  function findBoundImage(target) {
    if (!(target instanceof Element)) {
      return null;
    }
    if (target.id === ROOT_ID || state.host?.contains(target)) {
      return null;
    }
    const img = target.closest("img");
    if (!img || img.tagName !== "IMG") {
      return null;
    }
    const src = img.currentSrc || img.src || "";
    if (!src) {
      return null;
    }
    return img;
  }

  document.addEventListener(
    "mouseover",
    (event) => {
      const img = findBoundImage(event.target);
      if (img) {
        positionHoverButton(img);
      }
    },
    true,
  );

  document.addEventListener(
    "mouseout",
    (event) => {
      const related = event.relatedTarget;
      if (
        related &&
        state.host &&
        (related === state.host || state.shadow?.contains(related))
      ) {
        return;
      }
      if (state.activeImage && related !== state.activeImage) {
        const nextImg = findBoundImage(related);
        if (!nextImg) {
          hideHoverButton();
        }
      }
    },
    true,
  );

  document.addEventListener(
    "contextmenu",
    (event) => {
      const img = findBoundImage(event.target);
      if (img) {
        state.lastContextImage = {
          currentSrc: img.currentSrc || img.src || "",
          alt: img.getAttribute("alt") || "",
          pageUrl: location.href,
          pageTitle: document.title || "",
        };
      } else {
        state.lastContextImage = null;
      }
    },
    true,
  );

  globalThis.chrome?.runtime?.onMessage?.addListener?.((message, _sender, sendResponse) => {
    if (!message || typeof message !== "object") {
      return false;
    }
    if (message.type === "bower:resolve-context-image") {
      sendResponse(state.lastContextImage);
      return false;
    }
    if (message.type === "bower:clip-feedback") {
      renderFeedback(message.feedback);
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  globalThis.__BOWER_CLIPPER_CONTENT__ = {
    ROOT_ID,
    DEEP_LINK_COOLDOWN_MS,
    ensureShadowRoot,
    renderFeedback,
    positionHoverButton,
    hideHoverButton,
    getState: () => state,
  };
})();
