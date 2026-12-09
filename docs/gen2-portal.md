# Gen2 public portal — architecture, authorization, and deployment

This is the authoritative architecture and verification guide for the dynamic
AI-ALE portal at:

```text
https://gen2.kbase.us/portals/<slug>/
```

The portal is a **dynamic Next.js server**, not a static export and not a
KIND-only deployment. The container/build/run contract is in
[`deploy/gen2/README.md`](../deploy/gen2/README.md). Static ModelSEED releases
remain governed by [`docs/README.md`](README.md); KIND is an optional
authenticated in-pod companion described by [`kind/README.md`](../kind/README.md).

## 1. Decision and trust boundary

- Anonymous visitors, authenticated-but-unapproved visitors, and requests with
  an absent or malformed profile receive the public/trimmed view.
- Only a KBase-verified username on the server-side approved list receives
  full data. The list contains `vibhavsetlur` and is never a browser
  authorization input.
- The browser never reads the KBase token and never calls auth2. The
  same-origin server reads the KBase session cookie and validates the raw token
  with auth2.
- Full-data authorization is server-side and completes before full database or
  payload-cache access. A badge, URL parameter, local-storage value, or client
  route guard is not a data security boundary.
- Full and public SQLite databases are separate files mounted read-only at
  runtime. The full database is never in the image or under `public/`.
- The only data baked into the dynamic image is the verified trimmed
  `public/data` artifact. Its manifest must say `profile: "trimmed"`; the
  image build rejects `public/db` and every SQLite/HTTPVFS database under
  `public/`.

`public` is the request/data-profile name; `trimmed` is the corresponding
publication artifact profile in `public/data/manifest.json`. They describe the
same public data boundary, not two authorization levels.

## 2. Runtime architecture

```text
Browser
  |  same-origin HTTPS; KBase cookie stays in the Cookie request header
  v
KBase Gen2 ingress: /portals/<slug>/... (prefix preserved)
  |
  v
Next.js portal (non-root container, port 3000)
  |             |                         |
  |             |                         +--> verified trimmed public/data
  |             |                             baked into the image
  |             |
  |             +--> profile=public/default --> SQLITE_PATH_PUBLIC
  |                   no auth2 call            read-only trimmed mount
  |
  +--> profile=full --> server authorization
                         | approved/dev/internal only
                         +--> SQLITE_PATH
                              read-only full mount
```

The public and full SQLite configurations must not identify the same file by
resolved path, realpath, or inode. A symlink or hard link is not an acceptable
substitute for separate data. The public profile never inherits `MYSQL_*`
configuration.

`VIEWER_PAYLOAD_DISK=0` in the portal confines payload caching to process
memory. Cache keys include the profile, so public and full bodies/ETags cannot
cross-serve. `AIALE_WARMUP=0` prevents startup work from becoming an
unauthenticated path to full data.

## 3. Request and authorization flow

1. The browser requests the same-origin portal. Viewer JavaScript does not
   read `kbase_session` or call `https://kbase.us/services/auth/api/V2/me`.
   The server reads the cookie from the HTTP `Cookie` header, so this works
   whether the KBase cookie is JavaScript-readable or HttpOnly; it does not
   depend on `document.cookie`. The browser must still send the cookie to the
   same-origin portal, which is a deployment-time ingress/cookie-scope check.
2. `GET /portals/<slug>/api/auth/session` resolves the browser-visible session.
   It returns `Cache-Control: no-store` and exactly one of:

   ```json
   {"status":"anonymous"}
   {"status":"authenticated-unapproved","user":"<name>"}
   {"status":"approved","user":"<name>","actor":"kbase"}
   {"status":"approved","user":"dev","actor":"dev"}
   {"status":"unavailable"}
   ```

   It never returns the token, approved list, email, or raw auth2 payload.
3. Public API requests use `profile=public`; absent or malformed profiles also
   mean public. They do not call auth2.
4. The client requests `profile=full` only after an approved session. A caller
   can still construct that request manually, so the server independently
   authorizes every full request before invoking its handler or touching the
   full DB/cache.
5. Anonymous or authenticated-unapproved full requests receive `403`. An auth2
   outage or malformed auth2 success response produces `503` for full access;
   public data remains available. The internal build/ops token and a valid
   developer session are the only non-KBase full-access paths.
6. A successful KBase check returns only the identity and approval state needed
   for the request. Raw tokens are not returned, logged, or retained as cache
   keys.

### Auth2 request

The server uses the fixed endpoint
`https://kbase.us/services/auth/api/V2/me` with:

- `Authorization: <raw token>` (no `Bearer` prefix);
- `Accept: application/json`;
- `cache: "no-store"` and redirects rejected;
- a 5-second timeout;
- no forwarded browser `Cookie` header.

Only `401` and `403` are definitive token rejections. Network errors, timeouts,
5xx responses, and malformed successful responses are `unavailable`; they must
not fall through to a different cookie or a more privileged identity.

## 4. Cookie precedence

Cookie handling is strict and server-only:

1. A valid `kbase_session` wins even when that user is unapproved. An approved
   backup cookie must not override a valid, unapproved primary identity.
2. `kbase_session_backup` is considered only when the primary cookie is absent
   or auth2 definitively rejects it with `401`/`403`.
3. A timeout, network error, 5xx, or malformed `200` for the primary produces
   `unavailable`; the server does not try the backup to find a better result.
4. No cookies means `anonymous`. Definitively rejected cookies with no valid
   fallback also mean `anonymous`.

The portal does not set or broaden KBase cookie domains. Gen2 ingress must
forward the browser's cookie header and preserve the same-origin deployment
model. The `.kbase.us` backup cookie is a cross-host fallback, not a reason to
weaken the precedence above.

## 5. Browser session states

The dynamic client uses this state machine:

```text
checking -> anonymous
         -> authenticated-unapproved
         -> approved
         -> unavailable
```

- `checking`: render a neutral loading state, make no data requests, and do not
  mount data workspaces.
- `approved`: apply full mode before mounting data views, so the first data
  requests are full and there is no public-to-full flicker.
- `anonymous` and `authenticated-unapproved`: use the public view.
- `unavailable`: keep the public viewer usable and show an honest retry state.
- A transition away from full immediately clears tables, mirror/health
  details, and child viewer state; increments the data epoch; remounts keyed
  views; and sanitizes a restored full-only `activeView` such as `tables`.
- Focus/visibility revalidation is throttled and single-flight. A full API
  `403` triggers session revalidation and clears full state; a `503` enters the
  public-safe `unavailable` state.
- Static builds keep the UI public-only and do not call the session endpoint.
  That does not make a `full`-profile static bundle safe: its baked bytes still
  contain full data. Only `trimmed` static artifacts are public-safe.

The old Snapshot/Full-view approve control, manual username approval, `dev`
client bypass, and `lims:ui:dataMode` / `lims:ui:approvedUser` authorization
model are obsolete. Restored browser storage is never authorization evidence.

## 6. Developer access

Developer access is disabled unless **both** runtime variables are present:

```text
AIALE_DEV_ACCESS_ENABLED=1
AIALE_DEV_ACCESS_TOKEN=<high-entropy secret>
```

When either is missing, the development endpoint returns `404`. Public
production leaves both unset. Enabling them on `aiale-dev` is a separate,
explicit owner decision.

- Open the dialog with `?dev=1`; there is no visible navigation entry and the
  token is never placed in the URL or local storage.
- The token is POSTed to the same-origin development endpoint, compared in
  constant time, and never logged. Failures are throttled.
- Success mints a random 15-minute `aiale_dev_session`. Only its SHA-256 hash is
  held in a bounded, in-memory server map.
- The cookie is HttpOnly, SameSite=Strict, and path-scoped to the portal base
  path. Set `AIALE_COOKIE_SECURE=1` for external HTTPS; local HTTP may leave it
  unset.
- `DELETE /portals/<slug>/api/auth/dev` ends the session. A valid dev session
  is `actor:"dev"` and overrides KBase identity until it ends or expires.
- Sessions are process-local and bounded. Restarting invalidates them; this is
  not a multi-replica production authentication system.

`AIALE_ALLOW_DB_CONFIG` remains off unless a local/full diagnostic session
explicitly needs it. Public config and health responses do not expose absolute
paths, MySQL details, or raw driver errors.

## 7. Internal build/ops token

`AIALE_INTERNAL_FULL_TOKEN` is a separate runtime secret for build and
operations callers. It is presented as:

```text
x-aiale-internal-token: <token>
```

The static release/prebake/parity/verification helpers explicitly request
`profile=full` and use this header. They must fail clearly when the token is
missing rather than silently baking public data as though it were full.
The static lineage's release tooling generates an ephemeral token for its
bounded local server and helpers; those static wrappers are not part of this
branch's ops surface. Dynamic build/ops callers must use explicit `profile=full`
with the configured token.

This is not a browser session mechanism. The public Gen2 runtime leaves
`AIALE_INTERNAL_FULL_TOKEN` unset, so a caller without an approved user or
dev session cannot use the internal path and an unset token is not a runtime
backdoor. Never put the token in a `NEXT_PUBLIC_*` variable, image layer, URL,
log, or client asset. Use a high-entropy runtime secret and redact the header
at the ingress and log collector.

## 8. Cache and revocation semantics

- KBase validation has a **positive-only**, per-process cache keyed by
  SHA-256(raw token). Entries contain username and approved state, expire after
  15 seconds, and are bounded to approximately 512 entries. In-flight
  validations are de-duplicated. Raw tokens and rejected/unavailable results
  are not stored.
- `/api/auth/session` bypasses positive-cache reads. If the current credential
  is now rejected, it evicts that credential's cached entry.
- A direct full API call can therefore retain access for at most the remaining
  positive-cache TTL after KBase revokes a previously valid token. This is the
  accepted **maximum 15-second direct-API revocation window**. Calling the
  session endpoint observes the revocation immediately and evicts the current
  credential.
- If KBase requires immediate revocation for direct API calls, remove the
  positive cache and its tests/docs rather than hiding the window behind a
  shorter informal TTL.
- Caches are per replica. Multiple replicas multiply auth2 traffic and do not
  provide coordinated revocation; KBase must approve the replica/cache model.
- Browser/auth responses are `no-store`. KBase ingress must not shared-cache
  `/api/auth/*` or authenticated full API responses. Do not cache a full
  response under a key that omits the credential/profile boundary.

## 9. Logging and secret handling

Application, ingress, and platform logs must redact or omit:

- `Cookie` and `Set-Cookie`;
- `Authorization` and `x-aiale-internal-token`;
- development-token POST bodies and all auth2 response bodies;
- any raw KBase token, developer session ID, or internal/dev token.

Do not enable request/response header or body logging for auth/session/dev
routes. Keep tokens out of shell history, CI output, image metadata, tickets,
and screenshots. Public health/config output is intentionally minimal, but
operators should still avoid logging full-profile diagnostics. Use the
orchestrator's runtime secret mechanism; the image has no token build args.

## 10. KBase ingress and gallery contract

KBase owners must provide or confirm:

1. A route from `https://gen2.kbase.us/portals/<slug>/` to the container on
   port 3000 that **preserves the `/portals/<slug>` prefix** and query strings.
   Do not strip the prefix and do not runtime-rewrite built asset URLs.
2. Same-origin HTTPS, cookie forwarding, and suitable `Host`,
   `X-Forwarded-Host`, and `X-Forwarded-Proto` behavior for the same-origin
   guard. Auth2 egress to `https://kbase.us/services/auth/` must be allowed.
3. No shared caching for `/api/auth/*` or full API responses. The session
   endpoint itself returns `no-store`; a CDN/ingress must not override that.
4. The exact slug, service port, registry, replica count, auth2 latency/rate
   expectations, 15-second cache acceptance, full-data hosting approval, and
   ingress/gallery change owners.
5. A gallery entry that launches the KBase portal. Remove the AI-ALE external
   ModelSEED `url` override, or replace it with the same-origin
   `https://gen2.kbase.us/portals/<slug>/` URL. The ModelSEED static URL remains
   a separate static release surface.

The compiled `NEXT_PUBLIC_BASE_PATH` is `/portals/<slug>`. A slug change is a
new build, not a runtime environment edit. It also changes the developer
cookie path and must be reflected in ingress, health checks, and gallery
configuration.

## 11. PR, deployment, and rollback sequence

1. Implement and review one AI-ALE PR into `ui-reorg`, not `main` or `static`.
   Include the server boundary, client states, packaging, test evidence, and
   rollback. Do not deploy intermediate increments.
2. Obtain user/Dr. Henry review and David/KBase review of the portal contract.
   Resolve the owner decisions in §10 before deployment.
3. Build once with the exact slug, version, commit, channel, and branch. Verify
   the trimmed artifact gate, non-root runtime, and absence of DB/token material
   in the image.
4. Deploy first as `aiale-dev` with `AIALE_INTERNAL_FULL_TOKEN` unset and both
   dev variables unset unless the owner explicitly enables the dev path. Mount
   full and public SQLite read-only, set `VIEWER_PAYLOAD_DISK=0` and
   `AIALE_WARMUP=0`, and use the approved secret mechanism if dev access is
   explicitly enabled.
5. Run the live matrix below with anonymous access, a real unapproved account,
   `vibhavsetlur`, stale primary/backup cookies, logout/expiry, auth2 failure,
   and dev disabled/enabled as approved. Verify cookie forwarding, auth2 egress,
   asset URLs, and ingress cache behavior.
6. Make the KBase-side ingress and gallery changes. Promote to the public slug
   only after data-owner and security acceptance.
7. Record the previous image digest and ingress/gallery configuration. Roll
   back by restoring that image/configuration; there is no database or
   ModelSEED webroot migration in this deployment.

Container builds, deployment, service changes, and real KBase browser tests
require separate explicit authorization.

## 12. Verification matrix

This matrix is the acceptance target for integrated verification; it is not a
claim that the packaging/documentation increment ran these checks.

| Actor or condition | Required observed result |
|---|---|
| Anonymous, no profile, malformed profile, or `profile=public` | Trimmed data only; no auth2 call |
| Anonymous with `profile=full` | `403`; handler, payload cache, and full DB are not reached |
| Authenticated but unapproved | Session reports unapproved; public UI; every full API returns `403` |
| Approved `vibhavsetlur` | Approved session and full API data; no token/list/email in session JSON or browser assets |
| Approved initial load | Session resolves before data requests; no public-data flash |
| Valid unapproved primary plus approved backup | Remains unapproved |
| Rejected primary plus valid backup | Backup identity is used |
| Auth2 timeout, network failure, 5xx, or malformed `200` | `unavailable`; public remains usable; full fails closed |
| Logout/expiry followed by focus or next full request | Full state clears; subsequent full request is denied |
| Public then full (and full then public) cache sequence | Distinct bodies/ETags; no cross-profile cache hit |
| Dev environment unset | Dev endpoint `404`; no full access |
| Dev enabled locally | HttpOnly, path-scoped 15-minute session; logout/expiry returns to public |
| Internal token unset in portal | `profile=full` denied without another approved actor; no backdoor |
| Static/public artifact inspection | No full SQLite, HTTPVFS under dynamic `public/`, approved-list authorization, or token material |
| Base-path browser check | HTML, JS assets, session, dev route, and APIs resolve under `/portals/<slug>/` |
| SSR HTML inspection | No full-profile table names or data |
| Public config/health | No absolute path, MySQL details, or raw internal error |
| Container inspection | Non-root user; no full DB, `public/db`, env file, or token; full/public mounts are read-only |
| Ingress/gallery inspection | Prefix preserved; auth/full responses not shared-cached; gallery opens the Gen2 portal |

The exact build/run/health/rollback commands are in
[`deploy/gen2/README.md`](../deploy/gen2/README.md).

## 13. Pivot triggers

- **Ingress does not forward the cookie:** require a KBase-owned ingress/auth
  exchange or trusted identity proxy. Do not restore client-side full
  authorization.
- **Server egress to auth2 is blocked or raw-token validation is rejected:**
  require a KBase-side validation/session-exchange component.
- **Full data may not be hosted in KBase:** ship public-only; do not simulate
  full access in the browser or bake full data into public artifacts.
- **Dynamic base-path/API routing cannot be supported:** resolve the ingress and
  Next.js contract before building/deploying the portal.
- **KBase rejects the positive-cache policy:** remove the cache and document the
  resulting auth2 load/latency behavior.
- **Multiple replicas are required:** replace the single-process dev/session
  assumption and obtain a coordinated KBase cache/revocation decision.

## 14. Negative space at this handoff

The packaging/documentation increment did not perform a container build/run,
live authenticated browser/cookie inspection, KBase ingress or gallery change,
real-token auth2 call, full-data hosting approval, load test, deployment, or
webroot change. No generated database, `public/data`, `public/db`, `.local`,
`out`, or log artifact was added or modified.

Those remain integrated/live verification responsibilities. In particular,
unit tests alone do not establish cookie forwarding, auth2 production egress,
KBase cache behavior, data-redistribution approval, or public portal
readiness.