import { Check, Copy, Sparkles, Terminal } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import * as React from "react";
import { cn } from "@/lib/utils";

export type CopyPromptVariant = "prompt" | "claude" | "codex" | "compact";

export interface CopyPromptData {
  title?: string | null;
  summary?: string | null;
  tags?: string[];
  colors?: string[];
  prompt?: string | null;
  sourceUrl?: string | null;
}

export interface CopyPromptButtonProps {
  variant?: CopyPromptVariant;
  text?: string;
  data?: CopyPromptData;
  label?: string;
  copiedLabel?: string;
  size?: "xs" | "sm" | "md";
  tone?: "default" | "glass" | "dark" | "outline";
  className?: string;
  onCopied?: (formattedText: string, variant: CopyPromptVariant) => void;
  disabled?: boolean;
  stopPropagation?: boolean;
}

const ICON_TRANSITION = {
  duration: 0.15,
  ease: [0.22, 1, 0.36, 1],
} as const;

export function formatPromptForVariant(
  variant: CopyPromptVariant,
  data?: CopyPromptData,
  fallbackText?: string,
): string {
  const cleanPrompt = data?.prompt?.trim() || fallbackText?.trim() || "";
  const cleanSummary = data?.summary?.trim() || "";
  const tags = (data?.tags ?? []).map((item) => item.trim()).filter(Boolean);
  const colors = (data?.colors ?? []).map((item) => item.trim()).filter(Boolean);

  if (variant === "compact") {
    return cleanPrompt || cleanSummary;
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
  size = "sm",
  tone = "default",
  className,
  onCopied,
  disabled = false,
  stopPropagation = false,
}: CopyPromptButtonProps) {
  const prefersReducedMotion = useReducedMotion();
  const [copied, setCopied] = React.useState(false);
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

    try {
      await navigator.clipboard.writeText(formattedPayload);
      setCopied(true);
      onCopied?.(formattedPayload, variant);

      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
      resetTimerRef.current = window.setTimeout(() => {
        setCopied(false);
      }, 1800);
    } catch {
      // Clipboard API may fail if document is unfocused; fail silently without crashing UI.
    }
  };

  const IdleIcon = variant === "claude" ? Sparkles : variant === "codex" ? Terminal : Copy;

  return (
    <button
      type="button"
      disabled={isDisabled}
      onClick={(event) => {
        void handleCopy(event);
      }}
      title={copied ? copiedLabel : resolvedLabel}
      aria-label={copied ? copiedLabel : resolvedLabel}
      aria-live="polite"
      className={cn(
        "inline-flex min-w-0 shrink-0 cursor-pointer items-center justify-center font-medium tracking-[-0.01em] whitespace-nowrap transition-colors duration-150 active:scale-[0.99] outline-none select-none",
        "focus-visible:apple-ring disabled:pointer-events-none disabled:opacity-40",
        SIZE_STYLES[size],
        variant === "compact" && !label && "px-2",
        TONE_STYLES[tone],
        copied && "border-[#34C759]/35 text-[#1B8A3B] dark:border-[#30D158]/40 dark:text-[#30D158]",
        className,
      )}
    >
      <span className="relative flex size-3.5 items-center justify-center">
        <AnimatePresence mode="popLayout" initial={false}>
          {copied ? (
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
        <span>{copied ? copiedLabel : resolvedLabel}</span>
      ) : (
        label && <span>{copied ? copiedLabel : label}</span>
      )}
    </button>
  );
}
