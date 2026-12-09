# KIND app package — AI-ALE LIMS Data Viewer

Optional deployment artifacts for running the viewer's static export (`out/`)
as an authenticated in-pod companion on the KBase hub
(`https://hub.berdl.kbase.us`):

- `aiale-viewer.json` — KIND app plugin manifest (shape per
  `kbaseincubator/kb2-kind-singleuser` README §6 / `plugins/diaspora.json`).
- `serve-static.mjs` — zero-dependency Node static server used as the app's
  `launch.cmd`. Binds loopback only; the hub's jupyter-server-proxy is the
  front door. Serves `out/` under the `{proxy_path}` prefix with SPA fallback,
  correct MIME types, `no-cache` for HTML, and byte-range (206) support for
  the HTTPVFS database under `out/db/`.
- `README.md` — this file.

This package is not the public portal path. The dynamic, anonymous-capable
Gen2 portal is documented in [`docs/gen2-portal.md`](../docs/gen2-portal.md)
and [`deploy/gen2/README.md`](../deploy/gen2/README.md). Nothing in this
package is a runtime dependency of the viewer or the dynamic image: KIND serves
the already-built static `out/` directory. The root `Dockerfile` is for the
Gen2 dynamic server, not this static package.

## 1. Access and static-data boundary

KIND is an **authenticated in-pod companion**. The hub proxy admits the
server's own user/admin/service; it does not make an anonymous public portal.
The static server itself does not perform per-request KBase user
authorization, and every byte in `out/` is retrievable by anyone who can reach
that static app.

Static builds are public-only by construction:

- they do not call `/api/auth/session` or any other viewer server API;
- the browser does not read KBase cookies or call auth2 for the viewer's
  identity;
- there is no server-side approved-list decision, manual username approval, or
  browser `localStorage` switch into a protected full mode;
- the selected release profile is fixed at build time. A `full`-profile static
  bundle is a fixed data publication, **not** per-user authorization; anyone
  who can fetch that bundle can retrieve its full data.

The public/full authorization boundary belongs to the dynamic Gen2 server.
Do not use a KIND static bundle to simulate or replace it. For a public
companion, build `--profile trimmed`; a `full` static target requires its own
explicit data-redistribution approval and must not be described as a protected
full view.

The old client-side KBase badge/approved-list and CORS description is
historical and is not a security model. The legacy `src/lib/kbaseAuth.ts`
helper is not the Gen2 server auth path; current server authorization lives
under `src/lib/server/` and is documented in
[`docs/gen2-portal.md`](../docs/gen2-portal.md).

## 2. Build the static export

Use the existing release flow (reference only — never run a deploy or
registration step from this package):

```bash
# Run from a static/static-dev checkout, not this dynamic branch.
ops/static-release.sh --profile trimmed --target kind \
  --root-path '/user/<you>/proxy/<port>'
```

`--target kind --root-path <prefix>` bakes the hub proxy prefix as the export
base path so asset URLs line up with what the proxy forwards. The exact prefix
is the `{proxy_path}` KIND assigns at launch
(`/user/<you>/proxy/<port>/`, ports 8800–8899; `singleton: true` keeps it
stable per server) — see `docs/README.md` §5 and §8.
The static lineage's `ops/static-release.sh` prepares and validates `out/`; it does not register or
deploy a KIND app.

Local smoke test of the server (no KIND needed):

```bash
node kind/serve-static.mjs 8899 --root-path /user/test/proxy/8899 --dir out &
curl -sI http://127.0.0.1:8899/user/test/proxy/8899/            # 200 text/html, cache-control: no-cache
curl -sI http://127.0.0.1:8899/user/test/proxy/8899/data/manifest.json  # 200 application/json
curl -sI -H 'Range: bytes=0-99' http://127.0.0.1:8899/user/test/proxy/8899/db/lims.db  # 206 + Content-Range
curl -sI http://127.0.0.1:8899/user/test/proxy/8899/missing.js  # 404
curl -sI http://127.0.0.1:8899/user/test/proxy/8899/some/view   # 200 index.html (SPA fallback)
```

## 3. Register the optional app on the hub

The PR is opened by the repository owner; this package never pushes or opens
PRs itself:

1. Fork/branch `kbaseincubator/kb2-kind-singleuser`.
2. Add `kind/aiale-viewer.json` from this repo as
   `plugins/aiale-viewer.json` (the checkout's `plugins/` directory is the
   default app set — README §6).
3. Open the PR. **This is a human action and is separate from the Gen2
   ingress/gallery change.**
4. After merge, on the hub run `kind install aiale-viewer` to register the
   overlay copy, then launch the app from the KIND workbench.

The app is then served at:

```text
https://hub.berdl.kbase.us/user/<you>/proxy/<port>/
```

KIND registration is optional and is not a prerequisite for the Gen2 public
portal. The public portal's gallery entry must point to
`https://gen2.kbase.us/portals/<slug>/`, not this in-pod URL.