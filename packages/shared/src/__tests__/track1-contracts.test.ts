import { describe, expect, it } from "vitest";
import {
  APP_THEME_BACKGROUND_COLORS,
  buildBlobUrl,
  buildMediaThumbUrl,
  buildThumbUrl,
  createMockBowerHostBridge,
  formatMediaSessionKey,
  ImportImageInputSchema,
  InspirationListPageInputSchema,
  MAX_IMAGE_BASE64_CHARS,
  MAX_IMAGE_BYTES,
  oklchToDisplayHex,
  paletteOklchToDisplayHex,
  resolveAppThemeState,
  THUMB_SIZES,
  toInspirationListItem,
  VaultEventSchema,
} from "../index.js";
import { FIXED_TIMESTAMP, makeInspirationMeta, VALID_SHA256 } from "./test-fixtures.js";

describe("Track 1 frozen contracts C1-C5", () => {
  it("C1: enforces THUMB_SIZES and builds canonical multi-size bower-media://thumb URLs", () => {
    expect(THUMB_SIZES).toEqual([96, 240, 480, 960]);
    expect(buildThumbUrl(VALID_SHA256)).toBe(`bower-media://thumb/${VALID_SHA256}`);
    expect(buildThumbUrl(VALID_SHA256, 480)).toBe(`bower-media://thumb/${VALID_SHA256}`);
    expect(buildThumbUrl(VALID_SHA256, 96)).toBe(`bower-media://thumb/${VALID_SHA256}/96`);
    expect(buildThumbUrl(VALID_SHA256, 240)).toBe(`bower-media://thumb/${VALID_SHA256}/240`);
    expect(buildThumbUrl(VALID_SHA256, 960)).toBe(`bower-media://thumb/${VALID_SHA256}/960`);
    expect(buildMediaThumbUrl(VALID_SHA256, 240)).toBe(`bower-media://thumb/${VALID_SHA256}/240`);

    const sessionKey = formatMediaSessionKey({
      vaultEpoch: 3,
      vaultInstanceKey: VALID_SHA256,
    });
    expect(sessionKey).toBe(`3-${VALID_SHA256.slice(0, 12)}`);
    expect(buildBlobUrl(VALID_SHA256)).toBe(`bower-media://blob/${VALID_SHA256}`);
    expect(buildBlobUrl(VALID_SHA256, sessionKey)).toBe(
      `bower-media://blob/${VALID_SHA256}?v=${sessionKey}`,
    );
    expect(buildThumbUrl(VALID_SHA256, 480, sessionKey)).toBe(
      `bower-media://thumb/${VALID_SHA256}?v=${sessionKey}`,
    );
    expect(buildThumbUrl(VALID_SHA256, 240, sessionKey)).toBe(
      `bower-media://thumb/${VALID_SHA256}/240?v=${sessionKey}`,
    );
    expect(() => buildThumbUrl(VALID_SHA256, 240, "bad-key")).toThrow();

    expect(() => buildThumbUrl(VALID_SHA256, 128 as never)).toThrow();
    expect(() => buildThumbUrl("not-a-sha", 240)).toThrow();
  });

  it("C2: precomputes paletteHex and compacts heavy inspiration list items", () => {
    const parsedDefaults = InspirationListPageInputSchema.parse({});
    expect(parsedDefaults).toEqual({
      includeDemo: true,
      offset: 0,
      limit: 60,
      compact: true,
    });
    expect(InspirationListPageInputSchema.safeParse({ limit: 501 }).success).toBe(false);
    expect(InspirationListPageInputSchema.safeParse({ extraField: true }).success).toBe(false);
    expect(
      InspirationListPageInputSchema.parse({ unassignedOnly: true, includeDemo: false }),
    ).toMatchObject({ unassignedOnly: true, includeDemo: false });

    const longNotes = "a".repeat(320);
    const meta = makeInspirationMeta({
      notes: longNotes,
      paletteOklch: ["oklch(0.55 0.2 255)", "#112233", "invalid-color"],
      aiAnalysis: {
        summary: "Detailed AI summary",
        suggestedTags: ["editorial"],
        suggestedDimensions: ["layout"],
        notes: "long ai notes",
        provider: "gemini",
        model: "gemini-2.5-flash",
        analyzedAt: FIXED_TIMESTAMP,
      },
    });

    const compactItem = toInspirationListItem(meta, true);
    expect(compactItem.aiAnalysis).toBeUndefined();
    expect("aiAnalysis" in compactItem).toBe(false);
    expect(compactItem.notes).toHaveLength(200);
    expect(compactItem.paletteHex).toEqual([
      oklchToDisplayHex("oklch(0.55 0.2 255)"),
      "#112233",
      "#8E8E93",
    ]);
    expect(paletteOklchToDisplayHex(meta.paletteOklch)).toEqual(compactItem.paletteHex);

    const fullItem = toInspirationListItem(meta, false);
    expect(fullItem.aiAnalysis?.summary).toBe("Detailed AI summary");
    expect(fullItem.notes).toHaveLength(320);
    expect(fullItem.paletteHex).toEqual(compactItem.paletteHex);
  });

  it("C3: validates incremental VaultEvent entity-mutation payloads", () => {
    const entityMutation = VaultEventSchema.safeParse({
      type: "entity-mutation",
      vaultInstanceKey: VALID_SHA256,
      vaultEpoch: 1,
      ts: FIXED_TIMESTAMP,
      entity: "vault",
      action: "demo-cleared",
      counts: { inspirations: 0, boards: 0, tastes: 0, components: 0 },
      requiresFullRefresh: true,
    });
    expect(entityMutation.success).toBe(true);

    const item = toInspirationListItem(makeInspirationMeta(), false);
    const updated = VaultEventSchema.safeParse({
      type: "inspiration:updated",
      vaultInstanceKey: VALID_SHA256,
      vaultEpoch: 2,
      ts: FIXED_TIMESTAMP,
      entity: "inspiration",
      action: "updated",
      id: item.id,
      inspiration: item,
      counts: { inspirations: 1, boards: 1, tastes: 0, components: 0 },
      requiresFullRefresh: false,
    });
    expect(updated.success).toBe(true);
  });

  it("C4: accepts Uint8Array/ArrayBuffer image imports while keeping clientClipId forbidden", () => {
    const raw = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const fromUint8 = ImportImageInputSchema.parse({ bytes: raw, fileName: "shot.png" });
    expect(fromUint8.bytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(fromUint8.bytes ?? [])).toEqual([0x89, 0x50, 0x4e, 0x47]);

    const fromArrayBuffer = ImportImageInputSchema.parse({ bytes: raw.buffer });
    expect(fromArrayBuffer.bytes).toBeInstanceOf(Uint8Array);
    expect(fromArrayBuffer.bytes?.byteLength).toBe(4);

    expect(ImportImageInputSchema.safeParse({ bytes: new Uint8Array(0) }).success).toBe(false);
    expect(ImportImageInputSchema.safeParse({}).success).toBe(false);
    expect(
      ImportImageInputSchema.safeParse({
        bytes: raw,
        expectedSession: { vaultInstanceKey: VALID_SHA256, vaultEpoch: 2 },
      }).success,
    ).toBe(true);
    expect(
      ImportImageInputSchema.safeParse({
        bytes: raw,
        clientClipId: "clip_forbidden",
      }).success,
    ).toBe(false);

    // [CORE-NB08] Front-loaded byte/base64 size caps in schema before decode/clone
    const oversizedBytes = new Uint8Array(MAX_IMAGE_BYTES + 1);
    expect(ImportImageInputSchema.safeParse({ bytes: oversizedBytes }).success).toBe(false);
    expect(
      ImportImageInputSchema.safeParse({ bytes: new Uint8Array(MAX_IMAGE_BYTES) }).success,
    ).toBe(true);
    expect(
      ImportImageInputSchema.safeParse({
        bytesBase64: "A".repeat(MAX_IMAGE_BASE64_CHARS + 1),
      }).success,
    ).toBe(false);
    expect(
      ImportImageInputSchema.safeParse({
        bytesBase64: "A".repeat(MAX_IMAGE_BASE64_CHARS),
      }).success,
    ).toBe(true);
  });

  it("C5: resolves theme background colors and supports new MockBowerHostBridge APIs", async () => {
    expect(resolveAppThemeState("light", true)).toEqual({
      theme: "light",
      resolvedTheme: "light",
      backgroundColor: APP_THEME_BACKGROUND_COLORS.light,
    });
    expect(resolveAppThemeState("dark", false)).toEqual({
      theme: "dark",
      resolvedTheme: "dark",
      backgroundColor: APP_THEME_BACKGROUND_COLORS.dark,
    });
    expect(resolveAppThemeState("system", true)).toEqual({
      theme: "system",
      resolvedTheme: "dark",
      backgroundColor: "#09090B",
    });

    const { bridge } = createMockBowerHostBridge({ seedStarterDemo: true });
    expect(await bridge.app.getTheme()).toEqual({
      theme: "dark",
      resolvedTheme: "dark",
      backgroundColor: "#09090B",
    });
    expect(await bridge.app.setTheme("light")).toEqual({
      theme: "light",
      resolvedTheme: "light",
      backgroundColor: "#F8F5EF",
    });
    expect(await bridge.app.setTheme("dark")).toEqual({
      theme: "dark",
      resolvedTheme: "dark",
      backgroundColor: "#09090B",
    });
    const perf = await bridge.app.getPerfDiagnostics();
    expect(perf.media.lruCapacity).toBe(4096);

    const page = await bridge.inspirations.listPage({ limit: 1, offset: 0, compact: true });
    expect(page.total).toBe(2);
    expect(page.items).toHaveLength(1);
    expect(page.hasMore).toBe(true);
    expect(page.nextOffset).toBe(1);
    expect(page.items[0]?.paletteHex?.length).toBeGreaterThan(0);

    const imported = await bridge.inspirations.importImage({
      bytes: new Uint8Array([1, 2, 3, 4]),
      title: "Binary Mock",
    });
    expect(imported.inspiration.title).toBe("Binary Mock");
    expect(bridge.media.getThumbUrl(imported.inspiration.blobSha256, 96)).toBe(
      `bower-media://thumb/${imported.inspiration.blobSha256}/96`,
    );
  });
});
