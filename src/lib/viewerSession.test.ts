import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchViewerSession,
  parseViewerSession,
  viewerSessionUrl,
} from './viewerSession';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('parseViewerSession', () => {
  it('accepts exactly the documented session shapes', () => {
    expect(parseViewerSession({ status: 'anonymous' })).toEqual({ status: 'anonymous' });
    expect(parseViewerSession({ status: 'unavailable' })).toEqual({ status: 'unavailable' });
    expect(parseViewerSession({ status: 'authenticated-unapproved', user: ' alice ' }))
      .toEqual({ status: 'authenticated-unapproved', user: 'alice' });
    expect(parseViewerSession({ status: 'approved', user: 'vibhavsetlur', actor: 'kbase' }))
      .toEqual({ status: 'approved', user: 'vibhavsetlur', actor: 'kbase' });
    expect(parseViewerSession({ status: 'approved', user: 'dev', actor: 'dev' }))
      .toEqual({ status: 'approved', user: 'dev', actor: 'dev' });
  });

  it('rejects unknown statuses, extra fields, and malformed identities', () => {
    expect(parseViewerSession(null)).toBeNull();
    expect(parseViewerSession([])).toBeNull();
    expect(parseViewerSession({ status: 'approved', user: 'alice' })).toBeNull();
    expect(parseViewerSession({ status: 'approved', user: 'alice', actor: 'internal' })).toBeNull();
    expect(parseViewerSession({ status: 'authenticated-unapproved', user: '' })).toBeNull();
    expect(parseViewerSession({ status: 'authenticated-unapproved', user: 'alice', token: 'secret' })).toBeNull();
    expect(parseViewerSession({ status: 'anonymous', email: 'a@example.org' })).toBeNull();
    expect(parseViewerSession({ status: 'unknown' })).toBeNull();
  });
});

describe('viewerSessionUrl', () => {
  it('uses the same-origin session endpoint under the base path', () => {
    expect(viewerSessionUrl('')).toBe('/api/auth/session');
    expect(viewerSessionUrl('/portals/aiale-dev')).toBe('/portals/aiale-dev/api/auth/session');
  });
});

describe('fetchViewerSession', () => {
  it('fetches with no-store and parses the response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ status: 'approved', user: 'vibhavsetlur', actor: 'kbase' }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ));
    await expect(fetchViewerSession(asFetch(fetchMock))).resolves.toEqual({
      status: 'approved', user: 'vibhavsetlur', actor: 'kbase',
    });
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/session', expect.objectContaining({
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    }));
  });

  it('returns unavailable on HTTP, network, or malformed responses', async () => {
    await expect(fetchViewerSession(asFetch(vi.fn().mockResolvedValue(new Response('{}', { status: 503 })))))
      .resolves.toEqual({ status: 'unavailable' });
    await expect(fetchViewerSession(asFetch(vi.fn().mockResolvedValue(new Response('not-json', { status: 200 })))))
      .resolves.toEqual({ status: 'unavailable' });
    await expect(fetchViewerSession(asFetch(vi.fn().mockRejectedValue(new TypeError('offline')))))
      .resolves.toEqual({ status: 'unavailable' });
  });

  it('is anonymous without a request in static mode', async () => {
    vi.stubEnv('NEXT_PUBLIC_STATIC', '1');
    vi.resetModules();
    const staticModule = await import('./viewerSession');
    const fetchMock = vi.fn();
    await expect(staticModule.fetchViewerSession(asFetch(fetchMock))).resolves.toEqual({ status: 'anonymous' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

function asFetch(impl: unknown): typeof fetch {
  return impl as typeof fetch;
}