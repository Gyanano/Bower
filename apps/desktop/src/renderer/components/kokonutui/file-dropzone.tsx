// biome-ignore-all lint/a11y/useSemanticElements: the drop surface nests preview action buttons, so it stays a div with role="button"
import { ClipboardPaste, FileImage, RefreshCw, UploadCloud, X } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import * as React from "react";
import { cn } from "@/lib/utils";

export interface FileDropzoneLabels {
  title?: string;
  subtitle?: string;
  pasteHint?: string;
  browseLabel?: string;
  replaceLabel?: string;
  clearLabel?: string;
  invalidType?: string;
  fileTooLarge?: string;
}

export interface FileDropzoneProps {
  file: File | null;
  onFileSelect: (file: File | null) => void;
  accept?: string;
  maxSizeBytes?: number;
  disabled?: boolean;
  enableGlobalPaste?: boolean;
  previewUrl?: string | null;
  className?: string;
  onError?: (message: string) => void;
  labels?: FileDropzoneLabels;
  variant?: "default" | "stage";
  stageFooter?: React.ReactNode;
}

const DEFAULT_ACCEPT = "image/png,image/jpeg,image/webp";
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const DROP_TRANSITION = {
  duration: 0.16,
  ease: [0.22, 1, 0.36, 1],
} as const;

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isAcceptedImage(file: File, accept: string): boolean {
  const allowed = accept
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (allowed.length === 0) return file.type.startsWith("image/");
  return allowed.some((pattern) => {
    if (pattern.endsWith("/*")) {
      return file.type.toLowerCase().startsWith(pattern.slice(0, -1));
    }
    return file.type.toLowerCase() === pattern;
  });
}

export function FileDropzone({
  file,
  onFileSelect,
  accept = DEFAULT_ACCEPT,
  maxSizeBytes = DEFAULT_MAX_BYTES,
  disabled = false,
  enableGlobalPaste = false,
  previewUrl,
  className,
  onError,
  labels,
  variant = "default",
  stageFooter,
}: FileDropzoneProps) {
  const isStage = variant === "stage";
  const prefersReducedMotion = useReducedMotion();
  const [isMac, setIsMac] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = React.useState(false);
  const [objectUrl, setObjectUrl] = React.useState<string | null>(null);
  const [localError, setLocalError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform)) {
      setIsMac(true);
    }
  }, []);

  React.useEffect(() => {
    if (!file) {
      setObjectUrl(null);
      return;
    }

    const nextUrl = URL.createObjectURL(file);
    setObjectUrl(nextUrl);
    return () => {
      URL.revokeObjectURL(nextUrl);
    };
  }, [file]);

  const validateAndSelect = React.useCallback(
    (candidate: File | null | undefined) => {
      if (!candidate || disabled) return;

      if (!isAcceptedImage(candidate, accept)) {
        const message = labels?.invalidType ?? "Please choose a PNG, JPEG, or WEBP image.";
        setLocalError(message);
        onError?.(message);
        return;
      }

      if (candidate.size > maxSizeBytes) {
        const message =
          labels?.fileTooLarge ??
          `Image exceeds ${Math.round(maxSizeBytes / (1024 * 1024))} MB limit.`;
        setLocalError(message);
        onError?.(message);
        return;
      }

      setLocalError(null);
      onFileSelect(candidate);
    },
    [
      accept,
      disabled,
      labels?.fileTooLarge,
      labels?.invalidType,
      maxSizeBytes,
      onError,
      onFileSelect,
    ],
  );

  React.useEffect(() => {
    if (!enableGlobalPaste || disabled) return;

    const handleWindowPaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isTextInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        Boolean(target?.isContentEditable);
      if (isTextInput) return;

      const items = event.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const pasted = item.getAsFile();
          if (pasted) {
            event.preventDefault();
            validateAndSelect(pasted);
            return;
          }
        }
      }
    };

    window.addEventListener("paste", handleWindowPaste);
    return () => window.removeEventListener("paste", handleWindowPaste);
  }, [disabled, enableGlobalPaste, validateAndSelect]);

  const resolvedPreview = objectUrl || previewUrl || null;

  const handlePasteInZone = (event: React.ClipboardEvent<HTMLDivElement>) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (item.type.startsWith("image/")) {
        const pasted = item.getAsFile();
        if (pasted) {
          event.preventDefault();
          validateAndSelect(pasted);
          return;
        }
      }
    }
  };

  const dragHandlers: React.HTMLAttributes<HTMLDivElement> = {
    onDragEnter: (event) => {
      event.preventDefault();
      if (!disabled) setIsDragging(true);
    },
    onDragOver: (event) => {
      event.preventDefault();
      if (!disabled) setIsDragging(true);
    },
    onDragLeave: (event) => {
      event.preventDefault();
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
        setIsDragging(false);
      }
    },
    onDrop: (event) => {
      event.preventDefault();
      setIsDragging(false);
      const dropped = event.dataTransfer.files?.[0];
      validateAndSelect(dropped);
    },
  };

  const dropSurface = (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      aria-label={labels?.title ?? "Drop image here or browse"}
      onPaste={handlePasteInZone}
      onClick={() => {
        if (!disabled && !resolvedPreview) {
          inputRef.current?.click();
        }
      }}
      onKeyDown={(event) => {
        if (!disabled && !resolvedPreview && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          inputRef.current?.click();
        }
      }}
      {...(!isStage ? dragHandlers : {})}
      className={cn(
        "relative min-w-0 outline-none focus-visible:apple-ring",
        isStage
          ? cn(
              "rounded-[1.45rem] transition-colors duration-150",
              !resolvedPreview && "cursor-pointer",
            )
          : cn(
              "overflow-hidden rounded-2xl border-2 border-dashed transition-colors duration-150",
              isDragging
                ? "border-primary bg-primary/8"
                : resolvedPreview
                  ? "border-border bg-card apple-shadow-card"
                  : "cursor-pointer border-border-strong bg-surface/80 hover:border-primary/45 hover:bg-card/85",
              disabled && "pointer-events-none opacity-55",
            ),
      )}
    >
      <AnimatePresence mode="wait" initial={false}>
        {resolvedPreview ? (
          <motion.div
            key="preview"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={prefersReducedMotion ? { duration: 0.01 } : DROP_TRANSITION}
            className="relative min-w-0 p-3"
          >
            <div className="relative flex h-56 w-full items-center justify-center overflow-hidden rounded-xl bg-muted/70">
              <img
                src={resolvedPreview}
                alt={file?.name ?? "Selected preview"}
                className="max-h-full max-w-full object-contain"
              />

              <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    inputRef.current?.click();
                  }}
                  aria-label={labels?.replaceLabel ?? "Replace image"}
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-border bg-card/95 px-2.5 text-[11.5px] font-medium text-foreground shadow-xs transition-colors duration-150 hover:bg-accent"
                >
                  <RefreshCw className="size-3" />
                  <span>{labels?.replaceLabel ?? "Replace"}</span>
                </button>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    setLocalError(null);
                    onFileSelect(null);
                  }}
                  aria-label={labels?.clearLabel ?? "Clear image"}
                  className="flex size-7 cursor-pointer items-center justify-center rounded-lg border border-border bg-card/95 text-foreground shadow-xs transition-colors duration-150 hover:bg-accent hover:text-destructive"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            </div>

            {file && (
              <div className="mt-2.5 flex min-w-0 items-center justify-between gap-2 px-1">
                <div className="inline-flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-surface px-2.5 py-1">
                  <FileImage className="size-3.5 shrink-0 text-primary" />
                  <span className="truncate text-[12px] font-medium text-foreground">
                    {file.name}
                  </span>
                </div>
                <span className="shrink-0 rounded-lg bg-muted px-2.5 py-1 font-mono text-[11px] tabular-nums text-muted-foreground">
                  {formatFileSize(file.size)}
                </span>
              </div>
            )}
          </motion.div>
        ) : (
          <motion.div
            key="empty"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={prefersReducedMotion ? { duration: 0.01 } : DROP_TRANSITION}
            className={cn(
              "flex flex-col items-center justify-center px-6 text-center",
              isStage
                ? "min-h-[300px] sm:min-h-[340px] lg:min-h-[calc(100vh-25rem)] max-h-[460px] py-12"
                : "py-8",
            )}
          >
            <div
              className={cn(
                "flex items-center justify-center text-primary transition-colors duration-150",
                isStage
                  ? cn("mb-4 size-12 rounded-full bg-primary/10", isDragging && "bg-primary/15")
                  : cn(
                      "mb-3 size-11 rounded-xl border border-border bg-card shadow-xs",
                      isDragging && "border-primary bg-primary/10",
                    ),
              )}
            >
              <UploadCloud className="size-5" strokeWidth={1.8} />
            </div>

            <p
              className={cn(
                "font-semibold text-foreground",
                isStage ? "text-[15px] tracking-[-0.015em]" : "text-[14px] tracking-[-0.01em]",
              )}
            >
              {labels?.title ?? "Drop screenshot here, or click to choose"}
            </p>
            <p
              className={cn(
                "text-muted-foreground",
                isStage ? "mt-1.5 max-w-md text-[13px]" : "mt-1 text-[12.5px]",
              )}
            >
              {labels?.subtitle ?? "PNG, JPEG, WEBP up to 10 MB"}
            </p>

            <div
              className={cn(
                "flex flex-wrap items-center justify-center",
                isStage ? "mt-5 gap-2.5" : "mt-4 gap-2",
              )}
            >
              {isStage ? (
                <>
                  <span className="inline-flex items-center rounded-full bg-primary/12 px-3.5 py-1.5 text-[12px] font-medium text-primary transition-colors hover:bg-primary/18">
                    {labels?.browseLabel ?? "Browse Files"}
                  </span>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-card/85 px-3 py-1.5 text-[12px] font-medium text-muted-foreground">
                    <ClipboardPaste className="size-3.5 text-primary" />
                    <span>{labels?.pasteHint ?? (isMac ? "⌘ + V Paste" : "Ctrl + V Paste")}</span>
                  </span>
                </>
              ) : (
                <>
                  <span className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1 text-[11.5px] font-medium text-muted-foreground">
                    <ClipboardPaste className="size-3.5 text-primary" />
                    <span>{labels?.pasteHint ?? (isMac ? "⌘ + V Paste" : "Ctrl + V Paste")}</span>
                  </span>
                  <span className="inline-flex items-center rounded-lg bg-primary/10 px-2.5 py-1 text-[11.5px] font-medium text-primary">
                    {labels?.browseLabel ?? "Browse Files"}
                  </span>
                </>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );

  return (
    <div className={cn("w-full space-y-2", className)}>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        disabled={disabled}
        className="sr-only"
        onChange={(event) => {
          const chosen = event.target.files?.[0];
          validateAndSelect(chosen);
          event.target.value = "";
        }}
      />

      {isStage ? (
        <div
          {...dragHandlers}
          className={cn(
            "relative min-w-0 overflow-hidden rounded-[1.5rem] border border-dashed transition-colors duration-150",
            isDragging
              ? "border-primary bg-primary/8"
              : resolvedPreview
                ? "border-border bg-card apple-shadow-card"
                : "border-border-strong bg-surface/70 hover:border-primary/45 hover:bg-card/50",
            disabled && "pointer-events-none opacity-55",
          )}
        >
          {dropSurface}
          {stageFooter}
        </div>
      ) : (
        dropSurface
      )}

      {localError && (
        <p role="alert" className="px-1 text-[12px] font-medium text-destructive">
          {localError}
        </p>
      )}
    </div>
  );
}
