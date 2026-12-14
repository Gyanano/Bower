import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const requireFromScript = createRequire(import.meta.url);
const { inspectWindowsIntegrity } = requireFromScript("./after-pack.cjs");
const desktopDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(desktopDir, "../..");
const resourcesDir = path.resolve(
  process.argv[2] ?? path.join(repoRoot, "release", "win-unpacked", "resources"),
);
const bowerExe = path.resolve(
  process.argv[3] ??
    path.join(
      repoRoot,
      "release",
      "win-unpacked",
      process.platform === "win32" ? "Bower.exe" : "Bower",
    ),
);
const harnessOut = path.join(desktopDir, "dist", "verify-packaged-preview.cjs");

function assertPackagedLayout() {
  const runtimeDir = path.join(resourcesDir, "sandbox-runtime");
  const requiredRuntime = [
    "react.js",
    "react-jsx-runtime.js",
    "react-dom-client.js",
    "lucide-react.js",
    "motion.js",
    "motion-react.js",
  ];
  for (const fileName of requiredRuntime) {
    const fullPath = path.join(runtimeDir, fileName);
    if (!fs.existsSync(fullPath) || fs.statSync(fullPath).size <= 0) {
      throw new Error(`Missing packaged sandbox runtime file: ${fullPath}`);
    }
  }
  const unpackedEsbuild = path.join(
    resourcesDir,
    "app.asar.unpacked",
    "node_modules",
    "esbuild",
    "package.json",
  );
  if (!fs.existsSync(unpackedEsbuild)) {
    throw new Error(`Missing unpacked esbuild: ${unpackedEsbuild}`);
  }
  const asarPath = path.join(resourcesDir, "app.asar");
  if (!fs.existsSync(asarPath)) {
    throw new Error(`Missing packaged app.asar: ${asarPath}`);
  }
  if (process.platform === "win32") {
    const integrity = inspectWindowsIntegrity(bowerExe);
    if (integrity.level === "low" || integrity.output.includes("Low Mandatory Level")) {
      throw new Error(`Packaged executable has low integrity and cannot start: ${bowerExe}`);
    }
  }
}

const harnessSource = `
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { VaultManager } from "@bower/core";
import { deriveTasteTokens, renderTasteCssVariables } from "@bower/shared";
import { PreviewCompiler, resolvePreviewCacheEntryDir } from "./src/main/preview-compiler";
import { exportComponentBundle } from "./src/main/component-export";

async function main() {
  const resourcesDir = process.env.BOWER_PACKAGED_RESOURCES;
  if (!resourcesDir) throw new Error("BOWER_PACKAGED_RESOURCES is required");
  const assetsDir = path.join(resourcesDir, "app.asar", "dist", "main", "sandbox-assets");
  const desktopRoot = path.join(resourcesDir, "app.asar");
  const runtimeDir = path.join(resourcesDir, "sandbox-runtime");
  if (!fs.existsSync(path.join(assetsDir, "preview-shell.html"))) {
    throw new Error("Packaged sandbox assets are unreadable");
  }
  if (!fs.existsSync(path.join(runtimeDir, "react.js"))) {
    throw new Error("Packaged sandbox runtime is missing");
  }
  const root = process.env.BOWER_VERIFY_ROOT;
  if (!root) throw new Error("BOWER_VERIFY_ROOT is required");
  const cacheRoot = path.join(root, "c");
  await fsp.mkdir(cacheRoot, { recursive: true });
  const vault = new VaultManager({ cacheRootOverride: cacheRoot });
  try {
    await vault.open(path.join(root, "vault"), { name: "Packaged Verify Vault", createIfMissing: true });
    const session = vault.getSessionRef();
    const source = [
      'import { useState } from "react";',
      'import { Check } from "lucide-react";',
      'import { motion } from "motion/react";',
      "",
      "export default function Component() {",
      "  const [count, setCount] = useState(0);",
      "  return (",
      '    <motion.div data-packaged-verify="true" className="flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-white">',
      "      <Check size={16} />",
      '      <button type="button" onClick={() => setCount((value) => value + 1)}>',
      "        packaged cold compile {count}",
      "      </button>",
      "    </motion.div>",
      "  );",
      "}",
      "",
    ].join("\\n");
    const runtimeDeps = ["react", "lucide-react", "motion"];
    const previewParams = {
      viewport: { width: 720, height: 480 },
      background: "taste",
      scale: 1,
      defaultProps: { label: "packaged" },
      autoplay: true,
      respectReducedMotion: true,
    };
    const tasteTokensCss = renderTasteCssVariables(deriveTasteTokens({}).tokens);
    await vault.upsertComponent({
      slug: "packaged-verify",
      name: "Packaged Verify",
      category: "micro-interaction",
      summary: "packaged cold preview compile verification",
      tags: ["packaged"],
      runtimeDeps,
      previewParams,
      code: source,
    });
    const compiler = new PreviewCompiler({
      vaultManager: vault,
      assetsDir,
      desktopRoot,
      sandboxRuntimeDir: runtimeDir,
    });

    const preview = await compiler.compile({
      source,
      runtimeDeps,
      previewParams,
      tasteTokensCss,
      forceRecompile: true,
    });
    const previewRoot = compiler.getPreviewRoot();
    if (!previewRoot) throw new Error("Preview root missing after compile");
    const previewDir = resolvePreviewCacheEntryDir(previewRoot, preview.cacheKey);
    const previewBaseCssPath = path.join(previewDir, "preview-base.css");
    if (previewBaseCssPath.length >= 200) {
      throw new Error(\`Preview cache path exceeds 200 chars: \${previewBaseCssPath.length}\`);
    }
    const previewBundle = await fsp.readFile(path.join(previewDir, "bundle.js"), "utf8");
    const previewHtml = await fsp.readFile(path.join(previewDir, "index.html"), "utf8");
    const previewBaseCss = await fsp.readFile(previewBaseCssPath, "utf8");
    if (previewBundle.length <= 0) throw new Error("Preview bundle.js is empty");
    new vm.Script(previewBundle);
    if (!previewBundle.includes("packaged cold compile")) {
      throw new Error("Preview bundle.js is missing component code");
    }
    if (!previewHtml.includes("data-preview-config=")) {
      throw new Error("Preview index.html is missing preview config");
    }
    if (!previewBaseCss.includes(".rounded-xl") || !previewBaseCss.includes(".bg-blue-600")) {
      throw new Error("Preview preview-base.css is missing offline compiled Tailwind utilities");
    }
    if (/https?:\\/\\//i.test(previewBaseCss)) {
      throw new Error("Preview preview-base.css contains forbidden remote URL");
    }
    const previewStat = await fsp.stat(path.join(previewDir, "bundle.js"));

    const smoke = await compiler.compileSmoke({ source, runtimeDeps });

    const exportRoot = path.join(root, "offline-export");
    const exported = await exportComponentBundle({
      vaultManager: vault,
      previewCompiler: compiler,
      request: { session, slug: "packaged-verify", targetDir: exportRoot },
      exportedAt: "2026-01-01T00:00:00.000Z",
    });
    const exportBundle = await fsp.readFile(
      path.join(exported.exportDir, "bundle.js"),
      "utf8",
    );
    const exportHtml = await fsp.readFile(
      path.join(exported.exportDir, "index.html"),
      "utf8",
    );
    const exportBaseCss = await fsp.readFile(
      path.join(exported.exportDir, "preview-base.css"),
      "utf8",
    );
    if (exportBundle.length <= 0) throw new Error("Export bundle.js is empty");
    new vm.Script(exportBundle);
    if (!exportBundle.includes("packaged cold compile")) {
      throw new Error("Export bundle.js is missing component code");
    }
    if (!exportBaseCss.includes(".rounded-xl") || !exportBaseCss.includes(".bg-blue-600")) {
      throw new Error("Export preview-base.css is missing offline compiled Tailwind utilities");
    }
    if (/https?:\\/\\//i.test(exportBaseCss)) {
      throw new Error("Export preview-base.css contains forbidden remote URL");
    }
    if (!exportHtml.includes("Content-Security-Policy")) {
      throw new Error("Export index.html is missing offline CSP meta");
    }
    if (exportHtml.includes("app.asar") || exportHtml.includes("bower-sandbox:")) {
      throw new Error("Export index.html leaked packaged paths or sandbox scheme");
    }
    const exportStat = await fsp.stat(path.join(exported.exportDir, "bundle.js"));

    const nonAsarRuntimeFiles = fs
      .readdirSync(runtimeDir)
      .map((entry) => path.join(runtimeDir, entry))
      .map((entry) => fs.realpathSync.native(entry));
    if (nonAsarRuntimeFiles.some((entry) => /app\\.asar[\\\\/]/i.test(entry))) {
      throw new Error("Sandbox runtime resolved inside app.asar");
    }

    console.log(
      JSON.stringify({
        ok: true,
        resourcesDir,
        assetsDir,
        runtimeDir,
        runtimeFileCount: nonAsarRuntimeFiles.length,
        preview: {
          cacheKey: preview.cacheKey,
          bundleBytes: preview.bundleBytes,
          diskBytes: previewStat.size,
          previewUrl: preview.previewUrl,
        },
        smoke: { warnings: smoke.warnings },
        export: {
          exportDir: exported.exportDir,
          files: exported.files,
          bundleBytes: exportBundle.length,
          diskBytes: exportStat.size,
        },
      }),
    );
  } finally {
    await vault.close().catch(() => undefined);
  }
}

main().catch((error) => {
  console.error("PACKAGED_PREVIEW_VERIFY_FAILED", error);
  process.exitCode = 1;
});
`;

assertPackagedLayout();
fs.mkdirSync(path.dirname(harnessOut), { recursive: true });
await build({
  stdin: {
    contents: harnessSource,
    resolveDir: desktopDir,
    sourcefile: "verify-packaged-preview.ts",
    loader: "ts",
  },
  outfile: harnessOut,
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  sourcemap: false,
  external: ["electron", "sharp", "esbuild", "node:sqlite"],
  logLevel: "warning",
  absWorkingDir: desktopDir,
});

const verifyRoot = fs.mkdtempSync(path.join(desktopDir, "dist", "vt-"));
let run;
try {
  run = spawnSync(bowerExe, [harnessOut], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      BOWER_PACKAGED_RESOURCES: resourcesDir,
      BOWER_VERIFY_ROOT: verifyRoot,
    },
    stdio: "inherit",
    cwd: desktopDir,
  });
  if (run.error) {
    throw run.error;
  }
} finally {
  fs.rmSync(verifyRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
if (run.status !== 0) {
  process.exit(run.status ?? 1);
}
fs.rmSync(harnessOut, { force: true });
