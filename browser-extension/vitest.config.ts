import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["browser-extension/tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 60000,
  },
  resolve: {
    alias: {
      "@bower/shared": path.resolve(import.meta.dirname, "../packages/shared/src/index.ts"),
      "@bower/core": path.resolve(import.meta.dirname, "../packages/core/src/index.ts"),
    },
  },
});
