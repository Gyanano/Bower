import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import {
  assertCacheOutsideVault,
  assertCanonicalPathInside,
  componentImportRequiresRuntimeDep,
  type VaultManager,
  validateComponentSource,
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
} from "@bower/shared";
import type { Message, Plugin } from "esbuild";

export const PREVIEW_BASE_VERSION = "preview-v1";
export const DEFAULT_MAX_PREVIEW_CACHE_ENTRIES = 256;
export const PREVIEW_COMPILE_TIMEOUT_MS = 5_000;
const PREVIEW_CACHE_DIR_NAME = "component-previews";
const SHA256_KEY_PATTERN = /^[0-9a-f]{64}$/;
const CONFIG_PLACEHOLDER = "__BOWER_PREVIEW_CONFIG__";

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
  maxCacheEntries?: number;
  compileTimeoutMs?: number;
}

export interface CompilePreviewRequest {
  source: string;
  runtimeDeps?: readonly ComponentRuntimeDep[];
  previewParams?: ComponentPreviewParams;
  tasteTokensCss?: string;
  forceRecompile?: boolean;
}

export interface PreviewCacheKeyInput {
  source: string;
  runtimeDeps: readonly string[];
  tasteTokensCss: string;
  previewBaseVersion: string;
}

export function computePreviewCacheKey(input: PreviewCacheKeyInput): string {
  const deps = [...input.runtimeDeps].sort().join(",");
  return crypto
    .createHash("sha256")
    .update(
      `${input.source}\0${deps}\0${input.tasteTokensCss}\0${input.previewBaseVersion}`,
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
  private readonly maxCacheEntries: number;
  private readonly compileTimeoutMs: number;
  private readonly lruOrder = new Map<string, number>();
  private lruRoot: string | null = null;

  constructor(options: PreviewCompilerOptions) {
    this.vaultManager = options.vaultManager;
    this.assetsDir = options.assetsDir;
    this.desktopRoot = options.desktopRoot ?? path.resolve(options.assetsDir, "../../..");
    this.maxCacheEntries = Math.max(
      1,
      options.maxCacheEntries ?? DEFAULT_MAX_PREVIEW_CACHE_ENTRIES,
    );
    this.compileTimeoutMs = Math.max(100, options.compileTimeoutMs ?? PREVIEW_COMPILE_TIMEOUT_MS);
  }

  getPreviewRoot(): string | null {
    const status = this.vaultManager.getStatus();
    if (!status.isOpen || !status.cacheDir) {
      return null;
    }
    const cacheDir = status.cacheDir;
    const root = path.join(cacheDir, PREVIEW_CACHE_DIR_NAME);
    if (status.vaultDir) {
      assertCacheOutsideVault(status.vaultDir, root);
    }
    return assertCanonicalPathInside(cacheDir, root, { allowSelf: true });
  }

  private async resolveActivePreviewRoot(): Promise<string> {
    const status = this.vaultManager.getStatus();
    if (!status.isOpen || !status.cacheDir) {
      throw new BowerError("VAULT_NOT_OPEN", "A Vault must be open to compile component previews");
    }
    const cacheDir = status.cacheDir;
    const root = path.join(cacheDir, PREVIEW_CACHE_DIR_NAME);
    if (status.vaultDir) {
      assertCacheOutsideVault(status.vaultDir, root);
    }
    const safeRoot = assertCanonicalPathInside(cacheDir, root, { allowSelf: true });
    await fsp.mkdir(safeRoot, { recursive: true });
    return safeRoot;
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
        if (!entry.isDirectory() || !SHA256_KEY_PATTERN.test(entry.name)) {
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
    const req = createRequire(path.join(this.desktopRoot, "package.json"));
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
            return { path: resolveBrowserModule(args.path, req) };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { errors: [{ text: message }] };
          }
        });
        build.onLoad({ filter: /.*/, namespace: "bower-entry" }, () => ({
          contents: buildEntrySource(),
          loader: "tsx",
          resolveDir: this.desktopRoot,
        }));
        build.onLoad({ filter: /.*/, namespace: "bower-source" }, () => ({
          contents: source,
          loader: "tsx",
          resolveDir: this.desktopRoot,
        }));
        build.onLoad({ filter: /.*/, namespace: "bower-runtime" }, async () => ({
          contents: await this.readSandboxAsset("runtime-bootstrap.js"),
          loader: "js",
          resolveDir: this.desktopRoot,
        }));
      },
    };
  }

  private async compileBundle(params: {
    source: string;
    runtimeDeps?: readonly ComponentRuntimeDep[];
  }): Promise<{ bundle: Buffer; warnings: string[] }> {
    const esbuild = this.resolveEsbuild();
    const req = createRequire(path.join(this.desktopRoot, "package.json"));
    const declaredDeps = params.runtimeDeps ? new Set(params.runtimeDeps) : null;
    const plugin = this.createAllowlistPlugin({
      source: params.source,
      declaredDeps,
      req,
    });
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const buildPromise = esbuild.build({
        absWorkingDir: this.desktopRoot,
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
    });

    const root = await this.resolveActivePreviewRoot();
    await this.ensureLruInitialized(root);
    const cacheDir = path.resolve(root, cacheKey);
    assertCanonicalPathInside(root, cacheDir);

    const paths = {
      index: path.join(cacheDir, "index.html"),
      bundle: path.join(cacheDir, "bundle.js"),
      tokens: path.join(cacheDir, "tokens.css"),
      base: path.join(cacheDir, "preview-base.css"),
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
    const indexHtml = previewShell.replaceAll(CONFIG_PLACEHOLDER, config);

    if (!request.forceRecompile) {
      const cached = await this.readCacheHit(paths.bundle, paths.tokens, paths.base);
      if (cached !== null) {
        await fsp.mkdir(cacheDir, { recursive: true });
        await this.writeCacheFile(paths.index, indexHtml);
        await this.touchLru(root, cacheKey);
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

    const { bundle, warnings } = await this.compileBundle({
      source: request.source,
      runtimeDeps: request.runtimeDeps,
    });
    const previewBaseCss = await this.readSandboxAsset("preview-base.css");

    await fsp.mkdir(cacheDir, { recursive: true });
    await this.writeCacheFile(paths.bundle, bundle);
    await this.writeCacheFile(paths.tokens, normalizedTasteCss);
    await this.writeCacheFile(paths.base, previewBaseCss);
    await this.writeCacheFile(paths.index, indexHtml);
    await this.touchLru(root, cacheKey);

    return {
      cacheKey,
      previewUrl: buildSandboxPreviewUrl(cacheKey),
      compiledAt: new Date().toISOString(),
      durationMs: Math.max(0, performance.now() - startedAt),
      bundleBytes: bundle.byteLength,
      warnings,
    };
  }

  private async writeCacheFile(filePath: string, data: string | Uint8Array): Promise<void> {
    await fsp.writeFile(filePath, data);
  }

  private async readCacheHit(
    bundlePath: string,
    tokensPath: string,
    basePath: string,
  ): Promise<number | null> {
    try {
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
    } catch {
      return null;
    }
  }
}
