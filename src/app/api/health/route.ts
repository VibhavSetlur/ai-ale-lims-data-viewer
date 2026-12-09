import { NextResponse, type NextRequest } from 'next/server';
import { runQuery, getDbType, getDbConfig } from '@/lib/db';
import { currentDataProfile } from '@/lib/dataProfile';
import fs from 'fs';
import { withRequestProfile } from '../_shared/withProfile';

// Lightweight liveness + readiness check for nginx upstream and ops monitoring.
// Returns 200 when the process is up AND the selected profile's DB is reachable,
// 503 when the DB probe fails. Public responses omit paths, MySQL details, and
// raw driver errors.
export async function GET(request: NextRequest) {
  return withRequestProfile(request, () => produceHealth());
}

async function produceHealth() {
  const profile = currentDataProfile();
  const start = Date.now();
  let cfg: ReturnType<typeof getDbConfig> | null = null;
  let dbOk = false;
  let dbError: string | undefined;
  let mtime: string | undefined;
  let size: number | undefined;
  try {
    cfg = getDbConfig();
    // SELECT 1 confirms the connection works.
    const rows = await runQuery<{ ok: number }>('SELECT 1 AS ok');
    dbOk = rows[0]?.ok === 1;
    if (getDbType() === 'sqlite' && cfg) {
      try {
        const st = fs.statSync(cfg.sqlitePath);
        mtime = st.mtime.toISOString();
        size = st.size;
      } catch { /* fall through */ }
    }
  } catch (e: unknown) {
    dbError = e instanceof Error ? e.message : String(e);
  }

  const driver = (() => {
    try { return getDbType(); } catch { return 'sqlite' as const; }
  })();

  if (profile === 'public') {
    return NextResponse.json({
      status: dbOk ? 'ok' : 'degraded',
      uptime_seconds: Math.round(process.uptime()),
      db: {
        driver,
        ok: dbOk,
      },
      latency_ms: Date.now() - start,
    }, { status: dbOk ? 200 : 503 });
  }

  return NextResponse.json({
    status: dbOk ? 'ok' : 'degraded',
    uptime_seconds: Math.round(process.uptime()),
    db: {
      driver,
      ok: dbOk,
      error: dbError,
      path: cfg
        ? (driver === 'sqlite' ? cfg.sqlitePath : `${cfg.mysqlHost}:${cfg.mysqlPort}/${cfg.mysqlDatabase}`)
        : undefined,
      mtime,
      size_bytes: size,
    },
    latency_ms: Date.now() - start,
  }, { status: dbOk ? 200 : 503 });
}