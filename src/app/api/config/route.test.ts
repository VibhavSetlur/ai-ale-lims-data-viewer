import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const db = vi.hoisted(() => ({
  getDbConfig: vi.fn(),
  getDbType: vi.fn(),
  setDbConfig: vi.fn(),
  getTables: vi.fn(),
}));

vi.mock('@/lib/db', () => db);

import { GET, POST } from './route';
import { __test__ as devSessions, mintDevSession, DEV_SESSION_COOKIE } from '@/lib/server/devSession';

const fullConfig = {
  type: 'sqlite' as const,
  sqlitePath: '/secret/full/lims.db',
  mysqlHost: 'mysql.internal',
  mysqlPort: 3306,
  mysqlUser: 'secret-user',
  mysqlPassword: 'secret-password',
  mysqlDatabase: 'secret-db',
};

function request(url = 'https://gen2.kbase.us/portals/aiale/api/config', init?: ConstructorParameters<typeof NextRequest>[1]) {
  return new NextRequest(url, init);
}

beforeEach(() => {
  db.getDbConfig.mockReturnValue(fullConfig);
  db.getDbType.mockReturnValue('sqlite');
  db.getTables.mockResolvedValue(['Mutations']);
  db.setDbConfig.mockReset();
});

afterEach(() => {
  devSessions.clear();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('GET /api/config public redaction', () => {
  it('omits paths, MySQL details, and raw driver errors', async () => {
    db.getTables.mockRejectedValue(new Error('SQLITE_CANTOPEN: /secret/full/lims.db'));
    const res = await GET(request());
    const text = await res.text();
    const body = JSON.parse(text);

    expect(res.status).toBe(200);
    expect(body).toEqual({
      type: 'sqlite',
      tables: [],
      error: 'Database unavailable',
      capabilities: { dbConfig: false },
    });
    expect(text).not.toContain('/secret/full/lims.db');
    expect(text).not.toContain('mysql.internal');
    expect(text).not.toContain('secret-user');
    expect(text).not.toContain('secret-password');
    expect(text).not.toContain('secret-db');
    expect(text).not.toContain('SQLITE_CANTOPEN');
  });

  it('returns public table names without connection details', async () => {
    const res = await GET(request());
    const body = await res.json();
    expect(body).toEqual({
      type: 'sqlite',
      tables: ['Mutations'],
      error: null,
      capabilities: { dbConfig: false },
    });
    expect(body).not.toHaveProperty('sqlitePath');
    expect(body).not.toHaveProperty('mysqlHost');
  });
});

describe('GET /api/config full details', () => {
  it('requires full authorization and then exposes the full config for ops', async () => {
    vi.stubEnv('AIALE_INTERNAL_FULL_TOKEN', 'internal-secret');
    const res = await GET(request('https://gen2.kbase.us/portals/aiale/api/config?profile=full', {
      headers: { 'x-aiale-internal-token': 'internal-secret' },
    }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      type: 'sqlite',
      sqlitePath: '/secret/full/lims.db',
      mysqlHost: 'mysql.internal',
      mysqlPort: 3306,
      mysqlDatabase: 'secret-db',
      capabilities: { dbConfig: false },
    });
    expect(body).not.toHaveProperty('mysqlPassword');
  });

  it('denies anonymous full config requests without invoking the handler', async () => {
    const res = await GET(request('https://gen2.kbase.us/portals/aiale/api/config?profile=full'));
    expect(res.status).toBe(403);
    expect(db.getTables).not.toHaveBeenCalled();
    expect(db.getDbConfig).not.toHaveBeenCalled();
  });
});

describe('POST /api/config hardening', () => {
  it('returns 404 unless AIALE_ALLOW_DB_CONFIG=1', async () => {
    vi.stubEnv('AIALE_ALLOW_DB_CONFIG', '');
    const res = await POST(request(undefined, {
      method: 'POST',
      headers: { origin: 'https://gen2.kbase.us', host: 'gen2.kbase.us' },
      body: JSON.stringify({ type: 'sqlite' }),
    }));
    expect(res.status).toBe(404);
    expect(db.setDbConfig).not.toHaveBeenCalled();
  });

  it('rejects cross-site requests when enabled', async () => {
    vi.stubEnv('AIALE_ALLOW_DB_CONFIG', '1');
    const res = await POST(request(undefined, {
      method: 'POST',
      headers: { origin: 'https://evil.example', host: 'gen2.kbase.us' },
      body: JSON.stringify({ type: 'sqlite' }),
    }));
    expect(res.status).toBe(403);
    expect(db.setDbConfig).not.toHaveBeenCalled();
  });

  it('requires a dev session even for same-origin requests', async () => {
    vi.stubEnv('AIALE_ALLOW_DB_CONFIG', '1');
    const res = await POST(request(undefined, {
      method: 'POST',
      headers: { origin: 'https://gen2.kbase.us', host: 'gen2.kbase.us' },
      body: JSON.stringify({ type: 'sqlite' }),
    }));
    expect(res.status).toBe(403);
    expect(db.setDbConfig).not.toHaveBeenCalled();
  });

  it('allows a same-origin dev session and tests the full profile', async () => {
    vi.stubEnv('AIALE_ALLOW_DB_CONFIG', '1');
    vi.stubEnv('AIALE_DEV_ACCESS_ENABLED', '1');
    vi.stubEnv('AIALE_DEV_ACCESS_TOKEN', 'dev-token');
    const minted = mintDevSession()!;

    const res = await POST(request(undefined, {
      method: 'POST',
      headers: {
        origin: 'https://gen2.kbase.us',
        host: 'gen2.kbase.us',
        cookie: `${DEV_SESSION_COOKIE}=${minted.id}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ type: 'sqlite', sqlitePath: '/tmp/next.db' }),
    }));

    expect(res.status).toBe(200);
    expect(db.setDbConfig).toHaveBeenCalledWith({ type: 'sqlite', sqlitePath: '/tmp/next.db' });
    expect(db.getTables).toHaveBeenCalled();
  });
});