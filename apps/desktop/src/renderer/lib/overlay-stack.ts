import * as React from "react";

export interface OverlayLayer {
  id: string;
  onEscape?: () => void;
}

export class OverlayStack {
  private readonly layers: OverlayLayer[] = [];
  private readonly listeners = new Set<() => void>();
  private installed = false;
  private readonly keyHandler = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || this.layers.length === 0) return;
    const top = this.layers[this.layers.length - 1];
    if (!top) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    if (top.onEscape) {
      top.onEscape();
    } else {
      this.remove(top.id);
    }
  };

  push(layer: OverlayLayer): () => void {
    this.install();
    const existingIndex = this.layers.findIndex((entry) => entry.id === layer.id);
    if (existingIndex >= 0) {
      this.layers.splice(existingIndex, 1);
    }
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
    this.emit();
    if (this.layers.length === 0) {
      this.uninstall();
    }
  }

  clear(): void {
    this.layers.length = 0;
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
  React.useEffect(() => {
    if (!open) return;
    return overlayStack.push({
      id,
      onEscape: () => escapeRef.current?.(),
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
