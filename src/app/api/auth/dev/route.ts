import { NextResponse, type NextRequest } from 'next/server';
import { isSameOrigin } from '@/lib/server/requestAuth';
import {
  DEV_SESSION_COOKIE,
  devCookieOptions,
  devSessionIdFromCookieHeader,
  getDevAuthThrottle,
  isDevAccessEnabled,
  mintDevSession,
  recordDevAuthFailure,
  resetDevAuthThrottle,
  revokeDevSession,
  verifyDevAccessToken,
} from '@/lib/server/devSession';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
  Pragma: 'no-cache',
} as const;

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return NextResponse.json(body, {
    status,
    headers: { ...NO_STORE_HEADERS, ...headers },
  });
}

function notFound() {
  return json({ error: 'Not found' }, 404);
}

function crossSite() {
  return json({ error: 'Cross-site request rejected' }, 403);
}

function throttled(retryAfterSeconds: number) {
  return json(
    { error: 'Too many failed developer sign-in attempts.' },
    429,
    { 'Retry-After': String(Math.max(1, retryAfterSeconds)) },
  );
}

/** Developer access is a hidden, env-gated local/single-replica mechanism. */
function devAccessAvailable(): boolean {
  return isDevAccessEnabled();
}

export async function POST(request: NextRequest) {
  if (!devAccessAvailable()) return notFound();
  if (!isSameOrigin(request)) return crossSite();

  const throttle = getDevAuthThrottle();
  if (throttle.throttled) return throttled(throttle.retryAfterSeconds);

  let token: string | null = null;
  try {
    const body = await request.json();
    if (body && typeof body === 'object' && typeof (body as { token?: unknown }).token === 'string') {
      token = (body as { token: string }).token;
    }
  } catch {
    token = null;
  }

  if (!verifyDevAccessToken(token)) {
    const afterFailure = recordDevAuthFailure();
    if (afterFailure.throttled) return throttled(afterFailure.retryAfterSeconds);
    return json({ error: 'Invalid developer token' }, 401);
  }

  resetDevAuthThrottle();
  const minted = mintDevSession();
  if (!minted) return notFound();

  const response = json({ ok: true });
  response.cookies.set({
    name: DEV_SESSION_COOKIE,
    value: minted.id,
    ...devCookieOptions(),
  });
  return response;
}

export async function DELETE(request: NextRequest) {
  if (!devAccessAvailable()) return notFound();
  if (!isSameOrigin(request)) return crossSite();

  revokeDevSession(devSessionIdFromCookieHeader(request.headers.get('cookie')));
  resetDevAuthThrottle();

  const response = json({ ok: true });
  response.cookies.set({
    name: DEV_SESSION_COOKIE,
    value: '',
    ...devCookieOptions(),
    maxAge: 0,
  });
  return response;
}

function methodNotAllowed() {
  return json(
    { error: 'Method not allowed' },
    405,
    { Allow: 'POST, DELETE' },
  );
}

export const GET = methodNotAllowed;
export const PUT = methodNotAllowed;
export const PATCH = methodNotAllowed;
export const HEAD = methodNotAllowed;
export const OPTIONS = methodNotAllowed;