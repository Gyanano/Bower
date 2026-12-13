"use client";

import type { CopyDictionary } from "@/lib/i18n";
import { UploadForm } from "./upload-form";

export function UploadPagePanel({ copy }: { copy: CopyDictionary }) {
  return <UploadForm copy={copy} buildSuccessHref={(id) => `/inspirations?selected=${id}`} />;
}
