import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEV_SESSION_COOKIE,
  DEV_SESSION_MAX_ENTRIES,
  DEV_SESSION_TTL_MS,
  __test__,
  devSessionIdFromCookieHeader,
  getDevSession,
  getDevSessionFromRequest,
  isDevAccessEnabled,
  mintDevSession,
  revokeDevSession,
  verifyDevAccessToken,
} from './devSession';

function enableDev(token = 'dev-token') {
  vi.stubEnv('AIALE_DEV_ACCESS_ENABLED', '1');
  vi.stubEnv('AIALE_DEV_ACCESS_TOKEN', token);
}

beforeEach(() => {
  __test__.clear();
});

afterEach(() => {
  __test__.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('dev access gate', () => {
  it('is disabled unless both env vars are present', () => {
    vi.stubEnv('AIALE_DEV_ACCESS_ENABLED', '1');
    vi.stubEnv('AIALE_DEV_ACCESS_TOKEN', '');
    expect(isDevAccessEnabled()).toBe(false);
    expect(verifyDevAccessToken('')).toBe(false);
    expect(mintDevSession()).toBeNull();

    vi.stubEnv('AIALE_DEV_ACCESS_ENABLED', '0');
    vi.stubEnv('AIALE_DEV_ACCESS_TOKEN', 'dev-token');
    expect(isDevAccessEnabled()).toBe(false);
    expect(verifyDevAccessToken('dev-token')).toBe(false);
    expect(mintDevSession()).toBeNull();
  });

  it('verifies the configured token and rejects wrong values', () => {
    enableDev('correct horse battery staple');
    expect(isDevAccessEnabled()).toBe(true);
    expect(verifyDevAccessToken('correct horse battery staple')).toBe(true);
    expect(verifyDevAccessToken('wrong')).toBe(false);
    expect(verifyDevAccessToken('')).toBe(false);
    expect(verifyDevAccessToken(null)).toBe(false);
  });
});

describe('dev sessions', () => {
  it('mints a random id, stores only its hash, and resolves the dev actor', () => {
    enableDev();
    const minted = mintDevSession();
    expect(minted).not.toBeNull();
    expect(minted!.id.length).toBeGreaterThan(20);
    expect(minted!.expiresAt).toBeGreaterThan(Date.now());
    expect(__test__.hasSession(minted!.id)).toBe(true);
    expect(__test__.hashKey(minted!.id)).not.toBe(minted!.id);
    expect(__test__.hashKey(minted!.id)).not.toContain(minted!.id);
    expect(getDevSession(minted!.id)).toEqual({ user: 'dev', actor: 'dev' });
  });

  it('expires sessions and supports explicit revocation', () => {
    enableDev();
    const now = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    const minted = mintDevSession(10_000)!;
    expect(getDevSession(minted.id)).toEqual({ user: 'dev', actor: 'dev' });

    now.mockReturnValue(10_000 + DEV_SESSION_TTL_MS + 1);
    expect(getDevSession(minted.id)).toBeNull();

    now.mockReturnValue(10_000);
    const second = mintDevSession(10_000)!;
    expect(getDevSession(second.id)).toEqual({ user: 'dev', actor: 'dev' });
    revokeDevSession(second.id);
    expect(getDevSession(second.id)).toBeNull();
  });

  it('bounds the in-memory session store', () => {
    enableDev();
    for (let i = 0; i < DEV_SESSION_MAX_ENTRIES + 20; i++) {
      expect(mintDevSession()).not.toBeNull();
    }
    expect(__test__.sessionCount()).toBeLessThanOrEqual(DEV_SESSION_MAX_ENTRIES);
  });

  it('reads the dev session from the request cookie only when enabled', () => {
    enableDev();
    const minted = mintDevSession()!;
    const cookie = `${DEV_SESSION_COOKIE}=${minted.id}`;
    expect(devSessionIdFromCookieHeader(cookie)).toBe(minted.id);
    expect(getDevSessionFromRequest({ headers: new Headers({ cookie }) })).toEqual({ user: 'dev', actor: 'dev' });

    vi.stubEnv('AIALE_DEV_ACCESS_ENABLED', '0');
    expect(getDevSessionFromRequest({ headers: new Headers({ cookie }) })).toBeNull();
  });
});