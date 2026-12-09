# AI-ALE dynamic viewer operations

This branch runs one dynamic Next.js viewer with two SQLite data profiles in the same process:

| Profile | Runtime database | Purpose |
|---|---|---|
| `full` | `data/full/lims_indexed.db` | Complete LIMS mirror; server-authorized full view |
| `trimmed` | `data/public/lims_TFMN1_indexed.db` | Public/trimmed view |

The browser selects a profile per request (`profile=public` or `profile=full`); the server selects the corresponding database. Full access is authorized server-side. Static exports are a separate lineage, not this branch's deployment path.

## Dynamic Gen2 public portal

For the separate dynamic, same-origin KBase portal at `https://gen2.kbase.us/portals/<slug>/`, use [`docs/gen2-portal.md`](docs/gen2-portal.md) for architecture, server-side authorization, verification, and rollback, and [`deploy/gen2/README.md`](deploy/gen2/README.md) for the container build/run contract. The Gen2 image mounts the two databases independently and never exposes the full DB to the browser.

## Ops surface

This branch has two operational entry points:

- `ops/data-refresh.sh` — refresh one or both local SQLite databases from explicit upstream sources. It validates, indexes, archives the previous destination under `data/archive/`, and atomically installs the new file. It never starts or restarts a server.
- `ops/deploy.sh` — validate both databases, build the dynamic app, and (with `--apply`) start it as a detached Node server with both DB paths configured. It never writes a static webroot and refuses port 4096.

`ops/.gitignore` covers transient server files. `ops/proposed-indexes-phase26.sql` is a manual DBA aid, not a deploy step. Generated databases, `.local/`, and build output are runtime artifacts; do not commit them.

## Data refresh

The trimmed source defaults to `/scratch1/fliu/hub_scratch/synbio/lims_mirror_TFMN1.db`. The full source has no implicit upstream; supply it explicitly. A dry run is read-only:

```bash
# Plan both refreshes (read-only).
ops/data-refresh.sh --profile both \
  --trimmed-source /scratch1/fliu/hub_scratch/synbio/lims_mirror_TFMN1.db \
  --full-source /path/to/lims_mirror.backup.db \
  --dry-run

# Refresh both databases.
ops/data-refresh.sh --profile both \
  --trimmed-source /scratch1/fliu/hub_scratch/synbio/lims_mirror_TFMN1.db \
  --full-source /path/to/lims_mirror.backup.db

# Refresh just one profile.
ops/data-refresh.sh --profile trimmed
ops/data-refresh.sh --profile full --source /path/to/full-mirror.db
```

Refresh copies through SQLite's backup API, checks `PRAGMA integrity_check`, requires populated user tables, creates supported indexes, archives the previous destination, and replaces it atomically. A running server keeps its old DB inode open; after a refresh, an authorized deploy/restart is required before that server serves the new data.

## Dynamic deploy

`ops/deploy.sh` defaults to a read-only plan. `--apply` is required to build or start anything:

```bash
# Validate both DBs and print the build/run plan.
ops/deploy.sh --target aiale-dev --dry-run

# Build and start the dynamic viewer on loopback port 3457.
ops/deploy.sh --target aiale-dev --port 3457 --host 127.0.0.1 --apply
```

Options:

- `--target aiale-dev|aiale` selects the compiled base path and build metadata; it does not select a static webroot.
- `--base-path PATH` overrides the target's default `/annotation/projects/<target>` prefix.
- `--port PORT` defaults to `3457`; port `4096` is refused so the development server is not displaced.
- `--host HOST` defaults to `127.0.0.1`; use an explicit non-loopback address only when the host/firewall/reverse-proxy design requires it.
- `--skip-build` (with `--apply`) restarts from the existing build.
- `--apply` is the only state-changing mode. Runtime state, PID, and logs live under `.local/deploy/<port>/`.

The script verifies both database files and their distinct identities, builds with `SQLITE_PATH` and `SQLITE_PATH_PUBLIC`, starts the server, and checks the public health endpoint plus public/full table inventories. A public URL requires the separately managed reverse proxy/ingress to point at the Node listener; this script does not modify ModelSEED webroots or DNS.

## Published datasets

`Project Information → Published Datasets` lists peer-reviewed AI-ALE publications with their
supplementary material. Each dataset is a directory of plain files under
`public/data/project_information/<dataset>/`, so the same view works in dynamic and static builds:

```
public/data/project_information/dgoa-2026/
  paper.json        # title, authors, abstract, citation metadata
  manifest.json     # table list, captions, source pages, row counts
  tables/*.csv      # one CSV per supplementary table, plus the WGS strain table
  Chanty_dgoA_SUPP.pdf
```

The view has three tabs: **Overview** (title, citation, abstract, authors, downloads), **Browse**
(one sub-tab per supplementary table, with per-table search, sorting, and an individual CSV
download), and **WGS** (the sequenced strains, each linking to its public KBase narrative). Adding a
publication means adding a directory and one entry to `DATASETS` in
`src/lib/publishedDataset.ts`; no database or route change is required.

Only material cleared for publication belongs in this directory. The `public/` tree is served
directly by the dynamic server and is copied into static exports.

## Local development

The existing development server on port 4096 is independent of the deploy script:

```bash
SQLITE_PATH="$PWD/data/full/lims_indexed.db" \
SQLITE_PATH_PUBLIC="$PWD/data/public/lims_TFMN1_indexed.db" \
npm run dev -- -p 4096 -H 127.0.0.1
```

Do not stop or restart it without authorization. `ops/deploy.sh` refuses port 4096 and builds into an isolated output directory so a deploy does not clobber the dev server's `.next` state.

## Verification

Standard code gates:

```bash
npx tsc --noEmit
npm test
npm run build
git diff --check
```

For an authorized dynamic deployment, additionally verify:

- `GET <base>/api/health?profile=public` returns 200.
- Public and full `/api/tables?withCounts=1` responses match their respective SQLite files.
- Full access remains server-authorized; anonymous/full-denied behavior is not weakened.
- The reverse proxy, base path, and byte/API behavior are correct for the target URL.

For the detailed operator reference, see [`docs/README.md`](docs/README.md). For contribution conventions, see [`CONTRIBUTING.md`](CONTRIBUTING.md).