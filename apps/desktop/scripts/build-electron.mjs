import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, "..");
const requireFromDesktop = createRequire(path.join(desktopDir, "package.json"));

const JS_RESERVED_WORDS = new Set([
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "new",
  "null",
  "return",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
  "let",
  "static",
  "implements",
  "interface",
  "package",
  "private",
  "protected",
  "public",
  "await",
]);

function createCjsNamedExportWrapper(specifier) {
  const moduleExports = requireFromDesktop(specifier);
  const keys = Object.keys(moduleExports).filter(
    (key) =>
      /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) && key !== "default" && !JS_RESERVED_WORDS.has(key),
  );
  return [
    `import * as __ns from ${JSON.stringify(specifier)};`,
    "const __mod = __ns.default ?? __ns;",
    "export default __mod;",
    ...keys.map((key) => `export const ${key} = __mod[${JSON.stringify(key)}];`),
  ].join("\n");
}

async function buildSandboxRuntime() {
  const runtimeDir = path.join(desktopDir, "resources", "sandbox-runtime");
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "bower-sandbox-runtime-"));
  try {
    const entries = {
      react: createCjsNamedExportWrapper("react"),
      "react-jsx-runtime": createCjsNamedExportWrapper("react/jsx-runtime"),
      "react-jsx-dev-runtime": createCjsNamedExportWrapper("react/jsx-dev-runtime"),
      "react-dom": createCjsNamedExportWrapper("react-dom"),
      "react-dom-client": createCjsNamedExportWrapper("react-dom/client"),
      "lucide-react": 'export * from "lucide-react";',
      motion: 'export * from "motion";',
      "motion-react": 'export * from "motion/react";',
    };
    for (const [name, contents] of Object.entries(entries)) {
      fs.writeFileSync(path.join(workDir, `${name}.js`), contents, "utf8");
    }
    fs.rmSync(runtimeDir, { recursive: true, force: true });
    fs.mkdirSync(runtimeDir, { recursive: true });
    await build({
      entryPoints: Object.fromEntries(
        Object.keys(entries).map((name) => [name, path.join(workDir, `${name}.js`)]),
      ),
      outdir: runtimeDir,
      entryNames: "[name]",
      chunkNames: "chunk-[hash]",
      bundle: true,
      splitting: true,
      format: "esm",
      platform: "browser",
      target: "chrome130",
      minify: true,
      treeShaking: true,
      nodePaths: [path.join(desktopDir, "node_modules")],
      define: { "process.env.NODE_ENV": '"production"' },
      logLevel: "warning",
      absWorkingDir: desktopDir,
    });
    for (const fileName of [
      "react.js",
      "react-jsx-runtime.js",
      "react-jsx-dev-runtime.js",
      "react-dom.js",
      "react-dom-client.js",
      "lucide-react.js",
      "motion.js",
      "motion-react.js",
    ]) {
      const stat = fs.statSync(path.join(runtimeDir, fileName));
      if (!stat.isFile() || stat.size <= 0) {
        throw new Error(`Sandbox runtime module is empty or missing: ${fileName}`);
      }
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

function loadSupabaseUrlForMain() {
  if (process.env.VITE_SUPABASE_URL?.trim()) {
    return process.env.VITE_SUPABASE_URL.trim();
  }
  const mode = (process.env.NODE_ENV?.trim() || "production").toLowerCase();
  const envFileNames = Array.from(
    new Set([`.env.${mode}.local`, `.env.${mode}`, ".env.local", ".env"]),
  );
  for (const fileName of envFileNames) {
    const envPath = path.join(desktopDir, fileName);
    try {
      if (!fs.existsSync(envPath)) continue;
      const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const match = /^(?:export\s+)?VITE_SUPABASE_URL\s*=\s*(.*)$/.exec(trimmed);
        if (!match) continue;
        const rawValue = match[1]?.trim() ?? "";
        const unquoted =
          (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
          (rawValue.startsWith("'") && rawValue.endsWith("'"))
            ? rawValue.slice(1, -1)
            : rawValue;
        if (unquoted.trim()) return unquoted.trim();
      }
    } catch {
      // Ignore unreadable env files; renderer will surface unconfigured state.
    }
  }
  return "";
}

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
    define: {
      "process.env.VITE_SUPABASE_URL": JSON.stringify(loadSupabaseUrlForMain()),
    },
  });

  const sandboxAssetsSrc = path.join(desktopDir, "src/main/sandbox-assets");
  const sandboxAssetsDest = path.join(desktopDir, "dist/main/sandbox-assets");
  fs.rmSync(sandboxAssetsDest, { recursive: true, force: true });
  fs.cpSync(sandboxAssetsSrc, sandboxAssetsDest, { recursive: true });

  const tailwindIndexPath = requireFromDesktop.resolve("tailwindcss/index.css");
  const cleanTailwindIndex = fs
    .readFileSync(tailwindIndexPath, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  if (!cleanTailwindIndex.trim()) {
    throw new Error("Bundled tailwindcss/index.css is empty");
  }
  if (/https?:\/\//i.test(cleanTailwindIndex)) {
    throw new Error("Bundled tailwindcss/index.css unexpectedly contains remote URLs");
  }
  fs.writeFileSync(path.join(sandboxAssetsDest, "tailwind-index.css"), cleanTailwindIndex, "utf8");

  await buildSandboxRuntime();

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
