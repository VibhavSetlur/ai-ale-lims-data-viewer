# KIND app deployment package — AI-ALE LIMS Data Viewer

Deployment artifacts for running the viewer's static export (`out/`) as a
KIND\*AI app on the KBase hub (`https://hub.berdl.kbase.us`):

- `aiale-viewer.json` — KIND app plugin manifest (shape per
  `kbaseincubator/kb2-kind-singleuser` README §6 / `plugins/diaspora.json`).
- `serve-static.mjs` — zero-dependency Node static server used as the app's
  `launch.cmd`. Binds loopback only; the hub's jupyter-server-proxy is the
  front door. Serves `out/` under the `{proxy_path}` prefix with SPA fallback,
  correct MIME types, `no-cache` for HTML, and byte-range (206) support for
  the HTTPVFS database under `out/db/`.
- `README.md` — this file.

Nothing here is a runtime dependency of the viewer itself: the app serves the
built `out/`, and the viewer only treats the KIND origin specially for
client-side identity detection (`src/lib/kbaseAuth.ts`). The frozen `deploy/`,
`ops/`, `scripts/`, and manifest surfaces are untouched.

## 1. Build the static export

Use the existing release flow (reference only — never run a deploy step from
this package):

```bash
# from the repo root, on the static release source branch
ops/static-release.sh --profile full --target kind --root-path '/user/<you>/proxy/<port>'
```

`--target kind --root-path <prefix>` bakes the hub proxy prefix as the export
base path so asset URLs line up with what the proxy forwards. The exact prefix
is the `{proxy_path}` KIND assigns at launch (`/user/<you>/proxy/<port>/`,
ports 8800–8899; `singleton: true` keeps it stable per server) — see
`docs/README.md` §5 and §8. Use `--profile trimmed` for the public dataset.
`ops/static-release.sh` only prepares and validates `out/`; it does not
deploy.

Local smoke test of the server (no KIND needed):

```bash
node kind/serve-static.mjs 8899 --root-path /user/test/proxy/8899 --dir out &
curl -sI http://127.0.0.1:8899/user/test/proxy/8899/            # 200 text/html, cache-control: no-cache
curl -sI http://127.0.0.1:8899/user/test/proxy/8899/data/manifest.json  # 200 application/json
curl -sI -H 'Range: bytes=0-99' http://127.0.0.1:8899/user/test/proxy/8899/db/lims.db  # 206 + Content-Range
curl -sI http://127.0.0.1:8899/user/test/proxy/8899/missing.js  # 404
curl -sI http://127.0.0.1:8899/user/test/proxy/8899/some/view   # 200 index.html (SPA fallback)
```

## 2. Register the app on the hub (PR is opened by the repository owner)

1. Fork/branch `kbaseincubator/kb2-kind-singleuser`.
2. Add `kind/aiale-viewer.json` from this repo as `plugins/aiale-viewer.json`
   (the checkout's `plugins/` directory is the default app set — README §6).
3. Open the PR. **This package never pushes or opens PRs itself; the PR is
   the repository owner's action.**
4. After merge, on the hub run `kind install aiale-viewer` to register the
   overlay copy, then launch the app from the KIND workbench.

The app is then served at:

```text
https://hub.berdl.kbase.us/user/<you>/proxy/<port>/
```

## 3. Identity and gating behavior — and its limits

- The hub proxy forwards all headers and cookies to the proxied port, and
  everything on the server runs as the logged-in user (ADR-0010). KIND itself
  does no per-request authentication.
- The viewer detects identity **client-side**: on mount it calls
  `https://kbase.us/services/auth/api/V2/me` with `credentials: 'include'`
  (`src/lib/kbaseAuth.ts`). The `.kbase.us` session cookie rides along; CORS
  for the hub origin with credentials was verified live on 2026-11-30
  (`access-control-allow-origin: https://hub.berdl.kbase.us`,
  `access-control-allow-credentials: true`).
- Fail-closed: any error, non-200, or a missing `user` field → `null` → the
  header shows "Public view". A signed-in user on the approved list
  (`src/config/approvedUsers.json`, case-insensitive) sees "full view".
  On non-KBase origins (local dev) the cross-origin call fails → public view,
  no breakage. The call intentionally also runs in the static (KIND) build —
  it targets kbase.us, not the viewer's own API.
- **Limitation:** this gating is a client-side view affordance, not a security
  boundary — it can be bypassed with devtools, and per ADR-0010 the app acts
  as the user with their token. Real full-vs-public data scoping requires
  server-side enforcement (ADR-0024, central services). The restricted
  dataset split itself lands in a later increment.
