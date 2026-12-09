import { connection } from 'next/server';
import Dashboard from '@/components/Dashboard';
import { getBuildInfo } from '@/lib/buildInfo';

// In the STATIC build there is no server/DB at render time, so we skip the
// server-side table fetch entirely and let the client hydrate from the pre-baked
// artifacts. In SERVER mode the SSR fast-path is explicitly public-only; full
// data is never rendered into HTML. `connection()` keeps the dynamic portal
// request-scoped, while the build-phase guard keeps production builds free of
// any DB requirement.
const IS_STATIC = process.env.NEXT_PUBLIC_STATIC === '1';

async function getInitialTables(): Promise<string[]> {
  if (IS_STATIC) return [];
  if (process.env.NEXT_PHASE === 'phase-production-build') return [];
  try {
    await connection();
    const [{ getTables }, { runWithDataProfile }] = await Promise.all([
      import('@/lib/db'),
      import('@/lib/dataProfile'),
    ]);
    return await runWithDataProfile('public', () => getTables());
  } catch (error) {
    console.error('Failed to get public tables from DB:', error);
    return [];
  }
}

export default async function Home() {
  const tables = await getInitialTables();
  // Counts are populated by the client after mount (via the data source) — keeps
  // initial render fast on large DBs.
  const buildInfo = getBuildInfo();
  return (
    <main className="h-screen w-full flex flex-col overflow-hidden">
      <Dashboard initialTables={tables} buildInfo={buildInfo} />
    </main>
  );
}