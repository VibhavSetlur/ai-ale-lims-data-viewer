/**
 * dataMode.ts — the client-side Public/Full view switch.
 *
 * Two data modes:
 *  - 'trim' (default) — the public view. On a dynamic server every /api request
 *    carries `?profile=public`, so the server reads the trimmed public database
 *    (SQLITE_PATH_PUBLIC). In a static build the prebaked public snapshot is
 *    served through dataSource.
 *  - 'full' — the private full LIMS mirror through the default /api routes.
 *    Selecting it requires an approved username (or the `dev` bypass).
 *
 * A fresh page load always starts in public mode with no approval. Mode and
 * approval live in module memory only: reloading the page (or opening a new
 * tab) drops back to public and asks for the password again. We deliberately do
 * not persist either value in localStorage.
 *
 * The profile is also a server contract: every route wraps its handler in
 * withRequestProfile(), which reads `?profile=public` and selects the matching
 * SQLite file for the whole request.
 */
import { fetchData, IS_STATIC, BASE_PATH } from './dataSource';

export type DataMode = 'trim' | 'full';

export const DATA_MODE_EVENT = 'lims:datamode';

// Module memory, intentionally not localStorage: a reload starts public again.
let currentMode: DataMode = 'trim';
let currentApprovedUser: string | null = null;

/** Default mode on every fresh load: public (trim). */
export function defaultDataMode(): DataMode {
  return 'trim';
}

export function getDataMode(): DataMode {
  return currentMode;
}

/**
 * Switch mode. Full mode is refused unless an approved user is present (the
 * `dev` bypass satisfies validateApproval). Static builds have no private
 * server, so they stay on the public snapshot.
 */
function dispatchModeEvent(): void {
  if (typeof window === 'undefined') return;
  const ev = typeof CustomEvent === 'function'
    ? new CustomEvent(DATA_MODE_EVENT, { detail: currentMode })
    : new Event(DATA_MODE_EVENT);
  window.dispatchEvent(ev);
}

export function setDataMode(mode: DataMode): void {
  if (mode === 'full' && (IS_STATIC || !currentApprovedUser)) return;
  currentMode = mode;
  dispatchModeEvent();
}

/** Approved user for this page session only; null after every fresh load. */
export function getApprovedUser(): string | null {
  return currentApprovedUser;
}

export function setApprovedUser(name: string | null): void {
  currentApprovedUser = name ? name : null;
  dispatchModeEvent();
}

/**
 * Approve a user and enter full mode in one transition. The unlock dialog uses
 * this so listeners see one change: setting approval while still in public mode
 * would otherwise trigger a wasted public refetch before the full one.
 */
export function unlockFullView(name: string): boolean {
  const trimmed = name.trim();
  if (IS_STATIC || !trimmed) return false;
  currentApprovedUser = trimmed;
  currentMode = 'full';
  dispatchModeEvent();
  return true;
}

/** Subscribe to mode/approval changes from this page. Returns an unsubscribe fn. */
export function onDataModeChange(cb: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(DATA_MODE_EVENT, cb);
  return () => window.removeEventListener(DATA_MODE_EVENT, cb);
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
 * Add `profile=public` to a same-origin /api URL, preserving any existing
 * query parameters. Absolute URLs and non-API paths are returned unchanged.
 */
export function withProfileParam(url: string, profile: 'public' = 'public'): string {
  let u = url;
  if (BASE_PATH && u.startsWith(BASE_PATH)) u = u.slice(BASE_PATH.length);
  if (!u.startsWith('/api/')) return url;
  const hashIndex = u.indexOf('#');
  const hash = hashIndex >= 0 ? u.slice(hashIndex) : '';
  const withoutHash = hashIndex >= 0 ? u.slice(0, hashIndex) : u;
  const [path, query = ''] = withoutHash.split('?');
  const params = new URLSearchParams(query);
  if (!params.has('profile')) params.set('profile', profile);
  const qs = params.toString();
  return `${path}${qs ? `?${qs}` : ''}${hash}`;
}

/**
 * Public-mode API URL. Static builds already serve prebaked artifacts via
 * dataSource, so the URL is left alone there; dynamic builds add the profile
 * parameter that selects the public SQLite database server-side.
 */
export function mapViewerApiUrl(url: string, mode: DataMode = getDataMode()): string {
  if (mode !== 'trim') return url;
  if (IS_STATIC) return url;
  return withProfileParam(url, 'public');
}

/**
 * Drop-in wrapper around dataSource.fetchData. In static builds both modes serve
 * the prebaked public snapshot. On a dynamic server public mode tags every /api
 * request with `profile=public`; filtering and scoping happen in SQL, not in the
 * browser.
 */
export async function fetchDataMode(url: string, init?: RequestInit): Promise<Response> {
  if (IS_STATIC) return fetchData(url, init);
  return fetchData(mapViewerApiUrl(url, getDataMode()), init);
}
