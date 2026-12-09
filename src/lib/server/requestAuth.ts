/**
 * Server-side request authorization.
 *
 * Public requests never reach auth2. Full requests must present one of:
 *  - the build/ops internal token (header only, env-gated), or
 *  - a valid env-gated developer session, or
 *  - a KBase-verified approved identity.
 *
 * Authorization always completes before a full DB/cache handler is invoked.
 */
import { createHash, timingSafeEqual } from 'crypto';
import type { NextRequest } from 'next/server';
import type { ViewerSession } from '../viewerSession';
import { getDevSessionFromRequest } from './devSession';
import { resolveKbaseIdentity } from './kbaseAuth';

export const INTERNAL_FULL_HEADER = 'x-aiale-internal-token';

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/** Constant-time internal-token check. Unset env means internal access is off. */
export function internalTokenMatches(candidate: string | null | undefined): boolean {
  const configured = process.env.AIALE_INTERNAL_FULL_TOKEN;
  if (!configured || typeof candidate !== 'string' || candidate.length === 0) return false;
  return timingSafeEqual(sha256(candidate), sha256(configured));
}

export interface ViewerSessionOptions {
  /** /api/auth/session bypasses the positive cache to observe revocation. */
  bypassKbaseCache?: boolean;
  fetchImpl?: typeof fetch;
}

/** Resolve the browser-visible session (internal build/ops token is not a session). */
export async function resolveViewerSession(
  request: { headers: { get(name: string): string | null } },
  options: ViewerSessionOptions = {},
): Promise<ViewerSession> {
  const dev = getDevSessionFromRequest(request);
  if (dev) return { status: 'approved', user: 'dev', actor: 'dev' };

  const identity = await resolveKbaseIdentity(request.headers.get('cookie'), {
    bypassCache: options.bypassKbaseCache,
    fetchImpl: options.fetchImpl,
  });
  if (identity.status === 'anonymous') return { status: 'anonymous' };
  if (identity.status === 'unavailable') return { status: 'unavailable' };
  if (!identity.approved) {
    return { status: 'authenticated-unapproved', user: identity.user };
  }
  return { status: 'approved', user: identity.user, actor: 'kbase' };
}

export type FullAuthorization =
  | { ok: true; actor: 'internal' | 'kbase' | 'dev'; user?: string }
  | { ok: false; status: 403 | 503; error: string };

/** Authorize a full-data request before any DB or payload-cache access. */
export async function authorizeFullRequest(
  request: { headers: { get(name: string): string | null } },
  options: { fetchImpl?: typeof fetch } = {},
): Promise<FullAuthorization> {
  // Development-only: the viewer's five-click data switch must be able to
  // reach the full profile without a sign-in. Production still requires an
  // approved session or the internal token.
  if (process.env.NODE_ENV === 'development') {
    return { ok: true, actor: 'dev', user: 'dev' };
  }

  if (internalTokenMatches(request.headers.get(INTERNAL_FULL_HEADER))) {
    return { ok: true, actor: 'internal' };
  }

  const dev = getDevSessionFromRequest(request);
  if (dev) return { ok: true, actor: 'dev', user: 'dev' };

  const identity = await resolveKbaseIdentity(request.headers.get('cookie'), {
    fetchImpl: options.fetchImpl,
  });
  if (identity.status === 'unavailable') {
    return {
      ok: false,
      status: 503,
      error: 'Authorization is temporarily unavailable; public data remains available.',
    };
  }
  if (identity.status === 'anonymous' || !identity.approved) {
    return {
      ok: false,
      status: 403,
      error: 'Full data access requires an approved KBase session.',
    };
  }
  return { ok: true, actor: 'kbase', user: identity.user };
}

function firstHeaderValue(value: string | null): string | null {
  if (!value) return null;
  const first = value.split(',')[0]?.trim();
  return first || null;
}

/**
 * Same-origin guard for state-changing requests. Requires an Origin (or
 * Referer) whose host matches the externally visible Host. Forwarded headers
 * are honored for the Gen2 path-routed ingress.
 */
export function isSameOrigin(request: NextRequest): boolean {
  const source = request.headers.get('origin')
    ?? (() => {
      const referer = request.headers.get('referer');
      if (!referer) return null;
      try {
        return new URL(referer).origin;
      } catch {
        return null;
      }
    })();
  if (!source || source === 'null') return false;

  let sourceUrl: URL;
  try {
    sourceUrl = new URL(source);
  } catch {
    return false;
  }

  const expectedHost = firstHeaderValue(request.headers.get('x-forwarded-host'))
    ?? firstHeaderValue(request.headers.get('host'))
    ?? request.nextUrl.host;
  if (!expectedHost || sourceUrl.host.toLowerCase() !== expectedHost.toLowerCase()) return false;

  const forwardedProto = firstHeaderValue(request.headers.get('x-forwarded-proto'));
  const expectedProtocol = forwardedProto
    ? `${forwardedProto.toLowerCase()}:`
    : request.nextUrl.protocol;
  if (sourceUrl.protocol !== expectedProtocol) return false;
  return true;
}