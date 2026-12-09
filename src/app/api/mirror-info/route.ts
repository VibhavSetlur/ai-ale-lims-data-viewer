import { NextResponse, type NextRequest } from 'next/server';
import { runQuery, getDbType, getDbConfig } from '@/lib/db';
import { currentDataProfile } from '@/lib/dataProfile';
import fs from 'fs';
import { withRequestProfile } from '../_shared/withProfile';

export interface MirrorInfo {
  driver: 'sqlite' | 'mysql';
  path?: string;
  size_bytes?: number;
  mtime?: string;            // file mtime, ISO
  snapshot_at?: string;      // MAX(last_synced) across known tables
  table_counts: Record<string, number>;
  warnings: string[];
}

// Tables in the LIMS that carry a `last_synced` column. We probe all of them
// and pick the most recent timestamp as the snapshot moment.
const CANDIDATE_TABLES = [
  'Mutations', 'Seq_samples', 'Samples', 'Experiments',
  'Transformation_libraries', 'DNA_constructs', 'Strains',
];

async function tableNames(): Promise<string[]> {
  try {
    if (getDbType() === 'sqlite') {
      const rows = await runQuery<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
      return rows.map(row => row.name).filter(Boolean).sort();
    }
    const rows = await runQuery<{ TABLE_NAME: string }>('SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE()');
    return rows.map(row => row.TABLE_NAME).filter(Boolean).sort();
  } catch { return CANDIDATE_TABLES; }
}

async function safeMaxSynced(table: string): Promise<string | null> {
  try {
    const rows = await runQuery<{ ts: string | null }>(
      `SELECT MAX(last_synced) AS ts FROM "${table}"`
    );
    return rows[0]?.ts ?? null;
  } catch { return null; }
}

async function safeCount(table: string): Promise<number | null> {
  try {
    const rows = await runQuery<{ c: number }>(`SELECT COUNT(*) AS c FROM "${table}"`);
    return Number(rows[0]?.c ?? 0);
  } catch { return null; }
}

export async function GET(request: NextRequest) {
  return withRequestProfile(request, () => produceMirrorInfo());
}

async function produceMirrorInfo() {
  const profile = currentDataProfile();
  const warnings: string[] = [];
  let cfg: ReturnType<typeof getDbConfig> | null = null;
  try {
    cfg = getDbConfig();
  } catch {
    // Public callers get a generic degraded response below; never expose the
    // path-collision or driver error that caused this.
  }

  const info: MirrorInfo = {
    driver: (() => {
      try { return getDbType(); } catch { return 'sqlite' as const; }
    })(),
    table_counts: {},
    warnings,
  };

  if (cfg && info.driver === 'sqlite') {
    // Full profile retains the path for ops verification; public never does.
    if (profile === 'full') info.path = cfg.sqlitePath;
    try {
      const st = fs.statSync(cfg.sqlitePath);
      info.size_bytes = st.size;
      info.mtime = st.mtime.toISOString();
    } catch (e: unknown) {
      warnings.push(
        profile === 'full'
          ? 'Could not stat sqlite file: ' + (e instanceof Error ? e.message : String(e))
          : 'Could not stat sqlite file',
      );
    }
  } else if (cfg && profile === 'full') {
    info.path = `${cfg.mysqlHost}:${cfg.mysqlPort}/${cfg.mysqlDatabase}`;
  }

  let latest: string | null = null;
  for (const t of await tableNames()) {
    const ts = await safeMaxSynced(t);
    if (ts && (!latest || ts > latest)) latest = ts;
    const cnt = await safeCount(t);
    if (cnt !== null) info.table_counts[t] = cnt;
  }
  if (latest) info.snapshot_at = latest;

  return NextResponse.json(info);
}