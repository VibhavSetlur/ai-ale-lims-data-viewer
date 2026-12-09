import { NextResponse, type NextRequest } from 'next/server';
import { profileFromRequest, runWithDataProfile } from '@/lib/dataProfile';
import { authorizeFullRequest } from '@/lib/server/requestAuth';

/**
 * Run a route handler inside the requested data profile.
 *
 * Public is the default and runs immediately without auth2 calls. Full is
 * authorized before the handler (and therefore before any DB or payload-cache
 * access), then runs inside the full AsyncLocalStorage context.
 */
export async function withRequestProfile<T>(
  req: NextRequest,
  fn: () => T | Promise<T>,
): Promise<T | NextResponse> {
  const profile = profileFromRequest(req);
  if (profile === 'public') {
    return runWithDataProfile('public', fn);
  }

  const auth = await authorizeFullRequest(req);
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error },
      {
        status: auth.status,
        headers: { 'Cache-Control': 'no-store' },
      },
    );
  }
  return runWithDataProfile('full', fn);
}