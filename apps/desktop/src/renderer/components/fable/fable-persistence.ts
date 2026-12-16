/* Renderer-local preference store for the Fable shell. Kept out of App.tsx on purpose. */

const STORAGE_KEY = "bower:fable:prefs:v1";

export interface FableVaultPrefs {
  layout?: "rows" | "columns";
  zoom?: number;
  sort?: "new" | "hue" | "size" | "name";
  leftOpen?: boolean;
  rightOpen?: boolean;
  leftW?: number | null;
  rightW?: number | null;
  autoplay?: boolean;
}

interface FablePrefs extends FableVaultPrefs {
  view?: "vault" | "effects" | "dna" | "studio";
}

function canUseStorage(): boolean {
  try {
    return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
  } catch {
    return false;
  }
}

export function readFablePrefs(): FablePrefs {
  if (!canUseStorage()) return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as FablePrefs) : {};
  } catch {
    return {};
  }
}

export function writeFablePrefs(patch: Partial<FablePrefs>): void {
  if (!canUseStorage()) return;
  try {
    const next = { ...readFablePrefs(), ...patch };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Preference persistence must never break the studio.
  }
}

export function readFableView(): FablePrefs["view"] {
  const view = readFablePrefs().view;
  return view === "vault" || view === "effects" || view === "dna" || view === "studio"
    ? view
    : undefined;
}

export function writeFableView(view: NonNullable<FablePrefs["view"]>): void {
  writeFablePrefs({ view });
}

export function readFableVaultPrefs(): FableVaultPrefs {
  const prefs = readFablePrefs();
  return {
    layout: prefs.layout === "columns" ? "columns" : prefs.layout === "rows" ? "rows" : undefined,
    zoom: typeof prefs.zoom === "number" && Number.isFinite(prefs.zoom) ? prefs.zoom : undefined,
    sort:
      prefs.sort === "new" || prefs.sort === "hue" || prefs.sort === "size" || prefs.sort === "name"
        ? prefs.sort
        : undefined,
    leftOpen: typeof prefs.leftOpen === "boolean" ? prefs.leftOpen : undefined,
    rightOpen: typeof prefs.rightOpen === "boolean" ? prefs.rightOpen : undefined,
    leftW:
      typeof prefs.leftW === "number"
        ? prefs.leftW
        : prefs.leftW === null
          ? null
          : undefined,
    rightW:
      typeof prefs.rightW === "number"
        ? prefs.rightW
        : prefs.rightW === null
          ? null
          : undefined,
    autoplay: typeof prefs.autoplay === "boolean" ? prefs.autoplay : undefined,
  };
}

const PICKS_KEY = "bower:fable:picks:v1";

export function readFablePicks(): string[] {
  try {
    if (typeof window === "undefined" || typeof window.sessionStorage === "undefined") return [];
    const raw = window.sessionStorage.getItem(PICKS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function writeFablePicks(picks: readonly string[]): void {
  try {
    if (typeof window === "undefined" || typeof window.sessionStorage === "undefined") return;
    window.sessionStorage.setItem(PICKS_KEY, JSON.stringify(picks));
  } catch {
    // Selection persistence must never break the studio.
  }
}
