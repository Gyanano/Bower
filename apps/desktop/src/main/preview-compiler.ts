import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import {
  assertCacheOutsideVault,
  assertCanonicalPathInside,
  assertNoSymlinkAlongSegmentsAsync,
  componentImportRequiresRuntimeDep,
  resolveCanonicalPath,
  type VaultManager,
  validateComponentSource,
  verifyExistingFileInsideCanonicalRootAsync,
  writeFileAtomic,
} from "@bower/core";
import {
  BowerError,
  buildSandboxPreviewUrl,
  COMPONENT_RUNTIME_DEPENDENCIES,
  type CompileComponentPreviewResult,
  type ComponentPreviewParams,
  ComponentPreviewParamsSchema,
  type ComponentRuntimeDep,
  deriveTasteTokens,
  MAX_COMPONENT_BUNDLE_BYTES,
  renderTasteCssVariables,
  type VaultSessionRef,
} from "@bower/shared";
import type { Message, Plugin } from "esbuild";
import { compileSandboxTailwindCss } from "./tailwind-sandbox.js";

export const PREVIEW_BASE_VERSION = "preview-v4";
export const DEFAULT_MAX_PREVIEW_CACHE_ENTRIES = 256;
export const PREVIEW_COMPILE_TIMEOUT_MS = 5_000;
export const PREVIEW_CACHE_DIR_NAME = "cp";
export const PREVIEW_CACHE_META_FILE = "cache-key.txt";
export const PREVIEW_SHORT_HASH_LEN = 16;
const SHORT_PREVIEW_DIR_PATTERN = /^[0-9a-f]{16}$/;
const FULL_CACHE_KEY_PATTERN = /^[0-9a-f]{64}$/;
const CONFIG_PLACEHOLDER = "__BOWER_PREVIEW_CONFIG__";
const CANVAS_BG_PLACEHOLDER = "__BOWER_CANVAS_BG__";
const CANVAS_THEME_PLACEHOLDER = "__BOWER_CANVAS_THEME__";
const HTML_CLASS_PLACEHOLDER = "__BOWER_HTML_CLASS__";
const COLOR_SCHEME_PLACEHOLDER = "__BOWER_COLOR_SCHEME__";
const APP_ASAR_SEGMENT_PATTERN = /(^|[\\/])app\.asar([\\/])/i;

export function toShortPreviewHash(sha256: string): string {
  return sha256.slice(0, PREVIEW_SHORT_HASH_LEN);
}

export function formatPreviewSessionPartition(
  vaultInstanceKey: string,
  vaultEpoch: number,
): string {
  return `${toShortPreviewHash(vaultInstanceKey)}-${vaultEpoch}`;
}

export function resolvePreviewCacheEntryDir(previewRoot: string, cacheKey: string): string {
  return path.resolve(previewRoot, toShortPreviewHash(cacheKey));
}

export async function verifyPreviewCacheKeyMarker(
  previewRoot: string,
  cacheDir: string,
  expectedCacheKey: string,
): Promise<boolean> {
  if (!FULL_CACHE_KEY_PATTERN.test(expectedCacheKey)) {
    return false;
  }
  const entryDirName = toShortPreviewHash(expectedCacheKey);
  if (path.basename(cacheDir) !== entryDirName) {
    return false;
  }
  const canonicalRoot = resolveCanonicalPath(previewRoot);
  const resolvedEntryDir = path.resolve(canonicalRoot, entryDirName);
  assertCanonicalPathInside(canonicalRoot, resolvedEntryDir);
  const markerPath = path.join(resolvedEntryDir, PREVIEW_CACHE_META_FILE);
  const verified = await verifyExistingFileInsideCanonicalRootAsync(canonicalRoot, markerPath);
  if (!verified || verified.sizeBytes <= 0 || verified.sizeBytes > 128) {
    return false;
  }
  const recorded = (await fsp.readFile(verified.realPath, "utf8")).trim();
  return recorded === expectedCacheKey;
}

function resolveCanvasShellPresentation(
  background: ComponentPreviewParams["background"],
  hostTheme: "light" | "dark" | undefined,
  tasteTokensCss: string,
): {
  canvasBg: ComponentPreviewParams["background"];
  canvasTheme: "light" | "dark";
  htmlClass: string;
  colorScheme: "light" | "dark";
} {
  const effectiveHostTheme: "light" | "dark" = hostTheme === "light" ? "light" : "dark";
  let canvasTheme: "light" | "dark" = effectiveHostTheme;
  if (background === "dark") {
    canvasTheme = "dark";
  } else if (background === "light") {
    canvasTheme = "light";
  } else if (background === "taste") {
    const match = /--bower-color-bg-canvas:\s*oklch\(\s*([0-9.]+)/i.exec(tasteTokensCss);
    const lightness = match?.[1] ? Number.parseFloat(match[1]) : Number.NaN;
    canvasTheme = Number.isFinite(lightness) && lightness < 0.52 ? "dark" : "light";
  }
  return {
    canvasBg: background,
    canvasTheme,
    htmlClass: canvasTheme === "dark" ? "dark" : "",
    colorScheme: canvasTheme,
  };
}

const SANDBOX_RUNTIME_FILES: Record<string, string> = {
  react: "react.js",
  "react/jsx-runtime": "react-jsx-runtime.js",
  "react/jsx-dev-runtime": "react-jsx-dev-runtime.js",
  "react-dom": "react-dom.js",
  "react-dom/client": "react-dom-client.js",
  "lucide-react": "lucide-react.js",
  motion: "motion.js",
  "motion/react": "motion-react.js",
};

function normalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => normalizeJsonValue(entry));
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const normalized: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) {
        normalized[key] = normalizeJsonValue(entry);
      }
    }
    return normalized;
  }
  return value;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(normalizeJsonValue(value ?? {}));
}

function assertPhysicalEsbuildPath(filePath: string): string {
  if (APP_ASAR_SEGMENT_PATTERN.test(filePath)) {
    throw new BowerError(
      "COMPONENT_COMPILE_FAILED",
      `Refusing to pass an app.asar path to native esbuild: ${filePath}`,
      { path: filePath },
    );
  }
  return filePath;
}

function realPhysicalEsbuildPath(filePath: string): string {
  let resolved = filePath;
  try {
    resolved = fs.realpathSync.native(filePath);
  } catch {
    resolved = filePath;
  }
  return assertPhysicalEsbuildPath(resolved);
}

export function resolveSandboxAssetsDir(): string {
  const candidates: string[] = [];
  if (typeof __dirname === "string") {
    candidates.push(path.join(__dirname, "sandbox-assets"));
  }
  candidates.push(path.resolve(process.cwd(), "apps/desktop/src/main/sandbox-assets"));
  candidates.push(path.resolve(process.cwd(), "src/main/sandbox-assets"));
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0] ?? path.resolve(process.cwd(), "apps/desktop/src/main/sandbox-assets");
}

export interface PreviewCompilerOptions {
  vaultManager: Pick<VaultManager, "getStatus">;
  assetsDir: string;
  desktopRoot?: string;
  sandboxRuntimeDir?: string;
  maxCacheEntries?: number;
  compileTimeoutMs?: number;
}

export interface CompilePreviewRequest {
  source: string;
  session?: VaultSessionRef;
  runtimeDeps?: readonly ComponentRuntimeDep[];
  previewParams?: ComponentPreviewParams;
  tasteTokensCss?: string;
  hostTheme?: "light" | "dark";
  forceRecompile?: boolean;
}

export interface PreviewCacheKeyInput {
  source: string;
  runtimeDeps: readonly string[];
  tasteTokensCss: string;
  previewBaseVersion: string;
  previewParams?: unknown;
  defaultProps?: unknown;
  hostTheme?: "light" | "dark";
  vaultInstanceKey?: string;
  vaultEpoch?: number;
}

export function computePreviewCacheKey(input: PreviewCacheKeyInput): string {
  const deps = [...input.runtimeDeps].sort().join(",");
  const sessionPart =
    typeof input.vaultInstanceKey === "string" && typeof input.vaultEpoch === "number"
      ? `${input.vaultInstanceKey}:${input.vaultEpoch}`
      : "";
  const themePart = input.hostTheme ?? "";
  const previewConfig = canonicalJson(input.previewParams ?? input.defaultProps ?? {});
  return crypto
    .createHash("sha256")
    .update(
      `${input.source}\0${deps}\0${input.tasteTokensCss}\0${input.previewBaseVersion}\0${sessionPart}\0${themePart}\0${previewConfig}`,
      "utf8",
    )
    .digest("hex");
}

export function escapeHtmlAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function platformBinaryKey(): string | null {
  const key = `${process.platform}-${process.arch}`;
  switch (key) {
    case "win32-x64":
    case "win32-arm64":
    case "darwin-x64":
    case "darwin-arm64":
    case "linux-x64":
    case "linux-arm64":
      return key;
    default:
      return null;
  }
}

function prepareEsbuildBinaryPath(req: NodeRequire): void {
  if (process.env.ESBUILD_BINARY_PATH) {
    return;
  }
  const key = platformBinaryKey();
  if (!key) {
    return;
  }
  const subpath = process.platform === "win32" ? "esbuild.exe" : "bin/esbuild";
  try {
    const resolved = req.resolve(`@esbuild/${key}/${subpath}`);
    const unpacked = resolved.replace(/([\\/])app\.asar([\\/])/i, "$1app.asar.unpacked$2");
    if (unpacked !== resolved && fs.existsSync(unpacked)) {
      process.env.ESBUILD_BINARY_PATH = unpacked;
    }
  } catch {
    return;
  }
}

function findPackageRoot(pkgName: string, specifier: string, req: NodeRequire): string {
  try {
    return path.dirname(req.resolve(`${pkgName}/package.json`));
  } catch {
    // Fall through to walking up from the resolved entry.
  }
  let probe: string;
  try {
    probe = req.resolve(specifier);
  } catch {
    probe = req.resolve(pkgName);
  }
  let dir = path.dirname(probe);
  for (;;) {
    const manifestPath = path.join(dir, "package.json");
    if (fs.existsSync(manifestPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { name?: unknown };
        if (parsed.name === pkgName) {
          return dir;
        }
      } catch {
        // Ignore malformed package manifests while walking up.
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  throw new Error(`Unable to locate package root for ${pkgName}`);
}

function pickExportTarget(value: unknown): string | null {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const picked = pickExportTarget(entry);
      if (picked) {
        return picked;
      }
    }
    return null;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const condition of ["browser", "import", "module", "default", "require", "node"]) {
      if (condition in record) {
        const picked = pickExportTarget(record[condition]);
        if (picked) {
          return picked;
        }
      }
    }
  }
  return null;
}

function resolveBrowserModule(specifier: string, req: NodeRequire): string {
  const segments = specifier.split("/");
  const pkgName = specifier.startsWith("@")
    ? `${segments[0]}/${segments[1]}`
    : (segments[0] ?? specifier);
  const subpath =
    specifier === pkgName ? "." : `./${segments.slice(pkgName.startsWith("@") ? 2 : 1).join("/")}`;
  const pkgRoot = findPackageRoot(pkgName, specifier, req);
  const manifest = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8")) as {
    exports?: unknown;
    module?: string;
    browser?: string | Record<string, string>;
    main?: string;
  };
  let target: string | null = null;
  const exportsField = manifest.exports;
  if (exportsField !== undefined) {
    if (typeof exportsField === "string") {
      target = subpath === "." ? exportsField : null;
    } else if (exportsField && typeof exportsField === "object") {
      const record = exportsField as Record<string, unknown>;
      const hasSubpathKeys = Object.keys(record).some((key) => key.startsWith("."));
      if (hasSubpathKeys) {
        const entry = record[subpath];
        target = pickExportTarget(entry);
      } else if (subpath === ".") {
        target = pickExportTarget(record);
      }
    }
  }
  if (!target) {
    if (subpath !== ".") {
      target = `${subpath.slice(2)}.js`;
    } else if (typeof manifest.module === "string") {
      target = manifest.module;
    } else if (typeof manifest.browser === "string") {
      target = manifest.browser;
    } else if (typeof manifest.main === "string") {
      target = manifest.main;
    } else {
      target = "index.js";
    }
  }
  const resolved = path.resolve(pkgRoot, target);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Resolved browser module missing: ${resolved}`);
  }
  return resolved;
}

function formatEsbuildError(error: unknown): BowerError {
  if (BowerError.isBowerError(error)) {
    return error;
  }
  const rawErrors =
    error &&
    typeof error === "object" &&
    "errors" in error &&
    Array.isArray((error as { errors?: unknown }).errors)
      ? ((error as { errors: Message[] }).errors ?? [])
      : [];
  const structured = rawErrors.map((entry) => ({
    text: String(entry.text ?? "Compile error"),
    location: entry.location
      ? {
          file: entry.location.file,
          line: entry.location.line,
          column: entry.location.column,
          lineText: entry.location.lineText,
        }
      : null,
  }));
  const first = structured[0];
  const message =
    rawErrors.length > 0 && first
      ? `Component compile failed: ${first.text}`
      : error instanceof Error
        ? `Component compile failed: ${error.message}`
        : "Component compile failed";
  return new BowerError("COMPONENT_COMPILE_FAILED", message, {
    errors: structured,
  });
}

function buildEntrySource(): string {
  return [
    'import * as React from "react";',
    'import { createRoot } from "react-dom/client";',
    'import * as ComponentModule from "bower-component";',
    'import { mountPreview } from "bower-runtime";',
    "mountPreview(ComponentModule, React, createRoot);",
  ].join("\n");
}

const ENTRY_IMPORTS = new Set(["react", "react-dom/client", "react/jsx-runtime"]);

export class PreviewCompiler {
  private readonly vaultManager: Pick<VaultManager, "getStatus">;
  private readonly assetsDir: string;
  private readonly desktopRoot: string;
  private readonly sandboxRuntimeDirOverride?: string;
  private readonly maxCacheEntries: number;
  private readonly compileTimeoutMs: number;
  private readonly lruOrder = new Map<string, number>();
  private lruRoot: string | null = null;
  private cachedRuntimeDir: string | null | undefined;

  constructor(options: PreviewCompilerOptions) {
    this.vaultManager = options.vaultManager;
    this.assetsDir = options.assetsDir;
    this.desktopRoot = options.desktopRoot ?? path.resolve(options.assetsDir, "../../..");
    this.sandboxRuntimeDirOverride = options.sandboxRuntimeDir;
    this.maxCacheEntries = Math.max(
      1,
      options.maxCacheEntries ?? DEFAULT_MAX_PREVIEW_CACHE_ENTRIES,
    );
    this.compileTimeoutMs = Math.max(100, options.compileTimeoutMs ?? PREVIEW_COMPILE_TIMEOUT_MS);
  }

  private resolvePreviewRootForStatus(
    status: ReturnType<PreviewCompiler["vaultManager"]["getStatus"]>,
  ): string | null {
    if (
      !status.isOpen ||
      !status.cacheDir ||
      !status.vaultInstanceKey ||
      typeof status.vaultEpoch !== "number"
    ) {
      return null;
    }
    const cacheDir = status.cacheDir;
    const root = path.join(
      cacheDir,
      PREVIEW_CACHE_DIR_NAME,
      formatPreviewSessionPartition(status.vaultInstanceKey, status.vaultEpoch),
    );
    if (status.vaultDir) {
      assertCacheOutsideVault(status.vaultDir, root);
    }
    return assertCanonicalPathInside(cacheDir, root);
  }

  getPreviewRoot(): string | null {
    const status = this.vaultManager.getStatus();
    return this.resolvePreviewRootForStatus(status);
  }

  private resolvePreviewRootForSession(expected: VaultSessionRef): {
    root: string;
    cacheDir: string;
  } {
    const status = this.vaultManager.getStatus();
    if (
      !status.isOpen ||
      !status.cacheDir ||
      !status.vaultInstanceKey ||
      typeof status.vaultEpoch !== "number"
    ) {
      throw new BowerError("VAULT_NOT_OPEN", "A Vault must be open to compile component previews");
    }
    if (
      status.vaultInstanceKey !== expected.vaultInstanceKey ||
      status.vaultEpoch !== expected.vaultEpoch
    ) {
      throw new BowerError(
        "VAULT_TARGET_MISMATCH",
        "Active Vault session changed during preview compilation",
        {
          expectedVaultInstanceKey: expected.vaultInstanceKey,
          expectedVaultEpoch: expected.vaultEpoch,
          actualVaultInstanceKey: status.vaultInstanceKey,
          actualVaultEpoch: status.vaultEpoch,
        },
      );
    }
    const cacheDir = status.cacheDir;
    const root = path.join(
      cacheDir,
      PREVIEW_CACHE_DIR_NAME,
      formatPreviewSessionPartition(expected.vaultInstanceKey, expected.vaultEpoch),
    );
    if (status.vaultDir) {
      assertCacheOutsideVault(status.vaultDir, root);
    }
    return { root: assertCanonicalPathInside(cacheDir, root), cacheDir };
  }

  private async ensurePreviewRootDirectory(
    expected: VaultSessionRef,
    cacheDir: string,
    root: string,
  ): Promise<void> {
    const segments = [
      PREVIEW_CACHE_DIR_NAME,
      formatPreviewSessionPartition(expected.vaultInstanceKey, expected.vaultEpoch),
    ];
    const literalRoot = await assertNoSymlinkAlongSegmentsAsync(cacheDir, segments);
    this.assertSessionStillActive(expected);
    await fsp.mkdir(literalRoot, { recursive: true });
    const verifiedRoot = await assertNoSymlinkAlongSegmentsAsync(cacheDir, segments);
    const rootStat = await fsp.lstat(verifiedRoot);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new BowerError("PATH_TRAVERSAL", `Symlink or junction disallowed at: ${verifiedRoot}`, {
        rootDir: cacheDir,
      });
    }
    const safeRoot = assertCanonicalPathInside(cacheDir, verifiedRoot);
    if (safeRoot !== root) {
      throw new BowerError("PATH_TRAVERSAL", "Preview cache root escaped canonical location", {
        rootDir: cacheDir,
      });
    }
  }

  private resolveSandboxRuntimeDir(): string | null {
    if (this.cachedRuntimeDir !== undefined) {
      return this.cachedRuntimeDir;
    }
    const candidates: string[] = [];
    if (this.sandboxRuntimeDirOverride) {
      candidates.push(path.resolve(this.sandboxRuntimeDirOverride));
    }
    const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    if (typeof resourcesPath === "string" && resourcesPath.length > 0) {
      candidates.push(path.join(resourcesPath, "sandbox-runtime"));
    }
    candidates.push(path.join(this.desktopRoot, "resources", "sandbox-runtime"));
    candidates.push(path.resolve(this.assetsDir, "../../../resources", "sandbox-runtime"));
    for (const candidate of candidates) {
      if (
        fs.existsSync(path.join(candidate, SANDBOX_RUNTIME_FILES.react ?? "react.js")) &&
        fs.existsSync(
          path.join(candidate, SANDBOX_RUNTIME_FILES["react-dom/client"] ?? "react-dom-client.js"),
        )
      ) {
        try {
          const realCandidate = fs.realpathSync.native(candidate);
          const realDir = assertPhysicalEsbuildPath(realCandidate);
          const stat = fs.statSync(realDir);
          if (stat.isDirectory()) {
            this.cachedRuntimeDir = realDir;
            return realDir;
          }
        } catch {
          // Ignore non-physical or missing runtime candidates and keep searching.
        }
      }
    }
    this.cachedRuntimeDir = null;
    return null;
  }

  private resolveRuntimeEntryPath(specifier: string): string | null {
    const fileName = SANDBOX_RUNTIME_FILES[specifier];
    if (!fileName) {
      return null;
    }
    const runtimeDir = this.resolveSandboxRuntimeDir();
    if (!runtimeDir) {
      return null;
    }
    const candidate = path.join(runtimeDir, fileName);
    if (!fs.existsSync(candidate)) {
      throw new BowerError(
        "COMPONENT_COMPILE_FAILED",
        `Sandbox runtime module is missing: ${fileName}`,
        { fileName },
      );
    }
    return realPhysicalEsbuildPath(candidate);
  }

  private resolveEsbuildRoot(): string {
    const rawRoot = path.resolve(this.desktopRoot);
    if (APP_ASAR_SEGMENT_PATTERN.test(rawRoot)) {
      const unpacked = rawRoot.replace(APP_ASAR_SEGMENT_PATTERN, "$1app.asar.unpacked$2");
      if (fs.existsSync(path.join(unpacked, "node_modules", "esbuild", "package.json"))) {
        return unpacked;
      }
    }
    return rawRoot;
  }

  private resolvePhysicalWorkDir(): string {
    const runtimeDir = this.resolveSandboxRuntimeDir();
    if (runtimeDir) {
      return runtimeDir;
    }
    const desktopRoot = path.resolve(this.desktopRoot);
    if (!APP_ASAR_SEGMENT_PATTERN.test(desktopRoot)) {
      return desktopRoot;
    }
    throw new BowerError(
      "COMPONENT_COMPILE_FAILED",
      "Prebundled sandbox runtime is missing from packaged resources",
    );
  }

  private async ensureLruInitialized(root: string): Promise<void> {
    if (this.lruRoot === root) {
      return;
    }
    this.lruRoot = root;
    this.lruOrder.clear();
    try {
      const entries = await fsp.readdir(root, { withFileTypes: true });
      const withTimes: Array<{ key: string; mtimeMs: number }> = [];
      for (const entry of entries) {
        if (!entry.isDirectory() || !SHORT_PREVIEW_DIR_PATTERN.test(entry.name)) {
          continue;
        }
        try {
          const stat = await fsp.stat(path.join(root, entry.name));
          withTimes.push({ key: entry.name, mtimeMs: stat.mtimeMs });
        } catch {
          // Ignore entries removed concurrently.
        }
      }
      withTimes.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const entry of withTimes) {
        this.lruOrder.set(entry.key, entry.mtimeMs);
      }
    } catch {
      return;
    }
  }

  private async touchLru(root: string, cacheKey: string): Promise<void> {
    this.lruOrder.delete(cacheKey);
    this.lruOrder.set(cacheKey, Date.now());
    const keepKeys = new Set(
      [...this.lruOrder.keys()].slice(Math.max(0, this.lruOrder.size - this.maxCacheEntries)),
    );
    const stale: string[] = [];
    for (const key of this.lruOrder.keys()) {
      if (!keepKeys.has(key)) {
        stale.push(key);
      }
    }
    for (const key of stale) {
      this.lruOrder.delete(key);
      await fsp.rm(path.join(root, key), { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async readSandboxAsset(fileName: string): Promise<string> {
    return fsp.readFile(path.join(this.assetsDir, fileName), "utf8");
  }

  private resolveEsbuild(): typeof import("esbuild") {
    const req = createRequire(path.join(this.resolveEsbuildRoot(), "package.json"));
    prepareEsbuildBinaryPath(req);
    return req("esbuild") as typeof import("esbuild");
  }

  private createAllowlistPlugin(params: {
    source: string;
    declaredDeps: Set<ComponentRuntimeDep> | null;
    req: NodeRequire;
  }): Plugin {
    const { source, declaredDeps, req } = params;
    return {
      name: "bower-component-allowlist",
      setup: (build) => {
        build.onResolve({ filter: /.*/ }, (args) => {
          if (args.path === "bower-entry") {
            return { path: "bower-entry", namespace: "bower-entry" };
          }
          if (args.path === "bower-component") {
            if (args.importer !== "bower-entry") {
              return {
                errors: [{ text: 'Component import "bower-component" is not allowed' }],
              };
            }
            return { path: "Component.tsx", namespace: "bower-source" };
          }
          if (args.path === "bower-runtime") {
            if (args.importer !== "bower-entry") {
              return {
                errors: [{ text: 'Component import "bower-runtime" is not allowed' }],
              };
            }
            return { path: "runtime-bootstrap.js", namespace: "bower-runtime" };
          }
          const isEntry = args.importer === "bower-entry";
          const isComponent = args.importer === "Component.tsx";
          if (!isEntry && !isComponent) {
            return undefined;
          }
          if (args.kind === "dynamic-import") {
            return { errors: [{ text: "Dynamic import() is not allowed in components" }] };
          }
          if (
            args.path.startsWith(".") ||
            args.path.startsWith("/") ||
            args.path.startsWith("\\") ||
            /^[a-zA-Z]:/.test(args.path)
          ) {
            return {
              errors: [{ text: `Relative import "${args.path}" is not allowed in components` }],
            };
          }
          const dep = componentImportRequiresRuntimeDep(args.path);
          if (!dep) {
            return { errors: [{ text: `Component import "${args.path}" is not allowed` }] };
          }
          if (isComponent && declaredDeps && !declaredDeps.has(dep)) {
            return {
              errors: [
                {
                  text: `Component import "${args.path}" requires declared runtimeDeps "${dep}"`,
                },
              ],
            };
          }
          if (isEntry && !ENTRY_IMPORTS.has(args.path)) {
            return { errors: [{ text: `Entry import "${args.path}" is not allowed` }] };
          }
          try {
            const runtimeEntry = this.resolveRuntimeEntryPath(args.path);
            if (runtimeEntry) {
              return { path: runtimeEntry };
            }
            const resolved = resolveBrowserModule(args.path, req);
            return { path: realPhysicalEsbuildPath(resolved) };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { errors: [{ text: message }] };
          }
        });
        build.onLoad({ filter: /.*/, namespace: "bower-entry" }, () => ({
          contents: buildEntrySource(),
          loader: "tsx",
          resolveDir: this.resolvePhysicalWorkDir(),
        }));
        build.onLoad({ filter: /.*/, namespace: "bower-source" }, () => ({
          contents: source,
          loader: "tsx",
          resolveDir: this.resolvePhysicalWorkDir(),
        }));
        build.onLoad({ filter: /.*/, namespace: "bower-runtime" }, async () => ({
          contents: await this.readSandboxAsset("runtime-bootstrap.js"),
          loader: "js",
          resolveDir: this.resolvePhysicalWorkDir(),
        }));
      },
    };
  }

  private async compileBundle(params: {
    source: string;
    runtimeDeps?: readonly ComponentRuntimeDep[];
  }): Promise<{ bundle: Buffer; warnings: string[] }> {
    const esbuild = this.resolveEsbuild();
    const req = createRequire(path.join(this.resolveEsbuildRoot(), "package.json"));
    const declaredDeps = params.runtimeDeps ? new Set(params.runtimeDeps) : null;
    const plugin = this.createAllowlistPlugin({
      source: params.source,
      declaredDeps,
      req,
    });
    const workDir = this.resolvePhysicalWorkDir();
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const buildPromise = esbuild.build({
        absWorkingDir: workDir,
        entryPoints: ["bower-entry"],
        bundle: true,
        write: false,
        format: "iife",
        platform: "browser",
        target: "chrome130",
        jsx: "automatic",
        minify: true,
        sourcemap: false,
        treeShaking: true,
        define: { "process.env.NODE_ENV": '"production"' },
        logLevel: "silent",
        plugins: [plugin],
      });
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new BowerError(
              "COMPONENT_COMPILE_FAILED",
              `Component compile exceeded ${this.compileTimeoutMs} ms timeout`,
              { reason: "timeout", timeoutMs: this.compileTimeoutMs, errors: [] },
            ),
          );
        }, this.compileTimeoutMs);
        timer.unref?.();
      });
      const result = await Promise.race([buildPromise, timeoutPromise]);
      const output = result.outputFiles?.[0];
      if (!output) {
        throw new BowerError("COMPONENT_COMPILE_FAILED", "Component compile produced no output", {
          errors: [],
        });
      }
      const bundle = Buffer.from(output.contents);
      if (bundle.byteLength <= 0) {
        throw new BowerError("COMPONENT_COMPILE_FAILED", "Component bundle is empty", {
          errors: [],
        });
      }
      if (bundle.byteLength > MAX_COMPONENT_BUNDLE_BYTES) {
        throw new BowerError(
          "COMPONENT_COMPILE_FAILED",
          `Component bundle exceeds ${MAX_COMPONENT_BUNDLE_BYTES} bytes`,
          {
            reason: "bundle_too_large",
            bundleBytes: bundle.byteLength,
            maxBytes: MAX_COMPONENT_BUNDLE_BYTES,
            errors: [],
          },
        );
      }
      return {
        bundle,
        warnings: Array.isArray(result.warnings)
          ? result.warnings.map((warning) => String(warning.text ?? "").slice(0, 500)).slice(0, 16)
          : [],
      };
    } catch (error) {
      throw formatEsbuildError(error);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  async compileSmoke(request: {
    source: string;
    runtimeDeps?: readonly ComponentRuntimeDep[];
  }): Promise<{ warnings: string[] }> {
    validateComponentSource(request.source, { runtimeDeps: request.runtimeDeps });
    const { warnings } = await this.compileBundle({
      source: request.source,
      runtimeDeps: request.runtimeDeps,
    });
    return { warnings };
  }

  async compile(request: CompilePreviewRequest): Promise<CompileComponentPreviewResult> {
    const startedAt = performance.now();
    validateComponentSource(request.source);
    let previewParams: ComponentPreviewParams;
    try {
      previewParams = ComponentPreviewParamsSchema.parse(request.previewParams ?? {});
    } catch (error) {
      throw new BowerError(
        "VALIDATION_ERROR",
        error instanceof Error ? error.message : "Invalid component preview params",
      );
    }
    const startedSession = this.resolveStartedSession(request.session);
    this.assertSessionStillActive(startedSession);
    const tasteTokensCss =
      request.tasteTokensCss ?? renderTasteCssVariables(deriveTasteTokens({}).tokens);
    const normalizedTasteCss = tasteTokensCss.endsWith("\n")
      ? tasteTokensCss
      : `${tasteTokensCss}\n`;
    const runtimeDepsKey = request.runtimeDeps
      ? [...new Set(request.runtimeDeps)].sort()
      : [...COMPONENT_RUNTIME_DEPENDENCIES].sort();
    const cacheKey = computePreviewCacheKey({
      source: request.source,
      runtimeDeps: runtimeDepsKey,
      tasteTokensCss: normalizedTasteCss,
      previewBaseVersion: PREVIEW_BASE_VERSION,
      previewParams,
      ...(request.hostTheme ? { hostTheme: request.hostTheme } : {}),
      vaultInstanceKey: startedSession.vaultInstanceKey,
      vaultEpoch: startedSession.vaultEpoch,
    });
    const entryDirName = toShortPreviewHash(cacheKey);

    const rootInfo = this.resolvePreviewRootForSession(startedSession);
    await this.ensurePreviewRootDirectory(startedSession, rootInfo.cacheDir, rootInfo.root);
    this.assertSessionStillActive(startedSession);
    const root = rootInfo.root;
    await this.ensureLruInitialized(root);
    this.assertSessionStillActive(startedSession);
    const cacheDir = resolvePreviewCacheEntryDir(root, cacheKey);
    assertCanonicalPathInside(root, cacheDir);

    const cacheKeyDir = cacheDir;
    const paths = {
      bundle: path.join(cacheKeyDir, "bundle.js"),
      tokens: path.join(cacheKeyDir, "tokens.css"),
      base: path.join(cacheKeyDir, "preview-base.css"),
    };

    const previewShell = await this.readSandboxAsset("preview-shell.html");
    if (!previewShell.includes(CONFIG_PLACEHOLDER)) {
      throw new BowerError(
        "INTERNAL_ERROR",
        "Sandbox preview shell is missing the config placeholder",
      );
    }
    const config = escapeHtmlAttribute(
      JSON.stringify({
        defaultProps: previewParams.defaultProps,
        autoplay: previewParams.autoplay,
        respectReducedMotion: previewParams.respectReducedMotion,
      }),
    );
    const shellPresentation = resolveCanvasShellPresentation(
      previewParams.background,
      request.hostTheme,
      normalizedTasteCss,
    );
    const indexHtml = previewShell
      .replaceAll(CONFIG_PLACEHOLDER, config)
      .replaceAll(CANVAS_BG_PLACEHOLDER, shellPresentation.canvasBg)
      .replaceAll(CANVAS_THEME_PLACEHOLDER, shellPresentation.canvasTheme)
      .replaceAll(HTML_CLASS_PLACEHOLDER, shellPresentation.htmlClass)
      .replaceAll(COLOR_SCHEME_PLACEHOLDER, shellPresentation.colorScheme);

    if (!request.forceRecompile) {
      const cached = await this.readCacheHit(
        root,
        cacheDir,
        cacheKey,
        paths.bundle,
        paths.tokens,
        paths.base,
      );
      if (cached !== null) {
        this.assertSessionStillActive(startedSession);
        await this.prepareCacheDir(root, entryDirName, startedSession);
        await this.writeCacheFile(root, cacheDir, "index.html", indexHtml, startedSession);
        this.assertSessionStillActive(startedSession);
        await this.touchLru(root, entryDirName);
        return {
          cacheKey,
          previewUrl: buildSandboxPreviewUrl(cacheKey),
          compiledAt: new Date().toISOString(),
          durationMs: Math.max(0, performance.now() - startedAt),
          bundleBytes: cached,
          warnings: [],
        };
      }
    }

    const [{ bundle, warnings }, baseCssTemplate, tailwindCss] = await Promise.all([
      this.compileBundle({
        source: request.source,
        runtimeDeps: request.runtimeDeps,
      }),
      this.readSandboxAsset("preview-base.css"),
      compileSandboxTailwindCss({
        source: request.source,
        assetsDir: this.assetsDir,
      }),
    ]);
    const previewBaseCss = tailwindCss ? `${tailwindCss}\n${baseCssTemplate}` : baseCssTemplate;

    this.assertSessionStillActive(startedSession);
    await this.prepareCacheDir(root, entryDirName, startedSession);
    await this.writeCacheFile(
      root,
      cacheDir,
      PREVIEW_CACHE_META_FILE,
      `${cacheKey}\n`,
      startedSession,
    );
    await this.writeCacheFile(root, cacheDir, "bundle.js", bundle, startedSession);
    await this.writeCacheFile(root, cacheDir, "tokens.css", normalizedTasteCss, startedSession);
    await this.writeCacheFile(root, cacheDir, "preview-base.css", previewBaseCss, startedSession);
    await this.writeCacheFile(root, cacheDir, "index.html", indexHtml, startedSession);
    this.assertSessionStillActive(startedSession);
    await this.touchLru(root, entryDirName);

    return {
      cacheKey,
      previewUrl: buildSandboxPreviewUrl(cacheKey),
      compiledAt: new Date().toISOString(),
      durationMs: Math.max(0, performance.now() - startedAt),
      bundleBytes: bundle.byteLength,
      warnings,
    };
  }

  private resolveStartedSession(requested?: VaultSessionRef): VaultSessionRef {
    if (requested) {
      return {
        vaultInstanceKey: requested.vaultInstanceKey,
        vaultEpoch: requested.vaultEpoch,
      };
    }
    const status = this.vaultManager.getStatus();
    if (!status.isOpen || !status.vaultInstanceKey || typeof status.vaultEpoch !== "number") {
      throw new BowerError("VAULT_NOT_OPEN", "A Vault must be open to compile component previews");
    }
    return {
      vaultInstanceKey: status.vaultInstanceKey,
      vaultEpoch: status.vaultEpoch,
    };
  }

  private assertSessionStillActive(expected: VaultSessionRef): void {
    const current = this.vaultManager.getStatus();
    if (
      !current.isOpen ||
      current.vaultInstanceKey !== expected.vaultInstanceKey ||
      current.vaultEpoch !== expected.vaultEpoch
    ) {
      throw new BowerError(
        "VAULT_TARGET_MISMATCH",
        "Active Vault session changed during preview compilation",
        {
          expectedVaultInstanceKey: expected.vaultInstanceKey,
          expectedVaultEpoch: expected.vaultEpoch,
          actualVaultInstanceKey: current.vaultInstanceKey ?? null,
          actualVaultEpoch: current.vaultEpoch ?? null,
        },
      );
    }
  }

  private async prepareCacheDir(
    root: string,
    cacheKey: string,
    expectedSession: VaultSessionRef,
  ): Promise<void> {
    const literalDir = await assertNoSymlinkAlongSegmentsAsync(root, [cacheKey]);
    this.assertSessionStillActive(expectedSession);
    await fsp.mkdir(literalDir, { recursive: true });
    const verifiedDir = await assertNoSymlinkAlongSegmentsAsync(root, [cacheKey]);
    const stat = await fsp.lstat(verifiedDir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new BowerError("PATH_TRAVERSAL", `Symlink or junction disallowed at: ${verifiedDir}`, {
        rootDir: root,
      });
    }
    assertCanonicalPathInside(root, verifiedDir);
  }

  private async writeCacheFile(
    root: string,
    cacheDir: string,
    assetName: string,
    data: string | Uint8Array,
    expectedSession: VaultSessionRef,
  ): Promise<void> {
    const safeDir = assertCanonicalPathInside(root, cacheDir);
    const destination = assertCanonicalPathInside(safeDir, path.join(safeDir, assetName));
    await assertNoSymlinkAlongSegmentsAsync(root, [path.basename(safeDir), assetName]);
    try {
      const existing = await fsp.lstat(destination);
      if (existing.isSymbolicLink()) {
        throw new BowerError(
          "PATH_TRAVERSAL",
          `Symlink or junction disallowed at: ${destination}`,
          { rootDir: root },
        );
      }
      if (!existing.isFile()) {
        throw new BowerError(
          "PATH_TRAVERSAL",
          `Expected regular preview cache file at: ${destination}`,
          { rootDir: root },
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
          `Failed to inspect preview cache file: ${destination}`,
          { rootDir: root },
        );
      }
    }
    await assertNoSymlinkAlongSegmentsAsync(root, [path.basename(safeDir), assetName]);
    this.assertSessionStillActive(expectedSession);
    await writeFileAtomic(destination, data, { rootDir: root, sync: false });
  }

  private async readCacheHit(
    root: string,
    cacheDir: string,
    expectedCacheKey: string,
    bundlePath: string,
    tokensPath: string,
    basePath: string,
  ): Promise<number | null> {
    const entryDirName = path.basename(cacheDir);
    try {
      const markerMatches = await verifyPreviewCacheKeyMarker(root, cacheDir, expectedCacheKey);
      if (!markerMatches) {
        return null;
      }
      await assertNoSymlinkAlongSegmentsAsync(root, [entryDirName, "bundle.js"]);
      await assertNoSymlinkAlongSegmentsAsync(root, [entryDirName, "tokens.css"]);
      await assertNoSymlinkAlongSegmentsAsync(root, [entryDirName, "preview-base.css"]);
      const [bundleStat, tokensStat, baseStat] = await Promise.all([
        fsp.stat(bundlePath),
        fsp.stat(tokensPath),
        fsp.stat(basePath),
      ]);
      if (!bundleStat.isFile() || bundleStat.size <= 0) {
        return null;
      }
      if (!tokensStat.isFile() || !baseStat.isFile()) {
        return null;
      }
      return bundleStat.size;
    } catch (err) {
      if (BowerError.isBowerError(err)) {
        throw err;
      }
      return null;
    }
  }
}
