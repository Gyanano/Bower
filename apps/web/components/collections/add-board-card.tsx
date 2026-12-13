"use client";

import { useRouter } from "next/navigation";
import { startTransition, useState, type FormEvent } from "react";
import { Plus } from "lucide-react";
import { useBowerShell } from "@/components/layout/app-shell";
import { MagneticButton } from "@/components/smoothui/magnetic-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { createBoard, getApiErrorMessage } from "@/lib/api";
import type { CopyDictionary } from "@/lib/i18n";

export function AddBoardCard({ copy }: { copy: CopyDictionary }) {
  const router = useRouter();
  const { setIslandState } = useBowerShell();
  const [isExpanded, setIsExpanded] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setIsSaving(true);
    try {
      const created = await createBoard({ name: name.trim() });
      setName("");
      setIsExpanded(false);
      setIslandState(
        {
          status: "copied",
          title: copy.addBoardSuccess,
          subtitle: created.data.name,
        },
        2400,
      );
      startTransition(() => router.refresh());
    } catch (submissionError) {
      setError(getApiErrorMessage(submissionError));
    } finally {
      setIsSaving(false);
    }
  }

  if (isExpanded) {
    return (
      <div className="flex h-full flex-col justify-between rounded-[1.25rem] border border-primary/40 bg-card p-5 shadow-xs">
        <form className="flex h-full flex-col gap-3.5" onSubmit={handleSubmit}>
          <div className="space-y-1">
            <h3 className="font-headline text-[15px] font-semibold tracking-tight text-foreground">
              {copy.addBoard}
            </h3>
            <p className="text-[12px] leading-relaxed text-muted-foreground">
              {copy.addBoardHint}
            </p>
          </div>

          <Input
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={copy.addBoardPlaceholder}
            maxLength={80}
            className="rounded-lg bg-surface"
          />

          {error ? <p className="text-[12px] text-destructive">{error}</p> : null}

          <div className="mt-auto flex flex-wrap gap-2 pt-1">
            <MagneticButton
              type="submit"
              variant="primary"
              size="sm"
              disabled={isSaving || !name.trim()}
            >
              {isSaving ? copy.saving : copy.addBoardSubmit}
            </MagneticButton>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isSaving}
              onClick={() => setIsExpanded(false)}
              className="rounded-lg"
            >
              {copy.cancel}
            </Button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => setIsExpanded(true)}
      className="group flex h-full w-full cursor-pointer flex-col overflow-hidden rounded-[1.25rem] border border-dashed border-border-strong bg-surface/75 text-center transition-colors duration-150 hover:border-primary/50 hover:bg-card"
    >
      <div className="flex aspect-[4/3] w-full shrink-0 flex-col items-center justify-center px-6">
        <Plus
          size={28}
          strokeWidth={1.75}
          className="text-muted-foreground transition-all duration-150 group-hover:scale-110 group-hover:text-primary"
        />
        <p className="mt-3 font-headline text-[14.5px] font-semibold tracking-tight text-foreground">
          {copy.addBoard}
        </p>
        <p className="mt-1 max-w-[14rem] text-[12px] leading-relaxed text-muted-foreground">
          {copy.addBoardHint}
        </p>
      </div>
      <div className="min-h-[46px] shrink-0 px-4 py-3" aria-hidden="true" />
    </button>
  );
}
