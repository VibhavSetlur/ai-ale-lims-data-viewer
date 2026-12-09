/**
 * Server-only KBase identity verification.
 *
 * The browser never reads KBase cookies and never calls auth2. The same-origin
 * server extracts the raw token from the KBase session cookie, validates it
 * against the fixed auth2 `/me` endpoint, and only then consults the approved
 * list. Raw tokens are never returned, logged, or stored; the positive cache is
 * keyed by SHA-256(token).
 */
import { createHash } from 'crypto';
import approvedUsersConfig from '../../config/approvedUsers.json';

export const KBASE_ME_URL = 'https://kbase.us/services/auth/api/V2/me';
export const KBASE_PRIMARY_COOKIE = 'kbase_session';
export const KBASE_BACKUP_COOKIE = 'kbase_session_backup';
export const KBASE_AUTH_TIMEOUT_MS = 5000;
export const KBASE_AUTH_CACHE_TTL_MS = 15_000;
export const KBASE_AUTH_CACHE_MAX_ENTRIES = 512;

export const APPROVED_USERS: readonly string[] = approvedUsersConfig.users;

export type KbaseIdentity =
  | { status: 'anonymous' }
  | { status: 'authenticated'; user: string; approved: boolean }
  | { status: 'unavailable' };

export type KbaseTokenValidation =
  | { status: 'valid'; user: string; approved: boolean }
  | { status: 'rejected' }
  | { status: 'unavailable' };

interface CacheEntry {
  user: string;
  approved: boolean;
  expiresAt: number;
}

const positiveCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<KbaseTokenValidation>>();

export function isApprovedUser(user: string, list: readonly string[] = APPROVED_USERS): boolean {
  const needle = user.trim().toLowerCase();
  if (!needle) return false;
  return list.some(entry => typeof entry === 'string' && entry.trim().toLowerCase() === needle);
}

/** Parse a Cookie header without throwing on malformed percent-encoding. */
export function parseCookieHeader(header: string | null | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name || cookies.has(name)) continue;
    let value = part.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      value = value.slice(1, -1);
    }
    try {
      value = decodeURIComponent(value);
    } catch {
      // Keep the raw value: auth2 will definitively reject a malformed token.
    }
    if (value) cookies.set(name, value);
  }
  return cookies;
}

export function extractKbaseSessionTokens(
  cookieHeader: string | null | undefined,
): { primary?: string; backup?: string } {
  const cookies = parseCookieHeader(cookieHeader);
  const primary = cookies.get(KBASE_PRIMARY_COOKIE);
  const backup = cookies.get(KBASE_BACKUP_COOKIE);
  return {
    ...(primary ? { primary } : {}),
    ...(backup ? { backup } : {}),
  };
}

function tokenCacheKey(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function cacheGet(token: string): CacheEntry | null {
  const key = tokenCacheKey(token);
  const entry = positiveCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    positiveCache.delete(key);
    return null;
  }
  return entry;
}

function cacheSet(token: string, user: string, approved: boolean): void {
  const key = tokenCacheKey(token);
  if (positiveCache.has(key)) positiveCache.delete(key);
  positiveCache.set(key, {
    user,
    approved,
    expiresAt: Date.now() + KBASE_AUTH_CACHE_TTL_MS,
  });
  while (positiveCache.size > KBASE_AUTH_CACHE_MAX_ENTRIES) {
    const oldest = positiveCache.keys().next();
    if (oldest.done) break;
    positiveCache.delete(oldest.value);
  }
}

function cacheEvict(token: string): void {
  const key = tokenCacheKey(token);
  positiveCache.delete(key);
  inFlight.delete(key);
}

function parseAuth2User(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const user = (body as { user?: unknown }).user;
  if (typeof user !== 'string') return null;
  const trimmed = user.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Validate one raw KBase token. Only 401/403 are definitive rejections; all
 * network, timeout, 5xx, and malformed-200 outcomes are `unavailable` so the
 * caller never falls through to a different identity.
 */
export async function validateKbaseToken(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<KbaseTokenValidation> {
  try {
    const res = await fetchImpl(KBASE_ME_URL, {
      method: 'GET',
      headers: {
        authorization: token,
        accept: 'application/json',
      },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(KBASE_AUTH_TIMEOUT_MS),
    });
    if (res.status === 401 || res.status === 403) return { status: 'rejected' };
    if (!res.ok) return { status: 'unavailable' };
    const user = parseAuth2User(await res.json());
    if (!user) return { status: 'unavailable' };
    return { status: 'valid', user, approved: isApprovedUser(user) };
  } catch {
    return { status: 'unavailable' };
  }
}

async function validateWithCache(
  token: string,
  fetchImpl: typeof fetch,
): Promise<KbaseTokenValidation> {
  const cached = cacheGet(token);
  if (cached) {
    return { status: 'valid', user: cached.user, approved: cached.approved };
  }
  const key = tokenCacheKey(token);
  const existing = inFlight.get(key);
  if (existing) return existing;
  const pending = validateKbaseToken(token, fetchImpl)
    .then(result => {
      if (result.status === 'valid') cacheSet(token, result.user, result.approved);
      else if (result.status === 'rejected') cacheEvict(token);
      return result;
    })
    .finally(() => {
      inFlight.delete(key);
    });
  inFlight.set(key, pending);
  return pending;
}

async function validateFresh(
  token: string,
  fetchImpl: typeof fetch,
): Promise<KbaseTokenValidation> {
  const result = await validateKbaseToken(token, fetchImpl);
  if (result.status === 'valid') cacheSet(token, result.user, result.approved);
  else if (result.status === 'rejected') cacheEvict(token);
  return result;
}

export interface ResolveKbaseIdentityOptions {
  fetchImpl?: typeof fetch;
  /** Bypass positive-cache reads (used by /api/auth/session). */
  bypassCache?: boolean;
}

/**
 * Resolve identity with strict cookie precedence:
 *  - valid primary wins even when unapproved;
 *  - backup is used only when primary is absent or definitively rejected;
 *  - network/5xx/malformed-200 never tries the other cookie.
 */
export async function resolveKbaseIdentity(
  cookieHeader: string | null | undefined,
  options: ResolveKbaseIdentityOptions = {},
): Promise<KbaseIdentity> {
  const { primary, backup } = extractKbaseSessionTokens(cookieHeader);
  if (!primary && !backup) return { status: 'anonymous' };
  const fetchImpl = options.fetchImpl ?? fetch;
  const validate = options.bypassCache
    ? (token: string) => validateFresh(token, fetchImpl)
    : (token: string) => validateWithCache(token, fetchImpl);

  const fromValidation = (result: KbaseTokenValidation): KbaseIdentity | null => {
    if (result.status === 'valid') {
      return { status: 'authenticated', user: result.user, approved: result.approved };
    }
    if (result.status === 'unavailable') return { status: 'unavailable' };
    return null;
  };

  if (primary) {
    const primaryResult = await validate(primary);
    const primaryIdentity = fromValidation(primaryResult);
    if (primaryIdentity) return primaryIdentity;
    // Primary was definitively rejected. Only now may the backup be tried.
    if (!backup) return { status: 'anonymous' };
    const backupResult = await validate(backup);
    return fromValidation(backupResult) ?? { status: 'anonymous' };
  }

  const backupResult = await validate(backup!);
  return fromValidation(backupResult) ?? { status: 'anonymous' };
}

/** Test hooks; raw tokens must never be added to cache entries or snapshots. */
export const __test__ = {
  cacheKeyForToken: tokenCacheKey,
  cacheSize: () => positiveCache.size,
  cacheHasToken: (token: string) => positiveCache.has(tokenCacheKey(token)),
  clear: () => {
    positiveCache.clear();
    inFlight.clear();
  },
};