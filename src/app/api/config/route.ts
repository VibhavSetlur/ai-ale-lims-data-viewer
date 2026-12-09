import { NextRequest, NextResponse } from 'next/server';
import { getDbConfig, getDbType, setDbConfig, getTables } from '@/lib/db';
import { currentDataProfile, runWithDataProfile } from '@/lib/dataProfile';
import { getDevSessionFromRequest } from '@/lib/server/devSession';
import { isSameOrigin } from '@/lib/server/requestAuth';
import { withRequestProfile } from '../_shared/withProfile';

function dbConfigMutationEnabled(): boolean {
  return process.env.AIALE_ALLOW_DB_CONFIG === '1';
}

function canConfigureDatabase(request: NextRequest): boolean {
  return dbConfigMutationEnabled()
    && currentDataProfile() === 'full'
    && getDevSessionFromRequest(request) !== null;
}

export async function GET(request: NextRequest) {
  return withRequestProfile(request, () => produceConfig(request));
}

async function produceConfig(request: NextRequest) {
  const profile = currentDataProfile();
  const dbConfig = canConfigureDatabase(request);
  let config: ReturnType<typeof getDbConfig> | null = null;
  let dbType = 'sqlite';
  let tables: string[] = [];
  let error: string | null = null;

  try {
    config = getDbConfig();
    dbType = getDbType();
    tables = await getTables();
  } catch (e: unknown) {
    error = e instanceof Error ? e.message : String(e);
  }

  if (profile === 'public') {
    // Public config is deliberately minimal: no absolute paths, MySQL
    // connection details, or raw driver errors.
    return NextResponse.json({
      type: dbType,
      tables,
      error: error ? 'Database unavailable' : null,
      capabilities: { dbConfig: false },
    });
  }

  return NextResponse.json({
    type: dbType,
    tables,
    error,
    capabilities: { dbConfig: dbConfig },
    // Full details are available only after full authorization. The database
    // mutation controls additionally require the dev actor + env gate.
    mysqlHost: config?.mysqlHost ?? '',
    mysqlPort: config?.mysqlPort ?? 0,
    mysqlDatabase: config?.mysqlDatabase ?? '',
    sqlitePath: config?.sqlitePath ?? '',
  });
}

export async function POST(request: NextRequest) {
  // The endpoint does not exist unless explicitly enabled for local/dev use.
  if (!dbConfigMutationEnabled()) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: 'Cross-site request rejected' }, { status: 403 });
  }
  if (!getDevSessionFromRequest(request)) {
    return NextResponse.json({ error: 'Developer session required' }, { status: 403 });
  }

  // A dev session is a full-data actor; test the mutated full configuration in
  // that profile rather than accidentally probing the public snapshot.
  return runWithDataProfile('full', async () => {
    try {
      const body = await request.json();
      const { type, mysqlHost, mysqlPort, mysqlUser, mysqlPassword, mysqlDatabase, sqlitePath } = body;

      if (type && !['sqlite', 'mysql'].includes(type)) {
        return NextResponse.json({ error: 'Invalid DB type. Must be "sqlite" or "mysql".' }, { status: 400 });
      }

      setDbConfig({
        ...(type ? { type } : {}),
        ...(mysqlHost !== undefined && { mysqlHost }),
        ...(mysqlPort !== undefined && { mysqlPort: parseInt(String(mysqlPort), 10) }),
        ...(mysqlUser !== undefined && { mysqlUser }),
        ...(mysqlPassword !== undefined && { mysqlPassword }),
        ...(mysqlDatabase !== undefined && { mysqlDatabase }),
        ...(sqlitePath !== undefined && { sqlitePath }),
      });

      let tables: string[] = [];
      let error: string | null = null;
      try {
        tables = await getTables();
      } catch (e: unknown) {
        error = e instanceof Error ? e.message : String(e);
      }

      return NextResponse.json({
        type: getDbType(),
        tables,
        error,
      });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return NextResponse.json({ error: msg }, { status: 500 });
    }
  });
}