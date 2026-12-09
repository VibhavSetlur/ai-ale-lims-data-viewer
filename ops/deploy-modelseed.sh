#!/usr/bin/env bash
# Deploy the AI-ALE viewer to the ModelSEED webroot as a self-contained static
# site carrying BOTH curated snapshots:
#
#   https://modelseed.org/annotation/projects/aiale-dev/
#   /scratch1/fliu/html/modelseed_annotation/projects/aiale-dev
#
# The bundle contains:
#   data/       trimmed public snapshot (default view for every visitor)
#   data-full/  full snapshot ("Full" five-click badge, no sign-in required)
#   db/         httpvfs byte-range database backing the trimmed Database Tables
#   db-full/    httpvfs byte-range database backing the full Database Tables
#
# Neither snapshot requires KBase or any server-side auth at runtime: the
# static host only serves files. The full bake talks to a THROWAWAY local
# snapshot server using an ephemeral random token that is never written to
# disk, the repo, the logs, or the bundle.
#
# The trimmed snapshot is re-verified (and re-baked only if stale) on every
# deploy; the full snapshot is treated the same. Set FORCE_BAKE=1 /
# FORCE_HTTPVFS=1 to force rebuilds.
#
# Usage:
#   ops/deploy-modelseed.sh                 # preflight + print the plan (no changes)
#   ops/deploy-modelseed.sh --apply         # full deploy
#   ops/deploy-modelseed.sh --skip-httpvfs  # reuse existing public/db* as-is
#   ops/deploy-modelseed.sh --skip-prebake  # reuse existing public/data* as-is
#
# Environment overrides: WEBROOT, BASE_PATH, TARGET_NAME, PUBLIC_URL, PORT,
# FORCE_BAKE=1, FORCE_HTTPVFS=1, NODE_BIN=/path/to/dir-containing-node/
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
SKIP_HTTPVFS=0
SKIP_PREBAKE=0

usage() {
  cat <<'USAGE'
Usage: ops/deploy-modelseed.sh [--apply] [--skip-httpvfs] [--skip-prebake]

  --apply         Build and replace the ModelSEED webroot (default: dry run)
  --skip-httpvfs  Reuse the existing public/db and public/db-full
  --skip-prebake  Reuse the existing public/data and public/data-full

Environment overrides: WEBROOT, BASE_PATH, TARGET_NAME, PUBLIC_URL, PORT,
FORCE_BAKE=1, FORCE_HTTPVFS=1, NODE_BIN=/path/to/node/bin
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply) APPLY=1; shift ;;
    --skip-httpvfs) SKIP_HTTPVFS=1; shift ;;
    --skip-prebake) SKIP_PREBAKE=1; shift ;;
    --help|-h) usage; exit 0 ;;
    *) echo "ERROR: unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

fail() { echo "ERROR: $*" >&2; exit 1; }
DEPLOY_START=$SECONDS
step() { printf '\n== %s (%ss elapsed, %s)\n' "$*" "$((SECONDS - DEPLOY_START))" "$(date -u +%H:%M:%SZ)"; }

[[ "$PORT" != "4096" ]] || fail "port 4096 is the user's development server; choose another PORT"

# better-sqlite3 in this repo is built against a specific NODE_MODULE_VERSION.
# The anaconda node on PATH is ABI-incompatible with it, so we probe for a node
# that can actually load the module instead of trusting the first one found.
if [[ -z "${NODE_BIN:-}" ]]; then
  for cand in "$(dirname "$(command -v node 2>/dev/null || true)")" /mnt/homes/vsetlur/.hermes/node/bin /scratch/vsetlur/anaconda3/bin; do
    if [[ -x "$cand/node" ]] && "$cand/node" -e "require('better-sqlite3')" >/dev/null 2>&1; then
      NODE_BIN="$cand"; break
    fi
  done
fi
[[ -n "${NODE_BIN:-}" && -x "$NODE_BIN/node" ]] || fail "no node found that can load better-sqlite3 (set NODE_BIN to one)"
export PATH="$NODE_BIN:$PATH"
node -e "require('better-sqlite3')(':memory:').prepare('select 1').get()" >/dev/null \
  || fail "node at $NODE_BIN cannot load better-sqlite3 (ABI mismatch)"
echo "  using node: $(command -v node) ($(node --version))"

sha256_of() { sha256sum "$1" | awk '{print $1}'; }

# httpvfs_ok <dir> <source-db> — true when <dir>/config.json was built from <source-db>
httpvfs_ok() {
  local dir="$1" src="$2" want got
  want="$(sha256_of "$src")"
  got="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("sourceSha256",""))' "$dir/config.json" 2>/dev/null || true)"
  [[ -e "$dir/lims.db" && "$got" == "$want" ]]
}

# bake_ok <manifest> <source-db> — true when the baked manifest matches the source DB
bake_ok() {
  [[ -f "$1" ]] || return 1
  python3 - "$1" "$(sha256_of "$2")" <<'PYEOF'
import json, sys
try:
    m = json.load(open(sys.argv[1]))
except Exception:
    sys.exit(1)
snap = m.get("snapshot") or {}
sys.exit(0 if snap.get("sha256") == sys.argv[2] else 1)
PYEOF
}

step "preflight"
[[ -f "$FULL_DB" ]] || fail "full database not found: $FULL_DB"
[[ -f "$PUBLIC_DB" ]] || fail "public database not found: $PUBLIC_DB"
[[ "$(stat -c %i "$FULL_DB")" != "$(stat -c %i "$PUBLIC_DB")" ]] || fail "full and public databases are the same file"
[[ -d "$WEBROOT" ]] || fail "webroot not found: $WEBROOT"
[[ -w "$WEBROOT" ]] || fail "webroot not writable: $WEBROOT"
command -v rsync >/dev/null || fail "rsync not found"
command -v python3 >/dev/null || fail "python3 not found"
command -v curl >/dev/null || fail "curl not found"

python3 - "$FULL_DB" "$PUBLIC_DB" <<'PYEOF'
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
PYEOF

FORCE_HTTPVFS="${FORCE_HTTPVFS:-0}"
FORCE_BAKE="${FORCE_BAKE:-0}"
if [[ "$SKIP_HTTPVFS" -eq 1 ]]; then
  TRIM_HTTPVFS=skip; FULL_HTTPVFS=skip
else
  if httpvfs_ok public/db "$PUBLIC_DB" && [[ "$FORCE_HTTPVFS" != 1 ]]; then TRIM_HTTPVFS=reuse; else TRIM_HTTPVFS=rebuild; fi
  if httpvfs_ok public/db-full "$FULL_DB" && [[ "$FORCE_HTTPVFS" != 1 ]]; then FULL_HTTPVFS=reuse; else FULL_HTTPVFS=rebuild; fi
fi
if [[ "$SKIP_PREBAKE" -eq 1 ]]; then
  TRIM_BAKE=skip; FULL_BAKE=skip
else
  if bake_ok public/data/manifest.json "$PUBLIC_DB" && [[ "$FORCE_BAKE" != 1 ]]; then TRIM_BAKE=reuse; else TRIM_BAKE=bake; fi
  if bake_ok public/data-full/manifest.json "$FULL_DB" && [[ "$FORCE_BAKE" != 1 ]]; then FULL_BAKE=reuse; else FULL_BAKE=bake; fi
fi

echo "  webroot:      $WEBROOT"
echo "  base path:    $BASE_PATH"
echo "  public URL:   $PUBLIC_URL"
echo "  httpvfs trim: $TRIM_HTTPVFS   httpvfs full: $FULL_HTTPVFS"
echo "  bake trim:    $TRIM_BAKE      bake full:     $FULL_BAKE"

if [[ "$APPLY" -eq 0 ]]; then
  cat <<'PLAN'

Dry run only. With --apply this will:
  1. ensure public/db and public/db-full match the current databases
  2. build a temporary snapshot server; bake public/data and public/data-full
  3. build the static export into out/
  4. back up the current webroot to the configured backup dir
  5. rsync out/ into the webroot (deleting files that are no longer part of the bundle)
  6. verify the deployed files
PLAN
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

if [[ "$TRIM_HTTPVFS" == "rebuild" ]]; then
  step "rebuilding public/db (trimmed httpvfs)"
  SRC="$PUBLIC_DB" DBDIR="public/db" scripts/prepare-httpvfs-db.sh
fi
if [[ "$FULL_HTTPVFS" == "rebuild" ]]; then
  step "rebuilding public/db-full (full httpvfs)"
  SRC="$FULL_DB" DBDIR="public/db-full" scripts/prepare-httpvfs-db.sh
fi
[[ -e public/db/lims.db ]] || fail "public/db/lims.db is missing"
[[ -e public/db-full/lims.db ]] || fail "public/db-full/lims.db is missing"

if [[ "$TRIM_BAKE" == "bake" || "$FULL_BAKE" == "bake" ]]; then
  # Ephemeral token authorizes the throwaway bake server's full-profile
  # requests. It is never persisted, printed, or shipped in the bundle.
  EPHEMERAL_TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"

  step "building a temporary server for snapshot baking"
  NEXT_DIST_DIR="$PREBAKE_DIST" npx next build

  step "starting the snapshot server on 127.0.0.1:$PORT"
  NEXT_DIST_DIR="$PREBAKE_DIST" \
  SQLITE_PATH="$FULL_DB" \
  SQLITE_PATH_PUBLIC="$PUBLIC_DB" \
  AIALE_INTERNAL_FULL_TOKEN="$EPHEMERAL_TOKEN" \
    npx next start -p "$PORT" -H 127.0.0.1 >"$ROOT/.local/modelseed-prebake.log" 2>&1 &
  SERVER_PID=$!

  for _ in $(seq 1 90); do
    if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then break; fi
    kill -0 "$SERVER_PID" 2>/dev/null || fail "snapshot server exited; see .local/modelseed-prebake.log"
    sleep 1
  done
  curl -fsS --max-time 5 "http://127.0.0.1:$PORT/api/health" >/dev/null \
    || fail "snapshot server did not become healthy; see .local/modelseed-prebake.log"
  curl -fsS --max-time 5 -H "x-aiale-internal-token: $EPHEMERAL_TOKEN" \
    "http://127.0.0.1:$PORT/api/health?profile=full" >/dev/null \
    || fail "snapshot server rejected the full-profile health probe; see .local/modelseed-prebake.log"

  if [[ "$TRIM_BAKE" == "bake" ]]; then
    step "baking the trimmed snapshot into public/data"
    BASE="http://127.0.0.1:$PORT" \
    PROFILE="public" \
    TARGET="$TARGET_NAME" \
    ROOT_PATH="$BASE_PATH" \
    SRC="$PUBLIC_DB" \
    DBDIR="public/db" \
    OUT="public/data" \
      node scripts/prebake.mjs
  fi

  if [[ "$FULL_BAKE" == "bake" ]]; then
    step "baking the full snapshot into public/data-full"
    BASE="http://127.0.0.1:$PORT" \
    PROFILE="full" \
    TARGET="$TARGET_NAME" \
    ROOT_PATH="$BASE_PATH" \
    SRC="$FULL_DB" \
    DBDIR="public/db-full" \
    OUT="public/data-full" \
    PREBAKE_REQUEST_TIMEOUT_MS=600000 \
    AIALE_INTERNAL_FULL_TOKEN="$EPHEMERAL_TOKEN" \
      node scripts/prebake.mjs
  fi

  cleanup
  SERVER_PID=""
  rm -rf "$PREBAKE_DIST"
fi

step "building the static export"
BASE_PATH="$BASE_PATH" \
DEPLOYMENT_BRANCH="${DEPLOYMENT_BRANCH:-static-dev}" \
DEPLOYMENT_CHANNEL="${DEPLOYMENT_CHANNEL:-static-dev}" \
NEXT_DIST_DIR="$STATIC_DIST" \
RELEASE_TARGET="$TARGET_NAME" \
  scripts/build-static.sh

step "verifying the bundle"
[[ -f "$BUNDLE/index.html" ]] || fail "bundle has no index.html"
[[ -f "$BUNDLE/data/project_information/dgoa-2026/manifest.json" ]] || fail "bundle is missing the published dataset manifest"
[[ -f "$BUNDLE/data/manifest.json" ]] || fail "bundle is missing the trimmed snapshot manifest (data/manifest.json)"
[[ -f "$BUNDLE/data-full/manifest.json" ]] || fail "bundle is missing the full snapshot manifest (data-full/manifest.json)"
[[ -f "$BUNDLE/db/config.json" ]] || fail "bundle is missing the trimmed httpvfs config (db/config.json)"
[[ -f "$BUNDLE/db-full/config.json" ]] || fail "bundle is missing the full httpvfs config (db-full/config.json)"
python3 - "$BUNDLE" "$FULL_DB" "$PUBLIC_DB" <<'PYEOF'
import hashlib, json, sys
bundle, full_db, public_db = sys.argv[1], sys.argv[2], sys.argv[3]
def sha(p):
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()
full_sha, public_sha = sha(full_db), sha(public_db)
ok = True
for rel, want in (("db/config.json", public_sha), ("db-full/config.json", full_sha)):
    with open(f"{bundle}/{rel}") as f:
        got = json.load(f).get("sourceSha256")
    match = got == want
    ok = ok and match
    print(f"  {rel}: {'matches' if match else 'MISMATCH'} source database")
for rel, want in (("data/manifest.json", public_sha), ("data-full/manifest.json", full_sha)):
    with open(f"{bundle}/{rel}") as f:
        m = json.load(f)
    got = (m.get("snapshot") or {}).get("sha256")
    match = got == want
    ok = ok and match
    print(f"  {rel}: profile={m.get('profile')} snapshot {'matches' if match else 'MISMATCH'} source database")
sys.exit(0 if ok else 1)
PYEOF

step "backing up the current webroot"
mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP="$BACKUP_DIR/${TARGET_NAME}-${STAMP}"
rsync -a --no-owner --no-group --delete "$WEBROOT/" "$BACKUP/"
echo "  backup: $BACKUP"

step "deploying to $WEBROOT"
# The webroot dir itself is owned by another user; don't try to chmod it.
rsync -a --no-owner --no-group --no-perms --delete "$BUNDLE/" "$WEBROOT/"

step "verifying the deployed webroot"
[[ -f "$WEBROOT/index.html" ]] || fail "deployed index.html missing"
[[ -f "$WEBROOT/data/manifest.json" ]] || fail "deployed trimmed snapshot is missing"
[[ -f "$WEBROOT/data-full/manifest.json" ]] || fail "deployed full snapshot is missing"
[[ -e "$WEBROOT/db-full/lims.db" ]] || fail "deployed full httpvfs database is missing"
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
echo "deployed $TARGET_NAME to $WEBROOT (total $((SECONDS - DEPLOY_START))s)"
echo "rollback: rsync -a --delete $BACKUP/ $WEBROOT/"
