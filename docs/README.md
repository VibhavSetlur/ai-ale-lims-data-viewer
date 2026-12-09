# Dynamic viewer operations reference

This is the operator reference for the `ui-reorg` dynamic viewer: one Next.js process serving both the full and trimmed SQLite profiles. Product behavior, researcher guidance, and application architecture are outside this document.

## Canonical documentation map

| Surface | Authoritative document |
|---|---|
| Dynamic two-database refresh, deploy, and verification | This document |
| Dynamic Gen2 public portal architecture, server-side auth, verification, and rollback | [`gen2-portal.md`](gen2-portal.md) |
| Gen2 container build/run, runtime env, mounts, ingress, and health contract | [`deploy/gen2/README.md`](../deploy/gen2/README.md) |
| Optional authenticated KIND static companion | [`kind/README.md`](../kind/README.md) (built from the static lineage, not this branch's ops surface) |

## 1. Runtime and data boundary

- One dynamic server process serves both profiles. `SQLITE_PATH` selects the full DB and `SQLITE_PATH_PUBLIC` selects the trimmed DB.
- `data/full/lims_indexed.db` is the full LIMS mirror. `data/public/lims_TFMN1_indexed.db` is the trimmed public snapshot. They must be distinct files.
- Public requests use `?profile=public`; full requests use `?profile=full`. `src/lib/dataProfile.ts` carries the request-scoped profile through AsyncLocalStorage, and `src/lib/db.ts` selects the matching DB.
- Full access is authorized on the server before a handler opens the full DB. A browser badge, local storage value, or static file is not authorization.
- The dynamic server never needs the static HTTPVFS artifacts in `public/db` or the static release manifests in `.local/releases`.
- `public/data/project_information/` is publication-cleared static content (paper metadata, supplementary CSVs, SI PDFs) served directly from `public/`. It is not derived from either database and is safe to commit; nothing in it may come from the full DB without publication review.
- Port `4096` is the user's development server. Do not stop, restart, or target it from ops scripts without explicit authorization.

## 2. Ops inventory

The complete operational surface in this branch is:

| File | Purpose | Writes / effect |
|---|---|---|
| `ops/data-refresh.sh` | Refresh one or both source DBs | `data/full/lims_indexed.db`, `data/public/lims_TFMN1_indexed.db`, `data/archive/`; never restarts a server |
| `ops/deploy.sh` | Validate, build, and optionally run the dynamic viewer | `.next*` build output and `.local/deploy/<port>/`; with `--apply`, starts/stops only the PID it manages |

`ops/proposed-indexes-phase26.sql` is a manual DBA aid, not a deploy step. `ops/.gitignore` covers transient server files. Static release/deploy wrappers and their validators are not part of this branch's ops surface.

## 3. Data sources and refresh

The trimmed upstream default is `/scratch1/fliu/hub_scratch/synbio/lims_mirror_TFMN1.db`. The full upstream has no implicit default; supply `--source` for a full-only refresh or `--full-source` for a combined refresh.

```bash
# Read-only plan for both profiles.
ops/data-refresh.sh --profile both \
  --trimmed-source /scratch1/fliu/hub_scratch/synbio/lims_mirror_TFMN1.db \
  --full-source /path/to/lims_mirror.backup.db \
  --dry-run

# Refresh both.
ops/data-refresh.sh --profile both \
  --trimmed-source /scratch1/fliu/hub_scratch/synbio/lims_mirror_TFMN1.db \
  --full-source /path/to/lims_mirror.backup.db

# Refresh one profile.
ops/data-refresh.sh --profile trimmed
ops/data-refresh.sh --profile trimmed --source /path/to/mirror.db
ops/data-refresh.sh --profile full --source /path/to/full-mirror.db
```

For each refreshed DB the script:

1. Validates the source path and reads it through a SQLite backup, not a raw file copy.
2. Runs `PRAGMA integrity_check` and requires at least one populated user table.
3. Creates supported indexes where the schema permits and runs `ANALYZE`.
4. Archives an existing destination under `data/archive/` and atomically moves the new file into place.
5. Revalidates the installed DB and prints its identity/counts.

A running server keeps the old DB inode open. Refresh does not restart it; use an authorized deploy/restart before expecting the running viewer to serve the new data. Sources and destinations are never the same path.

## 4. Dynamic deploy

`ops/deploy.sh` is dry-run by default. `--apply` is required for any build or process change:

```bash
# Validate both DBs and print the plan only.
ops/deploy.sh --target aiale-dev --dry-run

# Build and start on loopback port 3457.
ops/deploy.sh --target aiale-dev --port 3457 --host 127.0.0.1 --apply

# Restart an already-built deployment.
ops/deploy.sh --target aiale-dev --port 3457 --host 127.0.0.1 --skip-build --apply
```

Options:

| Option | Meaning |
|---|---|
| `--target aiale-dev\|aiale` | Build metadata and default base path (`/annotation/projects/<target>`); does not write a webroot |
| `--base-path PATH` | Override the compiled base path |
| `--port PORT` | Listener port, default `3457`; `4096` is refused |
| `--host HOST` | Listener address, default `127.0.0.1` |
| `--skip-build` | Reuse the existing build; only valid with `--apply` |
| `--apply` | Perform the build/start; without it the script is read-only |
| `--dry-run` | Explicit read-only mode (the default) |

The script checks both DBs for existence, integrity, populated tables, and distinct file identity. It builds with `SQLITE_PATH` and `SQLITE_PATH_PUBLIC` set to the two absolute paths, starts `next start` with the same environment, and records PID/log state under `.local/deploy/<port>/`. Build output is isolated from the dev server's `.next` directory.

A public URL requires separately managed ingress/reverse proxy configuration. The script does not modify ModelSEED webroots, DNS, or proxy configuration. Do not expose a dynamic listener publicly without the host's firewall/auth design.

## 5. Verification

Code gates:

```bash
npx tsc --noEmit
npm test
npm run build
git diff --check
```

Runtime checks after an authorized deploy:

```bash
BASE=http://127.0.0.1:3457/annotation/projects/aiale-dev
curl -fsS "$BASE/api/health?profile=public"
curl -fsS "$BASE/api/tables?withCounts=1&profile=public"
curl -fsS "$BASE/api/tables?withCounts=1&profile=full"   # only with an authorized session/header
```

Also compare the public/full table counts to the two SQLite files, verify the full-denied response for an anonymous caller, and exercise the Database Tables page in both modes. Port 4096 must remain healthy throughout.

## 6. Security and static/KIND boundary

- The full DB is server-only. Never copy it into `public/`, a static bundle, a client-visible manifest, or a browser-accessible artifact.
- `AIALE_INTERNAL_FULL_TOKEN` is for explicit build/ops reads only. Do not expose it through `NEXT_PUBLIC_*` or leave it in a public portal runtime.
- Static exports and KIND are separate lineage concerns. A static bundle is a fixed artifact and cannot enforce per-user full/public authorization; it is not a substitute for this dynamic viewer.
- The root `Dockerfile` and `deploy/gen2/` define the Gen2 container contract, not the local `ops/deploy.sh` process model.

## 7. Troubleshooting

- **Missing full source:** supply `--source` (single) or `--full-source` (both); full has no implicit upstream.
- **Integrity failure:** the destination is not replaced. Inspect the source and retry with a known-good snapshot.
- **Server still shows old data:** it is holding the old inode. Use an authorized deploy/restart.
- **Port already in use:** choose another `--port`; the deploy script refuses to kill an unmanaged process.
- **Port 4096 requested:** use a different deployment port; the dev server is protected.
- **Full API returns 403/503:** this is the server auth boundary. Verify the session/ingress rather than bypassing it.
- **Wrong base path:** rebuild with the exact `--target`/`--base-path`; do not patch generated HTML.