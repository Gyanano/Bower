import * as React from "react";

export interface OverlayLayer {
  id: string;
  onEscape?: () => void;
  triggerElement?: Element | null;
}

export interface OverlayOfficialFocusContext {
  routeKey: string;
  navSeq: number;
  focusOfficialView: () => void;
}

interface LayerRecord {
  triggerElement: Element | null;
  originatedFromOfficialView: boolean;
  officialRouteKey: string | null;
  officialNavSeq: number | null;
  dismissedByEscape: boolean;
}

export interface OverlayStackOptions {
  isDocumentFocused?: () => boolean;
}

function canFocusElement(element: Element | null): element is HTMLElement {
  if (!element) return false;
  if (typeof document !== "undefined") {
    if (element === document.body || element === document.documentElement) return false;
  }
  if (element.isConnected === false) return false;
  if (typeof (element as HTMLElement).focus !== "function") return false;
  if ("disabled" in element && (element as HTMLButtonElement).disabled) return false;
  return true;
}

function findFocusableInOpenOverlay(): HTMLElement | null {
  if (typeof document === "undefined" || typeof document.querySelector !== "function") {
    return null;
  }
  const container =
    document.querySelector<HTMLElement>('[role="dialog"]') ??
    document.querySelector<HTMLElement>('[data-bower-drawer="content"]');
  if (!container) return null;
  const selector =
    '[data-autofocus], input:not([disabled]), button:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';
  const candidates = container.querySelectorAll<HTMLElement>(selector);
  for (const candidate of candidates) {
    if (canFocusElement(candidate)) return candidate;
  }
  return container.tabIndex >= 0 ? container : null;
}

export class OverlayStack {
  private readonly layers: OverlayLayer[] = [];
  private readonly records = new Map<string, LayerRecord>();
  private readonly listeners = new Set<() => void>();
  private readonly isDocumentFocused: () => boolean;
  private officialFocusContextProvider: (() => OverlayOfficialFocusContext | null) | null = null;
  private installed = false;
  private readonly keyHandler = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || this.layers.length === 0) return;
    const top = this.layers[this.layers.length - 1];
    if (!top) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    const record = this.records.get(top.id);
    if (record) record.dismissedByEscape = true;
    if (top.onEscape) {
      top.onEscape();
    } else {
      this.remove(top.id);
    }
  };

  constructor(options: OverlayStackOptions = {}) {
    this.isDocumentFocused =
      options.isDocumentFocused ??
      (() => {
        if (typeof document === "undefined" || typeof document.hasFocus !== "function") return true;
        return document.hasFocus();
      });
  }

  setOfficialFocusContextProvider(
    provider: (() => OverlayOfficialFocusContext | null) | null,
  ): void {
    this.officialFocusContextProvider = provider;
  }

  push(layer: OverlayLayer): () => void {
    this.install();
    const existingIndex = this.layers.findIndex((entry) => entry.id === layer.id);
    if (existingIndex >= 0) {
      this.layers.splice(existingIndex, 1);
      this.records.delete(layer.id);
    }
    const isFirstLayer = this.layers.length === 0;
    const activeElement = typeof document !== "undefined" ? (document.activeElement ?? null) : null;
    let originatedFromOfficialView = false;
    let officialRouteKey: string | null = null;
    let officialNavSeq: number | null = null;
    if (isFirstLayer && this.officialFocusContextProvider && !this.isDocumentFocused()) {
      const context = this.officialFocusContextProvider();
      if (context) {
        originatedFromOfficialView = true;
        officialRouteKey = context.routeKey;
        officialNavSeq = context.navSeq;
      }
    }
    this.records.set(layer.id, {
      triggerElement: layer.triggerElement !== undefined ? layer.triggerElement : activeElement,
      originatedFromOfficialView,
      officialRouteKey,
      officialNavSeq,
      dismissedByEscape: false,
    });
    this.layers.push(layer);
    this.emit();
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      this.remove(layer.id);
    };
  }

  update(id: string, patch: Partial<OverlayLayer>): void {
    const layer = this.layers.find((entry) => entry.id === id);
    if (!layer) return;
    Object.assign(layer, patch);
  }

  remove(id: string): void {
    const index = this.layers.findIndex((entry) => entry.id === id);
    if (index < 0) return;
    this.layers.splice(index, 1);
    const record = this.records.get(id) ?? null;
    this.records.delete(id);
    const wasTop = index === this.layers.length;
    this.emit();
    if (this.layers.length === 0) {
      this.uninstall();
    }
    if (record && wasTop) {
      this.restoreFocusAfterClose(record);
    }
  }

  private restoreFocusAfterClose(record: LayerRecord): void {
    if (this.layers.length > 0) {
      const restoreTarget = (): void => {
        if (canFocusElement(record.triggerElement)) {
          record.triggerElement.focus({ preventScroll: true });
          return;
        }
        const fallback = findFocusableInOpenOverlay();
        fallback?.focus({ preventScroll: true });
      };
      restoreTarget();
      if (typeof queueMicrotask === "function") {
        queueMicrotask(() => {
          if (typeof document === "undefined") return;
          const active = document.activeElement;
          if (!active || active === document.body) restoreTarget();
        });
      }
      return;
    }
    if (
      !record.dismissedByEscape ||
      !record.originatedFromOfficialView ||
      record.officialRouteKey === null ||
      record.officialNavSeq === null
    ) {
      return;
    }
    const context = this.officialFocusContextProvider?.() ?? null;
    if (
      context &&
      context.routeKey === record.officialRouteKey &&
      context.navSeq === record.officialNavSeq
    ) {
      context.focusOfficialView();
    }
  }

  clear(): void {
    this.layers.length = 0;
    this.records.clear();
    this.emit();
    this.uninstall();
  }

  getCount(): number {
    return this.layers.length;
  }

  getLayers(): readonly OverlayLayer[] {
    return this.layers;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  handleEscapeForTest(): boolean {
    if (this.layers.length === 0) return false;
    const top = this.layers[this.layers.length - 1];
    if (!top) return false;
    const record = this.records.get(top.id);
    if (record) record.dismissedByEscape = true;
    if (top.onEscape) {
      top.onEscape();
    } else {
      this.remove(top.id);
    }
    return true;
  }

  private emit(): void {
    for (const listener of [...this.listeners]) {
      listener();
    }
  }

  private install(): void {
    if (this.installed) return;
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
    this.installed = true;
    window.addEventListener("keydown", this.keyHandler, true);
  }

  private uninstall(): void {
    if (!this.installed) return;
    if (typeof window === "undefined" || typeof window.removeEventListener !== "function") return;
    this.installed = false;
    window.removeEventListener("keydown", this.keyHandler, true);
  }
}

export const overlayStack = new OverlayStack();

export function useOverlayLayer(open: boolean, id: string, onEscape?: () => void): void {
  const escapeRef = React.useRef(onEscape);
  escapeRef.current = onEscape;
  const wasOpenRef = React.useRef(false);
  const triggerRef = React.useRef<Element | null>(null);
  if (open && !wasOpenRef.current) {
    triggerRef.current = typeof document !== "undefined" ? (document.activeElement ?? null) : null;
  }
  wasOpenRef.current = open;
  React.useEffect(() => {
    if (!open) return;
    return overlayStack.push({
      id,
      onEscape: () => escapeRef.current?.(),
      triggerElement: triggerRef.current,
    });
  }, [open, id]);
}

export function useOverlayCount(): number {
  return React.useSyncExternalStore(
    (listener) => overlayStack.subscribe(listener),
    () => overlayStack.getCount(),
    () => 0,
  );
}
