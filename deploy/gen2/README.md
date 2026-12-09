# Gen2 dynamic portal — container build/run contract

This directory packages the dynamic Next.js portal for
`https://gen2.kbase.us/portals/<slug>/`. It is not the static ModelSEED export
path and it does not register a KIND app. Architecture, authorization,
verification, and pivot criteria are in
[`docs/gen2-portal.md`](../../docs/gen2-portal.md).

All commands below are examples for an authorized operator. The packaging
increment did not build an image, start a service, or deploy anything.

## 1. Artifact and security contract

The image contains:

- the Next.js server build and production dependencies;
- the verified trimmed `public/data` artifact, including
  `public/data/manifest.json` with `profile: "trimmed"`;
- no full or public runtime SQLite database;
- no `public/db`, HTTPVFS database, env file, or auth/dev/internal token.

`deploy/gen2/verify-artifacts.mjs` runs before `next build` and fails the image
build unless the manifest exists and is trimmed and no `.db`, `.sqlite`,
`.sqlite3` (including SQLite WAL/SHM/journal variants) or symlink exists under
`public/`. `.dockerignore` independently excludes runtime data, `out/`,
`.local/`, logs, env files, and DB artifacts while retaining `public/data`.

Full and public SQLite are runtime inputs. They must be different files, not
symlinks/hard links to one another, and mounted read-only outside `public/` and
outside the image. Read-only mounts protect the files from writes; they do not
replace server-side authorization.

## 2. Build-time contract

`NEXT_PUBLIC_*` values are compiled into the application. In particular,
`NEXT_PUBLIC_BASE_PATH=/portals/<slug>` controls Next.js `basePath` and
`assetPrefix` in server mode. Use no trailing slash.

| Build arg | Required value/meaning |
|---|---|
| `NEXT_PUBLIC_BASE_PATH` | `/portals/<slug>`; exact external path prefix |
| `NEXT_PUBLIC_VIEWER_VERSION` | Viewer version, normally `package.json` version |
| `NEXT_PUBLIC_GIT_COMMIT` | Full source commit being packaged |
| `NEXT_PUBLIC_DEPLOYMENT_CHANNEL` | `dynamic` for Gen2; `server` is appropriate for local simulation |
| `NEXT_PUBLIC_DEPLOYMENT_BRANCH` | Source/release branch, for example `ui-reorg` or `dynamic` |

Do not pass tokens, cookies, database URLs, or other secrets as build args.
They remain visible in build configuration/history and are not needed.

Example from the repository root (replace every placeholder):

```bash
VERSION="$(node -p 'require("./package.json").version)"
COMMIT="$(git rev-parse HEAD)"
SLUG="aiale-dev"
IMAGE="<registry>/<repository>/ai-ale-viewer"

docker build \
  --build-arg NEXT_PUBLIC_BASE_PATH="/portals/${SLUG}" \
  --build-arg NEXT_PUBLIC_VIEWER_VERSION="${VERSION}" \
  --build-arg NEXT_PUBLIC_GIT_COMMIT="${COMMIT}" \
  --build-arg NEXT_PUBLIC_DEPLOYMENT_CHANNEL="dynamic" \
  --build-arg NEXT_PUBLIC_DEPLOYMENT_BRANCH="ui-reorg" \
  --tag "${IMAGE}:${VERSION}-${COMMIT}" \
  --file Dockerfile \
  .
```

**Changing the slug requires a rebuild.** Changing runtime
`NEXT_PUBLIC_BASE_PATH` cannot repair already-compiled client URLs or the
Next.js server base path. Rebuild after a slug change and update ingress,
health checks, dev-cookie path expectations, and the gallery together.

The build context must contain the verified trimmed `public/data`. A host-side
artifact-check failure caused by an existing `public/db` is intentional: prepare
a clean/authorized artifact context rather than deleting or moving runtime data
just to make the check pass. The Docker build excludes `public/db` through
`.dockerignore` and verifies the actual context it receives.

## 3. Runtime environment contract

The image sets `NODE_ENV=production`, `PORT=3000`, `HOSTNAME=0.0.0.0`,
`SQLITE_PATH=/data/full/lims_indexed.db`,
`SQLITE_PATH_PUBLIC=/data/public/lims_TFMN1_indexed.db`,
`VIEWER_PAYLOAD_DISK=0`, and `AIALE_WARMUP=0`, and starts Next directly as the
unprivileged `node` user (no `npx` wrapper).

| Variable | Public production contract |
|---|---|
| `SQLITE_PATH` | Required full DB path, normally `/data/full/lims_indexed.db`; read-only mount |
| `SQLITE_PATH_PUBLIC` | Required public/trimmed DB path, normally `/data/public/lims_TFMN1_indexed.db`; separate read-only mount |
| `VIEWER_PAYLOAD_DISK` | Required `0`; do not write payload caches into the image/container filesystem |
| `AIALE_WARMUP` | Required `0`; no unauthenticated startup path to full data |
| `AIALE_INTERNAL_FULL_TOKEN` | **Unset** in public production; build/ops-only credential |
| `AIALE_DEV_ACCESS_ENABLED` | **Unset** in public production; explicit owner decision on `aiale-dev` |
| `AIALE_DEV_ACCESS_TOKEN` | **Unset** unless dev access is explicitly enabled; high-entropy runtime secret |
| `AIALE_COOKIE_SECURE` | `1` for external HTTPS dev sessions; may be unset for local HTTP |
| `AIALE_ALLOW_DB_CONFIG` | Unset/`0`; local diagnostic opt-in only, never public production |

The runtime copies the build metadata env values for introspection, but they
are not a supported way to relocate the portal. Build with the correct values.

## 4. Read-only run example

Prepare separate host directories containing the accepted full and trimmed
SQLite snapshots. The filenames below are examples matching the environment
contract. Then run (replace image and host paths):

```bash
IMAGE="<registry>/<repository>/ai-ale-viewer:<version>-<commit>"

docker run --rm \
  --name aiale-gen2 \
  --publish 127.0.0.1:3000:3000 \
  --env SQLITE_PATH=/data/full/lims_indexed.db \
  --env SQLITE_PATH_PUBLIC=/data/public/lims_TFMN1_indexed.db \
  --env VIEWER_PAYLOAD_DISK=0 \
  --env AIALE_WARMUP=0 \
  --mount type=bind,src=/srv/aiale/full,dst=/data/full,readonly \
  --mount type=bind,src=/srv/aiale/public,dst=/data/public,readonly \
  "${IMAGE}"
```

Do not add the dev/internal token variables to the public production command.
If the orchestrator supports read-only root filesystems, it may additionally
harden the container; any writable temporary/cache location must be explicit
and must not contain a database or token. Kubernetes/Docker secrets, when
needed for an approved dev/internal use, are runtime inputs only.

The KBase service should target container port 3000. TLS and external exposure
belong to the KBase ingress, not a second web server in this image.

## 5. Health and smoke checks

The public readiness endpoint is:

```text
GET https://gen2.kbase.us/portals/<slug>/api/health?profile=public
```

Example:

```bash
BASE="https://gen2.kbase.us/portals/aiale-dev"
curl --fail --silent --show-error "${BASE}/api/health?profile=public"
curl --fail --silent --show-error "${BASE}/api/auth/session"
curl --silent --output /tmp/aiale-full-health.json --write-out '%{http_code}\n' \
  "${BASE}/api/health?profile=full"
```

Expected public health is HTTP 200 with `status:"ok"` and `db.ok:true` when the
trimmed DB is ready; public output omits paths and raw driver errors. Anonymous
session discovery is `{"status":"anonymous"}` when no KBase cookies are sent.
Anonymous full health must be HTTP `403` and must not disclose DB information.
Also fetch the portal HTML and a referenced JS asset to confirm they resolve
under `/portals/<slug>/`.

For a local image smoke test (not a deployment), inspect the runtime identity
and artifact boundary:

```bash
docker run --rm --entrypoint id "${IMAGE}"
# uid/gid must be the non-root node user, not 0.

docker run --rm --entrypoint sh "${IMAGE}" -c \
  'test ! -e /app/public/db && test -f /app/public/data/manifest.json && ! find /app/public -type f \( -name "*.db" -o -name "*.sqlite" -o -name "*.sqlite3" \) | grep -q .'
```

Inspect the deployed container's mounts as well: both DB mounts must be
read-only (`"RW": false` in Docker inspect output), and the paths must be
distinct files.

## 6. Authentication and data access

- The browser calls only the same-origin session endpoint. Viewer JavaScript
  does not read KBase cookies or call auth2.
- The server reads `kbase_session`, falling back to
  `kbase_session_backup` only when the primary is absent or definitively
  rejected. It validates the raw token with auth2 and consults the server-only
  approved list.
- Public requests default to `profile=public` and never call auth2. Full
  requests are authorized before the full handler, DB, or cache. Anonymous or
  unapproved full access is `403`; auth2 unavailability is `503` while public
  remains available.
- A valid developer session or the build/ops internal token can authorize full
  access without an approved KBase user. Public production leaves both
  mechanisms unset.

See [`docs/gen2-portal.md`](../../docs/gen2-portal.md) for exact response
shapes, cookie precedence, client state transitions, and revocation semantics.

## 7. Developer enablement

For an explicitly approved `aiale-dev` deployment, inject both values at
runtime:

```bash
--env AIALE_DEV_ACCESS_ENABLED=1 \
--env AIALE_DEV_ACCESS_TOKEN \
--env AIALE_COOKIE_SECURE=1
```

Here `AIALE_DEV_ACCESS_TOKEN` is inherited from the operator's protected
environment/secret mechanism; it is not written into the command or image. The
endpoint returns `404` unless both variables are configured. Users open
`?dev=1`, POST the token, and receive a 15-minute HttpOnly/SameSite=Strict,
path-scoped cookie. Logout uses `DELETE /portals/<slug>/api/auth/dev`.

Do not use the dev mechanism as a multi-replica production login. Its sessions
are process-local and restart-sensitive. `aiale` public production must not set
these variables.

## 8. Internal build/ops token

`AIALE_INTERNAL_FULL_TOKEN` authorizes full requests carrying
`x-aiale-internal-token`. Static release, prebake, parity, and source
verification use it with explicit `profile=full`; a missing token is a hard
error, not a reason to read public data. The static lineage's bounded release
server receives an ephemeral token from its own release tooling; those static
wrappers are not part of this branch's ops surface.

The public portal leaves this variable unset. Never expose it through
`NEXT_PUBLIC_*`, bake it into the image, send it from a browser, or log the
header. Store/inject it as a runtime secret and rotate it through the owning
ops/deployment mechanism.

## 9. Cache, revocation, and logs

KBase positive validation is cached per process for 15 seconds, keyed by
SHA-256(token), bounded to about 512 entries. Only username/approved state is
stored. `/api/auth/session` bypasses this cache and evicts a now-rejected
current credential. Without that session call, a direct full API can retain a
previously cached authorization for at most the remaining 15-second TTL.
Multi-replica caches are independent. Remove the cache if KBase requires
immediate direct-API revocation.

Viewer payload cache keys include the profile; `VIEWER_PAYLOAD_DISK=0` disables
the disk tier in the portal. Ingress must not shared-cache `/api/auth/*` or
authenticated full API responses. Auth/session responses use `no-store`.

Configure application, ingress, and platform logging to redact or omit
`Cookie`, `Set-Cookie`, `Authorization`, `x-aiale-internal-token`, dev-token
request bodies, and auth2 response bodies. Do not enable header/body logging on
auth routes. Keep all tokens out of URLs, CI output, shell history, image
metadata, screenshots, and tickets.

## 10. KBase ingress and gallery

KBase owners must configure and verify:

1. `https://gen2.kbase.us/portals/<slug>/` routes to service port 3000 with the
   path prefix and query string preserved. No prefix-stripping rewrite.
2. HTTPS is same-origin; browser cookies reach the server; forwarded host and
   protocol headers support the same-origin guard; auth2 egress is allowed.
3. `/api/auth/*` and full API responses bypass shared caches. A cached public
   response must never be reused for an authorized full request.
4. The AI-ALE gallery entry launches the KBase portal. Remove the external
   ModelSEED `url` override or set the same-origin
   `https://gen2.kbase.us/portals/<slug>/` URL.
5. Exact slug, registry, port, replicas, full-data hosting, auth2 limits,
   15-second cache policy, and change owners are recorded before release.

The ModelSEED static URL remains a separate release surface. KIND is not the
anonymous public portal path.

## 11. Verification checklist

Run the integrated checks after all code increments land; use separately
authorized build/runtime operations for the container and live portal.

- [ ] `node deploy/gen2/verify-artifacts.mjs` in the prepared build context.
- [ ] Build with the exact `/portals/<slug>` base path and inspect the image as
      non-root with no DB/`public/db`/env/token material.
- [ ] Start with distinct read-only full/public mounts and confirm both mounts
      are read-only in runtime inspection.
- [ ] Public health is 200 and redacted; anonymous full health is `403`; session
      JSON contains no token, list, or email.
- [ ] HTML, JS assets, session, dev route, and APIs work under the base path.
- [ ] SSR HTML contains no full table names/data; public config/health contain
      no absolute paths, MySQL details, or raw driver errors.
- [ ] Exercise anonymous, unapproved, approved, stale-cookie, logout/expiry,
      auth2 outage, dev disabled/enabled, and internal-token cases from the
      matrix in [`docs/gen2-portal.md`](../../docs/gen2-portal.md).
- [ ] Confirm public/full cache bodies and ETags differ and ingress does not
      shared-cache auth/full responses.
- [ ] Confirm the gallery URL and prefix-preserving ingress.
- [ ] Preserve static-release checks separately; static builds remain
      public-only and are not evidence of dynamic portal authorization.

## 12. Rollback

Before deployment, record the image digest, build args (especially slug/base
path), source commit, DB snapshot identities, and prior ingress/gallery
configuration. Roll back by restoring the previous image and ingress/gallery
configuration through the authorized KBase/deployment mechanism. Do not move a
full DB into `public/`, rebuild only HTML to change slugs, or copy artifacts
back over source data.

The DB mounts are read-only inputs and there is no DB migration in this
contract, so rollback does not require a database restore. If the portal has not
yet launched, rollback means withdrawing the new route and restoring the prior
gallery destination. After rollback, repeat public health, session, base-path,
and gallery checks.