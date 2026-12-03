import { NextRequest, NextResponse } from 'next/server';
import { getDistinctValues } from '@/lib/db';
import { withRequestProfile } from '../../_shared/withProfile';
import { cachedJsonResponse } from '../../_shared/payloadCache';

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ tableName: string }> }
) {
  return withRequestProfile(request, () => cachedJsonResponse('distinct', request, () => produceDistinct(request, context)));
}

async function produceDistinct(
  request: NextRequest,
  { params }: { params: Promise<{ tableName: string }> }
) {
  try {
    const { tableName } = await params;
    const column = request.nextUrl.searchParams.get('column');
    const limit = parseInt(request.nextUrl.searchParams.get('limit') || '200', 10);
    if (!column) {
      return NextResponse.json({ error: 'Missing column parameter' }, { status: 400 });
    }
    const result = await getDistinctValues(tableName, column, limit);
    return NextResponse.json(result);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Failed to fetch distinct values';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
