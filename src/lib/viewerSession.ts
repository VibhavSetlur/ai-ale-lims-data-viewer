/**
 * Client-safe viewer session contract.
 *
 * Static builds never call the session endpoint: they are public-only by
 * construction. Dynamic builds ask the same-origin server, which owns all
 * KBase cookie handling and authorization material.
 */
import { BASE_PATH, IS_STATIC } from './dataSource';

export type ViewerSession =
  | { status: 'anonymous' }
  | { status: 'authenticated-unapproved'; user: string }
  | { status: 'approved'; user: string; actor: 'kbase' | 'dev' }
  | { status: 'unavailable' };

function hasExactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, i) => key === expected[i]);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Strictly parse the server response; unknown/extra fields are rejected. */
export function parseViewerSession(body: unknown): ViewerSession | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const value = body as Record<string, unknown>;
  if (value.status === 'anonymous') {
    return hasExactKeys(value, ['status']) ? { status: 'anonymous' } : null;
  }
  if (value.status === 'unavailable') {
    return hasExactKeys(value, ['status']) ? { status: 'unavailable' } : null;
  }
  if (value.status === 'authenticated-unapproved') {
    if (!hasExactKeys(value, ['status', 'user']) || !nonEmptyString(value.user)) return null;
    return { status: 'authenticated-unapproved', user: value.user.trim() };
  }
  if (value.status === 'approved') {
    if (!hasExactKeys(value, ['status', 'user', 'actor']) || !nonEmptyString(value.user)) return null;
    if (value.actor !== 'kbase' && value.actor !== 'dev') return null;
    return { status: 'approved', user: value.user.trim(), actor: value.actor };
  }
  return null;
}

export function viewerSessionUrl(basePath: string = BASE_PATH): string {
  return `${basePath}/api/auth/session`;
}

/**
 * Resolve the server session. Static exports return anonymous without making
 * any request. Network/HTTP/parse failures are `unavailable` (public still
 * works, with an honest retry state).
 */
export async function fetchViewerSession(
  fetchImpl: typeof fetch = fetch,
): Promise<ViewerSession> {
  if (IS_STATIC) return { status: 'anonymous' };
  try {
    const res = await fetchImpl(viewerSessionUrl(), {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'application/json' },
    });
    if (!res.ok) return { status: 'unavailable' };
    return parseViewerSession(await res.json()) ?? { status: 'unavailable' };
  } catch {
    return { status: 'unavailable' };
  }
}