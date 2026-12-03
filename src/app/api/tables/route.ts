import { NextRequest, NextResponse } from 'next/server';
import { getTables, getTablesWithCounts } from '@/lib/db';
import { withRequestProfile } from '../_shared/withProfile';

export async function GET(request: NextRequest) {
  return withRequestProfile(request, () => produceTables(request));
}

async function produceTables(request: NextRequest) {
  try {
    const withCounts = request.nextUrl.searchParams.get('withCounts') === '1';
    if (withCounts) {
      const tables = await getTablesWithCounts();
      return NextResponse.json({ tables });
    }
    const tables = await getTables();
    return NextResponse.json({ tables });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Failed to fetch tables';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
