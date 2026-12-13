import type * as React from "react";
import { cn } from "@/lib/utils";

export function PageHero({
  title,
  subtitle,
  actions,
  className,
}: {
  title: string;
  subtitle: string;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        "mx-auto flex w-full max-w-[1600px] min-w-0 flex-col gap-3 px-4 pt-5 pb-3 sm:flex-row sm:items-end sm:justify-between sm:px-6 lg:px-8",
        className,
      )}
    >
      <div className="min-w-0 space-y-1">
        <h1 className="font-headline text-2xl font-semibold tracking-[-0.025em] text-foreground sm:text-[28px]">
          {title}
        </h1>
        <p className="max-w-2xl text-[13.5px] leading-relaxed text-muted-foreground">
          {subtitle}
        </p>
      </div>
      {actions ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {actions}
        </div>
      ) : null}
    </header>
  );
}
