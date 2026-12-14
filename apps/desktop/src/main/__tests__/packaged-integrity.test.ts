import { spawnSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

interface AfterPackContext {
  appOutDir: string;
  outDir?: string;
  electronPlatformName: string;
  packager?: { appInfo?: { productFilename?: string } };
}

interface AfterPackModule {
  (context: AfterPackContext): Promise<void>;
  ensureWindowsPackagedIntegrity(
    appOutDir: string,
    executableName?: string,
  ): { changed: boolean; level: string; exePath: string };
  inspectWindowsIntegrity(targetPath: string): { level: string; output: string };
  integrityLevelFromIcacls(output: string): string;
}

const requireFromFile = createRequire(import.meta.url);
const afterPackModule = requireFromFile("../../../scripts/after-pack.cjs") as AfterPackModule;

const tempDirs: string[] = [];
const isWindows = process.platform === "win32";

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

async function createPackagedDir(): Promise<string> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-packaged-integrity-"));
  tempDirs.push(root);
  await fsp.writeFile(path.join(root, "Bower.exe"), "stub", "utf8");
  await fsp.writeFile(path.join(root, "resources.pak"), "stub", "utf8");
  return root;
}

describe("Packaged Windows integrity repair", () => {
  it("recognizes Low, Medium and default integrity markers from icacls output", () => {
    expect(
      afterPackModule.integrityLevelFromIcacls(
        "Bower.exe Mandatory Label\\Low Mandatory Level:(I)(NW)",
      ),
    ).toBe("low");
    expect(
      afterPackModule.integrityLevelFromIcacls(
        "Bower.exe Mandatory Label\\Medium Mandatory Level:(I)(NW)",
      ),
    ).toBe("medium");
    expect(afterPackModule.integrityLevelFromIcacls("Bower.exe NT AUTHORITY\\SYSTEM:(I)(F)")).toBe(
      "default",
    );
  });

  it("is a no-op for non-Windows electron targets", async () => {
    const root = await createPackagedDir();
    await expect(
      afterPackModule({ appOutDir: root, electronPlatformName: "darwin" }),
    ).resolves.toBeUndefined();
  });

  it("raises a Low Mandatory Level packaged executable to Medium during afterPack", async () => {
    if (!isWindows) return;
    const root = await createPackagedDir();
    const marker = spawnSync("icacls", [root, "/setintegritylevel", "(OI)(CI)L", "/T", "/Q"], {
      stdio: "ignore",
    });
    expect(marker.status).toBe(0);
    expect(afterPackModule.inspectWindowsIntegrity(path.join(root, "Bower.exe")).level).toBe("low");

    await afterPackModule({
      appOutDir: root,
      outDir: root,
      electronPlatformName: "win32",
      packager: { appInfo: { productFilename: "Bower" } },
    });

    expect(afterPackModule.inspectWindowsIntegrity(path.join(root, "Bower.exe")).level).toBe(
      "medium",
    );
    expect(afterPackModule.inspectWindowsIntegrity(root).output).not.toContain(
      "Low Mandatory Level",
    );
  });

  it("wires the afterPack hook in electron-builder config and accepts a clean packaged layout", async () => {
    const desktopDir = path.resolve(import.meta.dirname, "../../..");
    const config = fs.readFileSync(path.join(desktopDir, "electron-builder.yml"), "utf8");
    expect(config).toMatch(/^afterPack:\s*\.\/scripts\/after-pack\.cjs\s*$/m);
    expect(fs.existsSync(path.join(desktopDir, "scripts", "after-pack.cjs"))).toBe(true);
    if (!isWindows) return;
    const root = await createPackagedDir();
    expect(() => afterPackModule.ensureWindowsPackagedIntegrity(root, "Bower.exe")).not.toThrow();
  });
});
