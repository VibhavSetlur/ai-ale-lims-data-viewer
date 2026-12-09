/**
 * dataProfile.ts — request-scoped selection of the LIMS database profile.
 *
 * The dynamic server can open two disjoint databases:
 *  - `full`   — the private LIMS mirror (SQLITE_PATH, default data/full/lims_indexed.db)
 *  - `public` — the trimmed publication snapshot (SQLITE_PATH_PUBLIC, default
 *               data/public/lims_TFMN1_indexed.db)
 *
 * Public is the default everywhere: a request must explicitly ask for
 * `?profile=full` AND pass server-side authorization before the full database
 * is selected. Missing or malformed values are public. The choice is carried
 * in AsyncLocalStorage so every db.ts helper (and the payload cache) sees the
 * same database for the whole request without threading a parameter through
 * dozens of call sites.
 *
 * A missing public database is an error rather than a silent full-database
 * fallback.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export type DataProfile = 'full' | 'public';

const profileStore = new AsyncLocalStorage<DataProfile>();

/** Current request profile; unscoped/background work defaults to public. */
export function currentDataProfile(): DataProfile {
  return profileStore.getStore() ?? 'public';
}

export function runWithDataProfile<T>(profile: DataProfile, fn: () => T): T {
  return profileStore.run(profile, fn);
}

export function profileFromRequest(req: { nextUrl?: URL; url: string }): DataProfile {
  try {
    const url = req.nextUrl ?? new URL(req.url);
    return url.searchParams.get('profile') === 'full' ? 'full' : 'public';
  } catch {
    return 'public';
  }
}

/** Read the profile query parameter without a NextRequest instance (tests). */
export function profileFromUrl(url: string): DataProfile {
  try {
    return new URL(url, 'http://localhost').searchParams.get('profile') === 'full' ? 'full' : 'public';
  } catch {
    return 'public';
  }
}