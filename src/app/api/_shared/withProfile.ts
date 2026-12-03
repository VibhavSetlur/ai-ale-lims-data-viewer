import type { NextRequest } from 'next/server';
import { profileFromRequest, runWithDataProfile } from '@/lib/dataProfile';

/**
 * Run a route handler inside the data-profile selected by `?profile=public`.
 * Every db.ts helper (and the payload cache) then sees the matching database
 * for the whole request. Unspecified or malformed values fall back to full.
 */
export function withRequestProfile<T>(req: NextRequest, fn: () => T): T {
  return runWithDataProfile(profileFromRequest(req), fn);
}
