import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  type AiComponentProposal,
  type AiProviderId,
  type ApplyInspirationAiAnalysisInput,
  ApplyInspirationAiAnalysisInputSchema,
  type ApplyTasteAiProposalInput,
  ApplyTasteAiProposalInputSchema,
  assertSafeId,
  assertSafeSlug,
  assertSha256Hex,
  type BatchUpdateInspirationDimensionsInput,
  BatchUpdateInspirationDimensionsInputSchema,
  type BatchUpdateInspirationDimensionsResult,
  BOWER_DEEP_LINK_SCHEME,
  type BoardEntity,
  BoardEntitySchema,
  type BowerDeepLink,
  BowerDeepLinkActionSchema,
  BowerDeepLinkSchema,
  BowerError,
  type ClearDemoBoardInput,
  ClearDemoBoardInputSchema,
  type ClearDemoBoardResult,
  type ClipReceipt,
  ClipReceiptSchema,
  type ColorFilteredInspirationItem,
  type ComponentAiReplication,
  type ComponentDetail,
  type ComponentMeta,
  ComponentMetaSchema,
  type ComponentRuntimeDep,
  type CreateBoardInput,
  CreateBoardInputSchema,
  DEFAULT_THUMB_SIZE,
  DESIGN_MD_DERIVED_END,
  DESIGN_MD_DERIVED_START,
  type DesignTokensDtcg,
  DesignTokensDtcgSchema,
  type DimensionTag,
  deriveTasteTokens,
  type FilterInspirationsByColorInput,
  formatMediaSessionKey,
  type ImageExt,
  type ImageMimeType,
  type ImportImageInput,
  ImportImageInputSchema,
  type ImportImageResult,
  type ImportMediaInput,
  ImportMediaInputSchema,
  type ImportMediaResult,
  type InspirationListPageInput,
  type InspirationListPageOutput,
  type InspirationMeta,
  InspirationMetaSchema,
  type InspirationScopeCounts,
  isThumbSize,
  type ListInspirationsQuery,
  MAX_COMPONENT_SOURCE_CHARS,
  MAX_VIDEO_BYTES,
  normalizeLegacyDesignTokens,
  type RebuildIndexResult,
  type RestoreDemoBoardInput,
  RestoreDemoBoardInputSchema,
  type RestoreDemoBoardResult,
  type SearchInspirationsInput,
  type TasteDetail,
  type TasteManifest,
  TasteManifestSchema,
  type ThumbSize,
  toInspirationListItem,
  type UpdateBoardInput,
  UpdateBoardInputSchema,
  type UpdateInspirationInput,
  UpdateInspirationInputSchema,
  type UpsertBoardInput,
  UpsertBoardInputSchema,
  type UpsertComponentInput,
  UpsertComponentInputSchema,
  type UpsertTasteInput,
  UpsertTasteInputSchema,
  updatePersonalRulesInDesignMd,
  type VaultEvent,
  type VaultManifest,
  VaultManifestSchema,
  type VaultSessionRef,
  VaultSessionRefSchema,
  type VaultStatus,
} from "@bower/shared";
import { AsyncMutex } from "./async-mutex.js";
import { readJsonFile, removeFileIfExists, writeFileAtomic, writeJsonAtomic } from "./atomic-fs.js";
import {
  assertCacheOutsideVault,
  assertCredentialsOutsideVault,
  getIndexDbPath,
  resolveBowerCacheRoot,
  resolveSafeThumbsRoot,
  resolveVaultCacheDir,
} from "./cache-paths.js";
import {
  CasStore,
  computeSha256,
  detectImageFormat,
  detectMediaFormat,
  type GarbageCollectionResult,
  getMaxBytesForMediaFormat,
  isMediaExtensionCompatible,
  MAX_IMAGE_BYTES,
  mimeTypeFromExt,
} from "./cas-store.js";
import {
  assertCanonicalPathInside,
  assertDirectoriesDisjoint,
  assertNoSymlinkAlongSegments,
  assertOptionalRealDirectory,
  assertOptionalRegularFile,
  assertSafeDirectChildEntry,
  isCanonicalPathInsideOrEqual,
  normalizePathForComparison,
  resolveCanonicalPath,
  resolveSafeSubdir,
  verifyCachedThumbNoSymlinkAsync,
  verifyExistingFileInsideCanonicalRootAsync,
} from "./path-boundary.js";
import { SqliteIndexManager, type ValidatedVaultEntity } from "./sqlite-index.js";
import {
  buildDemoComponentMeta,
  DEFAULT_PERSONAL_TASTE_NAME,
  DEFAULT_PERSONAL_TASTE_SLUG,
  generateDefaultStarterDemoImages,
  getStarterDemoBoardSeed,
  getStarterDemoComponentSeeds,
  getStarterDemoTasteSeed,
  STARTER_DEMO_BOARD_SLUG,
  STARTER_DEMO_COMPONENT_SLUGS,
  STARTER_DEMO_INSPIRATION_IDS,
  STARTER_DEMO_INSPIRATION_SPECS,
  STARTER_DEMO_TASTE_SLUG,
  type StarterDemoImagesMap,
} from "./starter-demo.js";
import {
  BoundedThumbLruCache,
  buildBlobEtag,
  buildThumbEtag,
  ensureThumbInCanonicalCache,
  inspectAndGenerateThumb,
  isVideoMimeType,
  type ThumbGenerationResult,
  type VideoPosterExtractor,
  validateVideoProbeResult,
} from "./thumbnails.js";

export interface VaultManagerTestHooks {
  beforeImportFileRead?: (filePath: string) => Promise<void> | void;
  beforeImportMetaCommit?: (info: {
    vaultDir: string;
    id: string;
    sha256: string;
  }) => Promise<void> | void;
  beforeThumbResolve?: (info: {
    vaultDir: string;
    sha256: string;
    size: ThumbSize;
  }) => Promise<void> | void;
  beforeThumbTranscode?: (info: {
    vaultDir: string;
    sha256: string;
    size: ThumbSize;
  }) => Promise<void> | void;
  beforeClipReceiptWrite?: (info: {
    vaultDir: string;
    clientClipId: string;
    inspirationId: string;
    sha256: string;
  }) => Promise<void> | void;
  beforeBoardRefUpdate?: (info: {
    slug: string;
    inspirationId: string;
    index: number;
  }) => Promise<void> | void;
  beforeBoardIndexSync?: (info: {
    slug: string;
    inspirationId: string;
    index: number;
  }) => Promise<void> | void;
  beforeDemoRefUpdate?: (info: { inspirationId: string; index: number }) => Promise<void> | void;
  beforeDemoInspirationDelete?: (info: {
    inspirationId: string;
    index: number;
  }) => Promise<void> | void;
  beforeStarterDemoWrite?: (info: {
    vaultDir: string;
    target: "board" | "inspiration" | "taste" | "component";
    id: string;
  }) => Promise<void> | void;
  beforeAutoTasteWrite?: (info: {
    vaultDir: string;
    slug: string;
    file: "tokens.json" | "DESIGN.md" | "manifest.json";
  }) => Promise<void> | void;
  beforeComponentIndexSync?: (info: {
    vaultDir: string;
    slug: string;
    instanceUid?: string;
  }) => Promise<void> | void;
  onContextLockWait?: (info: { vaultDir: string }) => void;
  onPreviousLockWait?: (info: { previousVaultDir: string; nextVaultDir: string }) => void;
}

export interface OpenVaultOptions {
  createIfMissing?: boolean;
  name?: string;
  credentialsDir?: string;
  forbiddenDirs?: readonly string[];
  validateVaultDir?: (canonicalVaultDir: string) => void;
  onBeforeCommit?: (vaultDir: string) => (() => void) | undefined;
  onCommit?: (vaultDir: string) => void;
  seedStarterDemo?: boolean;
  deferStarterDemo?: boolean;
  demoImages?: StarterDemoImagesMap;
}

export interface VaultManagerOptions {
  cacheRootOverride?: string;
  credentialsDir?: string;
  forbiddenDirs?: readonly string[];
  validateVaultDir?: (canonicalVaultDir: string) => void;
  busyTimeoutMs?: number;
  testHooks?: VaultManagerTestHooks;
  videoPosterExtractor?: VideoPosterExtractor;
}

export interface ImportExtensionClipInput {
  expectedSession?: VaultSessionRef;
  clientClipId: string;
  bytes: Uint8Array;
  expectedSha256?: string;
  fileName?: string;
  title?: string;
  notes?: string;
  sourcePageUrl?: string;
  sourceImageUrl?: string;
  boardSlugs?: string[];
  tags?: string[];
  dimensions?: DimensionTag[];
  assertBeforeCommit?: () => void;
}

export interface ImportExtensionClipResult {
  inspiration: InspirationMeta | null;
  inspirationId: string;
  receipt: ClipReceipt;
  idempotentHit: boolean;
  alreadyExists: boolean;
  outcome: ClipReceipt["outcome"];
  contentSha256: string;
  targetVaultInstanceKey: string;
  deduplicated: boolean;
  thumbGenerated: boolean;
  createdPersonalTaste?: TasteDetail;
}

interface VaultContext {
  readonly createdThisSession: boolean;
  readonly vaultDir: string;
  readonly cacheDir: string;
  readonly canonicalBlobsRoot: string;
  readonly canonicalThumbsRoot: string;
  manifest: VaultManifest;
  readonly vaultInstanceKey: string;
  readonly vaultEpoch: number;
  demoOpGen: number;
  needsReconcile: boolean;
  indexDirtyPersisted: boolean;
  readonly casStore: CasStore;
  readonly indexManager: SqliteIndexManager;
  readonly ownedBlobShas: Set<string>;
  readonly mutex: AsyncMutex;
  closed: boolean;
}

interface CachedBlobMeta {
  absPath: string;
  mimeType: ImageMimeType;
  ext: ImageExt;
  sizeBytes: number;
  mtimeMs: number;
  etag: string;
}

export interface ResolvedThumbMediaEntry {
  thumbAbsPath: string;
  sizeBytes: number;
  mtimeMs: number;
  etag: string;
  cacheHit: boolean;
  workerThreadId: number | null;
}

export interface ResolvedBlobMediaEntry {
  absPath: string;
  mimeType: ImageMimeType;
  ext: ImageExt;
  sizeBytes: number;
  mtimeMs: number;
  etag: string;
}

const DEFAULT_BLOB_LRU_CAPACITY = 1024;

const COMPONENT_IMPORT_ALLOWLIST = new Map<string, ComponentRuntimeDep>([
  ["react", "react"],
  ["react/jsx-runtime", "react"],
  ["react/jsx-dev-runtime", "react"],
  ["react-dom", "react-dom"],
  ["react-dom/client", "react-dom"],
  ["lucide-react", "lucide-react"],
  ["motion", "motion"],
  ["motion/react", "motion"],
]);

export function componentImportRequiresRuntimeDep(specifier: string): ComponentRuntimeDep | null {
  return COMPONENT_IMPORT_ALLOWLIST.get(specifier) ?? null;
}

const COMPONENT_FORBIDDEN_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "dynamic import()", pattern: /\bimport\s*\(/ },
  { label: "eval()", pattern: /\beval\s*\(/ },
  { label: "new Function", pattern: /\bnew\s+Function\b/ },
  { label: "fetch()", pattern: /\b(?:window|globalThis|self)\s*\.\s*fetch\b|\bfetch\s*\(/ },
  { label: "XMLHttpRequest", pattern: /\bXMLHttpRequest\b/ },
  { label: "WebSocket", pattern: /\bWebSocket\b/ },
  { label: "EventSource", pattern: /\bEventSource\b/ },
  { label: "window.parent/top/opener", pattern: /\bwindow\s*\.\s*(?:parent|top|opener)\b/ },
  {
    label: "parent document access",
    pattern: /\b(?:parent|top)\s*\.\s*(?:document|location|frames)\b/,
  },
  { label: "document.cookie", pattern: /\bdocument\s*\.\s*cookie\b/ },
  { label: "localStorage", pattern: /\blocalStorage\b/ },
  { label: "sessionStorage", pattern: /\bsessionStorage\b/ },
  { label: "indexedDB", pattern: /\bindexedDB\b/ },
  { label: "require()", pattern: /\brequire\s*\(/ },
  {
    label: "process access",
    pattern: /\bprocess\s*\.\s*(?:env|platform|versions|binding)\b/,
  },
  { label: "window.open", pattern: /\bwindow\s*\.\s*open\s*\(/ },
  { label: "sendBeacon", pattern: /\bnavigator\s*\.\s*sendBeacon\b/ },
  { label: "document.write", pattern: /\bdocument\s*\.\s*(?:write|writeln)\b/ },
];

type ComponentScanMode =
  "code" | "templateExpr" | "template" | "single" | "double" | "line" | "block";

function sanitizeComponentSource(source: string): {
  withoutComments: string;
  codeOnly: string;
  codeWithStrings: string;
} {
  const withoutComments: string[] = [];
  const codeOnly: string[] = [];
  const codeWithStrings: string[] = [];
  let mode: ComponentScanMode = "code";
  const modeStack: ComponentScanMode[] = [];
  const templateBraceDepths: number[] = [];
  const blankValue = (value: string) =>
    value === "\n" ? "\n" : /^\s+$/.test(value) ? value : " ".repeat(value.length);
  const pushBoth = (value: string) => {
    withoutComments.push(value);
    codeOnly.push(value);
    codeWithStrings.push(value);
  };
  const pushBlank = (value: string) => {
    withoutComments.push(value);
    const blanked = blankValue(value);
    codeOnly.push(blanked);
    codeWithStrings.push(blanked);
  };
  const pushString = (value: string) => {
    withoutComments.push(value);
    codeOnly.push(blankValue(value));
    codeWithStrings.push(value);
  };
  const pushStringToken = (value: string) => {
    withoutComments.push(value);
    codeOnly.push(" ".repeat(value.length));
    codeWithStrings.push(value);
  };
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i] ?? "";
    const next = source[i + 1] ?? "";

    if (mode === "line") {
      if (ch === "\n") {
        mode = modeStack.pop() ?? "code";
        pushBoth("\n");
      } else {
        pushBlank(ch);
      }
      i += 1;
      continue;
    }

    if (mode === "block") {
      if (ch === "*" && next === "/") {
        mode = modeStack.pop() ?? "code";
        pushBlank("  ");
        i += 2;
        continue;
      }
      pushBlank(ch);
      i += 1;
      continue;
    }

    if (mode === "single" || mode === "double") {
      const quote = mode === "single" ? "'" : '"';
      if (ch === "\\" && i + 1 < n) {
        pushString(ch);
        pushString(next);
        i += 2;
        continue;
      }
      if (ch === quote) {
        mode = modeStack.pop() ?? "code";
        pushStringToken(ch);
        i += 1;
        continue;
      }
      if (ch === "\n") {
        mode = modeStack.pop() ?? "code";
        pushBoth("\n");
        i += 1;
        continue;
      }
      pushString(ch);
      i += 1;
      continue;
    }

    if (mode === "template") {
      if (ch === "\\" && i + 1 < n) {
        pushString(ch);
        pushString(next);
        i += 2;
        continue;
      }
      if (ch === "`") {
        mode = modeStack.pop() ?? "code";
        pushStringToken(ch);
        i += 1;
        continue;
      }
      if (ch === "$" && next === "{") {
        modeStack.push("template");
        mode = "templateExpr";
        templateBraceDepths.push(0);
        pushStringToken("${");
        i += 2;
        continue;
      }
      pushString(ch);
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      modeStack.push(mode);
      mode = "line";
      pushBlank("  ");
      i += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      modeStack.push(mode);
      mode = "block";
      pushBlank("  ");
      i += 2;
      continue;
    }
    if (ch === '"') {
      modeStack.push(mode);
      mode = "double";
      pushStringToken(ch);
      i += 1;
      continue;
    }
    if (ch === "'") {
      modeStack.push(mode);
      mode = "single";
      pushStringToken(ch);
      i += 1;
      continue;
    }
    if (ch === "`") {
      modeStack.push(mode);
      mode = "template";
      pushStringToken(ch);
      i += 1;
      continue;
    }

    if (mode === "templateExpr") {
      if (ch === "{") {
        templateBraceDepths[templateBraceDepths.length - 1] =
          (templateBraceDepths[templateBraceDepths.length - 1] ?? 0) + 1;
        pushBoth(ch);
        i += 1;
        continue;
      }
      if (ch === "}") {
        const depth = templateBraceDepths[templateBraceDepths.length - 1] ?? 0;
        if (depth === 0) {
          templateBraceDepths.pop();
          mode = modeStack.pop() ?? "code";
          pushBoth(ch);
        } else {
          templateBraceDepths[templateBraceDepths.length - 1] = depth - 1;
          pushBoth(ch);
        }
        i += 1;
        continue;
      }
    }

    pushBoth(ch);
    i += 1;
  }
  return {
    withoutComments: withoutComments.join(""),
    codeOnly: codeOnly.join(""),
    codeWithStrings: codeWithStrings.join(""),
  };
}

function extractComponentImportSpecifiers(withoutComments: string): string[] {
  const specifiers: string[] = [];
  const patterns = [
    /\bimport\s+(?:type\s+)?(?:[^;"']*?\s+from\s+)?["']([^"']+)["']/g,
    /\bexport\s+(?:type\s+)?[^;"']*?\s+from\s+["']([^"']+)["']/g,
  ];
  for (const pattern of patterns) {
    for (const match of withoutComments.matchAll(pattern)) {
      const specifier = match[1];
      if (specifier && !specifiers.includes(specifier)) {
        specifiers.push(specifier);
      }
    }
  }
  return specifiers;
}

export interface ComponentSourceValidationOptions {
  runtimeDeps?: readonly ComponentRuntimeDep[];
}

export interface ComponentSourceValidationResult {
  imports: string[];
  requiredRuntimeDeps: ComponentRuntimeDep[];
}

export function validateComponentSource(
  source: string,
  options?: ComponentSourceValidationOptions,
): ComponentSourceValidationResult {
  if (typeof source !== "string" || source.trim().length === 0) {
    throw new BowerError("COMPONENT_SOURCE_INVALID", "Component source cannot be empty");
  }
  const byteLength = Buffer.byteLength(source, "utf8");
  if (source.length > MAX_COMPONENT_SOURCE_CHARS || byteLength > MAX_COMPONENT_SOURCE_CHARS) {
    throw new BowerError(
      "COMPONENT_SOURCE_INVALID",
      `Component source exceeds ${MAX_COMPONENT_SOURCE_CHARS} byte limit`,
      { chars: source.length, bytes: byteLength, maxBytes: MAX_COMPONENT_SOURCE_CHARS },
    );
  }
  const { withoutComments, codeOnly, codeWithStrings } = sanitizeComponentSource(source);
  for (const { label, pattern } of COMPONENT_FORBIDDEN_PATTERNS) {
    if (pattern.test(codeOnly)) {
      throw new BowerError(
        "COMPONENT_SOURCE_INVALID",
        `Component source contains forbidden ${label}`,
        { rule: label },
      );
    }
  }
  if (/\bhttps?:\/\//i.test(codeWithStrings)) {
    throw new BowerError(
      "COMPONENT_SOURCE_INVALID",
      "Component source contains forbidden remote URL resource reference",
      { rule: "remote URL reference" },
    );
  }
  const imports = extractComponentImportSpecifiers(withoutComments);
  const required = new Set<ComponentRuntimeDep>();
  const declared = options?.runtimeDeps ? new Set(options.runtimeDeps) : null;
  for (const specifier of imports) {
    const mapped = COMPONENT_IMPORT_ALLOWLIST.get(specifier);
    if (!mapped) {
      throw new BowerError(
        "COMPONENT_IMPORT_NOT_ALLOWED",
        `Component import "${specifier}" is not allowed`,
        {
          specifier,
          allowed: [...COMPONENT_IMPORT_ALLOWLIST.keys()],
        },
      );
    }
    if (declared && !declared.has(mapped)) {
      throw new BowerError(
        "COMPONENT_IMPORT_NOT_ALLOWED",
        `Component import "${specifier}" requires declared runtimeDeps "${mapped}"`,
        { specifier, requiredDep: mapped },
      );
    }
    required.add(mapped);
  }
  return { imports, requiredRuntimeDeps: [...required] };
}

async function writeComponentPairAtomic(params: {
  vaultDir: string;
  codePath: string;
  metaPath: string;
  code: string;
  meta: ComponentMeta;
  previousCode: string | null;
}): Promise<void> {
  try {
    await writeFileAtomic(params.codePath, params.code, { rootDir: params.vaultDir });
    await writeJsonAtomic(params.metaPath, params.meta, { rootDir: params.vaultDir });
  } catch (err) {
    try {
      if (params.previousCode !== null) {
        await writeFileAtomic(params.codePath, params.previousCode, { rootDir: params.vaultDir });
      } else {
        await removeFileIfExists(params.codePath);
      }
    } catch {
      // Ignore rollback cleanup errors after primary write failure.
    }
    throw err;
  }
}

const READ_ONLY_ERRNO_CODES = new Set(["EPERM", "EACCES", "EROFS"]);

function isReadOnlyWriteError(error: unknown): boolean {
  if (BowerError.isBowerError(error)) {
    if (error.code !== "ATOMIC_WRITE_FAILED") {
      return false;
    }
    const errnoCode = error.details?.errnoCode;
    if (typeof errnoCode === "string" && READ_ONLY_ERRNO_CODES.has(errnoCode)) {
      return true;
    }
    const cause = error.details?.cause;
    return typeof cause === "string" && /\b(EPERM|EACCES|EROFS)\b/.test(cause);
  }
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" && READ_ONLY_ERRNO_CODES.has(code);
  }
  return false;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertOptionalExpectedLock(input: {
  expectedVersion?: unknown;
  expectedInstanceUid?: unknown;
}): void {
  if (
    input.expectedVersion !== undefined &&
    (typeof input.expectedVersion !== "number" ||
      !Number.isInteger(input.expectedVersion) ||
      input.expectedVersion < 1)
  ) {
    throw new BowerError("VALIDATION_ERROR", "expectedVersion must be a positive integer");
  }
  if (
    input.expectedInstanceUid !== undefined &&
    (typeof input.expectedInstanceUid !== "string" || !UUID_PATTERN.test(input.expectedInstanceUid))
  ) {
    throw new BowerError("VALIDATION_ERROR", "expectedInstanceUid must be a valid UUID");
  }
}

export interface UpsertComponentLockOptions {
  expectedVersion?: number;
  expectedInstanceUid?: string;
}

export type UpsertComponentWithLockInput = UpsertComponentInput & UpsertComponentLockOptions;

export interface ApplyComponentAiProposalCoreInput {
  session: VaultSessionRef;
  slug: string;
  mode?: "create" | "update";
  expectedInstanceUid?: string;
  expectedVersion?: number;
  proposal: AiComponentProposal;
  tasteSlug?: string;
  jobId?: string;
  provider?: AiProviderId;
  model?: string;
  promptHash?: string;
  promptVersion?: string;
  brief?: string;
  sourceInspirationIds?: string[];
  aiReplication?: ComponentAiReplication;
}

export function computeVaultInstanceKey(vaultId: string, canonicalVaultDir: string): string {
  return crypto
    .createHash("sha256")
    .update(`${vaultId}\0${canonicalVaultDir}`, "utf8")
    .digest("hex");
}

/**
 * Parses and validates `bower://` deep links against path-traversal and unsafe identifiers.
 */
export function parseBowerDeepLink(rawUrl: string): BowerDeepLink {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new BowerError("INVALID_DEEP_LINK", "Deep link URL cannot be empty");
  }
  if (
    trimmed.includes("\0") ||
    /(?:^|[/?#\\])\.\.(?:$|[/?#\\])/.test(trimmed) ||
    /%2e%2e/i.test(trimmed)
  ) {
    throw new BowerError("INVALID_DEEP_LINK", "Deep link contains forbidden traversal sequence", {
      rawUrl: trimmed,
    });
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BowerError("INVALID_DEEP_LINK", `Malformed deep link URL: ${trimmed}`, {
      rawUrl: trimmed,
    });
  }

  if (parsed.protocol !== `${BOWER_DEEP_LINK_SCHEME}:`) {
    throw new BowerError("INVALID_DEEP_LINK", `Unsupported protocol: ${parsed.protocol}`, {
      rawUrl: trimmed,
    });
  }

  const params: Record<string, string> = {};
  parsed.searchParams.forEach((value, key) => {
    params[key] = value;
  });

  const hostAction = parsed.hostname.toLowerCase();
  const pathSegments = parsed.pathname
    .split("/")
    .map((segment) => decodeURIComponent(segment))
    .filter((segment) => segment.length > 0);

  for (const segment of pathSegments) {
    if (segment === "." || segment === ".." || segment.includes("\0")) {
      throw new BowerError("INVALID_DEEP_LINK", "Deep link path contains illegal segment", {
        rawUrl: trimmed,
      });
    }
  }
  if (pathSegments.length > 1) {
    throw new BowerError("INVALID_DEEP_LINK", "Deep link contains unexpected extra path segments", {
      rawUrl: trimmed,
    });
  }

  const rawAction = params.action ?? (hostAction || "open");
  const actionResult = BowerDeepLinkActionSchema.safeParse(rawAction);
  if (!actionResult.success) {
    throw new BowerError("INVALID_DEEP_LINK", `Unsupported deep link action: ${rawAction}`, {
      rawUrl: trimmed,
    });
  }
  const action = actionResult.data;

  const firstSegment = pathSegments[0];
  const id = params.id ?? (action === "inspiration" ? firstSegment : undefined);
  const slug =
    params.slug ??
    (action === "board" || action === "taste" || action === "component" ? firstSegment : undefined);
  const boardSlug = params.board ?? params.boardSlug ?? (action === "board" ? slug : undefined);
  const query = params.q ?? params.query;
  const sourceUrl = params.sourceUrl ?? params.url;

  const result = BowerDeepLinkSchema.safeParse({
    rawUrl: trimmed,
    action,
    id,
    slug,
    boardSlug,
    query,
    sourceUrl,
    params,
  });

  if (!result.success) {
    throw new BowerError("INVALID_DEEP_LINK", "Deep link parameters failed validation", {
      rawUrl: trimmed,
      issues: result.error.issues,
    });
  }

  return result.data;
}

function sanitizeDerivedText(raw: string): string {
  return raw
    .replaceAll(DESIGN_MD_DERIVED_START, "")
    .replaceAll(DESIGN_MD_DERIVED_END, "")
    .replaceAll("<!-- bower:derived:start", "")
    .replaceAll("<!-- bower:derived:end", "")
    .replace(/[\r\n]+/g, " ")
    .trim();
}

function formatTokenGroup(
  heading: string,
  tokens: Record<string, { $value: string | number; $description?: string }>,
): string[] {
  const entries = Object.entries(tokens).sort(([a], [b]) => a.localeCompare(b));
  const lines = [`### ${heading}`, ""];
  if (entries.length === 0) {
    lines.push("- _No tokens defined_", "");
    return lines;
  }
  for (const [key, leaf] of entries) {
    const cleanKey = sanitizeDerivedText(key);
    const cleanVal = sanitizeDerivedText(String(leaf.$value));
    const cleanDesc = leaf.$description ? sanitizeDerivedText(leaf.$description) : "";
    const desc = cleanDesc ? ` — ${cleanDesc}` : "";
    lines.push(`- \`${cleanKey}\`: \`${cleanVal}\`${desc}`);
  }
  lines.push("");
  return lines;
}

/**
 * [S3] Generates `DESIGN.md` with a one-way derived upper block and byte-exact preservation
 * of the user-owned lower section after `DESIGN_MD_DERIVED_END` (CRLF, trailing spaces,
 * and trailing blank lines are never stripped or re-normalized).
 */
export function renderTasteDesignMd(
  manifest: TasteManifest,
  tokens: DesignTokensDtcg,
  existingDesignMd?: string,
  customNotesOverride?: string,
): string {
  const safeName = sanitizeDerivedText(manifest.name) || manifest.slug;
  const safeSummary = sanitizeDerivedText(manifest.summary);
  const derivedLines: string[] = [
    DESIGN_MD_DERIVED_START,
    `# ${safeName}`,
    "",
    safeSummary ? `${safeSummary}\n` : "",
    `- **Slug**: \`${manifest.slug}\``,
    `- **Version**: v${manifest.version}`,
    `- **Spacing Scale**: \`${tokens.spacingScale}\``,
    `- **Radius Scale**: \`${tokens.radiusScale}\``,
    `- **Elevation Scale**: \`${tokens.elevationScale}\``,
    `- **Neutral Warmth**: \`${tokens.neutralWarmth}\``,
    `- **Min Contrast Ratio**: \`${tokens.minContrastRatio}:1\``,
    "- **Dimensions**: Color · Surface · Border · Typography · Radius · Spacing · Elevation · Motion",
    "",
    ...formatTokenGroup("1. Color Tokens", tokens.color),
    ...formatTokenGroup("2. Surface Tokens", tokens.surface),
    ...formatTokenGroup("3. Border Tokens", tokens.border),
    ...formatTokenGroup("4. Typography Tokens", tokens.typography),
    ...formatTokenGroup("5. Radius Tokens", tokens.radius),
    ...formatTokenGroup("6. Spacing Tokens", tokens.spacing),
    ...formatTokenGroup("7. Elevation Tokens", tokens.elevation),
    ...formatTokenGroup("8. Motion Tokens", tokens.motion),
    "",
    "### Reduced Motion Guidance",
    "",
    "- Respect `@media (prefers-reduced-motion: reduce)`: replace springs and transforms with instant state changes (<=1ms) and opacity-only feedback.",
    DESIGN_MD_DERIVED_END,
  ].filter((line, index, arr) => !(line === "" && arr[index - 1] === ""));

  const upper = derivedLines.join("\n").trimEnd();

  if (customNotesOverride !== undefined) {
    if (customNotesOverride.length === 0) {
      return `${upper}\n`;
    }
    const strippedLeading = customNotesOverride.replace(/^(?:\r?\n)+/, "");
    return strippedLeading.length > 0 ? `${upper}\n\n${strippedLeading}` : `${upper}\n`;
  }

  if (existingDesignMd !== undefined) {
    const endIdx = existingDesignMd.indexOf(DESIGN_MD_DERIVED_END);
    if (endIdx !== -1) {
      const verbatimAfterMarker = existingDesignMd.slice(endIdx + DESIGN_MD_DERIVED_END.length);
      return `${upper}${verbatimAfterMarker}`;
    }
    if (existingDesignMd.length > 0) {
      const strippedLeading = existingDesignMd.replace(/^(?:\r?\n)+/, "");
      return `${upper}\n\n${strippedLeading}`;
    }
  }

  return `${upper}\n`;
}

function formatHistoryTimestamp(iso: string): string {
  return iso.replaceAll(":", "-");
}

function ensureEndsWithNewline(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`;
}

function assertNotSymlinkDirectory(targetDir: string): void {
  const stats = fs.lstatSync(targetDir);
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new BowerError("PATH_TRAVERSAL", `Expected real directory at: ${targetDir}`, {
      targetDir,
    });
  }
}

/**
 * Coordinates Vault SSOT files, CAS blobs, OS-external thumbnails, and SQLite index.
 */
export class VaultManager {
  private readonly options: VaultManagerOptions;
  private readonly lifecycleMutex = new AsyncMutex();
  private readonly vaultEventListeners = new Set<(event: VaultEvent) => void>();
  private readonly thumbLru = new BoundedThumbLruCache();
  private readonly blobLru = new Map<string, CachedBlobMeta>();
  private readonly blobProbeTokens = new Map<
    string,
    { sha256: string; vaultInstanceKey: string; vaultEpoch: number }
  >();
  private activeContext: VaultContext | null = null;
  private vaultEpochCounter = 0;
  private closingCount = 0;
  private forbiddenDirs: string[];
  private videoPosterExtractor: VideoPosterExtractor | undefined;

  constructor(options?: VaultManagerOptions) {
    this.options = options ?? {};
    this.videoPosterExtractor = this.options.videoPosterExtractor;
    this.forbiddenDirs = (this.options.forbiddenDirs ?? []).map((dir) => resolveCanonicalPath(dir));
  }

  setForbiddenDirs(dirs: readonly string[]): void {
    this.forbiddenDirs = dirs.map((dir) => resolveCanonicalPath(dir));
  }

  setVideoPosterExtractor(extractor: VideoPosterExtractor | undefined): void {
    this.videoPosterExtractor = extractor;
  }

  issueBlobProbeToken(sha256: string, expectedSession?: VaultSessionRef): string {
    const ctx = this.requireActiveContext();
    if (expectedSession) {
      this.assertSessionMatches(ctx, expectedSession);
    }
    const safeSha = assertSha256Hex(sha256, "blobSha256");
    const token = crypto.randomBytes(24).toString("hex");
    this.blobProbeTokens.set(token, {
      sha256: safeSha,
      vaultInstanceKey: ctx.vaultInstanceKey,
      vaultEpoch: ctx.vaultEpoch,
    });
    return token;
  }

  revokeBlobProbeToken(token: string): void {
    this.blobProbeTokens.delete(token);
  }

  private hasValidBlobProbeToken(
    token: string | undefined,
    sha256: string,
    ctx: Pick<VaultContext, "vaultInstanceKey" | "vaultEpoch">,
  ): boolean {
    if (!token) {
      return false;
    }
    const grant = this.blobProbeTokens.get(token);
    if (!grant) {
      return false;
    }
    return (
      grant.sha256 === sha256 &&
      grant.vaultInstanceKey === ctx.vaultInstanceKey &&
      grant.vaultEpoch === ctx.vaultEpoch
    );
  }

  private validateCandidateVaultBoundaries(
    rawVaultDir: string,
    resolvedVault: string,
    options?: {
      credentialsDir?: string;
      forbiddenDirs?: readonly string[];
      validateVaultDir?: (canonicalVaultDir: string) => void;
      cacheDir?: string;
    },
  ): void {
    const appCacheRoot = resolveBowerCacheRoot({
      cacheRootOverride: this.options.cacheRootOverride,
    });
    assertCacheOutsideVault(rawVaultDir, appCacheRoot);
    if (this.activeContext && !this.activeContext.closed) {
      assertCacheOutsideVault(rawVaultDir, this.activeContext.cacheDir);
    }
    const credentialsDir = options?.credentialsDir ?? this.options.credentialsDir;
    if (credentialsDir) {
      assertCredentialsOutsideVault(rawVaultDir, credentialsDir);
    }
    for (const dir of this.forbiddenDirs) {
      assertDirectoriesDisjoint(rawVaultDir, dir, "Protected application directory");
    }
    for (const dir of options?.forbiddenDirs ?? []) {
      assertDirectoriesDisjoint(rawVaultDir, dir, "Protected application directory");
    }
    this.options.validateVaultDir?.(resolvedVault);
    options?.validateVaultDir?.(resolvedVault);
    if (options?.cacheDir) {
      assertCacheOutsideVault(rawVaultDir, options.cacheDir);
    }
  }

  onVaultEvent(listener: (event: VaultEvent) => void): () => void {
    this.vaultEventListeners.add(listener);
    return () => {
      this.vaultEventListeners.delete(listener);
    };
  }

  private notifyVaultEventListeners(event: VaultEvent): void {
    for (const listener of this.vaultEventListeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber exceptions from authoritative storage commits.
      }
    }
  }

  private emitVaultEvent(ctx: VaultContext, event: VaultEvent): void {
    if (ctx.closed || this.activeContext !== ctx) {
      return;
    }
    this.notifyVaultEventListeners(event);
  }

  private createEventBase(ctx: VaultContext): {
    vaultInstanceKey: string;
    vaultEpoch: number;
    ts: string;
  } {
    return {
      vaultInstanceKey: ctx.vaultInstanceKey,
      vaultEpoch: ctx.vaultEpoch,
      ts: new Date().toISOString(),
    };
  }

  private clearMediaCaches(): void {
    this.thumbLru.clear();
    this.blobLru.clear();
    this.blobProbeTokens.clear();
  }

  private invalidateMediaCachesForSha(
    vaultInstanceKey: string,
    sha256: string,
    vaultEpoch?: number,
  ): void {
    this.thumbLru.deleteBySha(vaultInstanceKey, sha256, vaultEpoch);
    if (vaultEpoch !== undefined) {
      this.blobLru.delete(`${vaultInstanceKey}:${vaultEpoch}:${sha256}`);
      return;
    }
    const prefix = `${vaultInstanceKey}:`;
    const suffix = `:${sha256}`;
    for (const key of this.blobLru.keys()) {
      if (key.startsWith(prefix) && key.endsWith(suffix)) {
        this.blobLru.delete(key);
      }
    }
  }

  private refreshOwnedBlobShas(ctx: VaultContext): void {
    const nextShas = ctx.indexManager.listOwnedBlobShas();
    ctx.ownedBlobShas.clear();
    for (const sha of nextShas) {
      ctx.ownedBlobShas.add(sha);
    }
  }

  private assertMediaContextActive(
    ctx: VaultContext,
    capturedEpoch: number,
    capturedInstanceKey: string,
    safeSha: string,
    probeToken?: string,
  ): void {
    const owned = ctx.ownedBlobShas.has(safeSha);
    const probeAuthorized =
      !owned &&
      this.hasValidBlobProbeToken(probeToken, safeSha, {
        vaultInstanceKey: capturedInstanceKey,
        vaultEpoch: capturedEpoch,
      });
    if (
      this.activeContext !== ctx ||
      ctx.closed ||
      ctx.vaultEpoch !== capturedEpoch ||
      ctx.vaultInstanceKey !== capturedInstanceKey ||
      (!owned && !probeAuthorized)
    ) {
      throw new BowerError(
        "BLOB_NOT_FOUND",
        `Media resource unavailable in active Vault session: ${safeSha}`,
        { sha256: safeSha },
      );
    }
  }

  private warmThumbLruFromGeneration(
    ctx: VaultContext,
    sha256: string,
    result: ThumbGenerationResult,
  ): void {
    if (!result.entries || ctx.closed || this.activeContext !== ctx) {
      return;
    }
    for (const entry of result.entries) {
      this.thumbLru.set({
        vaultInstanceKey: ctx.vaultInstanceKey,
        vaultEpoch: ctx.vaultEpoch,
        sha256,
        size: entry.size,
        thumbAbsPath: entry.thumbPath,
        sizeBytes: entry.sizeBytes,
        mtimeMs: entry.mtimeMs,
        etag: buildThumbEtag(ctx.vaultInstanceKey, ctx.vaultEpoch, sha256, entry.size),
      });
    }
  }

  private setContextDirtyState(ctx: VaultContext, dirty: boolean): void {
    ctx.needsReconcile = dirty;
    if (ctx.indexDirtyPersisted === dirty) {
      return;
    }
    try {
      ctx.indexManager.setIndexDirty(dirty);
      ctx.indexDirtyPersisted = dirty;
    } catch {
      // Never let dirty-marker persistence mask an active fault or closed handle.
    }
  }

  private requireActiveContext(): VaultContext {
    const ctx = this.activeContext;
    if (!ctx || ctx.closed) {
      throw new BowerError("VAULT_NOT_OPEN", "No Vault is currently open");
    }
    return ctx;
  }

  private assertSessionMatches(ctx: VaultContext, session: VaultSessionRef): void {
    if (
      session.vaultInstanceKey !== ctx.vaultInstanceKey ||
      session.vaultEpoch !== ctx.vaultEpoch
    ) {
      throw new BowerError(
        "VAULT_TARGET_MISMATCH",
        "Operation session does not match the active Vault session",
        {
          expectedVaultInstanceKey: ctx.vaultInstanceKey,
          expectedVaultEpoch: ctx.vaultEpoch,
          actualVaultInstanceKey: session.vaultInstanceKey,
          actualVaultEpoch: session.vaultEpoch,
        },
      );
    }
  }

  private async runWithContextLock<T>(work: (ctx: VaultContext) => Promise<T> | T): Promise<T> {
    const ctx = this.requireActiveContext();
    return ctx.mutex.runExclusive(
      async () => {
        if (ctx.closed || this.activeContext !== ctx) {
          throw new BowerError(
            "VAULT_NOT_OPEN",
            "Vault was closed or switched before operation ran",
          );
        }
        return work(ctx);
      },
      {
        onWait: () => {
          this.options.testHooks?.onContextLockWait?.({ vaultDir: ctx.vaultDir });
        },
      },
    );
  }

  /**
   * [B4] Runs a mutating operation under the context mutex and reconciles any dirty pre-write
   * state (`ctx.needsReconcile`) BEFORE executing the mutation.
   */
  private async runWriteWithContextLock<T>(
    work: (ctx: VaultContext) => Promise<T> | T,
  ): Promise<T> {
    return this.runWithContextLock(async (ctx) => {
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }
      return work(ctx);
    });
  }

  private async readAllClipReceiptsFromSsot(vaultDir: string): Promise<ClipReceipt[]> {
    const receiptsDir = resolveSafeSubdir(vaultDir, ["inspirations", "clip-receipts"]);
    if (!fs.existsSync(receiptsDir)) {
      return [];
    }
    const entries = await fsp.readdir(receiptsDir, { withFileTypes: true });
    const receipts: ClipReceipt[] = [];
    const seenIds = new Set<string>();
    for (const entry of entries) {
      if (!entry.name.endsWith(".json")) {
        continue;
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) {
        continue;
      }
      const absPath = assertSafeDirectChildEntry(
        vaultDir,
        ["inspirations", "clip-receipts"],
        entry.name,
      );
      const parsed = ClipReceiptSchema.parse(await readJsonFile(absPath));
      const expectedId = entry.name.slice(0, -".json".length);
      if (parsed.clientClipId !== expectedId) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Clip receipt filename mismatch: ${entry.name} has clientClipId "${parsed.clientClipId}"`,
          { file: entry.name, expectedId, actualId: parsed.clientClipId },
        );
      }
      const dedupKey =
        process.platform === "win32" ? parsed.clientClipId.toLowerCase() : parsed.clientClipId;
      if (seenIds.has(dedupKey)) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Duplicate clientClipId receipt detected: "${parsed.clientClipId}"`,
          { file: entry.name, clientClipId: parsed.clientClipId },
        );
      }
      seenIds.add(dedupKey);
      receipts.push(parsed);
    }
    return receipts;
  }

  private async writeClipReceiptOnDir(
    vaultDir: string,
    receipt: ClipReceipt,
    options?: { onBeforeAtomicWrite?: () => void; beforeRenameAttempt?: () => void },
  ): Promise<string> {
    const receiptPath = assertSafeDirectChildEntry(
      vaultDir,
      ["inspirations", "clip-receipts"],
      `${receipt.clientClipId}.json`,
    );
    await this.options.testHooks?.beforeClipReceiptWrite?.({
      vaultDir,
      clientClipId: receipt.clientClipId,
      inspirationId: receipt.inspirationId,
      sha256: receipt.contentSha256,
    });
    options?.onBeforeAtomicWrite?.();
    await writeJsonAtomic(receiptPath, receipt, {
      rootDir: vaultDir,
      beforeRenameAttempt: options?.beforeRenameAttempt,
    });
    return receiptPath;
  }

  private async writeClipReceiptOnContext(
    ctx: VaultContext,
    receipt: ClipReceipt,
    options?: { onBeforeAtomicWrite?: () => void; beforeRenameAttempt?: () => void },
  ): Promise<string> {
    const receiptPath = await this.writeClipReceiptOnDir(ctx.vaultDir, receipt, options);
    await ctx.indexManager.syncClipReceiptFile(receipt, receiptPath);
    return receiptPath;
  }

  private async inspectClipReceiptConsistency(vaultDir: string): Promise<ClipReceipt[]> {
    this.validateVaultLayoutPaths(vaultDir);
    const allInspirations = await this.readAllInspirationsFromSsot(vaultDir);
    const seenClipIds = new Map<string, InspirationMeta>();
    for (const meta of allInspirations) {
      if (!meta.clientClipId) {
        continue;
      }
      const existingClaim = seenClipIds.get(meta.clientClipId);
      if (existingClaim && existingClaim.id !== meta.id) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Multiple inspirations claim clientClipId "${meta.clientClipId}": "${existingClaim.id}" and "${meta.id}"`,
          {
            clientClipId: meta.clientClipId,
            existingId: existingClaim.id,
            conflictingId: meta.id,
          },
        );
      }
      seenClipIds.set(meta.clientClipId, meta);
    }

    const existingReceipts = await this.readAllClipReceiptsFromSsot(vaultDir);
    const receiptByClipId = new Map(existingReceipts.map((r) => [r.clientClipId, r]));
    const missingReceipts: ClipReceipt[] = [];

    for (const [clientClipId, meta] of seenClipIds.entries()) {
      const existingReceipt = receiptByClipId.get(clientClipId);
      if (existingReceipt) {
        if (
          existingReceipt.contentSha256 !== meta.blobSha256 ||
          existingReceipt.inspirationId !== meta.id
        ) {
          throw new BowerError(
            "VAULT_CONFLICT_DETECTED",
            `Clip receipt "${clientClipId}" conflicts with inspiration "${meta.id}"`,
            {
              clientClipId,
              receiptInspirationId: existingReceipt.inspirationId,
              metaInspirationId: meta.id,
              receiptSha256: existingReceipt.contentSha256,
              metaSha256: meta.blobSha256,
            },
          );
        }
        continue;
      }

      missingReceipts.push(
        ClipReceiptSchema.parse({
          schemaVersion: 1,
          clientClipId,
          contentSha256: meta.blobSha256,
          outcome: "created",
          inspirationId: meta.id,
          createdAt: meta.createdAt,
        }),
      );
    }

    return missingReceipts;
  }

  private inspectClipReceiptConsistencyFromSnapshot(
    snapshot: readonly ValidatedVaultEntity[],
  ): ClipReceipt[] {
    const seenClipIds = new Map<string, InspirationMeta>();
    const receiptByClipId = new Map<string, ClipReceipt>();

    for (const entry of snapshot) {
      if (entry.parsed.type === "inspiration") {
        const meta = entry.parsed.data;
        if (!meta.clientClipId) {
          continue;
        }
        const existingClaim = seenClipIds.get(meta.clientClipId);
        if (existingClaim && existingClaim.id !== meta.id) {
          throw new BowerError(
            "VAULT_CONFLICT_DETECTED",
            `Multiple inspirations claim clientClipId "${meta.clientClipId}": "${existingClaim.id}" and "${meta.id}"`,
            {
              clientClipId: meta.clientClipId,
              existingId: existingClaim.id,
              conflictingId: meta.id,
            },
          );
        }
        seenClipIds.set(meta.clientClipId, meta);
      } else if (entry.parsed.type === "clip_receipt") {
        receiptByClipId.set(entry.parsed.data.clientClipId, entry.parsed.data);
      }
    }

    const missingReceipts: ClipReceipt[] = [];
    for (const [clientClipId, meta] of seenClipIds.entries()) {
      const existingReceipt = receiptByClipId.get(clientClipId);
      if (existingReceipt) {
        if (
          existingReceipt.contentSha256 !== meta.blobSha256 ||
          existingReceipt.inspirationId !== meta.id
        ) {
          throw new BowerError(
            "VAULT_CONFLICT_DETECTED",
            `Clip receipt "${clientClipId}" conflicts with inspiration "${meta.id}"`,
            {
              clientClipId,
              receiptInspirationId: existingReceipt.inspirationId,
              metaInspirationId: meta.id,
              receiptSha256: existingReceipt.contentSha256,
              metaSha256: meta.blobSha256,
            },
          );
        }
        continue;
      }

      missingReceipts.push(
        ClipReceiptSchema.parse({
          schemaVersion: 1,
          clientClipId,
          contentSha256: meta.blobSha256,
          outcome: "created",
          inspirationId: meta.id,
          createdAt: meta.createdAt,
        }),
      );
    }

    return missingReceipts;
  }

  private async buildRepairedReceiptEntities(
    vaultDir: string,
    missingReceipts: readonly ClipReceipt[],
  ): Promise<ValidatedVaultEntity[]> {
    const entities: ValidatedVaultEntity[] = [];
    for (const receipt of missingReceipts) {
      const absPath = assertSafeDirectChildEntry(
        vaultDir,
        ["inspirations", "clip-receipts"],
        `${receipt.clientClipId}.json`,
      );
      const stat = await fsp.stat(absPath);
      const relPath = path.relative(vaultDir, absPath).split(path.sep).join("/");
      entities.push({
        item: {
          relPath,
          absPath,
          entityType: "clip_receipt",
          entityId: receipt.clientClipId,
          mtimeMs: stat.mtimeMs,
          sizeBytes: stat.size,
        },
        parsed: {
          type: "clip_receipt",
          data: receipt,
        },
      });
    }
    return entities;
  }

  private async tryRepairMissingClipReceiptsOnDisk(
    vaultDir: string,
    missingReceipts: readonly ClipReceipt[],
  ): Promise<boolean> {
    if (missingReceipts.length === 0) {
      return false;
    }
    for (const receipt of missingReceipts) {
      try {
        await this.writeClipReceiptOnDir(vaultDir, receipt);
      } catch (err) {
        if (BowerError.isBowerError(err) && err.code === "VAULT_CONFLICT_DETECTED") {
          throw err;
        }
        return true;
      }
    }
    return false;
  }

  /**
   * [B4] Reconciles authoritative Vault state after an interrupted multi-step write:
   * - Detects conflicting `clientClipId` claims without overwriting originals
   * - Backfills missing `clip-receipts/<clientClipId>.json` from SSOT `meta`
   * - Rebuilds SQLite index from SSOT
   * Emits a single `vault:reconciled` event on success; leaves `needsReconcile = true`
   * and throws `VAULT_RECOVERY_REQUIRED` (or `VAULT_CONFLICT_DETECTED`) on failure.
   */
  private async reconcileAuthoritativeState(ctx: VaultContext): Promise<void> {
    let backfilledReceipts = 0;
    try {
      this.validateVaultLayoutPaths(ctx.vaultDir);
      const manifestPath = assertCanonicalPathInside(
        ctx.vaultDir,
        assertNoSymlinkAlongSegments(ctx.vaultDir, ["vault.json"]),
      );
      if (fs.existsSync(manifestPath)) {
        ctx.manifest = VaultManifestSchema.parse(await readJsonFile(manifestPath));
      }

      const missingReceipts = await this.inspectClipReceiptConsistency(ctx.vaultDir);
      for (const backfilled of missingReceipts) {
        await this.writeClipReceiptOnContext(ctx, backfilled);
        backfilledReceipts += 1;
      }

      const { counts } = await ctx.indexManager.rebuildFromVault();
      const missingComponents = ctx.indexManager
        .listComponents()
        .filter((item) => !item.instanceUid?.trim());
      for (const item of missingComponents) {
        const existingComponent = await this.getComponentOnContext(ctx, item.slug);
        if (existingComponent) {
          await this.backfillComponentInstanceUidLocked(ctx, existingComponent, item.slug, {
            emitEvent: false,
            manageDirtyState: false,
            skipOnReadOnlyDiskWrite: true,
          });
        }
      }
      this.refreshOwnedBlobShas(ctx);
      this.clearMediaCaches();
      this.setContextDirtyState(ctx, false);
      this.emitVaultEvent(ctx, {
        type: "vault:reconciled",
        ...this.createEventBase(ctx),
        entity: "vault",
        action: "reconciled",
        backfilledReceipts,
        counts,
        scopeCounts: ctx.indexManager.getScopeCounts(),
        requiresFullRefresh: true,
      });
    } catch (err) {
      this.setContextDirtyState(ctx, true);
      if (BowerError.isBowerError(err) && err.code === "VAULT_CONFLICT_DETECTED") {
        throw err;
      }
      throw new BowerError(
        "VAULT_RECOVERY_REQUIRED",
        `Vault pre-write reconciliation failed: ${err instanceof Error ? err.message : String(err)}`,
        {
          causeCode: BowerError.isBowerError(err) ? err.code : "INTERNAL_ERROR",
          cause: err instanceof Error ? err.message : String(err),
        },
      );
    }
  }

  private buildStatus(ctx: VaultContext | null): VaultStatus {
    if (!ctx || ctx.closed) {
      return {
        isOpen: false,
        vaultDir: null,
        cacheDir: null,
        indexDbPath: null,
        manifest: null,
        counts: { inspirations: 0, boards: 0, tastes: 0, components: 0 },
        scopeCounts: { all: 0, inbox: 0, personalTotal: 0, personalEvidence: 0, byBoard: {} },
        lastReconciledAt: null,
        vaultInstanceKey: "",
        vaultEpoch: 0,
        demoClearGeneration: 0,
      };
    }

    return this.buildCommittedStatus({
      ctx,
      counts: ctx.indexManager.getCounts(),
      scopeCounts: ctx.indexManager.getScopeCounts(),
      lastReconciledAt: ctx.indexManager.getLastReconciledAt(),
    });
  }

  private buildCommittedStatus(params: {
    ctx: VaultContext;
    counts: VaultStatus["counts"];
    scopeCounts?: InspirationScopeCounts;
    lastReconciledAt: string | null;
  }): VaultStatus {
    let scopeCounts = params.scopeCounts;
    if (!scopeCounts) {
      try {
        scopeCounts = params.ctx.indexManager.getScopeCounts();
      } catch {
        scopeCounts = undefined;
      }
    }
    return {
      isOpen: true,
      vaultDir: params.ctx.vaultDir,
      ...(params.ctx.createdThisSession ? { createdThisSession: true } : {}),
      cacheDir: params.ctx.cacheDir,
      indexDbPath: params.ctx.indexManager.dbPath,
      manifest: params.ctx.manifest,
      counts: params.counts,
      ...(scopeCounts ? { scopeCounts } : {}),
      lastReconciledAt: params.lastReconciledAt,
      vaultInstanceKey: params.ctx.vaultInstanceKey,
      vaultEpoch: params.ctx.vaultEpoch,
      demoClearGeneration: params.ctx.demoOpGen,
    };
  }

  private validateVaultLayoutPaths(resolvedVault: string): void {
    assertOptionalRealDirectory(resolvedVault);
    assertOptionalRegularFile(resolvedVault, ["vault.json"]);
    const requiredDirs: ReadonlyArray<readonly string[]> = [
      ["inspirations"],
      ["inspirations", "blobs"],
      ["inspirations", "meta"],
      ["inspirations", "clip-receipts"],
      ["boards"],
      ["tastes"],
      ["components"],
    ];
    for (const segments of requiredDirs) {
      assertOptionalRealDirectory(resolvedVault, segments);
    }
  }

  private async ensureVaultDirectories(resolvedVault: string): Promise<void> {
    await fsp.mkdir(resolvedVault, { recursive: true });
    await Promise.all([
      fsp.mkdir(path.join(resolvedVault, "inspirations", "blobs"), { recursive: true }),
      fsp.mkdir(path.join(resolvedVault, "inspirations", "meta"), { recursive: true }),
      fsp.mkdir(path.join(resolvedVault, "inspirations", "clip-receipts"), { recursive: true }),
      fsp.mkdir(path.join(resolvedVault, "boards"), { recursive: true }),
      fsp.mkdir(path.join(resolvedVault, "tastes"), { recursive: true }),
      fsp.mkdir(path.join(resolvedVault, "components"), { recursive: true }),
    ]);
  }

  private async readAllInspirationsFromSsot(vaultDir: string): Promise<InspirationMeta[]> {
    const metaDir = resolveSafeSubdir(vaultDir, ["inspirations", "meta"]);
    if (!fs.existsSync(metaDir)) {
      return [];
    }
    const entries = await fsp.readdir(metaDir, { withFileTypes: true });
    const items: InspirationMeta[] = [];
    const seenIds = new Set<string>();
    for (const entry of entries) {
      if (!entry.name.endsWith(".json")) {
        continue;
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) {
        continue;
      }
      const absPath = assertSafeDirectChildEntry(vaultDir, ["inspirations", "meta"], entry.name);
      const parsed = InspirationMetaSchema.parse(await readJsonFile(absPath));
      const expectedId = entry.name.slice(0, -".json".length);
      if (parsed.id !== expectedId) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Inspiration metadata filename mismatch (possible sync conflict copy): ${entry.name} has id "${parsed.id}"`,
          { file: entry.name, expectedId, actualId: parsed.id },
        );
      }
      const dedupKey = process.platform === "win32" ? parsed.id.toLowerCase() : parsed.id;
      if (seenIds.has(dedupKey)) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Duplicate inspiration ID detected during scan: "${parsed.id}"`,
          { file: entry.name, id: parsed.id },
        );
      }
      seenIds.add(dedupKey);
      items.push(parsed);
    }
    return items;
  }

  private async readAllBoardsFromSsot(vaultDir: string): Promise<BoardEntity[]> {
    const boardsDir = resolveSafeSubdir(vaultDir, ["boards"]);
    if (!fs.existsSync(boardsDir)) {
      return [];
    }
    const entries = await fsp.readdir(boardsDir, { withFileTypes: true });
    const boards: BoardEntity[] = [];
    const seenSlugs = new Set<string>();
    for (const entry of entries) {
      if (!entry.name.endsWith(".json")) {
        continue;
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) {
        continue;
      }
      const absPath = assertSafeDirectChildEntry(vaultDir, "boards", entry.name);
      const rawBoard = BoardEntitySchema.parse(await readJsonFile(absPath));
      const parsed = { ...rawBoard, parentId: rawBoard.parentId ?? null };
      const expectedSlug = entry.name.slice(0, -".json".length);
      if (parsed.slug !== expectedSlug) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Board metadata filename mismatch (possible sync conflict copy): ${entry.name} has slug "${parsed.slug}"`,
          { file: entry.name, expectedSlug, actualSlug: parsed.slug },
        );
      }
      const dedupKey = process.platform === "win32" ? parsed.slug.toLowerCase() : parsed.slug;
      if (seenSlugs.has(dedupKey)) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Duplicate board slug detected during scan: "${parsed.slug}"`,
          { file: entry.name, slug: parsed.slug },
        );
      }
      seenSlugs.add(dedupKey);
      boards.push(parsed);
    }
    return boards;
  }

  private async readAllTastesFromSsot(vaultDir: string): Promise<TasteManifest[]> {
    const tastesDir = resolveSafeSubdir(vaultDir, ["tastes"]);
    if (!fs.existsSync(tastesDir)) {
      return [];
    }
    const entries = await fsp.readdir(tastesDir, { withFileTypes: true });
    const tastes: TasteManifest[] = [];
    const seenSlugs = new Set<string>();
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) {
        continue;
      }
      const tasteDir = assertSafeDirectChildEntry(vaultDir, "tastes", entry.name);
      const manifestPath = assertNoSymlinkAlongSegments(tasteDir, ["manifest.json"]);
      if (!fs.existsSync(manifestPath)) {
        continue;
      }
      const parsed = TasteManifestSchema.parse(await readJsonFile(manifestPath));
      if (parsed.slug !== entry.name) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Taste manifest directory mismatch: ${entry.name} has slug "${parsed.slug}"`,
          { dir: entry.name, expectedSlug: entry.name, actualSlug: parsed.slug },
        );
      }
      const dedupKey = process.platform === "win32" ? parsed.slug.toLowerCase() : parsed.slug;
      if (seenSlugs.has(dedupKey)) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Duplicate taste slug detected during scan: "${parsed.slug}"`,
          { dir: entry.name, slug: parsed.slug },
        );
      }
      seenSlugs.add(dedupKey);
      tastes.push(parsed);
    }
    return tastes;
  }

  private async readAllComponentsFromSsot(vaultDir: string): Promise<ComponentMeta[]> {
    const compRoot = resolveSafeSubdir(vaultDir, ["components"]);
    if (!fs.existsSync(compRoot)) {
      return [];
    }
    const entries = await fsp.readdir(compRoot, { withFileTypes: true });
    const components: ComponentMeta[] = [];
    const seenSlugs = new Set<string>();
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) {
        continue;
      }
      const compDir = assertSafeDirectChildEntry(vaultDir, "components", entry.name);
      const metaPath = assertNoSymlinkAlongSegments(compDir, ["meta.json"]);
      if (!fs.existsSync(metaPath)) {
        continue;
      }
      const parsed = ComponentMetaSchema.parse(await readJsonFile(metaPath));
      if (parsed.slug !== entry.name) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Component meta directory mismatch: ${entry.name} has slug "${parsed.slug}"`,
          { dir: entry.name, expectedSlug: entry.name, actualSlug: parsed.slug },
        );
      }
      const dedupKey = process.platform === "win32" ? parsed.slug.toLowerCase() : parsed.slug;
      if (seenSlugs.has(dedupKey)) {
        throw new BowerError(
          "VAULT_CONFLICT_DETECTED",
          `Duplicate component slug detected during scan: "${parsed.slug}"`,
          { dir: entry.name, slug: parsed.slug },
        );
      }
      seenSlugs.add(dedupKey);
      components.push(parsed);
    }
    return components;
  }

  private async writeStarterDemoAssetsOnContext(
    ctx: VaultContext,
    demoImages?: StarterDemoImagesMap,
  ): Promise<{
    restoredBoardSlugs: string[];
    restoredInspirationIds: string[];
    restoredTasteSlugs: string[];
    restoredComponentSlugs: string[];
  }> {
    const now = new Date().toISOString();
    const imageMap = await generateDefaultStarterDemoImages(demoImages);

    const board = getStarterDemoBoardSeed(now);
    await this.options.testHooks?.beforeStarterDemoWrite?.({
      vaultDir: ctx.vaultDir,
      target: "board",
      id: board.slug,
    });
    const boardPath = assertSafeDirectChildEntry(ctx.vaultDir, "boards", `${board.slug}.json`);
    await writeJsonAtomic(boardPath, board, { rootDir: ctx.vaultDir });
    await ctx.indexManager.syncBoardFile(board, boardPath);

    const collectedPalette: string[] = [];
    const restoredInspirationIds: string[] = [];

    for (const spec of STARTER_DEMO_INSPIRATION_SPECS) {
      const bytes = imageMap[spec.id];
      const stored = await ctx.casStore.putBlob(bytes);
      const thumb = await inspectAndGenerateThumb({
        source: bytes,
        sha256: stored.sha256,
        vaultDir: ctx.vaultDir,
        cacheDir: ctx.cacheDir,
        extraSizes: [96, 240],
      });
      if (thumb.paletteOklch[0]) {
        collectedPalette.push(thumb.paletteOklch[0]);
      }

      const meta = InspirationMetaSchema.parse({
        id: spec.id,
        instanceUid: crypto.randomUUID(),
        blobSha256: stored.sha256,
        mimeType: stored.mimeType,
        ext: stored.ext,
        sizeBytes: stored.sizeBytes,
        width: thumb.width,
        height: thumb.height,
        title: spec.title,
        notes: spec.notes,
        captureSource: "demo",
        boardSlugs: [board.slug],
        tags: spec.tags,
        dimensions: spec.dimensions,
        paletteOklch: thumb.paletteOklch,
        isDemo: true,
        status: "active",
        trashedAt: null,
        createdAt: now,
        updatedAt: now,
      });

      const metaPath = assertSafeDirectChildEntry(
        ctx.vaultDir,
        ["inspirations", "meta"],
        `${meta.id}.json`,
      );
      await this.options.testHooks?.beforeStarterDemoWrite?.({
        vaultDir: ctx.vaultDir,
        target: "inspiration",
        id: meta.id,
      });
      await writeJsonAtomic(metaPath, meta, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncInspirationFile(meta, metaPath);
      ctx.ownedBlobShas.add(meta.blobSha256);
      this.warmThumbLruFromGeneration(ctx, stored.sha256, thumb);
      restoredInspirationIds.push(meta.id);
    }

    const tasteSeed = getStarterDemoTasteSeed(
      now,
      collectedPalette,
      renderTasteDesignMd,
      crypto.randomUUID(),
    );
    await this.options.testHooks?.beforeStarterDemoWrite?.({
      vaultDir: ctx.vaultDir,
      target: "taste",
      id: tasteSeed.manifest.slug,
    });
    const tasteDir = assertSafeDirectChildEntry(ctx.vaultDir, "tastes", tasteSeed.manifest.slug);
    const manifestPath = assertNoSymlinkAlongSegments(tasteDir, ["manifest.json"]);
    const tokensPath = assertNoSymlinkAlongSegments(tasteDir, ["tokens.json"]);
    const designMdPath = assertNoSymlinkAlongSegments(tasteDir, ["DESIGN.md"]);
    await writeJsonAtomic(manifestPath, tasteSeed.manifest, { rootDir: ctx.vaultDir });
    await writeJsonAtomic(tokensPath, tasteSeed.tokens, { rootDir: ctx.vaultDir });
    await writeFileAtomic(designMdPath, tasteSeed.designMd, { rootDir: ctx.vaultDir });
    await ctx.indexManager.syncTasteFile(tasteSeed.manifest, manifestPath);

    const restoredComponentSlugs: string[] = [];
    for (const compSeed of getStarterDemoComponentSeeds()) {
      const compMeta = buildDemoComponentMeta(compSeed, now);
      await this.options.testHooks?.beforeStarterDemoWrite?.({
        vaultDir: ctx.vaultDir,
        target: "component",
        id: compMeta.slug,
      });
      const compDir = assertSafeDirectChildEntry(ctx.vaultDir, "components", compMeta.slug);
      const compMetaPath = assertNoSymlinkAlongSegments(compDir, ["meta.json"]);
      const compCodePath = assertNoSymlinkAlongSegments(compDir, ["Component.tsx"]);
      const code = ensureEndsWithNewline(compSeed.code);
      await writeJsonAtomic(compMetaPath, compMeta, { rootDir: ctx.vaultDir });
      await writeFileAtomic(compCodePath, code, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncComponentFile(compMeta, compMetaPath);
      restoredComponentSlugs.push(compMeta.slug);
    }

    return {
      restoredBoardSlugs: [board.slug],
      restoredInspirationIds,
      restoredTasteSlugs: [tasteSeed.manifest.slug],
      restoredComponentSlugs,
    };
  }

  private async persistVaultManifestOnContext(
    ctx: VaultContext,
    nextManifest: VaultManifest,
  ): Promise<VaultManifest> {
    const validated = VaultManifestSchema.parse(nextManifest);
    const manifestPath = assertCanonicalPathInside(
      ctx.vaultDir,
      assertNoSymlinkAlongSegments(ctx.vaultDir, ["vault.json"]),
    );
    await writeJsonAtomic(manifestPath, validated, { rootDir: ctx.vaultDir });
    ctx.manifest = validated;
    return validated;
  }

  private async collectOccupiedDemoSeedTargets(ctx: VaultContext): Promise<string[]> {
    const occupied: string[] = [];
    const existingBoard = await this.getBoardOnContext(ctx, STARTER_DEMO_BOARD_SLUG);
    if (existingBoard && existingBoard.isDemo !== true) {
      occupied.push(`board:${STARTER_DEMO_BOARD_SLUG}`);
    }
    const existingTaste = await this.getTasteOnContext(ctx, STARTER_DEMO_TASTE_SLUG);
    if (existingTaste && existingTaste.manifest.isDemo !== true) {
      occupied.push(`taste:${STARTER_DEMO_TASTE_SLUG}`);
    }
    for (const id of STARTER_DEMO_INSPIRATION_IDS) {
      const existingInsp = await this.getInspirationOnContext(ctx, id);
      if (existingInsp && existingInsp.isDemo !== true) {
        occupied.push(`inspiration:${id}`);
      }
    }
    for (const slug of STARTER_DEMO_COMPONENT_SLUGS) {
      const existingComp = await this.getComponentOnContext(ctx, slug);
      if (existingComp && existingComp.meta.isDemo !== true) {
        occupied.push(`component:${slug}`);
      }
    }
    return occupied;
  }

  /**
   * [T-B1] Silently creates the default personal Taste (`my-taste` / 「我的审美」)
   * inside the same write lock on the first personal (non-demo) image import if no
   * non-demo Taste exists yet.
   */
  private async maybeAutoCreatePersonalTasteOnContext(
    ctx: VaultContext,
    meta: InspirationMeta,
  ): Promise<TasteDetail | undefined> {
    if (meta.isDemo === true) {
      return undefined;
    }
    if (ctx.indexManager.hasNonDemoTaste()) {
      return undefined;
    }
    const existingDefault = await this.getTasteOnContext(ctx, DEFAULT_PERSONAL_TASTE_SLUG);
    if (existingDefault) {
      return undefined;
    }

    const now = new Date().toISOString();
    const derived = deriveTasteTokens({
      paletteOklch: meta.paletteOklch,
      spacingScale: "balanced",
      radiusScale: "restrained",
      elevationScale: "glass",
      neutralWarmth: "neutral",
    });

    const manifest = TasteManifestSchema.parse({
      slug: DEFAULT_PERSONAL_TASTE_SLUG,
      instanceUid: crypto.randomUUID(),
      name: DEFAULT_PERSONAL_TASTE_NAME,
      summary: "基于首张个人灵感自动生成的默认审美基线。",
      sourceInspirationIds: [meta.id],
      tags: [...meta.tags.slice(0, 6)],
      isDemo: false,
      version: 1,
      createdAt: now,
      updatedAt: now,
    });

    const designMd = renderTasteDesignMd(manifest, derived.tokens);
    const tasteDir = assertSafeDirectChildEntry(ctx.vaultDir, "tastes", manifest.slug);
    const manifestPath = assertNoSymlinkAlongSegments(tasteDir, ["manifest.json"]);
    const tokensPath = assertNoSymlinkAlongSegments(tasteDir, ["tokens.json"]);
    const designMdPath = assertNoSymlinkAlongSegments(tasteDir, ["DESIGN.md"]);

    try {
      await this.options.testHooks?.beforeAutoTasteWrite?.({
        vaultDir: ctx.vaultDir,
        slug: manifest.slug,
        file: "tokens.json",
      });
      await writeJsonAtomic(tokensPath, derived.tokens, { rootDir: ctx.vaultDir });
      await this.options.testHooks?.beforeAutoTasteWrite?.({
        vaultDir: ctx.vaultDir,
        slug: manifest.slug,
        file: "DESIGN.md",
      });
      await writeFileAtomic(designMdPath, designMd, { rootDir: ctx.vaultDir });
      await this.options.testHooks?.beforeAutoTasteWrite?.({
        vaultDir: ctx.vaultDir,
        slug: manifest.slug,
        file: "manifest.json",
      });
      await writeJsonAtomic(manifestPath, manifest, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncTasteFile(manifest, manifestPath);
    } catch (err) {
      await removeFileIfExists(manifestPath).catch(() => undefined);
      await removeFileIfExists(tokensPath).catch(() => undefined);
      await removeFileIfExists(designMdPath).catch(() => undefined);
      try {
        ctx.indexManager.removeTaste(manifest.slug);
      } catch {
        // Best-effort removal of an unpublished taste row.
      }
      throw err;
    }

    return {
      manifest,
      tokens: derived.tokens,
      designMd,
    };
  }

  private async maybeAutoCreatePersonalTasteBestEffort(
    ctx: VaultContext,
    meta: InspirationMeta,
  ): Promise<{ taste?: TasteDetail; failed: boolean }> {
    try {
      const taste = await this.maybeAutoCreatePersonalTasteOnContext(ctx, meta);
      return taste ? { taste, failed: false } : { failed: false };
    } catch {
      return { failed: true };
    }
  }

  /**
   * Two-phase vault opener: validates layout, boundaries, manifest, and SSOT snapshot
   * before mutating filesystem or draining previous context, and for shared cache
   * switches keeps previous context/connection intact until candidate COMMIT succeeds.
   */
  async open(vaultDir: string, openOptions?: OpenVaultOptions): Promise<VaultStatus> {
    if (this.closingCount > 0) {
      throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
    }
    return this.lifecycleMutex.runExclusive(async () => {
      if (this.closingCount > 0) {
        throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
      }
      const resolvedVault = resolveCanonicalPath(vaultDir);
      const credentialsDir = openOptions?.credentialsDir ?? this.options.credentialsDir;

      // [STD-B1] Enforce ALL directory boundary and symlink checks BEFORE any mkdir,
      // manifest write, cache write, or active-context mutation.
      this.validateCandidateVaultBoundaries(vaultDir, resolvedVault, {
        credentialsDir,
        forbiddenDirs: openOptions?.forbiddenDirs,
        validateVaultDir: openOptions?.validateVaultDir,
      });

      // [S1b] Validate every planned layout path BEFORE any mkdir or file write.
      this.validateVaultLayoutPaths(resolvedVault);

      const createIfMissing = openOptions?.createIfMissing ?? true;
      const manifestPath = assertCanonicalPathInside(
        resolvedVault,
        assertNoSymlinkAlongSegments(resolvedVault, ["vault.json"]),
      );

      let manifest: VaultManifest;
      let shouldWriteNewManifest = false;

      if (fs.existsSync(manifestPath)) {
        let raw: unknown;
        try {
          raw = await readJsonFile(manifestPath);
        } catch (err) {
          throw new BowerError("VAULT_CORRUPT_MANIFEST", "Failed to parse vault.json", {
            cause: err instanceof Error ? err.message : String(err),
          });
        }
        const parsed = VaultManifestSchema.safeParse(raw);
        if (!parsed.success) {
          throw new BowerError("VAULT_CORRUPT_MANIFEST", "vault.json failed strict validation", {
            issues: parsed.error.issues,
          });
        }
        manifest = parsed.data;
      } else if (createIfMissing) {
        const now = new Date().toISOString();
        manifest = VaultManifestSchema.parse({
          schemaVersion: 1,
          vaultId: crypto.randomUUID(),
          name: openOptions?.name ?? (path.basename(resolvedVault) || "Bower Vault"),
          createdAt: now,
          updatedAt: now,
        });
        shouldWriteNewManifest = true;
      } else {
        throw new BowerError("VAULT_INVALID", `vault.json not found in ${resolvedVault}`, {
          vaultDir: resolvedVault,
        });
      }

      const cacheDir = resolveCanonicalPath(
        resolveVaultCacheDir(manifest.vaultId, {
          cacheRootOverride: this.options.cacheRootOverride,
        }),
      );
      this.validateCandidateVaultBoundaries(vaultDir, resolvedVault, {
        credentialsDir,
        forbiddenDirs: openOptions?.forbiddenDirs,
        validateVaultDir: openOptions?.validateVaultDir,
        cacheDir,
      });

      const canonicalBlobsRoot = resolveSafeSubdir(
        resolvedVault,
        ["inspirations", "blobs"],
        [cacheDir],
      );
      const canonicalThumbsRoot = resolveSafeThumbsRoot(resolvedVault, cacheDir);

      const vaultInstanceKey = computeVaultInstanceKey(manifest.vaultId, resolvedVault);
      const previousCtx = this.activeContext;
      const sharesCacheWithPrevious =
        previousCtx !== null &&
        !previousCtx.closed &&
        normalizePathForComparison(previousCtx.cacheDir) === normalizePathForComparison(cacheDir);

      if (sharesCacheWithPrevious) {
        const { status, switchedCtx } = await previousCtx.mutex.runExclusive(
          async () => {
            if (previousCtx.closed || this.activeContext !== previousCtx || this.closingCount > 0) {
              throw new BowerError(
                "VAULT_NOT_OPEN",
                this.closingCount > 0
                  ? "Vault is closing"
                  : "Previous vault closed before switch completed",
              );
            }
            this.validateCandidateVaultBoundaries(vaultDir, resolvedVault, {
              credentialsDir,
              forbiddenDirs: openOptions?.forbiddenDirs,
              validateVaultDir: openOptions?.validateVaultDir,
              cacheDir,
            });
            this.validateVaultLayoutPaths(resolvedVault);

            const isSameVaultDir =
              normalizePathForComparison(previousCtx.vaultDir) ===
              normalizePathForComparison(resolvedVault);
            const canUseIncrementalSwitch =
              isSameVaultDir &&
              !previousCtx.needsReconcile &&
              !previousCtx.indexManager.isIndexDirty() &&
              previousCtx.indexManager.didSchemaMatchOnOpen() &&
              previousCtx.indexManager.getStoredVaultInstanceKey() === vaultInstanceKey;

            if (canUseIncrementalSwitch) {
              const candidateCasStore = new CasStore(resolvedVault);
              const candidateIndex = new SqliteIndexManager(resolvedVault, cacheDir, {
                busyTimeoutMs: this.options.busyTimeoutMs,
              });

              let repairedNeedsReconcile = false;
              let plan: Awaited<ReturnType<SqliteIndexManager["prepareIncrementalReconcile"]>>;
              let extraUpserts: ValidatedVaultEntity[] = [];
              try {
                candidateIndex.open();
                plan = await candidateIndex.prepareIncrementalReconcile();
                if (
                  this.closingCount > 0 ||
                  previousCtx.closed ||
                  this.activeContext !== previousCtx
                ) {
                  throw new BowerError(
                    "VAULT_NOT_OPEN",
                    this.closingCount > 0
                      ? "Vault is closing"
                      : "Previous vault closed before switch completed",
                  );
                }
                await this.ensureVaultDirectories(resolvedVault);
                if (shouldWriteNewManifest) {
                  await writeJsonAtomic(manifestPath, manifest, { rootDir: resolvedVault });
                }
                repairedNeedsReconcile = await this.tryRepairMissingClipReceiptsOnDisk(
                  resolvedVault,
                  plan.missingReceipts,
                );
                if (plan.missingReceipts.length > 0 && !repairedNeedsReconcile) {
                  extraUpserts = await this.buildRepairedReceiptEntities(
                    resolvedVault,
                    plan.missingReceipts,
                  );
                }
              } catch (err) {
                try {
                  candidateIndex.close();
                } catch {
                  // Best-effort close on failed incremental switch candidate.
                }
                throw err;
              }

              if (
                this.closingCount > 0 ||
                previousCtx.closed ||
                this.activeContext !== previousCtx
              ) {
                try {
                  candidateIndex.close();
                } catch {
                  // Best-effort close on aborted candidate.
                }
                throw new BowerError(
                  "VAULT_NOT_OPEN",
                  this.closingCount > 0
                    ? "Vault is closing"
                    : "Previous vault closed before switch completed",
                );
              }

              let applyBeforeCommit: (() => void) | undefined;
              let legacyGuardUpdated = false;
              let reconciled: {
                updated: number;
                removed: number;
                reconciledAt: string;
                counts: VaultStatus["counts"];
                scopeCounts: InspirationScopeCounts;
                ownedBlobShas: Set<string>;
              };
              try {
                this.validateCandidateVaultBoundaries(vaultDir, resolvedVault, {
                  credentialsDir,
                  forbiddenDirs: openOptions?.forbiddenDirs,
                  validateVaultDir: openOptions?.validateVaultDir,
                  cacheDir,
                });
                this.validateVaultLayoutPaths(resolvedVault);

                applyBeforeCommit = openOptions?.onBeforeCommit?.(resolvedVault);
                if (!openOptions?.onBeforeCommit && openOptions?.onCommit) {
                  openOptions.onCommit(resolvedVault);
                  legacyGuardUpdated = true;
                }

                reconciled = candidateIndex.applyIncrementalReconcile(plan, {
                  extraUpserts,
                  vaultInstanceKey,
                  indexDirty: repairedNeedsReconcile,
                });
              } catch (err) {
                try {
                  candidateIndex.close();
                } catch {
                  // Best-effort close on failed switch candidate.
                }
                if (legacyGuardUpdated) {
                  try {
                    openOptions?.onCommit?.(previousCtx.vaultDir);
                  } catch {
                    // Best-effort restore of superseded vault guard after SQL failure.
                  }
                }
                throw BowerError.isBowerError(err)
                  ? err
                  : BowerError.fromUnknown(err, "INDEX_ERROR");
              }

              const candidateEpoch = this.vaultEpochCounter + 1;
              const candidateCtx: VaultContext = {
                createdThisSession: shouldWriteNewManifest,
                vaultDir: resolvedVault,
                cacheDir,
                canonicalBlobsRoot,
                canonicalThumbsRoot,
                manifest,
                vaultInstanceKey,
                vaultEpoch: candidateEpoch,
                demoOpGen: 0,
                needsReconcile: repairedNeedsReconcile,
                indexDirtyPersisted: repairedNeedsReconcile,
                casStore: candidateCasStore,
                indexManager: candidateIndex,
                ownedBlobShas: reconciled.ownedBlobShas,
                mutex: new AsyncMutex(),
                closed: false,
              };
              const prebuiltStatus = this.buildCommittedStatus({
                ctx: candidateCtx,
                counts: reconciled.counts,
                scopeCounts: reconciled.scopeCounts,
                lastReconciledAt: reconciled.reconciledAt,
              });

              this.vaultEpochCounter = candidateEpoch;
              previousCtx.closed = true;
              previousCtx.ownedBlobShas.clear();
              this.activeContext = candidateCtx;
              this.clearMediaCaches();
              if (typeof applyBeforeCommit === "function") {
                try {
                  applyBeforeCommit();
                } catch {
                  // Auxiliary post-commit guard update must not abort an already committed switch.
                }
              }
              try {
                previousCtx.indexManager.close();
              } catch {
                // Best-effort close of superseded index handle after atomic publish.
              }
              this.emitVaultEvent(candidateCtx, {
                type: "vault:switched",
                ...this.createEventBase(candidateCtx),
                vaultDir: candidateCtx.vaultDir,
                vaultId: candidateCtx.manifest.vaultId,
                demoClearGeneration: candidateCtx.demoOpGen,
              });
              return { status: prebuiltStatus, switchedCtx: candidateCtx };
            }

            let finalSnapshot = await SqliteIndexManager.readValidatedVaultSnapshot(resolvedVault);
            const verifiedMissing = this.inspectClipReceiptConsistencyFromSnapshot(finalSnapshot);
            if (this.closingCount > 0 || previousCtx.closed || this.activeContext !== previousCtx) {
              throw new BowerError(
                "VAULT_NOT_OPEN",
                this.closingCount > 0
                  ? "Vault is closing"
                  : "Previous vault closed before switch completed",
              );
            }

            await this.ensureVaultDirectories(resolvedVault);
            if (shouldWriteNewManifest) {
              await writeJsonAtomic(manifestPath, manifest, { rootDir: resolvedVault });
            }

            // [SPEC-R2-3] Complete ALL async SSOT receipt repairs BEFORE opening or replacing
            // the shared SQLite index or touching previousCtx.
            const repairedNeedsReconcile = await this.tryRepairMissingClipReceiptsOnDisk(
              resolvedVault,
              verifiedMissing,
            );
            if (verifiedMissing.length > 0 && !repairedNeedsReconcile) {
              const repairedEntities = await this.buildRepairedReceiptEntities(
                resolvedVault,
                verifiedMissing,
              );
              finalSnapshot = [...finalSnapshot, ...repairedEntities];
            }

            // 100% SYNCHRONOUS critical section (zero awaits inside): verify state -> replace shared SQLite -> commit -> emit single vault:switched.
            if (this.closingCount > 0 || previousCtx.closed || this.activeContext !== previousCtx) {
              throw new BowerError(
                "VAULT_NOT_OPEN",
                this.closingCount > 0
                  ? "Vault is closing"
                  : "Previous vault closed before switch completed",
              );
            }

            this.validateCandidateVaultBoundaries(vaultDir, resolvedVault, {
              credentialsDir,
              forbiddenDirs: openOptions?.forbiddenDirs,
              validateVaultDir: openOptions?.validateVaultDir,
              cacheDir,
            });
            this.validateVaultLayoutPaths(resolvedVault);

            const applyBeforeCommit = openOptions?.onBeforeCommit?.(resolvedVault);
            let legacyGuardUpdated = false;
            if (!openOptions?.onBeforeCommit && openOptions?.onCommit) {
              openOptions.onCommit(resolvedVault);
              legacyGuardUpdated = true;
            }

            const candidateCasStore = new CasStore(resolvedVault);
            const candidateIndex = new SqliteIndexManager(resolvedVault, cacheDir, {
              busyTimeoutMs: this.options.busyTimeoutMs,
            });

            let replaced: {
              rebuiltAt: string;
              counts: VaultStatus["counts"];
              scopeCounts: InspirationScopeCounts;
              ownedBlobShas: Set<string>;
            };
            try {
              candidateIndex.open();
              replaced = candidateIndex.replaceAllFromSnapshot(finalSnapshot, {
                vaultInstanceKey,
                indexDirty: repairedNeedsReconcile,
              });
            } catch (err) {
              try {
                candidateIndex.close();
              } catch {
                // Best-effort close on failed switch candidate.
              }
              if (legacyGuardUpdated) {
                try {
                  openOptions?.onCommit?.(previousCtx.vaultDir);
                } catch {
                  // Best-effort restore of superseded vault guard after SQL failure.
                }
              }
              throw BowerError.isBowerError(err) ? err : BowerError.fromUnknown(err, "INDEX_ERROR");
            }

            const candidateEpoch = this.vaultEpochCounter + 1;
            const candidateCtx: VaultContext = {
              createdThisSession: shouldWriteNewManifest,
              vaultDir: resolvedVault,
              cacheDir,
              canonicalBlobsRoot,
              canonicalThumbsRoot,
              manifest,
              vaultInstanceKey,
              vaultEpoch: candidateEpoch,
              demoOpGen: 0,
              needsReconcile: repairedNeedsReconcile,
              indexDirtyPersisted: repairedNeedsReconcile,
              casStore: candidateCasStore,
              indexManager: candidateIndex,
              ownedBlobShas: replaced.ownedBlobShas,
              mutex: new AsyncMutex(),
              closed: false,
            };
            const prebuiltStatus = this.buildCommittedStatus({
              ctx: candidateCtx,
              counts: replaced.counts,
              scopeCounts: replaced.scopeCounts,
              lastReconciledAt: replaced.rebuiltAt,
            });

            this.vaultEpochCounter = candidateEpoch;
            previousCtx.closed = true;
            previousCtx.ownedBlobShas.clear();
            this.activeContext = candidateCtx;
            this.clearMediaCaches();
            if (typeof applyBeforeCommit === "function") {
              try {
                applyBeforeCommit();
              } catch {
                // Auxiliary post-commit guard update must not abort an already committed switch.
              }
            }
            try {
              previousCtx.indexManager.close();
            } catch {
              // Best-effort close of superseded index handle after atomic publish.
            }
            this.emitVaultEvent(candidateCtx, {
              type: "vault:switched",
              ...this.createEventBase(candidateCtx),
              vaultDir: candidateCtx.vaultDir,
              vaultId: candidateCtx.manifest.vaultId,
              demoClearGeneration: candidateCtx.demoOpGen,
            });
            return { status: prebuiltStatus, switchedCtx: candidateCtx };
          },
          {
            onWait: () => {
              this.options.testHooks?.onPreviousLockWait?.({
                previousVaultDir: previousCtx.vaultDir,
                nextVaultDir: resolvedVault,
              });
            },
          },
        );
        if (this.closingCount > 0 || this.activeContext !== switchedCtx) {
          throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
        }
        const healedComponents = await this.healLegacyComponentInstanceUidsOnContext(switchedCtx);
        if (
          openOptions?.seedStarterDemo &&
          !openOptions?.deferStarterDemo &&
          !switchedCtx.needsReconcile &&
          switchedCtx.manifest.starterDemoSeeded !== true &&
          !switchedCtx.indexManager.hasNonDemoContent()
        ) {
          try {
            const seeded = await this.seedStarterDemoIfNeeded({
              demoImages: openOptions.demoImages,
            });
            if (seeded) {
              try {
                return this.buildStatus(switchedCtx);
              } catch {
                return status;
              }
            }
          } catch {
            // Starter demo seeding is auxiliary to an already committed Vault switch.
          }
        }
        if (healedComponents > 0) {
          try {
            return this.buildStatus(switchedCtx);
          } catch {
            return status;
          }
        }
        return status;
      }

      if (this.closingCount > 0) {
        throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
      }

      const expectedDbPath = getIndexDbPath(cacheDir);
      if (fs.existsSync(cacheDir)) {
        assertOptionalRealDirectory(cacheDir);
        assertNoSymlinkAlongSegments(cacheDir, [path.basename(expectedDbPath)]);
      }

      const casStore = new CasStore(resolvedVault);
      const indexManager = new SqliteIndexManager(resolvedVault, cacheDir, {
        busyTimeoutMs: this.options.busyTimeoutMs,
      });

      let candidateNeedsReconcile = false;
      let reconciled: {
        reconciledAt: string;
        counts: VaultStatus["counts"];
        scopeCounts: InspirationScopeCounts;
        ownedBlobShas: Set<string>;
      };

      const hasExistingIndex = fs.existsSync(expectedDbPath);
      if (hasExistingIndex) {
        try {
          indexManager.open();
          const storedKey = indexManager.getStoredVaultInstanceKey();
          const canIncrementalColdOpen =
            indexManager.didSchemaMatchOnOpen() &&
            !indexManager.isIndexDirty() &&
            storedKey !== null &&
            storedKey === vaultInstanceKey;

          if (canIncrementalColdOpen) {
            const plan = await indexManager.prepareIncrementalReconcile();
            if (this.closingCount > 0) {
              throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
            }
            await this.ensureVaultDirectories(resolvedVault);
            if (shouldWriteNewManifest) {
              await writeJsonAtomic(manifestPath, manifest, { rootDir: resolvedVault });
            }
            this.validateCandidateVaultBoundaries(vaultDir, resolvedVault, {
              credentialsDir,
              forbiddenDirs: openOptions?.forbiddenDirs,
              validateVaultDir: openOptions?.validateVaultDir,
              cacheDir,
            });
            this.validateVaultLayoutPaths(resolvedVault);

            candidateNeedsReconcile = await this.tryRepairMissingClipReceiptsOnDisk(
              resolvedVault,
              plan.missingReceipts,
            );
            if (this.closingCount > 0) {
              throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
            }
            const extraUpserts =
              plan.missingReceipts.length > 0 && !candidateNeedsReconcile
                ? await this.buildRepairedReceiptEntities(resolvedVault, plan.missingReceipts)
                : [];
            const applied = indexManager.applyIncrementalReconcile(plan, {
              extraUpserts,
              vaultInstanceKey,
              indexDirty: candidateNeedsReconcile,
            });
            reconciled = {
              reconciledAt: applied.reconciledAt,
              counts: applied.counts,
              scopeCounts: applied.scopeCounts,
              ownedBlobShas: applied.ownedBlobShas,
            };
          } else {
            let snapshot = await SqliteIndexManager.readValidatedVaultSnapshot(resolvedVault);
            const missingReceipts = this.inspectClipReceiptConsistencyFromSnapshot(snapshot);
            if (this.closingCount > 0) {
              throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
            }
            await this.ensureVaultDirectories(resolvedVault);
            if (shouldWriteNewManifest) {
              await writeJsonAtomic(manifestPath, manifest, { rootDir: resolvedVault });
            }
            this.validateCandidateVaultBoundaries(vaultDir, resolvedVault, {
              credentialsDir,
              forbiddenDirs: openOptions?.forbiddenDirs,
              validateVaultDir: openOptions?.validateVaultDir,
              cacheDir,
            });
            this.validateVaultLayoutPaths(resolvedVault);

            candidateNeedsReconcile = await this.tryRepairMissingClipReceiptsOnDisk(
              resolvedVault,
              missingReceipts,
            );
            if (this.closingCount > 0) {
              throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
            }
            if (missingReceipts.length > 0 && !candidateNeedsReconcile) {
              const repairedEntities = await this.buildRepairedReceiptEntities(
                resolvedVault,
                missingReceipts,
              );
              snapshot = [...snapshot, ...repairedEntities];
            }
            const rebuilt = indexManager.replaceAllFromSnapshot(snapshot, {
              vaultInstanceKey,
              indexDirty: candidateNeedsReconcile,
            });
            reconciled = {
              reconciledAt: rebuilt.rebuiltAt,
              counts: rebuilt.counts,
              scopeCounts: rebuilt.scopeCounts,
              ownedBlobShas: rebuilt.ownedBlobShas,
            };
          }
        } catch (err) {
          try {
            indexManager.close();
          } catch {
            // Best-effort close on failed candidate index.
          }
          throw err;
        }
      } else {
        // Brand-new or wiped OS cache: complete read-only single-pass validation BEFORE any mkdir/SQLite open.
        let snapshot = await SqliteIndexManager.readValidatedVaultSnapshot(resolvedVault);
        const missingReceipts = this.inspectClipReceiptConsistencyFromSnapshot(snapshot);
        if (this.closingCount > 0) {
          throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
        }

        await this.ensureVaultDirectories(resolvedVault);
        if (shouldWriteNewManifest) {
          await writeJsonAtomic(manifestPath, manifest, { rootDir: resolvedVault });
        }

        this.validateCandidateVaultBoundaries(vaultDir, resolvedVault, {
          credentialsDir,
          forbiddenDirs: openOptions?.forbiddenDirs,
          validateVaultDir: openOptions?.validateVaultDir,
          cacheDir,
        });
        this.validateVaultLayoutPaths(resolvedVault);

        candidateNeedsReconcile = await this.tryRepairMissingClipReceiptsOnDisk(
          resolvedVault,
          missingReceipts,
        );
        if (this.closingCount > 0) {
          throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
        }
        if (missingReceipts.length > 0 && !candidateNeedsReconcile) {
          const repairedEntities = await this.buildRepairedReceiptEntities(
            resolvedVault,
            missingReceipts,
          );
          snapshot = [...snapshot, ...repairedEntities];
        }

        try {
          indexManager.open();
          const rebuilt = indexManager.replaceAllFromSnapshot(snapshot, {
            vaultInstanceKey,
            indexDirty: candidateNeedsReconcile,
          });
          reconciled = {
            reconciledAt: rebuilt.rebuiltAt,
            counts: rebuilt.counts,
            scopeCounts: rebuilt.scopeCounts,
            ownedBlobShas: rebuilt.ownedBlobShas,
          };
        } catch (err) {
          try {
            indexManager.close();
          } catch {
            // Best-effort close on failed candidate index.
          }
          throw err;
        }
      }

      if (this.closingCount > 0) {
        try {
          indexManager.close();
        } catch {
          // Best-effort close when vault closed during index reconciliation.
        }
        throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
      }

      const candidateEpoch = this.vaultEpochCounter + 1;
      const candidateCtx: VaultContext = {
        createdThisSession: shouldWriteNewManifest,
        vaultDir: resolvedVault,
        cacheDir,
        canonicalBlobsRoot,
        canonicalThumbsRoot,
        manifest,
        vaultInstanceKey,
        vaultEpoch: candidateEpoch,
        demoOpGen: 0,
        needsReconcile: candidateNeedsReconcile,
        indexDirtyPersisted: candidateNeedsReconcile,
        casStore,
        indexManager,
        ownedBlobShas: reconciled.ownedBlobShas,
        mutex: new AsyncMutex(),
        closed: false,
      };

      const prebuiltStatus = this.buildCommittedStatus({
        ctx: candidateCtx,
        counts: reconciled.counts,
        scopeCounts: reconciled.scopeCounts,
        lastReconciledAt: reconciled.reconciledAt,
      });

      if (previousCtx && !previousCtx.closed) {
        await previousCtx.mutex.runExclusive(
          async () => {
            if (this.closingCount > 0 || previousCtx.closed || this.activeContext !== previousCtx) {
              try {
                candidateCtx.indexManager.close();
              } catch {
                // Best-effort close on aborted candidate.
              }
              throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
            }
            let applyBeforeCommit: (() => void) | undefined;
            try {
              const maybeApply = openOptions?.onBeforeCommit?.(candidateCtx.vaultDir);
              if (typeof maybeApply === "function") {
                applyBeforeCommit = maybeApply;
              } else if (!openOptions?.onBeforeCommit) {
                openOptions?.onCommit?.(candidateCtx.vaultDir);
              }
            } catch (err) {
              try {
                candidateCtx.indexManager.close();
              } catch {
                // Best-effort close on aborted candidate.
              }
              throw err;
            }
            this.vaultEpochCounter = candidateEpoch;
            previousCtx.closed = true;
            previousCtx.ownedBlobShas.clear();
            this.activeContext = candidateCtx;
            this.clearMediaCaches();
            if (applyBeforeCommit) {
              try {
                applyBeforeCommit();
              } catch {
                // Auxiliary post-commit guard update must not abort an already committed switch.
              }
            }
            try {
              previousCtx.indexManager.close();
            } catch {
              // Best-effort close of superseded index handle after atomic publish.
            }
            this.emitVaultEvent(candidateCtx, {
              type: "vault:switched",
              ...this.createEventBase(candidateCtx),
              vaultDir: candidateCtx.vaultDir,
              vaultId: candidateCtx.manifest.vaultId,
              demoClearGeneration: candidateCtx.demoOpGen,
            });
          },
          {
            onWait: () => {
              this.options.testHooks?.onPreviousLockWait?.({
                previousVaultDir: previousCtx.vaultDir,
                nextVaultDir: resolvedVault,
              });
            },
          },
        );
      } else {
        if (this.closingCount > 0 || this.activeContext !== null || previousCtx?.closed === true) {
          try {
            candidateCtx.indexManager.close();
          } catch {
            // Best-effort close on aborted candidate.
          }
          throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
        }
        let applyBeforeCommit: (() => void) | undefined;
        try {
          const maybeApply = openOptions?.onBeforeCommit?.(candidateCtx.vaultDir);
          if (typeof maybeApply === "function") {
            applyBeforeCommit = maybeApply;
          } else if (!openOptions?.onBeforeCommit) {
            openOptions?.onCommit?.(candidateCtx.vaultDir);
          }
        } catch (err) {
          try {
            candidateCtx.indexManager.close();
          } catch {
            // Best-effort close on aborted candidate.
          }
          throw err;
        }
        this.vaultEpochCounter = candidateEpoch;
        this.activeContext = candidateCtx;
        this.clearMediaCaches();
        if (applyBeforeCommit) {
          try {
            applyBeforeCommit();
          } catch {
            // Auxiliary post-commit guard update must not abort an already committed open.
          }
        }
        this.emitVaultEvent(candidateCtx, {
          type: "vault:switched",
          ...this.createEventBase(candidateCtx),
          vaultDir: candidateCtx.vaultDir,
          vaultId: candidateCtx.manifest.vaultId,
          demoClearGeneration: candidateCtx.demoOpGen,
        });
      }

      if (this.closingCount > 0 || this.activeContext !== candidateCtx) {
        throw new BowerError("VAULT_NOT_OPEN", "Vault is closing");
      }

      const healedComponents = await this.healLegacyComponentInstanceUidsOnContext(candidateCtx);

      if (
        openOptions?.seedStarterDemo &&
        !openOptions?.deferStarterDemo &&
        !candidateCtx.needsReconcile &&
        candidateCtx.manifest.starterDemoSeeded !== true &&
        !candidateCtx.indexManager.hasNonDemoContent()
      ) {
        try {
          const seeded = await this.seedStarterDemoIfNeeded({
            demoImages: openOptions.demoImages,
          });
          if (seeded) {
            try {
              return this.buildStatus(candidateCtx);
            } catch {
              return prebuiltStatus;
            }
          }
        } catch {
          // Starter demo seeding is auxiliary to an already committed Vault open.
        }
      }

      if (healedComponents > 0) {
        try {
          return this.buildStatus(candidateCtx);
        } catch {
          return prebuiltStatus;
        }
      }

      return prebuiltStatus;
    });
  }

  /**
   * Seeds starter demo assets only for fresh unseeded empty vaults when none of the fixed
   * starter seed targets are occupied by user assets.
   */
  async seedStarterDemoIfNeeded(options?: {
    demoImages?: StarterDemoImagesMap;
    expectedSession?: VaultSessionRef;
  }): Promise<boolean> {
    return this.runWriteWithContextLock(async (ctx) => {
      if (
        options?.expectedSession &&
        (ctx.vaultInstanceKey !== options.expectedSession.vaultInstanceKey ||
          ctx.vaultEpoch !== options.expectedSession.vaultEpoch)
      ) {
        return false;
      }
      if (ctx.manifest.starterDemoSeeded === true) {
        return false;
      }
      if (ctx.indexManager.hasNonDemoContent()) {
        return false;
      }
      const occupied = await this.collectOccupiedDemoSeedTargets(ctx);
      if (occupied.length > 0) {
        return false;
      }

      this.setContextDirtyState(ctx, true);
      try {
        await this.writeStarterDemoAssetsOnContext(ctx, options?.demoImages);
        await this.persistVaultManifestOnContext(ctx, {
          ...ctx.manifest,
          starterDemoSeeded: true,
          updatedAt: new Date().toISOString(),
        });
        this.setContextDirtyState(ctx, false);
      } catch (err) {
        this.setContextDirtyState(ctx, false);
        throw err;
      }
      this.emitVaultEvent(ctx, {
        type: "entity-mutation",
        ...this.createEventBase(ctx),
        entity: "vault",
        action: "demo-restored",
        counts: ctx.indexManager.getCounts(),
        scopeCounts: ctx.indexManager.getScopeCounts(),
        requiresFullRefresh: true,
      });
      return true;
    });
  }

  /**
   * Executes deferred starter-demo seeding only if the active Vault still matches the
   * exact `{ vaultInstanceKey, vaultEpoch }` pinned when first-paint scheduling ran.
   */
  async seedDeferredStarterDemoIfNeeded(
    expectedSession: VaultSessionRef,
    options?: { demoImages?: StarterDemoImagesMap },
  ): Promise<boolean> {
    const parsedSession = VaultSessionRefSchema.parse(expectedSession);
    const active = this.activeContext;
    if (
      !active ||
      active.closed ||
      active.vaultInstanceKey !== parsedSession.vaultInstanceKey ||
      active.vaultEpoch !== parsedSession.vaultEpoch
    ) {
      return false;
    }
    try {
      return await this.seedStarterDemoIfNeeded({
        demoImages: options?.demoImages,
        expectedSession: parsedSession,
      });
    } catch (err) {
      if (BowerError.isBowerError(err) && err.code === "VAULT_NOT_OPEN") {
        return false;
      }
      throw err;
    }
  }

  /**
   * Drains active lifecycle/context write locks, emits `vault:closed`, and closes SQLite cleanly.
   */
  close(): Promise<void> {
    this.closingCount += 1;
    this.clearMediaCaches();
    const currentCtx = this.activeContext;
    if (!this.lifecycleMutex.isLocked() && !currentCtx?.mutex.isLocked()) {
      try {
        if (!currentCtx) {
          return Promise.resolve();
        }
        currentCtx.closed = true;
        currentCtx.ownedBlobShas.clear();
        this.activeContext = null;
        this.notifyVaultEventListeners({
          type: "vault:closed",
          ...this.createEventBase(currentCtx),
        });
        if (currentCtx.needsReconcile && !currentCtx.indexDirtyPersisted) {
          try {
            currentCtx.indexManager.setIndexDirty(true);
            currentCtx.indexDirtyPersisted = true;
          } catch {
            // Ignore dirty persistence errors during close.
          }
        }
        currentCtx.indexManager.close();
        return Promise.resolve();
      } finally {
        this.closingCount -= 1;
      }
    }

    if (currentCtx && !currentCtx.closed) {
      currentCtx.closed = true;
      currentCtx.ownedBlobShas.clear();
      this.activeContext = null;
      this.notifyVaultEventListeners({
        type: "vault:closed",
        ...this.createEventBase(currentCtx),
      });
    }

    return (async () => {
      try {
        await this.lifecycleMutex.runExclusive(async () => {
          if (currentCtx) {
            await currentCtx.mutex.runExclusive(() => {
              if (currentCtx.needsReconcile && !currentCtx.indexDirtyPersisted) {
                try {
                  currentCtx.indexManager.setIndexDirty(true);
                  currentCtx.indexDirtyPersisted = true;
                } catch {
                  // Ignore dirty persistence errors during close.
                }
              }
              currentCtx.indexManager.close();
            });
          }
          const lateCtx = this.activeContext;
          if (lateCtx && lateCtx !== currentCtx) {
            lateCtx.closed = true;
            lateCtx.ownedBlobShas.clear();
            this.activeContext = null;
            this.notifyVaultEventListeners({
              type: "vault:closed",
              ...this.createEventBase(lateCtx),
            });
            await lateCtx.mutex.runExclusive(() => {
              if (lateCtx.needsReconcile && !lateCtx.indexDirtyPersisted) {
                try {
                  lateCtx.indexManager.setIndexDirty(true);
                  lateCtx.indexDirtyPersisted = true;
                } catch {
                  // Ignore dirty persistence errors during close.
                }
              }
              lateCtx.indexManager.close();
            });
          }
        });
      } finally {
        this.closingCount -= 1;
      }
    })();
  }

  getStatus(): VaultStatus {
    const ctx = this.activeContext;
    return this.buildStatus(ctx);
  }

  getSessionRef(): VaultSessionRef {
    const ctx = this.requireActiveContext();
    return {
      vaultInstanceKey: ctx.vaultInstanceKey,
      vaultEpoch: ctx.vaultEpoch,
    };
  }

  isReconcileNeeded(): boolean {
    const ctx = this.activeContext;
    return Boolean(ctx && !ctx.closed && ctx.needsReconcile);
  }

  getIndexJournalMode(): string | null {
    const ctx = this.activeContext;
    return ctx && !ctx.closed ? ctx.indexManager.getJournalMode() : null;
  }

  hasNonDemoContent(): boolean {
    const ctx = this.activeContext;
    if (!ctx || ctx.closed) {
      return false;
    }
    return ctx.indexManager.hasNonDemoContent();
  }

  async rebuildIndex(): Promise<RebuildIndexResult> {
    return this.runWithContextLock(async (ctx) => {
      const start = performance.now();
      let emittedReconciled = false;
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
        emittedReconciled = true;
      }
      const { rebuiltAt, counts } = await ctx.indexManager.rebuildFromVault();
      this.refreshOwnedBlobShas(ctx);
      this.clearMediaCaches();
      const durationMs = Math.round((performance.now() - start) * 100) / 100;
      if (!emittedReconciled) {
        this.emitVaultEvent(ctx, {
          type: "vault:reconciled",
          ...this.createEventBase(ctx),
          entity: "vault",
          action: "reconciled",
          backfilledReceipts: 0,
          counts,
          scopeCounts: ctx.indexManager.getScopeCounts(),
          requiresFullRefresh: true,
        });
      }
      return {
        rebuiltAt,
        durationMs,
        counts,
      };
    });
  }

  async collectGarbage(): Promise<GarbageCollectionResult> {
    return this.runWriteWithContextLock(async (ctx) => {
      const gc = await ctx.casStore.collectGarbage({ cacheDir: ctx.cacheDir });
      this.refreshOwnedBlobShas(ctx);
      for (const sha of gc.removedBlobs) {
        ctx.ownedBlobShas.delete(sha);
        this.invalidateMediaCachesForSha(ctx.vaultInstanceKey, sha, ctx.vaultEpoch);
      }
      return gc;
    });
  }

  listInspirations(query?: ListInspirationsQuery): InspirationMeta[] {
    const ctx = this.requireActiveContext();
    return ctx.indexManager.listInspirations(query);
  }

  listInspirationsPage(input?: InspirationListPageInput): InspirationListPageOutput {
    const ctx = this.requireActiveContext();
    return ctx.indexManager.listInspirationsPage(input);
  }

  searchInspirations(input: SearchInspirationsInput): InspirationMeta[] {
    const ctx = this.requireActiveContext();
    return ctx.indexManager.searchInspirations(input);
  }

  filterInspirationsByColor(input: FilterInspirationsByColorInput): ColorFilteredInspirationItem[] {
    const ctx = this.requireActiveContext();
    return ctx.indexManager.filterInspirationsByColor(input);
  }

  private async getInspirationOnContext(
    ctx: VaultContext,
    id: string,
  ): Promise<InspirationMeta | null> {
    const safeId = assertSafeId(id, "inspirationId");
    const metaPath = assertSafeDirectChildEntry(
      ctx.vaultDir,
      ["inspirations", "meta"],
      `${safeId}.json`,
    );
    if (!fs.existsSync(metaPath)) {
      return null;
    }
    const raw = await readJsonFile(metaPath);
    const parsed = InspirationMetaSchema.parse(raw);
    return { ...parsed, trashedAt: parsed.trashedAt ?? null };
  }

  async getInspiration(id: string): Promise<InspirationMeta | null> {
    const ctx = this.requireActiveContext();
    return this.getInspirationOnContext(ctx, id);
  }

  private async backfillComponentInstanceUidLocked(
    ctx: VaultContext,
    existing: ComponentDetail,
    requestedSlug: string,
    options?: {
      emitEvent?: boolean;
      manageDirtyState?: boolean;
      skipOnReadOnlyDiskWrite?: boolean;
    },
  ): Promise<{ entity: ComponentDetail; backfilled: boolean }> {
    const safeSlug = assertSafeSlug(requestedSlug, "componentSlug");
    if (existing.meta.slug !== safeSlug) {
      throw new BowerError(
        "VAULT_CONFLICT_DETECTED",
        `Component meta directory mismatch: components/${safeSlug}/meta.json has slug "${existing.meta.slug}"`,
        {
          relPath: `components/${safeSlug}/meta.json`,
          expectedSlug: safeSlug,
          actualSlug: existing.meta.slug,
        },
      );
    }
    if (existing.meta.instanceUid?.trim()) {
      return { entity: existing, backfilled: false };
    }
    const nextMeta = ComponentMetaSchema.parse({
      ...existing.meta,
      instanceUid: crypto.randomUUID(),
      updatedAt: new Date().toISOString(),
    });
    const componentDir = assertSafeDirectChildEntry(ctx.vaultDir, "components", safeSlug);
    const metaPath = assertNoSymlinkAlongSegments(componentDir, ["meta.json"]);
    try {
      await writeJsonAtomic(metaPath, nextMeta, { rootDir: ctx.vaultDir });
    } catch (writeErr) {
      if (options?.skipOnReadOnlyDiskWrite && isReadOnlyWriteError(writeErr)) {
        return { entity: existing, backfilled: false };
      }
      throw writeErr;
    }
    if (options?.manageDirtyState !== false) {
      this.setContextDirtyState(ctx, true);
    }
    await this.options.testHooks?.beforeComponentIndexSync?.({
      vaultDir: ctx.vaultDir,
      slug: safeSlug,
      instanceUid: nextMeta.instanceUid,
    });
    await ctx.indexManager.syncComponentFile(nextMeta, metaPath);
    if (options?.manageDirtyState !== false) {
      this.setContextDirtyState(ctx, false);
    }
    if (options?.emitEvent !== false) {
      this.emitVaultEvent(ctx, {
        type: "component:upserted",
        ...this.createEventBase(ctx),
        entity: "component",
        action: "updated",
        slug: nextMeta.slug,
        component: nextMeta,
        counts: ctx.indexManager.getCounts(),
        requiresFullRefresh: false,
      });
    }
    return { entity: { meta: nextMeta, code: existing.code }, backfilled: true };
  }

  private async healLegacyComponentInstanceUidsOnContext(ctx: VaultContext): Promise<number> {
    if (this.closingCount > 0 || this.activeContext !== ctx || ctx.closed) {
      return 0;
    }
    const missing = ctx.indexManager.listComponents().filter((item) => !item.instanceUid?.trim());
    if (missing.length === 0) {
      return 0;
    }
    let healed = 0;
    const session: VaultSessionRef = {
      vaultInstanceKey: ctx.vaultInstanceKey,
      vaultEpoch: ctx.vaultEpoch,
    };
    for (const item of missing) {
      if (this.closingCount > 0 || this.activeContext !== ctx || ctx.closed) {
        break;
      }
      try {
        const result = await this.ensureEntityInstanceUid("component", item.slug, { session });
        if (result.backfilled) {
          healed += 1;
        }
      } catch (error) {
        if (
          BowerError.isBowerError(error) &&
          (error.code === "VAULT_TARGET_MISMATCH" || error.code === "VAULT_NOT_OPEN")
        ) {
          break;
        }
        // Best-effort auto-heal; read-only or conflicted components remain isolated.
      }
    }
    return healed;
  }

  /**
   * [B3] Ensures an inspiration or taste has a persisted UUIDv4 `instanceUid`
   * (backfilling Phase 0 legacy entities under the write lock before returning).
   */
  async ensureEntityInstanceUid(
    entityType: "inspiration",
    idOrSlug: string,
    options?: { rejectDemoForAi?: boolean; session?: VaultSessionRef },
  ): Promise<{ entity: InspirationMeta; backfilled: boolean }>;
  async ensureEntityInstanceUid(
    entityType: "taste",
    idOrSlug: string,
    options?: { rejectDemoForAi?: boolean; session?: VaultSessionRef },
  ): Promise<{ entity: TasteDetail; backfilled: boolean }>;
  async ensureEntityInstanceUid(
    entityType: "component",
    idOrSlug: string,
    options?: { rejectDemoForAi?: boolean; session?: VaultSessionRef },
  ): Promise<{ entity: ComponentDetail; backfilled: boolean }>;
  async ensureEntityInstanceUid(
    entityType: "inspiration" | "taste" | "component",
    idOrSlug: string,
    options?: { rejectDemoForAi?: boolean; session?: VaultSessionRef },
  ): Promise<{ entity: InspirationMeta | TasteDetail | ComponentDetail; backfilled: boolean }> {
    return this.runWithContextLock(async (ctx) => {
      if (options?.session) {
        this.assertSessionMatches(ctx, options.session);
      }
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }
      if (entityType === "component") {
        const existing = await this.getComponentOnContext(ctx, idOrSlug);
        if (!existing) {
          throw new BowerError("COMPONENT_NOT_FOUND", `Component not found: ${idOrSlug}`, {
            slug: idOrSlug,
          });
        }
        if (options?.rejectDemoForAi && existing.meta.isDemo === true) {
          throw new BowerError(
            "DEMO_ASSET_READONLY_FOR_AI",
            `Demo component "${existing.meta.slug}" cannot trigger AI operations`,
            { slug: existing.meta.slug },
          );
        }
        if (existing.meta.instanceUid?.trim()) {
          return { entity: existing, backfilled: false };
        }
        return this.backfillComponentInstanceUidLocked(ctx, existing, idOrSlug, {
          emitEvent: true,
        });
      }
      if (entityType === "inspiration") {
        const existing = await this.getInspirationOnContext(ctx, idOrSlug);
        if (!existing) {
          throw new BowerError("INSPIRATION_NOT_FOUND", `Inspiration not found: ${idOrSlug}`, {
            id: idOrSlug,
          });
        }
        if (options?.rejectDemoForAi && existing.isDemo === true) {
          throw new BowerError(
            "DEMO_ASSET_READONLY_FOR_AI",
            `Demo inspiration "${existing.id}" cannot trigger AI operations`,
            { id: existing.id },
          );
        }
        if (existing.instanceUid) {
          return { entity: existing, backfilled: false };
        }
        const next = InspirationMetaSchema.parse({
          ...existing,
          instanceUid: crypto.randomUUID(),
          updatedAt: new Date().toISOString(),
        });
        const metaPath = assertSafeDirectChildEntry(
          ctx.vaultDir,
          ["inspirations", "meta"],
          `${next.id}.json`,
        );
        await writeJsonAtomic(metaPath, next, { rootDir: ctx.vaultDir });
        this.setContextDirtyState(ctx, true);
        await ctx.indexManager.syncInspirationFile(next, metaPath);
        this.setContextDirtyState(ctx, false);
        this.emitVaultEvent(ctx, {
          type: "inspiration:updated",
          ...this.createEventBase(ctx),
          entity: "inspiration",
          action: "updated",
          id: next.id,
          inspiration: toInspirationListItem(next, false),
          counts: ctx.indexManager.getCounts(),
          scopeCounts: ctx.indexManager.getScopeCounts(),
          requiresFullRefresh: false,
        });
        return { entity: next, backfilled: true };
      }

      const existing = await this.getTasteOnContext(ctx, idOrSlug);
      if (!existing) {
        throw new BowerError("TASTE_NOT_FOUND", `Taste not found: ${idOrSlug}`, {
          slug: idOrSlug,
        });
      }
      if (options?.rejectDemoForAi && existing.manifest.isDemo === true) {
        throw new BowerError(
          "DEMO_ASSET_READONLY_FOR_AI",
          `Demo taste "${existing.manifest.slug}" cannot trigger AI operations`,
          { slug: existing.manifest.slug },
        );
      }
      if (existing.manifest.instanceUid) {
        return { entity: existing, backfilled: false };
      }
      const nextManifest = TasteManifestSchema.parse({
        ...existing.manifest,
        instanceUid: crypto.randomUUID(),
        updatedAt: new Date().toISOString(),
      });
      const tasteDir = assertSafeDirectChildEntry(ctx.vaultDir, "tastes", nextManifest.slug);
      const manifestPath = assertNoSymlinkAlongSegments(tasteDir, ["manifest.json"]);
      await writeJsonAtomic(manifestPath, nextManifest, { rootDir: ctx.vaultDir });
      this.setContextDirtyState(ctx, true);
      await ctx.indexManager.syncTasteFile(nextManifest, manifestPath);
      this.setContextDirtyState(ctx, false);
      this.emitVaultEvent(ctx, {
        type: "taste:upserted",
        ...this.createEventBase(ctx),
        entity: "taste",
        action: "updated",
        slug: nextManifest.slug,
        taste: nextManifest,
        tasteSummary: nextManifest,
        counts: ctx.indexManager.getCounts(),
        requiresFullRefresh: false,
      });
      return {
        entity: {
          manifest: nextManifest,
          tokens: existing.tokens,
          designMd: existing.designMd,
        },
        backfilled: true,
      };
    });
  }

  async importImage(rawInput: ImportImageInput): Promise<ImportImageResult> {
    const input = ImportImageInputSchema.parse(rawInput);

    // [B2a / R1-B4] Synchronously capture and lock active VaultContext, verify expectedSession,
    // and reconcile before any file I/O or SSOT write.
    return this.runWithContextLock(async (ctx) => {
      if (input.expectedSession) {
        this.assertSessionMatches(ctx, input.expectedSession);
      }
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }
      if (input.expectedSession) {
        this.assertSessionMatches(ctx, input.expectedSession);
      }

      let bytes: Uint8Array;
      let derivedName = input.fileName;
      if (input.bytes) {
        bytes = input.bytes;
      } else if (input.filePath) {
        const resolvedFile = resolveCanonicalPath(input.filePath);
        await this.options.testHooks?.beforeImportFileRead?.(resolvedFile);
        if (ctx.closed || this.activeContext !== ctx) {
          throw new BowerError(
            "VAULT_NOT_OPEN",
            "Vault was closed or switched before file read completed",
          );
        }
        if (input.expectedSession) {
          this.assertSessionMatches(ctx, input.expectedSession);
        }
        if (!fs.existsSync(resolvedFile)) {
          throw new BowerError("NOT_FOUND", `Source image file not found: ${resolvedFile}`);
        }
        bytes = await fsp.readFile(resolvedFile);
        if (ctx.closed || this.activeContext !== ctx) {
          throw new BowerError(
            "VAULT_NOT_OPEN",
            "Vault was closed or switched before file read completed",
          );
        }
        if (input.expectedSession) {
          this.assertSessionMatches(ctx, input.expectedSession);
        }
        if (!derivedName) {
          derivedName = path.basename(resolvedFile, path.extname(resolvedFile));
        }
      } else if (input.bytesBase64) {
        bytes = Buffer.from(input.bytesBase64, "base64");
      } else {
        throw new BowerError(
          "VALIDATION_ERROR",
          "One of bytes, filePath, or bytesBase64 is required",
        );
      }

      if (bytes.byteLength > MAX_IMAGE_BYTES) {
        throw new BowerError("FILE_TOO_LARGE", `Image exceeds ${MAX_IMAGE_BYTES} bytes limit`, {
          sizeBytes: bytes.byteLength,
          maxBytes: MAX_IMAGE_BYTES,
        });
      }
      detectImageFormat(bytes);

      this.setContextDirtyState(ctx, true);
      try {
        const stored = await ctx.casStore.putBlob(bytes);
        const thumbResult = await inspectAndGenerateThumb({
          source: bytes,
          sha256: stored.sha256,
          vaultDir: ctx.vaultDir,
          cacheDir: ctx.cacheDir,
          extraSizes: [96, 240],
        });

        const id = `insp_${crypto.randomBytes(8).toString("hex")}`;
        const now = new Date().toISOString();
        const fallbackTitle = derivedName?.trim() || `Inspiration ${stored.sha256.slice(0, 8)}`;
        const paletteOklch =
          input.paletteOklch.length > 0 ? [...input.paletteOklch] : thumbResult.paletteOklch;

        const meta = InspirationMetaSchema.parse({
          id,
          instanceUid: crypto.randomUUID(),
          blobSha256: stored.sha256,
          mimeType: stored.mimeType,
          ext: stored.ext,
          sizeBytes: stored.sizeBytes,
          width: thumbResult.width,
          height: thumbResult.height,
          title: input.title ?? fallbackTitle,
          notes: input.notes ?? "",
          sourcePageUrl: input.sourcePageUrl,
          sourceImageUrl: input.sourceImageUrl,
          captureSource: input.captureSource,
          boardSlugs: [...new Set(input.boardSlugs)],
          tags: [...new Set(input.tags)],
          dimensions: input.dimensions.length > 0 ? [...new Set(input.dimensions)] : undefined,
          excludedFromTaste: input.excludedFromTaste,
          paletteOklch,
          isDemo: input.isDemo,
          status: "active",
          trashedAt: null,
          createdAt: now,
          updatedAt: now,
        });

        await this.options.testHooks?.beforeImportMetaCommit?.({
          vaultDir: ctx.vaultDir,
          id,
          sha256: stored.sha256,
        });

        const metaPath = assertSafeDirectChildEntry(
          ctx.vaultDir,
          ["inspirations", "meta"],
          `${id}.json`,
        );
        await writeJsonAtomic(metaPath, meta, { rootDir: ctx.vaultDir });
        await ctx.indexManager.syncInspirationFile(meta, metaPath);
        ctx.ownedBlobShas.add(meta.blobSha256);
        this.warmThumbLruFromGeneration(ctx, stored.sha256, thumbResult);

        const tasteSetup = await this.maybeAutoCreatePersonalTasteBestEffort(ctx, meta);
        this.setContextDirtyState(ctx, tasteSetup.failed);
        const createdPersonalTaste = tasteSetup.taste;

        const latestCounts = ctx.indexManager.getCounts();
        const latestScopeCounts = ctx.indexManager.getScopeCounts();
        this.emitVaultEvent(ctx, {
          type: "inspiration:created",
          ...this.createEventBase(ctx),
          entity: "inspiration",
          action: "created",
          id: meta.id,
          inspiration: toInspirationListItem(meta, false),
          counts: latestCounts,
          scopeCounts: latestScopeCounts,
          requiresFullRefresh: false,
        });
        if (createdPersonalTaste) {
          this.emitVaultEvent(ctx, {
            type: "taste:upserted",
            ...this.createEventBase(ctx),
            entity: "taste",
            action: "created",
            slug: createdPersonalTaste.manifest.slug,
            taste: createdPersonalTaste.manifest,
            tasteSummary: createdPersonalTaste.manifest,
            counts: latestCounts,
            scopeCounts: latestScopeCounts,
            requiresFullRefresh: false,
          });
        }

        return {
          inspiration: meta,
          deduplicated: stored.deduplicated,
          thumbGenerated: thumbResult.generated,
        };
      } catch (err) {
        if (ctx.needsReconcile && !ctx.closed) {
          this.setContextDirtyState(ctx, true);
        }
        throw err;
      }
    });
  }

  async importMedia(rawInput: ImportMediaInput): Promise<ImportMediaResult> {
    const input = ImportMediaInputSchema.parse(rawInput);

    return this.runWithContextLock(async (ctx) => {
      if (input.expectedSession) {
        this.assertSessionMatches(ctx, input.expectedSession);
      }
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }
      if (input.expectedSession) {
        this.assertSessionMatches(ctx, input.expectedSession);
      }

      const rawPath = input.filePath;
      if (
        !path.isAbsolute(rawPath) ||
        rawPath.includes("\0") ||
        /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(rawPath)
      ) {
        throw new BowerError("PATH_TRAVERSAL", "Media source path must be a clean absolute path", {
          filePath: rawPath,
        });
      }
      const lexicalPath = path.resolve(rawPath);
      let lexicalStat: fs.Stats;
      try {
        lexicalStat = await fsp.lstat(lexicalPath);
      } catch (err) {
        if (
          typeof err === "object" &&
          err !== null &&
          "code" in err &&
          (err as { code?: unknown }).code === "ENOENT"
        ) {
          throw new BowerError("NOT_FOUND", "Media source file not found");
        }
        throw err;
      }
      if (lexicalStat.isSymbolicLink() || !lexicalStat.isFile()) {
        throw new BowerError("PATH_TRAVERSAL", "Media source must be a regular non-symlink file");
      }
      const resolvedFile = resolveCanonicalPath(lexicalPath);
      if (
        isCanonicalPathInsideOrEqual(ctx.vaultDir, resolvedFile) ||
        isCanonicalPathInsideOrEqual(ctx.cacheDir, resolvedFile)
      ) {
        throw new BowerError(
          "PATH_TRAVERSAL",
          "Media source path cannot originate inside the active Vault or cache",
        );
      }

      await this.options.testHooks?.beforeImportFileRead?.(resolvedFile);
      if (ctx.closed || this.activeContext !== ctx) {
        throw new BowerError(
          "VAULT_NOT_OPEN",
          "Vault was closed or switched before file read completed",
        );
      }
      if (input.expectedSession) {
        this.assertSessionMatches(ctx, input.expectedSession);
      }

      const canonicalStat = await fsp.lstat(resolvedFile);
      if (canonicalStat.isSymbolicLink() || !canonicalStat.isFile()) {
        throw new BowerError("PATH_TRAVERSAL", "Media source must be a regular non-symlink file");
      }
      if (canonicalStat.size > MAX_VIDEO_BYTES) {
        throw new BowerError("FILE_TOO_LARGE", `Media exceeds ${MAX_VIDEO_BYTES} bytes limit`, {
          sizeBytes: canonicalStat.size,
          maxBytes: MAX_VIDEO_BYTES,
        });
      }

      const bytes = await fsp.readFile(resolvedFile);
      if (ctx.closed || this.activeContext !== ctx) {
        throw new BowerError(
          "VAULT_NOT_OPEN",
          "Vault was closed or switched before file read completed",
        );
      }
      if (input.expectedSession) {
        this.assertSessionMatches(ctx, input.expectedSession);
      }

      const format = detectMediaFormat(bytes);
      const maxBytes = getMaxBytesForMediaFormat(format);
      if (bytes.byteLength > maxBytes) {
        throw new BowerError("FILE_TOO_LARGE", `Media exceeds ${maxBytes} bytes limit`, {
          sizeBytes: bytes.byteLength,
          maxBytes,
        });
      }
      const candidateExtensions = [
        input.fileName ? path.extname(input.fileName) : "",
        path.extname(resolvedFile),
      ];
      for (const candidateExt of candidateExtensions) {
        if (candidateExt && !isMediaExtensionCompatible(candidateExt, format)) {
          throw new BowerError(
            "UNSUPPORTED_MEDIA_FORMAT",
            "Media file extension does not match its detected content signature",
            { extension: candidateExt, detectedExt: format.ext },
          );
        }
      }

      const isVideo = isVideoMimeType(format.mimeType);
      const extractor = this.videoPosterExtractor;
      if (isVideo && !extractor) {
        throw new BowerError(
          "MEDIA_PROBE_FAILED",
          "Video import requires a configured video poster extractor",
        );
      }

      const derivedName = (
        input.fileName?.trim() || path.basename(resolvedFile, path.extname(resolvedFile))
      )
        .replace(/\.[^.]+$/, "")
        .trim();

      let stored: Awaited<ReturnType<CasStore["putBlob"]>> | null = null;
      let metaCommitted = false;
      this.setContextDirtyState(ctx, true);
      try {
        stored = await ctx.casStore.putBlob(bytes);
        let probeToken: string | null = null;
        let thumbResult: ThumbGenerationResult;
        try {
          if (isVideo) {
            probeToken = this.issueBlobProbeToken(stored.sha256, {
              vaultInstanceKey: ctx.vaultInstanceKey,
              vaultEpoch: ctx.vaultEpoch,
            });
            thumbResult = await inspectAndGenerateThumb({
              sourceKind: "video",
              videoPosterExtractor: extractor,
              videoSource: {
                absPath: stored.absPath,
                sha256: stored.sha256,
                mimeType: format.mimeType as "video/mp4" | "video/webm",
                sessionKey: formatMediaSessionKey({
                  vaultEpoch: ctx.vaultEpoch,
                  vaultInstanceKey: ctx.vaultInstanceKey,
                }),
                probeToken,
              },
              sha256: stored.sha256,
              vaultDir: ctx.vaultDir,
              cacheDir: ctx.cacheDir,
              extraSizes: [96, 240, 960],
            });
          } else {
            thumbResult = await inspectAndGenerateThumb({
              source: bytes,
              sha256: stored.sha256,
              vaultDir: ctx.vaultDir,
              cacheDir: ctx.cacheDir,
              extraSizes: [96, 240],
            });
          }
        } finally {
          if (probeToken) {
            this.revokeBlobProbeToken(probeToken);
          }
        }

        const id = `insp_${crypto.randomBytes(8).toString("hex")}`;
        const now = new Date().toISOString();
        const fallbackTitle = derivedName || `Inspiration ${stored.sha256.slice(0, 8)}`;
        const mediaKind = isVideo
          ? "video"
          : (thumbResult.mediaKind ?? (format.mimeType === "image/gif" ? "gif" : "image"));

        const meta = InspirationMetaSchema.parse({
          id,
          instanceUid: crypto.randomUUID(),
          blobSha256: stored.sha256,
          mimeType: stored.mimeType,
          ext: stored.ext,
          sizeBytes: stored.sizeBytes,
          width: thumbResult.width,
          height: thumbResult.height,
          mediaKind,
          durationMs: thumbResult.durationMs,
          frameCount: thumbResult.frameCount,
          posterSha256: isVideo ? thumbResult.posterSha256 : undefined,
          hasAudio: isVideo ? thumbResult.hasAudio : undefined,
          title: input.title ?? fallbackTitle,
          notes: input.notes ?? "",
          sourcePageUrl: input.sourcePageUrl,
          sourceImageUrl: input.sourceImageUrl,
          captureSource: input.captureSource,
          boardSlugs: [...new Set(input.boardSlugs)],
          tags: [...new Set(input.tags)],
          dimensions: input.dimensions.length > 0 ? [...new Set(input.dimensions)] : undefined,
          excludedFromTaste: input.excludedFromTaste,
          paletteOklch: thumbResult.paletteOklch,
          isDemo: input.isDemo,
          status: "active",
          trashedAt: null,
          createdAt: now,
          updatedAt: now,
        });

        await this.options.testHooks?.beforeImportMetaCommit?.({
          vaultDir: ctx.vaultDir,
          id,
          sha256: stored.sha256,
        });

        const metaPath = assertSafeDirectChildEntry(
          ctx.vaultDir,
          ["inspirations", "meta"],
          `${id}.json`,
        );
        await writeJsonAtomic(metaPath, meta, { rootDir: ctx.vaultDir });
        metaCommitted = true;
        await ctx.indexManager.syncInspirationFile(meta, metaPath);
        ctx.ownedBlobShas.add(meta.blobSha256);
        this.warmThumbLruFromGeneration(ctx, stored.sha256, thumbResult);

        const tasteSetup = await this.maybeAutoCreatePersonalTasteBestEffort(ctx, meta);
        this.setContextDirtyState(ctx, tasteSetup.failed);
        const createdPersonalTaste = tasteSetup.taste;

        const latestCounts = ctx.indexManager.getCounts();
        const latestScopeCounts = ctx.indexManager.getScopeCounts();
        this.emitVaultEvent(ctx, {
          type: "inspiration:created",
          ...this.createEventBase(ctx),
          entity: "inspiration",
          action: "created",
          id: meta.id,
          inspiration: toInspirationListItem(meta, false),
          counts: latestCounts,
          scopeCounts: latestScopeCounts,
          requiresFullRefresh: false,
        });
        if (createdPersonalTaste) {
          this.emitVaultEvent(ctx, {
            type: "taste:upserted",
            ...this.createEventBase(ctx),
            entity: "taste",
            action: "created",
            slug: createdPersonalTaste.manifest.slug,
            taste: createdPersonalTaste.manifest,
            tasteSummary: createdPersonalTaste.manifest,
            counts: latestCounts,
            scopeCounts: latestScopeCounts,
            requiresFullRefresh: false,
          });
        }

        return {
          inspiration: meta,
          deduplicated: stored.deduplicated,
          thumbGenerated: thumbResult.generated,
        };
      } catch (err) {
        if (!metaCommitted && stored && !stored.deduplicated) {
          let cleanupOk = true;
          for (const size of [96, 240, 480, 960] as const) {
            try {
              const thumbPath = path.join(
                ctx.canonicalThumbsRoot,
                stored.sha256.slice(0, 2),
                `${stored.sha256}_${size}.webp`,
              );
              await removeFileIfExists(thumbPath);
            } catch {
              cleanupOk = false;
            }
          }
          try {
            await removeFileIfExists(stored.absPath);
            await fsp.rmdir(path.dirname(stored.absPath)).catch(() => undefined);
            const thumbsRoot = path.join(ctx.cacheDir, "thumbs");
            await fsp
              .rmdir(path.join(thumbsRoot, stored.sha256.slice(0, 2)))
              .catch(() => undefined);
            await fsp.rmdir(path.join(thumbsRoot, ".tmp")).catch(() => undefined);
          } catch {
            cleanupOk = false;
          }
          if (cleanupOk && !ctx.closed) {
            this.setContextDirtyState(ctx, false);
          }
        }
        if (ctx.needsReconcile && !ctx.closed) {
          this.setContextDirtyState(ctx, true);
        }
        throw err;
      }
    });
  }

  /**
   * [B4] Idempotent extension clip ingress backed by SSOT `clip-receipts/<clientClipId>.json`.
   * - Same `clientClipId` + same `sha256` -> idempotent replay returning existing inspiration
   * - Same `clientClipId` + different `sha256` -> throws `IDEMPOTENCY_KEY_CONFLICT`
   * - New `clientClipId` + matches live personal inspiration (`isDemo !== true && status !== "archived"`) -> deduplicated receipt
   * - Otherwise creates independent personal inspiration + `clip-receipt` + `[T-B1]` auto `my-taste` if first personal image
   */
  async importExtensionClip(
    rawInput: ImportExtensionClipInput,
  ): Promise<ImportExtensionClipResult> {
    const clientClipId = assertSafeId(rawInput.clientClipId, "clientClipId");
    const bytes = rawInput.bytes;
    if (bytes.byteLength > MAX_IMAGE_BYTES) {
      throw new BowerError("FILE_TOO_LARGE", `Image exceeds ${MAX_IMAGE_BYTES} bytes limit`, {
        sizeBytes: bytes.byteLength,
        maxBytes: MAX_IMAGE_BYTES,
      });
    }
    detectImageFormat(bytes);
    const actualSha256 = computeSha256(bytes);

    if (rawInput.expectedSha256 !== undefined) {
      const expected = assertSha256Hex(rawInput.expectedSha256, "expectedSha256");
      if (expected !== actualSha256) {
        throw new BowerError(
          "VALIDATION_ERROR",
          "Extension clip SHA-256 mismatch against transmitted bytes",
          { expectedSha256: expected, actualSha256 },
        );
      }
    }

    return this.runWithContextLock(async (ctx) => {
      if (rawInput.expectedSession) {
        this.assertSessionMatches(ctx, rawInput.expectedSession);
      }
      rawInput.assertBeforeCommit?.();
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
        rawInput.assertBeforeCommit?.();
      }
      const receiptPath = assertSafeDirectChildEntry(
        ctx.vaultDir,
        ["inspirations", "clip-receipts"],
        `${clientClipId}.json`,
      );

      if (fs.existsSync(receiptPath)) {
        const existingReceipt = ClipReceiptSchema.parse(await readJsonFile(receiptPath));
        if (existingReceipt.contentSha256 !== actualSha256) {
          throw new BowerError(
            "IDEMPOTENCY_KEY_CONFLICT",
            `Idempotency key "${clientClipId}" already bound to different content digest`,
            {
              clientClipId,
              existingSha256: existingReceipt.contentSha256,
              incomingSha256: actualSha256,
            },
          );
        }
        const existingInsp = await this.getInspirationOnContext(ctx, existingReceipt.inspirationId);
        rawInput.assertBeforeCommit?.();
        await ctx.indexManager.syncClipReceiptFile(existingReceipt, receiptPath);
        return {
          inspiration: existingInsp,
          inspirationId: existingReceipt.inspirationId,
          receipt: existingReceipt,
          idempotentHit: true,
          alreadyExists: existingReceipt.outcome === "deduped_existing",
          outcome: existingReceipt.outcome,
          contentSha256: actualSha256,
          targetVaultInstanceKey: ctx.vaultInstanceKey,
          deduplicated: true,
          thumbGenerated: false,
        };
      }

      const liveMatchCandidate =
        ctx.indexManager.findActivePersonalInspirationByBlobSha256(actualSha256);
      if (liveMatchCandidate) {
        const verifiedExisting = await this.getInspirationOnContext(ctx, liveMatchCandidate.id);
        if (
          verifiedExisting &&
          verifiedExisting.isDemo !== true &&
          verifiedExisting.status !== "archived"
        ) {
          rawInput.assertBeforeCommit?.();
          const prevNeedsReconcile = ctx.needsReconcile;
          const now = new Date().toISOString();
          const receipt = ClipReceiptSchema.parse({
            schemaVersion: 1,
            clientClipId,
            contentSha256: actualSha256,
            outcome: "deduped_existing",
            inspirationId: verifiedExisting.id,
            createdAt: now,
          });
          const expectedDedupReceiptPath = assertSafeDirectChildEntry(
            ctx.vaultDir,
            ["inspirations", "clip-receipts"],
            `${receipt.clientClipId}.json`,
          );
          try {
            await this.writeClipReceiptOnContext(ctx, receipt, {
              beforeRenameAttempt: rawInput.assertBeforeCommit,
              onBeforeAtomicWrite: () => {
                rawInput.assertBeforeCommit?.();
                this.setContextDirtyState(ctx, true);
              },
            });
          } catch (err) {
            if (
              BowerError.isBowerError(err) &&
              err.code === "BRIDGE_AUTH_FAILED" &&
              !fs.existsSync(expectedDedupReceiptPath)
            ) {
              this.setContextDirtyState(ctx, prevNeedsReconcile);
            }
            throw err;
          }
          this.setContextDirtyState(ctx, false);
          return {
            inspiration: verifiedExisting,
            inspirationId: verifiedExisting.id,
            receipt,
            idempotentHit: false,
            alreadyExists: true,
            outcome: "deduped_existing",
            contentSha256: actualSha256,
            targetVaultInstanceKey: ctx.vaultInstanceKey,
            deduplicated: true,
            thumbGenerated: false,
          };
        }
      }

      rawInput.assertBeforeCommit?.();
      const prevNeedsReconcile = ctx.needsReconcile;
      let createdFreshBlobPath: string | null = null;
      let createdFreshThumbPaths: string[] = [];
      let targetMetaPath: string | null = null;
      let metaCommitted = false;

      try {
        const stored = await ctx.casStore.putBlob(bytes);
        if (!stored.deduplicated) {
          createdFreshBlobPath = stored.absPath;
        }
        rawInput.assertBeforeCommit?.();

        const thumbResult = await inspectAndGenerateThumb({
          source: bytes,
          sha256: stored.sha256,
          vaultDir: ctx.vaultDir,
          cacheDir: ctx.cacheDir,
          extraSizes: [96, 240],
        });
        createdFreshThumbPaths =
          thumbResult.generatedPaths ?? (thumbResult.generated ? [thumbResult.thumbPath] : []);
        rawInput.assertBeforeCommit?.();

        const id = `insp_${crypto.randomBytes(8).toString("hex")}`;
        const now = new Date().toISOString();
        const derivedName = rawInput.fileName
          ? path.basename(rawInput.fileName, path.extname(rawInput.fileName))
          : undefined;
        const fallbackTitle = derivedName?.trim() || `Web Clip ${stored.sha256.slice(0, 8)}`;

        const meta = InspirationMetaSchema.parse({
          id,
          instanceUid: crypto.randomUUID(),
          blobSha256: stored.sha256,
          mimeType: stored.mimeType,
          ext: stored.ext,
          sizeBytes: stored.sizeBytes,
          width: thumbResult.width,
          height: thumbResult.height,
          title: rawInput.title?.trim() || fallbackTitle,
          notes: rawInput.notes ?? "",
          sourcePageUrl: rawInput.sourcePageUrl,
          sourceImageUrl: rawInput.sourceImageUrl,
          captureSource: "extension",
          boardSlugs: [...new Set(rawInput.boardSlugs ?? [])],
          tags: [...new Set(rawInput.tags ?? [])],
          dimensions:
            rawInput.dimensions && rawInput.dimensions.length > 0
              ? [...new Set(rawInput.dimensions)]
              : undefined,
          clientClipId,
          paletteOklch: thumbResult.paletteOklch,
          isDemo: false,
          status: "active",
          trashedAt: null,
          createdAt: now,
          updatedAt: now,
        });

        const metaPath = assertSafeDirectChildEntry(
          ctx.vaultDir,
          ["inspirations", "meta"],
          `${id}.json`,
        );
        targetMetaPath = metaPath;
        await this.options.testHooks?.beforeImportMetaCommit?.({
          vaultDir: ctx.vaultDir,
          id,
          sha256: stored.sha256,
        });
        rawInput.assertBeforeCommit?.();

        this.setContextDirtyState(ctx, true);
        await writeJsonAtomic(metaPath, meta, {
          rootDir: ctx.vaultDir,
          beforeRenameAttempt: rawInput.assertBeforeCommit,
        });
        metaCommitted = true;

        const receipt = ClipReceiptSchema.parse({
          schemaVersion: 1,
          clientClipId,
          contentSha256: actualSha256,
          outcome: "created",
          inspirationId: meta.id,
          createdAt: now,
        });
        await this.writeClipReceiptOnContext(ctx, receipt);
        await ctx.indexManager.syncInspirationFile(meta, metaPath);
        ctx.ownedBlobShas.add(meta.blobSha256);

        const tasteSetup = await this.maybeAutoCreatePersonalTasteBestEffort(ctx, meta);
        this.setContextDirtyState(ctx, tasteSetup.failed);
        const createdPersonalTaste = tasteSetup.taste;
        this.warmThumbLruFromGeneration(ctx, stored.sha256, thumbResult);

        const latestCounts = ctx.indexManager.getCounts();
        const latestScopeCounts = ctx.indexManager.getScopeCounts();
        this.emitVaultEvent(ctx, {
          type: "inspiration:created",
          ...this.createEventBase(ctx),
          entity: "inspiration",
          action: "created",
          id: meta.id,
          inspiration: toInspirationListItem(meta, false),
          counts: latestCounts,
          scopeCounts: latestScopeCounts,
          requiresFullRefresh: false,
        });
        if (createdPersonalTaste) {
          this.emitVaultEvent(ctx, {
            type: "taste:upserted",
            ...this.createEventBase(ctx),
            entity: "taste",
            action: "created",
            slug: createdPersonalTaste.manifest.slug,
            taste: createdPersonalTaste.manifest,
            tasteSummary: createdPersonalTaste.manifest,
            counts: latestCounts,
            scopeCounts: latestScopeCounts,
            requiresFullRefresh: false,
          });
        }

        return {
          inspiration: meta,
          inspirationId: meta.id,
          receipt,
          idempotentHit: false,
          alreadyExists: false,
          outcome: "created",
          contentSha256: actualSha256,
          targetVaultInstanceKey: ctx.vaultInstanceKey,
          deduplicated: stored.deduplicated,
          thumbGenerated: thumbResult.generated,
          createdPersonalTaste,
        };
      } catch (err) {
        if (!metaCommitted) {
          if (
            BowerError.isBowerError(err) &&
            err.code === "BRIDGE_AUTH_FAILED" &&
            (!targetMetaPath || !fs.existsSync(targetMetaPath))
          ) {
            this.setContextDirtyState(ctx, prevNeedsReconcile);
          }
          if (createdFreshBlobPath) {
            await removeFileIfExists(createdFreshBlobPath).catch(() => undefined);
          }
          for (const createdThumbPath of createdFreshThumbPaths) {
            await removeFileIfExists(createdThumbPath).catch(() => undefined);
          }
        }
        if (ctx.needsReconcile && !ctx.closed) {
          this.setContextDirtyState(ctx, true);
        }
        throw err;
      }
    });
  }

  private async updateInspirationOnContext(
    ctx: VaultContext,
    rawInput: UpdateInspirationInput,
  ): Promise<InspirationMeta> {
    const input = UpdateInspirationInputSchema.parse(rawInput);
    const existing = await this.getInspirationOnContext(ctx, input.id);
    if (!existing) {
      throw new BowerError("INSPIRATION_NOT_FOUND", `Inspiration not found: ${input.id}`, {
        id: input.id,
      });
    }

    this.setContextDirtyState(ctx, true);
    const next = InspirationMetaSchema.parse({
      ...existing,
      instanceUid: existing.instanceUid ?? crypto.randomUUID(),
      title: input.title ?? existing.title,
      notes: input.notes ?? existing.notes,
      boardSlugs: input.boardSlugs ? [...new Set(input.boardSlugs)] : existing.boardSlugs,
      tags: input.tags ? [...new Set(input.tags)] : existing.tags,
      dimensions:
        input.dimensions !== undefined ? [...new Set(input.dimensions)] : existing.dimensions,
      excludedFromTaste: input.excludedFromTaste ?? existing.excludedFromTaste,
      paletteOklch: input.paletteOklch ?? existing.paletteOklch,
      status: input.status ?? existing.status,
      sourcePageUrl:
        input.sourcePageUrl === null ? undefined : (input.sourcePageUrl ?? existing.sourcePageUrl),
      sourceImageUrl:
        input.sourceImageUrl === null
          ? undefined
          : (input.sourceImageUrl ?? existing.sourceImageUrl),
      updatedAt: new Date().toISOString(),
    });

    const metaPath = assertSafeDirectChildEntry(
      ctx.vaultDir,
      ["inspirations", "meta"],
      `${next.id}.json`,
    );
    await writeJsonAtomic(metaPath, next, { rootDir: ctx.vaultDir });
    await ctx.indexManager.syncInspirationFile(next, metaPath);
    this.setContextDirtyState(ctx, false);

    this.emitVaultEvent(ctx, {
      type: "inspiration:updated",
      ...this.createEventBase(ctx),
      entity: "inspiration",
      action: "updated",
      id: next.id,
      inspiration: toInspirationListItem(next, false),
      counts: ctx.indexManager.getCounts(),
      scopeCounts: ctx.indexManager.getScopeCounts(),
      requiresFullRefresh: false,
    });
    return next;
  }

  async updateInspiration(rawInput: UpdateInspirationInput): Promise<InspirationMeta> {
    return this.runWriteWithContextLock((ctx) => this.updateInspirationOnContext(ctx, rawInput));
  }

  async batchUpdateInspirationDimensions(
    rawInput: BatchUpdateInspirationDimensionsInput,
  ): Promise<BatchUpdateInspirationDimensionsResult> {
    const input = BatchUpdateInspirationDimensionsInputSchema.parse(rawInput);
    return this.runWithContextLock(async (ctx) => {
      this.assertSessionMatches(ctx, input.session);
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }

      const uniqueIds = [...new Set(input.inspirationIds)];
      const existingItems: InspirationMeta[] = [];
      for (const id of uniqueIds) {
        const item = await this.getInspirationOnContext(ctx, id);
        if (!item) {
          throw new BowerError("INSPIRATION_NOT_FOUND", `Inspiration not found: ${id}`, { id });
        }
        existingItems.push(item);
      }

      this.setContextDirtyState(ctx, true);
      const targetDims = [...new Set(input.dimensions)];
      const targetSet = new Set(targetDims);
      const updatedItems: InspirationMeta[] = [];
      const now = new Date().toISOString();

      for (const existing of existingItems) {
        const curr = new Set(existing.dimensions ?? []);
        let nextDims: DimensionTag[];
        if (input.mode === "set") {
          nextDims = targetDims;
        } else if (input.mode === "add") {
          nextDims = [...new Set([...curr, ...targetDims])];
        } else {
          nextDims = [...curr].filter((d) => !targetSet.has(d));
        }

        const next = InspirationMetaSchema.parse({
          ...existing,
          instanceUid: existing.instanceUid ?? crypto.randomUUID(),
          dimensions: nextDims,
          updatedAt: now,
        });
        const metaPath = assertSafeDirectChildEntry(
          ctx.vaultDir,
          ["inspirations", "meta"],
          `${next.id}.json`,
        );
        await writeJsonAtomic(metaPath, next, { rootDir: ctx.vaultDir });
        await ctx.indexManager.syncInspirationFile(next, metaPath);
        updatedItems.push(next);
      }

      this.setContextDirtyState(ctx, false);
      const latestCounts = ctx.indexManager.getCounts();
      const latestScopeCounts = ctx.indexManager.getScopeCounts();
      if (updatedItems.length <= 20) {
        const base = this.createEventBase(ctx);
        for (const updated of updatedItems) {
          this.emitVaultEvent(ctx, {
            type: "inspiration:updated",
            ...base,
            entity: "inspiration",
            action: "updated",
            id: updated.id,
            inspiration: toInspirationListItem(updated, false),
            counts: latestCounts,
            scopeCounts: latestScopeCounts,
            requiresFullRefresh: false,
          });
        }
      } else {
        this.emitVaultEvent(ctx, {
          type: "entity-mutation",
          ...this.createEventBase(ctx),
          entity: "inspiration",
          action: "batch-updated",
          counts: latestCounts,
          scopeCounts: latestScopeCounts,
          requiresFullRefresh: true,
        });
      }

      return {
        updatedIds: updatedItems.map((i) => i.id),
        inspirations: updatedItems,
      };
    });
  }

  /**
   * [B3] Persists AI visual analysis onto a non-demo inspiration after strictly validating
   * the session binding and `expectedInstanceUid`.
   */
  async applyInspirationAiAnalysis(
    rawInput: ApplyInspirationAiAnalysisInput,
  ): Promise<InspirationMeta> {
    const input = ApplyInspirationAiAnalysisInputSchema.parse(rawInput);
    return this.runWithContextLock(async (ctx) => {
      this.assertSessionMatches(ctx, input.session);
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }
      const existing = await this.getInspirationOnContext(ctx, input.inspirationId);
      if (!existing) {
        throw new BowerError(
          "INSPIRATION_NOT_FOUND",
          `Inspiration not found: ${input.inspirationId}`,
          { id: input.inspirationId },
        );
      }
      if (existing.isDemo === true) {
        throw new BowerError(
          "DEMO_ASSET_READONLY_FOR_AI",
          `Demo inspiration "${existing.id}" cannot accept AI analysis`,
          { id: existing.id },
        );
      }
      if (!existing.instanceUid || existing.instanceUid !== input.expectedInstanceUid) {
        throw new BowerError(
          "ENTITY_INSTANCE_MISMATCH",
          `Inspiration "${existing.id}" instanceUid mismatch`,
          {
            id: existing.id,
            expectedInstanceUid: input.expectedInstanceUid,
            actualInstanceUid: existing.instanceUid ?? null,
          },
        );
      }

      this.setContextDirtyState(ctx, true);
      const mergedTags = input.mergeSuggestedTags
        ? [...new Set([...existing.tags, ...input.aiAnalysis.suggestedTags])]
        : existing.tags;
      const mergedDimensions = input.mergeSuggestedDimensions
        ? [...new Set([...(existing.dimensions ?? []), ...input.aiAnalysis.suggestedDimensions])]
        : existing.dimensions;

      const next = InspirationMetaSchema.parse({
        ...existing,
        tags: mergedTags,
        dimensions:
          mergedDimensions && mergedDimensions.length > 0 ? mergedDimensions : existing.dimensions,
        aiAnalysis: input.aiAnalysis,
        updatedAt: new Date().toISOString(),
      });

      const metaPath = assertSafeDirectChildEntry(
        ctx.vaultDir,
        ["inspirations", "meta"],
        `${next.id}.json`,
      );
      await writeJsonAtomic(metaPath, next, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncInspirationFile(next, metaPath);
      this.setContextDirtyState(ctx, false);

      this.emitVaultEvent(ctx, {
        type: "inspiration:updated",
        ...this.createEventBase(ctx),
        entity: "inspiration",
        action: "updated",
        id: next.id,
        inspiration: toInspirationListItem(next, false),
        counts: ctx.indexManager.getCounts(),
        scopeCounts: ctx.indexManager.getScopeCounts(),
        requiresFullRefresh: false,
      });
      return next;
    });
  }

  async deleteInspiration(options: {
    id: string;
    collectGarbage?: boolean;
  }): Promise<{ deletedId: string; removedBlobCount: number }> {
    const safeId = assertSafeId(options.id, "inspirationId");
    return this.runWriteWithContextLock(async (ctx) => {
      const metaPath = assertSafeDirectChildEntry(
        ctx.vaultDir,
        ["inspirations", "meta"],
        `${safeId}.json`,
      );
      const removedBlobSha = ctx.indexManager.getInspirationBlobSha256(safeId);
      this.setContextDirtyState(ctx, true);
      const removed = await removeFileIfExists(metaPath);
      if (!removed) {
        this.setContextDirtyState(ctx, false);
        throw new BowerError("INSPIRATION_NOT_FOUND", `Inspiration not found: ${safeId}`, {
          id: safeId,
        });
      }

      ctx.indexManager.removeInspiration(safeId);
      if (removedBlobSha && !ctx.indexManager.hasInspirationWithBlobSha256(removedBlobSha)) {
        ctx.ownedBlobShas.delete(removedBlobSha);
        this.invalidateMediaCachesForSha(ctx.vaultInstanceKey, removedBlobSha, ctx.vaultEpoch);
      }

      let removedBlobCount = 0;
      if (options.collectGarbage ?? true) {
        const gc = await ctx.casStore.collectGarbage({ cacheDir: ctx.cacheDir });
        removedBlobCount = gc.removedBlobCount;
        for (const sha of gc.removedBlobs) {
          ctx.ownedBlobShas.delete(sha);
          this.invalidateMediaCachesForSha(ctx.vaultInstanceKey, sha, ctx.vaultEpoch);
        }
      }

      this.setContextDirtyState(ctx, false);
      this.emitVaultEvent(ctx, {
        type: "inspiration:deleted",
        ...this.createEventBase(ctx),
        entity: "inspiration",
        action: "deleted",
        id: safeId,
        counts: ctx.indexManager.getCounts(),
        scopeCounts: ctx.indexManager.getScopeCounts(),
        requiresFullRefresh: false,
      });

      return {
        deletedId: safeId,
        removedBlobCount,
      };
    });
  }

  async trashInspiration(id: string): Promise<InspirationMeta> {
    const safeId = assertSafeId(id, "inspirationId");
    return this.runWriteWithContextLock(async (ctx) => {
      const existing = await this.getInspirationOnContext(ctx, safeId);
      if (!existing) {
        throw new BowerError("INSPIRATION_NOT_FOUND", `Inspiration not found: ${safeId}`, {
          id: safeId,
        });
      }
      const now = new Date().toISOString();
      const next = InspirationMetaSchema.parse({
        ...existing,
        trashedAt: existing.trashedAt ?? now,
        updatedAt: now,
      });
      this.setContextDirtyState(ctx, true);
      const metaPath = assertSafeDirectChildEntry(
        ctx.vaultDir,
        ["inspirations", "meta"],
        `${next.id}.json`,
      );
      await writeJsonAtomic(metaPath, next, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncInspirationFile(next, metaPath);
      this.setContextDirtyState(ctx, false);

      this.emitVaultEvent(ctx, {
        type: "inspiration:updated",
        ...this.createEventBase(ctx),
        entity: "inspiration",
        action: "updated",
        id: next.id,
        inspiration: toInspirationListItem(next, false),
        counts: ctx.indexManager.getCounts(),
        scopeCounts: ctx.indexManager.getScopeCounts(),
        requiresFullRefresh: false,
      });
      return next;
    });
  }

  async restoreInspiration(id: string): Promise<InspirationMeta> {
    const safeId = assertSafeId(id, "inspirationId");
    return this.runWriteWithContextLock(async (ctx) => {
      const existing = await this.getInspirationOnContext(ctx, safeId);
      if (!existing) {
        throw new BowerError("INSPIRATION_NOT_FOUND", `Inspiration not found: ${safeId}`, {
          id: safeId,
        });
      }
      const now = new Date().toISOString();
      const next = InspirationMetaSchema.parse({
        ...existing,
        trashedAt: null,
        updatedAt: now,
      });
      this.setContextDirtyState(ctx, true);
      const metaPath = assertSafeDirectChildEntry(
        ctx.vaultDir,
        ["inspirations", "meta"],
        `${next.id}.json`,
      );
      await writeJsonAtomic(metaPath, next, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncInspirationFile(next, metaPath);
      this.setContextDirtyState(ctx, false);

      this.emitVaultEvent(ctx, {
        type: "inspiration:updated",
        ...this.createEventBase(ctx),
        entity: "inspiration",
        action: "updated",
        id: next.id,
        inspiration: toInspirationListItem(next, false),
        counts: ctx.indexManager.getCounts(),
        scopeCounts: ctx.indexManager.getScopeCounts(),
        requiresFullRefresh: false,
      });
      return next;
    });
  }

  async trash(id: string): Promise<InspirationMeta> {
    return this.trashInspiration(id);
  }

  async restore(id: string): Promise<InspirationMeta> {
    return this.restoreInspiration(id);
  }

  async emptyTrash(): Promise<{
    removedIds: string[];
    clearedCount: number;
    removedBlobCount: number;
  }> {
    return this.runWriteWithContextLock(async (ctx) => {
      const trashed = ctx.indexManager.listTrashedInspirations();
      if (trashed.length === 0) {
        return { removedIds: [], clearedCount: 0, removedBlobCount: 0 };
      }
      this.setContextDirtyState(ctx, true);
      const removedIds: string[] = [];
      const removedShas = new Set<string>();
      for (const item of trashed) {
        const metaPath = assertSafeDirectChildEntry(
          ctx.vaultDir,
          ["inspirations", "meta"],
          `${item.id}.json`,
        );
        await removeFileIfExists(metaPath);
        ctx.indexManager.removeInspiration(item.id);
        removedIds.push(item.id);
        removedShas.add(item.blobSha256);
      }

      for (const sha of removedShas) {
        if (!ctx.indexManager.hasInspirationWithBlobSha256(sha)) {
          ctx.ownedBlobShas.delete(sha);
          this.invalidateMediaCachesForSha(ctx.vaultInstanceKey, sha, ctx.vaultEpoch);
        }
      }

      const gc = await ctx.casStore.collectGarbage({ cacheDir: ctx.cacheDir });
      for (const sha of gc.removedBlobs) {
        ctx.ownedBlobShas.delete(sha);
        this.invalidateMediaCachesForSha(ctx.vaultInstanceKey, sha, ctx.vaultEpoch);
      }
      this.refreshOwnedBlobShas(ctx);
      this.setContextDirtyState(ctx, false);

      const counts = ctx.indexManager.getCounts();
      const scopeCounts = ctx.indexManager.getScopeCounts();
      const base = this.createEventBase(ctx);
      for (const id of removedIds) {
        this.emitVaultEvent(ctx, {
          type: "inspiration:deleted",
          ...base,
          entity: "inspiration",
          action: "deleted",
          id,
          counts,
          scopeCounts,
          requiresFullRefresh: false,
        });
      }

      return {
        removedIds,
        clearedCount: removedIds.length,
        removedBlobCount: gc.removedBlobCount,
      };
    });
  }

  listBoards(): BoardEntity[] {
    const ctx = this.requireActiveContext();
    return ctx.indexManager.listBoards();
  }

  private async getBoardOnContext(ctx: VaultContext, slug: string): Promise<BoardEntity | null> {
    const safeSlug = assertSafeSlug(slug, "boardSlug");
    const boardPath = assertSafeDirectChildEntry(ctx.vaultDir, "boards", `${safeSlug}.json`);
    if (!fs.existsSync(boardPath)) {
      return null;
    }
    const parsed = BoardEntitySchema.parse(await readJsonFile(boardPath));
    return { ...parsed, parentId: parsed.parentId ?? null };
  }

  async getBoard(slug: string): Promise<BoardEntity | null> {
    const ctx = this.requireActiveContext();
    return this.getBoardOnContext(ctx, slug);
  }

  private async assertValidBoardParent(
    ctx: VaultContext,
    slug: string,
    parentId: string | null,
  ): Promise<void> {
    if (parentId === null) {
      return;
    }
    if (parentId === slug) {
      throw new BowerError("VALIDATION_ERROR", "Board cannot be its own parent", {
        slug,
        parentId,
      });
    }
    const visited = new Set<string>([slug]);
    let cursor: string | null = parentId;
    while (cursor) {
      if (visited.has(cursor)) {
        throw new BowerError("VALIDATION_ERROR", "Board parent cycle detected", {
          slug,
          parentId,
        });
      }
      visited.add(cursor);
      const parent = await this.getBoardOnContext(ctx, cursor);
      if (!parent) {
        throw new BowerError("BOARD_NOT_FOUND", `Parent board not found: ${cursor}`, {
          slug,
          parentId: cursor,
        });
      }
      cursor = parent.parentId ?? null;
    }
  }

  async createBoard(rawInput: CreateBoardInput): Promise<BoardEntity> {
    const input = CreateBoardInputSchema.parse(rawInput);
    return this.runWriteWithContextLock(async (ctx) => {
      const existing = await this.getBoardOnContext(ctx, input.slug);
      if (existing) {
        throw new BowerError("VERSION_CONFLICT", `Board already exists: ${input.slug}`, {
          slug: input.slug,
        });
      }
      const parentId = input.parentId ?? null;
      await this.assertValidBoardParent(ctx, input.slug, parentId);
      this.setContextDirtyState(ctx, true);
      const now = new Date().toISOString();
      const board = BoardEntitySchema.parse({
        slug: input.slug,
        name: input.name,
        description: input.description,
        parentId,
        isDemo: input.isDemo,
        createdAt: now,
        updatedAt: now,
      });
      const boardPath = assertSafeDirectChildEntry(ctx.vaultDir, "boards", `${board.slug}.json`);
      await writeJsonAtomic(boardPath, board, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncBoardFile(board, boardPath);
      this.setContextDirtyState(ctx, false);
      this.emitVaultEvent(ctx, {
        type: "board:upserted",
        ...this.createEventBase(ctx),
        entity: "board",
        action: "created",
        slug: board.slug,
        board,
        counts: ctx.indexManager.getCounts(),
        scopeCounts: ctx.indexManager.getScopeCounts(),
        requiresFullRefresh: false,
      });
      return board;
    });
  }

  async updateBoard(rawInput: UpdateBoardInput): Promise<BoardEntity> {
    const input = UpdateBoardInputSchema.parse(rawInput);
    const rawParentProvided =
      typeof rawInput === "object" &&
      rawInput !== null &&
      "parentId" in rawInput &&
      (rawInput as { parentId?: unknown }).parentId !== undefined;
    return this.runWriteWithContextLock(async (ctx) => {
      const existing = await this.getBoardOnContext(ctx, input.slug);
      if (!existing) {
        throw new BowerError("BOARD_NOT_FOUND", `Board not found: ${input.slug}`, {
          slug: input.slug,
        });
      }
      const parentId = rawParentProvided ? (input.parentId ?? null) : (existing.parentId ?? null);
      await this.assertValidBoardParent(ctx, input.slug, parentId);
      this.setContextDirtyState(ctx, true);
      const board = BoardEntitySchema.parse({
        ...existing,
        name: input.name ?? existing.name,
        description: input.description ?? existing.description,
        parentId,
        isDemo: input.isDemo ?? existing.isDemo,
        updatedAt: new Date().toISOString(),
      });
      const boardPath = assertSafeDirectChildEntry(ctx.vaultDir, "boards", `${board.slug}.json`);
      await writeJsonAtomic(boardPath, board, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncBoardFile(board, boardPath);
      this.setContextDirtyState(ctx, false);
      this.emitVaultEvent(ctx, {
        type: "board:upserted",
        ...this.createEventBase(ctx),
        entity: "board",
        action: "updated",
        slug: board.slug,
        board,
        counts: ctx.indexManager.getCounts(),
        scopeCounts: ctx.indexManager.getScopeCounts(),
        requiresFullRefresh: false,
      });
      return board;
    });
  }

  async upsertBoard(rawInput: UpsertBoardInput): Promise<BoardEntity> {
    const input = UpsertBoardInputSchema.parse(rawInput);
    return this.runWriteWithContextLock(async (ctx) => {
      const existing = await this.getBoardOnContext(ctx, input.slug);
      const parentId = input.parentId !== undefined ? input.parentId : (existing?.parentId ?? null);
      await this.assertValidBoardParent(ctx, input.slug, parentId);
      this.setContextDirtyState(ctx, true);
      const now = new Date().toISOString();

      const board = BoardEntitySchema.parse({
        slug: input.slug,
        name: input.name,
        description: input.description ?? existing?.description,
        parentId,
        isDemo: input.isDemo ?? existing?.isDemo,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });

      const boardPath = assertSafeDirectChildEntry(ctx.vaultDir, "boards", `${board.slug}.json`);
      await writeJsonAtomic(boardPath, board, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncBoardFile(board, boardPath);
      this.setContextDirtyState(ctx, false);

      this.emitVaultEvent(ctx, {
        type: "board:upserted",
        ...this.createEventBase(ctx),
        entity: "board",
        action: existing ? "updated" : "created",
        slug: board.slug,
        board,
        counts: ctx.indexManager.getCounts(),
        scopeCounts: ctx.indexManager.getScopeCounts(),
        requiresFullRefresh: false,
      });
      return board;
    });
  }

  /**
   * Removes a board idempotently: validates SSOT has no conflict copies, patches formal
   * inspiration files (`boardSlugs` + `updatedAt` only), and deletes `boards/<slug>.json` last.
   */
  async deleteBoard(slug: string): Promise<{ deletedSlug: string }> {
    const safeSlug = assertSafeSlug(slug, "boardSlug");
    return this.runWriteWithContextLock(async (ctx) => {
      const boardPath = assertSafeDirectChildEntry(ctx.vaultDir, "boards", `${safeSlug}.json`);
      if (!fs.existsSync(boardPath)) {
        throw new BowerError("BOARD_NOT_FOUND", `Board not found: ${safeSlug}`, {
          slug: safeSlug,
        });
      }

      const allBoards = await this.readAllBoardsFromSsot(ctx.vaultDir);
      const deletedBoard = allBoards.find((board) => board.slug === safeSlug) ?? null;
      const directChildren = allBoards.filter((board) => board.parentId === safeSlug);
      const allInspirations = await this.readAllInspirationsFromSsot(ctx.vaultDir);
      this.setContextDirtyState(ctx, true);

      const reparentedBoards: Array<ReturnType<typeof BoardEntitySchema.parse>> = [];
      for (const child of directChildren) {
        const nextChild = BoardEntitySchema.parse({
          ...child,
          parentId: deletedBoard?.parentId ?? null,
          updatedAt: new Date().toISOString(),
        });
        const childPath = assertSafeDirectChildEntry(
          ctx.vaultDir,
          "boards",
          `${nextChild.slug}.json`,
        );
        await writeJsonAtomic(childPath, nextChild, { rootDir: ctx.vaultDir });
        await ctx.indexManager.syncBoardFile(nextChild, childPath);
        reparentedBoards.push(nextChild);
      }

      let refIndex = 0;
      for (const insp of allInspirations) {
        if (!insp.boardSlugs.includes(safeSlug)) {
          continue;
        }
        await this.options.testHooks?.beforeBoardRefUpdate?.({
          slug: safeSlug,
          inspirationId: insp.id,
          index: refIndex,
        });

        const metaPath = assertSafeDirectChildEntry(
          ctx.vaultDir,
          ["inspirations", "meta"],
          `${insp.id}.json`,
        );
        const formal = InspirationMetaSchema.parse(await readJsonFile(metaPath));
        if (formal.id !== insp.id) {
          throw new BowerError(
            "VAULT_CONFLICT_DETECTED",
            `Formal metadata mismatch for ${insp.id}`,
            { expectedId: insp.id, actualId: formal.id },
          );
        }
        const next = InspirationMetaSchema.parse({
          ...formal,
          boardSlugs: formal.boardSlugs.filter((item) => item !== safeSlug),
          updatedAt: new Date().toISOString(),
        });
        await writeJsonAtomic(metaPath, next, { rootDir: ctx.vaultDir });

        await this.options.testHooks?.beforeBoardIndexSync?.({
          slug: safeSlug,
          inspirationId: insp.id,
          index: refIndex,
        });
        await ctx.indexManager.syncInspirationFile(next, metaPath);
        refIndex += 1;
      }

      if (
        ctx.indexManager.listInspirations({
          boardSlug: safeSlug,
          includeDemo: true,
          includeTrashed: true,
          limit: 1,
        }).length > 0
      ) {
        await ctx.indexManager.rebuildFromVault();
        this.refreshOwnedBlobShas(ctx);
      }

      await removeFileIfExists(boardPath);
      ctx.indexManager.removeBoard(safeSlug);
      this.setContextDirtyState(ctx, false);

      const eventBase = this.createEventBase(ctx);
      for (const reparented of reparentedBoards) {
        this.emitVaultEvent(ctx, {
          type: "board:upserted",
          ...eventBase,
          entity: "board",
          action: "updated",
          slug: reparented.slug,
          board: reparented,
          counts: ctx.indexManager.getCounts(),
          scopeCounts: ctx.indexManager.getScopeCounts(),
          requiresFullRefresh: false,
        });
      }
      this.emitVaultEvent(ctx, {
        type: "board:deleted",
        ...eventBase,
        entity: "board",
        action: "deleted",
        slug: safeSlug,
        counts: ctx.indexManager.getCounts(),
        scopeCounts: ctx.indexManager.getScopeCounts(),
        requiresFullRefresh: refIndex > 0 || reparentedBoards.length > 0,
      });

      return { deletedSlug: safeSlug };
    });
  }

  listTastes(): TasteManifest[] {
    const ctx = this.requireActiveContext();
    return ctx.indexManager.listTastes();
  }

  private async getTasteOnContext(ctx: VaultContext, slug: string): Promise<TasteDetail | null> {
    const safeSlug = assertSafeSlug(slug, "tasteSlug");
    const tasteDir = assertSafeDirectChildEntry(ctx.vaultDir, "tastes", safeSlug);
    const manifestPath = assertNoSymlinkAlongSegments(tasteDir, ["manifest.json"]);
    if (!fs.existsSync(manifestPath)) {
      return null;
    }

    const tokensPath = assertNoSymlinkAlongSegments(tasteDir, ["tokens.json"]);
    const designMdPath = assertNoSymlinkAlongSegments(tasteDir, ["DESIGN.md"]);
    const manifest = TasteManifestSchema.parse(await readJsonFile(manifestPath));
    const tokens = DesignTokensDtcgSchema.parse(
      normalizeLegacyDesignTokens(await readJsonFile(tokensPath)),
    );
    const designMd = fs.existsSync(designMdPath)
      ? await fsp.readFile(designMdPath, "utf8")
      : renderTasteDesignMd(manifest, tokens);

    return { manifest, tokens, designMd };
  }

  async getTaste(slug: string): Promise<TasteDetail | null> {
    const ctx = this.requireActiveContext();
    return this.getTasteOnContext(ctx, slug);
  }

  async upsertTaste(rawInput: UpsertTasteInput): Promise<TasteDetail> {
    const input = UpsertTasteInputSchema.parse(rawInput);
    return this.runWithContextLock(async (ctx) => {
      if (input.session) {
        this.assertSessionMatches(ctx, input.session);
      }
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }

      const existing = await this.getTasteOnContext(ctx, input.slug);
      if (input.createOnly && existing) {
        throw new BowerError(
          "VERSION_CONFLICT",
          `Taste "${input.slug}" already exists; createOnly refused overwrite`,
          {
            slug: input.slug,
            createOnly: true,
            actualVersion: existing.manifest.version,
          },
        );
      }
      if (input.expectedInstanceUid !== undefined) {
        if (!existing || existing.manifest.instanceUid !== input.expectedInstanceUid) {
          throw new BowerError(
            "ENTITY_INSTANCE_MISMATCH",
            `Taste "${input.slug}" instanceUid mismatch`,
            {
              slug: input.slug,
              expectedInstanceUid: input.expectedInstanceUid,
              actualInstanceUid: existing?.manifest.instanceUid ?? null,
            },
          );
        }
      }
      if (input.expectedVersion !== undefined) {
        if (!existing || existing.manifest.version !== input.expectedVersion) {
          throw new BowerError("VERSION_CONFLICT", `Taste "${input.slug}" version conflict`, {
            slug: input.slug,
            expectedVersion: input.expectedVersion,
            actualVersion: existing?.manifest.version ?? null,
          });
        }
      }

      this.setContextDirtyState(ctx, true);
      const now = new Date().toISOString();
      const tasteDir = assertSafeDirectChildEntry(ctx.vaultDir, "tastes", input.slug);

      if (existing) {
        const snapshotPath = assertNoSymlinkAlongSegments(tasteDir, [
          "history",
          `${formatHistoryTimestamp(now)}.json`,
        ]);
        await writeJsonAtomic(snapshotPath, existing.tokens, { rootDir: ctx.vaultDir });
      }

      const manifest = TasteManifestSchema.parse({
        slug: input.slug,
        instanceUid: existing?.manifest.instanceUid ?? crypto.randomUUID(),
        name: input.name,
        summary: input.summary,
        sourceInspirationIds: [...new Set(input.sourceInspirationIds)],
        tags: [...new Set(input.tags)],
        isDemo: input.isDemo ?? existing?.manifest.isDemo,
        swatchOverrides: input.swatchOverrides ?? existing?.manifest.swatchOverrides,
        version: existing ? existing.manifest.version + 1 : 1,
        createdAt: existing?.manifest.createdAt ?? now,
        updatedAt: now,
      });
      const tokens = DesignTokensDtcgSchema.parse(input.tokens);
      const designMd = renderTasteDesignMd(manifest, tokens, existing?.designMd, input.customNotes);

      const manifestPath = assertNoSymlinkAlongSegments(tasteDir, ["manifest.json"]);
      const tokensPath = assertNoSymlinkAlongSegments(tasteDir, ["tokens.json"]);
      const designMdPath = assertNoSymlinkAlongSegments(tasteDir, ["DESIGN.md"]);

      await writeJsonAtomic(manifestPath, manifest, { rootDir: ctx.vaultDir });
      await writeJsonAtomic(tokensPath, tokens, { rootDir: ctx.vaultDir });
      await writeFileAtomic(designMdPath, designMd, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncTasteFile(manifest, manifestPath);
      this.setContextDirtyState(ctx, false);

      this.emitVaultEvent(ctx, {
        type: "taste:upserted",
        ...this.createEventBase(ctx),
        entity: "taste",
        action: existing ? "updated" : "created",
        slug: manifest.slug,
        taste: manifest,
        tasteSummary: manifest,
        counts: ctx.indexManager.getCounts(),
        requiresFullRefresh: false,
      });

      return { manifest, tokens, designMd };
    });
  }

  /**
   * [B3] Applies an AI taste distillation proposal with strict session, demo-readonly,
   * `instanceUid`, and optimistic `version` locking.
   */
  async applyTasteAiProposal(rawInput: ApplyTasteAiProposalInput): Promise<TasteDetail> {
    const input = ApplyTasteAiProposalInputSchema.parse(rawInput);
    return this.runWithContextLock(async (ctx) => {
      this.assertSessionMatches(ctx, input.session);
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }

      const existing = await this.getTasteOnContext(ctx, input.slug);
      if (!existing) {
        throw new BowerError("TASTE_NOT_FOUND", `Taste not found: ${input.slug}`, {
          slug: input.slug,
        });
      }
      if (existing.manifest.isDemo === true) {
        throw new BowerError(
          "DEMO_ASSET_READONLY_FOR_AI",
          `Demo taste "${input.slug}" cannot accept AI proposals`,
          { slug: input.slug },
        );
      }
      if (
        !existing.manifest.instanceUid ||
        existing.manifest.instanceUid !== input.expectedInstanceUid
      ) {
        throw new BowerError(
          "ENTITY_INSTANCE_MISMATCH",
          `Taste "${input.slug}" instanceUid mismatch`,
          {
            slug: input.slug,
            expectedInstanceUid: input.expectedInstanceUid,
            actualInstanceUid: existing.manifest.instanceUid ?? null,
          },
        );
      }
      if (existing.manifest.version !== input.expectedVersion) {
        throw new BowerError("VERSION_CONFLICT", `Taste "${input.slug}" version conflict`, {
          slug: input.slug,
          expectedVersion: input.expectedVersion,
          actualVersion: existing.manifest.version,
        });
      }

      this.setContextDirtyState(ctx, true);
      const now = new Date().toISOString();
      const tasteDir = assertSafeDirectChildEntry(ctx.vaultDir, "tastes", input.slug);
      const snapshotPath = assertNoSymlinkAlongSegments(tasteDir, [
        "history",
        `${formatHistoryTimestamp(now)}.json`,
      ]);
      await writeJsonAtomic(snapshotPath, existing.tokens, { rootDir: ctx.vaultDir });

      const nextManifest = TasteManifestSchema.parse({
        slug: existing.manifest.slug,
        instanceUid: existing.manifest.instanceUid,
        name: input.patch.name ?? existing.manifest.name,
        summary: input.patch.summary ?? existing.manifest.summary,
        sourceInspirationIds:
          input.patch.sourceInspirationIds !== undefined
            ? [...new Set(input.patch.sourceInspirationIds)]
            : existing.manifest.sourceInspirationIds,
        tags:
          input.patch.tags !== undefined ? [...new Set(input.patch.tags)] : existing.manifest.tags,
        isDemo: existing.manifest.isDemo,
        swatchOverrides:
          input.patch.swatchOverrides === null
            ? undefined
            : (input.patch.swatchOverrides ?? existing.manifest.swatchOverrides),
        version: existing.manifest.version + 1,
        createdAt: existing.manifest.createdAt,
        updatedAt: now,
      });

      const nextTokens = DesignTokensDtcgSchema.parse(input.patch.tokens);
      let designMd = renderTasteDesignMd(
        nextManifest,
        nextTokens,
        existing.designMd,
        input.patch.customNotes,
      );
      if (input.patch.personalDo !== undefined || input.patch.personalDont !== undefined) {
        designMd = updatePersonalRulesInDesignMd(designMd, {
          doRules: input.patch.personalDo ?? [],
          dontRules: input.patch.personalDont ?? [],
        });
      }

      const manifestPath = assertNoSymlinkAlongSegments(tasteDir, ["manifest.json"]);
      const tokensPath = assertNoSymlinkAlongSegments(tasteDir, ["tokens.json"]);
      const designMdPath = assertNoSymlinkAlongSegments(tasteDir, ["DESIGN.md"]);

      await writeJsonAtomic(manifestPath, nextManifest, { rootDir: ctx.vaultDir });
      await writeJsonAtomic(tokensPath, nextTokens, { rootDir: ctx.vaultDir });
      await writeFileAtomic(designMdPath, designMd, { rootDir: ctx.vaultDir });
      await ctx.indexManager.syncTasteFile(nextManifest, manifestPath);
      this.setContextDirtyState(ctx, false);

      this.emitVaultEvent(ctx, {
        type: "taste:upserted",
        ...this.createEventBase(ctx),
        entity: "taste",
        action: "updated",
        slug: nextManifest.slug,
        taste: nextManifest,
        tasteSummary: nextManifest,
        counts: ctx.indexManager.getCounts(),
        requiresFullRefresh: false,
      });

      return { manifest: nextManifest, tokens: nextTokens, designMd };
    });
  }

  async deleteTaste(slug: string): Promise<{ deletedSlug: string }> {
    const safeSlug = assertSafeSlug(slug, "tasteSlug");
    return this.runWriteWithContextLock(async (ctx) => {
      const tasteDir = assertSafeDirectChildEntry(ctx.vaultDir, "tastes", safeSlug);
      if (!fs.existsSync(tasteDir)) {
        throw new BowerError("TASTE_NOT_FOUND", `Taste not found: ${safeSlug}`, {
          slug: safeSlug,
        });
      }
      assertNotSymlinkDirectory(tasteDir);
      this.setContextDirtyState(ctx, true);
      await fsp.rm(tasteDir, { recursive: true, force: false });
      ctx.indexManager.removeTaste(safeSlug);
      this.setContextDirtyState(ctx, false);

      this.emitVaultEvent(ctx, {
        type: "taste:deleted",
        ...this.createEventBase(ctx),
        entity: "taste",
        action: "deleted",
        slug: safeSlug,
        counts: ctx.indexManager.getCounts(),
        requiresFullRefresh: false,
      });
      return { deletedSlug: safeSlug };
    });
  }

  listComponents(): ComponentMeta[] {
    const ctx = this.requireActiveContext();
    return ctx.indexManager.listComponents();
  }

  private async getComponentOnContext(
    ctx: VaultContext,
    slug: string,
  ): Promise<ComponentDetail | null> {
    const safeSlug = assertSafeSlug(slug, "componentSlug");
    const componentDir = assertSafeDirectChildEntry(ctx.vaultDir, "components", safeSlug);
    const metaPath = assertNoSymlinkAlongSegments(componentDir, ["meta.json"]);
    if (!fs.existsSync(metaPath)) {
      return null;
    }

    const codePath = assertNoSymlinkAlongSegments(componentDir, ["Component.tsx"]);
    const meta = ComponentMetaSchema.parse(await readJsonFile(metaPath));
    if (meta.slug !== safeSlug) {
      throw new BowerError(
        "VAULT_CONFLICT_DETECTED",
        `Component meta directory mismatch: components/${safeSlug}/meta.json has slug "${meta.slug}"`,
        {
          relPath: `components/${safeSlug}/meta.json`,
          expectedSlug: safeSlug,
          actualSlug: meta.slug,
        },
      );
    }
    const code = fs.existsSync(codePath) ? await fsp.readFile(codePath, "utf8") : "";
    return { meta, code };
  }

  async getComponent(
    slug: string,
    options?: { session?: VaultSessionRef },
  ): Promise<ComponentDetail | null> {
    const ctx = this.requireActiveContext();
    if (options?.session) {
      this.assertSessionMatches(ctx, options.session);
    }
    const detail = await this.getComponentOnContext(ctx, slug);
    if (options?.session) {
      const current = this.requireActiveContext();
      this.assertSessionMatches(current, options.session);
    }
    return detail;
  }

  async upsertComponent(rawInput: UpsertComponentWithLockInput): Promise<ComponentDetail> {
    const { session, createOnly, expectedVersion, expectedInstanceUid, ...baseInput } = rawInput;
    assertOptionalExpectedLock({ expectedVersion, expectedInstanceUid });
    const input = UpsertComponentInputSchema.parse(baseInput);
    const effectiveRuntimeDeps = input.runtimeDeps;
    validateComponentSource(input.code, { runtimeDeps: effectiveRuntimeDeps });
    return this.runWriteWithContextLock(async (ctx) => {
      if (session) {
        this.assertSessionMatches(ctx, session);
      }
      const existing = await this.getComponentOnContext(ctx, input.slug);
      if (createOnly && existing) {
        throw new BowerError(
          "VERSION_CONFLICT",
          `Component "${input.slug}" already exists; createOnly refused overwrite`,
          {
            slug: input.slug,
            actualVersion: existing.meta.version,
          },
        );
      }
      if (expectedInstanceUid !== undefined) {
        if (!existing || existing.meta.instanceUid !== expectedInstanceUid) {
          throw new BowerError(
            "ENTITY_INSTANCE_MISMATCH",
            `Component "${input.slug}" instanceUid mismatch`,
            {
              slug: input.slug,
              expectedInstanceUid,
              actualInstanceUid: existing?.meta.instanceUid ?? null,
            },
          );
        }
      }
      if (expectedVersion !== undefined) {
        if (!existing || existing.meta.version !== expectedVersion) {
          throw new BowerError("VERSION_CONFLICT", `Component "${input.slug}" version conflict`, {
            slug: input.slug,
            expectedVersion,
            actualVersion: existing?.meta.version ?? null,
          });
        }
      }
      const mergedRuntimeDeps =
        input.runtimeDeps !== undefined
          ? [...new Set(input.runtimeDeps)]
          : existing?.meta.runtimeDeps;
      if (input.runtimeDeps === undefined && existing?.meta.runtimeDeps !== undefined) {
        validateComponentSource(input.code, { runtimeDeps: existing.meta.runtimeDeps });
      }
      const now = new Date().toISOString();
      const meta = ComponentMetaSchema.parse({
        slug: input.slug,
        instanceUid: existing?.meta.instanceUid ?? input.instanceUid ?? crypto.randomUUID(),
        name: input.name,
        category: input.category,
        framework: "react-tailwind",
        tasteSlug: input.tasteSlug ?? existing?.meta.tasteSlug,
        sourceInspirationIds: [...new Set(input.sourceInspirationIds)],
        summary: input.summary ?? existing?.meta.summary,
        tags: input.tags !== undefined ? [...new Set(input.tags)] : existing?.meta.tags,
        origin: input.origin ?? existing?.meta.origin,
        runtimeDeps: mergedRuntimeDeps,
        previewParams: input.previewParams ?? existing?.meta.previewParams,
        aiReplication: input.aiReplication ?? existing?.meta.aiReplication,
        publication: input.publication ?? existing?.meta.publication,
        isStarterTemplate: input.isStarterTemplate ?? existing?.meta.isStarterTemplate,
        isDemo: input.isDemo ?? existing?.meta.isDemo,
        status: input.status,
        version: existing ? existing.meta.version + 1 : 1,
        createdAt: existing?.meta.createdAt ?? now,
        updatedAt: now,
      });

      const componentDir = assertSafeDirectChildEntry(ctx.vaultDir, "components", meta.slug);
      const metaPath = assertNoSymlinkAlongSegments(componentDir, ["meta.json"]);
      const codePath = assertNoSymlinkAlongSegments(componentDir, ["Component.tsx"]);
      const normalizedCode = ensureEndsWithNewline(input.code);

      this.setContextDirtyState(ctx, true);
      await writeComponentPairAtomic({
        vaultDir: ctx.vaultDir,
        codePath,
        metaPath,
        code: normalizedCode,
        meta,
        previousCode: existing?.code ?? null,
      });
      await ctx.indexManager.syncComponentFile(meta, metaPath);
      this.setContextDirtyState(ctx, false);

      this.emitVaultEvent(ctx, {
        type: "component:upserted",
        ...this.createEventBase(ctx),
        entity: "component",
        action: existing ? "updated" : "created",
        slug: meta.slug,
        component: meta,
        counts: ctx.indexManager.getCounts(),
        requiresFullRefresh: false,
      });

      return { meta, code: normalizedCode };
    });
  }

  async applyComponentAiProposal(
    rawInput: ApplyComponentAiProposalCoreInput,
  ): Promise<ComponentDetail> {
    const { proposal } = rawInput;
    validateComponentSource(proposal.code, { runtimeDeps: proposal.runtimeDeps });
    return this.runWithContextLock(async (ctx) => {
      this.assertSessionMatches(ctx, rawInput.session);
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }
      const existing = await this.getComponentOnContext(ctx, rawInput.slug);
      if (existing?.meta.isDemo === true) {
        throw new BowerError(
          "DEMO_ASSET_READONLY_FOR_AI",
          `Demo component "${rawInput.slug}" cannot accept AI proposals`,
          { slug: rawInput.slug },
        );
      }
      const mode = rawInput.mode ?? (existing ? "update" : "create");
      if (mode === "create") {
        if (existing) {
          throw new BowerError(
            "VERSION_CONFLICT",
            `Component "${rawInput.slug}" already exists; AI create proposal cannot overwrite`,
            {
              slug: rawInput.slug,
              actualVersion: existing.meta.version,
            },
          );
        }
      } else {
        if (rawInput.expectedVersion === undefined) {
          throw new BowerError(
            "VALIDATION_ERROR",
            "AI update proposal requires locked expectedVersion",
            { slug: rawInput.slug },
          );
        }
        if (rawInput.expectedInstanceUid !== undefined) {
          if (!existing || existing.meta.instanceUid !== rawInput.expectedInstanceUid) {
            throw new BowerError(
              "ENTITY_INSTANCE_MISMATCH",
              `Component "${rawInput.slug}" instanceUid mismatch`,
              {
                slug: rawInput.slug,
                expectedInstanceUid: rawInput.expectedInstanceUid,
                actualInstanceUid: existing?.meta.instanceUid ?? null,
              },
            );
          }
        }
        if (!existing || existing.meta.version !== rawInput.expectedVersion) {
          throw new BowerError(
            "VERSION_CONFLICT",
            `Component "${rawInput.slug}" version conflict`,
            {
              slug: rawInput.slug,
              expectedVersion: rawInput.expectedVersion,
              actualVersion: existing?.meta.version ?? null,
            },
          );
        }
      }
      const now = new Date().toISOString();
      const sourceIds =
        rawInput.sourceInspirationIds && rawInput.sourceInspirationIds.length > 0
          ? [...new Set(rawInput.sourceInspirationIds)]
          : [...(existing?.meta.sourceInspirationIds ?? [])];
      const mergedTags = [
        ...new Set([...(existing?.meta.tags ?? []), ...proposal.aestheticTags]),
      ].slice(0, 24);
      const aiReplication =
        rawInput.aiReplication ??
        (rawInput.provider && rawInput.model && rawInput.promptHash
          ? {
              sourceInspirationIds:
                sourceIds.length > 0 ? sourceIds : [rawInput.jobId ?? rawInput.slug],
              provider: rawInput.provider,
              model: rawInput.model,
              promptHash: rawInput.promptHash,
              promptVersion: rawInput.promptVersion,
              brief: rawInput.brief,
              createdAt: now,
              baseComponentSlug: existing?.meta.slug,
              baseComponentVersion: existing?.meta.version,
              jobId: rawInput.jobId,
            }
          : existing?.meta.aiReplication);
      const meta = ComponentMetaSchema.parse({
        slug: rawInput.slug,
        instanceUid:
          existing?.meta.instanceUid ?? rawInput.expectedInstanceUid ?? crypto.randomUUID(),
        name: existing?.meta.name ?? rawInput.slug,
        category: existing?.meta.category ?? "micro-interaction",
        framework: "react-tailwind",
        tasteSlug: existing?.meta.tasteSlug ?? rawInput.tasteSlug,
        sourceInspirationIds: sourceIds,
        summary: proposal.summary,
        tags: mergedTags,
        origin: "ai-replicate",
        runtimeDeps: [...new Set(proposal.runtimeDeps)],
        previewParams: proposal.previewParams ?? existing?.meta.previewParams,
        aiReplication,
        publication: existing?.meta.publication,
        isStarterTemplate: existing?.meta.isStarterTemplate,
        isDemo: existing?.meta.isDemo,
        status: existing?.meta.status ?? "draft",
        version: existing ? existing.meta.version + 1 : 1,
        createdAt: existing?.meta.createdAt ?? now,
        updatedAt: now,
      });
      const componentDir = assertSafeDirectChildEntry(ctx.vaultDir, "components", meta.slug);
      const metaPath = assertNoSymlinkAlongSegments(componentDir, ["meta.json"]);
      const codePath = assertNoSymlinkAlongSegments(componentDir, ["Component.tsx"]);
      const normalizedCode = ensureEndsWithNewline(proposal.code);

      this.setContextDirtyState(ctx, true);
      await writeComponentPairAtomic({
        vaultDir: ctx.vaultDir,
        codePath,
        metaPath,
        code: normalizedCode,
        meta,
        previousCode: existing?.code ?? null,
      });
      await ctx.indexManager.syncComponentFile(meta, metaPath);
      this.setContextDirtyState(ctx, false);

      this.emitVaultEvent(ctx, {
        type: "component:upserted",
        ...this.createEventBase(ctx),
        entity: "component",
        action: existing ? "updated" : "created",
        slug: meta.slug,
        component: meta,
        counts: ctx.indexManager.getCounts(),
        requiresFullRefresh: false,
      });

      return { meta, code: normalizedCode };
    });
  }

  async deleteComponent(slug: string): Promise<{ deletedSlug: string }> {
    const safeSlug = assertSafeSlug(slug, "componentSlug");
    return this.runWriteWithContextLock(async (ctx) => {
      const componentDir = assertSafeDirectChildEntry(ctx.vaultDir, "components", safeSlug);
      if (!fs.existsSync(componentDir)) {
        throw new BowerError("COMPONENT_NOT_FOUND", `Component not found: ${safeSlug}`, {
          slug: safeSlug,
        });
      }
      assertNotSymlinkDirectory(componentDir);
      this.setContextDirtyState(ctx, true);
      await fsp.rm(componentDir, { recursive: true, force: false });
      ctx.indexManager.removeComponent(safeSlug);
      this.setContextDirtyState(ctx, false);

      this.emitVaultEvent(ctx, {
        type: "component:deleted",
        ...this.createEventBase(ctx),
        entity: "component",
        action: "deleted",
        slug: safeSlug,
        counts: ctx.indexManager.getCounts(),
        requiresFullRefresh: false,
      });
      return { deletedSlug: safeSlug };
    });
  }

  /**
   * [B5] Removes verified `isDemo === true` demo entities idempotently:
   * 1. Validates SSOT without conflict copies and resolves verified `isDemo === true` entities
   * 2. Persists `vault.json` with `starterDemoSeeded: true` FIRST
   * 3. Unbinds verified demo board slugs from personal inspirations and writes them BEFORE deleting demo entities
   * 4. Deletes verified `isDemo === true` inspirations, tastes, and components
   * 5. Runs ref-counted GC (preserving blobs shared with personal inspirations)
   * 6. Deletes verified `isDemo === true` board files LAST, then increments `demoOpGen`
   */
  async clearDemoBoard(rawInput: ClearDemoBoardInput): Promise<ClearDemoBoardResult> {
    const input = ClearDemoBoardInputSchema.parse(rawInput);
    return this.runWithContextLock(async (ctx) => {
      this.assertSessionMatches(ctx, input.session);
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }
      const allBoards = await this.readAllBoardsFromSsot(ctx.vaultDir);
      const allInspirations = await this.readAllInspirationsFromSsot(ctx.vaultDir);
      const allTastes = await this.readAllTastesFromSsot(ctx.vaultDir);
      const allComponents = await this.readAllComponentsFromSsot(ctx.vaultDir);

      const demoBoards = allBoards.filter((board) => board.isDemo === true);
      const demoBoardSlugSet = new Set(demoBoards.map((board) => board.slug));
      const demoInspirations = allInspirations.filter((insp) => insp.isDemo === true);
      const demoTastes = allTastes.filter((taste) => taste.isDemo === true);
      const demoComponents = allComponents.filter((comp) => comp.isDemo === true);

      this.setContextDirtyState(ctx, true);

      if (ctx.manifest.starterDemoSeeded !== true) {
        await this.persistVaultManifestOnContext(ctx, {
          ...ctx.manifest,
          starterDemoSeeded: true,
          updatedAt: new Date().toISOString(),
        });
      }

      // 1. Scrub verified demo board slugs from non-demo personal inspirations first.
      let refUpdateIndex = 0;
      for (const insp of allInspirations) {
        if (
          insp.isDemo !== true &&
          demoBoardSlugSet.size > 0 &&
          insp.boardSlugs.some((slug) => demoBoardSlugSet.has(slug))
        ) {
          await this.options.testHooks?.beforeDemoRefUpdate?.({
            inspirationId: insp.id,
            index: refUpdateIndex,
          });
          const metaPath = assertSafeDirectChildEntry(
            ctx.vaultDir,
            ["inspirations", "meta"],
            `${insp.id}.json`,
          );
          const formal = InspirationMetaSchema.parse(await readJsonFile(metaPath));
          if (formal.id !== insp.id) {
            throw new BowerError(
              "VAULT_CONFLICT_DETECTED",
              `Formal metadata mismatch for ${insp.id}`,
              { expectedId: insp.id, actualId: formal.id },
            );
          }
          const next = InspirationMetaSchema.parse({
            ...formal,
            boardSlugs: formal.boardSlugs.filter((slug) => !demoBoardSlugSet.has(slug)),
            updatedAt: new Date().toISOString(),
          });
          await writeJsonAtomic(metaPath, next, { rootDir: ctx.vaultDir });
          await ctx.indexManager.syncInspirationFile(next, metaPath);
          refUpdateIndex += 1;
        }
      }

      // 2. Delete verified `isDemo === true` inspirations before deleting demo board markers.
      const removedInspirationIds: string[] = [];
      let demoDeleteIndex = 0;
      for (const insp of demoInspirations) {
        await this.options.testHooks?.beforeDemoInspirationDelete?.({
          inspirationId: insp.id,
          index: demoDeleteIndex,
        });
        const metaPath = assertSafeDirectChildEntry(
          ctx.vaultDir,
          ["inspirations", "meta"],
          `${insp.id}.json`,
        );
        await removeFileIfExists(metaPath);
        ctx.indexManager.removeInspiration(insp.id);
        removedInspirationIds.push(insp.id);
        demoDeleteIndex += 1;
      }

      // 3. Delete verified `isDemo === true` tastes and components.
      const removedTasteSlugs: string[] = [];
      for (const taste of demoTastes) {
        const tasteDir = assertSafeDirectChildEntry(ctx.vaultDir, "tastes", taste.slug);
        if (fs.existsSync(tasteDir)) {
          assertNotSymlinkDirectory(tasteDir);
          await fsp.rm(tasteDir, { recursive: true, force: false });
        }
        ctx.indexManager.removeTaste(taste.slug);
        removedTasteSlugs.push(taste.slug);
      }

      const removedComponentSlugs: string[] = [];
      for (const comp of demoComponents) {
        const compDir = assertSafeDirectChildEntry(ctx.vaultDir, "components", comp.slug);
        if (fs.existsSync(compDir)) {
          assertNotSymlinkDirectory(compDir);
          await fsp.rm(compDir, { recursive: true, force: false });
        }
        ctx.indexManager.removeComponent(comp.slug);
        removedComponentSlugs.push(comp.slug);
      }

      // 4. Recompute CAS refcounts and GC only unreferenced blobs (shared blobs preserved).
      const gc = await ctx.casStore.collectGarbage({ cacheDir: ctx.cacheDir });
      for (const sha of gc.removedBlobs) {
        ctx.ownedBlobShas.delete(sha);
        this.invalidateMediaCachesForSha(ctx.vaultInstanceKey, sha, ctx.vaultEpoch);
      }

      // 5. Reconcile if any deleted demo inspiration or stale demo board ref remained in index.
      const expectedCount = allInspirations.length - removedInspirationIds.length;
      let needsRebuild = ctx.indexManager.getCounts().inspirations !== expectedCount;
      if (!needsRebuild) {
        for (const slug of demoBoardSlugSet) {
          if (
            ctx.indexManager.listInspirations({
              boardSlug: slug,
              includeDemo: true,
              limit: 1,
            }).length > 0
          ) {
            needsRebuild = true;
            break;
          }
        }
      }
      if (needsRebuild) {
        await ctx.indexManager.rebuildFromVault();
      }
      this.refreshOwnedBlobShas(ctx);
      for (const insp of demoInspirations) {
        if (!ctx.ownedBlobShas.has(insp.blobSha256)) {
          this.invalidateMediaCachesForSha(ctx.vaultInstanceKey, insp.blobSha256, ctx.vaultEpoch);
        }
      }

      // 6. Finally remove verified `isDemo === true` board files and index rows.
      const removedBoardSlugs: string[] = [];
      for (const board of demoBoards) {
        const boardPath = assertSafeDirectChildEntry(ctx.vaultDir, "boards", `${board.slug}.json`);
        await removeFileIfExists(boardPath);
        ctx.indexManager.removeBoard(board.slug);
        removedBoardSlugs.push(board.slug);
      }

      ctx.demoOpGen += 1;
      this.setContextDirtyState(ctx, false);

      this.emitVaultEvent(ctx, {
        type: "entity-mutation",
        ...this.createEventBase(ctx),
        entity: "vault",
        action: "demo-cleared",
        counts: ctx.indexManager.getCounts(),
        scopeCounts: ctx.indexManager.getScopeCounts(),
        requiresFullRefresh: true,
      });

      const clearedCount =
        removedBoardSlugs.length +
        removedInspirationIds.length +
        removedTasteSlugs.length +
        removedComponentSlugs.length;

      return {
        removedBoardSlugs,
        removedInspirationIds,
        removedTasteSlugs,
        removedComponentSlugs,
        removedBlobCount: gc.removedBlobCount,
        clearedCount,
        vaultInstanceKey: ctx.vaultInstanceKey,
        vaultEpoch: ctx.vaultEpoch,
        clearGeneration: ctx.demoOpGen,
      };
    });
  }

  /**
   * [B5] Restores the starter demo collection if none of the fixed starter seed targets are
   * occupied by user-created (`isDemo !== true`) assets. Supports Undo session + clearGeneration checks.
   */
  async restoreDemoBoard(
    rawInput: RestoreDemoBoardInput,
    options?: { demoImages?: StarterDemoImagesMap },
  ): Promise<RestoreDemoBoardResult> {
    const input = RestoreDemoBoardInputSchema.parse(rawInput);
    return this.runWithContextLock(async (ctx) => {
      this.assertSessionMatches(ctx, input.expectedSession);
      if (
        input.expectedClearGeneration !== undefined &&
        input.expectedClearGeneration !== ctx.demoOpGen
      ) {
        throw new BowerError(
          "VAULT_TARGET_MISMATCH",
          "Undo restore generation does not match current Vault demo state",
          {
            expectedClearGeneration: input.expectedClearGeneration,
            actualClearGeneration: ctx.demoOpGen,
          },
        );
      }
      if (ctx.needsReconcile) {
        await this.reconcileAuthoritativeState(ctx);
      }

      const occupiedTargets = await this.collectOccupiedDemoSeedTargets(ctx);
      if (occupiedTargets.length > 0) {
        return {
          restored: false,
          skippedReason: "DEMO_SEED_OCCUPIED",
          occupiedTargets,
          vaultInstanceKey: ctx.vaultInstanceKey,
          vaultEpoch: ctx.vaultEpoch,
          clearGeneration: ctx.demoOpGen,
        };
      }

      this.setContextDirtyState(ctx, true);
      const restored = await this.writeStarterDemoAssetsOnContext(ctx, options?.demoImages);
      await this.persistVaultManifestOnContext(ctx, {
        ...ctx.manifest,
        starterDemoSeeded: true,
        updatedAt: new Date().toISOString(),
      });
      ctx.demoOpGen += 1;
      this.setContextDirtyState(ctx, false);

      this.emitVaultEvent(ctx, {
        type: "entity-mutation",
        ...this.createEventBase(ctx),
        entity: "vault",
        action: "demo-restored",
        counts: ctx.indexManager.getCounts(),
        scopeCounts: ctx.indexManager.getScopeCounts(),
        requiresFullRefresh: true,
      });

      return {
        restored: true,
        ...restored,
        vaultInstanceKey: ctx.vaultInstanceKey,
        vaultEpoch: ctx.vaultEpoch,
        clearGeneration: ctx.demoOpGen,
      };
    });
  }

  getActiveMediaRoots(): {
    vaultInstanceKey: string;
    vaultEpoch: number;
    mediaSessionKey: string;
    canonicalBlobsRoot: string;
    canonicalThumbsRoot: string;
  } | null {
    const ctx = this.activeContext;
    if (!ctx || ctx.closed) {
      return null;
    }
    return {
      vaultInstanceKey: ctx.vaultInstanceKey,
      vaultEpoch: ctx.vaultEpoch,
      mediaSessionKey: formatMediaSessionKey({
        vaultEpoch: ctx.vaultEpoch,
        vaultInstanceKey: ctx.vaultInstanceKey,
      }),
      canonicalBlobsRoot: ctx.canonicalBlobsRoot,
      canonicalThumbsRoot: ctx.canonicalThumbsRoot,
    };
  }

  getThumbCacheStats(): { lruSize: number; lruCapacity: number } {
    return {
      lruSize: this.thumbLru.size,
      lruCapacity: this.thumbLru.capacity,
    };
  }

  resolveBlobFile(
    sha256: string,
    expectedSession?: VaultSessionRef,
  ): { absPath: string; mimeType: ImageMimeType; ext: ImageExt } {
    const ctx = this.requireActiveContext();
    if (expectedSession) {
      this.assertSessionMatches(ctx, expectedSession);
    }
    const safeSha = assertSha256Hex(sha256, "blobSha256");
    const found = ctx.casStore.findBlobBySha256(safeSha);
    if (!found) {
      throw new BowerError("BLOB_NOT_FOUND", `Blob not found: ${safeSha}`, { sha256: safeSha });
    }
    return {
      absPath: found.absPath,
      mimeType: mimeTypeFromExt(found.ext),
      ext: found.ext,
    };
  }

  async resolveBlobFileAsync(
    sha256: string,
    expectedSession?: VaultSessionRef,
    options?: { probeToken?: string },
  ): Promise<ResolvedBlobMediaEntry> {
    const ctx = this.requireActiveContext();
    const capturedEpoch = ctx.vaultEpoch;
    const capturedInstanceKey = ctx.vaultInstanceKey;
    if (expectedSession) {
      this.assertSessionMatches(ctx, expectedSession);
    }
    const safeSha = assertSha256Hex(sha256, "blobSha256");
    const probeToken = options?.probeToken;
    const owned = ctx.ownedBlobShas.has(safeSha);
    const probeAuthorized =
      !owned &&
      this.hasValidBlobProbeToken(probeToken, safeSha, {
        vaultInstanceKey: capturedInstanceKey,
        vaultEpoch: capturedEpoch,
      });
    if (!owned && !probeAuthorized) {
      throw new BowerError("BLOB_NOT_FOUND", `Blob not owned by active Vault: ${safeSha}`, {
        sha256: safeSha,
      });
    }
    const cacheKey = `${capturedInstanceKey}:${capturedEpoch}:${safeSha}`;
    const cached = this.blobLru.get(cacheKey);
    if (cached) {
      const verified = await verifyExistingFileInsideCanonicalRootAsync(
        ctx.canonicalBlobsRoot,
        cached.absPath,
      );
      this.assertMediaContextActive(ctx, capturedEpoch, capturedInstanceKey, safeSha, probeToken);
      if (verified && verified.sizeBytes === cached.sizeBytes) {
        this.blobLru.delete(cacheKey);
        this.blobLru.set(cacheKey, cached);
        return cached;
      }
      this.blobLru.delete(cacheKey);
    }

    const found = await ctx.casStore.findBlobBySha256Async(safeSha, ctx.canonicalBlobsRoot);
    this.assertMediaContextActive(ctx, capturedEpoch, capturedInstanceKey, safeSha, probeToken);
    if (!found) {
      throw new BowerError("BLOB_NOT_FOUND", `Blob not found: ${safeSha}`, { sha256: safeSha });
    }
    const entry: ResolvedBlobMediaEntry = {
      absPath: found.absPath,
      mimeType: mimeTypeFromExt(found.ext),
      ext: found.ext,
      sizeBytes: found.sizeBytes,
      mtimeMs: found.mtimeMs,
      etag: buildBlobEtag(capturedInstanceKey, capturedEpoch, safeSha),
    };
    this.blobLru.set(cacheKey, entry);
    while (this.blobLru.size > DEFAULT_BLOB_LRU_CAPACITY) {
      const oldestKey = this.blobLru.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.blobLru.delete(oldestKey);
    }
    return entry;
  }

  async resolveOrGenerateThumbEntry(
    sha256: string,
    size: ThumbSize = DEFAULT_THUMB_SIZE,
    expectedSession?: VaultSessionRef,
  ): Promise<ResolvedThumbMediaEntry> {
    const ctx = this.requireActiveContext();
    const capturedEpoch = ctx.vaultEpoch;
    const capturedInstanceKey = ctx.vaultInstanceKey;
    const capturedSession: VaultSessionRef = {
      vaultInstanceKey: capturedInstanceKey,
      vaultEpoch: capturedEpoch,
    };
    if (expectedSession) {
      this.assertSessionMatches(ctx, expectedSession);
    }
    const safeSha = assertSha256Hex(sha256, "thumbSha256");
    if (!isThumbSize(size)) {
      throw new BowerError("VALIDATION_ERROR", `Unsupported thumbnail size: ${String(size)}`, {
        size,
      });
    }
    if (!ctx.ownedBlobShas.has(safeSha)) {
      throw new BowerError("BLOB_NOT_FOUND", `Blob not owned by active Vault: ${safeSha}`, {
        sha256: safeSha,
      });
    }

    await this.options.testHooks?.beforeThumbResolve?.({
      vaultDir: ctx.vaultDir,
      sha256: safeSha,
      size,
    });
    this.assertMediaContextActive(ctx, capturedEpoch, capturedInstanceKey, safeSha);

    const cached = this.thumbLru.get(capturedInstanceKey, safeSha, size, capturedEpoch);
    if (cached) {
      const valid = await verifyCachedThumbNoSymlinkAsync(
        ctx.canonicalThumbsRoot,
        cached.thumbAbsPath,
        cached.sizeBytes,
      );
      this.assertMediaContextActive(ctx, capturedEpoch, capturedInstanceKey, safeSha);
      if (valid) {
        return {
          thumbAbsPath: cached.thumbAbsPath,
          sizeBytes: cached.sizeBytes,
          mtimeMs: cached.mtimeMs,
          etag: cached.etag,
          cacheHit: true,
          workerThreadId: null,
        };
      }
      this.thumbLru.deleteBySha(capturedInstanceKey, safeSha, capturedEpoch);
    }

    const ensured = await ensureThumbInCanonicalCache({
      vaultInstanceKey: capturedInstanceKey,
      vaultEpoch: capturedEpoch,
      canonicalBlobsRoot: ctx.canonicalBlobsRoot,
      canonicalThumbsRoot: ctx.canonicalThumbsRoot,
      sha256: safeSha,
      size,
      resolveSourceAsync: async () => {
        this.assertMediaContextActive(ctx, capturedEpoch, capturedInstanceKey, safeSha);
        const blobEntry = await this.resolveBlobFileAsync(safeSha, capturedSession);
        this.assertMediaContextActive(ctx, capturedEpoch, capturedInstanceKey, safeSha);
        if (!isVideoMimeType(blobEntry.mimeType)) {
          return { path: blobEntry.absPath, kind: "image" };
        }
        return {
          path: blobEntry.absPath,
          kind: "video",
          extractVideoPoster: async () => {
            const extractor = this.videoPosterExtractor;
            if (!extractor) {
              throw new BowerError(
                "MEDIA_PROBE_FAILED",
                "Video thumbnail generation requires a configured video poster extractor",
              );
            }
            const probeResult = await extractor({
              absPath: blobEntry.absPath,
              sha256: safeSha,
              mimeType: blobEntry.mimeType as "video/mp4" | "video/webm",
              sessionKey: formatMediaSessionKey({
                vaultEpoch: capturedEpoch,
                vaultInstanceKey: capturedInstanceKey,
              }),
            });
            const validated = validateVideoProbeResult(probeResult);
            this.assertMediaContextActive(ctx, capturedEpoch, capturedInstanceKey, safeSha);
            return validated.posterJpeg;
          },
        };
      },
      beforeWorkerTranscode: async () => {
        await this.options.testHooks?.beforeThumbTranscode?.({
          vaultDir: ctx.vaultDir,
          sha256: safeSha,
          size,
        });
        this.assertMediaContextActive(ctx, capturedEpoch, capturedInstanceKey, safeSha);
      },
      resolveBlobPathAsync: async () => {
        this.assertMediaContextActive(ctx, capturedEpoch, capturedInstanceKey, safeSha);
        return (await this.resolveBlobFileAsync(safeSha, capturedSession)).absPath;
      },
    });

    this.assertMediaContextActive(ctx, capturedEpoch, capturedInstanceKey, safeSha);
    this.thumbLru.set({
      vaultInstanceKey: capturedInstanceKey,
      vaultEpoch: capturedEpoch,
      sha256: safeSha,
      size,
      thumbAbsPath: ensured.thumbAbsPath,
      sizeBytes: ensured.sizeBytes,
      mtimeMs: ensured.mtimeMs,
      etag: ensured.etag,
    });

    return {
      thumbAbsPath: ensured.thumbAbsPath,
      sizeBytes: ensured.sizeBytes,
      mtimeMs: ensured.mtimeMs,
      etag: ensured.etag,
      cacheHit: !ensured.generated,
      workerThreadId: ensured.workerThreadId,
    };
  }

  async resolveOrGenerateThumbFile(
    sha256: string,
    size: ThumbSize = DEFAULT_THUMB_SIZE,
    expectedSession?: VaultSessionRef,
  ): Promise<string> {
    const resolved = await this.resolveOrGenerateThumbEntry(sha256, size, expectedSession);
    return resolved.thumbAbsPath;
  }
}
