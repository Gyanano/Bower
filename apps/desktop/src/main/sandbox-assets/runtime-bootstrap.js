function resolvePreviewCacheKey() {
  try {
    const pathname = typeof window !== "undefined" ? (window.location?.pathname ?? "") : "";
    const match = /^\/([0-9a-f]{64})\/index\.html$/i.exec(pathname);
    return match ? match[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

function postPreviewStatus(type, message) {
  try {
    if (typeof window === "undefined" || !window.parent || window.parent === window) {
      return;
    }
    const payload = { source: "bower-preview", type };
    const cacheKey = resolvePreviewCacheKey();
    if (cacheKey) {
      payload.cacheKey = cacheKey;
    }
    if (typeof message === "string" && message.length > 0) {
      payload.message = message.slice(0, 500);
    }
    window.parent.postMessage(JSON.stringify(payload), "*");
  } catch {
    return;
  }
}

function resolveComponent(componentModule) {
  if (!componentModule || typeof componentModule !== "object") {
    return null;
  }
  const direct = componentModule.default ?? componentModule.Component;
  if (typeof direct === "function") {
    return direct;
  }
  for (const value of Object.values(componentModule)) {
    if (typeof value === "function") {
      return value;
    }
  }
  return null;
}

function readPreviewConfig() {
  const rootElement = document.getElementById("preview-root");
  if (!rootElement) {
    return { rootElement: null, config: {} };
  }
  const raw = rootElement.getAttribute("data-preview-config");
  if (!raw) {
    return { rootElement, config: {} };
  }
  try {
    const parsed = JSON.parse(raw);
    return {
      rootElement,
      config: parsed && typeof parsed === "object" ? parsed : {},
    };
  } catch {
    return { rootElement, config: {} };
  }
}

export function mountPreview(componentModule, React, createRoot) {
  const boot = () => {
    const { rootElement, config } = readPreviewConfig();
    try {
      if (!rootElement) {
        throw new Error("Preview root element missing");
      }
      const Component = resolveComponent(componentModule);
      if (!Component) {
        throw new Error("Component export missing");
      }
      const defaultProps =
        config.defaultProps &&
        typeof config.defaultProps === "object" &&
        !Array.isArray(config.defaultProps)
          ? config.defaultProps
          : {};
      const root = createRoot(rootElement);
      root.render(React.createElement(Component, defaultProps));
      postPreviewStatus("ready");
    } catch (error) {
      const message = error?.message ? String(error.message) : "Preview render failed";
      if (rootElement) {
        rootElement.textContent = `预览渲染失败：${message}`;
      }
      postPreviewStatus("error", message);
    }
  };

  window.addEventListener("error", (event) => {
    const message = event?.message ? String(event.message) : "Preview runtime error";
    postPreviewStatus("error", message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event?.reason ? String(event.reason) : "Preview promise rejection";
    postPreviewStatus("error", reason);
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
}
