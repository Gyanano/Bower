import { AlertCircle, Check, Copy, FileJson, Sparkles, Terminal } from "lucide-react";
import * as React from "react";
import { cn } from "@/lib/utils";

export type CopyPromptVariant = "prompt" | "claude" | "codex" | "compact" | "tokens-json";

export interface CopyPromptData {
  title?: string | null;
  summary?: string | null;
  tags?: string[];
  colors?: string[];
  prompt?: string | null;
  sourceUrl?: string | null;
  designMd?: string | null;
  cssVariables?: string | null;
  tokensJson?: string | null;
}

export interface CopyPromptButtonProps {
  variant?: CopyPromptVariant;
  text?: string;
  data?: CopyPromptData;
  label?: string;
  copiedLabel?: string;
  errorLabel?: string;
  size?: "xs" | "sm" | "md";
  tone?: "primary" | "default" | "glass" | "dark" | "outline";
  className?: string;
  onCopied?: (formattedText: string, variant: CopyPromptVariant) => void;
  onCopyError?: (message: string) => void;
  disabled?: boolean;
  stopPropagation?: boolean;
}

export async function copyPayloadToClipboard(
  payload: string,
  writeClipboard?: (text: string) => Promise<void>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!payload) {
    return { ok: false, error: "没有可复制的内容" };
  }
  const writer =
    writeClipboard ??
    (typeof navigator !== "undefined" && navigator.clipboard?.writeText
      ? (value: string) => navigator.clipboard.writeText(value)
      : null);
  if (!writer) {
    return { ok: false, error: "系统剪贴板不可用，请检查窗口权限" };
  }
  try {
    await writer(payload);
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message || "写入剪贴板失败" };
  }
}

export function formatPromptForVariant(
  variant: CopyPromptVariant,
  data?: CopyPromptData,
  fallbackText?: string,
): string {
  const cleanPrompt = data?.prompt?.trim() || fallbackText?.trim() || "";
  const cleanSummary = data?.summary?.trim() || "";
  const cleanDesignMd = data?.designMd?.trim() || "";
  const cleanCssVars = data?.cssVariables?.trim() || "";
  const cleanTokensJson = data?.tokensJson?.trim() || "";
  const tags = (data?.tags ?? []).map((item) => item.trim()).filter(Boolean);
  const colors = (data?.colors ?? []).map((item) => item.trim()).filter(Boolean);

  if (variant === "tokens-json") {
    return cleanTokensJson || fallbackText?.trim() || "";
  }

  if (variant === "compact") {
    return cleanPrompt || cleanSummary || cleanDesignMd;
  }

  if (cleanDesignMd) {
    const sections: string[] = [];
    if (data?.title?.trim() && !cleanDesignMd.includes(`# ${data.title.trim()}`)) {
      sections.push(`# ${data.title.trim()}`);
    }
    sections.push(cleanDesignMd);
    if (cleanCssVars && !cleanDesignMd.includes("## CSS Variables")) {
      sections.push(`## CSS Variables (:root)\n\n\`\`\`css\n${cleanCssVars}\n\`\`\``);
    }
    if (cleanPrompt) {
      sections.push(`## Visual Direction\n\n${cleanPrompt}`);
    }
    return `${sections.join("\n\n")}\n`;
  }

  const lines: string[] = [];
  const heading =
    variant === "claude"
      ? "### Design Reference Brief (for Claude)"
      : variant === "codex"
        ? "### UI Implementation Spec (for Codex)"
        : "### Bower Design Reference (for AI Agent)";
  lines.push(heading);

  if (data?.title?.trim()) {
    lines.push(`- **Reference**: ${data.title.trim()}`);
  }
  if (cleanSummary) {
    lines.push(`- **Summary**: ${cleanSummary}`);
  }
  if (tags.length > 0) {
    lines.push(`- **Style Tags**: ${tags.map((tag) => `\`#${tag}\``).join(", ")}`);
  }
  if (colors.length > 0) {
    lines.push(`- **Color Palette**: ${colors.map((hex) => `\`${hex}\``).join(" ")}`);
  }
  if (data?.sourceUrl?.trim()) {
    lines.push(`- **Source**: ${data.sourceUrl.trim()}`);
  }
  if (cleanCssVars) {
    lines.push("");
    lines.push("**CSS Variables (:root):**");
    lines.push(`\`\`\`css\n${cleanCssVars}\n\`\`\``);
  }
  if (cleanPrompt) {
    lines.push("");
    lines.push("**Reverse Prompt & Visual Direction:**");
    lines.push(cleanPrompt);
  }

  lines.push("");
  lines.push(
    variant === "claude"
      ? "> Apply the visual hierarchy, surface materials, palette tokens, and motion cadence above."
      : variant === "codex"
        ? "> Implement production UI components faithfully matching these palette tokens, layout structure, and motion semantics."
        : "> Use this reference as visual direction: match the palette, hierarchy, and motion cadence while keeping the implementation original.",
  );

  return lines.join("\n");
}

function defaultLabelForVariant(variant: CopyPromptVariant): string {
  switch (variant) {
    case "claude":
      return "Copy for Claude";
    case "codex":
      return "Copy for Codex";
    case "compact":
      return "Copy";
    case "tokens-json":
      return "Copy tokens.json";
    case "prompt":
      return "Copy for AI Agent";
  }
}

const SIZE_STYLES: Record<NonNullable<CopyPromptButtonProps["size"]>, string> = {
  xs: "h-7 px-2.5 text-[12px] gap-1.5 rounded-[7px]",
  sm: "h-8 px-3 text-[12.5px] gap-1.5 rounded-[8px]",
  md: "h-9 px-3.5 text-[13px] gap-2 rounded-[8px]",
};

const TONE_STYLES: Record<NonNullable<CopyPromptButtonProps["tone"]>, string> = {
  primary:
    "bg-[var(--bower-host-accent)] text-[var(--bower-host-accent-fg)] border-transparent shadow-[var(--bower-host-card-shadow)] hover:bg-[var(--bower-host-accent-hover)] active:bg-[var(--bower-host-accent-active)]",
  default:
    "bg-[var(--bower-host-surface)] text-[var(--bower-host-ink)] border-[var(--bower-host-border-strong)] shadow-[var(--bower-host-inner-highlight)] hover:bg-[var(--bower-host-surface-hover)]",
  glass:
    "bg-[var(--bower-host-surface)] text-[var(--bower-host-ink)] border-[var(--bower-host-border-strong)] hover:bg-[var(--bower-host-surface-hover)]",
  dark: "bg-[#1D1D20] text-[#F4F4F5] border-white/15 hover:bg-[#2A2A2F]",
  outline:
    "bg-[var(--bower-host-surface)] text-[var(--bower-host-ink)] border-[var(--bower-host-border-strong)] hover:bg-[var(--bower-host-surface-hover)]",
};

export function CopyPromptButton({
  variant = "prompt",
  text,
  data,
  label,
  copiedLabel = "Copied",
  errorLabel = "复制失败",
  size = "sm",
  tone = "default",
  className,
  onCopied,
  onCopyError,
  disabled = false,
  stopPropagation = false,
}: CopyPromptButtonProps) {
  const [copied, setCopied] = React.useState(false);
  const [copyError, setCopyError] = React.useState<string | null>(null);
  const resetTimerRef = React.useRef<number | null>(null);

  const formattedPayload = React.useMemo(
    () => formatPromptForVariant(variant, data, text),
    [variant, data, text],
  );

  const isDisabled = disabled || formattedPayload.length === 0;
  const resolvedLabel = label ?? defaultLabelForVariant(variant);

  React.useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const handleCopy = async (event: React.MouseEvent<HTMLButtonElement>) => {
    if (stopPropagation) {
      event.stopPropagation();
    }
    if (isDisabled) {
      return;
    }

    const result = await copyPayloadToClipboard(formattedPayload);
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
    }

    if (result.ok) {
      setCopyError(null);
      setCopied(true);
      onCopied?.(formattedPayload, variant);
      resetTimerRef.current = window.setTimeout(() => {
        setCopied(false);
      }, 1800);
    } else {
      setCopied(false);
      setCopyError(result.error);
      onCopyError?.(result.error);
      resetTimerRef.current = window.setTimeout(() => {
        setCopyError(null);
      }, 2600);
    }
  };

  const IdleIcon =
    variant === "claude"
      ? Sparkles
      : variant === "codex"
        ? Terminal
        : variant === "tokens-json"
          ? FileJson
          : Copy;

  const activeText = copyError ? errorLabel : copied ? copiedLabel : resolvedLabel;
  const showText = variant !== "compact" || Boolean(label || copyError);

  return (
    <button
      type="button"
      disabled={isDisabled}
      onClick={(event) => {
        void handleCopy(event);
      }}
      title={copyError ?? activeText}
      aria-label={activeText}
      aria-live="polite"
      className={cn(
        "relative inline-flex shrink-0 cursor-pointer items-center justify-center border font-medium whitespace-nowrap outline-none select-none",
        "transition-[background-color,color,border-color,transform] duration-150 active:scale-[0.985]",
        "focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)] disabled:pointer-events-none disabled:opacity-45",
        SIZE_STYLES[size],
        variant === "compact" && !label && "px-2",
        TONE_STYLES[tone],
        copied &&
          tone !== "primary" &&
          tone !== "dark" &&
          "border-[var(--bower-host-success)] text-[var(--bower-host-success)]",
        copyError &&
          "border-[var(--bower-host-danger)] bg-[var(--bower-host-danger-soft)] text-[var(--bower-host-danger)]",
        className,
      )}
    >
      {/* Reserve steady width across idle/copied/error labels for 0.0px layout shift */}
      {showText ? (
        <span className="inline-grid items-center justify-items-center">
          <span
            aria-hidden="true"
            className="invisible col-start-1 row-start-1 inline-flex items-center gap-1.5"
          >
            <IdleIcon className="size-3.5 shrink-0" strokeWidth={1.9} />
            <span>{resolvedLabel}</span>
          </span>
          <span className="col-start-1 row-start-1 inline-flex items-center gap-1.5">
            {copyError ? (
              <AlertCircle className="size-3.5 shrink-0" strokeWidth={2.2} />
            ) : copied ? (
              <Check className="size-3.5 shrink-0" strokeWidth={2.5} />
            ) : (
              <IdleIcon className="size-3.5 shrink-0" strokeWidth={1.9} />
            )}
            <span>{activeText}</span>
          </span>
        </span>
      ) : (
        <span className="inline-flex items-center justify-center">
          {copyError ? (
            <AlertCircle className="size-3.5" strokeWidth={2.2} />
          ) : copied ? (
            <Check className="size-3.5" strokeWidth={2.5} />
          ) : (
            <IdleIcon className="size-3.5" strokeWidth={1.9} />
          )}
        </span>
      )}
    </button>
  );
}
