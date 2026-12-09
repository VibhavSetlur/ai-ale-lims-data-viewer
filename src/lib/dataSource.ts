/**
 * dataSource.ts — single point that decides where the viewer's data comes from.
 *
 * SERVER mode (default, NEXT_PUBLIC_STATIC !== '1'): pass through to the live
 *   /api/* routes exactly as before. Full feature set (raw table browser, export).
 *
 * STATIC mode (NEXT_PUBLIC_STATIC === '1', the modelseed.org/annotation build):
 *   there is no Node server, so /api/* does not exist. We instead serve the
 *   pre-baked artifacts under <basePath>/data/ (public/trimmed snapshot) or
 *   <basePath>/data-full/ (full snapshot, same shape) that `scripts/prebake.mjs`
 *   wrote. We map the known curated-view API URLs to baked file keys and fetch
 *   those. Endpoints that need live SQL (raw data browser, distinct, export) are
 *   not available in static mode; callers gate on `IS_STATIC` before using them.
 *
 * In static mode there are TWO baked snapshots and the page defaults to the
 * trimmed one; a five-click gesture on the header badge flips
 * `staticDataMode` (see dataMode.ts) and every fetch below follows it.
 *
 * RAM: static mode loads ONE artifact at a time (the active experiment), so the
 * browser never holds more than a single experiment's decoded JSON.
 */
export const IS_STATIC = process.env.NEXT_PUBLIC_STATIC === '1';

// Prefix every asset/data URL with the deploy base path so the same build works
// under modelseed.org/annotation/projects/aiale/ (set at build time).
export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || '';

// In static builds the mode is owned by dataMode.ts (which imports this module);
// it pushes the current mode here so the snapshot fetchers stay in sync without
// a circular import. Default is the public/trimmed snapshot.
export type StaticDataMode = 'trim' | 'full';
let staticDataMode: StaticDataMode = 'trim';
const manifestPromises = new Map<StaticDataMode, Promise<Manifest>>();
export function setStaticDataMode(mode: StaticDataMode): void { staticDataMode = mode; }
export function getStaticDataMode(): StaticDataMode { return staticDataMode; }
const dataDir = () => `${BASE_PATH}/${staticDataMode === 'full' ? 'data-full' : 'data'}`;
export const staticDataModeDir = (mode: StaticDataMode) => `${BASE_PATH}/${mode === 'full' ? 'data-full' : 'data'}`;

type ManifestEntry = { file: string; gz: string; bytes: number; gzBytes: number; hash: string };
type Manifest = { generatedAt: string; source: string; profile?: string; target?: string; basePath?: string; snapshot: { path?: string; sha256?: string; bytes?: number; at?: string; tableCounts?: Record<string, number> }; files: Record<string, ManifestEntry> };

function loadManifest(): Promise<Manifest> {
  const mode = staticDataMode;
  let promise = manifestPromises.get(mode);
  if (!promise) {
    const dir = dataDir();
    promise = fetch(`${dir}/manifest.json`, { cache: 'no-cache' }).then(r => {
      if (!r.ok) throw new Error(`manifest.json -> HTTP ${r.status}`);
      return r.json();
    });
    manifestPromises.set(mode, promise);
  }
  return promise;
}

// Map a live API URL (the strings the components already use) to a baked key.
// Returns null when the URL has no static equivalent (server-only endpoint).
function apiUrlToKey(apiUrl: string): string | null {
  // strip a leading basePath if present, then a leading slash
  let u = apiUrl;
  if (BASE_PATH && u.startsWith(BASE_PATH)) u = u.slice(BASE_PATH.length);
  if (!u.startsWith('/api/')) return null;

  const [pathPart, query = ''] = u.replace(/^\/api\//, '').split('?');
  const params = new URLSearchParams(query);

  if (pathPart === 'mutations') {
    // Custom registry queries can't be pre-baked (would need every combo); static
    // mode uses the complete payload and filters the selected experiment locally.
    return 'mutations__all';
  }
  if (pathPart === 'growth-series') return 'growth-series__all';
  if (pathPart === 'mutations-stats') return 'mutations-stats';
  if (pathPart === 'barcode-counts') return 'barcode-counts';
  if (pathPart === 'library-variants') return 'library-variants';
  if (pathPart === 'dgoa-alleles') return 'dgoa-alleles';
  if (pathPart === 'plate-design/factors') return 'plate-design-factors';
  if (pathPart === 'tables') return 'tables';
  if (pathPart === 'mirror-info') return 'mirror-info';
  if (pathPart === 'config') return 'config';
  // data/[table], distinct/[table], export/[table], health -> server only
  return null;
}

async function fetchBakedArtifact(entry: ManifestEntry): Promise<Response> {
  const version = entry.hash ? `?v=${entry.hash}` : '';
  // Prefer the gzip artifact when the browser can decompress it: prebake writes
  // both, and the trimmed mutations payload drops from 3.16 MB to 504 KB. The
  // plain file remains the fallback for older browsers and for hosts that
  // already serve the .json with Content-Encoding.
  if (entry.gz && typeof DecompressionStream !== 'undefined') {
    try {
      const gzResponse = await fetch(`${dataDir()}/${entry.gz}${version}`);
      if (gzResponse.ok) {
        const bytes = await gzResponse.arrayBuffer();
        const text = await new Response(
          new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')),
        ).text();
        return new Response(text, { status: 200, headers: { 'content-type': 'application/json' } });
      }
    } catch {
      // fall through to the plain artifact
    }
  }
  return fetch(`${dataDir()}/${entry.file}${version}`);
}

/**
 * Drop-in replacement for `fetch('/api/...')` used by the curated views.
 * In server mode it is a plain fetch. In static mode it resolves the baked file.
 */
export async function fetchData(apiUrl: string, init?: RequestInit): Promise<Response> {
  if (!IS_STATIC) {
    return fetch(BASE_PATH ? `${BASE_PATH}${apiUrl}` : apiUrl, init);
  }
  const key = apiUrlToKey(apiUrl);
  if (!key) {
    // Server-only endpoint requested in static mode. Return an empty-ish 200 so
    // callers degrade gracefully rather than throwing.
    return new Response(JSON.stringify({ error: 'unavailable in static build', static: true }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }
  const manifest = await loadManifest();
  const entry = manifest.files[key];
  if (!entry) {
    return new Response(JSON.stringify({ error: `no baked artifact for ${key}` }), {
      status: 404, headers: { 'content-type': 'application/json' },
    });
  }
  const response = await fetchBakedArtifact(entry);
  if (!response.ok || !key.match(/^(mutations__all|growth-series__all)$/)) return response;
  // The complete global payload is baked once. Filter it client-side for static
  // experiment selections instead of requiring one expensive artifact per assay.
  const query = new URLSearchParams(apiUrl.split('?')[1] || '');
  const experiment = query.get('experiment');
  if (!experiment) return response;
  const payload = await response.json();
  if (key === 'mutations__all') {
    payload.samples = (payload.samples || []).filter((row: { experiment?: string }) => row.experiment === experiment);
    const sampleIds = new Set(payload.samples.map((row: { id: string }) => row.id));
    payload.mutations = (payload.mutations || []).map((row: { values?: Record<string, number>; providedIn?: string[] }) => ({
      ...row,
      values: Object.fromEntries(Object.entries(row.values || {}).filter(([id]) => sampleIds.has(id))),
      providedIn: row.providedIn?.filter(id => sampleIds.has(id)),
    })).filter((row: { values?: Record<string, number> }) => Object.keys(row.values || {}).length > 0);
    payload.experiments = [experiment];
  } else {
    payload.lineages = (payload.lineages || []).filter((row: { experiment?: string }) => row.experiment === experiment);
  }
  return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
}
