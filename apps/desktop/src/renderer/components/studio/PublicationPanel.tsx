import type {
  ComponentPricingTier,
  ComponentPublication,
  ComponentPublicationVisibility,
} from "@bower/shared";
import { Globe } from "lucide-react";
import * as React from "react";
import { SegmentedControl } from "@/components/ui";

export interface PublicationPanelProps {
  onOpenPublishDrawer?: () => void;
  publication: ComponentPublication | undefined;
  readonly componentSlug: string;
  onChange: (next: ComponentPublication) => void;
  disabled?: boolean;
  className?: string;
}

const DEFAULT_PUBLICATION: ComponentPublication = {
  visibility: "private",
  pricingTier: "free",
};

const SAFE_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export function normalizePublication(
  publication: ComponentPublication | undefined,
): ComponentPublication {
  return {
    ...DEFAULT_PUBLICATION,
    ...(publication ?? {}),
  };
}

export function parseFreeCopyQuotaInput(raw: string): number | undefined | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(value) || value < 0 || value > 100) {
    return null;
  }
  return value;
}

export function PublicationPanel({
  publication,
  onOpenPublishDrawer,
  componentSlug,
  onChange,
  disabled = false,
  className,
}: PublicationPanelProps) {
  const normalized = normalizePublication(publication);
  const [quotaText, setQuotaText] = React.useState(
    normalized.freeCopyQuota === undefined ? "" : String(normalized.freeCopyQuota),
  );
  const [slugText, setSlugText] = React.useState(normalized.slug ?? componentSlug);
  const [slugError, setSlugError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setQuotaText(normalized.freeCopyQuota === undefined ? "" : String(normalized.freeCopyQuota));
    setSlugText(normalized.slug ?? componentSlug);
    setSlugError(null);
  }, [componentSlug, normalized.freeCopyQuota, normalized.slug]);

  return (
    <section
      className={
        className ??
        "space-y-3 rounded-[9px] border border-[var(--bower-host-border)] bg-[var(--bower-host-well)] p-3"
      }
    >
      <div className="flex items-center gap-2">
        <Globe className="size-3.5 text-[var(--bower-host-accent)]" />
        <h4 className="text-[12px] font-semibold text-[var(--bower-host-ink)]">
          公开准备（仅保存到本地）
        </h4>
        {onOpenPublishDrawer && (
          <button
            type="button"
            className="ml-auto text-xs underline"
            disabled={disabled}
            onClick={onOpenPublishDrawer}
          >
            投稿或编辑已有稿件
          </button>
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5 text-[11px] text-[var(--bower-host-ink-2)]">
          <span>可见范围</span>
          <SegmentedControl
            ariaLabel="公开范围"
            options={[
              { value: "private" as const, label: "仅本地" },
              { value: "public" as const, label: "公开" },
            ]}
            value={normalized.visibility}
            onValueChange={(value: ComponentPublicationVisibility) => {
              onChange({ ...normalized, visibility: value });
            }}
          />
        </div>
        <div className="flex flex-col gap-1.5 text-[11px] text-[var(--bower-host-ink-2)]">
          <span>授权档位</span>
          <SegmentedControl
            ariaLabel="授权档位"
            options={[
              { value: "free" as const, label: "免费" },
              { value: "pro" as const, label: "进阶" },
            ]}
            value={normalized.pricingTier}
            onValueChange={(value: ComponentPricingTier) => {
              onChange({ ...normalized, pricingTier: value });
            }}
          />
        </div>
        <label className="flex flex-col gap-1.5 text-[11px] text-[var(--bower-host-ink-2)]">
          免费复制次数
          <input
            type="text"
            inputMode="numeric"
            value={quotaText}
            disabled={disabled}
            onChange={(event) => {
              const raw = event.target.value;
              setQuotaText(raw);
              const parsed = parseFreeCopyQuotaInput(raw);
              if (parsed === null) {
                return;
              }
              onChange({ ...normalized, freeCopyQuota: parsed });
            }}
            placeholder="不限"
            className="h-8 rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-2.5 font-mono text-[12px] tabular-nums text-[var(--bower-host-ink)] outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
          />
        </label>
        <label className="flex flex-col gap-1.5 text-[11px] text-[var(--bower-host-ink-2)]">
          公开标识
          <input
            type="text"
            value={slugText}
            disabled={disabled}
            onChange={(event) => {
              const raw = event.target.value;
              setSlugText(raw);
              const trimmed = raw.trim();
              if (trimmed.length === 0) {
                setSlugError(null);
                onChange({ ...normalized, slug: undefined });
                return;
              }
              if (!SAFE_SLUG_PATTERN.test(trimmed)) {
                setSlugError("仅使用小写字母、数字与连字符");
                return;
              }
              setSlugError(null);
              onChange({ ...normalized, slug: trimmed });
            }}
            placeholder={componentSlug}
            className="h-8 rounded-[7px] border border-[var(--bower-host-border)] bg-[var(--bower-host-surface)] px-2.5 font-mono text-[12px] text-[var(--bower-host-ink)] outline-none focus-visible:ring-[3px] focus-visible:ring-[var(--bower-host-ring)]"
          />
        </label>
      </div>
      {slugError && <p className="text-[11px] text-[var(--bower-host-danger)]">{slugError}</p>}
    </section>
  );
}
