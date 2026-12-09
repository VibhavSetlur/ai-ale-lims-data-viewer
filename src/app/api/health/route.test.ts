import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const db = vi.hoisted(() => ({
  runQuery: vi.fn(),
  getDbType: vi.fn(),
  getDbConfig: vi.fn(),
}));

vi.mock('@/lib/db', () => db);

import { GET } from './route';

const fullConfig = {
  type: 'sqlite' as const,
  sqlitePath: '/secret/full/lims.db',
  mysqlHost: 'mysql.internal',
  mysqlPort: 3306,
  mysqlUser: 'secret-user',
  mysqlPassword: 'secret-password',
  mysqlDatabase: 'secret-db',
};

function healthRequest(query = ''): NextRequest {
  return new NextRequest(`https://gen2.kbase.us/portals/aiale/api/health${query}`);
}

beforeEach(() => {
  db.runQuery.mockResolvedValue([{ ok: 1 }]);
  db.getDbType.mockReturnValue('sqlite');
  db.getDbConfig.mockReturnValue(fullConfig);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('GET /api/health public redaction', () => {
  it('returns status without path, raw error, or MySQL details', async () => {
    const res = await GET(healthRequest());
    const text = await res.text();
    const body = JSON.parse(text);

    expect(res.status).toBe(200);
    expect(body).toEqual({
      status: 'ok',
      uptime_seconds: expect.any(Number),
      db: { driver: 'sqlite', ok: true },
      latency_ms: expect.any(Number),
    });
    expect(text).not.toContain('/secret/full/lims.db');
    expect(text).not.toContain('mysql.internal');
    expect(text).not.toContain('secret-user');
    expect(text).not.toContain('secret-password');
    expect(text).not.toContain('secret-db');
  });

  it('does not expose the raw driver error when the public DB is unavailable', async () => {
    db.runQuery.mockRejectedValue(new Error('SQLITE_CANTOPEN: /secret/full/lims.db'));
    const res = await GET(healthRequest());
    const text = await res.text();
    const body = JSON.parse(text);

    expect(res.status).toBe(503);
    expect(body.status).toBe('degraded');
    expect(body.db).toEqual({ driver: 'sqlite', ok: false });
    expect(text).not.toContain('SQLITE_CANTOPEN');
    expect(text).not.toContain('/secret/full/lims.db');
  });
});

describe('GET /api/health full diagnostics', () => {
  it('includes path and error only after full authorization', async () => {
    vi.stubEnv('AIALE_INTERNAL_FULL_TOKEN', 'internal-secret');
    db.runQuery.mockRejectedValue(new Error('driver detail'));
    const res = await GET(new NextRequest('https://gen2.kbase.us/portals/aiale/api/health?profile=full', {
      headers: { 'x-aiale-internal-token': 'internal-secret' },
    }));
    const body = await res.json();
    expect(res.status).toBe(503);
    expect(body.db).toMatchObject({
      driver: 'sqlite',
      ok: false,
      error: 'driver detail',
      path: '/secret/full/lims.db',
    });
  });

  it('rejects anonymous full health requests', async () => {
    const res = await GET(healthRequest('?profile=full'));
    expect(res.status).toBe(403);
    expect(db.runQuery).not.toHaveBeenCalled();
  });
});