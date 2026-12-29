import { ComponentDetailSchema } from "@bower/shared";
import { afterEach, expect, it, vi } from "vitest";
import { previewReadingText } from "@/components/fable/FableStudioPage";
import * as fableSources from "@/components/fable/fable-effect-sources";
import { BUILTIN_SWITCH_SOURCE } from "@/components/fable/fable-effect-sources";
import {
  createSwitchCopy,
  rememberStudioSelection,
  restoreStudioSelection,
} from "@/components/fable/studio-selection";

afterEach(() => {
  vi.unstubAllGlobals();
});
it("keeps a private workshop switch outside both public indexes", () => {
  const a = ComponentDetailSchema.parse(createSwitchCopy());
  expect(a.code).toContain('role="switch"');
  expect(a.meta.isDemo).toBeUndefined();
  a.code = "changed";
  a.meta.name = "custom";
  expect(createSwitchCopy().code).toBe(BUILTIN_SWITCH_SOURCE);
  expect(createSwitchCopy().meta.name).toBe("开关");
  expect(Object.keys(fableSources).sort()).toEqual(["BUILTIN_SWITCH_SOURCE"]);
  const retiredMarker = ["FABLE_EFFECT", "SOURCES"].join("_");
  expect(retiredMarker in fableSources).toBe(false);
});
it("respects existing order, remembers only a valid choice for each vault, and ignores recreated slugs", () => {
  const entries = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    setItem: (key: string, value: string) => entries.set(key, value),
    getItem: (key: string) => entries.get(key) ?? null,
  });
  const first = { ...createSwitchCopy().meta, slug: "latest", isDemo: true };
  const second = { ...first, slug: "builtin-switch", instanceUid: "123" };
  const list = [first, second];
  expect(restoreStudioSelection("old", false, list)).toBe("latest");
  expect(entries.size).toBe(0);
  expect(restoreStudioSelection("fresh", true, list)).toBe("");
  expect(restoreStudioSelection("fresh", false, list)).toBe("");
  rememberStudioSelection("old", second);
  expect(restoreStudioSelection("old", false, list)).toBe(second.slug);
  expect(restoreStudioSelection("old", false, [first, { ...second, instanceUid: "456" }])).toBe(
    first.slug,
  );
  expect(restoreStudioSelection("old", false, [first])).toBe(first.slug);
  rememberStudioSelection("old", null);
  expect(restoreStudioSelection("old", false, list)).toBe("");
});

it("uses the same reading for syntax errors and runtime throws even if the last good frame is ready", () => {
  for (const reason of ["Unexpected token", "组件运行失败，请检查代码后重试"]) {
    expect(previewReadingText(reason, false, "ready", true)).toBe("预览失败");
    expect(previewReadingText(reason, false, "error", false)).toBe("预览失败");
  }
  expect(previewReadingText(null, false, "ready", true)).toBe("就绪");
});
