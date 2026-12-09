/**
 * P2 invalidation tests for the viewer payload cache (E26 §6):
 *  - freshness key = f(sqlite path, mtimeMs, size): stat change or path change
 *    must change the key; unchanged stat must keep it stable
 *  - disk tier: payload + sidecar are written under .next/cache/viewer-payloads,
 *    a sidecar whose recorded stat no longer matches the live DB is rejected
 *    (never serve stale), and a SQLITE_PATH swap forces recompute
 * When P26_SWAP_JSON is set, the swap scenario result is recorded there.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { setDbConfig } from '../../../lib/db';
import { runWithDataProfile } from '../../../lib/dataProfile';
import { cachedViewerPayload, __test__ } from './payloadCache';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p26-cache-test-'));
const dbA = path.join(dir, 'a.db');
const dbB = path.join(dir, 'b.db');

beforeAll(() => {
  fs.writeFileSync(dbA, 'A'.repeat(1000));
  fs.writeFileSync(dbB, 'B'.repeat(1000));
});

afterAll(() => {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* tmp cleanup */ }
});

const req = (q = '') => new NextRequest(`http://127.0.0.1:4096/api/mutations-stats${q}`);
const asFull = <T,>(fn: () => T): T => runWithDataProfile('full', fn);

describe('payloadCache freshness key', () => {
  it('changes on mtime/size change and on path change, stable when unchanged', () => {
    const k1 = __test__.dbKeyForPath(dbA);
    fs.writeFileSync(dbA, 'A'.repeat(1001));
    const future = new Date(Date.now() + 60000);
    fs.utimesSync(dbA, future, future);
    const k2 = __test__.dbKeyForPath(dbA);
    const k3 = __test__.dbKeyForPath(dbB);
    const k4 = __test__.dbKeyForPath(dbA);
    expect(k1).not.toBe(k2); // stat change invalidates
    expect(k1).not.toBe(k3); // path change invalidates
    expect(k2).toBe(k4); // unchanged stat stays stable
    fs.writeFileSync(dbA, 'A'.repeat(1000)); // restore for later tests
  });

  it('treats a missing file as its own key (never crashes)', () => {
    expect(__test__.dbKeyForPath(path.join(dir, 'nope.db'))).toContain('missing');
  });
});

describe('cachedViewerPayload memory + disk tiers', () => {
  it('serves warm hits without re-running the producer, recomputes after a DB stat change and after a SQLITE_PATH swap, and never serves a stale disk sidecar', async () => {
    const record: Record<string, unknown> = {};
    let produceCount = 0;
    const producer = async () => {
      produceCount++;
      return NextResponse.json({ n: produceCount });
    };

    // path A: compute once, then warm hit (full profile explicitly)
    setDbConfig({ type: 'sqlite', sqlitePath: dbA });
    const r1 = await asFull(() => cachedViewerPayload('p2-test', req(), producer));
    const r2 = await asFull(() => cachedViewerPayload('p2-test', req(), producer));
    const b1 = await r1.text();
    const b2 = await r2.text();
    record.phase1 = { produceCount, b1, b2, cached: produceCount === 1 && b1 === b2 };
    expect(produceCount).toBe(1);

    // stat change at same path -> recompute
    fs.writeFileSync(dbA, 'A'.repeat(1001));
    const future = new Date(Date.now() + 120000);
    fs.utimesSync(dbA, future, future);
    const r3 = await asFull(() => cachedViewerPayload('p2-test', req(), producer));
    const b3 = await r3.text();
    record.phase2 = { produceCount, b3, recomputed: produceCount === 2 && b3 !== b1 };
    expect(produceCount).toBe(2);

    // SQLITE_PATH swap to dbB -> recompute
    setDbConfig({ type: 'sqlite', sqlitePath: dbB });
    const r4 = await asFull(() => cachedViewerPayload('p2-test', req(), producer));
    const b4 = await r4.text();
    record.phase3 = { produceCount, b4, recomputedOnSwap: produceCount === 3 && b4 !== b3 };
    expect(produceCount).toBe(3);

    // 304 path: If-None-Match with the current etag -> 304 without recompute
    const etag = r4.headers.get('etag');
    expect(etag).toBeTruthy();
    const r6 = await asFull(() => cachedViewerPayload('p2-test', new NextRequest('http://127.0.0.1:4096/api/mutations-stats', { headers: { 'if-none-match': etag! } }), producer));
    record.phase6 = { etag, got304: r6.status === 304, produceCountAfter304: produceCount };
    expect(r6.status).toBe(304);
    expect(produceCount).toBe(3); // 304 did not recompute

    // disk tier: sidecar for dbB exists and readDisk serves it when stat matches
    const key = 'full|p2-test|/api/mutations-stats|';
    const dbKeyB = asFull(() => __test__.currentDbKey());
    const diskHit = asFull(() => __test__.readDisk(key, dbKeyB));
    record.phase4 = { diskSidecarPresent: diskHit !== null, diskBodyMatches: diskHit?.body === b4 };
    expect(diskHit).not.toBeNull();
    expect(diskHit!.body).toBe(b4);

    // stale sidecar: change dbB stat -> readDisk must reject (recompute, never stale)
    fs.writeFileSync(dbB, 'B'.repeat(2000));
    const future2 = new Date(Date.now() + 240000);
    fs.utimesSync(dbB, future2, future2);
    const stale = asFull(() => __test__.readDisk(key, asFull(() => __test__.currentDbKey())));
    record.phase5 = { staleRejected: stale === null };
    expect(stale).toBeNull();

    record.pass = true;
    const out = process.env.P26_SWAP_JSON;
    if (out) fs.writeFileSync(out, JSON.stringify({ checked_at: new Date().toISOString(), ...record }, null, 1));
  });

  it('keys by full raw query string', async () => {
    setDbConfig({ type: 'sqlite', sqlitePath: dbA });
    let n = 0;
    const producer = async () => NextResponse.json({ n: ++n });
    const a = await asFull(() => cachedViewerPayload('p2-query', req('?experiment=TFMN1'), producer));
    const b = await asFull(() => cachedViewerPayload('p2-query', req('?experiment=ALE1b'), producer));
    const a2 = await asFull(() => cachedViewerPayload('p2-query', req('?experiment=TFMN1'), producer));
    const ta = await a.text();
    const tb = await b.text();
    const ta2 = await a2.text();
    expect(ta).not.toBe(tb);
    expect(ta2).toBe(ta);
    expect(n).toBe(2);
  });
});
