import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from './route';
import { __test__ as kbaseCache, resolveKbaseIdentity } from '@/lib/server/kbaseAuth';
import { __test__ as devSessions, mintDevSession, DEV_SESSION_COOKIE } from '@/lib/server/devSession';

const okResponse = (body: unknown) =>
  ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const errResponse = (status: number) =>
  ({ ok: false, status, json: async () => ({}) }) as unknown as Response;

function sessionRequest(cookie?: string): NextRequest {
  return new NextRequest('https://gen2.kbase.us/portals/aiale/api/auth/session', {
    headers: cookie ? { cookie } : {},
  });
}

beforeEach(() => {
  kbaseCache.clear();
  devSessions.clear();
});

afterEach(() => {
  kbaseCache.clear();
  devSessions.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('GET /api/auth/session', () => {
  it('returns anonymous with no-store and no token material', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = await GET(sessionRequest());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    await expect(res.json()).resolves.toEqual({ status: 'anonymous' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns only the approved session shape for a verified KBase user', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse({
      user: 'VibhavSetlur',
      email: 'private@example.org',
      idents: [{ provider: 'Google', id: 'secret-id' }],
    }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await GET(sessionRequest('kbase_session=raw-secret-token'));
    const text = await res.text();
    const body = JSON.parse(text);

    expect(body).toEqual({ status: 'approved', user: 'VibhavSetlur', actor: 'kbase' });
    expect(Object.keys(body).sort()).toEqual(['actor', 'status', 'user']);
    expect(text).not.toContain('raw-secret-token');
    expect(text).not.toContain('private@example.org');
    expect(text).not.toContain('secret-id');
    expect(text).not.toContain('approvedUsers');
    expect(text).not.toContain('kbase_session');
    expect(res.headers.get('cache-control')).toBe('no-store');

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://kbase.us/services/auth/api/V2/me');
    expect((init.headers as Record<string, string>).authorization).toBe('raw-secret-token');
    expect((init.headers as Record<string, string>).authorization).not.toMatch(/^Bearer /);
  });

  it('reports authenticated-unapproved without exposing the approved list', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(okResponse({ user: 'mallory' })));
    const res = await GET(sessionRequest('kbase_session=token'));
    const body = await res.json();
    expect(body).toEqual({ status: 'authenticated-unapproved', user: 'mallory' });
    expect(JSON.stringify(body)).not.toContain('vibhavsetlur');
  });

  it('reports unavailable on auth2 outage', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(errResponse(503)));
    const res = await GET(sessionRequest('kbase_session=token'));
    await expect(res.json()).resolves.toEqual({ status: 'unavailable' });
  });

  it('bypasses the positive cache and evicts a now-rejected credential', async () => {
    // Prime the cache through the normal full-API path.
    await resolveKbaseIdentity('kbase_session=token', {
      fetchImpl: (async () => okResponse({ user: 'vibhavsetlur' })) as typeof fetch,
    });
    expect(kbaseCache.cacheHasToken('token')).toBe(true);

    // The session endpoint must re-check auth2 rather than trust the cache.
    const rejected = vi.fn().mockResolvedValue(errResponse(401));
    vi.stubGlobal('fetch', rejected);
    const res = await GET(sessionRequest('kbase_session=token'));
    await expect(res.json()).resolves.toEqual({ status: 'anonymous' });
    expect(rejected).toHaveBeenCalledTimes(1);
    expect(kbaseCache.cacheHasToken('token')).toBe(false);
  });

  it('returns the dev actor for a valid env-gated dev session', async () => {
    vi.stubEnv('AIALE_DEV_ACCESS_ENABLED', '1');
    vi.stubEnv('AIALE_DEV_ACCESS_TOKEN', 'dev-token');
    const minted = mintDevSession()!;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const res = await GET(sessionRequest(`${DEV_SESSION_COOKIE}=${minted.id}`));
    await expect(res.json()).resolves.toEqual({ status: 'approved', user: 'dev', actor: 'dev' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});