import type { ComponentDetail, VaultSessionRef } from "@bower/shared";
import * as React from "react";
import type { EffectParams } from "@/lib/effect-registry";

export type PublicationSource =
  | {
      kind: "workshop";
      slug: string;
      instanceUid?: string;
      version: number;
      generation: number;
      session: VaultSessionRef;
      name: string;
      category: string;
      summary: string;
      code: string;
    }
  | {
      kind: "effect";
      effectId: string;
      name: string;
      category: string;
      summary: string;
      params: Readonly<EffectParams>;
      accentHex: string | null;
    };

export type PublicationSourceRef = React.RefObject<PublicationSource | null>;

export function usePublicationSource(
  target: PublicationSourceRef | undefined,
  source: PublicationSource | null,
) {
  React.useLayoutEffect(() => {
    if (!target) return;
    target.current = source;
    return () => {
      if (target.current === source) target.current = null;
    };
  }, [target, source]);
}

export function useWorkshopSource(
  target: PublicationSourceRef | undefined,
  session: VaultSessionRef | null,
  selected: ComponentDetail | null,
  detail: ComponentDetail | null,
  generation: number,
  code: string,
  name: string,
  summary: string,
) {
  const meta = detail?.meta;
  const matches = Boolean(
    selected &&
      meta &&
      selected.meta.slug === meta.slug &&
      selected.meta.instanceUid === meta.instanceUid &&
      selected.meta.version === meta.version,
  );
  const source = React.useMemo<PublicationSource | null>(() => {
    if (!session || !meta || !matches) return null;
    return {
      kind: "workshop",
      session,
      slug: meta.slug,
      instanceUid: meta.instanceUid,
      version: meta.version,
      generation,
      code,
      name,
      summary,
      category: meta.category,
    };
  }, [session, meta, matches, generation, code, name, summary]);
  usePublicationSource(target, source);
}

export interface PublicationContext {
  source: PublicationSource | null;
  userId: string | null;
  /** Auth/session generation captured when the publish context was opened. */
  authEpoch?: number;
  session: VaultSessionRef | null;
  slug: string;
  version: number;
  instanceUid?: string;
}

export function isCurrentPublication(opened: PublicationContext, current: PublicationContext) {
  const source = opened.source;
  if (
    !source ||
    source !== current.source ||
    opened.userId !== current.userId ||
    opened.authEpoch !== current.authEpoch ||
    opened.session?.vaultEpoch !== current.session?.vaultEpoch ||
    opened.session?.vaultInstanceKey !== current.session?.vaultInstanceKey
  )
    return false;
  if (source.kind === "effect") return Boolean(source.effectId.trim());
  return Boolean(
    current.session &&
      source.session.vaultInstanceKey === current.session.vaultInstanceKey &&
      source.session.vaultEpoch === current.session.vaultEpoch &&
      source.slug === current.slug &&
      source.version === current.version &&
      source.instanceUid === current.instanceUid,
  );
}
