import { AlertCircle, Check, Copy, FileJson, Sparkles, Terminal } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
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
  tone?: "default" | "glass" | "dark" | "outline";
  className?: string;
  onCopied?: (formattedText: string, variant: CopyPromptVariant) => void;
  onCopyError?: (message: string) => void;
  disabled?: boolean;
  stopPropagation?: boolean;
}

const ICON_TRANSITION = {
  duration: 0.15,
  ease: [0.22, 1, 0.36, 1],
} as const;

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
  xs: "h-7 px-2.5 text-[11.5px] gap-1.5 rounded-lg",
  sm: "h-8 px-3 text-[12.5px] gap-1.5 rounded-lg",
  md: "h-9 px-3.5 text-[13px] gap-2 rounded-xl",
};

const TONE_STYLES: Record<NonNullable<CopyPromptButtonProps["tone"]>, string> = {
  default: "bg-secondary text-secondary-foreground border border-border hover:bg-accent",
  glass: "bg-card/95 text-foreground border border-border shadow-xs hover:bg-accent",
  dark: "bg-[#1D1D1F] text-[#F5F5F7] border border-white/15 hover:bg-[#2C2C30]",
  outline:
    "bg-card text-foreground border border-border hover:border-border-strong hover:bg-accent/60",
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
  const prefersReducedMotion = useReducedMotion();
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
        "inline-flex min-w-0 shrink-0 cursor-pointer items-center justify-center font-medium tracking-[-0.01em] whitespace-nowrap transition-colors duration-150 active:scale-[0.99] outline-none select-none",
        "focus-visible:apple-ring disabled:pointer-events-none disabled:opacity-40",
        SIZE_STYLES[size],
        variant === "compact" && !label && "px-2",
        TONE_STYLES[tone],
        copied && "border-[#34C759]/35 text-[#1B8A3B] dark:border-[#30D158]/40 dark:text-[#30D158]",
        copyError && "border-destructive/45 bg-destructive/10 text-destructive",
        className,
      )}
    >
      <span className="relative flex size-3.5 items-center justify-center">
        <AnimatePresence mode="popLayout" initial={false}>
          {copyError ? (
            <motion.span
              key="error"
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              transition={prefersReducedMotion ? { duration: 0.01 } : ICON_TRANSITION}
              className="flex items-center justify-center text-destructive"
            >
              <AlertCircle className="size-3.5" strokeWidth={2.2} />
            </motion.span>
          ) : copied ? (
            <motion.span
              key="check"
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              transition={prefersReducedMotion ? { duration: 0.01 } : ICON_TRANSITION}
              className="flex items-center justify-center text-[#34C759] dark:text-[#30D158]"
            >
              <Check className="size-3.5" strokeWidth={2.5} />
            </motion.span>
          ) : (
            <motion.span
              key="idle"
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              transition={prefersReducedMotion ? { duration: 0.01 } : ICON_TRANSITION}
              className="flex items-center justify-center"
            >
              <IdleIcon className="size-3.5" strokeWidth={1.9} />
            </motion.span>
          )}
        </AnimatePresence>
      </span>

      {variant !== "compact" ? (
        <span>{activeText}</span>
      ) : (
        (label || copyError) && <span>{activeText}</span>
      )}
    </button>
  );
}
