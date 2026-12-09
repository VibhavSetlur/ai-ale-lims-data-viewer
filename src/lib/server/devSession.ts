/**
 * Server-only, env-gated developer session primitives.
 *
 * Developer access requires BOTH AIALE_DEV_ACCESS_ENABLED=1 and a non-empty
 * AIALE_DEV_ACCESS_TOKEN. The token is compared in constant time and is never
 * logged. Successful authentication mints a random 15-minute session; only its
 * SHA-256 hash is kept in a bounded in-memory map. This is intentionally a
 * single-process local/dev mechanism, not a multi-replica auth system.
 */
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import type { NextRequest } from 'next/server';
import { parseCookieHeader } from './kbaseAuth';

export const DEV_SESSION_COOKIE = 'aiale_dev_session';
export const DEV_SESSION_TTL_MS = 15 * 60 * 1000;
export const DEV_SESSION_MAX_ENTRIES = 128;

/** Fixed-window failure throttle: bounded attempts, reset on success. */
export const DEV_AUTH_MAX_FAILURES = 5;
export const DEV_AUTH_WINDOW_MS = 60 * 1000;

interface DevSessionEntry {
  expiresAt: number;
}

const sessions = new Map<string, DevSessionEntry>();

interface DevAuthFailureWindow {
  startedAt: number;
  count: number;
}

const authFailures: DevAuthFailureWindow = { startedAt: 0, count: 0 };

export interface DevAuthThrottle {
  throttled: boolean;
  retryAfterSeconds: number;
}

function currentThrottle(now: number): DevAuthThrottle {
  if (authFailures.startedAt === 0 || now - authFailures.startedAt >= DEV_AUTH_WINDOW_MS) {
    authFailures.startedAt = now;
    authFailures.count = 0;
  }
  const remainingMs = Math.max(0, DEV_AUTH_WINDOW_MS - (now - authFailures.startedAt));
  return {
    throttled: authFailures.count >= DEV_AUTH_MAX_FAILURES,
    retryAfterSeconds: Math.ceil(remainingMs / 1000),
  };
}

/** Current fixed-window throttle state; does not record an attempt. */
export function getDevAuthThrottle(now = Date.now()): DevAuthThrottle {
  return currentThrottle(now);
}

/** Record one failed token attempt and return the resulting throttle state. */
export function recordDevAuthFailure(now = Date.now()): DevAuthThrottle {
  const state = currentThrottle(now);
  if (!state.throttled) {
    authFailures.count = Math.min(authFailures.count + 1, DEV_AUTH_MAX_FAILURES);
  }
  return currentThrottle(now);
}

/** Reset the failure window after a successful authentication or logout. */
export function resetDevAuthThrottle(): void {
  authFailures.startedAt = 0;
  authFailures.count = 0;
}

export interface DevCookieOptions {
  httpOnly: true;
  sameSite: 'strict';
  secure: boolean;
  path: string;
  maxAge: number;
}

/** Cookie attributes for the short-lived developer session. */
export function devCookieOptions(): DevCookieOptions {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.AIALE_COOKIE_SECURE === '1',
    path: process.env.NEXT_PUBLIC_BASE_PATH || '/',
    maxAge: Math.floor(DEV_SESSION_TTL_MS / 1000),
  };
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function hashKey(value: string): string {
  return sha256(value).toString('hex');
}

export function isDevAccessEnabled(): boolean {
  return process.env.AIALE_DEV_ACCESS_ENABLED === '1'
    && typeof process.env.AIALE_DEV_ACCESS_TOKEN === 'string'
    && process.env.AIALE_DEV_ACCESS_TOKEN.length > 0;
}

/** Constant-time comparison; returns false whenever dev access is disabled. */
export function verifyDevAccessToken(candidate: string | null | undefined): boolean {
  if (!isDevAccessEnabled() || typeof candidate !== 'string' || candidate.length === 0) return false;
  const configured = process.env.AIALE_DEV_ACCESS_TOKEN!;
  return timingSafeEqual(sha256(candidate), sha256(configured));
}

function pruneExpired(now = Date.now()): void {
  for (const [key, entry] of sessions) {
    if (entry.expiresAt <= now) sessions.delete(key);
  }
}

export interface MintedDevSession {
  id: string;
  expiresAt: number;
}

/** Mint a session id; only its hash is stored. Returns null when disabled. */
export function mintDevSession(now = Date.now()): MintedDevSession | null {
  if (!isDevAccessEnabled()) return null;
  pruneExpired(now);
  const id = randomBytes(32).toString('base64url');
  const expiresAt = now + DEV_SESSION_TTL_MS;
  sessions.set(hashKey(id), { expiresAt });
  while (sessions.size > DEV_SESSION_MAX_ENTRIES) {
    const oldest = sessions.keys().next();
    if (oldest.done) break;
    sessions.delete(oldest.value);
  }
  return { id, expiresAt };
}

export interface DevSessionIdentity {
  user: 'dev';
  actor: 'dev';
}

export function getDevSession(rawId: string | null | undefined): DevSessionIdentity | null {
  if (!isDevAccessEnabled() || !rawId) return null;
  const key = hashKey(rawId);
  const entry = sessions.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    sessions.delete(key);
    return null;
  }
  return { user: 'dev', actor: 'dev' };
}

export function revokeDevSession(rawId: string | null | undefined): void {
  if (!rawId) return;
  sessions.delete(hashKey(rawId));
}

export function devSessionIdFromCookieHeader(
  cookieHeader: string | null | undefined,
): string | null {
  return parseCookieHeader(cookieHeader).get(DEV_SESSION_COOKIE) ?? null;
}

export function getDevSessionFromRequest(request: {
  headers: { get(name: string): string | null };
}): DevSessionIdentity | null {
  return getDevSession(devSessionIdFromCookieHeader(request.headers.get('cookie')));
}

/** Test hooks; only hashes are retained. */
export const __test__ = {
  hashKey,
  sessionCount: () => {
    pruneExpired();
    return sessions.size;
  },
  hasSession: (rawId: string) => sessions.has(hashKey(rawId)),
  clear: () => sessions.clear(),
  clearThrottle: () => resetDevAuthThrottle(),
  failureCount: () => authFailures.count,
};

// Keep the NextRequest import type-visible for route authors without making
// this module depend on Next runtime behavior.
export type DevRequest = Pick<NextRequest, 'headers'>;