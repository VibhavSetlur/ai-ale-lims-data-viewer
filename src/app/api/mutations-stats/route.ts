import { NextResponse, type NextRequest } from 'next/server';
import { runQuery } from '@/lib/db';
import { cachedViewerPayload } from '../_shared/payloadCache';
import { withRequestProfile } from '../_shared/withProfile';

// Phase 2.6 (E26/P1): cached viewer payload — unchanged producer below,
// byte-identical contract (sha256 parity per commit).
export async function GET(req: NextRequest) {
  return withRequestProfile(req, () => cachedViewerPayload('mutations-stats', req, () => produceMutationsStats()));
}

async function produceMutationsStats() {
  try {
    const rows = await runQuery<{ n: number }>(
      'SELECT COUNT(*) AS n FROM verAB_barcodes'
    );
    return NextResponse.json({ stats: { hasBarcodes: (rows[0]?.n ?? 0) > 0 } });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/no such table/i.test(msg) || /not found/i.test(msg)) {
      return NextResponse.json({ stats: { hasBarcodes: false } });
    }
    return NextResponse.json({ stats: { hasBarcodes: false } });
  }
}
