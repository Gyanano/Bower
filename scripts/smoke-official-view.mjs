import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const desktopDir = path.join(repoRoot, "apps", "desktop");
const requireDesktop = createRequire(path.join(desktopDir, "package.json"));
const esbuild = requireDesktop("esbuild");
const electronBinary = requireDesktop("electron");
const scanner = path.join(__dirname, "verify-leak-scan.mjs");

function parseArgs(argv) {
  const args = { outDir: null, smokeRunDir: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--out") {
      args.outDir = path.resolve(argv[i + 1] ?? "");
      i += 1;
    } else if (argv[i] === "--workdir") {
      args.smokeRunDir = path.resolve(argv[i + 1] ?? "");
      i += 1;
    }
  }
  if (!args.outDir) {
    args.outDir = fs.mkdtempSync(path.join(os.tmpdir(), "bower-smoke-official-"));
  }
  if (!args.smokeRunDir) {
    args.smokeRunDir = args.outDir;
  }
  fs.mkdirSync(args.outDir, { recursive: true });
  fs.mkdirSync(args.smokeRunDir, { recursive: true });
  return args;
}

const args = parseArgs(process.argv.slice(2));
const workDir = path.join(args.smokeRunDir, "harness");
const bundleDir = path.join(workDir, "bundle");
fs.mkdirSync(bundleDir, { recursive: true });

async function buildBundles() {
  await esbuild.build({
    entryPoints: {
      "official-view": path.join(desktopDir, "src/main/official-view.ts"),
      "catalog-service": path.join(desktopDir, "src/main/catalog-service.ts"),
      "fable-effects-helpers": path.join(desktopDir, "src/renderer/lib/fable-effects-helpers.ts"),
    },
    outdir: bundleDir,
    outExtension: { ".js": ".cjs" },
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron", "sharp"],
    nodePaths: [path.join(desktopDir, "node_modules"), path.join(repoRoot, "node_modules")],
    logLevel: "silent",
  });
  await esbuild.build({
    entryPoints: [path.join(desktopDir, "src/renderer/lib/overlay-stack.ts")],
    outfile: path.join(bundleDir, "overlay-stack.js"),
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "BowerOverlaySmoke",
    target: "chrome130",
    nodePaths: [path.join(desktopDir, "node_modules"), path.join(repoRoot, "node_modules")],
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
}

function writeHostHtml() {
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>smoke host</title></head>
<body style="background:#121315;color:#f1f3f5">
<div id="palette" data-open="false">palette</div>
<button id="smoke-outer-trigger" type="button" style="position:fixed;left:0;top:0;z-index:1">outer</button>
<input id="smoke-host-input" type="text" aria-label="smoke host input" style="position:fixed;left:0;top:28px;z-index:1" />
<div id="official-slot" style="position:fixed;left:32px;top:44px;width:300px;height:200px;pointer-events:none"></div>
<script src="./bundle/overlay-stack.js"></script>
<script>
window.__smoke = { hostKey: 0, paletteCount: 0, paletteOpen: false, paletteClosed: 0, escaped: [], nestedCount: 0 };
window.openPalette = function() {
  if (window.__smoke.paletteOpen) return;
  window.__smoke.paletteOpen = true;
  window.__smoke.paletteCount += 1;
  document.getElementById('palette').dataset.open = 'true';
  BowerOverlaySmoke.overlayStack.push({
    id: 'palette',
    onEscape: function() {
      BowerOverlaySmoke.overlayStack.remove('palette');
      window.__smoke.paletteOpen = false;
      window.__smoke.paletteClosed += 1;
      document.getElementById('palette').dataset.open = 'false';
    }
  });
};
window.pushNested = function() {
  window.__smoke.nestedCount = 2;
  BowerOverlaySmoke.overlayStack.push({
    id: 'nested-outer',
    onEscape: function() {
      BowerOverlaySmoke.overlayStack.remove('nested-outer');
      window.__smoke.nestedCount = 0;
      window.__smoke.escaped.push('outer');
    }
  });
  BowerOverlaySmoke.overlayStack.push({
    id: 'nested-inner',
    onEscape: function() {
      BowerOverlaySmoke.overlayStack.remove('nested-inner');
      window.__smoke.nestedCount = 1;
      window.__smoke.escaped.push('inner');
    }
  });
};
window.addEventListener('keydown', function(event) {
  var key = (event.key || '').toLowerCase();
  if ((event.ctrlKey || event.metaKey) && key === 'k') {
    event.preventDefault();
    window.__smoke.hostKey += 1;
    window.openPalette();
  }
});
</script></body></html>`;
  const hostHtml = path.join(workDir, "host.html");
  fs.writeFileSync(hostHtml, html, "utf8");
  return hostHtml;
}

function writeElectronMain(hostHtml) {
  const screenshotPath = path.join(workDir, "production-preview.png");
  const mainSource = `
const { app, BrowserWindow, WebContentsView, session, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { OfficialEffectsViewController } = require(${JSON.stringify(path.join(bundleDir, "official-view.cjs"))});
const { cssRectToDipBounds } = require(${JSON.stringify(path.join(bundleDir, "fable-effects-helpers.cjs"))});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const step = (name, extra) => {
  const line = "SMOKE_STEP " + name + (extra === undefined ? "" : " " + JSON.stringify(extra)) + "\\n";
  console.log(line.trim());
  try { fs.appendFileSync(${JSON.stringify(path.join(workDir, "steps.log"))}, line, "utf8"); } catch {}
};
const MODE = process.env.SMOKE_MODE || "journey";
const USER_DATA = process.env.SMOKE_USER_DATA_DIR;
const HOST_HTML = ${JSON.stringify(hostHtml)};
const SCREENSHOT = ${JSON.stringify(screenshotPath)};
if (USER_DATA) {
  fs.mkdirSync(USER_DATA, { recursive: true });
  app.setPath("userData", USER_DATA);
}

function createHarness(harnessOptions = {}) {
  const states = [];
  const externalLinks = [];
  let paletteRequests = 0;
  let capturedView = null;
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    show: false,
    backgroundColor: "#121315",
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const controller = new OfficialEffectsViewController({
    getUserDataDir: () => USER_DATA,
    getMainWindow: () => win,
    getSession: (partition, options) => session.fromPartition(partition, { cache: options ? options.cache === true : false }),
    createView: (options) => {
      capturedView = new WebContentsView(options);
      if (typeof harnessOptions.onView === "function") harnessOptions.onView(capturedView);
      return capturedView;
    },
    focusHost: () => { win.webContents.focus(); },
    emitState: (state) => { states.push(state); },
    emitPaletteRequested: () => {
      paletteRequests += 1;
      if (!win.isDestroyed()) {
        void win.webContents.executeJavaScript("window.openPalette && window.openPalette()").catch(() => undefined);
      }
    },
    emitExternalLink: (url) => { externalLinks.push(url); },
    openExternal: async () => undefined,
    loadTimeoutMs: 20000,
  });
  return {
    win, controller, states, externalLinks,
    get paletteRequests() { return paletteRequests; },
    get view() { return capturedView; },
  };
}

async function waitForPhase(states, phases, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const last = states[states.length - 1];
    if (last && phases.includes(last.phase)) return last;
    await sleep(200);
  }
  return states[states.length - 1] || null;
}

async function inspectProduction(harness) {
  const view = harness.view;
  return view.webContents.executeJavaScript(\`(() => {
    const iframes = [...document.querySelectorAll('iframe')].map((f) => {
      const r = f.getBoundingClientRect();
      return {
        src: f.src,
        sandbox: f.getAttribute('sandbox'),
        allow: f.getAttribute('allow'),
        title: f.getAttribute('title'),
        rect: { x: r.x, y: r.y, w: r.width, h: r.height },
      };
    });
    return {
      href: location.href,
      title: document.title,
      topIsSelf: window.top === window.self,
      parentIsSelf: window.parent === window.self,
      bodyBackground: getComputedStyle(document.documentElement).backgroundColor,
      iframes,
      textSample: (document.body.innerText || '').slice(0, 400),
      embedData: document.querySelector('[data-embed]') ? document.querySelector('[data-embed]').getAttribute('data-embed') : null,
      cardCount: document.querySelectorAll('[data-effect]').length,
      embeddedAccount: (() => {
        const root = document.querySelector('[data-testid="embed-account"]');
        const quota = document.querySelector('[data-testid="embed-quota"]');
        return {
          text: root ? root.innerText : null,
          signedOutCount: root ? ((root.innerText || '').match(/未登录官网账号/g) || []).length : -1,
          quotaDisplay: quota ? getComputedStyle(quota).display : null,
        };
      })(),
      sandboxedFramesInDom: [...document.querySelectorAll('iframe')].map((f) => f.getAttribute('sandbox')),
    };
  })()\`);
}

async function testWrongAncestor(sandboxUrl) {
  const messages = [];
  const failures = [];
  const evil = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  evil.webContents.on("console-message", (details, ...rest) => {
    const message = details && typeof details === "object" && "message" in details ? details.message : String(rest[1] ?? details ?? "");
    messages.push(String(message));
  });
  evil.webContents.on("did-fail-load", (_event, code, desc, url, isMainFrame) => {
    failures.push({ code, desc, url, isMainFrame });
  });
  await evil.loadURL("data:text/html," + encodeURIComponent("<!doctype html><html><body style='margin:0'><iframe id='f' style='width:640px;height:420px;border:0'></iframe></body></html>"));
  await evil.webContents.executeJavaScript("document.getElementById('f').src = " + JSON.stringify(sandboxUrl));
  await sleep(3000);
  const e2e = evil.webContents.executeJavaScript("(() => ({ href: location.href, iframeCount: document.querySelectorAll('iframe').length }))()").catch(() => null);
  const page = await e2e;
  evil.destroy();
  const relevant = messages.filter((m) => /frame-ancestors|Refused to frame|Content Security Policy/i.test(m));
  return { sandboxUrl, failures, relevantConsole: relevant.slice(0, 5), page };
}

async function runJourney() {
  const result = { ok: false, mode: MODE, checks: {} };
  const harness = createHarness();
  try {
    step("journey:start", { userData: USER_DATA });
    await harness.win.loadFile(HOST_HTML);
    step("journey:host-loaded");
    await harness.controller.initialize();
    step("journey:controller-initialized");
    await harness.controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 0 });
    await harness.controller.setBounds({ x: 0, y: 0, width: 1280, height: 760 });
    await harness.controller.load({ locale: "zh", slug: "" });
    step("journey:load-called");
    const loaded = await waitForPhase(harness.states, ["ready", "unavailable", "crashed"], 30000);
    step("journey:phase", loaded);
    result.checks.mainReady = loaded && loaded.phase === "ready";
    result.statesBefore = harness.states.slice();
    if (!result.checks.mainReady) throw new Error("production /tools did not become ready: " + JSON.stringify(loaded));
    await sleep(1800);
    const initial = await inspectProduction(harness);
    step("journey:initial-inspected", { href: initial.href, cards: initial.cardCount });
    result.checks.initialDom = initial;
    result.checks.initialTopNoParent = initial.topIsSelf === true && initial.parentIsSelf === true;
    result.checks.darkBackground = initial.bodyBackground === "rgb(18, 19, 21)";
    result.checks.embedRoute = initial.href.startsWith("https://bower.gyanano.com/tools?embed=1&lang=zh");
    result.checks.renderedCards = initial.cardCount > 0;
    result.checks.signedOutLabelMerged =
      initial.embeddedAccount &&
      initial.embeddedAccount.signedOutCount === 1 &&
      initial.embeddedAccount.quotaDisplay === "none";
    try {
      result.checks.overlayFocus = await harness.win.webContents.executeJavaScript(\`(() => {
        const stack = new BowerOverlaySmoke.OverlayStack({ isDocumentFocused: () => true });
        const outer = document.getElementById('smoke-outer-trigger');
        outer.focus();
        stack.push({ id: 'smoke-settings', onEscape: function() {} });
        const inner = document.createElement('button');
        inner.id = 'smoke-quick-trigger';
        inner.textContent = 'quick';
        document.body.appendChild(inner);
        inner.focus();
        stack.push({ id: 'smoke-quick', onEscape: function() {} });
        stack.handleEscapeForTest();
        stack.remove('smoke-quick');
        const nestedActive = document.activeElement && document.activeElement.id;
        stack.remove('smoke-settings');
        inner.remove();
        let officialCallbacks = 0;
        const officialStack = new BowerOverlaySmoke.OverlayStack({ isDocumentFocused: () => false });
        officialStack.setOfficialFocusContextProvider(() => ({
          routeKey: '/tools?embed=1',
          navSeq: 7,
          focusOfficialView: () => { officialCallbacks += 1; },
        }));
        officialStack.push({ id: 'official-palette', onEscape: function() {} });
        officialStack.handleEscapeForTest();
        officialStack.remove('official-palette');
        return { nestedActive: nestedActive, nestedRestored: nestedActive === 'smoke-quick-trigger', officialCallbacks: officialCallbacks };
      })()\`);
      result.checks.overlayFocusPassed =
        result.checks.overlayFocus.nestedRestored === true &&
        result.checks.overlayFocus.officialCallbacks === 1;
    } catch (err) {
      result.checks.overlayFocusError = String(err);
      result.checks.overlayFocusPassed = false;
    }

    // Host focus Ctrl+K opens exactly one palette; nested Escape closes one layer at a time.
    await harness.win.webContents.sendInputEvent({ type: "keyDown", keyCode: "K", modifiers: ["control"] });
    await harness.win.webContents.sendInputEvent({ type: "keyUp", keyCode: "K", modifiers: ["control"] });
    await sleep(250);
    const hostPaletteState = await harness.win.webContents.executeJavaScript("window.__smoke");
    step("journey:host-palette", hostPaletteState);
    result.checks.hostPalette = { count: hostPaletteState.paletteCount, hostKey: hostPaletteState.hostKey, open: hostPaletteState.paletteOpen };
    await harness.win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    await harness.win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    await sleep(150);
    await harness.win.webContents.executeJavaScript("window.pushNested()");
    await harness.win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    await harness.win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    await sleep(150);
    const afterFirstEsc = await harness.win.webContents.executeJavaScript("Object.assign({}, window.__smoke, { overlayCount: BowerOverlaySmoke.overlayStack.getCount() })");
    await harness.win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    await harness.win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    await sleep(150);
    const afterSecondEsc = await harness.win.webContents.executeJavaScript("Object.assign({}, window.__smoke, { overlayCount: BowerOverlaySmoke.overlayStack.getCount() })");
    result.checks.escStack = {
      afterFirst: { escaped: afterFirstEsc.escaped, nestedCount: afterFirstEsc.nestedCount, overlayCount: afterFirstEsc.overlayCount },
      afterSecond: { escaped: afterSecondEsc.escaped, nestedCount: afterSecondEsc.nestedCount, overlayCount: afterSecondEsc.overlayCount },
      paletteClosed: afterSecondEsc.paletteClosed,
    };

    // Open magnetic detail and inspect sandbox iframe.
    const click = await harness.view.webContents.executeJavaScript(\`(() => {
      const card = document.querySelector('[data-effect="magnetic"]');
      const link = card && card.querySelector('a');
      if (!link) return { clicked: false };
      link.click();
      return { clicked: true, href: link.getAttribute('href') };
    })()\`);
    step("journey:clicked-magnetic", click);
    result.checks.openMagnetic = click;
    await sleep(4500);
    const detail = await inspectProduction(harness);
    step("journey:detail-inspected", { iframes: detail.iframes.length, href: detail.href });
    result.checks.detailDom = detail;
    const iframe = detail.iframes[0] || null;
    result.checks.iframe = iframe;
    result.checks.iframeSandboxOnlyAllowScripts = Boolean(iframe && iframe.sandbox === "allow-scripts");
    result.checks.iframeAllowEmpty = Boolean(iframe && (iframe.allow === "" || iframe.allow === null));
    result.checks.sandboxHandshakeLoaded =
      Boolean(detail.textSample) &&
      detail.textSample.includes("实时预览") &&
      !detail.textSample.includes("正在载入预览");
    let sandboxCsp = null;
    let sandboxOriginCheck = null;
    if (iframe) {
      const parsed = new URL(iframe.src);
      result.checks.iframeOrigin = parsed.origin;
      result.checks.iframePath = parsed.pathname;
      result.checks.iframeNonceHash = /^#n=[0-9a-f]{16,64}$/.test(parsed.hash);
      const response = await fetch(iframe.src);
      sandboxCsp = response.headers.get("content-security-policy");
      result.checks.sandboxCsp = sandboxCsp;
      const cspDirectives = typeof sandboxCsp === "string" ? sandboxCsp.split(";").map((part) => part.trim()) : [];
      const frameAncestors = cspDirectives.find((part) => part.startsWith("frame-ancestors")) || "";
      result.checks.frameAncestors = frameAncestors;
      result.checks.sandboxCspFrameAncestorsPinned =
        frameAncestors === "frame-ancestors https://bower.gyanano.com";
      // Check child frames (opaque origin) through Electron frame APIs when accessible.
      const mainFrame = harness.view.webContents.mainFrame;
      const frames = typeof mainFrame.framesInSubtree === "function" ? mainFrame.framesInSubtree : mainFrame.frames;
      result.checks.frameUrls = [...frames].map((f) => f.url);
      sandboxOriginCheck = [];
      for (const frame of frames) {
        if (!String(frame.url).startsWith("https://bower-sandbox.vercel.app/e/")) continue;
        try {
          const info = await frame.executeJavaScript("({ href: location.href, locationOrigin: location.origin, windowOrigin: window.origin, selfOrigin: self.origin, ready: document.readyState })");
          sandboxOriginCheck.push(info);
        } catch (err) {
          sandboxOriginCheck.push({ error: String(err) });
        }
      }
      result.checks.sandboxFrameOrigin = sandboxOriginCheck;
      result.checks.opaqueNullOrigin = sandboxOriginCheck.some(
        (entry) =>
          entry &&
          (entry.windowOrigin === "null" || entry.selfOrigin === "null" || entry.locationOrigin === "null"),
      );
      step("journey:wrong-ancestor-start");
      result.checks.wrongAncestor = await testWrongAncestor(iframe.src);
      step("journey:wrong-ancestor-done", result.checks.wrongAncestor);
    }

    // Main-frame focus Ctrl+K -> single palette request.
    harness.view.webContents.focus();
    const paletteBeforeMain = harness.paletteRequests;
    harness.view.webContents.sendInputEvent({ type: "keyDown", keyCode: "K", modifiers: ["control"] });
    harness.view.webContents.sendInputEvent({ type: "keyUp", keyCode: "K", modifiers: ["control"] });
    await sleep(400);
    result.checks.mainFramePaletteDelta = harness.paletteRequests - paletteBeforeMain;
    // Simulate host overlay opening: hides view and returns focus to host; close palette with Escape.
    await harness.controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 1 });
    await harness.win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    await harness.win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    await sleep(150);
    await harness.controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 0 });
    await sleep(150);

    // Sandbox iframe focus Ctrl+K -> still exactly one palette request.
    if (iframe && iframe.rect.w > 0 && iframe.rect.h > 0) {
      const cx = Math.round(iframe.rect.x + iframe.rect.w / 2);
      const cy = Math.round(iframe.rect.y + iframe.rect.h / 2);
      harness.view.webContents.sendInputEvent({ type: "mouseDown", x: cx, y: cy, button: "left", clickCount: 1 });
      harness.view.webContents.sendInputEvent({ type: "mouseUp", x: cx, y: cy, button: "left", clickCount: 1 });
      await sleep(500);
      const paletteBeforeSandbox = harness.paletteRequests;
      harness.view.webContents.sendInputEvent({ type: "keyDown", keyCode: "K", modifiers: ["control"] });
      harness.view.webContents.sendInputEvent({ type: "keyUp", keyCode: "K", modifiers: ["control"] });
      await sleep(400);
      result.checks.sandboxFramePaletteDelta = harness.paletteRequests - paletteBeforeSandbox;
    }

    step("journey:palettes", { main: result.checks.mainFramePaletteDelta, sandbox: result.checks.sandboxFramePaletteDelta });

    // P1-4 focus restoration: slider / sandbox focused before Ctrl+K-like overlay hide must be focused again.
    try {
      await harness.win.show();
      await harness.win.focus();
      await sleep(250);
      const sliderInfo = await harness.view.webContents.executeJavaScript(\`(() => {
        const el = document.querySelector('input[type="range"]');
        if (!el) return null;
        el.focus();
        return { value: el.value, active: document.activeElement === el };
      })()\`);
      await harness.win.webContents.executeJavaScript("document.getElementById('smoke-host-input').focus()");
      await harness.controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 1 });
      await harness.controller.focus();
      await harness.controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 0 });
      await sleep(250);
      const restoredSlider = await harness.view.webContents.executeJavaScript(\`(() => {
        const a = document.activeElement;
        return { tag: a && a.tagName, type: a && a.type, value: a && a.value, hasFocus: document.hasFocus() };
      })()\`);
      const beforeKeyValue = restoredSlider.value;
      let arrowError = null;
      try {
        const dbg = harness.view.webContents.debugger;
        if (!dbg.isAttached()) dbg.attach("1.3");
        await dbg.sendCommand("Input.dispatchKeyEvent", {
          type: "rawKeyDown",
          key: "ArrowRight",
          code: "ArrowRight",
          windowsVirtualKeyCode: 39,
          nativeVirtualKeyCode: 39,
        });
        await dbg.sendCommand("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: "ArrowRight",
          code: "ArrowRight",
          windowsVirtualKeyCode: 39,
          nativeVirtualKeyCode: 39,
        });
        await sleep(200);
        dbg.detach();
      } catch (err) {
        arrowError = String(err);
        harness.view.webContents.sendInputEvent({ type: "keyDown", keyCode: "Right" });
        harness.view.webContents.sendInputEvent({ type: "keyUp", keyCode: "Right" });
        await sleep(200);
      }
      const afterKeyValue = await harness.view.webContents.executeJavaScript("document.activeElement && document.activeElement.value");
      result.checks.sliderFocusRestore = {
        sliderFound: Boolean(sliderInfo),
        initialActive: Boolean(sliderInfo && sliderInfo.active),
        restored: restoredSlider,
        webFocused: harness.view.webContents.isFocused(),
        hostFocused: harness.win.webContents.isFocused(),
        viewVisible: harness.view.getVisible(),
        beforeKeyValue: beforeKeyValue,
        afterKeyValue: afterKeyValue,
        arrowError: arrowError,
      };
      result.checks.sliderFocusRestorePassed = Boolean(
        sliderInfo && sliderInfo.active &&
        restoredSlider.hasFocus === true &&
        restoredSlider.type === "range" &&
        afterKeyValue !== beforeKeyValue &&
        harness.view.webContents.isFocused() === true
      );
      const mainFrame = harness.view.webContents.mainFrame;
      const frames = typeof mainFrame.framesInSubtree === "function" ? mainFrame.framesInSubtree : mainFrame.frames;
      const sandboxFrame = [...frames].find((f) => String(f.url).startsWith("https://bower-sandbox.vercel.app/e/")) || null;
      let sandboxFocus = { frameFound: Boolean(sandboxFrame) };
      if (sandboxFrame && iframe) {
        const target = await sandboxFrame.executeJavaScript(\`(() => {
          const el = document.querySelector('button, a[href], [tabindex="0"]');
          if (!el) return null;
          el.focus();
          const r = el.getBoundingClientRect();
          return {
            x: r.x + r.width / 2,
            y: r.y + r.height / 2,
            tag: el.tagName,
            activeTag: document.activeElement && document.activeElement.tagName,
            hasFocus: document.hasFocus(),
          };
        })()\`);
        if (target) {
          let before = target;
          if (!target.hasFocus) {
            const freshIframeRect = await harness.view.webContents.executeJavaScript(
              "(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return { x: r.x, y: r.y }; })()",
            );
            const sx = Math.round(freshIframeRect.x + target.x);
            const sy = Math.round(freshIframeRect.y + target.y);
            harness.view.webContents.sendInputEvent({ type: "mouseDown", x: sx, y: sy, button: "left", clickCount: 1 });
            harness.view.webContents.sendInputEvent({ type: "mouseUp", x: sx, y: sy, button: "left", clickCount: 1 });
            await sleep(300);
            before = await sandboxFrame.executeJavaScript(
              "({ activeTag: document.activeElement && document.activeElement.tagName, hasFocus: document.hasFocus() })",
            );
          }
          await harness.win.webContents.executeJavaScript("document.getElementById('smoke-host-input').focus()");
          await harness.controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 1 });
          await harness.controller.focus();
          await harness.controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 0 });
          await sleep(300);
          const after = await sandboxFrame.executeJavaScript(
            "({ activeTag: document.activeElement && document.activeElement.tagName, hasFocus: document.hasFocus() })",
          );
          sandboxFocus = {
            frameFound: true,
            target: { tag: target.tag, x: target.x, y: target.y },
            before: before,
            after: after,
            webFocused: harness.view.webContents.isFocused(),
            hostFocused: harness.win.webContents.isFocused(),
            viewVisible: harness.view.getVisible(),
          };
        }
      }
      result.checks.sandboxFocusRestore = sandboxFocus;
      result.checks.sandboxFocusRestorePassed = Boolean(
        sandboxFocus.target &&
        sandboxFocus.before &&
        sandboxFocus.before.activeTag === sandboxFocus.target.tag &&
        sandboxFocus.before.hasFocus === true &&
        sandboxFocus.after &&
        sandboxFocus.after.activeTag === sandboxFocus.target.tag &&
        sandboxFocus.after.hasFocus === true &&
        sandboxFocus.webFocused === true
      );
    } catch (err) {
      result.checks.focusRestoreError = String(err);
      result.checks.sliderFocusRestorePassed = false;
      result.checks.sandboxFocusRestorePassed = false;
    }

    // Exercise the copy flow path on the production page (logged out -> login prompt only, no charge).
    try {
      result.checks.copyClick = await harness.view.webContents.executeJavaScript(\`(() => {
        const btn = [...document.querySelectorAll('button')].find((b) => /React/.test(b.textContent || ''));
        if (!btn) return { clicked: false };
        btn.click();
        return { clicked: true, label: (btn.textContent || '').trim().slice(0, 40) };
      })()\`);
      await sleep(600);
    } catch (err) {
      result.checks.copyClick = { clicked: false, error: String(err) };
    }
    // Capture rendered production preview page.
    step("journey:capture-start");
    try {
      const image = await harness.view.webContents.capturePage();
      const size = image.getSize();
      if (size.width > 0 && size.height > 0) {
        fs.writeFileSync(SCREENSHOT, image.toPNG());
        result.checks.screenshot = { path: SCREENSHOT, width: size.width, height: size.height, bytes: fs.statSync(SCREENSHOT).size };
      }
    } catch (err) {
      result.checks.screenshotError = String(err);
    }

    step("journey:capture-done");
    // Real renderer-process crash degradation and retry recovery.
    harness.view.webContents.forcefullyCrashRenderer();
    const crashed = await waitForPhase(harness.states, ["crashed"], 5000);
    step("journey:crash-phase", crashed);
    result.checks.crashDegraded = Boolean(crashed && crashed.phase === "crashed");
    await harness.controller.retry();
    step("journey:retry-called");
    const recovered = await waitForPhase(harness.states, ["ready", "unavailable", "crashed"], 30000);
    step("journey:recovered-phase", recovered);
    result.checks.retryRecovered = Boolean(recovered && recovered.phase === "ready");
    if (result.checks.retryRecovered) {
      await sleep(1500);
      try {
        await harness.view.webContents.executeJavaScript("(() => { const card = document.querySelector('[data-effect=magnetic]'); const link = card && card.querySelector('a'); if (link) link.click(); })()");
        await sleep(3500);
        result.checks.copyAfterRecovery = await harness.view.webContents.executeJavaScript("(() => { const btn = [...document.querySelectorAll('button')].find((b) => /React/.test(b.textContent || '')); if (!btn) return false; btn.click(); return true; })()");
        await sleep(600);
      } catch (err) {
        result.checks.copyAfterRecovery = false;
        result.checks.copyAfterRecoveryError = String(err);
      }
    }

    // Host zoomFactor DIP boundary conversion and live WebContentsView bounds sync.
    try {
      const previousBounds = harness.view.getBounds();
      const zoomChecks = [];
      for (const factor of [1.25, 0.8]) {
        harness.win.webContents.setZoomFactor(factor);
        await sleep(250);
        const rect = await harness.win.webContents.executeJavaScript("(() => { const r = document.getElementById('official-slot').getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()");
        const zoomFactor = harness.win.webContents.getZoomFactor();
        const bounds = cssRectToDipBounds(rect, zoomFactor);
        await harness.controller.setBounds(bounds);
        await sleep(100);
        const viewBounds = harness.view.getBounds();
        zoomChecks.push({
          factor: factor,
          zoomFactor: zoomFactor,
          rect: rect,
          bounds: bounds,
          viewBounds: viewBounds,
          matches:
            viewBounds.x === bounds.x &&
            viewBounds.y === bounds.y &&
            viewBounds.width === bounds.width &&
            viewBounds.height === bounds.height,
        });
      }
      harness.win.webContents.setZoomFactor(1);
      await sleep(150);
      await harness.controller.setBounds(previousBounds);
      await sleep(80);
      result.checks.zoomDIPBounds = zoomChecks;
      result.checks.zoomDIPBoundsPassed = zoomChecks.every(
        (entry) =>
          entry.matches &&
          entry.zoomFactor === entry.factor &&
          entry.bounds.width === Math.round(entry.rect.width * entry.factor) &&
          entry.bounds.height === Math.round(entry.rect.height * entry.factor),
      );
    } catch (err) {
      result.checks.zoomDIPBoundsError = String(err);
      result.checks.zoomDIPBoundsPassed = false;
    }

    await harness.controller.dispose();
    step("journey:disposed");
    result.checks.sentinelRemovedAfterGraceful = !fs.existsSync(path.join(USER_DATA, "official-view.crash-sentinel.json"));

    // Real timeout degradation using a tiny load timeout.
    const timeoutStates = [];
    let timeoutView = null;
    const timeoutWin = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { sandbox: true } });
    const timeoutController = new OfficialEffectsViewController({
      getUserDataDir: () => USER_DATA,
      getMainWindow: () => timeoutWin,
      getSession: (partition, options) => session.fromPartition(partition, { cache: options ? options.cache === true : false }),
      createView: (options) => { timeoutView = new WebContentsView(options); return timeoutView; },
      focusHost: () => {},
      emitState: (s) => timeoutStates.push(s),
      emitPaletteRequested: () => {},
      emitExternalLink: () => {},
      openExternal: async () => undefined,
      loadTimeoutMs: 1,
    });
    await timeoutController.initialize();
    await timeoutController.load({ locale: "zh", slug: "" });
    await sleep(600);
    result.checks.timeoutDegraded = timeoutController.getStatus().phase === "unavailable" && timeoutController.getStatus().reason === "LOAD_TIMEOUT";
    result.checks.timeoutStatus = timeoutController.getStatus();
    await timeoutController.dispose();
    timeoutWin.destroy();

    result.checks.partitionDir = path.join(USER_DATA, "Partitions", "bower-web");
    result.checks.partitionExists = fs.existsSync(result.checks.partitionDir);
    result.checks.p1FocusAndPolishPassed =
      result.checks.signedOutLabelMerged === true &&
      result.checks.overlayFocusPassed === true &&
      result.checks.sliderFocusRestorePassed === true &&
      result.checks.sandboxFocusRestorePassed === true &&
      result.checks.zoomDIPBoundsPassed === true;
    result.ok = result.checks.p1FocusAndPolishPassed === true;
  } catch (err) {
    result.error = String(err && err.stack ? err.stack : err);
  }
  return result;
}

async function runVisitOrRestart() {
  const result = { ok: false, mode: MODE, checks: {} };
  const harness = createHarness();
  try {
    await harness.win.loadFile(HOST_HTML);
    await harness.controller.initialize();
    result.checks.hadCrashSentinel = harness.controller.hadCrashSentinelOnStartup();
    result.checks.cleanedBeforeFirstLoad = harness.controller.wasPartitionCleanedBeforeFirstLoad();
    await harness.controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 0 });
    await harness.controller.setBounds({ x: 0, y: 0, width: 1200, height: 700 });
    await harness.controller.load({ locale: "zh", slug: "" });
    const loaded = await waitForPhase(harness.states, ["ready", "unavailable", "crashed"], 30000);
    result.checks.ready = Boolean(loaded && loaded.phase === "ready");
    if (result.checks.ready) {
      await sleep(1200);
      await harness.view.webContents.executeJavaScript(\`(() => {
        const card = document.querySelector('[data-effect="magnetic"]');
        const link = card && card.querySelector('a');
        if (link) link.click();
      })()\`);
      await sleep(3500);
      // Exercise the copy button path (opens login prompt in embed mode; no credentials entered).
      try {
        await harness.view.webContents.executeJavaScript(\`(() => {
          const btn = [...document.querySelectorAll('button')].find((b) => /React/.test((b.textContent || '')));
          if (btn) btn.click();
        })()\`);
      } catch {}
      await sleep(800);
    }
    if (MODE === "visit") {
      console.log("SMOKE_READY_FOR_KILL");
      await sleep(60000);
    }
    await harness.controller.dispose();
    result.checks.sentinelAbsentAfterExit = !fs.existsSync(path.join(USER_DATA, "official-view.crash-sentinel.json"));
    result.checks.partitionDir = path.join(USER_DATA, "Partitions", "bower-web");
    result.ok = true;
  } catch (err) {
    result.error = String(err && err.stack ? err.stack : err);
  }
  return result;
}

function createFaultControl() {
  return { mode: "real", pending: [], dbgs: [], enablers: [] };
}

function attachFaultInjector(control) {
  return function attach(view) {
    const dbg = view.webContents.debugger;
    try {
      if (!dbg.isAttached()) dbg.attach("1.3");
    } catch {}
    control.dbgs.push(dbg);
    dbg.on("message", async (_event, method, params) => {
      if (method !== "Fetch.requestPaused") return;
      if (control.mode === "hold") {
        control.pending.push({ dbg: dbg, requestId: params.requestId });
        return;
      }
      try {
        if (control.mode === "503") {
          await dbg.sendCommand("Fetch.fulfillRequest", {
            requestId: params.requestId,
            responseCode: 503,
            responsePhrase: "Service Unavailable",
            responseHeaders: [
              { name: "Content-Type", value: "text/html; charset=utf-8" },
              { name: "Cache-Control", value: "no-store" },
            ],
            body: Buffer.from(
              "<!doctype html><html><body><h1>503 Service Unavailable</h1></body></html>",
              "utf8",
            ).toString("base64"),
          });
        } else if (control.mode === "fail") {
          await dbg.sendCommand("Fetch.failRequest", {
            requestId: params.requestId,
            errorReason: "ConnectionFailed",
          });
        } else {
          await dbg.sendCommand("Fetch.continueRequest", { requestId: params.requestId });
        }
      } catch {}
    });
    const enable = dbg
      .sendCommand("Fetch.enable", {
        patterns: [{ urlPattern: "*", resourceType: "Document", requestStage: "Request" }],
      })
      .catch(() => undefined);
    control.enablers.push(enable);
  };
}

async function waitForCondition(condition, timeoutMs = 15000, stepMs = 50) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await condition()) return true;
    await sleep(stepMs);
  }
  return false;
}

async function runHttpFailureCase(label, control, attempt) {
  const harness = createHarness({ onView: attachFaultInjector(control) });
  const out = { label: label };
  try {
    await harness.win.loadFile(HOST_HTML);
    await harness.controller.initialize();
    await Promise.all(control.enablers.map((promise) => promise));
    await harness.controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 0 });
    await harness.controller.setBounds({ x: 0, y: 0, width: 900, height: 600 });
    control.mode = attempt;
    await harness.controller.load({ locale: "zh", slug: "" });
    const unavailable = await waitForPhase(harness.states, ["unavailable"], 12000);
    out.firstPhase = unavailable && unavailable.phase;
    out.reason = unavailable && unavailable.reason;
    await sleep(600);
    const statusAfterLateFinish = harness.controller.getStatus();
    out.stayedUnavailable = statusAfterLateFinish.phase === "unavailable";
    out.hiddenAfterFailure = harness.view.getVisible() === false;
    out.lateFinishNavSeq = statusAfterLateFinish.navSeq;
    control.mode = "real";
    await harness.controller.retry();
    const ready = await waitForPhase(harness.states, ["ready"], 30000);
    out.recoveredPhase = ready && ready.phase;
    out.recoveredNewNav = Boolean(
      ready && unavailable && (ready.navSeq || 0) > (unavailable.navSeq || 0),
    );
    out.ok = Boolean(
      out.firstPhase === "unavailable" &&
      out.stayedUnavailable &&
      out.hiddenAfterFailure &&
      out.recoveredPhase === "ready" &&
      out.recoveredNewNav,
    );
  } catch (err) {
    out.error = String(err && err.stack ? err.stack : err);
    out.ok = false;
  }
  return { result: out, harness: harness };
}

async function runHeldLateNavigationCase() {
  const control = createFaultControl();
  const harness = createHarness({ onView: attachFaultInjector(control) });
  const out = {};
  try {
    await harness.win.loadFile(HOST_HTML);
    await harness.win.show();
    await harness.win.focus();
    await sleep(250);
    await harness.controller.initialize();
    await Promise.all(control.enablers.map((promise) => promise));
    await harness.controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 0 });
    await harness.controller.setBounds({ x: 0, y: 0, width: 900, height: 600 });
    control.mode = "hold";
    const loadPromise = harness.controller.load({ locale: "zh", slug: "" }).catch(() => undefined);
    out.paused = await waitForCondition(() => control.pending.length > 0, 10000);
    await harness.win.webContents.focus();
    await harness.win.webContents.executeJavaScript(
      "window.openPalette(); document.getElementById('smoke-host-input').focus();",
    );
    await sleep(200);
    await harness.controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 1 });
    const request = control.pending.shift();
    if (request) {
      await request.dbg.sendCommand("Fetch.fulfillRequest", {
        requestId: request.requestId,
        responseCode: 200,
        responsePhrase: "OK",
        responseHeaders: [
          { name: "Content-Type", value: "text/html; charset=utf-8" },
          { name: "Cache-Control", value: "no-store" },
        ],
        body: Buffer.from(
          "<!doctype html><html><body>late-200-hidden</body></html>",
          "utf8",
        ).toString("base64"),
      });
    }
    await Promise.race([loadPromise, sleep(5000)]);
    await sleep(700);
    const focusTriple = [
      harness.win.webContents.isFocused(),
      harness.view.webContents.isFocused(),
      harness.view.getVisible(),
    ];
    out.focusTriple = focusTriple;
    out.controllerStatus = harness.controller.getStatus();
    out.hostActiveId = await harness.win.webContents.executeJavaScript(
      "document.activeElement && document.activeElement.id",
    );
    out.paletteOpenBeforeEsc = await harness.win.webContents.executeJavaScript(
      "Boolean(window.__smoke.paletteOpen)",
    );
    await harness.win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    await harness.win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    await sleep(200);
    out.paletteOpenAfterEsc = await harness.win.webContents.executeJavaScript(
      "Boolean(window.__smoke.paletteOpen)",
    );
    out.ok = Boolean(
      out.paused &&
        focusTriple[0] === true &&
        focusTriple[1] === false &&
        focusTriple[2] === false &&
        out.hostActiveId === "smoke-host-input" &&
        out.paletteOpenBeforeEsc === true &&
        out.paletteOpenAfterEsc === false &&
        out.controllerStatus &&
        out.controllerStatus.phase === "ready",
    );
    await harness.controller.setHostState({ isOfficialEffectsRoute: true, openHostOverlayCount: 0 });
    await sleep(120);
    out.visibleAfterOverlayClose = harness.view.getVisible();
  } catch (err) {
    out.error = String(err && err.stack ? err.stack : err);
    out.ok = false;
  }
  return { result: out, harness: harness };
}

async function runFaults() {
  const result = { ok: false, mode: MODE, checks: {} };
  const harnesses = [];
  try {
    const catalogCacheDir = process.env.SMOKE_CATALOG_CACHE_DIR || "";
    const emptyCacheDir = process.env.SMOKE_EMPTY_CACHE_DIR || "";
    const cacheWarmed = Boolean(
      catalogCacheDir && fs.existsSync(path.join(catalogCacheDir, "catalog", "active.json")),
    );
    const emptyCacheAbsent = Boolean(
      emptyCacheDir && !fs.existsSync(path.join(emptyCacheDir, "catalog", "active.json")),
    );
    const withCacheRun = await runHttpFailureCase("with-cache-503", createFaultControl(), "503");
    harnesses.push(withCacheRun.harness);
    withCacheRun.result.cacheWarmed = cacheWarmed;
    result.checks.http503WithCache = withCacheRun.result;
    const withoutCacheRun = await runHttpFailureCase("without-cache-503", createFaultControl(), "503");
    harnesses.push(withoutCacheRun.harness);
    withoutCacheRun.result.cacheAbsent = emptyCacheAbsent;
    result.checks.http503WithoutCache = withoutCacheRun.result;
    const networkRun = await runHttpFailureCase("network-failure", createFaultControl(), "fail");
    harnesses.push(networkRun.harness);
    result.checks.networkFailureLateFinish = networkRun.result;
    const heldRun = await runHeldLateNavigationCase();
    harnesses.push(heldRun.harness);
    result.checks.late200HiddenFocus = heldRun.result;
    result.checks.cacheState = { cacheWarmed: cacheWarmed, emptyCacheAbsent: emptyCacheAbsent };
    result.ok = Boolean(
      cacheWarmed &&
        emptyCacheAbsent &&
        withCacheRun.result.ok &&
        withoutCacheRun.result.ok &&
        networkRun.result.ok &&
        heldRun.result.ok,
    );
    result.ok = Boolean(
      result.ok &&
        withCacheRun.result.cacheWarmed === true &&
        withoutCacheRun.result.cacheAbsent === true,
    );
  } catch (err) {
    result.error = String(err && err.stack ? err.stack : err);
    result.ok = false;
  }
  for (const harness of harnesses) {
    await harness.controller.dispose().catch(() => undefined);
    try {
      harness.win.hide();
      harness.win.destroy();
    } catch {}
  }
  return result;
}

app.whenReady().then(async () => {
  let result;
  if (MODE === "faults") {
    result = await runFaults();
  } else if (MODE === "visit" || MODE === "restart") {
    result = await runVisitOrRestart();
  } else {
    result = await runJourney();
  }
  console.log("SMOKE_RESULT " + JSON.stringify(result));
  app.exit(result.ok ? 0 : 1);
});
`;
  const mainPath = path.join(workDir, "smoke-main.cjs");
  fs.writeFileSync(mainPath, mainSource, "utf8");
  return mainPath;
}

function runElectron(
  mainPath,
  mode,
  userDataDir,
  { killOnMarker = false, timeoutMs = 180000, extraEnv = {} } = {},
) {
  fs.mkdirSync(userDataDir, { recursive: true });
  return new Promise((resolve) => {
    const child = spawn(electronBinary, [mainPath], {
      cwd: desktopDir,
      env: {
        ...process.env,
        ...extraEnv,
        SMOKE_MODE: mode,
        SMOKE_USER_DATA_DIR: userDataDir,
        ELECTRON_ENABLE_LOGGING: "0",
        NODE_PATH: path.join(desktopDir, "node_modules"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let killed = false;
    let timer = setTimeout(() => {
      if (!child.killed) child.kill();
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      stdout += text;
      if (process.env.SMOKE_DEBUG) {
        for (const line of text.split(/\r?\n/)) {
          if (line.includes("SMOKE_")) process.stderr.write(`[smoke] ${line}\n`);
        }
      }
      if (killOnMarker && !killed && stdout.includes("SMOKE_READY_FOR_KILL")) {
        killed = true;
        if (process.platform === "win32") {
          spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
        } else {
          try {
            child.kill("SIGKILL");
          } catch {
            // handled by process exit
          }
        }
        if (timer) clearTimeout(timer);
        timer = null;
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const match = /SMOKE_RESULT (\{.*\})/.exec(stdout);
      let parsed = null;
      if (match) {
        try {
          parsed = JSON.parse(match[1]);
        } catch {
          parsed = null;
        }
      }
      resolve({
        code,
        signal,
        result: parsed,
        stdoutTail: stdout.slice(-4000),
        stderrTail: stderr.slice(-4000),
      });
    });
  });
}

function scanLeaks(targets) {
  const result = spawnSync(process.execPath, [scanner, "--paths", targets.join(";")], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  const lines = (result.stdout || "").trim().split(/\r?\n/);
  const summary = lines[lines.length - 1] || "";
  let parsed = null;
  try {
    parsed = JSON.parse(lines[0] || "{}");
  } catch {
    parsed = null;
  }
  return { code: result.status, summary, parsed, stderr: result.stderr };
}

function runCatalogSmoke(cacheDir) {
  const script = `
const { CatalogService } = require(${JSON.stringify(path.join(bundleDir, "catalog-service.cjs"))});
(async () => {
  const service = new CatalogService({ cacheRoot: ${JSON.stringify(cacheDir)} });
  const status = await service.refresh({ manual: true });
  const detail = await service.getDetail("magnetic");
  const cover = await service.getMedia("magnetic", "cover");
  const video = await service.getMedia("magnetic", "video");
  console.log("CATALOG_RESULT " + JSON.stringify({
    error: status.lastError,
    total: status.snapshot && status.snapshot.total,
    items: status.snapshot && status.snapshot.items.length,
    hash: status.snapshot && status.snapshot.catalogHash,
    categories: status.snapshot ? Object.keys(status.snapshot.categories).length : 0,
    styles: status.snapshot ? status.snapshot.styles.length : 0,
    detail: detail ? detail.detail.id : null,
    cover: cover ? { type: cover.contentType, bytes: cover.bytes.byteLength } : null,
    video: video ? { type: video.contentType, bytes: video.bytes.byteLength } : null,
  }));
})();
`;
  const result = spawnSync(process.execPath, ["-e", script], {
    cwd: desktopDir,
    env: { ...process.env, NODE_PATH: path.join(desktopDir, "node_modules") },
    encoding: "utf8",
  });
  const match = /CATALOG_RESULT (\{.*\})/.exec(result.stdout || "");
  let parsed = null;
  try {
    parsed = match ? JSON.parse(match[1]) : null;
  } catch {
    parsed = null;
  }
  return { code: result.status, result: parsed, stderrTail: (result.stderr || "").slice(-2000) };
}

const summary = {
  startedAt: new Date().toISOString(),
  electronVersion: requireDesktop("electron/package.json").version,
  workDir,
  outDir: args.outDir,
  checks: {},
  scans: {},
};
await buildBundles();
const hostHtml = writeHostHtml();
const mainPath = writeElectronMain(hostHtml);
const syntaxCheck = spawnSync(process.execPath, ["--check", mainPath], { encoding: "utf8" });
if (syntaxCheck.status !== 0) {
  console.error("Generated smoke main has syntax errors:\n", syntaxCheck.stderr);
  process.exit(1);
}

// 1. Normal journey: production render, three-focus Ctrl+K, nested Esc, crash/retry, timeout, graceful exit.
const normalUserData = path.join(workDir, "userdata-normal");
const catalogCache = path.join(workDir, "cache-normal");
const normalRun = await runElectron(mainPath, "journey", normalUserData, { timeoutMs: 240000 });
summary.journey = normalRun.result;
summary.journeyExit = {
  code: normalRun.code,
  signal: normalRun.signal,
  stderrTail: normalRun.stderrTail.slice(-1000),
};

// 2. Real catalog sync against production API + cover/video cache (no credentials).
const catalogRun = runCatalogSmoke(catalogCache);
summary.catalog = catalogRun;

// 2b. Fault injection: 503 with/without warmed catalog cache, network failure late finish,
// retry recovery to 200, and hidden late-200 focus/Esc protection.
const emptyCacheDir = path.join(workDir, "cache-empty");
fs.mkdirSync(emptyCacheDir, { recursive: true });
const faultsUserData = path.join(workDir, "userdata-faults");
const faultsRun = await runElectron(mainPath, "faults", faultsUserData, {
  timeoutMs: 180000,
  extraEnv: {
    SMOKE_CATALOG_CACHE_DIR: catalogCache,
    SMOKE_EMPTY_CACHE_DIR: emptyCacheDir,
  },
});
summary.faults = faultsRun.result;
summary.faultsExit = {
  code: faultsRun.code,
  signal: faultsRun.signal,
  stderrTail: faultsRun.stderrTail.slice(-1000),
};

// 3. Strong-kill (visit then kill) + restart cleanup on the same partition.
const killUserData = path.join(workDir, "userdata-kill");
const visitRun = await runElectron(mainPath, "visit", killUserData, {
  killOnMarker: true,
  timeoutMs: 120000,
});
summary.killVisitExit = {
  code: visitRun.code,
  signal: visitRun.signal,
  stderrTail: visitRun.stderrTail.slice(-1000),
};
const restartRun = await runElectron(mainPath, "restart", killUserData, { timeoutMs: 120000 });
summary.killRestart = restartRun.result;
summary.killRestartExit = {
  code: restartRun.code,
  signal: restartRun.signal,
  stderrTail: restartRun.stderrTail.slice(-1000),
};

// 4. Leak scan: source tree, build artifacts, catalog cache, stable partition (graceful exit), kill+restart partition, harness logs.
const posControl = spawnSync(process.execPath, [scanner, "--positive-control"], {
  cwd: repoRoot,
  encoding: "utf8",
});
summary.scans.positiveControl = {
  code: posControl.status,
  summary: (posControl.stdout || "").trim().split(/\r?\n/).pop(),
  parsed: (() => {
    try {
      return JSON.parse((posControl.stdout || "").trim().split(/\r?\n/)[0] || "{}");
    } catch {
      return null;
    }
  })(),
};
summary.scans.sourceTree = scanLeaks([
  path.join(repoRoot, "apps"),
  path.join(repoRoot, "packages"),
  path.join(repoRoot, "docs"),
  path.join(repoRoot, "scripts"),
  path.join(repoRoot, "browser-extension"),
  path.join(repoRoot, "supabase"),
  path.join(repoRoot, "package.json"),
  path.join(repoRoot, "pnpm-workspace.yaml"),
]);
summary.scans.buildArtifacts = scanLeaks([path.join(desktopDir, "dist")]);
summary.scans.catalogCache = scanLeaks([catalogCache]);
summary.scans.gracefulPartitionAndUserData = scanLeaks([normalUserData]);
summary.scans.killRestartPartitionAndUserData = scanLeaks([killUserData]);
summary.scans.harnessLogs = scanLeaks([workDir]);
summary.finishedAt = new Date().toISOString();

const summaryPath = path.join(args.outDir, "smoke-official-result.json");
fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
const allScansZero = [
  summary.scans.sourceTree,
  summary.scans.buildArtifacts,
  summary.scans.catalogCache,
  summary.scans.gracefulPartitionAndUserData,
  summary.scans.killRestartPartitionAndUserData,
  summary.scans.harnessLogs,
].every((entry) => entry.code === 0 && entry.summary === "LEAK_HITS=0");
const ok =
  normalRun.result?.ok === true &&
  catalogRun.result?.error === null &&
  catalogRun.result?.total === 28 &&
  faultsRun.result?.ok === true &&
  restartRun.result?.ok === true &&
  restartRun.result?.checks?.hadCrashSentinel === true &&
  restartRun.result?.checks?.cleanedBeforeFirstLoad === true &&
  allScansZero;
console.log(
  JSON.stringify(
    {
      ok,
      summaryPath,
      journey: normalRun.result?.checks,
      catalog: catalogRun.result,
      faults: faultsRun.result?.checks,
      restart: restartRun.result?.checks,
      scans: Object.fromEntries(
        Object.entries(summary.scans).map(([key, value]) => [key, value.summary]),
      ),
    },
    null,
    2,
  ),
);
process.exitCode = ok ? 0 : 1;
