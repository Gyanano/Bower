import { describe, expect, it, vi } from "vitest";
import {
  applyLocalPaidEntitlement,
  describeQuotaWallet,
  executeQuotaCopy,
  type PendingCopyAction,
  quotaStateFromProfile,
  quotaWallet,
} from "@/lib/quota-state";

const PROFILE = {
  id: "user-purchased",
  email: "buyer@example.com",
  displayName: "Buyer",
  tier: "free" as const,
  freeCopyQuota: 0,
  bonusQuota: 0,
  purchasedQuota: 5,
};

const PENDING: PendingCopyAction = {
  actionId: "purchased-action",
  effectSlug: "demo-effect",
  copyKind: "react",
  sourceApp: "desktop",
  content: "export function DemoEffect() {}",
  paramsSnapshot: {},
};

describe("purchased quota wallet and RPC sync (M7)", () => {
  it("counts purchased_quota in wallet, wallet description and local paid entitlement", () => {
    const state = quotaStateFromProfile(PROFILE);
    expect(state.quota).toBe(5);
    expect(state.purchasedQuota).toBe(5);

    const wallet = quotaWallet(state);
    expect(wallet).toMatchObject({
      proUnlimited: false,
      freeOneTime: 0,
      creatorCredits: 0,
      purchasedCredits: 5,
      total: 5,
      hasCopiesAvailable: true,
    });

    const described = describeQuotaWallet(state);
    expect(described.balance).toContain("5");
    expect(described.balance).not.toContain("免费次数用完了");
    expect(described.detail).toContain("购买次数");
    expect(described.cost).toContain("5");

    const paidPro = applyLocalPaidEntitlement(state, "pro");
    expect(paidPro.tier).toBe("pro");
    expect(paidPro.freeQuota).toBe(0);
    expect(paidPro.purchasedQuota).toBe(5);
    expect(paidPro.quota).toBe(5);
    expect(quotaWallet(paidPro)).toMatchObject({
      proUnlimited: true,
      purchasedCredits: 5,
      total: 5,
      hasCopiesAvailable: true,
    });

    const withFree = { ...state, freeQuota: 2, bonusQuota: 1, quota: 8 };
    const paidCredits = applyLocalPaidEntitlement(withFree, "credits", 3);
    expect(paidCredits.freeQuota).toBe(0);
    expect(paidCredits.bonusQuota).toBe(4);
    expect(paidCredits.purchasedQuota).toBe(5);
    expect(paidCredits.quota).toBe(9);
  });

  it("updates purchasedQuota from consume_copy_quota RPC and preserves it for legacy responses", async () => {
    const state = quotaStateFromProfile(PROFILE);
    const writeClipboard = vi.fn(async () => true);
    const allowed = await executeQuotaCopy(state, PENDING, {
      client: {
        rpc: vi.fn(async () => ({
          data: {
            allowed: true,
            remaining: 4,
            free_remaining: 0,
            bonus_remaining: 0,
            purchased_remaining: 4,
            tier: "free",
            reason: "consumed",
          },
          error: null,
        })),
      },
      writeClipboard,
    });
    expect(allowed.outcome).toBe("allowed");
    expect(allowed.state.purchasedQuota).toBe(4);
    expect(allowed.state.quota).toBe(4);
    expect(allowed.state.freeQuota).toBe(0);
    expect(allowed.state.bonusQuota).toBe(0);
    expect(quotaWallet(allowed.state)).toMatchObject({
      purchasedCredits: 4,
      total: 4,
      hasCopiesAvailable: true,
    });
    expect(describeQuotaWallet(allowed.state).balance).toContain("4");

    // Legacy RPC without purchased_remaining must not drop purchased credits or report exhaustion.
    const legacy = await executeQuotaCopy(state, PENDING, {
      client: {
        rpc: vi.fn(async () => ({
          data: {
            allowed: true,
            remaining: 0,
            free_remaining: 0,
            bonus_remaining: 0,
            tier: "free",
            reason: "consumed",
          },
          error: null,
        })),
      },
      writeClipboard: vi.fn(async () => true),
    });
    expect(legacy.outcome).toBe("allowed");
    expect(legacy.state.purchasedQuota).toBe(5);
    expect(legacy.state.quota).toBe(5);
    expect(quotaWallet(legacy.state).hasCopiesAvailable).toBe(true);
    expect(describeQuotaWallet(legacy.state).balance).not.toContain("免费次数用完了");
  });
});
