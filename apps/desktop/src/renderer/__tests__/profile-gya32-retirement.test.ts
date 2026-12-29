import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fetchAccountProfile } from "@/lib/auth-service";
import {
  createInitialQuotaState,
  isProEntitlementActive,
  quotaStateFromProfile,
} from "@/lib/quota-state";

const RENDERER_ROOT = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(RENDERER_ROOT, "../../../..");

describe("profiles purchased_quota / pro_expires_at reading", () => {
  it("selects and parses purchased_quota and pro_expires_at", async () => {
    const maybeSingle = vi.fn(async () => ({
      data: {
        id: "user-1",
        email: "maker@example.com",
        display_name: "Maker",
        tier: "pro",
        free_copy_quota: 0,
        bonus_quota: 2,
        purchased_quota: 7,
        pro_expires_at: "2099-01-01T00:00:00.000Z",
      },
      error: null,
    }));
    const eq = vi.fn(() => ({ maybeSingle }));
    const select = vi.fn(() => ({ eq }));
    const from = vi.fn(() => ({ select }));
    const client = { from } as never;
    const result = await fetchAccountProfile(client, "user-1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(select).toHaveBeenCalledWith(
      "id, email, display_name, tier, free_copy_quota, bonus_quota, purchased_quota, pro_expires_at",
    );
    expect(result.profile).toMatchObject({
      tier: "pro",
      freeCopyQuota: 0,
      bonusQuota: 2,
      purchasedQuota: 7,
      proExpiresAt: "2099-01-01T00:00:00.000Z",
    });
  });

  it("treats Pro as valid only while pro_expires_at > now and preserves bonus/purchased after expiry", () => {
    const now = Date.parse("2026-12-29T00:00:00.000Z");
    const base = {
      id: "user-1",
      email: "maker@example.com",
      displayName: "Maker",
      freeCopyQuota: 2,
      bonusQuota: 3,
      purchasedQuota: 4,
    };
    expect(
      isProEntitlementActive({ tier: "pro", proExpiresAt: "2026-12-29T00:00:01.000Z" }, now),
    ).toBe(true);
    expect(
      isProEntitlementActive({ tier: "pro", proExpiresAt: "2026-12-29T00:00:00.000Z" }, now),
    ).toBe(false);
    expect(isProEntitlementActive({ tier: "pro", proExpiresAt: null }, now)).toBe(true);
    expect(
      isProEntitlementActive({ tier: "free", proExpiresAt: "2099-01-01T00:00:00.000Z" }, now),
    ).toBe(false);

    const activePro = quotaStateFromProfile(
      { ...base, tier: "pro", proExpiresAt: "2099-01-01T00:00:00.000Z" },
      { now },
    );
    expect(activePro.tier).toBe("pro");
    expect(activePro.mode).toBe("Pro");
    expect(activePro.freeQuota).toBe(0);
    expect(activePro.bonusQuota).toBe(3);
    expect(activePro.purchasedQuota).toBe(4);
    expect(activePro.quota).toBe(7);

    const expiredPro = quotaStateFromProfile(
      { ...base, tier: "pro", proExpiresAt: "2026-12-28T00:00:00.000Z" },
      { now },
    );
    expect(expiredPro.tier).toBe("free");
    expect(expiredPro.mode).toBe("Free");
    expect(expiredPro.freeQuota).toBe(0);
    expect(expiredPro.bonusQuota).toBe(3);
    expect(expiredPro.purchasedQuota).toBe(4);
    expect(expiredPro.quota).toBe(7);

    const free = quotaStateFromProfile({ ...base, tier: "free", proExpiresAt: null }, { now });
    expect(free.tier).toBe("free");
    expect(free.freeQuota).toBe(2);
    expect(free.quota).toBe(9);
    expect(createInitialQuotaState().purchasedQuota).toBe(0);
  });
});

describe("GYA-32 docs alignment and official source retirement", () => {
  it("aligns docs/guide/taste-dna.md with the UI 平面/轻玻璃/浮起 labels", () => {
    const doc = fs.readFileSync(path.join(REPO_ROOT, "docs/guide/taste-dna.md"), "utf8");
    expect(doc).toContain("`平面` / `轻玻璃` / `浮起`");
    expect(doc).not.toContain("`描边` / `轻玻璃` / `柔影`");
  });

  it("removes the 21 official plaintext sources and static registry/demos/concatenators", () => {
    expect(fs.existsSync(path.join(RENDERER_ROOT, "components/effects/fable/ported"))).toBe(false);
    expect(fs.existsSync(path.join(RENDERER_ROOT, "components/fable/fable-effects.ts"))).toBe(
      false,
    );
    expect(
      fs.existsSync(
        path.join(RENDERER_ROOT, "components/effects/fable/fable-effect-components.ts"),
      ),
    ).toBe(false);
    expect(
      fs.existsSync(path.join(RENDERER_ROOT, "components/effects/fable/FableEffectInstance.tsx")),
    ).toBe(false);
    expect(
      fs.existsSync(path.join(RENDERER_ROOT, "components/effects/fable/fable-effect-copy.ts")),
    ).toBe(false);

    const sources = fs.readFileSync(
      path.join(RENDERER_ROOT, "components/fable/fable-effect-sources.ts"),
      "utf8",
    );
    expect(sources).toContain("BUILTIN_SWITCH_SOURCE");
    expect(sources).not.toContain(["FABLE_EFFECT", "SOURCES"].join("_"));
    expect(sources).not.toContain(["Magnetic", "Button"].join(""));
    expect(sources).not.toContain(["Undo", "Seam"].join(""));
    expect(sources).not.toContain(["Dot", "Phase"].join(""));

    const collect = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "__tests__") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...collect(full));
        else if (/\.(ts|tsx|jsx|js|css|html)$/.test(entry.name)) out.push(full);
      }
      return out;
    };
    const forbiddenMarkers = [
      ["FABLE_EFFECT", "SOURCES"].join("_"),
      ["FABLE_EFFECT", "COMPONENTS"].join("_"),
      ["FABLE_EFFECT", "DEMOS"].join("_"),
      ["FABLE_EFFECT", "S"].join(""),
      ["Fable", "EffectInstance"].join(""),
      ["effects/fable/", "ported"].join(""),
    ];
    const productionFiles = collect(RENDERER_ROOT);
    for (const file of productionFiles) {
      const content = fs.readFileSync(file, "utf8");
      for (const marker of forbiddenMarkers) {
        expect(content, `${file} contains ${marker}`).not.toContain(marker);
      }
    }
  });
});
