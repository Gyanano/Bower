"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Sparkles } from "lucide-react";
import { FileDropzone } from "@/components/kokonutui/file-dropzone";
import { useBowerShell } from "@/components/layout/app-shell";
import { MagneticButton } from "@/components/smoothui/magnetic-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { analyzeInspiration, createInspiration, getApiErrorMessage } from "@/lib/api";
import type { CopyDictionary } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export function UploadForm({
  copy,
  buildSuccessHref,
  onComplete,
  onCancel,
  className,
}: {
  copy: CopyDictionary;
  buildSuccessHref: (id: string) => string;
  onComplete?: () => void;
  onCancel?: () => void;
  className?: string;
}) {
  const router = useRouter();
  const { setIslandState } = useBowerShell();
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);

  async function handleUpload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedFile) {
      setUploadError(copy.noFileSelected);
      return;
    }

    setUploadError(null);
    setIsUploading(true);
    setIslandState({
      status: "uploading",
      title: copy.islandUploading,
      subtitle: selectedFile.name,
      progress: 35,
    });

    const formData = new FormData();
    formData.append("file", selectedFile, selectedFile.name);
    if (title.trim()) formData.append("title", title.trim());
    if (sourceUrl.trim()) formData.append("source_url", sourceUrl.trim());
    if (notes.trim()) formData.append("notes", notes.trim());

    try {
      const created = await createInspiration(formData);
      const nextHref = buildSuccessHref(created.data.id);
      setSelectedFile(null);
      setTitle("");
      setSourceUrl("");
      setNotes("");
      onComplete?.();
      router.push(nextHref);
      router.refresh();

      setIslandState({
        status: "analyzing",
        title: copy.islandAnalyzing,
        subtitle: created.data.title || created.data.original_filename,
        progress: 72,
      });

      void (async () => {
        try {
          await analyzeInspiration(created.data.id);
          setIslandState(
            {
              status: "copied",
              title: copy.islandAnalysisDone,
              subtitle: created.data.title || created.data.original_filename,
              progress: 100,
            },
            3200,
          );
        } catch (analyzeError) {
          setIslandState(
            {
              status: "error",
              title: copy.analysisFailed,
              subtitle: getApiErrorMessage(analyzeError),
            },
            4200,
          );
        } finally {
          router.refresh();
        }
      })();
    } catch (error) {
      const msg = getApiErrorMessage(error);
      setUploadError(msg);
      setIslandState(
        {
          status: "error",
          title: copy.islandError,
          subtitle: msg,
        },
        4000,
      );
    } finally {
      setIsUploading(false);
    }
  }

  return (
    <form className={cn("min-w-0 space-y-4", className)} onSubmit={handleUpload}>
      <div className="space-y-1.5">
        <label className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
          {copy.imageFileLabel}
        </label>
        <FileDropzone
          file={selectedFile}
          onFileSelect={(file) => {
            setUploadError(null);
            setSelectedFile(file);
          }}
          disabled={isUploading}
          enableGlobalPaste
          onError={(message) => setUploadError(message)}
          labels={{
            title: copy.dropzoneTitle,
            subtitle: copy.dropzoneSubtitle,
            pasteHint: "Ctrl + V",
            browseLabel: copy.chooseFile,
          }}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
            {copy.titleField}
          </label>
          <Input
            name="title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={copy.titlePlaceholder}
            className="rounded-lg bg-surface"
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
            {copy.urlField}
          </label>
          <Input
            name="source_url"
            value={sourceUrl}
            onChange={(event) => setSourceUrl(event.target.value)}
            placeholder="https://example.com"
            type="url"
            className="rounded-lg bg-surface"
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <label className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
          {copy.notesField}
        </label>
        <textarea
          name="notes"
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          placeholder={copy.notesPlaceholder}
          rows={3}
          className="w-full resize-y rounded-lg border border-input bg-surface px-3 py-2 text-[13px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:apple-ring"
        />
      </div>

      {uploadError ? (
        <p role="alert" className="rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">
          {uploadError}
        </p>
      ) : null}

      <div className="flex flex-col-reverse gap-2.5 pt-2 sm:flex-row sm:justify-end">
        {onCancel ? (
          <Button type="button" variant="outline" onClick={onCancel} className="rounded-lg">
            {copy.cancel}
          </Button>
        ) : null}
        <MagneticButton
          type="submit"
          variant="primary"
          size="md"
          disabled={isUploading || !selectedFile}
        >
          <Sparkles className="size-4" />
          <span>{isUploading ? copy.saving : copy.save}</span>
        </MagneticButton>
      </div>
    </form>
  );
}
