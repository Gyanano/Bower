import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

const envDir = path.resolve(import.meta.dirname, ".");

function resolveHttpsOrigin(rawUrl: string | undefined): string | null {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

function injectSupabaseCspOrigin(configuredOrigin: string | null): Plugin {
  return {
    name: "bower-inject-supabase-csp-origin",
    transformIndexHtml(html) {
      if (!configuredOrigin) {
        return html;
      }
      const extraSources = [configuredOrigin];
      try {
        const parsed = new URL(configuredOrigin);
        extraSources.push(`wss://${parsed.host}`);
      } catch {
        // Ignore malformed configured origin.
      }
      const marker = "connect-src 'self' https://*.supabase.co wss://*.supabase.co";
      return html.replace(marker, `${marker} ${extraSources.join(" ")}`);
    },
  };
}

function relaxDevCspMeta(): Plugin {
  return {
    name: "bower-relax-dev-csp-meta",
    transformIndexHtml(html, ctx) {
      if (!ctx.server) {
        return html;
      }
      return html
        .replace("script-src 'self';", "script-src 'self' 'unsafe-inline';")
        .replace(
          /connect-src 'self'([^;]*);/,
          "connect-src 'self'$1 http://127.0.0.1:5173 ws://127.0.0.1:5173;",
        );
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, envDir, "VITE_");
  const configuredSupabaseOrigin = resolveHttpsOrigin(env.VITE_SUPABASE_URL);
  return {
    root: path.resolve(import.meta.dirname, "src/renderer"),
    envDir,
    base: "./",
    plugins: [
      react(),
      tailwindcss(),
      injectSupabaseCspOrigin(configuredSupabaseOrigin),
      relaxDevCspMeta(),
    ],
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
  };
});
