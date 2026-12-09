import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  INTERNAL_FULL_HEADER,
  authorizeFullRequest,
  internalTokenMatches,
  isSameOrigin,
  resolveViewerSession,
} from './requestAuth';
import { __test__ as kbaseCache, resolveKbaseIdentity } from './kbaseAuth';
import { __test__ as devSessions, mintDevSession, DEV_SESSION_COOKIE } from './devSession';

const okResponse = (body: unknown) =>
  ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const errResponse = (status: number) =>
  ({ ok: false, status, json: async () => ({}) }) as unknown as Response;
const asFetch = (impl: unknown) => impl as typeof fetch;

function requestWith(headers: Record<string, string> = {}): NextRequest {
  return new NextRequest('https://gen2.kbase.us/portals/aiale/api/test', { headers });
}

beforeEach(() => {
  kbaseCache.clear();
  devSessions.clear();
});

afterEach(() => {
  kbaseCache.clear();
  devSessions.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('internal build/ops token', () => {
  it('is disabled when the env var is unset or empty', () => {
    vi.stubEnv('AIALE_INTERNAL_FULL_TOKEN', '');
    expect(internalTokenMatches('anything')).toBe(false);
    expect(internalTokenMatches(undefined)).toBe(false);
  });

  it('matches only the configured token', () => {
    vi.stubEnv('AIALE_INTERNAL_FULL_TOKEN', 'internal-secret');
    expect(internalTokenMatches('internal-secret')).toBe(true);
    expect(internalTokenMatches('wrong')).toBe(false);
    expect(internalTokenMatches('')).toBe(false);
    expect(internalTokenMatches(null)).toBe(false);
  });
});

describe('resolveViewerSession', () => {
  it('returns anonymous when there are no cookies', async () => {
    const fetchMock = vi.fn();
    await expect(resolveViewerSession(requestWith(), { fetchImpl: asFetch(fetchMock) }))
      .resolves.toEqual({ status: 'anonymous' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maps approved and unapproved KBase identities to the public session shape', async () => {
    const approvedFetch = vi.fn().mockResolvedValue(okResponse({ user: 'VibhavSetlur', email: 'secret@example.org' }));
    await expect(resolveViewerSession(
      requestWith({ cookie: 'kbase_session=token' }),
      { fetchImpl: asFetch(approvedFetch) },
    )).resolves.toEqual({ status: 'approved', user: 'VibhavSetlur', actor: 'kbase' });

    kbaseCache.clear();
    const unapprovedFetch = vi.fn().mockResolvedValue(okResponse({ user: 'mallory' }));
    await expect(resolveViewerSession(
      requestWith({ cookie: 'kbase_session=other-token' }),
      { fetchImpl: asFetch(unapprovedFetch) },
    )).resolves.toEqual({ status: 'authenticated-unapproved', user: 'mallory' });
  });

  it('returns unavailable on auth2 outage or malformed 200', async () => {
    const outage = vi.fn().mockResolvedValue(errResponse(503));
    await expect(resolveViewerSession(
      requestWith({ cookie: 'kbase_session=token' }),
      { fetchImpl: asFetch(outage) },
    )).resolves.toEqual({ status: 'unavailable' });
  });

  it('lets a valid dev session override KBase identity', async () => {
    vi.stubEnv('AIALE_DEV_ACCESS_ENABLED', '1');
    vi.stubEnv('AIALE_DEV_ACCESS_TOKEN', 'dev-token');
    const minted = mintDevSession()!;
    const fetchMock = vi.fn();
    const session = await resolveViewerSession(
      requestWith({ cookie: `${DEV_SESSION_COOKIE}=${minted.id}; kbase_session=token` }),
      { fetchImpl: asFetch(fetchMock) },
    );
    expect(session).toEqual({ status: 'approved', user: 'dev', actor: 'dev' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('authorizeFullRequest', () => {
  it('allows the internal build/ops token without calling auth2', async () => {
    vi.stubEnv('AIALE_INTERNAL_FULL_TOKEN', 'internal-secret');
    const fetchMock = vi.fn();
    await expect(authorizeFullRequest(
      requestWith({ [INTERNAL_FULL_HEADER]: 'internal-secret' }),
      { fetchImpl: asFetch(fetchMock) },
    )).resolves.toEqual({ ok: true, actor: 'internal' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('denies anonymous and unapproved full requests with 403', async () => {
    const anonymous = await authorizeFullRequest(requestWith());
    expect(anonymous).toMatchObject({ ok: false, status: 403 });

    const unapprovedFetch = vi.fn().mockResolvedValue(okResponse({ user: 'mallory' }));
    const unapproved = await authorizeFullRequest(
      requestWith({ cookie: 'kbase_session=token' }),
      { fetchImpl: asFetch(unapprovedFetch) },
    );
    expect(unapproved).toMatchObject({ ok: false, status: 403 });
  });

  it('returns 503 when auth2 is unavailable', async () => {
    const outage = vi.fn().mockResolvedValue(errResponse(500));
    await expect(authorizeFullRequest(
      requestWith({ cookie: 'kbase_session=token' }),
      { fetchImpl: asFetch(outage) },
    )).resolves.toMatchObject({ ok: false, status: 503 });
  });

  it('allows an approved KBase identity', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse({ user: 'vibhavsetlur' }));
    await expect(authorizeFullRequest(
      requestWith({ cookie: 'kbase_session=token' }),
      { fetchImpl: asFetch(fetchMock) },
    )).resolves.toEqual({ ok: true, actor: 'kbase', user: 'vibhavsetlur' });
  });

  it('allows a valid dev session', async () => {
    vi.stubEnv('AIALE_DEV_ACCESS_ENABLED', '1');
    vi.stubEnv('AIALE_DEV_ACCESS_TOKEN', 'dev-token');
    const minted = mintDevSession()!;
    await expect(authorizeFullRequest(
      requestWith({ cookie: `${DEV_SESSION_COOKIE}=${minted.id}` }),
    )).resolves.toEqual({ ok: true, actor: 'dev', user: 'dev' });
  });
});

describe('isSameOrigin', () => {
  it('accepts a matching Origin and Host', () => {
    const req = new NextRequest('https://gen2.kbase.us/portals/aiale/api/config', {
      headers: { origin: 'https://gen2.kbase.us', host: 'gen2.kbase.us' },
    });
    expect(isSameOrigin(req)).toBe(true);
  });

  it('rejects a mismatched or missing origin', () => {
    expect(isSameOrigin(new NextRequest('https://gen2.kbase.us/api/config', {
      headers: { origin: 'https://evil.example', host: 'gen2.kbase.us' },
    }))).toBe(false);
    expect(isSameOrigin(new NextRequest('https://gen2.kbase.us/api/config', {
      headers: { host: 'gen2.kbase.us' },
    }))).toBe(false);
    expect(isSameOrigin(new NextRequest('https://gen2.kbase.us/api/config', {
      headers: { origin: 'null', host: 'gen2.kbase.us' },
    }))).toBe(false);
  });

  it('uses Referer as a fallback and honors forwarded host/proto', () => {
    expect(isSameOrigin(new NextRequest('https://gen2.kbase.us/api/config', {
      headers: { referer: 'https://gen2.kbase.us/portals/aiale/?q=1', host: 'gen2.kbase.us' },
    }))).toBe(true);

    expect(isSameOrigin(new NextRequest('http://internal:3000/api/config', {
      headers: {
        origin: 'https://gen2.kbase.us',
        'x-forwarded-host': 'gen2.kbase.us',
        'x-forwarded-proto': 'https',
      },
    }))).toBe(true);

    expect(isSameOrigin(new NextRequest('http://internal:3000/api/config', {
      headers: {
        origin: 'http://gen2.kbase.us',
        'x-forwarded-host': 'gen2.kbase.us',
        'x-forwarded-proto': 'https',
      },
    }))).toBe(false);
  });
});