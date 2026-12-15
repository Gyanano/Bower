import { buildSandboxPreviewUrl } from "@bower/shared";
import * as React from "react";
import { cn } from "@/lib/utils";

export type SandboxPreviewStatus = "loading" | "ready" | "error";

export interface SandboxPreviewParsedMessage {
  type: "ready" | "error";
  message?: string;
  cacheKey?: string;
}

const PREVIEW_URL_CACHE_KEY_PATTERN = /^bower-sandbox:\/\/preview\/([0-9a-f]{64})\/index\.html$/i;

function resolveExpectedCacheKey(
  cacheKey: string | null | undefined,
  resolvedUrl: string | null | undefined,
): string | null {
  if (cacheKey && /^[0-9a-f]{64}$/i.test(cacheKey)) {
    return cacheKey.toLowerCase();
  }
  if (resolvedUrl) {
    const match = PREVIEW_URL_CACHE_KEY_PATTERN.exec(resolvedUrl);
    if (match?.[1]) {
      return match[1].toLowerCase();
    }
  }
  return null;
}

export function parseSandboxPreviewMessage(data: unknown): SandboxPreviewParsedMessage | null {
  let candidate: unknown = data;
  if (typeof candidate === "string") {
    if (candidate.length > 1024) {
      return null;
    }
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return null;
    }
  }
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return null;
  }
  const record = candidate as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key !== "source" && key !== "type" && key !== "message" && key !== "cacheKey") {
      return null;
    }
  }
  if (record.source !== "bower-preview") {
    return null;
  }
  if (record.type !== "ready" && record.type !== "error") {
    return null;
  }
  if (record.message !== undefined) {
    if (typeof record.message !== "string" || record.message.length > 500) {
      return null;
    }
  }
  if (record.cacheKey !== undefined) {
    if (typeof record.cacheKey !== "string" || !/^[0-9a-f]{64}$/i.test(record.cacheKey)) {
      return null;
    }
  }
  return {
    type: record.type,
    ...(typeof record.message === "string" && record.message.length > 0
      ? { message: record.message }
      : {}),
    ...(typeof record.cacheKey === "string" ? { cacheKey: record.cacheKey.toLowerCase() } : {}),
  };
}

const previewParticipants = new Map<symbol, () => void>();
let activePreviewOwner: symbol | null = null;

function notifyPreviewParticipants(): void {
  for (const notify of previewParticipants.values()) {
    notify();
  }
}

export function registerSandboxPreviewParticipant(owner: symbol, onChange: () => void): () => void {
  previewParticipants.set(owner, onChange);
  activePreviewOwner = owner;
  notifyPreviewParticipants();
  return () => {
    const wasActive = activePreviewOwner === owner;
    previewParticipants.delete(owner);
    if (wasActive) {
      const remaining = [...previewParticipants.keys()];
      activePreviewOwner = remaining.length > 0 ? (remaining[remaining.length - 1] ?? null) : null;
    }
    notifyPreviewParticipants();
  };
}

export function getActiveSandboxPreviewOwner(): symbol | null {
  return activePreviewOwner;
}

export function getActiveSandboxPreviewOwnerCount(): number {
  return activePreviewOwner === null ? 0 : 1;
}

export function resetSandboxPreviewRegistry(): void {
  previewParticipants.clear();
  activePreviewOwner = null;
}

const useIsomorphicLayoutEffect =
  typeof window === "undefined" ? React.useEffect : React.useLayoutEffect;

export interface SandboxPreviewProps {
  previewUrl?: string | null;
  cacheKey?: string | null;
  title?: string;
  className?: string;
  active?: boolean;
  canvasColorScheme?: "light" | "dark";
  onStatusChange?: (status: SandboxPreviewStatus, message?: string) => void;
}

export function SandboxPreview({
  previewUrl,
  cacheKey,
  title = "组件预览",
  className,
  active = true,
  canvasColorScheme,
  onStatusChange,
}: SandboxPreviewProps) {
  const ownerRef = React.useRef<symbol | null>(null);
  if (ownerRef.current === null) {
    ownerRef.current = Symbol("bower-sandbox-preview");
  }
  const owner = ownerRef.current;
  const [, forceRender] = React.useReducer((count: number) => count + 1, 0);
  const [status, setStatus] = React.useState<SandboxPreviewStatus>("loading");
  const [message, setMessage] = React.useState<string | null>(null);
  const iframeRef = React.useRef<HTMLIFrameElement | null>(null);
  const resolvedUrlRef = React.useRef<string | null>(null);

  const resolvedUrl = React.useMemo(() => {
    if (previewUrl) {
      return previewUrl;
    }
    if (!cacheKey) {
      return null;
    }
    try {
      return buildSandboxPreviewUrl(cacheKey);
    } catch {
      return null;
    }
  }, [previewUrl, cacheKey]);

  const shouldParticipate = active && Boolean(resolvedUrl);

  useIsomorphicLayoutEffect(() => {
    if (!shouldParticipate) {
      return;
    }
    return registerSandboxPreviewParticipant(owner, forceRender);
  }, [shouldParticipate, owner]);

  const isActiveOwner =
    shouldParticipate && (activePreviewOwner === null || activePreviewOwner === owner);
  resolvedUrlRef.current = resolvedUrl;

  React.useEffect(() => {
    if (!resolvedUrl) {
      return;
    }
    setStatus("loading");
    setMessage(null);
  }, [resolvedUrl]);

  const expectedCacheKey = React.useMemo(
    () => resolveExpectedCacheKey(cacheKey, resolvedUrl),
    [cacheKey, resolvedUrl],
  );

  React.useEffect(() => {
    if (!isActiveOwner || !resolvedUrl) {
      return;
    }
    const handleMessage = (event: MessageEvent) => {
      const iframe = iframeRef.current;
      if (!iframe || event.source !== iframe.contentWindow) {
        return;
      }
      const parsed = parseSandboxPreviewMessage(event.data);
      if (!parsed) {
        return;
      }
      if (parsed.cacheKey && expectedCacheKey && parsed.cacheKey !== expectedCacheKey) {
        return;
      }
      setStatus(parsed.type);
      const nextMessage = parsed.type === "error" ? (parsed.message ?? "预览运行出错") : undefined;
      setMessage(nextMessage ?? null);
      onStatusChange?.(parsed.type, nextMessage);
    };
    window.addEventListener("message", handleMessage);
    return () => {
      window.removeEventListener("message", handleMessage);
    };
  }, [expectedCacheKey, isActiveOwner, resolvedUrl, onStatusChange]);

  React.useEffect(() => {
    const iframe = iframeRef.current;
    if (!isActiveOwner) {
      if (iframe) {
        try {
          iframe.src = "about:blank";
        } catch {
          // Ignore detached iframe teardown errors.
        }
      }
      return;
    }
    const activeUrl = resolvedUrlRef.current;
    if (
      iframe &&
      activeUrl &&
      (iframe.getAttribute("src") !== activeUrl || iframe.src === "about:blank")
    ) {
      try {
        iframe.src = activeUrl;
      } catch {
        // Ignore detached iframe assignment errors.
      }
    }
    return () => {
      if (iframe) {
        try {
          iframe.src = "about:blank";
        } catch {
          // Ignore detached iframe teardown errors.
        }
      }
    };
  }, [isActiveOwner]);

  if (!isActiveOwner || !resolvedUrl) {
    return (
      <div
        data-sandbox-preview-placeholder="true"
        className={cn(
          "flex h-full w-full items-center justify-center text-[12px] text-[var(--bower-host-ink-3)]",
          className,
        )}
      >
        暂无预览
      </div>
    );
  }

  return (
    <div
      className={cn("relative h-full w-full overflow-hidden", className)}
      data-sandbox-preview-status={status}
    >
      <iframe
        ref={iframeRef}
        src={resolvedUrl}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        allow=""
        title={title}
        style={canvasColorScheme ? { colorScheme: canvasColorScheme } : undefined}
        className="block h-full w-full border-0 bg-transparent"
      />
      {status === "loading" && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[12px] text-[var(--bower-host-ink-3)]">
          正在加载预览…
        </div>
      )}
      {status === "error" && (
        <div
          role="alert"
          className="absolute inset-x-3 bottom-3 rounded-[7px] bg-[var(--bower-host-danger-soft)] px-3 py-2 text-[12px] text-[var(--bower-host-danger)]"
        >
          {message ?? "预览运行出错"}
        </div>
      )}
    </div>
  );
}
