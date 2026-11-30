#!/usr/bin/env node
/**
 * serve-static.mjs — zero-dependency static server for the KIND app deployment.
 *
 * KIND*AI (kbaseincubator/kb2-kind-singleuser) launches this through the app
 * manifest kind/aiale-viewer.json:
 *
 *   node kind/serve-static.mjs {port} --root-path {proxy_path} --dir out
 *
 * It serves the static export (out/) under the hub proxy prefix (root-path):
 * a request to /user/<you>/proxy/<port>/_next/x.js maps to out/_next/x.js.
 * It binds loopback only — the hub's jupyter-server-proxy is the intended front
 * door (ADR-0010: everything behind the proxy runs as the hub user).
 *
 * Behavior:
 *   - files under the prefix are served with the correct Content-Type
 *   - HTML is `Cache-Control: no-cache`; hashed /_next/ assets are immutable
 *   - unknown extensionless paths fall back to index.html (SPA routing);
 *     unknown file-like paths (with an extension) get 404
 *   - single byte-range requests are honored (206) so the browser SQLite
 *     (HTTPVFS db under out/db/) works through the proxy
 *   - path traversal outside the served dir is rejected
 */
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
  '.csv': 'text/csv; charset=utf-8',
  '.gz': 'application/gzip',
};

function fail(msg) {
  console.error(`serve-static: ${msg}`);
  process.exit(2);
}

function parseArgs(argv) {
  const flags = { '--root-path': '/', '--dir': 'out' };
  let port;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (Object.hasOwn(flags, a)) {
      const v = argv[++i];
      if (v === undefined) fail(`missing value for ${a}`);
      flags[a] = v;
    } else if (a === '--help' || a === '-h') {
      console.log('usage: node serve-static.mjs <port> --root-path <prefix> --dir <dir>');
      process.exit(0);
    } else if (port === undefined) {
      port = Number(a);
    } else {
      fail(`unexpected argument: ${a}`);
    }
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    fail('first argument must be a TCP port (1-65535)');
  }
  let rootPath = flags['--root-path'] || '/';
  if (!rootPath.startsWith('/')) rootPath = `/${rootPath}`;
  if (rootPath.length > 1) rootPath = rootPath.replace(/\/+$/, '');
  return { port, rootPath, dir: flags['--dir'] };
}

const { port, rootPath, dir } = parseArgs(process.argv.slice(2));
const root = path.resolve(dir);

function send(res, status, headers, body) {
  res.writeHead(status, headers);
  res.end(body);
}

function notFound(res) {
  send(res, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'not found');
}

function pipeFile(res, filePath, start, length) {
  const stream = createReadStream(filePath, start === undefined ? undefined : { start, end: start + length - 1 });
  stream.on('error', (err) => {
    console.error(`serve-static: read error for ${filePath}: ${err.message}`);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('internal error');
  });
  stream.pipe(res);
}

async function handle(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send(res, 405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' }, 'method not allowed');
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
  } catch {
    send(res, 400, { 'content-type': 'text/plain; charset=utf-8' }, 'bad request');
    return;
  }
  // Strip the hub proxy prefix; anything outside it is not served here.
  if (rootPath !== '/') {
    if (pathname === rootPath) pathname = '/';
    else if (pathname.startsWith(`${rootPath}/`)) pathname = pathname.slice(rootPath.length);
    else {
      notFound(res);
      return;
    }
  }
  let rel = pathname.replace(/^\/+/, '');
  if (rel === '') rel = 'index.html';
  let filePath = path.resolve(root, rel);
  if (filePath !== root && !filePath.startsWith(root + path.sep)) {
    send(res, 403, { 'content-type': 'text/plain; charset=utf-8' }, 'forbidden');
    return;
  }
  let st = await stat(filePath).catch(() => null);
  if (st?.isDirectory()) {
    // trailingSlash export: directories map to their index.html
    filePath = path.join(filePath, 'index.html');
    st = await stat(filePath).catch(() => null);
  }
  if (!st?.isFile()) {
    // SPA fallback for extensionless paths; file-like misses are a real 404.
    if (rel.split('/').pop().includes('.')) {
      notFound(res);
      return;
    }
    filePath = path.join(root, 'index.html');
    st = await stat(filePath).catch(() => null);
    if (!st?.isFile()) {
      notFound(res);
      return;
    }
  }
  const ext = path.extname(filePath).toLowerCase();
  const headers = {
    'content-type': MIME[ext] || 'application/octet-stream',
    'cache-control': ext === '.html' || !rel.startsWith('_next/') ? 'no-cache' : 'public, max-age=31536000, immutable',
    'accept-ranges': 'bytes',
    'content-length': st.size,
  };
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (m && (m[1] !== '' || m[2] !== '')) {
      let start;
      let end;
      if (m[1] === '') {
        const suffix = Number(m[2]);
        start = Math.max(0, st.size - suffix);
        end = st.size - 1;
      } else {
        start = Number(m[1]);
        end = m[2] === '' ? st.size - 1 : Math.min(Number(m[2]), st.size - 1);
      }
      if (st.size === 0 || start >= st.size || start > end) {
        send(res, 416, { 'content-range': `bytes */${st.size}`, 'content-type': headers['content-type'] }, '');
        return;
      }
      headers['content-range'] = `bytes ${start}-${end}/${st.size}`;
      headers['content-length'] = end - start + 1;
      res.writeHead(206, headers);
      if (req.method === 'HEAD') res.end();
      else pipeFile(res, filePath, start, end - start + 1);
      return;
    }
    // Unparsable Range header: ignore it and serve the full body (RFC 9110).
  }
  res.writeHead(200, headers);
  if (req.method === 'HEAD') res.end();
  else pipeFile(res, filePath);
}

const server = createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error(`serve-static: ${err && err.stack ? err.stack : err}`);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('internal error');
  });
});

server.listen(port, '127.0.0.1', () => {
  const prefix = rootPath === '/' ? '/' : `${rootPath}/`;
  console.log(`serving ${dir} at http://127.0.0.1:${port}${prefix}`);
});
