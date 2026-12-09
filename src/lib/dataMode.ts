/**
 * dataMode.ts — client-side projection of the server-authorized viewer session.
 *
 * Two data modes:
 *  - 'trim' (default) — the public view. On a dynamic server every /api request
 *    carries `?profile=public`, so the server reads the trimmed public database
 *    (SQLITE_PATH_PUBLIC). In a static build the prebaked public snapshot is
 *    served through dataSource.
 *  - 'full' — the private full LIMS mirror through the default /api routes
 *    when the server reports an approved viewer session. Static builds also
 *    ship the full snapshot and honor the header's five-click switch; there is
 *    no server session there, only the baked public/full snapshots.
 *
 * There is no manual username/password mode and no localStorage persistence.
 * The server owns KBase identity, approval, and full-data authorization; this
 * module only mirrors the session returned by /api/auth/session.
 *
 * The profile is also a server contract: every route wraps its handler in
 * withRequestProfile(), which reads `?profile=public` and selects the matching
 * SQLite file for the whole request.
 */
import { fetchData, IS_STATIC, BASE_PATH, setStaticDataMode } from './dataSource';
import type { ViewerSession } from './viewerSession';

export type DataMode = 'trim' | 'full';

export const DATA_MODE_EVENT = 'lims:datamode';
export const AUTH_ERROR_EVENT = 'lims:autherror';

export interface AuthErrorDetail {
  status: number;
}

// Module memory only. A reload starts public and re-resolves the server session.
let currentMode: DataMode = 'trim';
let currentApprovedUser: string | null = null;

/** Default mode on every fresh load: public (trim). */
export function defaultDataMode(): DataMode {
  return 'trim';
}

export function getDataMode(): DataMode {
  return currentMode;
}

/** Approved user for this page session only; null for every non-approved state. */
export function getApprovedUser(): string | null {
  return currentApprovedUser;
}

function dispatchModeEvent(): void {
  if (typeof window === 'undefined') return;
  const ev = typeof CustomEvent === 'function'
    ? new CustomEvent(DATA_MODE_EVENT, { detail: currentMode })
    : new Event(DATA_MODE_EVENT);
  window.dispatchEvent(ev);
}

function dispatchAuthError(status: number): void {
  if (typeof window === 'undefined') return;
  const detail: AuthErrorDetail = { status };
  const ev = typeof CustomEvent === 'function'
    ? new CustomEvent(AUTH_ERROR_EVENT, { detail })
    : new Event(AUTH_ERROR_EVENT);
  window.dispatchEvent(ev);
}

export interface ApplyViewerSessionOptions {
  /**
   * Activate full mode for an approved session. Defaults to true. Pass false
   * to record the approval while keeping the public projection.
   */
  activateFull?: boolean;
  /**
   * Development-only: activate full even without an approved session. The
   * server's development bypass must allow the request.
   */
  forceFull?: boolean;
}

/**
 * Apply the resolved viewer session to local mode. Approved sessions
 * enter full mode by default; pass `activateFull: false` to keep the public
 * projection while still recording the approved user. `forceFull` is the
 * development/static escape hatch used by the header's five-click switch.
 *
 * In static builds there is no server session: `IS_STATIC` builds also ship
 * the full snapshot, and `forceFull` is honored so the five-click badge can
 * flip between the baked public and full snapshots. Every other state is
 * public. A single change event fires only when the mode or approved user
 * changes.
 */
export function applyViewerSession(
  session: ViewerSession,
  options: ApplyViewerSessionOptions = {},
): void {
  const approved = !IS_STATIC && session.status === 'approved';
  const activateFull = IS_STATIC
    ? options.forceFull === true
    : (options.forceFull === true || (approved && options.activateFull !== false));
  const nextMode: DataMode = activateFull ? 'full' : 'trim';
  const nextUser = approved ? session.user : null;
  if (currentMode === nextMode && currentApprovedUser === nextUser) {
    if (IS_STATIC) setStaticDataMode(nextMode);
    return;
  }
  currentMode = nextMode;
  currentApprovedUser = nextUser;
  if (IS_STATIC) setStaticDataMode(nextMode);
  dispatchModeEvent();
}

/** Subscribe to mode/approval changes from this page. Returns an unsubscribe fn. */
export function onDataModeChange(cb: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(DATA_MODE_EVENT, cb);
  return () => window.removeEventListener(DATA_MODE_EVENT, cb);
}

/**
 * Add/replace `profile` on a same-origin /api URL, preserving any other query
 * parameters. Absolute URLs and non-API paths are returned unchanged.
 */
export function withProfileParam(url: string, profile: 'public' | 'full' = 'public'): string {
  let u = url;
  if (BASE_PATH && u.startsWith(BASE_PATH)) u = u.slice(BASE_PATH.length);
  if (!u.startsWith('/api/')) return url;
  const hashIndex = u.indexOf('#');
  const hash = hashIndex >= 0 ? u.slice(hashIndex) : '';
  const withoutHash = hashIndex >= 0 ? u.slice(0, hashIndex) : u;
  const [path, query = ''] = withoutHash.split('?');
  const params = new URLSearchParams(query);
  params.set('profile', profile);
  const qs = params.toString();
  return `${path}${qs ? `?${qs}` : ''}${hash}`;
}

/**
 * API URL for the active mode. Static builds already serve prebaked artifacts
 * via dataSource, so the URL is left alone there. Dynamic builds always make
 * the profile explicit: full requests are authorized server-side, and public
 * requests select the trimmed database.
 */
export function mapViewerApiUrl(url: string, mode: DataMode = getDataMode()): string {
  if (IS_STATIC) return url;
  return withProfileParam(url, mode === 'full' ? 'full' : 'public');
}

/**
 * Drop-in wrapper around dataSource.fetchData. A full request that is rejected
 * (403) or cannot be authorized during an auth outage (503) emits an
 * AUTH_ERROR_EVENT so the shell can clear full state and revalidate.
 */
export async function fetchDataMode(url: string, init?: RequestInit): Promise<Response> {
  if (IS_STATIC) return fetchData(url, init);
  const mode = getDataMode();
  const response = await fetchData(mapViewerApiUrl(url, mode), init);
  if (mode === 'full' && (response.status === 403 || response.status === 503)) {
    dispatchAuthError(response.status);
  }
  return response;
}
