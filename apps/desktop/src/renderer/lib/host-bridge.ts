import { BowerError, type BowerHostBridge } from "@bower/shared";

export function hasHostBridge(): boolean {
  return typeof window !== "undefined" && window.bowerBridge !== undefined;
}

export function getHostBridge(): BowerHostBridge {
  if (typeof window === "undefined" || !window.bowerBridge) {
    throw new BowerError(
      "IPC_ERROR",
      "window.bowerBridge is unavailable outside the Electron desktop host",
    );
  }
  return window.bowerBridge;
}
