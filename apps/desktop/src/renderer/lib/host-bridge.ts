import { BowerError, type BowerHostBridge } from "@bower/shared";

export function hasHostBridge(): boolean {
  return typeof window !== "undefined" && window.bowerBridge !== undefined;
}

export function getHostBridge(): BowerHostBridge {
  if (typeof window === "undefined" || !window.bowerBridge) {
    throw new BowerError("IPC_ERROR", "桌面服务暂未就绪");
  }
  return window.bowerBridge;
}
