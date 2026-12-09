import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import { currentDataProfile } from '@/lib/dataProfile';
import { withRequestProfile } from './withProfile';
import { authorizeFullRequest } from '@/lib/server/requestAuth';

vi.mock('@/lib/server/requestAuth', () => ({
  authorizeFullRequest: vi.fn(),
}));

const authMock = vi.mocked(authorizeFullRequest);
const request = (query = '') => new NextRequest(`http://localhost/api/test${query}`);

beforeEach(() => {
  authMock.mockReset();
});

describe('withRequestProfile', () => {
  it('runs public requests immediately without calling authorization', async () => {
    const handler = vi.fn(() => {
      expect(currentDataProfile()).toBe('public');
      return NextResponse.json({ ok: true });
    });
    const res = await withRequestProfile(request(), handler);
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(authMock).not.toHaveBeenCalled();
  });

  it('treats malformed profiles as public without auth2', async () => {
    const handler = vi.fn(() => NextResponse.json({ ok: true }));
    await withRequestProfile(request('?profile=FULL'), handler);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(authMock).not.toHaveBeenCalled();
  });

  it('authorizes full before invoking the handler and preserves ALS across awaits', async () => {
    authMock.mockResolvedValue({ ok: true, actor: 'kbase', user: 'vibhavsetlur' });
    const handler = vi.fn(async () => {
      await Promise.resolve();
      expect(currentDataProfile()).toBe('full');
      return NextResponse.json({ ok: true });
    });
    const res = await withRequestProfile(request('?profile=full'), handler);
    expect(res.status).toBe(200);
    expect(authMock).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('returns 403 without invoking the handler for anonymous/unapproved full requests', async () => {
    authMock.mockResolvedValue({ ok: false, status: 403, error: 'denied' });
    const handler = vi.fn(() => NextResponse.json({ secret: true }));
    const res = await withRequestProfile(request('?profile=full'), handler);
    expect(res.status).toBe(403);
    expect(res.headers.get('cache-control')).toBe('no-store');
    await expect(res.json()).resolves.toEqual({ error: 'denied' });
    expect(handler).not.toHaveBeenCalled();
  });

  it('returns 503 without invoking the handler when authorization is unavailable', async () => {
    authMock.mockResolvedValue({ ok: false, status: 503, error: 'unavailable' });
    const handler = vi.fn(() => NextResponse.json({ secret: true }));
    const res = await withRequestProfile(request('?profile=full'), handler);
    expect(res.status).toBe(503);
    expect(handler).not.toHaveBeenCalled();
  });
});