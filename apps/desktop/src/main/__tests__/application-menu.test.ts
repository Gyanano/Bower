import { expect, it, vi } from "vitest";
import { configureApplicationMenu } from "../application-menu.js";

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
