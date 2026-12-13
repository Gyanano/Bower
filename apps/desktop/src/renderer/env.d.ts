/// <reference types="vite/client" />

import type { BowerHostBridge } from "@bower/shared";

declare global {
  interface Window {
    bowerBridge?: BowerHostBridge;
  }
}
