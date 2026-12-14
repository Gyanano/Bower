import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, "..");

async function runBuild() {
  const mainOut = path.join(desktopDir, "dist/main/index.cjs");
  const preloadOut = path.join(desktopDir, "dist/preload/index.cjs");

  await build({
    entryPoints: [path.join(desktopDir, "src/main/index.ts")],
    outfile: mainOut,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    sourcemap: true,
    external: ["electron", "esbuild", "sharp", "node:sqlite"],
  });

  const sandboxAssetsSrc = path.join(desktopDir, "src/main/sandbox-assets");
  const sandboxAssetsDest = path.join(desktopDir, "dist/main/sandbox-assets");
  fs.rmSync(sandboxAssetsDest, { recursive: true, force: true });
  fs.cpSync(sandboxAssetsSrc, sandboxAssetsDest, { recursive: true });

  await build({
    entryPoints: [path.join(desktopDir, "src/preload/index.ts")],
    outfile: preloadOut,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "chrome130",
    sourcemap: true,
    external: ["electron"],
  });

  // Verify preload stays compatible with Electron sandbox: true (no node:* or external requires).
  const preloadCode = fs.readFileSync(preloadOut, "utf8");
  const requireMatches = [...preloadCode.matchAll(/\brequire\((['"])([^'"]+)\1\)/g)].map(
    (m) => m[2],
  );
  const disallowed = requireMatches.filter((mod) => mod !== "electron");
  if (disallowed.length > 0) {
    throw new Error(
      `Preload bundle contains disallowed external requires under sandbox: ${disallowed.join(", ")}`,
    );
  }
}

await runBuild();
