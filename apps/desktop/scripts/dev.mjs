import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import electronBinary from "electron";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, "..");
const devUrl = "http://127.0.0.1:5173";

async function waitForServer(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        return;
      }
    } catch {
      // Server not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for Vite dev server at ${url}`);
}

const buildProc = spawn(process.execPath, [path.join(__dirname, "build-electron.mjs")], {
  cwd: desktopDir,
  stdio: "inherit",
});

await new Promise((resolve, reject) => {
  buildProc.on("exit", (code) => {
    if (code === 0) resolve();
    else reject(new Error(`build-electron failed with exit code ${String(code)}`));
  });
});

const viteProc = spawn(process.execPath, [path.join(desktopDir, "node_modules/vite/bin/vite.js")], {
  cwd: desktopDir,
  stdio: "inherit",
});

let electronProc = null;

function shutdown() {
  if (electronProc && !electronProc.killed) {
    electronProc.kill();
  }
  if (!viteProc.killed) {
    viteProc.kill();
  }
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

try {
  await waitForServer(devUrl);
  electronProc = spawn(String(electronBinary), ["."], {
    cwd: desktopDir,
    stdio: "inherit",
    env: {
      ...process.env,
      VITE_DEV_SERVER_URL: devUrl,
    },
  });

  const exitCode = await new Promise((resolve) => {
    electronProc.on("exit", (code) => resolve(code ?? 0));
  });
  shutdown();
  process.exit(exitCode);
} catch (err) {
  shutdown();
  throw err;
}
