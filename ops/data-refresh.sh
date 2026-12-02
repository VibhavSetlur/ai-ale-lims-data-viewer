#!/usr/bin/env bash
# Refresh one named local static source asset from an explicit SQLite mirror.
#
# Two surfaces carry viewer data and both must be refreshed together:
#   - database tables: data/<profile>.db serves the live /api/* routes (full
#     mode) and, re-paged under public/db, the httpvfs table browser in static
#     exports
#   - tab viewers: public/data/*.json is the prebaked trim-mode snapshot that a
#     dynamic server (e.g. the 4096 dev viewer) serves in public/trim mode
# A default run refreshes the DB only. With --base URL it also re-prepares
# public/db and re-bakes public/data from an already-running viewer server at
# that URL. Use --bake-only --base URL after restarting the viewer on the new
# DB: a running server keeps its old DB inode open, so it must be restarted
# before the bake (this script never starts or restarts a server).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
PROFILE=""; SOURCE=""; BASE=""; BAKE_ONLY=0
CANONICAL_TRIMMED_SOURCE="/scratch1/fliu/hub_scratch/synbio/lims_mirror_TFMN1.db"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile) PROFILE="${2:?missing profile}"; shift 2 ;;
    --source) SOURCE="${2:?missing source}"; shift 2 ;;
    --base) BASE="${2:?missing base URL}"; shift 2 ;;
    --bake-only) BAKE_ONLY=1; shift ;;
    -h|--help) echo "Usage: ops/data-refresh.sh --profile trimmed [--source /path/to/mirror.db] [--base http://127.0.0.1:4096]"; echo "       ops/data-refresh.sh --profile full --source /path/to/mirror.db [--base http://127.0.0.1:4096]"; echo "       ops/data-refresh.sh --profile full --bake-only --base http://127.0.0.1:4096  # re-bake public/db + public/data only"; exit 0 ;;
    *) echo "ERROR: unknown option: $1" >&2; exit 2 ;;
  esac
done
case "$PROFILE" in
  trimmed) DEST="data/lims_TFMN1_indexed.db" ;;
  full) DEST="data/lims_indexed.db" ;;
  *) echo "ERROR: --profile must be trimmed or full" >&2; exit 2 ;;
esac

# Re-prepare the httpvfs table-browser DB and re-bake the trim tab artifacts.
# BASE must be a viewer server ALREADY serving the refreshed DEST (fail-closed
# check below); this script never starts or restarts a server.
bake_viewer_artifacts() {
  [[ -n "$BASE" ]] || { echo "ERROR: baking viewer artifacts requires --base" >&2; exit 2; }
  local SOURCE_ABS; SOURCE_ABS="$(realpath "$DEST")"
  python3 ops/verify-server-source.py --base "$BASE" --source "$SOURCE_ABS"
  SRC="$SOURCE_ABS" DBDIR="public/db" bash scripts/prepare-httpvfs-db.sh
  SRC="$SOURCE_ABS" BASE="$BASE" OUT="public/data" DBDIR="public/db" PROFILE="$PROFILE" TARGET="dev-viewer" PREBAKE_CONCURRENCY="${PREBAKE_CONCURRENCY:-4}" node scripts/prebake.mjs
  # Drop top-level baked files the new manifest no longer references (e.g.
  # per-experiment artifacts from older bakes); clients only read the keys
  # listed in manifest.json.
  python3 - <<'PY'
import json, os
out = os.path.join(os.getcwd(), 'public', 'data')
with open(os.path.join(out, 'manifest.json')) as fh:
    manifest = json.load(fh)
keep = {'manifest.json'}
for entry in manifest['files'].values():
    keep.add(entry['file']); keep.add(entry['gz'])
removed = []
for name in sorted(os.listdir(out)):
    path = os.path.join(out, name)
    if os.path.isfile(path) and name not in keep and (name.endswith('.json') or name.endswith('.json.gz')):
        os.remove(path); removed.append(name)
print('pruned stale artifacts:', ', '.join(removed) if removed else 'none')
PY
  python3 ops/validate.py --profile "$PROFILE"
  printf 'baked viewer artifacts (public/db + public/data) from %s via %s (profile=%s)\n' "$SOURCE_ABS" "$BASE" "$PROFILE"
}

if [[ $BAKE_ONLY -eq 1 ]]; then
  [[ -n "$BASE" ]] || { echo "ERROR: --bake-only requires --base" >&2; exit 2; }
  [[ -f "$DEST" ]] || { echo "ERROR: destination database does not exist: $DEST (run the DB refresh first)" >&2; exit 2; }
  python3 ops/validate.py --profile "$PROFILE"
  bake_viewer_artifacts
  exit 0
fi

case "$PROFILE" in
  trimmed) [[ -n "$SOURCE" ]] || SOURCE="$CANONICAL_TRIMMED_SOURCE" ;;
  full) [[ -n "$SOURCE" ]] || { echo "ERROR: full refresh requires explicit --source (or use --bake-only)" >&2; exit 2; } ;;
esac
[[ -f "$SOURCE" ]] || { echo "ERROR: source database does not exist: $SOURCE" >&2; exit 2; }
mkdir -p data/archive
TMP="$DEST.tmp.$$"
trap 'rm -f "$TMP"' EXIT
# SQLite backup() captures a transactionally consistent snapshot, including WAL state.
python3 - "$SOURCE" "$TMP" <<'PY'
import sqlite3, sys
source, destination = sys.argv[1:]
con = sqlite3.connect(f'file:{source}?mode=ro', uri=True)
out = sqlite3.connect(destination)
try:
    con.backup(out)
finally:
    out.close(); con.close()
PY
python3 - "$TMP" <<'PY'
import sqlite3, sys
p = sys.argv[1]
con = sqlite3.connect(p)
try:
    result = con.execute('PRAGMA integrity_check').fetchone()
    if not result or result[0].lower() != 'ok': raise SystemExit(f'integrity_check failed: {result!r}')
    tables = [r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
    if not tables or not any(con.execute('SELECT COUNT(*) FROM "' + t.replace('"','""') + '"').fetchone()[0] for t in tables): raise SystemExit('database has no populated user tables')
    plans = [("Mutations", "ix_mut_exp_reg", ["Experiment", "Breseq_registry_ID", "deleted"]), ("Mutations", "ix_mut_seqsample", ["Seq_sample", "deleted"]), ("Robotic_OD", "ix_rod_sample", ["sample_name", "transfer", "deleted"]), ("Copy_numbers", "ix_cn_seq", ["Seqsample", "deleted"]), ("Measurements", "ix_meas_sample", ["Sample_ID", "deleted"]), ("verAB_barcodes", "ix_vab_deleted", ["deleted"])]
    for table, name, cols in plans:
        info = {r[1] for r in con.execute(f'PRAGMA table_info("{table}")')}
        if table in tables and set(cols) <= info:
            con.execute(f'CREATE INDEX IF NOT EXISTS "{name}" ON "{table}" ({", ".join(chr(34)+c+chr(34) for c in cols)})')
    con.execute('ANALYZE'); con.commit()
finally: con.close()
PY
if [[ -f "$DEST" ]]; then cp --reflink=auto "$DEST" "data/archive/$(basename "$DEST" .db).before-refresh.$(date -u +%Y%m%dT%H%M%SZ).db"; fi
mv -f "$TMP" "$DEST"
trap - EXIT
python3 ops/validate.py --profile "$PROFILE"
printf 'refreshed %s from %s\n' "$DEST" "$SOURCE"
if [[ -n "$BASE" ]]; then
  bake_viewer_artifacts
fi
