import fsp from "node:fs/promises";
import path from "node:path";
import {
  assertCanonicalPathInside,
  isCanonicalPathInsideOrEqual,
  resolveCanonicalPath,
  type VaultManager,
  writeFileAtomic,
} from "@bower/core";
import {
  BowerError,
  type ComponentExportFileName,
  deriveTasteTokens,
  type ExportComponentBundleResult,
  renderTasteCssVariables,
  SANDBOX_PREVIEW_ASSETS,
  type VaultSessionRef,
} from "@bower/shared";
import type { PreviewCompiler } from "./preview-compiler.js";

const MAX_EXPORT_ASSET_BYTES = 4 * 1024 * 1024;
const EXPORT_FILES: readonly ComponentExportFileName[] = [...SANDBOX_PREVIEW_ASSETS, "meta.json"];
const SECRET_PATTERNS = [/\bAIza[0-9A-Za-z_-]{20,}\b/, /\bsk-[A-Za-z0-9_-]{20,}\b/];
const ABSOLUTE_PATH_PATTERN =
  /(?<![A-Za-z0-9])[A-Za-z]:[\\/]|(?<![A-Za-z0-9])\/(?:Users|home|var|tmp|private)\//;

export interface ExportComponentBundleRequest {
  session: VaultSessionRef;
  slug: string;
  targetDir?: string;
}

export interface ExportComponentBundleOptions {
  vaultManager: Pick<VaultManager, "getStatus" | "getComponent" | "getTaste">;
  previewCompiler: Pick<PreviewCompiler, "compile" | "getPreviewRoot">;
  request: ExportComponentBundleRequest;
  selectDirectory?: () => Promise<string | null>;
  exportedAt?: string;
}

export interface ComponentBundleMeta {
  schemaVersion: 1;
  slug: string;
  name: string;
  category: string;
  summary: string;
  tags: string[];
  framework: string;
  version: number;
  runtimeDeps: string[];
  previewParams: Record<string, unknown>;
  publication: {
    visibility: "private" | "public";
    pricingTier: "free" | "pro";
    freeCopyQuota?: number;
    slug: string;
  };
  files: ComponentExportFileName[];
  exportedAt: string;
}

function assertNoSensitiveExportContent(
  fileName: string,
  content: string | Uint8Array,
  forbiddenPaths: readonly string[],
): void {
  const text = typeof content === "string" ? content : Buffer.from(content).toString("utf8");
  for (const forbidden of forbiddenPaths) {
    if (forbidden.length > 3 && text.includes(forbidden)) {
      throw new BowerError("INTERNAL_ERROR", `Static export leaked a local path in ${fileName}`);
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(text)) {
      throw new BowerError(
        "INTERNAL_ERROR",
        `Static export leaked credential material in ${fileName}`,
      );
    }
  }
  const pathMatch = ABSOLUTE_PATH_PATTERN.exec(text);
  if (pathMatch) {
    throw new BowerError(
      "INTERNAL_ERROR",
      `Static export contains an absolute path in ${fileName}: ${pathMatch[0]}`,
    );
  }
}

export async function exportComponentBundle(
  options: ExportComponentBundleOptions,
): Promise<ExportComponentBundleResult> {
  const { vaultManager, previewCompiler, request } = options;
  const status = vaultManager.getStatus();
  if (!status.isOpen || !status.vaultInstanceKey) {
    throw new BowerError("VAULT_NOT_OPEN", "A Vault must be open to export component bundles");
  }
  if (
    status.vaultInstanceKey !== request.session.vaultInstanceKey ||
    status.vaultEpoch !== request.session.vaultEpoch
  ) {
    throw new BowerError("VAULT_TARGET_MISMATCH", "Export session does not match the open Vault", {
      expectedVaultInstanceKey: request.session.vaultInstanceKey,
      expectedVaultEpoch: request.session.vaultEpoch,
      actualVaultInstanceKey: status.vaultInstanceKey,
      actualVaultEpoch: status.vaultEpoch,
    });
  }

  const detail = await vaultManager.getComponent(request.slug);
  if (!detail) {
    throw new BowerError("COMPONENT_NOT_FOUND", `Component not found: ${request.slug}`, {
      slug: request.slug,
    });
  }

  let rawTargetDir = request.targetDir?.trim() ?? "";
  if (!rawTargetDir) {
    const selected = await options.selectDirectory?.();
    if (!selected) {
      throw new BowerError("VALIDATION_ERROR", "未选择静态导出目录", {
        reason: "export_cancelled",
      });
    }
    rawTargetDir = selected.trim();
  }
  if (!rawTargetDir || rawTargetDir.includes("\0") || !path.isAbsolute(rawTargetDir)) {
    throw new BowerError("VALIDATION_ERROR", "导出目录必须是有效的绝对路径");
  }

  const canonicalTargetRoot = resolveCanonicalPath(path.resolve(rawTargetDir));
  const tentativeExportDir = path.resolve(canonicalTargetRoot, detail.meta.slug);
  if (
    status.vaultDir &&
    isCanonicalPathInsideOrEqual(resolveCanonicalPath(status.vaultDir), tentativeExportDir)
  ) {
    throw new BowerError("PATH_TRAVERSAL", "Export directory cannot reside inside the Vault");
  }
  if (
    status.cacheDir &&
    isCanonicalPathInsideOrEqual(resolveCanonicalPath(status.cacheDir), tentativeExportDir)
  ) {
    throw new BowerError("PATH_TRAVERSAL", "Export directory cannot reside inside the cache");
  }

  let tokens = deriveTasteTokens({}).tokens;
  if (detail.meta.tasteSlug) {
    const taste = await vaultManager.getTaste(detail.meta.tasteSlug);
    if (taste) {
      tokens = taste.tokens;
    }
  }
  const compiled = await previewCompiler.compile({
    source: detail.code,
    ...(detail.meta.runtimeDeps ? { runtimeDeps: detail.meta.runtimeDeps } : {}),
    ...(detail.meta.previewParams ? { previewParams: detail.meta.previewParams } : {}),
    tasteTokensCss: renderTasteCssVariables(tokens),
    forceRecompile: false,
  });

  const previewRoot = previewCompiler.getPreviewRoot();
  if (!previewRoot) {
    throw new BowerError("VAULT_NOT_OPEN", "Preview cache is unavailable for export");
  }
  const cacheDir = assertCanonicalPathInside(
    previewRoot,
    path.resolve(previewRoot, compiled.cacheKey),
  );

  const assets = new Map<string, Uint8Array>();
  for (const assetName of SANDBOX_PREVIEW_ASSETS) {
    const assetPath = assertCanonicalPathInside(cacheDir, path.join(cacheDir, assetName));
    const stat = await fsp.stat(assetPath);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_EXPORT_ASSET_BYTES) {
      throw new BowerError("COMPONENT_COMPILE_FAILED", `Preview asset unavailable: ${assetName}`);
    }
    assets.set(assetName, await fsp.readFile(assetPath));
  }

  const exportedAt = options.exportedAt ?? new Date().toISOString();
  const publication = detail.meta.publication;
  const meta: ComponentBundleMeta = {
    schemaVersion: 1,
    slug: detail.meta.slug,
    name: detail.meta.name,
    category: detail.meta.category,
    summary: detail.meta.summary ?? "",
    tags: [...(detail.meta.tags ?? [])],
    framework: detail.meta.framework,
    version: detail.meta.version,
    runtimeDeps: [...(detail.meta.runtimeDeps ?? ["react"])],
    previewParams: detail.meta.previewParams ?? {
      viewport: { width: 720, height: 480 },
      background: "taste",
      scale: 1,
      defaultProps: {},
      autoplay: true,
      respectReducedMotion: true,
    },
    publication: {
      visibility: publication?.visibility ?? "private",
      pricingTier: publication?.pricingTier ?? "free",
      ...(publication?.freeCopyQuota !== undefined
        ? { freeCopyQuota: publication.freeCopyQuota }
        : {}),
      slug: publication?.slug ?? detail.meta.slug,
    },
    files: [...EXPORT_FILES],
    exportedAt,
  };
  const metaJson = `${JSON.stringify(meta, null, 2)}\n`;

  const forbiddenPaths = [status.vaultDir, status.cacheDir].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  const outputFiles: Array<{ name: ComponentExportFileName; data: string | Uint8Array }> = [
    ...SANDBOX_PREVIEW_ASSETS.map((name) => ({
      name,
      data: assets.get(name) ?? new Uint8Array(),
    })),
    { name: "meta.json", data: metaJson },
  ];
  for (const file of outputFiles) {
    assertNoSensitiveExportContent(file.name, file.data, forbiddenPaths);
  }

  await fsp.mkdir(canonicalTargetRoot, { recursive: true });
  const exportDir = assertCanonicalPathInside(
    canonicalTargetRoot,
    path.join(canonicalTargetRoot, detail.meta.slug),
  );
  await fsp.mkdir(exportDir, { recursive: true });
  assertCanonicalPathInside(canonicalTargetRoot, exportDir);

  for (const file of outputFiles) {
    const destination = assertCanonicalPathInside(exportDir, path.join(exportDir, file.name));
    await writeFileAtomic(destination, file.data, { rootDir: canonicalTargetRoot });
  }

  return {
    slug: detail.meta.slug,
    exportDir,
    files: [...EXPORT_FILES],
    exportedAt,
  };
}
