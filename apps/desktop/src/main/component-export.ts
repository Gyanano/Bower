import fsp from "node:fs/promises";
import path from "node:path";
import {
  assertCanonicalPathInside,
  assertNoSymlinkAlongSegmentsAsync,
  isCanonicalPathInsideOrEqual,
  resolveCanonicalPath,
  type VaultManager,
  validateComponentSource,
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
import {
  type PreviewCompiler,
  resolvePreviewCacheEntryDir,
  verifyPreviewCacheKeyMarker,
} from "./preview-compiler.js";

const MAX_EXPORT_ASSET_BYTES = 4 * 1024 * 1024;
const EXPORT_FILES: readonly ComponentExportFileName[] = [...SANDBOX_PREVIEW_ASSETS, "meta.json"];
const SECRET_PATTERNS = [/\bAIza[0-9A-Za-z_-]{20,}\b/, /\bsk-[A-Za-z0-9_-]{20,}\b/];
const ABSOLUTE_PATH_PATTERN =
  /(?<![A-Za-z0-9])[A-Za-z]:[\\/]|(?<![A-Za-z0-9])\/(?:Users|home|var|tmp|private)\//;
const REMOTE_URL_PATTERN = /\bhttps?:\/\//i;

export const OFFLINE_EXPORT_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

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
  protectedDirs?: readonly string[];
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

const ALLOWED_META_FIELDS = new Set([
  "schemaVersion",
  "slug",
  "name",
  "category",
  "summary",
  "tags",
  "framework",
  "version",
  "runtimeDeps",
  "previewParams",
  "publication",
  "files",
  "exportedAt",
]);

const ALLOWED_PUBLICATION_FIELDS = new Set(["visibility", "pricingTier", "freeCopyQuota", "slug"]);

const ALLOWED_PREVIEW_PARAM_FIELDS = new Set([
  "viewport",
  "background",
  "scale",
  "defaultProps",
  "autoplay",
  "respectReducedMotion",
]);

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

function assertActiveExportSession(
  vaultManager: Pick<VaultManager, "getStatus">,
  expected: VaultSessionRef,
): void {
  const latest = vaultManager.getStatus();
  if (
    !latest.isOpen ||
    !latest.vaultInstanceKey ||
    latest.vaultInstanceKey !== expected.vaultInstanceKey ||
    latest.vaultEpoch !== expected.vaultEpoch
  ) {
    throw new BowerError(
      "VAULT_TARGET_MISMATCH",
      "Active Vault session changed during static export",
      {
        expectedVaultInstanceKey: expected.vaultInstanceKey,
        expectedVaultEpoch: expected.vaultEpoch,
        actualVaultInstanceKey: latest.vaultInstanceKey ?? null,
        actualVaultEpoch: latest.vaultEpoch ?? null,
      },
    );
  }
}

function injectOfflineCspMeta(html: string): string {
  const metaTag = `<meta http-equiv="Content-Security-Policy" content="${OFFLINE_EXPORT_CSP}" />`;
  if (!html.includes("</head>")) {
    throw new BowerError(
      "INTERNAL_ERROR",
      "Preview shell is missing a closing head tag for offline CSP injection",
    );
  }
  if (html.includes('http-equiv="Content-Security-Policy"')) {
    return html;
  }
  return html.replace("</head>", `    ${metaTag}\n  </head>`);
}

function sanitizePreviewParamsForExport(params: unknown): Record<string, unknown> {
  const fallback = {
    viewport: { width: 720, height: 480 },
    background: "taste",
    scale: 1,
    defaultProps: {},
    autoplay: true,
    respectReducedMotion: true,
  };
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return fallback;
  }
  const record = params as Record<string, unknown>;
  const viewportRaw =
    record.viewport && typeof record.viewport === "object" && !Array.isArray(record.viewport)
      ? (record.viewport as Record<string, unknown>)
      : {};
  const defaultPropsRaw =
    record.defaultProps &&
    typeof record.defaultProps === "object" &&
    !Array.isArray(record.defaultProps)
      ? (record.defaultProps as Record<string, unknown>)
      : {};
  const defaultProps: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(defaultPropsRaw)) {
    if (
      key.length <= 64 &&
      (typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean" ||
        value === null)
    ) {
      defaultProps[key] = value;
    }
  }
  const result: Record<string, unknown> = {
    viewport: {
      width: typeof viewportRaw.width === "number" ? viewportRaw.width : 720,
      height: typeof viewportRaw.height === "number" ? viewportRaw.height : 480,
    },
    background:
      record.background === "host" ||
      record.background === "light" ||
      record.background === "dark" ||
      record.background === "checker" ||
      record.background === "taste"
        ? record.background
        : "taste",
    scale: typeof record.scale === "number" ? record.scale : 1,
    defaultProps,
    autoplay: typeof record.autoplay === "boolean" ? record.autoplay : true,
    respectReducedMotion:
      typeof record.respectReducedMotion === "boolean" ? record.respectReducedMotion : true,
  };
  for (const key of Object.keys(result)) {
    if (!ALLOWED_PREVIEW_PARAM_FIELDS.has(key)) {
      delete result[key];
    }
  }
  return result;
}

function buildWhitelistedBundleMeta(
  detail: { meta: Record<string, unknown>; code: string },
  exportedAt: string,
): ComponentBundleMeta {
  const metaRecord = detail.meta;
  const publicationRaw =
    metaRecord.publication &&
    typeof metaRecord.publication === "object" &&
    !Array.isArray(metaRecord.publication)
      ? (metaRecord.publication as Record<string, unknown>)
      : null;
  const publication: ComponentBundleMeta["publication"] = {
    visibility: publicationRaw?.visibility === "public" ? "public" : "private",
    pricingTier: publicationRaw?.pricingTier === "pro" ? "pro" : "free",
    ...(typeof publicationRaw?.freeCopyQuota === "number" &&
    Number.isInteger(publicationRaw.freeCopyQuota) &&
    publicationRaw.freeCopyQuota >= 0 &&
    publicationRaw.freeCopyQuota <= 100
      ? { freeCopyQuota: publicationRaw.freeCopyQuota as number }
      : {}),
    slug:
      typeof publicationRaw?.slug === "string" && publicationRaw.slug.length > 0
        ? publicationRaw.slug
        : String(metaRecord.slug ?? ""),
  };
  const tags = Array.isArray(metaRecord.tags)
    ? metaRecord.tags.filter((tag): tag is string => typeof tag === "string").map((tag) => tag)
    : [];
  const runtimeDeps = Array.isArray(metaRecord.runtimeDeps)
    ? metaRecord.runtimeDeps
        .filter((dep): dep is string => typeof dep === "string")
        .filter((dep) => ["react", "react-dom", "lucide-react", "motion"].includes(dep))
    : ["react"];
  const meta: ComponentBundleMeta = {
    schemaVersion: 1,
    slug: String(metaRecord.slug ?? ""),
    name: String(metaRecord.name ?? ""),
    category: String(metaRecord.category ?? ""),
    summary: typeof metaRecord.summary === "string" ? metaRecord.summary : "",
    tags,
    framework: String(metaRecord.framework ?? "react-tailwind"),
    version: typeof metaRecord.version === "number" ? metaRecord.version : 1,
    runtimeDeps: runtimeDeps.length > 0 ? [...new Set(runtimeDeps)] : ["react"],
    previewParams: sanitizePreviewParamsForExport(metaRecord.previewParams),
    publication,
    files: [...EXPORT_FILES],
    exportedAt,
  };
  for (const key of Object.keys(meta)) {
    if (!ALLOWED_META_FIELDS.has(key)) {
      throw new BowerError(
        "INTERNAL_ERROR",
        `Static export meta contains unexpected field: ${key}`,
      );
    }
  }
  for (const key of Object.keys(meta.publication)) {
    if (!ALLOWED_PUBLICATION_FIELDS.has(key)) {
      throw new BowerError(
        "INTERNAL_ERROR",
        `Static export publication contains unexpected field: ${key}`,
      );
    }
  }
  const metaJson = `${JSON.stringify(meta, null, 2)}\n`;
  const parsed = JSON.parse(metaJson) as Record<string, unknown>;
  if (Object.keys(parsed).some((key) => !ALLOWED_META_FIELDS.has(key))) {
    throw new BowerError("INTERNAL_ERROR", "Static export meta failed whitelist validation");
  }
  return meta;
}

async function assertLeafNotSymlink(targetPath: string): Promise<void> {
  try {
    const stat = await fsp.lstat(targetPath);
    if (stat.isSymbolicLink()) {
      throw new BowerError("PATH_TRAVERSAL", `Symlink or junction disallowed at: ${targetPath}`, {
        path: targetPath,
      });
    }
  } catch (err) {
    if (BowerError.isBowerError(err)) {
      throw err;
    }
    if (
      !(
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        (err as { code?: string }).code === "ENOENT"
      )
    ) {
      throw new BowerError("PATH_TRAVERSAL", `Failed to inspect export path: ${targetPath}`, {
        path: targetPath,
      });
    }
  }
}

async function assertExportDirState(
  canonicalTargetRoot: string,
  slug: string,
  canonicalProtectedDirs: readonly string[],
): Promise<string> {
  const literalExportDir = await assertNoSymlinkAlongSegmentsAsync(canonicalTargetRoot, [slug]);
  const canonicalExportDir = assertCanonicalPathInside(canonicalTargetRoot, literalExportDir);
  for (const protectedDir of canonicalProtectedDirs) {
    if (
      isCanonicalPathInsideOrEqual(protectedDir, canonicalExportDir) ||
      isCanonicalPathInsideOrEqual(canonicalExportDir, protectedDir)
    ) {
      throw new BowerError(
        "PATH_TRAVERSAL",
        "Export directory cannot overlap with Vault, cache or protected application data",
        {
          exportDir: canonicalExportDir,
        },
      );
    }
  }
  let stat: Awaited<ReturnType<typeof fsp.lstat>> | null = null;
  try {
    stat = await fsp.lstat(literalExportDir);
  } catch (err) {
    if (
      !(
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        (err as { code?: string }).code === "ENOENT"
      )
    ) {
      throw new BowerError(
        "PATH_TRAVERSAL",
        `Failed to inspect export directory: ${literalExportDir}`,
        {
          exportDir: literalExportDir,
        },
      );
    }
  }
  if (stat) {
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new BowerError(
        "PATH_TRAVERSAL",
        `Symlink or non-directory disallowed at export path: ${literalExportDir}`,
        { exportDir: literalExportDir },
      );
    }
    const entries = await fsp.readdir(literalExportDir);
    if (entries.length > 0) {
      throw new BowerError(
        "PATH_TRAVERSAL",
        "Export directory must be new or empty to prevent overwriting existing files",
        { exportDir: literalExportDir, entryCount: entries.length },
      );
    }
  }
  return canonicalExportDir;
}

export async function exportComponentBundle(
  options: ExportComponentBundleOptions,
): Promise<ExportComponentBundleResult> {
  const { vaultManager, previewCompiler, request } = options;
  const lockedSession: VaultSessionRef = {
    vaultInstanceKey: request.session.vaultInstanceKey,
    vaultEpoch: request.session.vaultEpoch,
  };
  assertActiveExportSession(vaultManager, lockedSession);

  const detail = await vaultManager.getComponent(request.slug);
  if (!detail) {
    throw new BowerError("COMPONENT_NOT_FOUND", `Component not found: ${request.slug}`, {
      slug: request.slug,
    });
  }
  validateComponentSource(detail.code, { runtimeDeps: detail.meta.runtimeDeps });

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
  assertActiveExportSession(vaultManager, lockedSession);

  const rawResolvedTargetRoot = path.resolve(rawTargetDir);
  await assertLeafNotSymlink(rawResolvedTargetRoot);
  const canonicalTargetRoot = resolveCanonicalPath(rawResolvedTargetRoot);
  await assertLeafNotSymlink(canonicalTargetRoot);

  const status = vaultManager.getStatus();
  if (
    !status.isOpen ||
    !status.vaultInstanceKey ||
    status.vaultInstanceKey !== lockedSession.vaultInstanceKey ||
    status.vaultEpoch !== lockedSession.vaultEpoch
  ) {
    throw new BowerError(
      "VAULT_TARGET_MISMATCH",
      "Active Vault session changed during static export",
      {
        expectedVaultInstanceKey: lockedSession.vaultInstanceKey,
        expectedVaultEpoch: lockedSession.vaultEpoch,
        actualVaultInstanceKey: status.vaultInstanceKey ?? null,
        actualVaultEpoch: status.vaultEpoch ?? null,
      },
    );
  }
  const canonicalProtectedDirs = [
    status.vaultDir,
    status.cacheDir,
    ...(options.protectedDirs ?? []),
  ]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .map((value) => resolveCanonicalPath(value));
  const existingExportDir = await assertExportDirState(
    canonicalTargetRoot,
    detail.meta.slug,
    canonicalProtectedDirs,
  );

  let tokens = deriveTasteTokens({}).tokens;
  if (detail.meta.tasteSlug) {
    const taste = await vaultManager.getTaste(detail.meta.tasteSlug);
    if (taste) {
      tokens = taste.tokens;
    }
  }
  assertActiveExportSession(vaultManager, lockedSession);
  const compiled = await previewCompiler.compile({
    session: lockedSession,
    source: detail.code,
    ...(detail.meta.runtimeDeps ? { runtimeDeps: detail.meta.runtimeDeps } : {}),
    ...(detail.meta.previewParams ? { previewParams: detail.meta.previewParams } : {}),
    tasteTokensCss: renderTasteCssVariables(tokens),
    forceRecompile: false,
  });
  assertActiveExportSession(vaultManager, lockedSession);

  const previewRoot = previewCompiler.getPreviewRoot();
  if (!previewRoot) {
    throw new BowerError("VAULT_NOT_OPEN", "Preview cache is unavailable for export");
  }
  const cacheDir = assertCanonicalPathInside(
    previewRoot,
    resolvePreviewCacheEntryDir(previewRoot, compiled.cacheKey),
  );
  const markerMatches = await verifyPreviewCacheKeyMarker(previewRoot, cacheDir, compiled.cacheKey);
  if (!markerMatches) {
    throw new BowerError(
      "COMPONENT_COMPILE_FAILED",
      "Preview cache key verification failed for static export",
      { cacheKey: compiled.cacheKey },
    );
  }

  const assets = new Map<string, Uint8Array>();
  for (const assetName of SANDBOX_PREVIEW_ASSETS) {
    const assetPath = assertCanonicalPathInside(cacheDir, path.join(cacheDir, assetName));
    const stat = await fsp.stat(assetPath);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_EXPORT_ASSET_BYTES) {
      throw new BowerError("COMPONENT_COMPILE_FAILED", `Preview asset unavailable: ${assetName}`);
    }
    assets.set(assetName, await fsp.readFile(assetPath));
  }

  const indexBytes = assets.get("index.html");
  if (!indexBytes) {
    throw new BowerError("COMPONENT_COMPILE_FAILED", "Preview index.html asset unavailable");
  }
  const indexHtml = injectOfflineCspMeta(Buffer.from(indexBytes).toString("utf8"));
  assets.set("index.html", new Uint8Array(Buffer.from(indexHtml, "utf8")));

  const exportedAt = options.exportedAt ?? new Date().toISOString();
  const meta = buildWhitelistedBundleMeta(
    {
      meta: detail.meta as unknown as Record<string, unknown>,
      code: detail.code,
    },
    exportedAt,
  );
  const metaJson = `${JSON.stringify(meta, null, 2)}\n`;

  const forbiddenPaths = [
    status.vaultDir,
    status.cacheDir,
    ...(options.protectedDirs ?? []),
  ].filter((value): value is string => typeof value === "string" && value.length > 0);
  const outputFiles: Array<{ name: ComponentExportFileName; data: string | Uint8Array }> = [
    ...SANDBOX_PREVIEW_ASSETS.map((name) => ({
      name,
      data: assets.get(name) ?? new Uint8Array(),
    })),
    { name: "meta.json", data: metaJson },
  ];
  for (const file of outputFiles) {
    assertNoSensitiveExportContent(file.name, file.data, forbiddenPaths);
    if (file.name !== "bundle.js") {
      const text =
        typeof file.data === "string" ? file.data : Buffer.from(file.data).toString("utf8");
      if (REMOTE_URL_PATTERN.test(text)) {
        throw new BowerError(
          "COMPONENT_SOURCE_INVALID",
          `Static export asset contains remote URL references: ${file.name}`,
          { fileName: file.name },
        );
      }
    }
  }

  assertActiveExportSession(vaultManager, lockedSession);
  await fsp.mkdir(canonicalTargetRoot, { recursive: true });
  await assertLeafNotSymlink(canonicalTargetRoot);
  const verifiedTargetRoot = await fsp.realpath(canonicalTargetRoot);
  await assertLeafNotSymlink(verifiedTargetRoot);
  const canonicalRoot = resolveCanonicalPath(verifiedTargetRoot);
  const exportDir = await assertExportDirState(
    canonicalRoot,
    detail.meta.slug,
    canonicalProtectedDirs,
  );
  await fsp.mkdir(exportDir, { recursive: true });
  const verifiedExportDir = await assertExportDirState(
    canonicalRoot,
    detail.meta.slug,
    canonicalProtectedDirs,
  );
  if (verifiedExportDir !== exportDir) {
    throw new BowerError("PATH_TRAVERSAL", "Export directory changed during commit", { exportDir });
  }
  if (existingExportDir !== exportDir) {
    throw new BowerError("PATH_TRAVERSAL", "Export directory changed during commit", { exportDir });
  }
  assertActiveExportSession(vaultManager, lockedSession);

  for (const file of outputFiles) {
    const destination = assertCanonicalPathInside(exportDir, path.join(exportDir, file.name));
    await assertLeafNotSymlink(destination);
    try {
      const existing = await fsp.lstat(destination);
      if (!existing.isFile()) {
        throw new BowerError(
          "PATH_TRAVERSAL",
          `Export destination must be a regular file: ${file.name}`,
          { fileName: file.name },
        );
      }
    } catch (err) {
      if (BowerError.isBowerError(err)) {
        throw err;
      }
      if (
        !(
          typeof err === "object" &&
          err !== null &&
          "code" in err &&
          (err as { code?: string }).code === "ENOENT"
        )
      ) {
        throw new BowerError(
          "PATH_TRAVERSAL",
          `Failed to inspect export destination: ${file.name}`,
          {
            fileName: file.name,
          },
        );
      }
    }
    assertActiveExportSession(vaultManager, lockedSession);
    await writeFileAtomic(destination, file.data, { rootDir: exportDir });
  }

  return {
    slug: detail.meta.slug,
    exportDir,
    files: [...EXPORT_FILES],
    exportedAt,
  };
}
