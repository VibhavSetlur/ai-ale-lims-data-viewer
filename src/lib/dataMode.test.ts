import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  APPROVED_USER_KEY,
  DATA_MODE_EVENT,
  DATA_MODE_KEY,
  defaultDataMode,
  fetchDataMode,
  getApprovedUser,
  getDataMode,
  mapViewerApiUrl,
  onDataModeChange,
  setApprovedUser,
  setDataMode,
  validateApproval,
} from './dataMode';
import { BASE_PATH, IS_STATIC } from './dataSource';

// vitest runs in the node environment, so install a minimal window/localStorage
// mock for the persistence tests.
type Listener = (...args: unknown[]) => void;
function installWindowMock() {
  const store = new Map<string, string>();
  const listeners = new Map<string, Set<Listener>>();
  const w = {
    localStorage: {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
    },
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
    store,
    fireStorage: (key: string | null) => listeners.get('storage')?.forEach(cb => cb({ key })),
  };
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
  vi.unstubAllGlobals();
});

describe('additive storage keys and defaults', () => {
  it('uses exactly the two new additive keys and the custom event name', () => {
    expect(DATA_MODE_KEY).toBe('lims:ui:dataMode');
    expect(APPROVED_USER_KEY).toBe('lims:ui:approvedUser');
    expect(DATA_MODE_EVENT).toBe('lims:datamode');
  });

  it('defaults to public trim everywhere when no key is stored (m0157)', () => {
    expect(IS_STATIC).toBe(false); // test env has no NEXT_PUBLIC_STATIC=1
    expect(defaultDataMode()).toBe('trim');
    expect(getDataMode()).toBe('trim'); // no window at all
  });
});

describe('set/get data mode (additive)', () => {
  it('persists the mode under the additive key and notifies listeners (custom event)', () => {
    const mock = installWindowMock();
    let calls = 0;
    const off = onDataModeChange(() => { calls += 1; });
    setDataMode('trim');
    expect(mock.store.get(DATA_MODE_KEY)).toBe('trim');
    expect(getDataMode()).toBe('trim');
    expect(calls).toBe(1);
    setDataMode('full');
    expect(getDataMode()).toBe('full');
    expect(calls).toBe(2);
    off();
    setDataMode('trim');
    expect(calls).toBe(2); // unsubscribed
  });

  it('syncs from other tabs via the storage event and ignores unrelated keys', () => {
    const mock = installWindowMock();
    let calls = 0;
    onDataModeChange(() => { calls += 1; });
    mock.fireStorage('theme');
    expect(calls).toBe(0);
    mock.fireStorage(DATA_MODE_KEY);
    expect(calls).toBe(1);
    mock.fireStorage(APPROVED_USER_KEY);
    expect(calls).toBe(2);
  });

  it('falls back to the default for missing or invalid stored values', () => {
    const mock = installWindowMock();
    mock.store.set(DATA_MODE_KEY, 'bogus');
    expect(getDataMode()).toBe('trim');
  });

  it('stores and clears the approved user under the additive key', () => {
    const mock = installWindowMock();
    expect(getApprovedUser()).toBeNull();
    setApprovedUser('alice');
    expect(mock.store.get(APPROVED_USER_KEY)).toBe('alice');
    expect(getApprovedUser()).toBe('alice');
    setApprovedUser(null);
    expect(getApprovedUser()).toBeNull();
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

  it('rejects unknown or empty names without revealing the list', () => {
    expect(validateApproval('mallory', ['alice'])).toEqual({ ok: false });
    expect(validateApproval('', ['alice'])).toEqual({ ok: false });
    expect(validateApproval('   ', ['alice'])).toEqual({ ok: false });
    expect(validateApproval('alice', [])).toEqual({ ok: false });
  });
});

describe('mapViewerApiUrl', () => {
  const base = BASE_PATH; // '' in the test env

  it('returns every URL unchanged in full mode', () => {
    expect(mapViewerApiUrl('/api/mutations?experiment=TFMN1', 'full')).toBe('/api/mutations?experiment=TFMN1');
    expect(mapViewerApiUrl('/api/health', 'full')).toBe('/api/health');
    expect(mapViewerApiUrl('/data/mutations__all.json', 'full')).toBe('/data/mutations__all.json');
  });

  it('maps the viewer payload routes to their prebaked public/data JSON in trim mode', () => {
    expect(mapViewerApiUrl('/api/mutations', 'trim')).toBe(`${base}/data/mutations__all.json`);
    expect(mapViewerApiUrl('/api/mutations?experiment=TFMN1&registry=R1', 'trim'))
      .toBe(`${base}/data/mutations__all.json?experiment=TFMN1&registry=R1`);
    expect(mapViewerApiUrl('/api/growth-series?experiment=X', 'trim')).toBe(`${base}/data/growth-series__all.json?experiment=X`);
    expect(mapViewerApiUrl('/api/mutations-stats', 'trim')).toBe(`${base}/data/mutations-stats.json`);
    expect(mapViewerApiUrl('/api/barcode-counts', 'trim')).toBe(`${base}/data/barcode-counts.json`);
    expect(mapViewerApiUrl('/api/library-variants', 'trim')).toBe(`${base}/data/library-variants.json`);
    expect(mapViewerApiUrl('/api/dgoa-alleles', 'trim')).toBe(`${base}/data/dgoa-alleles.json`);
    expect(mapViewerApiUrl('/api/plate-design/factors', 'trim')).toBe(`${base}/data/plate-design-factors.json`);
  });

  it('leaves server-only and non-viewer routes unchanged in trim mode', () => {
    for (const u of [
      '/api/tables?withCounts=1',
      '/api/data/Mutations',
      '/api/distinct/Mutations',
      '/api/export/Mutations',
      '/api/health',
      '/api/mirror-info',
      '/api/config',
      '/data/mutations__all.json',
      'https://example.com/api/mutations',
    ]) {
      expect(mapViewerApiUrl(u, 'trim')).toBe(u);
    }
  });
});

describe('fetchDataMode', () => {
  it('passes viewer URLs straight to /api in full mode', async () => {
    installWindowMock();
    setDataMode('full'); // explicit: the default is trim (public) since m0157
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await fetchDataMode('/api/mutations?experiment=TFMN1');
    expect(fetchMock).toHaveBeenCalledWith('/api/mutations?experiment=TFMN1', undefined);
  });

  it('rewrites to the prebaked JSON in trim mode and applies the experiment filter client-side', async () => {
    installWindowMock();
    setDataMode('trim');
    const payload = {
      samples: [
        { id: 'a', experiment: 'TFMN1' },
        { id: 'b', experiment: 'OTHER' },
      ],
      mutations: [
        { id: 'm1', values: { a: 1, b: 2 }, providedIn: ['a', 'b'] },
        { id: 'm2', values: { b: 3 } },
      ],
      experiments: ['TFMN1', 'OTHER'],
    };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const res = await fetchDataMode('/api/mutations?experiment=TFMN1');
    const calledUrl = fetchMock.mock.calls[0][0] as string;
    expect(calledUrl.startsWith('/data/mutations__all.json')).toBe(true);
    expect(res.ok).toBe(true);
    const body = await res.json();
    expect(body.samples.map((s: { id: string }) => s.id)).toEqual(['a']);
    expect(body.mutations).toEqual([{ id: 'm1', values: { a: 1 }, providedIn: ['a'] }]);
    expect(body.experiments).toEqual(['TFMN1']);
  });

  it('leaves non-viewer routes on /api even in trim mode', async () => {
    installWindowMock();
    setDataMode('trim');
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await fetchDataMode('/api/health');
    expect(fetchMock).toHaveBeenCalledWith('/api/health', undefined);
  });
});
