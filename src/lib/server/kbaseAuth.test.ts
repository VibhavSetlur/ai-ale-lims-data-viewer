import { createHash } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  APPROVED_USERS,
  KBASE_AUTH_CACHE_MAX_ENTRIES,
  KBASE_AUTH_CACHE_TTL_MS,
  KBASE_ME_URL,
  __test__,
  extractKbaseSessionTokens,
  isApprovedUser,
  parseCookieHeader,
  resolveKbaseIdentity,
  validateKbaseToken,
} from './kbaseAuth';

const okResponse = (body: unknown) =>
  ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const errResponse = (status: number) =>
  ({ ok: false, status, json: async () => ({}) }) as unknown as Response;
const asFetch = (impl: unknown) => impl as typeof fetch;

function tokenOf(call: unknown[]): string {
  const init = call[1] as RequestInit;
  return (init.headers as Record<string, string>).authorization;
}

beforeEach(() => {
  __test__.clear();
});

afterEach(() => {
  __test__.clear();
  vi.restoreAllMocks();
});

describe('approved list', () => {
  it('contains vibhavsetlur and matches case-insensitively', () => {
    expect(APPROVED_USERS).toEqual(['vibhavsetlur']);
    expect(isApprovedUser('vibhavsetlur')).toBe(true);
    expect(isApprovedUser('  VibhavSetlur  ')).toBe(true);
    expect(isApprovedUser('mallory')).toBe(false);
  });
});

describe('cookie parsing', () => {
  it('extracts primary and backup tokens, decoding values and ignoring duplicates', () => {
    const header = 'other=1; kbase_session=primary%2Etoken; kbase_session_backup=backup-token; kbase_session=ignored';
    expect(parseCookieHeader(header).get('kbase_session')).toBe('primary.token');
    expect(extractKbaseSessionTokens(header)).toEqual({
      primary: 'primary.token',
      backup: 'backup-token',
    });
  });

  it('treats missing/empty cookies as absent', () => {
    expect(extractKbaseSessionTokens(null)).toEqual({});
    expect(extractKbaseSessionTokens('kbase_session=; kbase_session_backup=')).toEqual({});
  });
});

describe('auth2 validation', () => {
  it('uses the raw token in Authorization (no Bearer) against the fixed /me endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse({ user: 'VibhavSetlur', email: 'secret@example.org' }));
    const result = await validateKbaseToken('raw-token', asFetch(fetchMock));

    expect(result).toEqual({ status: 'valid', user: 'VibhavSetlur', approved: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(KBASE_ME_URL);
    expect(init).toMatchObject({
      method: 'GET',
      cache: 'no-store',
      redirect: 'error',
      headers: {
        authorization: 'raw-token',
        accept: 'application/json',
      },
    });
    expect((init.headers as Record<string, string>).authorization).not.toMatch(/^Bearer /);
    expect(init.signal).toBeDefined();
  });

  it('treats only 401/403 as definitive rejection', async () => {
    await expect(validateKbaseToken('t', asFetch(vi.fn().mockResolvedValue(errResponse(401)))))
      .resolves.toEqual({ status: 'rejected' });
    await expect(validateKbaseToken('t', asFetch(vi.fn().mockResolvedValue(errResponse(403)))))
      .resolves.toEqual({ status: 'rejected' });
    await expect(validateKbaseToken('t', asFetch(vi.fn().mockResolvedValue(errResponse(500)))))
      .resolves.toEqual({ status: 'unavailable' });
    await expect(validateKbaseToken('t', asFetch(vi.fn().mockResolvedValue(errResponse(404)))))
      .resolves.toEqual({ status: 'unavailable' });
  });

  it('treats network errors and malformed 200 bodies as unavailable', async () => {
    await expect(validateKbaseToken('t', asFetch(vi.fn().mockRejectedValue(new TypeError('down')))))
      .resolves.toEqual({ status: 'unavailable' });
    await expect(validateKbaseToken('t', asFetch(vi.fn().mockResolvedValue(okResponse({ error: 'no user' })))))
      .resolves.toEqual({ status: 'unavailable' });
    await expect(validateKbaseToken('t', asFetch(vi.fn().mockResolvedValue(okResponse({ user: '  ' })))))
      .resolves.toEqual({ status: 'unavailable' });
  });
});

describe('cookie precedence', () => {
  it('lets a valid unapproved primary win over an approved backup', async () => {
    const fetchMock = vi.fn(async (_url: unknown, init: unknown) => {
      const token = tokenOf([_url, init]);
      if (token === 'primary') return okResponse({ user: 'mallory' });
      if (token === 'backup') return okResponse({ user: 'vibhavsetlur' });
      return errResponse(401);
    });
    const identity = await resolveKbaseIdentity(
      'kbase_session=primary; kbase_session_backup=backup',
      { fetchImpl: asFetch(fetchMock) },
    );
    expect(identity).toEqual({ status: 'authenticated', user: 'mallory', approved: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(tokenOf(fetchMock.mock.calls[0])).toBe('primary');
  });

  it('uses the backup only when the primary is definitively rejected', async () => {
    const fetchMock = vi.fn(async (_url: unknown, init: unknown) => {
      const token = tokenOf([_url, init]);
      if (token === 'primary') return errResponse(401);
      if (token === 'backup') return okResponse({ user: 'vibhavsetlur' });
      return errResponse(401);
    });
    const identity = await resolveKbaseIdentity(
      'kbase_session=primary; kbase_session_backup=backup',
      { fetchImpl: asFetch(fetchMock) },
    );
    expect(identity).toEqual({ status: 'authenticated', user: 'vibhavsetlur', approved: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('never falls through to the backup on 5xx, timeout, or malformed 200', async () => {
    for (const primaryResult of [
      errResponse(503),
      okResponse({ noUser: true }),
    ]) {
      const fetchMock = vi.fn(async (_url: unknown, init: unknown) => {
        const token = tokenOf([_url, init]);
        if (token === 'primary') return primaryResult;
        return okResponse({ user: 'vibhavsetlur' });
      });
      const identity = await resolveKbaseIdentity(
        'kbase_session=primary; kbase_session_backup=backup',
        { fetchImpl: asFetch(fetchMock) },
      );
      expect(identity).toEqual({ status: 'unavailable' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }

    const networkFetch = vi.fn().mockRejectedValue(new TypeError('network down'));
    await expect(resolveKbaseIdentity(
      'kbase_session=primary; kbase_session_backup=backup',
      { fetchImpl: asFetch(networkFetch) },
    )).resolves.toEqual({ status: 'unavailable' });
    expect(networkFetch).toHaveBeenCalledTimes(1);
  });

  it('handles absent primary, rejected backup, and no cookies', async () => {
    const backupFetch = vi.fn().mockResolvedValue(okResponse({ user: 'vibhavsetlur' }));
    await expect(resolveKbaseIdentity('kbase_session_backup=backup', { fetchImpl: asFetch(backupFetch) }))
      .resolves.toEqual({ status: 'authenticated', user: 'vibhavsetlur', approved: true });

    __test__.clear(); // the previous case cached the backup token as valid
    const rejectedFetch = vi.fn().mockResolvedValue(errResponse(403));
    await expect(resolveKbaseIdentity('kbase_session_backup=backup', { fetchImpl: asFetch(rejectedFetch) }))
      .resolves.toEqual({ status: 'anonymous' });

    const noFetch = vi.fn();
    await expect(resolveKbaseIdentity(null, { fetchImpl: asFetch(noFetch) }))
      .resolves.toEqual({ status: 'anonymous' });
    expect(noFetch).not.toHaveBeenCalled();
  });
});

describe('positive token-hash cache', () => {
  it('caches valid identities (including unapproved) without another auth2 call', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse({ user: 'mallory' }));
    const first = await resolveKbaseIdentity('kbase_session=token', { fetchImpl: asFetch(fetchMock) });
    const second = await resolveKbaseIdentity('kbase_session=token', { fetchImpl: asFetch(fetchMock) });
    expect(first).toEqual({ status: 'authenticated', user: 'mallory', approved: false });
    expect(second).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(__test__.cacheSize()).toBe(1);
  });

  it('expires entries after the TTL', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const fetchMock = vi.fn().mockResolvedValue(okResponse({ user: 'vibhavsetlur' }));
    await resolveKbaseIdentity('kbase_session=token', { fetchImpl: asFetch(fetchMock) });
    now.mockReturnValue(1_000 + KBASE_AUTH_CACHE_TTL_MS + 1);
    await resolveKbaseIdentity('kbase_session=token', { fetchImpl: asFetch(fetchMock) });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('is bounded and keys entries by SHA-256, never the raw token', async () => {
    const fetchMock = vi.fn(async (_url: unknown, init: unknown) =>
      okResponse({ user: `user-${tokenOf([_url, init])}` }));
    for (let i = 0; i < KBASE_AUTH_CACHE_MAX_ENTRIES + 12; i++) {
      await resolveKbaseIdentity(`kbase_session=token-${i}`, { fetchImpl: asFetch(fetchMock) });
    }
    expect(__test__.cacheSize()).toBeLessThanOrEqual(KBASE_AUTH_CACHE_MAX_ENTRIES);

    const token = 'super-secret-token';
    __test__.clear();
    await resolveKbaseIdentity(`kbase_session=${token}`, { fetchImpl: asFetch(fetchMock) });
    const expected = createHash('sha256').update(token, 'utf8').digest('hex');
    expect(__test__.cacheKeyForToken(token)).toBe(expected);
    expect(__test__.cacheKeyForToken(token)).not.toContain(token);
    expect(__test__.cacheHasToken(token)).toBe(true);
  });

  it('de-duplicates concurrent validations for the same token', async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { release = resolve; });
    const fetchMock = vi.fn().mockReturnValue(pending);
    const first = resolveKbaseIdentity('kbase_session=token', { fetchImpl: asFetch(fetchMock) });
    const second = resolveKbaseIdentity('kbase_session=token', { fetchImpl: asFetch(fetchMock) });
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    release(okResponse({ user: 'vibhavsetlur' }));
    await expect(first).resolves.toEqual({ status: 'authenticated', user: 'vibhavsetlur', approved: true });
    await expect(second).resolves.toEqual({ status: 'authenticated', user: 'vibhavsetlur', approved: true });
  });

  it('bypasses the cache and evicts a now-rejected current credential', async () => {
    const approvedFetch = vi.fn().mockResolvedValue(okResponse({ user: 'vibhavsetlur' }));
    await resolveKbaseIdentity('kbase_session=token', { fetchImpl: asFetch(approvedFetch) });
    expect(__test__.cacheHasToken('token')).toBe(true);

    const rejectedFetch = vi.fn().mockResolvedValue(errResponse(401));
    const identity = await resolveKbaseIdentity('kbase_session=token', {
      fetchImpl: asFetch(rejectedFetch),
      bypassCache: true,
    });
    expect(identity).toEqual({ status: 'anonymous' });
    expect(rejectedFetch).toHaveBeenCalledTimes(1);
    expect(__test__.cacheHasToken('token')).toBe(false);
  });
});