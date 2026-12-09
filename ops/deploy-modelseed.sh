#!/usr/bin/env bash
# Deploy the AI-ALE viewer to the ModelSEED webroot as a self-contained static site.
#
#   https://modelseed.org/annotation/projects/aiale-dev/
#   /scratch1/fliu/html/modelseed_annotation/projects/aiale-dev
#
# The ModelSEED host serves that directory as plain files, so this builds the
# static export (no Node process, no outbound calls at runtime) and rsyncs it in.
# Everything is derived from the local SQLite snapshots; the site never talks to
# KBase, so a blocked outbound network cannot break the deployed viewer.
#
# Safe by default: without --apply this only validates inputs and prints the plan.
# The previous webroot is copied to .local/modelseed-backups/ before replacement.
#
# Usage:
#   ops/deploy-modelseed.sh                 # preflight + plan
#   ops/deploy-modelseed.sh --apply         # build, back up, deploy, verify
#   ops/deploy-modelseed.sh --apply --skip-data   # reuse existing public/db + public/data
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT="$PWD"

WEBROOT="${WEBROOT:-/scratch1/fliu/html/modelseed_annotation/projects/aiale-dev}"
BASE_PATH="${BASE_PATH:-/annotation/projects/aiale-dev}"
TARGET_NAME="${TARGET_NAME:-aiale-dev}"
PUBLIC_URL="${PUBLIC_URL:-https://modelseed.org${BASE_PATH}/}"
PORT="${PORT:-3467}"

FULL_DB="$ROOT/data/full/lims_indexed.db"
PUBLIC_DB="$ROOT/data/public/lims_TFMN1_indexed.db"
BACKUP_DIR="$ROOT/.local/modelseed-backups"
PREBAKE_DIST=".next-modelseed-prebake"
STATIC_DIST=".next-modelseed"
BUNDLE="$ROOT/out"

APPLY=0
SKIP_DATA=0
SKIP_HTTPVFS=0
SKIP_PREBAKE=0

usage() {
  cat <<'EOF'
Usage: ops/deploy-modelseed.sh [--apply] [--skip-data] [--skip-httpvfs] [--skip-prebake]

  --apply         Perform the build and replace the ModelSEED webroot.
  --skip-data     Reuse the existing public/db and public/data artifacts.
  --skip-httpvfs  Do not rebuild public/db/lims.db (implies keeping the current one).
  --skip-prebake  Do not re-snapshot API responses into public/data.

Environment overrides: WEBROOT, BASE_PATH, TARGET_NAME, PUBLIC_URL, PORT.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply) APPLY=1; shift ;;
    --skip-data) SKIP_DATA=1; SKIP_HTTPVFS=1; SKIP_PREBAKE=1; shift ;;
    --skip-httpvfs) SKIP_HTTPVFS=1; shift ;;
    --skip-prebake) SKIP_PREBAKE=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) echo "ERROR: unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

fail() { echo "ERROR: $*" >&2; exit 1; }
step() { printf '\n== %s\n' "$*"; }

[[ "$PORT" != "4096" ]] || fail "port 4096 is the user's development server; choose another --port"

# better-sqlite3 in this repo is built against a specific NODE_MODULE_VERSION.
# The anaconda node on PATH is ABI-incompatible (better-sqlite3 fails to load and
# /api/health returns 503), so prefer the hermes node that serves the viewer.
if [[ -z "${NODE_BIN:-}" && -x /mnt/homes/vsetlur/.hermes/node/bin/node ]]; then
  NODE_BIN=/mnt/homes/vsetlur/.hermes/node/bin
elif [[ -z "${NODE_BIN:-}" ]]; then
  NODE_BIN="$(dirname "$(command -v node || true)")"
fi
[[ -n "$NODE_BIN" && -x "$NODE_BIN/node" ]] || fail "no usable node found (set NODE_BIN to a directory containing node/npx)"
export PATH="$NODE_BIN:$PATH"
command -v node >/dev/null 2>&1 || fail "node is not on PATH (set NODE_BIN=/path/to/node/bin)"
command -v npx >/dev/null 2>&1 || fail "npx is not on PATH (set NODE_BIN=/path/to/node/bin)"
node -e "require('better-sqlite3')(':memory:').prepare('select 1').get()" \
  || fail "node at $NODE_BIN cannot load better-sqlite3 (ABI mismatch); set NODE_BIN to a compatible node"

step "preflight"
[[ -f "$FULL_DB" ]] || fail "full database not found: $FULL_DB"
[[ -f "$PUBLIC_DB" ]] || fail "public database not found: $PUBLIC_DB"
[[ "$(stat -c %i "$FULL_DB")" != "$(stat -c %i "$PUBLIC_DB")" ]] || fail "full and public databases are the same file"
[[ -d "$WEBROOT" ]] || fail "webroot not found: $WEBROOT"
[[ -w "$WEBROOT" ]] || fail "webroot not writable: $WEBROOT"

python3 - "$FULL_DB" "$PUBLIC_DB" <<'PY'
import sqlite3, sys
full, public = sys.argv[1], sys.argv[2]
def counts(path):
    con = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
    try:
        return con.execute('select count(*) from Mutations').fetchone()[0], con.execute('select count(*) from Samples').fetchone()[0]
    finally:
        con.close()
f, p = counts(full), counts(public)
print(f"  full   Mutations={f[0]:,} Samples={f[1]:,}")
print(f"  public Mutations={p[0]:,} Samples={p[1]:,}")
if f == p:
    raise SystemExit("full and public databases have identical row counts; refusing to publish")
PY

echo "  webroot:   $WEBROOT"
echo "  base path: $BASE_PATH"
echo "  public URL $PUBLIC_URL"
echo "  bundle:    $BUNDLE"
echo "  httpvfs db built from the PUBLIC snapshot (trimmed data only)"

if [[ "$APPLY" -eq 0 ]]; then
  cat <<EOF

Dry run only. With --apply this will:
  1. rebuild public/db/lims.db from $PUBLIC_DB
  2. build a temporary server and snapshot its API responses into public/data
  3. build the static export into out/
  4. back up the current webroot to $BACKUP_DIR/
  5. rsync out/ into $WEBROOT (deleting files that are no longer part of the bundle)
  6. verify the deployed files
EOF
  exit 0
fi

SERVER_PID=""
cleanup() {
  if [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

if [[ "$SKIP_HTTPVFS" -eq 0 ]]; then
  step "rebuilding public/db/lims.db from the public snapshot"
  SRC="$PUBLIC_DB" DBDIR="public/db" scripts/prepare-httpvfs-db.sh
fi
[[ -e public/db/lims.db ]] || fail "public/db/lims.db is missing; run without --skip-httpvfs"

if [[ "$SKIP_PREBAKE" -eq 0 ]]; then
  step "building a temporary server for the data snapshot"
  NEXT_DIST_DIR="$PREBAKE_DIST" npx next build

  step "starting the snapshot server on 127.0.0.1:$PORT"
  NEXT_DIST_DIR="$PREBAKE_DIST" \
  SQLITE_PATH="$FULL_DB" \
  SQLITE_PATH_PUBLIC="$PUBLIC_DB" \
    npx next start -p "$PORT" -H 127.0.0.1 >"$ROOT/.local/modelseed-prebake.log" 2>&1 &
  SERVER_PID=$!

  for _ in $(seq 1 60); do
    if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then break; fi
    kill -0 "$SERVER_PID" 2>/dev/null || fail "snapshot server exited; see .local/modelseed-prebake.log"
    sleep 1
  done
  curl -fsS --max-time 5 "http://127.0.0.1:$PORT/api/health" >/dev/null \
    || fail "snapshot server did not become healthy; see .local/modelseed-prebake.log"

  step "snapshotting API responses (public profile) into public/data"
  BASE="http://127.0.0.1:$PORT" \
  PROFILE="public" \
  TARGET="$TARGET_NAME" \
  ROOT_PATH="$BASE_PATH" \
  SRC="$PUBLIC_DB" \
    node scripts/prebake.mjs

  cleanup
  SERVER_PID=""
fi

step "building the static export"
BASE_PATH="$BASE_PATH" \
DEPLOYMENT_BRANCH="${DEPLOYMENT_BRANCH:-static-dev}" \
DEPLOYMENT_CHANNEL="${DEPLOYMENT_CHANNEL:-static-dev}" \
NEXT_DIST_DIR="$STATIC_DIST" \
DATA_PROFILE="public" \
RELEASE_TARGET="$TARGET_NAME" \
  scripts/build-static.sh

step "verifying the bundle"
[[ -f "$BUNDLE/index.html" ]] || fail "bundle has no index.html"
[[ -f "$BUNDLE/data/project_information/dgoa-2026/manifest.json" ]] || fail "bundle is missing the published dataset manifest"
[[ -f "$BUNDLE/db/config.json" ]] || fail "bundle is missing db/config.json"
python3 - "$BUNDLE/db/lims.db" "$PUBLIC_DB" "$FULL_DB" <<'SQLCHECK'
import sqlite3, sys
bundle, public, full = sys.argv[1], sys.argv[2], sys.argv[3]

def counts(path):
    con = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
    try:
        return (con.execute('select count(*) from Mutations').fetchone()[0],
                con.execute('select count(*) from Samples').fetchone()[0])
    finally:
        con.close()

b, p, f = counts(bundle), counts(public), counts(full)
print(f"  bundle db Mutations={b[0]:,} Samples={b[1]:,}")
if b == f and f != p:
    raise SystemExit("refusing to publish: bundle database contains the FULL dataset")
if b != p:
    raise SystemExit(f"bundle database {b} does not match the public snapshot {p}")
print("  bundle database matches the public snapshot")
SQLCHECK
echo "  index.html and published dataset files present"

step "backing up the current webroot"
mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP="$BACKUP_DIR/${TARGET_NAME}-${STAMP}"
rsync -rlt --delete --omit-dir-times --no-perms --no-owner --no-group "$WEBROOT/" "$BACKUP/"
echo "  backup: $BACKUP"

step "deploying to $WEBROOT"
rsync -rlt --delete --omit-dir-times --no-perms --no-owner --no-group "$BUNDLE/" "$WEBROOT/"
find "$WEBROOT" -maxdepth 2 -type f -exec chmod 644 {} + 2>/dev/null || true
find "$WEBROOT" -maxdepth 2 -type d -exec chmod 755 {} + 2>/dev/null || true

step "verifying the deployed webroot"
[[ -f "$WEBROOT/index.html" ]] || fail "deployed index.html missing"
[[ -f "$WEBROOT/data/project_information/dgoa-2026/manifest.json" ]] || fail "deployed dataset manifest missing"
echo "  files in place ($(du -sh "$WEBROOT" | cut -f1))"

step "checking $PUBLIC_URL"
CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "$PUBLIC_URL" || true)"
if [[ "$CODE" == "200" ]]; then
  echo "  HTTP 200"
else
  echo "  could not verify over the network (status: ${CODE:-none}); the webroot files are in place."
  echo "  This is expected if outbound HTTP is restricted on this host."
fi

echo
echo "deployed $TARGET_NAME to $WEBROOT"
echo "rollback: rsync -rlt --delete $BACKUP/ $WEBROOT/"
