import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

function relaxDevCspMeta(): Plugin {
  return {
    name: "bower-relax-dev-csp-meta",
    transformIndexHtml(html, ctx) {
      if (!ctx.server) {
        return html;
      }
      return html.replace(
        "script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' bower-media: data: blob:; media-src 'self' bower-media: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self' bower-sandbox:;",
        "script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' bower-media: data: blob:; media-src 'self' bower-media: blob:; font-src 'self' data:; connect-src 'self' http://127.0.0.1:5173 ws://127.0.0.1:5173; frame-src 'self' bower-sandbox:;",
      );
    },
  };
}

export default defineConfig({
  root: path.resolve(import.meta.dirname, "src/renderer"),
  base: "./",
  plugins: [react(), tailwindcss(), relaxDevCspMeta()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src/renderer"),
    },
  },
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/renderer"),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
  },
});
