import fs from "node:fs";
import path from "node:path";
import { BOWER_SANDBOX_SCHEME } from "@bower/shared";
import { describe, expect, it } from "vitest";

const RENDERER_ROOT = path.resolve(import.meta.dirname, "..");
const DESKTOP_ROOT = path.resolve(RENDERER_ROOT, "../..");
const REPO_ROOT = path.resolve(DESKTOP_ROOT, "../..");

const NEW_PRICING_URL = "https://bower.gyanano.com/pricing";
const NEW_SITE_ORIGIN = "https://bower.gyanano.com";
const OLD_PRICING_HOST = ["bower", "app"].join(".");
const OLD_DOCS_HOST = ["bower-web-gyanano", "vercel", "app"].join(".");
const SANDBOX_DOMAIN = ["bower-sandbox", "vercel", "app"].join(".");

function collectFiles(dir: string, extensions: RegExp): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "release") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, extensions));
    } else if (extensions.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe("desktop Pro pricing external URL migration", () => {
  it("opens the Pro pricing page through the new bower.gyanano.com domain", () => {
    const appSrc = fs.readFileSync(path.join(RENDERER_ROOT, "App.tsx"), "utf8");
    const pricingCall = /await getHostBridge\(\)\.app\.openExternal\("([^"]+)"\)/.exec(appSrc);
    expect(pricingCall?.[1]).toBe(NEW_PRICING_URL);

    const openExternalLiterals = Array.from(
      appSrc.matchAll(/\.app\.openExternal\("([^"]+)"\)/g),
      (match) => match[1],
    );
    expect(openExternalLiterals).toEqual([NEW_PRICING_URL]);
    expect(appSrc).not.toContain(OLD_PRICING_HOST);
    expect(appSrc).not.toContain(OLD_DOCS_HOST);

    const fableDialogSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/fable/FableQuotaDialog.tsx"),
      "utf8",
    );
    const legacyDialogSrc = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/lab/QuotaDialogs.tsx"),
      "utf8",
    );
    expect(fableDialogSrc).toContain("了解早鸟 Pro");
    expect(legacyDialogSrc).toContain("查看 Pro 订阅");
  });

  it("keeps old domains out of desktop, shared, extension, docs, scripts, and README", () => {
    const files = [
      ...collectFiles(RENDERER_ROOT, /\.(ts|tsx|js|jsx|html|css)$/),
      ...collectFiles(path.join(DESKTOP_ROOT, "src/main"), /\.(ts|tsx|js|jsx)$/),
      ...collectFiles(path.join(REPO_ROOT, "packages"), /\.(ts|tsx|js|jsx)$/),
      ...collectFiles(path.join(REPO_ROOT, "browser-extension"), /\.(js|json|html)$/),
      ...collectFiles(path.join(REPO_ROOT, "docs"), /\.(md|mts|ts|vue)$/),
      ...collectFiles(path.join(REPO_ROOT, "scripts"), /\.(mjs|js|cjs)$/),
      path.join(REPO_ROOT, "README.md"),
      path.join(DESKTOP_ROOT, "vite.config.ts"),
      path.join(DESKTOP_ROOT, "electron-builder.yml"),
      path.join(REPO_ROOT, "vercel.json"),
    ];
    expect(files.length).toBeGreaterThan(100);
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      expect(
        content,
        `${path.relative(REPO_ROOT, file)} still contains old pricing host`,
      ).not.toContain(OLD_PRICING_HOST);
      expect(
        content,
        `${path.relative(REPO_ROOT, file)} still contains old docs host`,
      ).not.toContain(OLD_DOCS_HOST);
    }
  });

  it("updates README links to bower.gyanano.com and keeps documentation paths", () => {
    const readme = fs.readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
    expect(readme).toContain(`${NEW_SITE_ORIGIN}/`);
    expect(readme).toContain(`${NEW_SITE_ORIGIN}/docs`);
    expect(readme).toContain(`${NEW_SITE_ORIGIN}/docs/guide/browser-extension`);
    expect(readme).toContain(`${NEW_SITE_ORIGIN}/docs/guide/quick-start`);
    expect(readme).toContain(`${NEW_SITE_ORIGIN}/docs/guide/vault-and-sync`);
    expect(readme).not.toContain(OLD_PRICING_HOST);
    expect(readme).not.toContain(OLD_DOCS_HOST);
  });

  it("does not treat the sandbox domain as a legacy pricing/docs host and preserves bower-sandbox", () => {
    // The Bower repo has no literal sandbox Vercel domain; the sandbox scheme/CSP must stay intact.
    expect(BOWER_SANDBOX_SCHEME).toBe("bower-sandbox");
    const sharedConstants = fs.readFileSync(
      path.join(REPO_ROOT, "packages/shared/src/constants.ts"),
      "utf8",
    );
    const rendererHtml = fs.readFileSync(path.join(RENDERER_ROOT, "index.html"), "utf8");
    const sandboxProtocolSource = fs.readFileSync(
      path.join(DESKTOP_ROOT, "src/main/sandbox-protocol.ts"),
      "utf8",
    );
    expect(sharedConstants).toMatch(/BOWER_SANDBOX_SCHEME = "bower-sandbox"/);
    expect(rendererHtml).toMatch(/frame-src 'self' bower-sandbox:/);
    expect(sandboxProtocolSource).toContain("protocol.handle(BOWER_SANDBOX_SCHEME");
    expect(sandboxProtocolSource).toContain("BOWER_SANDBOX_SCHEME}://");

    const legacyHostMatcher = new RegExp(
      `(?:^|[^a-z0-9-])(?:${OLD_PRICING_HOST.replaceAll(".", "\\.")}|${OLD_DOCS_HOST.replaceAll(".", "\\.")})(?=$|[^a-z0-9-])`,
      "i",
    );
    expect(legacyHostMatcher.test(`https://${OLD_PRICING_HOST}/pricing`)).toBe(true);
    expect(legacyHostMatcher.test(`https://${OLD_DOCS_HOST}/docs`)).toBe(true);
    expect(legacyHostMatcher.test(`https://${SANDBOX_DOMAIN}/preview`)).toBe(false);

    const sandboxMatches = [
      ...collectFiles(RENDERER_ROOT, /\.(ts|tsx|js|jsx|html|css)$/),
      ...collectFiles(path.join(DESKTOP_ROOT, "src/main"), /\.(ts|tsx|js|jsx)$/),
      ...collectFiles(path.join(REPO_ROOT, "packages"), /\.(ts|tsx|js|jsx)$/),
    ].flatMap((file) => {
      const content = fs.readFileSync(file, "utf8");
      return content.includes(SANDBOX_DOMAIN) ? [path.relative(REPO_ROOT, file)] : [];
    });
    // If a sandbox Vercel literal ever enters the repo, it must keep the sandbox host verbatim.
    for (const file of sandboxMatches) {
      expect(fs.readFileSync(path.join(REPO_ROOT, file), "utf8")).toContain(SANDBOX_DOMAIN);
    }
  });
});
