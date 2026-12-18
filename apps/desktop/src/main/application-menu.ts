import type { Menu } from "electron";

export function configureApplicationMenu(
  platform: NodeJS.Platform,
  menu: Pick<typeof Menu, "setApplicationMenu">,
) {
  if (platform === "win32" || platform === "linux") menu.setApplicationMenu(null);
}
