import type { ComponentDetail, ComponentMeta } from "@bower/shared";
import { BUILTIN_SWITCH_SOURCE } from "./fable-effect-sources";

// Empty selection represents the built-in copy. It cannot collide with a valid vault slug.
const preference = (key: string) => `bower.studio.selection.v1.${key}`;

export function rememberStudioSelection(key: string, meta: ComponentMeta | null) {
  if (!key) return;
  try {
    localStorage.setItem(
      preference(key),
      meta ? JSON.stringify([meta.slug, meta.instanceUid ?? null]) : "switch",
    );
  } catch {
    // The editor remains usable with local storage disabled.
  }
}

export function restoreStudioSelection(
  key: string,
  created: boolean,
  list: readonly ComponentMeta[],
): string {
  const fallback = list[0]?.slug ?? "";
  if (!key) return fallback;
  try {
    const raw = localStorage.getItem(preference(key));
    if (raw === "switch") return "";
    if (raw === null && created) {
      rememberStudioSelection(key, null);
      return "";
    }
    if (raw) {
      const value: unknown = JSON.parse(raw);
      if (Array.isArray(value) && value.length === 2) {
        const found = list.find(
          (item) => item.slug === value[0] && (item.instanceUid ?? null) === value[1],
        );
        if (found) return found.slug;
      }
    }
  } catch {
    if (created) return "";
  }
  return fallback;
}

export function createSwitchCopy(): ComponentDetail {
  const now = new Date().toISOString();
  return {
    meta: {
      slug: "builtin-switch",
      name: "开关",
      category: "button",
      framework: "react-tailwind",
      sourceInspirationIds: [],
      origin: "manual",
      runtimeDeps: ["react"],
      status: "draft",
      version: 1,
      createdAt: now,
      updatedAt: now,
    },
    code: BUILTIN_SWITCH_SOURCE,
  };
}
