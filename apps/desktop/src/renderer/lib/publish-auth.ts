export interface PublishRequestAuthOptions {
  /**
   * Exact, previously verified access token for a single community publish request.
   * When supplied, the request pins `Authorization: Bearer <token>` with PostgREST's
   * per-request `setHeader` escape hatch so Supabase's `fetchWithAuth` cannot replace
   * it with a later session read from shared async storage.
   */
  accessToken?: string;
}

interface HeaderSettable<T> {
  setHeader?: (name: string, value: string) => T;
}

export function pinVerifiedAuthHeader<T>(request: T, accessToken?: string): T {
  if (accessToken === undefined) {
    return request;
  }
  const token = accessToken.trim();
  if (!token) {
    throw new Error("AUTH_TOKEN_PINNING_UNAVAILABLE");
  }
  const builder = request as T & HeaderSettable<T>;
  if (typeof builder.setHeader !== "function") {
    throw new Error("AUTH_TOKEN_PINNING_UNSUPPORTED");
  }
  return builder.setHeader("Authorization", `Bearer ${token}`);
}

export const pinPublishAuthHeader = pinVerifiedAuthHeader;
