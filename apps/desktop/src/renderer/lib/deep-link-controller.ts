import type { BowerDeepLink, BowerHostBridge, ExtensionBridgePairingCode } from "@bower/shared";

export type DeepLinkRouteAction =
  | { kind: "open-pairing" }
  | { kind: "view-taste"; slug?: string }
  | { kind: "view-components"; slug?: string }
  | { kind: "view-settings" }
  | { kind: "view-board"; slug: string }
  | { kind: "view-inspiration"; id?: string }
  | { kind: "view-inbox-or-all"; boardSlug?: string; query?: string };

export function resolveDeepLinkNavigation(link: BowerDeepLink): DeepLinkRouteAction {
  switch (link.action) {
    case "pair":
      return { kind: "open-pairing" };
    case "taste":
      return { kind: "view-taste", slug: link.slug };
    case "component":
      return { kind: "view-components", slug: link.slug };
    case "settings":
      return { kind: "view-settings" };
    case "board":
      return link.slug
        ? { kind: "view-board", slug: link.slug }
        : { kind: "view-inbox-or-all", boardSlug: link.boardSlug };
    case "inspiration":
      return { kind: "view-inspiration", id: link.id };
    case "open":
    case "import":
      return {
        kind: "view-inbox-or-all",
        boardSlug: link.boardSlug,
        query: link.query,
      };
  }
}

/**
 * Completes the N1 renderer handshake: subscribes `onDeepLink` BEFORE signaling `signalDeepLinkReady()`.
 */
export function attachDeepLinkLifecycle(
  bridge: Pick<BowerHostBridge, "app">,
  onDeepLink: (link: BowerDeepLink) => void,
  onReadyError?: (error: unknown) => void,
): () => void {
  const unsubscribe = bridge.app.onDeepLink(onDeepLink);
  Promise.resolve(bridge.app.signalDeepLinkReady()).catch((error) => {
    onReadyError?.(error);
  });
  return unsubscribe;
}

export async function requestAndCopyPairingCode(
  bridge: Pick<BowerHostBridge, "extensionBridge">,
  writeClipboard: (text: string) => Promise<void> = (text) => navigator.clipboard.writeText(text),
): Promise<{ ok: true; pairing: ExtensionBridgePairingCode } | { ok: false; error: string }> {
  try {
    const pairing = await bridge.extensionBridge.getPairingCode();
    await writeClipboard(pairing.pairingCode);
    return { ok: true, pairing };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message };
  }
}
