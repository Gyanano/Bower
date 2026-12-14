import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  assertNoSymlinkAlongSegments,
  assertOptionalRealDirectory,
  detectImageFormat,
  type StarterDemoImagesMap,
  type StarterDemoInspirationId,
} from "@bower/core";

interface StarterDemoSlotSpec {
  id: StarterDemoInspirationId;
  preferredFileName: string;
  prefix: string;
}

export const STARTER_DEMO_ASSET_SLOTS: readonly StarterDemoSlotSpec[] = [
  {
    id: "demo-insp-01",
    preferredFileName: "demo-01-color-material.webp",
    prefix: "demo-01-",
  },
  {
    id: "demo-insp-02",
    preferredFileName: "demo-02-editorial-type.webp",
    prefix: "demo-02-",
  },
  {
    id: "demo-insp-03",
    preferredFileName: "demo-03-metric-dashboard.webp",
    prefix: "demo-03-",
  },
  {
    id: "demo-insp-04",
    preferredFileName: "demo-04-tactile-controls.webp",
    prefix: "demo-04-",
  },
  {
    id: "demo-insp-05",
    preferredFileName: "demo-05-bento-grid.webp",
    prefix: "demo-05-",
  },
];

export interface ResolveStarterDemoDirOptions {
  isPackaged: boolean;
  resourcesPath?: string;
  devBaseDir?: string;
}

export function resolveStarterDemoResourceDir(options: ResolveStarterDemoDirOptions): string {
  if (options.isPackaged) {
    const baseResources = options.resourcesPath ?? process.resourcesPath ?? "";
    return path.join(baseResources, "starter-demo");
  }

  const baseDir = options.devBaseDir ?? __dirname;
  const desktopResourcesDir = path.resolve(baseDir, "../../resources/starter-demo");
  if (fs.existsSync(desktopResourcesDir)) {
    return desktopResourcesDir;
  }

  const repoRootResourcesDir = path.resolve(baseDir, "../../../../resources/starter-demo");
  if (fs.existsSync(repoRootResourcesDir)) {
    return repoRootResourcesDir;
  }

  return desktopResourcesDir;
}

export interface LoadStarterDemoImagesOptions extends Partial<ResolveStarterDemoDirOptions> {
  resourceDirOverride?: string;
}

/**
 * Loads up to 5 starter-demo WebP images from `resources/starter-demo/`.
 * Missing or invalid slots are omitted so `@bower/core` fills them gracefully with built-in fixtures.
 */
export async function loadStarterDemoImages(
  options?: LoadStarterDemoImagesOptions,
): Promise<StarterDemoImagesMap> {
  const dir =
    options?.resourceDirOverride ??
    resolveStarterDemoResourceDir({
      isPackaged: options?.isPackaged ?? false,
      resourcesPath: options?.resourcesPath,
      devBaseDir: options?.devBaseDir,
    });

  if (!fs.existsSync(dir)) {
    return {};
  }

  let canonicalDir: string;
  let dirEntries: fs.Dirent[];
  try {
    canonicalDir = assertOptionalRealDirectory(dir);
    dirEntries = await fsp.readdir(canonicalDir, { withFileTypes: true });
  } catch {
    return {};
  }

  const fileNames = new Set(
    dirEntries
      .filter((entry) => entry.isFile() && !entry.isSymbolicLink() && entry.name.endsWith(".webp"))
      .map((entry) => entry.name),
  );

  const images: StarterDemoImagesMap = {};
  for (const slot of STARTER_DEMO_ASSET_SLOTS) {
    const matchedName = fileNames.has(slot.preferredFileName)
      ? slot.preferredFileName
      : [...fileNames].sort().find((name) => name.startsWith(slot.prefix));
    if (!matchedName) {
      continue;
    }

    try {
      const safeFilePath = assertNoSymlinkAlongSegments(canonicalDir, [matchedName]);
      const rawBytes = new Uint8Array(await fsp.readFile(safeFilePath));
      if (detectImageFormat(rawBytes).ext === "webp") {
        images[slot.id] = rawBytes;
      }
    } catch {
      // Fall back to @bower/core synthetic fixture for this slot if unreadable or malformed.
    }
  }

  return images;
}
