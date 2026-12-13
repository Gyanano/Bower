import type { VaultEvent, VaultSessionRef } from "@bower/shared";

export type ClassifiedVaultEvent =
  | { accept: false; reason: "stale-epoch" | "no-session" }
  | {
      accept: true;
      category: "vault-switched";
      event: Extract<VaultEvent, { type: "vault:switched" }>;
    }
  | {
      accept: true;
      category: "vault-closed";
      event: Extract<VaultEvent, { type: "vault:closed" }>;
    }
  | {
      accept: true;
      category: "reconciled";
      event: Extract<VaultEvent, { type: "vault:reconciled" }>;
    }
  | {
      accept: true;
      category: "extension-clip";
      event: Extract<VaultEvent, { type: "extension:activity" }>;
    }
  | {
      accept: true;
      category: "extension-status";
      event: Extract<VaultEvent, { type: "extension:activity" }>;
    }
  | { accept: true; category: "ai-job"; event: Extract<VaultEvent, { type: "ai:job:updated" }> }
  | { accept: true; category: "entity-mutation"; event: VaultEvent };

/**
 * Validates vaultInstanceKey & vaultEpoch before allowing an incoming VaultEvent to mutate UI state.
 */
export function classifyVaultEvent(
  event: VaultEvent,
  session: VaultSessionRef | null,
): ClassifiedVaultEvent {
  if (event.type === "vault:switched") {
    if (session !== null && event.vaultEpoch <= session.vaultEpoch) {
      return { accept: false, reason: "stale-epoch" };
    }
    return { accept: true, category: "vault-switched", event };
  }

  if (!session) {
    return { accept: false, reason: "no-session" };
  }
  if (
    event.vaultInstanceKey !== session.vaultInstanceKey ||
    event.vaultEpoch !== session.vaultEpoch
  ) {
    return { accept: false, reason: "stale-epoch" };
  }

  if (event.type === "vault:closed") {
    return { accept: true, category: "vault-closed", event };
  }

  if (event.type === "vault:reconciled") {
    return { accept: true, category: "reconciled", event };
  }
  if (event.type === "ai:job:updated") {
    return { accept: true, category: "ai-job", event };
  }
  if (event.type === "extension:activity") {
    if (event.kind === "clip:created" || event.kind === "clip:deduped") {
      return { accept: true, category: "extension-clip", event };
    }
    return { accept: true, category: "extension-status", event };
  }

  return { accept: true, category: "entity-mutation", event };
}
