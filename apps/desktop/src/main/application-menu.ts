import type { Input, Menu, WebContents } from "electron";

export function configureApplicationMenu(
  platform: NodeJS.Platform,
  menu: Pick<typeof Menu, "setApplicationMenu">,
) {
  if (platform === "win32" || platform === "linux") menu.setApplicationMenu(null);
}

const bound = new WeakSet<WebContents>();

function zoomAction(input: Input) {
  if (input.type !== "keyDown" || !input.control || input.alt || input.meta || input.isComposing)
    return;
  if (input.key === "+" || (input.shift && input.key === "=" && input.code === "Equal")) return 1;
  if (input.shift) return;
  if (input.key === "-") return -1;
  if (input.key === "0") return 0;
}

export function bindWindowZoom(platform: NodeJS.Platform, contents: WebContents) {
  if ((platform !== "win32" && platform !== "linux") || bound.has(contents)) return;
  // Chromium otherwise shares zoom changes between same-origin windows.
  contents.setZoomMode("isolated");
  bound.add(contents);
  contents.on("before-input-event", (event, input) => {
    if (event.defaultPrevented) return;
    const delta = zoomAction(input);
    if (delta === undefined) return;
    event.preventDefault();
    contents.setZoomLevel(delta === 0 ? 0 : contents.getZoomLevel() + delta);
  });
}
