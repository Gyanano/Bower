import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.ts"],
    environment: "node",
    testTimeout: 15000,
  },
  resolve: {
    alias: {
      "@bower/shared": path.resolve(import.meta.dirname, "packages/shared/src/index.ts"),
      "@bower/core": path.resolve(import.meta.dirname, "packages/core/src/index.ts"),
      "@": path.resolve(import.meta.dirname, "apps/desktop/src/renderer"),
    },
  },
});
