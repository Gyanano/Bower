import type { UpsertComponentInput, VaultSessionRef } from "@bower/shared";

export interface BuildManualComponentDraftOptions {
  name?: string;
  tasteSlug?: string;
  sourceInspirationIds?: readonly string[];
  existingSlugs?: ReadonlySet<string> | readonly string[];
  session?: VaultSessionRef;
  nowMs?: number;
}

function generateSafeUuid(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === "function") {
    try {
      return cryptoApi.randomUUID();
    } catch {
      // Fall through to getRandomValues / Math.random fallback.
    }
  }
  const bytes = new Uint8Array(16);
  if (typeof cryptoApi?.getRandomValues === "function") {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function buildManualComponentStarterCode(hasSources: boolean): string {
  const defaultBadge = hasSources ? "Reference Draft" : "Manual Draft";
  return `import { useState } from "react";
import { Check, Sparkles } from "lucide-react";

export interface ComponentProps {
  badge?: string;
  title?: string;
  subtitle?: string;
  actionLabel?: string;
}

export default function Component({
  badge = "${defaultBadge}",
  title = "Tactile Action Card",
  subtitle = "Edit code, preview params, or Tailwind classes with live sandbox refresh.",
  actionLabel = "Toggle Active State",
}: ComponentProps) {
  const [active, setActive] = useState(false);
  const [count, setCount] = useState(1);

  return (
    <div
      className="w-full max-w-md rounded-2xl border p-5 shadow-sm transition-colors duration-150"
      style={{
        background: "var(--bg-surface, #ffffff)",
        borderColor: active ? "var(--accent-primary, #2563eb)" : "var(--border-subtle, #e4e4e7)",
        color: "var(--text-primary, #18181b)",
      }}
    >
      <div className="flex items-center justify-between gap-3">
        <span
          className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium"
          style={{
            background: "color-mix(in oklch, var(--accent-primary, #2563eb) 14%, transparent)",
            color: "var(--accent-text, #1d4ed8)",
          }}
        >
          <Sparkles className="size-3.5" />
          <span>{badge}</span>
        </span>
        <span className="text-xs opacity-65 tabular-nums">v{count}.0</span>
      </div>

      <h3 className="mt-3 text-base font-semibold tracking-tight">{title}</h3>
      <p className="mt-1.5 text-sm leading-relaxed opacity-75">{subtitle}</p>

      <div className="mt-4 flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => {
            setActive((prev) => !prev);
            setCount((prev) => prev + 1);
          }}
          className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium text-white shadow-xs transition-transform duration-150 active:scale-[0.98]"
          style={{
            background: "var(--accent-primary, #2563eb)",
          }}
        >
          {active && <Check className="size-3.5" />}
          <span>{active ? "Active State" : actionLabel}</span>
        </button>
        <span className="text-xs opacity-65">Tailwind + Tokens Ready</span>
      </div>
    </div>
  );
}
`;
}

function nextUniqueDraftSlug(
  prefix: string,
  existingSlugs?: ReadonlySet<string> | readonly string[],
  nowMs = Date.now(),
): string {
  const occupied = new Set(existingSlugs ?? []);
  const stamp = Math.max(1, Math.floor(nowMs / 1000)).toString(36);
  const base = `${prefix}-${stamp}`.replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-");
  if (!occupied.has(base)) {
    return base;
  }
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${base}-${i}`;
    if (!occupied.has(candidate)) {
      return candidate;
    }
  }
  return `${base}-${generateSafeUuid().slice(0, 6)}`;
}

/**
 * Builds a complete, immediately runnable manual component draft with no AI key required.
 */
export function buildManualComponentDraftInput(
  options: BuildManualComponentDraftOptions = {},
): UpsertComponentInput {
  const sourceInspirationIds = Array.from(
    new Set((options.sourceInspirationIds ?? []).map((id) => id.trim()).filter(Boolean)),
  );
  const hasSources = sourceInspirationIds.length > 0;
  const slug = nextUniqueDraftSlug(
    hasSources ? "ref-component" : "draft-component",
    options.existingSlugs,
    options.nowMs,
  );
  const defaultName = hasSources ? "参考衍生组件草稿" : "新建微交互组件";

  return {
    slug,
    instanceUid: generateSafeUuid(),
    name: options.name?.trim() || defaultName,
    category: "micro-interaction",
    tasteSlug: options.tasteSlug?.trim() || undefined,
    sourceInspirationIds,
    summary: hasSources
      ? "基于选中参考素材创建的手工组件草稿，可直接编辑、预览、对照参考与保存。"
      : "可直接编辑并实时编译的手工 React + Tailwind 组件草稿。",
    tags: hasSources ? ["manual", "reference"] : ["manual", "draft"],
    origin: "manual",
    runtimeDeps: ["react", "lucide-react"],
    previewParams: {
      viewport: { width: 720, height: 420 },
      background: "taste",
      scale: 1,
      defaultProps: {},
      autoplay: true,
      respectReducedMotion: true,
    },
    status: "draft",
    ...(options.session ? { session: options.session } : {}),
    createOnly: true,
    code: buildManualComponentStarterCode(hasSources),
  };
}
