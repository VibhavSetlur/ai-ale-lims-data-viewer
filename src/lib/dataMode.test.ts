import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DATA_MODE_EVENT,
  defaultDataMode,
  fetchDataMode,
  getApprovedUser,
  getDataMode,
  mapViewerApiUrl,
  onDataModeChange,
  setApprovedUser,
  setDataMode,
  unlockFullView,
  validateApproval,
  withProfileParam,
} from './dataMode';
import { BASE_PATH, IS_STATIC } from './dataSource';

// vitest runs in the node environment; install the small window surface the
// module uses for its same-page change event.
type Listener = (...args: unknown[]) => void;
function installWindowMock() {
  const listeners = new Map<string, Set<Listener>>();
  const w = {
    addEventListener: (type: string, cb: Listener) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    },
    removeEventListener: (type: string, cb: Listener) => { listeners.get(type)?.delete(cb); },
    dispatchEvent: (ev: { type: string }) => {
      listeners.get(ev.type)?.forEach(cb => cb(ev));
      return true;
    },
  };
  (globalThis as { window?: unknown }).window = w;
  return {
    fire: (type: string) => listeners.get(type)?.forEach(cb => cb({ type })),
  };
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
  setApprovedUser(null);
  setDataMode('trim');
  vi.unstubAllGlobals();
});

describe('fresh-load defaults', () => {
  it('starts in public mode with no approval on every module load', () => {
    expect(IS_STATIC).toBe(false); // test env has no NEXT_PUBLIC_STATIC=1
    expect(defaultDataMode()).toBe('trim');
    expect(getDataMode()).toBe('trim');
    expect(getApprovedUser()).toBeNull();
  });

  it('does not persist mode or approval in localStorage', () => {
    installWindowMock();
    setApprovedUser('dev');
    setDataMode('full');
    expect(getDataMode()).toBe('full');
    expect(getApprovedUser()).toBe('dev');
    // There is no storage dependency: clearing globals does not alter module memory.
    delete (globalThis as { window?: unknown }).window;
    expect(getDataMode()).toBe('full');
  });
});

describe('mode switching', () => {
  it('refuses full mode until a username has been approved', () => {
    installWindowMock();
    setDataMode('full');
    expect(getDataMode()).toBe('trim');

    setApprovedUser('dev');
    setDataMode('full');
    expect(getDataMode()).toBe('full');
  });

  it('approves and enters full mode in one change event', () => {
    installWindowMock();
    let calls = 0;
    const off = onDataModeChange(() => { calls += 1; });
    expect(unlockFullView('alice')).toBe(true);
    expect(getDataMode()).toBe('full');
    expect(getApprovedUser()).toBe('alice');
    expect(calls).toBe(1);
    off();
  });

  it('keeps the approval when switching back to public and returning to full', () => {
    installWindowMock();
    expect(unlockFullView('alice')).toBe(true);
    setDataMode('trim');
    expect(getDataMode()).toBe('trim');
    expect(getApprovedUser()).toBe('alice');
    setDataMode('full');
    expect(getDataMode()).toBe('full');
  });

  it('rejects an empty username', () => {
    installWindowMock();
    expect(unlockFullView('   ')).toBe(false);
    expect(getDataMode()).toBe('trim');
    expect(getApprovedUser()).toBeNull();
  });

  it('notifies same-page listeners through the custom event', () => {
    installWindowMock();
    let calls = 0;
    const off = onDataModeChange(() => { calls += 1; });
    setApprovedUser('dev');
    expect(calls).toBe(1); // approval change notifies
    setDataMode('full');
    expect(calls).toBe(2);
    setDataMode('trim');
    expect(calls).toBe(3);
    off();
    setDataMode('trim');
    expect(calls).toBe(3);
  });

  it('uses the documented event name', () => {
    expect(DATA_MODE_EVENT).toBe('lims:datamode');
  });
});

describe('validateApproval', () => {
  it('accepts the dev bypass in any case with surrounding whitespace', () => {
    expect(validateApproval('DEV', [])).toEqual({ ok: true, as: 'dev' });
    expect(validateApproval('Dev', [])).toEqual({ ok: true, as: 'dev' });
    expect(validateApproval('  dev  ', [])).toEqual({ ok: true, as: 'dev' });
  });

  it('matches the approved list case-insensitively and trimmed', () => {
    expect(validateApproval('Alice', ['ALICE', 'bob'])).toEqual({ ok: true, as: 'Alice' });
    expect(validateApproval('  bob ', ['Bob'])).toEqual({ ok: true, as: 'bob' });
  });

  it('rejects unknown or empty usernames without revealing the list', () => {
    expect(validateApproval('mallory', ['alice'])).toEqual({ ok: false });
    expect(validateApproval('', ['alice'])).toEqual({ ok: false });
    expect(validateApproval('   ', ['alice'])).toEqual({ ok: false });
    expect(validateApproval('alice', [])).toEqual({ ok: false });
  });
});

describe('profile URL mapping', () => {
  const base = BASE_PATH; // '' in the test env

  it('adds profile=public while preserving existing query parameters', () => {
    expect(withProfileParam('/api/mutations?experiment=TFMN1'))
      .toBe('/api/mutations?experiment=TFMN1&profile=public');
    expect(withProfileParam('/api/health')).toBe('/api/health?profile=public');
    expect(withProfileParam(`${base}/api/tables?withCounts=1`))
      .toBe(`${base}/api/tables?withCounts=1&profile=public`);
  });

  it('does not overwrite an explicit profile and ignores non-API URLs', () => {
    expect(withProfileParam('/api/mutations?profile=full')).toBe('/api/mutations?profile=full');
    expect(withProfileParam('/data/mutations__all.json')).toBe('/data/mutations__all.json');
    expect(withProfileParam('https://example.com/api/mutations')).toBe('https://example.com/api/mutations');
  });

  it('returns every URL unchanged in full mode', () => {
    expect(mapViewerApiUrl('/api/mutations?experiment=TFMN1', 'full')).toBe('/api/mutations?experiment=TFMN1');
    expect(mapViewerApiUrl('/api/health', 'full')).toBe('/api/health');
  });

  it('tags every /api route in public mode, not just viewer payloads', () => {
    expect(mapViewerApiUrl('/api/mutations?experiment=TFMN1', 'trim'))
      .toBe('/api/mutations?experiment=TFMN1&profile=public');
    expect(mapViewerApiUrl('/api/data/Mutations?page=1', 'trim'))
      .toBe('/api/data/Mutations?page=1&profile=public');
    expect(mapViewerApiUrl('/api/export/Mutations', 'trim'))
      .toBe('/api/export/Mutations?profile=public');
    expect(mapViewerApiUrl('/data/mutations__all.json', 'trim')).toBe('/data/mutations__all.json');
  });
});

describe('fetchDataMode', () => {
  it('passes viewer URLs straight to /api in full mode', async () => {
    installWindowMock();
    setApprovedUser('dev');
    setDataMode('full');
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await fetchDataMode('/api/mutations?experiment=TFMN1');
    expect(fetchMock).toHaveBeenCalledWith('/api/mutations?experiment=TFMN1', undefined);
  });

  it('adds the public profile to every /api request in public mode', async () => {
    installWindowMock();
    setDataMode('trim');
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await fetchDataMode('/api/tables?withCounts=1');
    expect(fetchMock).toHaveBeenCalledWith('/api/tables?withCounts=1&profile=public', undefined);
  });

  it('leaves prebaked static paths alone', async () => {
    installWindowMock();
    setDataMode('trim');
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await fetchDataMode('/data/health.json');
    expect(fetchMock).toHaveBeenCalledWith('/data/health.json', undefined);
  });
});
