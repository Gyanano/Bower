import { beforeEach, describe, expect, it, vi } from "vitest";

const electronMock = vi.hoisted(() => ({
  privilegedCalls: [] as Array<Array<{ scheme: string; privileges: Record<string, boolean> }>>,
}));

vi.mock("electron", () => ({
  protocol: {
    registerSchemesAsPrivileged: (
      schemes: Array<{ scheme: string; privileges: Record<string, boolean> }>,
    ) => {
      electronMock.privilegedCalls.push(schemes);
    },
  },
}));

import { registerDesktopSchemePrivileges } from "../scheme-privileges.js";

describe("desktop custom scheme privilege registration", () => {
  beforeEach(() => {
    electronMock.privilegedCalls.length = 0;
  });

  it("registers bower-media and bower-sandbox together in a single Electron call", () => {
    registerDesktopSchemePrivileges();
    expect(electronMock.privilegedCalls).toHaveLength(1);
    const schemes = electronMock.privilegedCalls[0] ?? [];
    expect(schemes).toHaveLength(2);
    expect(schemes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scheme: "bower-media",
          privileges: expect.objectContaining({
            standard: true,
            secure: true,
            supportFetchAPI: true,
            stream: true,
            corsEnabled: true,
          }),
        }),
        expect.objectContaining({
          scheme: "bower-sandbox",
          privileges: expect.objectContaining({
            standard: true,
            secure: true,
            supportFetchAPI: true,
            stream: true,
            corsEnabled: true,
          }),
        }),
      ]),
    );
  });
});
