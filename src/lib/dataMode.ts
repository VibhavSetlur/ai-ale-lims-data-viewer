/**
 * dataMode.ts — manual "Full view" workaround (user m0139; temporary until
 * KBase token auth lands per E33; design in workspace evidence E34).
 *
 * Two client-side data modes:
 *  - 'full' — the live LIMS mirror via the /api/* routes (the viewer's original
 *    behavior; unchanged in every respect).
 *  - 'trim' — the prebaked public snapshot under <BASE_PATH>/data/*.json, i.e.
 *    the exact artifacts the static modelseed.org build serves. In a static
 *    (IS_STATIC) build both modes serve that same prebaked data and the mode is
 *    display-only — there is no live server to split.
 *
 * Persistence is ADDITIVE only: two new localStorage keys (lims:ui:dataMode,
 * lims:ui:approvedUser). No pre-existing lims:* key is read differently or
 * rewritten. Cross-tab sync rides the native 'storage' event plus a same-tab
 * custom 'lims:datamode' event.
 *
 * Default (m0157): always 'trim' (public view) when no key is stored — the
 * viewer opens on the public view everywhere until the user approves Full view
 * once; that choice then persists per browser via the additive keys below.
 */
import { fetchData, IS_STATIC, BASE_PATH } from './dataSource';

export type DataMode = 'trim' | 'full';

export const DATA_MODE_KEY = 'lims:ui:dataMode';
export const APPROVED_USER_KEY = 'lims:ui:approvedUser';
export const DATA_MODE_EVENT = 'lims:datamode';

/** Default mode when no key is stored: always 'trim' — public view until Full view is approved (m0157). */
export function defaultDataMode(): DataMode {
  return 'trim';
}

export function getDataMode(): DataMode {
  if (typeof window === 'undefined') return defaultDataMode();
  try {
    const v = window.localStorage.getItem(DATA_MODE_KEY);
    if (v === 'full' || v === 'trim') return v;
  } catch {}
  return defaultDataMode();
}

export function setDataMode(mode: DataMode): void {
  if (typeof window === 'undefined') return;
  try { window.localStorage.setItem(DATA_MODE_KEY, mode); } catch {}
  const ev = typeof CustomEvent === 'function'
    ? new CustomEvent(DATA_MODE_EVENT, { detail: mode })
    : new Event(DATA_MODE_EVENT);
  window.dispatchEvent(ev);
}

export function getApprovedUser(): string | null {
  if (typeof window === 'undefined') return null;
  try { return window.localStorage.getItem(APPROVED_USER_KEY); } catch { return null; }
}

export function setApprovedUser(name: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (name) window.localStorage.setItem(APPROVED_USER_KEY, name);
    else window.localStorage.removeItem(APPROVED_USER_KEY);
  } catch {}
}

/** Subscribe to mode/approval changes from this tab (custom event) and other tabs ('storage'). Returns an unsubscribe fn. */
export function onDataModeChange(cb: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onStorage = (e: StorageEvent) => {
    if (e.key === DATA_MODE_KEY || e.key === APPROVED_USER_KEY || e.key === null) cb();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(DATA_MODE_EVENT, cb);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(DATA_MODE_EVENT, cb);
  };
}

export type ApprovalResult = { ok: true; as: string } | { ok: false };

/**
 * Pure approval check against the private, user-editable approved list
 * (src/config/approvedUsers.json). Special dev bypass: "dev" in any case.
 * The only failure signal is { ok: false } — the list is never revealed.
 */
export function validateApproval(name: string, users: readonly string[]): ApprovalResult {
  const trimmed = name.trim();
  if (trimmed.toLowerCase() === 'dev') return { ok: true, as: 'dev' };
  const needle = trimmed.toLowerCase();
  if (!needle) return { ok: false };
  const hit = users.some(u => typeof u === 'string' && u.trim().toLowerCase() === needle);
  return hit ? { ok: true, as: trimmed } : { ok: false };
}

/**
 * Viewer payload routes that have a prebaked public/data equivalent — the same
 * api pathPart -> baked key table src/lib/dataSource.ts uses in static mode
 * (dataSource.ts is frozen, so the table is replicated here read-only).
 * /api/tables, /api/data/*, /api/distinct/*, /api/export/*, /api/health,
 * /api/mirror-info (and anything else) have no prebaked viewer payload and are
 * returned unchanged in both modes.
 */
const VIEWER_API_TO_BAKED_KEY: Record<string, string> = {
  mutations: 'mutations__all',
  'growth-series': 'growth-series__all',
  'mutations-stats': 'mutations-stats',
  'barcode-counts': 'barcode-counts',
  'library-variants': 'library-variants',
  'dgoa-alleles': 'dgoa-alleles',
  'plate-design/factors': 'plate-design-factors',
};

function viewerKeyFor(url: string): string | null {
  let u = url;
  if (BASE_PATH && u.startsWith(BASE_PATH)) u = u.slice(BASE_PATH.length);
  if (!u.startsWith('/api/')) return null;
  const pathPart = u.replace(/^\/api\//, '').split('?')[0];
  return VIEWER_API_TO_BAKED_KEY[pathPart] ?? null;
}

/**
 * In trim mode, map viewer payload routes to their prebaked public/data JSON
 * (prefixed with BASE_PATH), keeping any query string. In full mode — and for
 * every non-viewer route — return the URL unchanged.
 */
export function mapViewerApiUrl(url: string, mode: DataMode = getDataMode()): string {
  if (mode !== 'trim') return url;
  const key = viewerKeyFor(url);
  if (!key) return url;
  const query = url.includes('?') ? `?${url.split('?').slice(1).join('?')}` : '';
  return `${BASE_PATH}/data/${key}.json${query}`;
}

/**
 * Drop-in wrapper around dataSource.fetchData that applies mapViewerApiUrl.
 * In a static build both modes already serve the prebaked data, so the URL is
 * left alone. In trim mode on a dynamic server the prebaked __all artifacts are
 * global, so an experiment query is applied client-side exactly like
 * dataSource's static branch does (keeps the trim view identical to the
 * deployed public snapshot).
 */
export async function fetchDataMode(url: string, init?: RequestInit): Promise<Response> {
  if (IS_STATIC) return fetchData(url, init);
  const mode = getDataMode();
  const key = mode === 'trim' ? viewerKeyFor(url) : null;
  if (!key) return fetchData(url, init);
  const res = await fetchData(mapViewerApiUrl(url, mode), init);
  if (!res.ok || (key !== 'mutations__all' && key !== 'growth-series__all')) return res;
  const query = new URLSearchParams(url.split('?')[1] || '');
  const experiment = query.get('experiment');
  if (!experiment) return res;
  const payload = await res.json();
  if (key === 'mutations__all') {
    payload.samples = (payload.samples || []).filter((row: { experiment?: string }) => row.experiment === experiment);
    const sampleIds = new Set(payload.samples.map((row: { id: string }) => row.id));
    payload.mutations = (payload.mutations || []).map((row: { values?: Record<string, number>; providedIn?: string[] }) => ({
      ...row,
      values: Object.fromEntries(Object.entries(row.values || {}).filter(([id]) => sampleIds.has(id))),
      providedIn: row.providedIn?.filter(id => sampleIds.has(id)),
    })).filter((row: { values?: Record<string, number> }) => Object.keys(row.values || {}).length > 0);
    payload.experiments = [experiment];
  } else {
    payload.lineages = (payload.lineages || []).filter((row: { experiment?: string }) => row.experiment === experiment);
  }
  return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
}
