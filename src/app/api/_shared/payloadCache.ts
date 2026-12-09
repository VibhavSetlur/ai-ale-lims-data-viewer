/**
 * payloadCache.ts — server-side payload cache for the curated viewer routes
 * (Phase 2.6 / E26 option A, memory tier).
 *
 * Contracts (m0766/E26 §2): the response BODY is produced by the exact same
 * handler code as before — we only cache its pre-serialized bytes. sha256 of
 * every wired route's body must stay byte-identical (checked per commit by
 * tmp/phase26/capture-parity.py). Static mode is untouched: dataSource.ts maps
 * to baked public/data artifacts and never hits these routes.
 *
 * Design:
 *  - key   = route label + full pathname + full raw query string
 *  - value = pre-serialized JSON body string + status + headers + ETag
 *  - freshness: fs.stat() of the configured sqlite DB (path, mtimeMs, size) on
 *    every request; any change invalidates every entry (read-only mirror —
 *    the file is never written by this process). For mysql configs there is no
 *    file to stat, so the key is the connection identity (process-lifetime).
 *  - ETag = sha1(body); If-None-Match -> 304 (honored for any client that
 *    sends it, e.g. curl). Cache-Control: private, no-store — freshness is
 *    guaranteed server-side (db-stat key), and no-store is REQUIRED in
 *    practice: with `no-cache` browsers attempt to store the multi-MB payloads
 *    for revalidation and the write fails (observed net::ERR_CACHE_WRITE_FAILURE
 *    on /api/mutations 13.9MB in headless Chromium, breaking the fetch and the
 *    migration probe; verified by stripping the headers -> probe all-true).
 *  - In-flight de-dup: concurrent cold misses for the same key share one
 *    producer promise (run-20 saw 90–300 s cold under load).
 *  - Bounded: FIFO eviction past MAX_ENTRIES so arbitrary query strings can't
 *    grow the map without limit.
 *
 * Disk tier (P2) lives in the same module behind ENABLE_DISK_TIER.
 */
import { createHash } from 'crypto';
import { gzipSync } from 'zlib';
import fs from 'fs';
import path from 'path';
import { NextResponse, type NextRequest } from 'next/server';
import { getDbConfig } from '../../../lib/db';
import { currentDataProfile } from '../../../lib/dataProfile';

interface CachedPayload {
  status: number;
  headers: Record<string, string>;
  body: string; // pre-serialized JSON
  etag: string;
  bodyGz?: Buffer; // lazily-computed gzip variant of body (memory only, never serialized)
}

interface MemorySlot {
  dbKey: string;
  value: Promise<CachedPayload>;
}

const memory = new Map<string, MemorySlot>();
const MAX_ENTRIES = 512;

// Bodies smaller than this are not worth a gzip pass.
const GZIP_MIN_BYTES = 1024;

/** Freshness key for an explicit sqlite path: path + mtimeMs + size. */
export function dbKeyForPath(sqlitePath: string): string {
  try {
    const st = fs.statSync(sqlitePath);
    return `sqlite:${sqlitePath}:${st.mtimeMs}:${st.size}`;
  } catch {
    return `sqlite:${sqlitePath}:missing`;
  }
}

/** Identity of the current profile + database, cheap to compute per request. */
function currentDbKey(): string {
  const profile = currentDataProfile();
  try {
    const cfg = getDbConfig();
    if (cfg.type !== 'sqlite') {
      return `${profile}:mysql:${cfg.mysqlHost}:${cfg.mysqlPort}:${cfg.mysqlDatabase}`;
    }
    return `${profile}:${dbKeyForPath(cfg.sqlitePath)}`;
  } catch {
    return `${profile}:unknown`;
  }
}

function sha1Hex(s: string): string {
  return createHash('sha1').update(s, 'utf8').digest('hex');
}

function respond(p: CachedPayload, req: NextRequest): NextResponse {
  const headers: Record<string, string> = { ...p.headers, etag: p.etag, 'cache-control': 'private, no-store' };
  const inm = req.headers.get('if-none-match');
  if (inm && inm.split(',').map((s) => s.trim()).includes(p.etag)) {
    return new NextResponse(null, { status: 304, headers });
  }
  // Next.js does not compress route-handler responses (they carry
  // `cache-control: private, no-store`), so the multi-MB viewer payloads went
  // out uncompressed even in production. Compress here, memoized on the cached
  // entry so repeat requests are a Buffer hand-off.
  const wantsGz = (req.headers.get('accept-encoding') || '').includes('gzip');
  if (wantsGz && p.body.length >= GZIP_MIN_BYTES) {
    if (!p.bodyGz) p.bodyGz = gzipSync(p.body, { level: 6 });
    headers['content-encoding'] = 'gzip';
    headers['vary'] = 'accept-encoding';
    return new NextResponse(p.bodyGz as unknown as BodyInit, { status: p.status, headers });
  }
  if (p.body.length >= GZIP_MIN_BYTES) headers['vary'] = 'accept-encoding';
  return new NextResponse(p.body, { status: p.status, headers });
}

async function produce(producer: () => Promise<NextResponse>): Promise<CachedPayload> {
  const res = await producer();
  const body = await res.text();
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    if (k !== 'content-length' && k !== 'transfer-encoding') headers[k] = v;
  });
  return { status: res.status, headers, body, etag: `"${sha1Hex(body)}"` };
}

/**
 * Wrap a JSON route handler with the payload cache.
 * @param route stable label, e.g. 'mutations' (part of the cache key)
 * @param req   the incoming request (query string is part of the key; headers drive 304)
 * @param producer the existing handler logic, returning a NextResponse
 */
export async function cachedJsonResponse(
  route: string,
  req: NextRequest,
  producer: () => Promise<NextResponse>,
): Promise<NextResponse> {
  const url = new URL(req.url);
  // Profile is part of both tiers' keys: public and full responses must never
  // cross-serve, even if a caller crafts the same path/query in both modes.
  const key = `${currentDataProfile()}|${route}|${url.pathname}|${url.search}`;
  const dbKey = currentDbKey();

  const hit = memory.get(key);
  if (hit && hit.dbKey === dbKey) {
    return respond(await hit.value, req);
  }

  const value = produce(producer);
  // A failed computation must not poison the slot: drop it so the next
  // request retries the live query (and the client sees the real error once).
  value.catch(() => {
    const cur = memory.get(key);
    if (cur && cur.value === value) memory.delete(key);
  });
  memory.set(key, { dbKey, value });
  while (memory.size > MAX_ENTRIES) {
    const oldest = memory.keys().next();
    if (oldest.done) break;
    memory.delete(oldest.value);
  }
  return respond(await value, req);
}

/* ------------------------------------------------------------------ *
 * Disk tier (P2). Payloads are also persisted under
 *   .next/cache/viewer-payloads/<dbIdentity>/<key>.json + .meta.json
 * so a dev-server restart serves warm payloads without re-querying.
 * .next is build output and is never committed; nothing is ever written to
 * public/data. A payload on disk is served only when its sidecar meta
 * (path, mtimeMs, size) matches the CURRENT db stat — never stale.
 * ------------------------------------------------------------------ */

const DISK_ENABLED = process.env.VIEWER_PAYLOAD_DISK !== '0'; // on by default; '0' disables

function diskDir(dbKey: string): string {
  // dbKey contains ':' and '/' — sanitize to a single path segment.
  const identity = createHash('sha1').update(dbKey, 'utf8').digest('hex').slice(0, 16);
  return path.join(process.cwd(), '.next', 'cache', 'viewer-payloads', identity);
}

function diskKey(key: string): string {
  return createHash('sha1').update(key, 'utf8').digest('hex');
}

interface DiskMeta {
  dbKey: string;
  path: string;
  mtimeMs: number;
  size: number;
  status: number;
  headers: Record<string, string>;
  etag: string;
  bodyFile: string;
}

function readDisk(key: string, dbKey: string): CachedPayload | null {
  if (!DISK_ENABLED) return null;
  try {
    const dir = diskDir(dbKey);
    const k = diskKey(key);
    const metaRaw = fs.readFileSync(path.join(dir, `${k}.meta.json`), 'utf8');
    const meta = JSON.parse(metaRaw) as DiskMeta;
    const cfg = getDbConfig();
    if (cfg.type === 'sqlite') {
      const st = fs.statSync(cfg.sqlitePath);
      if (meta.dbKey !== dbKey || meta.path !== cfg.sqlitePath || meta.mtimeMs !== st.mtimeMs || meta.size !== st.size) {
        return null; // stale — never serve
      }
    } else if (meta.dbKey !== dbKey) {
      return null;
    }
    const body = fs.readFileSync(path.join(dir, meta.bodyFile), 'utf8');
    return { status: meta.status, headers: meta.headers, body, etag: meta.etag };
  } catch {
    return null;
  }
}

function writeDisk(key: string, dbKey: string, p: CachedPayload): void {
  if (!DISK_ENABLED) return;
  try {
    const dir = diskDir(dbKey);
    fs.mkdirSync(dir, { recursive: true });
    const k = diskKey(key);
    const bodyFile = `${k}.json`;
    fs.writeFileSync(path.join(dir, bodyFile), p.body, 'utf8');
    let st = { mtimeMs: 0, size: 0 };
    try {
      const cfg = getDbConfig();
      if (cfg.type === 'sqlite') st = fs.statSync(cfg.sqlitePath);
    } catch { /* leave zeros */ }
    const meta: DiskMeta = {
      dbKey,
      path: getDbConfig().type === 'sqlite' ? getDbConfig().sqlitePath : '',
      mtimeMs: st.mtimeMs,
      size: st.size,
      status: p.status,
      headers: p.headers,
      etag: p.etag,
      bodyFile,
    };
    fs.writeFileSync(path.join(dir, `${k}.meta.json`), JSON.stringify(meta), 'utf8');
  } catch {
    // Disk tier is best-effort: any IO failure just means the next request
    // recomputes from the database. Never fail the request because of it.
  }
}

/**
 * Full cached wrapper: memory tier -> disk tier -> producer -> populate both.
 * Use this for every wired viewer route (P0+). `cachedJsonResponse` above is
 * the memory-only core kept for unit tests.
 */
export async function cachedViewerPayload(
  route: string,
  req: NextRequest,
  producer: () => Promise<NextResponse>,
): Promise<NextResponse> {
  const url = new URL(req.url);
  const key = `${currentDataProfile()}|${route}|${url.pathname}|${url.search}`;
  const dbKey = currentDbKey();

  const hit = memory.get(key);
  if (hit && hit.dbKey === dbKey) {
    return respond(await hit.value, req);
  }

  const fromDisk = readDisk(key, dbKey);
  if (fromDisk) {
    memory.set(key, { dbKey, value: Promise.resolve(fromDisk) });
    return respond(fromDisk, req);
  }

  const value = produce(producer);
  value
    .then((p) => {
      writeDisk(key, dbKey, p);
    })
    .catch(() => {
      const cur = memory.get(key);
      if (cur && cur.value === value) memory.delete(key);
    });
  memory.set(key, { dbKey, value });
  while (memory.size > MAX_ENTRIES) {
    const oldest = memory.keys().next();
    if (oldest.done) break;
    memory.delete(oldest.value);
  }
  return respond(await value, req);
}

/** Test hooks (not used by routes). */
export const __test__ = { dbKeyForPath, currentDbKey, diskDir, diskKey, readDisk, DISK_ENABLED: () => DISK_ENABLED };
