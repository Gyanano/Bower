"use client";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { CopyDictionary } from "@/lib/i18n";
import { UploadForm } from "./upload-form";

export function UploadDialog({
  open,
  onOpenChange,
  copy,
  buildHref,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  copy: CopyDictionary;
  buildHref: (overrides: Record<string, string | null | undefined>) => string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-full overflow-hidden rounded-2xl border border-border-strong bg-card p-6 shadow-2xl sm:max-w-[540px]">
        <DialogHeader className="space-y-1 text-left">
          <DialogTitle className="font-headline text-xl font-semibold tracking-tight text-foreground">
            {copy.uploadTitle}
          </DialogTitle>
          <DialogDescription className="text-[13px] leading-relaxed text-muted-foreground">
            {copy.uploadHint}
          </DialogDescription>
        </DialogHeader>

        <UploadForm
          copy={copy}
          buildSuccessHref={(id) => buildHref({ compose: null, selected: id })}
          onCancel={() => onOpenChange(false)}
          onComplete={() => onOpenChange(false)}
          className="mt-2"
        />
      </DialogContent>
    </Dialog>
  );
}
