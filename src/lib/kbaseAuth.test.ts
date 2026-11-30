import { describe, expect, it, vi } from 'vitest';
import {
  APPROVED_USERS,
  detectKbaseUser,
  isApprovedUser,
  parseKbaseMe,
  viewerModeFor,
} from './kbaseAuth';

const okResponse = (body: unknown) =>
  ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const errResponse = (status: number) =>
  ({ ok: false, status, json: async () => ({}) }) as unknown as Response;
const asFetch = (impl: unknown) => impl as typeof fetch;

describe('parseKbaseMe', () => {
  it('extracts and trims the username', () => {
    expect(parseKbaseMe({ user: 'alice', idents: [] })).toEqual({ user: 'alice' });
    expect(parseKbaseMe({ user: '  bob  ' })).toEqual({ user: 'bob' });
  });

  it('rejects missing, non-string, or blank user and non-object bodies', () => {
    expect(parseKbaseMe({})).toBeNull();
    expect(parseKbaseMe({ user: 42 })).toBeNull();
    expect(parseKbaseMe({ user: '   ' })).toBeNull();
    expect(parseKbaseMe(null)).toBeNull();
    expect(parseKbaseMe('alice')).toBeNull();
    expect(parseKbaseMe(undefined)).toBeNull();
  });
});

describe('isApprovedUser', () => {
  it('matches case-insensitively with trimmed whitespace on both sides', () => {
    expect(isApprovedUser('Alice', ['bob', 'ALICE'])).toBe(true);
    expect(isApprovedUser('  alice  ', ['Alice'])).toBe(true);
    expect(isApprovedUser('mallory', ['alice'])).toBe(false);
    expect(isApprovedUser('', ['alice'])).toBe(false);
    expect(isApprovedUser('alice', [])).toBe(false);
  });
});

describe('viewerModeFor', () => {
  it('is full only for a detected and approved user, fail-closed otherwise', () => {
    expect(viewerModeFor({ user: 'alice' }, ['alice'])).toBe('full');
    expect(viewerModeFor({ user: 'ALICE' }, ['alice'])).toBe('full');
    expect(viewerModeFor({ user: 'alice' }, ['bob'])).toBe('public');
    expect(viewerModeFor(null, ['alice'])).toBe('public');
  });
});

describe('detectKbaseUser', () => {
  it('returns the identity on 200 with a user field and sends credentials', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse({ user: 'alice', idents: [] }));
    await expect(detectKbaseUser(asFetch(fetchMock))).resolves.toEqual({ user: 'alice' });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://kbase.us/services/auth/api/V2/me',
      expect.objectContaining({ credentials: 'include' }),
    );
  });

  it('returns null on non-200 (401 unauthenticated)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(errResponse(401));
    await expect(detectKbaseUser(asFetch(fetchMock))).resolves.toBeNull();
  });

  it('returns null on network error', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    await expect(detectKbaseUser(asFetch(fetchMock))).resolves.toBeNull();
  });

  it('returns null on timeout/abort', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new DOMException('The operation timed out', 'TimeoutError'));
    await expect(detectKbaseUser(asFetch(fetchMock))).resolves.toBeNull();
  });

  it('returns null when the 200 body has no user field', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse({ error: { message: 'No authentication token' } }));
    await expect(detectKbaseUser(asFetch(fetchMock))).resolves.toBeNull();
  });
});

describe('approved users config', () => {
  it('ships as a placeholder list (empty until release edit)', () => {
    expect(Array.isArray(APPROVED_USERS)).toBe(true);
    expect(APPROVED_USERS).toEqual([]);
  });
});
