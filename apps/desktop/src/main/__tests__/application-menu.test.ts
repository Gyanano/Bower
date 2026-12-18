import type { Input, WebContents } from "electron";
import { expect, it, vi } from "vitest";
import { bindWindowZoom, configureApplicationMenu } from "../application-menu.js";

it.each(["win32", "linux"] as const)("removes the default application menu on %s", (platform) => {
  const setApplicationMenu = vi.fn();
  configureApplicationMenu(platform, { setApplicationMenu });
  expect(setApplicationMenu).toHaveBeenCalledExactlyOnceWith(null);
});
it.each(["darwin", "freebsd"] as const)("preserves native menu roles on %s", (platform) => {
  const setApplicationMenu = vi.fn();
  configureApplicationMenu(platform, { setApplicationMenu });
  expect(setApplicationMenu).not.toHaveBeenCalled();
});

function windowStub() {
  let level = 0;
  type Listener = (
    event: { defaultPrevented: boolean; preventDefault: () => void },
    input: Partial<Input>,
  ) => void;
  const listeners: Listener[] = [];
  const contents = {
    setZoomMode: vi.fn(),
    on: vi.fn((name: string, listener: Listener) => {
      expect(name).toBe("before-input-event");
      listeners.push(listener);
    }),
    getZoomLevel: () => level,
    setZoomLevel: vi.fn((next: number) => {
      level = next;
    }),
  };
  return {
    contents,
    bind: (platform: NodeJS.Platform) =>
      bindWindowZoom(platform, contents as unknown as WebContents),
    press: (input: Partial<Input>, handled = false) => {
      const event = { defaultPrevented: handled, preventDefault: vi.fn() };
      for (const listener of listeners)
        listener(event, { type: "keyDown", control: true, ...input });
      return event.preventDefault;
    },
  };
}

it.each(["win32", "linux"] as const)(
  "zooms only the current %s window once and resets to the original scale",
  (platform) => {
    const first = windowStub(),
      second = windowStub();
    first.bind(platform);
    first.bind(platform);
    second.bind(platform);
    expect(first.contents.on).toHaveBeenCalledTimes(1);
    expect(first.contents.setZoomMode).toHaveBeenCalledExactlyOnceWith("isolated");
    expect(first.press({ key: "+", shift: true, code: "Equal" })).toHaveBeenCalledTimes(1);
    expect(first.contents.getZoomLevel()).toBe(1);
    first.press({ key: "=", shift: true, code: "Equal" });
    expect(first.contents.getZoomLevel()).toBe(2);
    first.press({ key: "-", code: "Minus" });
    expect(first.contents.getZoomLevel()).toBe(1);
    first.press({ key: "0", code: "Digit0" });
    expect(first.contents.getZoomLevel()).toBe(0);
    first.press({ key: "-", code: "NumpadSubtract" });
    expect(first.contents.getZoomLevel()).toBe(-1);
    first.press({ key: "+", code: "NumpadAdd" });
    expect(first.contents.getZoomLevel()).toBe(0);
    expect(second.contents.setZoomLevel).not.toHaveBeenCalled();
  },
);

it("leaves other shortcuts, composition, releases and handled input alone", () => {
  const win = windowStub();
  win.bind("win32");
  for (const key of ["Alt", "F10", "F11", "Escape", "k", "s", "c", "v", "z", "=", "_", "a"])
    expect(win.press({ key })).not.toHaveBeenCalled();
  for (const extra of [
    { control: false },
    { meta: true },
    { alt: true },
    { isComposing: true },
    { type: "keyUp" },
  ]) {
    expect(win.press({ key: "+", ...extra })).not.toHaveBeenCalled();
  }
  expect(win.press({ key: "0", shift: true })).not.toHaveBeenCalled();
  expect(win.press({ key: "-" }, true)).not.toHaveBeenCalled();
  expect(win.contents.setZoomLevel).not.toHaveBeenCalled();
});

it.each(["darwin", "freebsd"] as const)("keeps %s native accelerators unchanged", (platform) => {
  const win = windowStub();
  win.bind(platform);
  expect(win.contents.on).not.toHaveBeenCalled();
  expect(win.contents.setZoomMode).not.toHaveBeenCalled();
});
