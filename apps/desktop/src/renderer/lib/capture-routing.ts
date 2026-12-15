import type { BoardEntity, DimensionTag } from "@bower/shared";

export const STARTER_DEMO_BOARD_SLUG = "starter-demo";
export const STARTER_DEMO_TASTE_SLUG = "starter-demo-taste";
export const DEFAULT_PERSONAL_TASTE_SLUG = "my-taste";
export const DEFAULT_PERSONAL_TASTE_NAME = "我的审美";

export const DIMENSION_ITEMS: ReadonlyArray<{
  id: DimensionTag;
  label: string;
  description: string;
}> = [
  { id: "color", label: "配色", description: "主色、表面对比与色温" },
  { id: "layout", label: "布局", description: "网格间距、留白与层级" },
  { id: "texture", label: "质感", description: "边框、玻璃与阴影材质" },
  { id: "component", label: "组件", description: "控件形态与交互细节" },
];

export type CaptureScope = { kind: "all" } | { kind: "inbox" } | { kind: "board"; slug: string };

export interface ResolvedImportTarget {
  boardSlugs: string[];
  redirectedFromDemo: boolean;
  landedIn: "inbox" | "board";
  boardName?: string;
  toastMessage: string;
  actionKind: "none" | "move-to-inbox" | "go-inbox-taste";
}

export function isDemoBoard(board: Pick<BoardEntity, "slug" | "isDemo"> | undefined): boolean {
  return board?.isDemo === true;
}

/**
 * Resolves where newly pasted or dropped images should land based on the active workspace view.
 */
export function resolveImportTarget(
  scope: CaptureScope,
  boards: readonly BoardEntity[],
): ResolvedImportTarget {
  if (scope.kind === "board") {
    const matchedBoard = boards.find((board) => board.slug === scope.slug);
    if (!matchedBoard) {
      return {
        boardSlugs: [],
        redirectedFromDemo: false,
        landedIn: "inbox",
        toastMessage: "已存入收件箱",
        actionKind: "none",
      };
    }
    if (matchedBoard.isDemo === true) {
      return {
        boardSlugs: [],
        redirectedFromDemo: true,
        landedIn: "inbox",
        toastMessage: "已存入收件箱（演练板为示范模板）",
        actionKind: "go-inbox-taste",
      };
    }

    return {
      boardSlugs: [matchedBoard.slug],
      redirectedFromDemo: false,
      landedIn: "board",
      boardName: matchedBoard.name,
      toastMessage: `已存入「${matchedBoard.name}」`,
      actionKind: "move-to-inbox",
    };
  }

  return {
    boardSlugs: [],
    redirectedFromDemo: false,
    landedIn: "inbox",
    toastMessage: "已存入收件箱",
    actionKind: "none",
  };
}

export function shouldResetScopeOnVaultTransition(
  prevVaultInstanceKey: string | null | undefined,
  nextVaultInstanceKey: string | null | undefined,
): boolean {
  if (!nextVaultInstanceKey) {
    return true;
  }
  if (!prevVaultInstanceKey) {
    return false;
  }
  return prevVaultInstanceKey !== nextVaultInstanceKey;
}

export function sanitizeScopeForBoards(
  scope: CaptureScope,
  boards: readonly BoardEntity[],
): CaptureScope {
  if (scope.kind === "board" && !boards.some((board) => board.slug === scope.slug)) {
    return { kind: "all" };
  }
  return scope;
}

export interface EditableElementLike {
  tagName?: string;
  isContentEditable?: boolean;
  contentEditable?: string;
  closest?: (selector: string) => unknown;
}

export interface ClipboardDataLike {
  types?: ArrayLike<string> | readonly string[];
  getData?: (format: string) => string;
  items?: ArrayLike<{
    kind?: string;
    type: string;
    getAsFile?: () => File | null;
  }>;
  files?: ArrayLike<File>;
}

export function isEditablePasteTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") {
    return false;
  }
  const el = target as EditableElementLike;
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (el.isContentEditable === true) {
    return true;
  }
  if (typeof el.contentEditable === "string") {
    const mode = el.contentEditable.toLowerCase();
    if (mode === "true" || mode === "" || mode === "plaintext-only") {
      return true;
    }
  }
  if (typeof el.closest === "function") {
    const ancestor = el.closest(
      'input, textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]',
    );
    if (ancestor) {
      return true;
    }
  }
  return false;
}

export function clipboardHasText(clipboardData: ClipboardDataLike | null | undefined): boolean {
  if (!clipboardData) {
    return false;
  }
  if (typeof clipboardData.getData === "function") {
    const plain = clipboardData.getData("text/plain");
    if (typeof plain === "string" && plain.length > 0) {
      return true;
    }
  }
  if (clipboardData.types) {
    const types = Array.from(clipboardData.types).map((t) => String(t).toLowerCase());
    if (
      types.some(
        (type) =>
          type === "text/plain" || type === "text/html" || type === "text/rtf" || type === "text",
      )
    ) {
      return true;
    }
  }
  if (clipboardData.items) {
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind === "string" && item.type.toLowerCase().startsWith("text/")) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Guardrail for global `paste`: skip when focus is inside an editable field AND clipboard carries text,
 * preventing accidental hijacking of search bars, board naming, or settings inputs.
 */
export function shouldIgnoreGlobalPasteEvent(input: {
  target: unknown;
  activeElement?: unknown;
  clipboardData: ClipboardDataLike | null | undefined;
}): boolean {
  const editableFocused =
    isEditablePasteTarget(input.target) || isEditablePasteTarget(input.activeElement);
  if (!editableFocused) {
    return false;
  }
  return clipboardHasText(input.clipboardData);
}

const SUPPORTED_IMAGE_PREFIX = "image/";

export function extractClipboardImageFiles(
  clipboardData: ClipboardDataLike | null | undefined,
): File[] {
  if (!clipboardData) {
    return [];
  }
  const collected: File[] = [];
  if (clipboardData.items) {
    for (const item of Array.from(clipboardData.items)) {
      if (item.type.toLowerCase().startsWith(SUPPORTED_IMAGE_PREFIX) && item.getAsFile) {
        const file = item.getAsFile();
        if (file) {
          collected.push(file);
        }
      }
    }
  }
  if (collected.length === 0 && clipboardData.files) {
    for (const file of Array.from(clipboardData.files)) {
      if (file.type.toLowerCase().startsWith(SUPPORTED_IMAGE_PREFIX)) {
        collected.push(file);
      }
    }
  }
  return collected;
}

export const ACCEPTED_DROPPED_IMAGE_EXT_PATTERN = /\.(png|jpe?g|webp|gif|avif)$/i;
export const ACCEPTED_DROPPED_VIDEO_EXT_PATTERN = /\.(mp4|webm)$/i;
export const ACCEPTED_DROPPED_HTML_EXT_PATTERN = /\.(html?|xhtml|mhtml)$/i;
export const ACCEPTED_DROPPED_VIDEO_MIMES = new Set(["video/mp4", "video/webm"]);

export function isSupportedDroppedMediaFile(file: Pick<File, "type" | "name">): boolean {
  const mime = file.type.toLowerCase();
  if (
    mime.startsWith(SUPPORTED_IMAGE_PREFIX) ||
    ACCEPTED_DROPPED_IMAGE_EXT_PATTERN.test(file.name)
  ) {
    return true;
  }
  if (
    ACCEPTED_DROPPED_VIDEO_MIMES.has(mime) ||
    ACCEPTED_DROPPED_VIDEO_EXT_PATTERN.test(file.name)
  ) {
    return true;
  }
  if (
    mime === "text/html" ||
    mime === "application/xhtml+xml" ||
    ACCEPTED_DROPPED_HTML_EXT_PATTERN.test(file.name)
  ) {
    return true;
  }
  return false;
}

export function extractDroppedImageFiles(
  files: FileList | readonly File[] | null | undefined,
): File[] {
  if (!files) {
    return [];
  }
  return Array.from(files).filter(
    (file) =>
      file.type.toLowerCase().startsWith(SUPPORTED_IMAGE_PREFIX) ||
      ACCEPTED_DROPPED_IMAGE_EXT_PATTERN.test(file.name),
  );
}

/**
 * Extracts all supported static images, animated GIFs, and MP4/WebM loops from one drop batch.
 */
export function extractDroppedMediaFiles(
  files: FileList | readonly File[] | null | undefined,
): File[] {
  if (!files) {
    return [];
  }
  return Array.from(files).filter((file) => isSupportedDroppedMediaFile(file));
}
