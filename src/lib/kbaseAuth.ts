/**
 * kbaseAuth.ts — client-side KBase identity detection + approved-list gating.
 *
 * Used by the header badge in Dashboard.tsx. Fail-closed by design: ANY error,
 * non-200 response, or missing `user` field yields null ("public view").
 *
 * The detection call targets https://kbase.us (the KBase auth service), NOT
 * the viewer's own API, so it intentionally also runs in IS_STATIC mode — that
 * is exactly the KIND deployment case (static app on hub.berdl.kbase.us, where
 * CORS with credentials is allowed). On non-KBase origins (local dev) the
 * cross-origin call fails and we degrade to the public badge without breaking
 * anything.
 *
 * Limitation: this is a client-side view affordance, not a security boundary.
 * Apps behind the KIND hub proxy act as the logged-in user (ADR-0010); real
 * data scoping needs server-side enforcement (ADR-0024). See kind/README.md.
 */
import approvedUsersConfig from '../config/approvedUsers.json';

export interface KbaseIdentity {
  user: string;
}

export type ViewerMode = 'full' | 'public';

const KBASE_ME_URL = 'https://kbase.us/services/auth/api/V2/me';
const DETECT_TIMEOUT_MS = 5000;

/** Approved KBase usernames (matched case-insensitively) for the full viewer mode. */
export const APPROVED_USERS: readonly string[] = approvedUsersConfig.users;

/** Pure parser: extract a username from an /api/V2/me response body. */
export function parseKbaseMe(body: unknown): KbaseIdentity | null {
  if (typeof body !== 'object' || body === null) return null;
  const user = (body as { user?: unknown }).user;
  if (typeof user !== 'string') return null;
  const trimmed = user.trim();
  return trimmed.length > 0 ? { user: trimmed } : null;
}

/** Case-insensitive, whitespace-trimmed membership check against the approved list. */
export function isApprovedUser(user: string, list: readonly string[]): boolean {
  const needle = user.trim().toLowerCase();
  if (!needle) return false;
  return list.some(entry => typeof entry === 'string' && entry.trim().toLowerCase() === needle);
}

/** Full mode only for a detected AND approved user; everything else is public. */
export function viewerModeFor(identity: KbaseIdentity | null, list: readonly string[] = APPROVED_USERS): ViewerMode {
  return identity && isApprovedUser(identity.user, list) ? 'full' : 'public';
}

/**
 * Detect the signed-in KBase user via the session cookie (credentials:'include').
 * Fail-closed: network error, timeout, non-200, or unparseable body -> null.
 * `fetchImpl` is injectable for tests.
 */
export async function detectKbaseUser(fetchImpl: typeof fetch = fetch): Promise<KbaseIdentity | null> {
  try {
    const res = await fetchImpl(KBASE_ME_URL, {
      credentials: 'include',
      signal: AbortSignal.timeout(DETECT_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    return parseKbaseMe(await res.json());
  } catch {
    return null;
  }
}
