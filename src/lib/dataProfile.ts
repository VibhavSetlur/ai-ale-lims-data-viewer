/**
 * dataProfile.ts — request-scoped selection of the LIMS database profile.
 *
 * The dynamic server can open two disjoint databases:
 *  - `full`   — the private LIMS mirror (SQLITE_PATH, default data/lims_indexed.db)
 *  - `public` — the trimmed publication snapshot (SQLITE_PATH_PUBLIC, default
 *               data/lims_TFMN1_indexed.db)
 *
 * A request selects the profile with `?profile=public`; everything else uses
 * the full database. The choice is carried in AsyncLocalStorage so every
 * db.ts helper (and the payload cache) sees the same database for the whole
 * request without threading a parameter through dozens of call sites.
 *
 * This is deliberately fail-closed: an unspecified profile is FULL, and a
 * missing public database is an error rather than a silent full-database
 * fallback.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export type DataProfile = 'full' | 'public';

const profileStore = new AsyncLocalStorage<DataProfile>();

export function currentDataProfile(): DataProfile {
  return profileStore.getStore() ?? 'full';
}

export function runWithDataProfile<T>(profile: DataProfile, fn: () => T): T {
  return profileStore.run(profile, fn);
}

export function profileFromRequest(req: { nextUrl?: URL; url: string }): DataProfile {
  const url = req.nextUrl ?? new URL(req.url);
  return url.searchParams.get('profile') === 'public' ? 'public' : 'full';
}

/** Read the profile query parameter without a NextRequest instance (tests). */
export function profileFromUrl(url: string): DataProfile {
  try {
    return new URL(url, 'http://localhost').searchParams.get('profile') === 'public' ? 'public' : 'full';
  } catch {
    return 'full';
  }
}
