import { NextResponse, type NextRequest } from 'next/server';
import { resolveViewerSession } from '@/lib/server/requestAuth';

export const dynamic = 'force-dynamic';

/**
 * Same-origin session discovery. Never returns the KBase token, approved list,
 * email, or raw auth2 payload. Always bypasses shared/browser caches.
 */
export async function GET(request: NextRequest) {
  const session = await resolveViewerSession(request, { bypassKbaseCache: true });
  return NextResponse.json(session, {
    headers: {
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
    },
  });
}