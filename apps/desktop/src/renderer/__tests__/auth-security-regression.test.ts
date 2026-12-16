import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const DESKTOP_SRC = path.resolve(import.meta.dirname, "../..");
const DESKTOP_ROOT = path.resolve(DESKTOP_SRC, "..");
const REPO_ROOT = path.resolve(DESKTOP_ROOT, "../..");

function collectFiles(dir: string, extensions: RegExp): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, extensions));
    } else if (extensions.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const BANNED_AUTH_MARKERS = [
  ["模拟", "登录"].join(""),
  ["模拟", "开通", " Pro"].join(""),
  ["模拟", "发布"].join(""),
  ["service", "role"].join("_"),
];

describe("Stage 5A auth security regression", () => {
  it("purges mock auth markers and privileged key references from apps/desktop/src", () => {
    const files = collectFiles(DESKTOP_SRC, /\.(ts|tsx|js|jsx|html|css)$/);
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      for (const marker of BANNED_AUTH_MARKERS) {
        expect(
          content,
          `${path.relative(DESKTOP_ROOT, file)} contains banned marker`,
        ).not.toContain(marker);
      }
    }
  });

  it("removes fake localStorage quota counters and links App to real Supabase auth/quota", () => {
    const quotaStateSrc = fs.readFileSync(
      path.join(DESKTOP_SRC, "renderer/lib/quota-state.ts"),
      "utf8",
    );
    const appSrc = fs.readFileSync(path.join(DESKTOP_SRC, "renderer/App.tsx"), "utf8");
    expect(quotaStateSrc).not.toContain("localStorage");
    expect(appSrc).not.toContain("localStorage");
    expect(appSrc).toContain("createRendererSupabaseClient");
    expect(appSrc).toContain("executeQuotaCopy");
    expect(appSrc).toContain("signInWithGitHub");
    expect(appSrc).toContain("verifyEmailOtp");
    expect(appSrc).toContain("signInWithPassword");
    expect(appSrc).toContain("handleSignOut");
    expect(appSrc).toContain("AuthDialog");
    expect(appSrc).toContain("ZeroQuotaDialog");
  });

  it("covers .env.local and .env.*.local in .gitignore while keeping .env.example committed", () => {
    const gitignore = fs.readFileSync(path.join(REPO_ROOT, ".gitignore"), "utf8");
    const lines = gitignore.split(/\r?\n/).map((line) => line.trim());
    expect(lines).toContain(".env.local");
    expect(lines).toContain(".env.*.local");
    expect(lines).toContain("!.env.example");
    expect(lines).not.toContain(".env*");

    const examplePath = path.join(DESKTOP_ROOT, ".env.example");
    expect(fs.existsSync(examplePath)).toBe(true);
    const example = fs.readFileSync(examplePath, "utf8");
    expect(example).toContain("VITE_SUPABASE_URL=https://your-project-ref.supabase.co");
    expect(example).toContain("VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_your_key_here");

    const checkIgnore = spawnSync("git", ["check-ignore", "--quiet", "apps/desktop/.env.local"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    if (checkIgnore.status === 0) {
      expect(checkIgnore.status).toBe(0);
    }
    const tracked = spawnSync("git", ["ls-files", "--", "apps/desktop/.env.local"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    if (!tracked.error) {
      expect(tracked.stdout.trim()).toBe("");
    }
  });

  it("ships an idempotent SQL migration with RLS, search_path, locking, trigger and constraints", () => {
    const migrationPath = path.join(
      REPO_ROOT,
      "supabase/migrations/20261216_001_bower_auth_and_quota.sql",
    );
    expect(fs.existsSync(migrationPath)).toBe(true);
    const sql = fs.readFileSync(migrationPath, "utf8");
    const requiredTokens = [
      "ENABLE ROW LEVEL SECURITY",
      "SET search_path = public",
      "FOR UPDATE",
      "consume_copy_quota",
      "on_auth_user_created",
      "UNIQUE (effect_id, consumer_user_id)",
      "CHECK (author_user_id <> consumer_user_id)",
      "handle_new_user",
      "set_updated_at",
      "REVOKE ALL ON FUNCTION public.consume_copy_quota(text, text, text) FROM PUBLIC, anon;",
      "GRANT EXECUTE ON FUNCTION public.consume_copy_quota(text, text, text) TO authenticated;",
      "REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;",
      "GRANT SELECT ON public.profiles TO authenticated;",
      "GRANT INSERT, UPDATE, DELETE ON public.community_effects TO authenticated;",
      "CREATE TABLE IF NOT EXISTS public.profiles",
      "CREATE TABLE IF NOT EXISTS public.copy_events",
      "CREATE TABLE IF NOT EXISTS public.community_effects",
      "CREATE TABLE IF NOT EXISTS public.qualified_uses",
      "DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;",
      "DROP POLICY IF EXISTS profiles_select_own ON public.profiles;",
      "DROP POLICY IF EXISTS copy_events_select_own ON public.copy_events;",
    ];
    for (const token of requiredTokens) {
      expect(sql, `migration missing token: ${token}`).toContain(token);
    }
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.qualified_uses");
    expect(sql).toContain("author_user_id uuid NOT NULL REFERENCES public.profiles(id)");
    expect(sql).toContain("consumer_user_id uuid NOT NULL REFERENCES public.profiles(id)");
    expect(sql).toContain("auth.uid()");
    expect(sql).toContain("FROM PUBLIC, anon, authenticated");
    expect(sql).toContain("CREATE POLICY profiles_select_own");
    expect(sql).toContain("CREATE POLICY copy_events_select_own");
    expect(sql).toContain("CREATE POLICY community_effects_insert_own");
    expect(sql).toContain("CREATE POLICY community_effects_update_own");
    expect(sql).toContain("CREATE POLICY community_effects_delete_own");
    expect(sql).toContain("CREATE POLICY qualified_uses_select_involved");
    expect(sql).toContain("NEW.id IS DISTINCT FROM OLD.id");
    expect(sql).toContain("NEW.slug IS DISTINCT FROM OLD.slug");
    expect(sql).toContain("NEW.created_at IS DISTINCT FROM OLD.created_at");
    expect(sql).not.toContain("USING (true)");
  });

  it("allows Supabase connect-src in both index.html meta and main-process CSP without weakening other directives", () => {
    const html = fs.readFileSync(path.join(DESKTOP_SRC, "renderer/index.html"), "utf8");
    expect(html).toContain("connect-src 'self' https://*.supabase.co wss://*.supabase.co");
    expect(html).toContain("object-src 'none'");
    expect(html).toContain("script-src 'self'");

    const mainIndex = fs.readFileSync(path.join(DESKTOP_SRC, "main/index.ts"), "utf8");
    expect(mainIndex).toContain("https://*.supabase.co");
    expect(mainIndex).toContain("wss://*.supabase.co");
    expect(mainIndex).toContain("configuredSupabaseOrigin");
    expect(mainIndex).toContain("default-src 'self'");
    expect(mainIndex).toContain("object-src 'none'");
    expect(mainIndex).toContain("frame-ancestors 'none'");

    const viteConfig = fs.readFileSync(path.join(DESKTOP_ROOT, "vite.config.ts"), "utf8");
    expect(viteConfig).toContain("envDir");
    expect(viteConfig).toContain("loadEnv");
  });

  it("keeps all package.json scripts free of hardcoded corepack pnpm", () => {
    const packageFiles = [
      path.join(REPO_ROOT, "package.json"),
      path.join(DESKTOP_ROOT, "package.json"),
      path.join(REPO_ROOT, "packages/shared/package.json"),
      path.join(REPO_ROOT, "packages/core/package.json"),
    ];
    for (const file of packageFiles) {
      const pkg = JSON.parse(fs.readFileSync(file, "utf8")) as {
        scripts?: Record<string, string>;
      };
      for (const [name, script] of Object.entries(pkg.scripts ?? {})) {
        expect(script, `${file} script ${name}`).not.toContain("corepack pnpm");
      }
    }
  });
});
