import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as dataMode from './dataMode';
import {
  AUTH_ERROR_EVENT,
  DATA_MODE_EVENT,
  applyViewerSession,
  defaultDataMode,
  fetchDataMode,
  getApprovedUser,
  getDataMode,
  mapViewerApiUrl,
  onDataModeChange,
  withProfileParam,
} from './dataMode';
import { BASE_PATH } from './dataSource';
import type { ViewerSession } from './viewerSession';

type Listener = (event: { type: string; detail?: unknown }) => void;

function installWindowMock() {
  const listeners = new Map<string, Set<Listener>>();
  const w = {
    addEventListener: (type: string, cb: Listener) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    },
    removeEventListener: (type: string, cb: Listener) => { listeners.get(type)?.delete(cb); },
    dispatchEvent: (event: { type: string; detail?: unknown }) => {
      listeners.get(event.type)?.forEach(cb => cb(event));
      return true;
    },
  };
  vi.stubGlobal('window', w);
  return {
    fire: (type: string) => listeners.get(type)?.forEach(cb => cb({ type })),
  };
}

function apply(session: ViewerSession): void {
  applyViewerSession(session);
}

beforeEach(() => {
  apply({ status: 'anonymous' });
});

afterEach(() => {
  apply({ status: 'anonymous' });
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('session-derived data mode', () => {
  it('starts public and exposes only read projections of the session', () => {
    expect(defaultDataMode()).toBe('trim');
    expect(getDataMode()).toBe('trim');
    expect(getApprovedUser()).toBeNull();
  });

  it('no longer exports manual mode, approval, or dev-bypass mutators', () => {
    for (const name of [
      'setDataMode',
      'setApprovedUser',
      'unlockFullView',
      'validateApproval',
    ]) {
      expect(dataMode).not.toHaveProperty(name);
    }
  });

  it('maps an approved session to full mode and its server-verified user', () => {
    installWindowMock();
    const changes: string[] = [];
    const off = onDataModeChange(() => changes.push(getDataMode()));

    apply({ status: 'approved', user: 'alice', actor: 'kbase' });

    expect(getDataMode()).toBe('full');
    expect(getApprovedUser()).toBe('alice');
    expect(changes).toEqual(['full']);
    off();
  });

  it('can record an approved session while staying in public mode', () => {
    installWindowMock();
    applyViewerSession({ status: 'approved', user: 'dev', actor: 'dev' }, { activateFull: false });
    expect(getDataMode()).toBe('trim');
    expect(getApprovedUser()).toBe('dev');

    applyViewerSession({ status: 'approved', user: 'dev', actor: 'dev' }, { activateFull: true });
    expect(getDataMode()).toBe('full');
    expect(getApprovedUser()).toBe('dev');
  });

  it('can force full mode without an approved session', () => {
    installWindowMock();
    applyViewerSession({ status: 'anonymous' }, { forceFull: true });
    expect(getDataMode()).toBe('full');
    expect(getApprovedUser()).toBeNull();
  });

  it('maps anonymous, unapproved, and unavailable sessions to public with no user', () => {
    installWindowMock();
    const changes: string[] = [];
    const off = onDataModeChange(() => changes.push(getDataMode()));

    apply({ status: 'authenticated-unapproved', user: 'alice' });
    expect(getDataMode()).toBe('trim');
    expect(getApprovedUser()).toBeNull();

    apply({ status: 'approved', user: 'alice', actor: 'kbase' });
    expect(getDataMode()).toBe('full');

    apply({ status: 'unavailable' });
    expect(getDataMode()).toBe('trim');
    expect(getApprovedUser()).toBeNull();
    expect(changes).toEqual(['full', 'trim']);

    apply({ status: 'anonymous' });
    expect(getDataMode()).toBe('trim');
    expect(getApprovedUser()).toBeNull();
    expect(changes).toEqual(['full', 'trim']);
    off();
  });

  it('emits one change event for a real transition and none for a repeated session', () => {
    installWindowMock();
    const listener = vi.fn();
    const off = onDataModeChange(listener);

    apply({ status: 'approved', user: 'alice', actor: 'kbase' });
    apply({ status: 'approved', user: 'alice', actor: 'kbase' });
    expect(listener).toHaveBeenCalledTimes(1);

    apply({ status: 'approved', user: 'alice', actor: 'dev' });
    expect(listener).toHaveBeenCalledTimes(1);

    apply({ status: 'authenticated-unapproved', user: 'alice' });
    apply({ status: 'authenticated-unapproved', user: 'bob' });
    expect(listener).toHaveBeenCalledTimes(2);
    off();
  });

  it('is public-only in a static build even if a session is supplied', async () => {
    vi.stubEnv('NEXT_PUBLIC_STATIC', '1');
    vi.resetModules();
    const staticMode = await import('./dataMode');

    staticMode.applyViewerSession({ status: 'approved', user: 'alice', actor: 'kbase' });
    expect(staticMode.getDataMode()).toBe('trim');
    expect(staticMode.getApprovedUser()).toBeNull();
    expect(staticMode.mapViewerApiUrl('/api/mutations?experiment=TFMN1', 'full'))
      .toBe('/api/mutations?experiment=TFMN1');
  });
});

describe('withProfileParam', () => {
  it('replaces an existing profile instead of preserving a caller-supplied one', () => {
    expect(withProfileParam('/api/mutations?experiment=TFMN1&profile=full'))
      .toBe('/api/mutations?experiment=TFMN1&profile=public');
    expect(withProfileParam('/api/mutations?profile=public&experiment=TFMN1', 'full'))
      .toBe('/api/mutations?profile=full&experiment=TFMN1');
  });

  it('preserves other query parameters and hash fragments', () => {
    expect(withProfileParam('/api/data/Mutations?page=2#rows', 'full'))
      .toBe('/api/data/Mutations?page=2&profile=full#rows');
  });

  it('leaves absolute URLs and non-API paths alone', () => {
    expect(withProfileParam('https://example.org/api/mutations?profile=full'))
      .toBe('https://example.org/api/mutations?profile=full');
    expect(withProfileParam('/data/mutations__all.json')).toBe('/data/mutations__all.json');
  });
});

describe('mapViewerApiUrl', () => {
  it('makes full mode explicit instead of relying on the server default', () => {
    expect(mapViewerApiUrl('/api/mutations?experiment=TFMN1', 'full'))
      .toBe('/api/mutations?experiment=TFMN1&profile=full');
  });

  it('makes public mode explicit for every API route', () => {
    expect(mapViewerApiUrl('/api/mutations?experiment=TFMN1', 'trim'))
      .toBe('/api/mutations?experiment=TFMN1&profile=public');
    expect(mapViewerApiUrl('/api/data/Mutations?page=1', 'trim'))
      .toBe('/api/data/Mutations?page=1&profile=public');
    expect(mapViewerApiUrl('/api/export/Mutations', 'trim'))
      .toBe('/api/export/Mutations?profile=public');
    expect(mapViewerApiUrl('/data/mutations__all.json', 'trim')).toBe('/data/mutations__all.json');
  });

  it('uses the base path when it prefixes the API URL', () => {
    const url = `${BASE_PATH}/api/tables?withCounts=1`;
    expect(mapViewerApiUrl(url, 'full')).toBe(`${BASE_PATH}/api/tables?withCounts=1&profile=full`);
  });
});

describe('fetchDataMode', () => {
  it('requests the explicit full profile for full sessions', async () => {
    installWindowMock();
    apply({ status: 'approved', user: 'alice', actor: 'kbase' });
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await fetchDataMode('/api/mutations?experiment=TFMN1');

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/mutations?experiment=TFMN1&profile=full',
      undefined,
    );
  });

  it('requests the explicit public profile in public mode', async () => {
    installWindowMock();
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await fetchDataMode('/api/tables?withCounts=1');

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/tables?withCounts=1&profile=public',
      undefined,
    );
  });

  it.each([403, 503])('emits an auth error with the HTTP status for full %i responses', async status => {
    installWindowMock();
    apply({ status: 'approved', user: 'alice', actor: 'kbase' });
    const events: Array<{ type: string; detail?: unknown }> = [];
    const listener = (event: { type: string; detail?: unknown }) => events.push(event);
    window.addEventListener(AUTH_ERROR_EVENT, listener);
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status }));
    vi.stubGlobal('fetch', fetchMock);

    const response = await fetchDataMode('/api/mutations?experiment=TFMN1');

    expect(response.status).toBe(status);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: AUTH_ERROR_EVENT, detail: { status } });
    window.removeEventListener(AUTH_ERROR_EVENT, listener);
  });

  it('does not emit an auth error for public 403s or successful full responses', async () => {
    installWindowMock();
    const listener = vi.fn();
    window.addEventListener(AUTH_ERROR_EVENT, listener);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{}', { status: 403 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await fetchDataMode('/api/tables?withCounts=1');
    apply({ status: 'approved', user: 'alice', actor: 'kbase' });
    await fetchDataMode('/api/tables?withCounts=1');

    expect(listener).not.toHaveBeenCalled();
    window.removeEventListener(AUTH_ERROR_EVENT, listener);
  });

  it('leaves prebaked static paths alone', async () => {
    installWindowMock();
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await fetchDataMode('/data/health.json');

    expect(fetchMock).toHaveBeenCalledWith('/data/health.json', undefined);
  });
});

describe('data mode event names', () => {
  it('uses the same-page event channel expected by the shell', () => {
    expect(DATA_MODE_EVENT).toBe('lims:datamode');
  });
});