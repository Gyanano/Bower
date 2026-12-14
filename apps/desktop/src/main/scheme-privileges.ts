import { protocol } from "electron";
import { getMediaSchemePrivilegeDescriptor } from "./media-protocol.js";
import { getSandboxSchemePrivilegeDescriptor } from "./sandbox-protocol.js";

export function registerDesktopSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([
    getMediaSchemePrivilegeDescriptor(),
    getSandboxSchemePrivilegeDescriptor(),
  ]);
}
