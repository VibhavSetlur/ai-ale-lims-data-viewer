/**
 * instrumentation.ts — server-start payload warmup (E32 §2, V2).
 *
 * Next.js calls register() once per server instance (Node.js runtime only).
 * In SERVER mode we fire-and-forget warm the viewer payload cache for all 9
 * wired routes by invoking the exact same route GET handlers the HTTP layer
 * uses — every handler wraps its producer in cachedViewerPayload(), which
 * seeds BOTH the memory and the disk cache tiers (src/app/api/_shared/
 * payloadCache.ts). No HTTP self-call is made, and response contracts are
 * untouched: the same producer code runs, so bodies stay byte-identical
 * (parity-checked per commit against tmp/phase26/parity-before.json).
 *
 * Guards:
 *  - NEXT_RUNTIME !== 'nodejs'  -> nothing to do (edge runtime has no DB).
 *  - STATIC mode — the same IS_STATIC check src/lib/dataSource.ts uses
 *    (NEXT_PUBLIC_STATIC === '1') — does NOTHING: static exports serve
 *    prebaked public/data artifacts and must never touch the live API or DB.
 *  - Build phase -> skip (warm only on an actual server start).
 *  - AIALE_WARMUP=0 -> skip (portal runtime disables warmup).
 *  - Idempotent: a globalThis flag prevents double-warming on dev reloads.
 *  - Fire-and-forget: register() returns synchronously and never blocks boot;
 *    warmup failures are logged and swallowed (a cold cache just recomputes).
 *
 * Full warmup is build/ops-only: it requires AIALE_INTERNAL_FULL_TOKEN and
 * sends it in the internal header. Without that token only public data is
 * warmed, so a public runtime never reaches full data through warmup.
 */
import type { NextRequest } from 'next/server';

const WARM_BASE = 'http://127.0.0.1:4096';
const INTERNAL_HEADER = 'x-aiale-internal-token';

// The 9 wired viewer routes (mirror of tmp/phase26/capture-parity.py ROUTES).
// Query strings matter: the cache key is `profile|route|pathname|search`.
const WARM_URLS: string[] = [
  '/api/mutations',
  '/api/mutations?experiment=TFMN1',
  '/api/mutations?registry=breseq_483a96084b',
  '/api/growth-series',
  '/api/library-variants',
  '/api/barcode-counts',
  '/api/dgoa-alleles',
  '/api/mutations-stats',
  '/api/plate-design/factors',
];

type RouteModule = { GET: (req: NextRequest) => Promise<unknown> };
const ROUTE_LOADERS: Record<string, () => Promise<RouteModule>> = {
  '/api/mutations': () => import('./app/api/mutations/route'),
  '/api/growth-series': () => import('./app/api/growth-series/route'),
  '/api/library-variants': () => import('./app/api/library-variants/route'),
  '/api/barcode-counts': () => import('./app/api/barcode-counts/route'),
  '/api/dgoa-alleles': () => import('./app/api/dgoa-alleles/route'),
  '/api/mutations-stats': () => import('./app/api/mutations-stats/route'),
  '/api/plate-design/factors': () => import('./app/api/plate-design/factors/route'),
};

function withProfile(url: string, profile: 'full' | 'public'): string {
  return `${url}${url.includes('?') ? '&' : '?'}profile=${profile}`;
}

export function register(): void {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  // Same static-mode check as src/lib/dataSource.ts (IS_STATIC): static
  // builds serve prebaked artifacts and must never touch live API or DB.
  if (process.env.NEXT_PUBLIC_STATIC === '1') return;
  // Never warm during a build pass — only on an actual server start.
  if (process.env.NEXT_PHASE === 'phase-production-build') return;
  if (process.env.AIALE_WARMUP === '0') return;
  const g = globalThis as typeof globalThis & { __aialePayloadWarmup?: boolean };
  if (g.__aialePayloadWarmup) return;
  g.__aialePayloadWarmup = true;
  void warmPayloadCache();
}

async function warmPayloadCache(): Promise<void> {
  const started = Date.now();
  try {
    const { NextRequest } = await import('next/server');
    const internalToken = process.env.AIALE_INTERNAL_FULL_TOKEN || '';
    const profile: 'full' | 'public' = internalToken ? 'full' : 'public';
    const headers: Record<string, string> = internalToken
      ? { [INTERNAL_HEADER]: internalToken }
      : {};
    const loaders = new Map<string, () => Promise<RouteModule>>();
    let warmed = 0;
    for (const url of WARM_URLS) {
      const path = url.split('?')[0];
      let loader = loaders.get(path);
      if (!loader) {
        loader = ROUTE_LOADERS[path];
        loaders.set(path, loader);
      }
      try {
        const mod = await loader();
        // Invoke the real handler: it runs cachedViewerPayload(route, req,
        // producer), populating memory + disk tiers with the byte-identical
        // payload. The returned NextResponse is discarded.
        await mod.GET(new NextRequest(WARM_BASE + withProfile(url, profile), { headers }));
        warmed++;
      } catch (err) {
        console.warn(`[payload-warmup] ${url} failed (non-fatal):`, err);
      }
    }
    console.log(`[payload-warmup] warmed ${warmed}/${WARM_URLS.length} ${profile} routes in ${Date.now() - started}ms`);
  } catch (err) {
    console.warn('[payload-warmup] aborted (non-fatal):', err);
  }
}