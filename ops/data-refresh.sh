#!/usr/bin/env bash
# Refresh the dynamic viewer's local SQLite databases from explicit mirrors.
#
# One dynamic Next.js process serves two profiles:
#   full     data/full/lims_indexed.db           (private)
#   trimmed  data/public/lims_TFMN1_indexed.db   (public)
#
# This script only replaces those database files. It never builds viewer
# artifacts and never starts, stops, or restarts a server. A running dynamic
# server keeps the old database inode(s) open, so refreshed data is not served
# until an authorized deploy/restart replaces that process.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT="$PWD"
DATA_DIR="$ROOT/data"
FULL_DIR="$DATA_DIR/full"
PUBLIC_DIR="$DATA_DIR/public"
ARCHIVE_DIR="$DATA_DIR/archive"
DEFAULT_TRIMMED_SOURCE="/scratch1/fliu/hub_scratch/synbio/lims_mirror_TFMN1.db"

PROFILE="both"
SOURCE=""
TRIMMED_SOURCE=""
FULL_SOURCE=""
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage:
  ops/data-refresh.sh --profile trimmed [--source /path/to/mirror.db] [--dry-run]
  ops/data-refresh.sh --profile full --source /path/to/mirror.db [--dry-run]
  ops/data-refresh.sh --profile both --full-source /path/to/full.db [--trimmed-source /path/to/trimmed.db] [--dry-run]

Defaults:
  --profile both when omitted.
  --profile trimmed uses the canonical trimmed mirror when --source is omitted.
  --profile both uses the canonical trimmed mirror when --trimmed-source is omitted.
  The full profile never has an implicit source: use --source (single) or
  --full-source (both).

Options:
  --profile trimmed|full|both  Refresh one profile or both (default: both).
  --source PATH                Source for a single-profile refresh.
  --trimmed-source PATH        Trimmed source for --profile both.
  --full-source PATH           Full source for --profile both.
  --dry-run                    Validate sources and print the plan only.
                               No directory, archive, temporary, or DB writes.
  -h, --help                   Show this help.

Each real refresh uses SQLite backup into a temporary file in data/, runs
integrity_check, requires populated user tables, creates supporting indexes,
archives the existing destination under data/archive, and atomically moves
the temporary database into place. The selected destination(s) are verified
afterwards with embedded Python.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile) PROFILE="${2:?--profile requires a value}"; shift 2 ;;
    --source) SOURCE="${2:?--source requires a value}"; shift 2 ;;
    --trimmed-source) TRIMMED_SOURCE="${2:?--trimmed-source requires a value}"; shift 2 ;;
    --full-source) FULL_SOURCE="${2:?--full-source requires a value}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "ERROR: unknown option: $1" >&2; exit 2 ;;
  esac
done

fail() { echo "ERROR: $*" >&2; exit 2; }

case "$PROFILE" in
  trimmed|full|both) ;;
  *) fail "--profile must be trimmed, full, or both" ;;
esac

TARGET_PROFILES=()
TARGET_SOURCES=()
TARGET_DESTS=()
if [[ "$PROFILE" == "both" ]]; then
  [[ -z "$SOURCE" ]] || fail "--source is for single-profile refresh; use --trimmed-source and --full-source with --profile both"
  TRIMMED_SOURCE="${TRIMMED_SOURCE:-$DEFAULT_TRIMMED_SOURCE}"
  [[ -n "$FULL_SOURCE" ]] || fail "--profile both requires --full-source (the full mirror has no implicit source)"
  TARGET_PROFILES=("trimmed" "full")
  TARGET_SOURCES=("$TRIMMED_SOURCE" "$FULL_SOURCE")
  TARGET_DESTS=("$PUBLIC_DIR/lims_TFMN1_indexed.db" "$FULL_DIR/lims_indexed.db")
else
  [[ -z "$TRIMMED_SOURCE" && -z "$FULL_SOURCE" ]] || fail "--trimmed-source/--full-source require --profile both"
  case "$PROFILE" in
    trimmed)
      SOURCE="${SOURCE:-$DEFAULT_TRIMMED_SOURCE}"
      DEST="$PUBLIC_DIR/lims_TFMN1_indexed.db"
      ;;
    full)
      [[ -n "$SOURCE" ]] || fail "--profile full requires an explicit --source"
      DEST="$FULL_DIR/lims_indexed.db"
      ;;
  esac
  TARGET_PROFILES=("$PROFILE")
  TARGET_SOURCES=("$SOURCE")
  TARGET_DESTS=("$DEST")
fi

# Validate every source before any destination is touched. The Python below is
# read-only: it opens SQLite in mode=ro and never creates indexes or runs
# ANALYZE (those happen only on the temporary copy during a real refresh).
inspect_db() {
  python3 - "$1" "$2" <<'PY'
import sqlite3
import sys
from pathlib import Path

path, label = sys.argv[1], sys.argv[2]
p = Path(path)
if not p.is_file():
    raise SystemExit(f"{label}: not a file: {path}")
size = p.stat().st_size
if size == 0:
    raise SystemExit(f"{label}: empty file: {path}")
try:
    con = sqlite3.connect(p.resolve().as_uri() + "?mode=ro", uri=True)
    try:
        integrity = [r[0] for r in con.execute("PRAGMA integrity_check")]
        if integrity != ["ok"]:
            raise SystemExit(f"{label}: integrity_check failed: {integrity[:5]!r}")
        tables = [r[0] for r in con.execute(
            "SELECT name FROM sqlite_master WHERE type='table' "
            "AND name NOT LIKE 'sqlite_%' ORDER BY name"
        )]
        if not tables:
            raise SystemExit(f"{label}: no user tables")
        counts = {}
        for table in tables:
            quoted = '"' + table.replace('"', '""') + '"'
            counts[table] = con.execute(f"SELECT COUNT(*) FROM {quoted}").fetchone()[0]
        populated = sum(1 for value in counts.values() if value > 0)
        if populated == 0:
            raise SystemExit(f"{label}: no populated user tables")
        print(
            f"{label}: ok tables={len(tables)} populated={populated} "
            f"bytes={size} path={path}"
        )
    finally:
        con.close()
except sqlite3.Error as exc:
    raise SystemExit(f"{label}: SQLite error: {exc}")
PY
}

print_restart_note() {
  cat <<'EOF'

NOTE: a running dynamic Next.js server keeps the old database inode(s) open.
It will keep serving the previous data until an authorized deploy/restart
restarts that process (for example ops/deploy.sh --apply). This script never
starts, stops, or restarts a server.
EOF
}

for i in "${!TARGET_PROFILES[@]}"; do
  src="${TARGET_SOURCES[$i]}"
  [[ -f "$src" ]] || fail "source database does not exist: $src"
  [[ -r "$src" ]] || fail "source database is not readable: $src"
done

echo "refresh plan (profile=$PROFILE):"
for i in "${!TARGET_PROFILES[@]}"; do
  profile="${TARGET_PROFILES[$i]}"
  src="${TARGET_SOURCES[$i]}"
  dest="${TARGET_DESTS[$i]}"
  printf '  %-7s %s -> %s\n' "$profile" "$src" "$dest"
  inspect_db "$src" "source[$profile]"
  if [[ -f "$dest" ]]; then
    printf '          existing destination will be archived under %s\n' "$ARCHIVE_DIR"
  else
    printf '          destination does not exist yet; no archive needed\n'
  fi
done

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo
  echo "dry run: sources validated and plan printed; no directories, archives, temporary files, or databases were written"
  print_restart_note
  exit 0
fi

mkdir -p "$FULL_DIR" "$PUBLIC_DIR" "$ARCHIVE_DIR"
TMP=""
trap 'if [[ -n "${TMP:-}" ]]; then rm -f "$TMP"; fi' EXIT

for i in "${!TARGET_PROFILES[@]}"; do
  profile="${TARGET_PROFILES[$i]}"
  src="${TARGET_SOURCES[$i]}"
  dest="${TARGET_DESTS[$i]}"
  TMP="$DATA_DIR/.$(basename "$dest").tmp.$$"
  rm -f "$TMP"

  # SQLite backup() captures a transactionally consistent snapshot, including
  # any committed WAL state in the source.
  python3 - "$src" "$TMP" <<'PY'
import sqlite3
import sys
from pathlib import Path

source, destination = sys.argv[1], sys.argv[2]
src = sqlite3.connect(Path(source).resolve().as_uri() + "?mode=ro", uri=True)
out = sqlite3.connect(destination)
try:
    src.backup(out)
finally:
    out.close()
    src.close()
PY

  # Validate the temporary copy and add the supporting indexes used by the
  # viewer. All writes stay on the temporary file until the atomic mv below.
  python3 - "$TMP" <<'PY'
import sqlite3
import sys

path = sys.argv[1]
con = sqlite3.connect(path)
try:
    integrity = [r[0] for r in con.execute("PRAGMA integrity_check")]
    if integrity != ["ok"]:
        raise SystemExit(f"temporary database integrity_check failed: {integrity[:5]!r}")
    tables = [r[0] for r in con.execute(
        "SELECT name FROM sqlite_master WHERE type='table' "
        "AND name NOT LIKE 'sqlite_%'"
    )]
    if not tables:
        raise SystemExit("temporary database has no user tables")
    populated = False
    for table in tables:
        quoted = '"' + table.replace('"', '""') + '"'
        if con.execute(f"SELECT COUNT(*) FROM {quoted}").fetchone()[0] > 0:
            populated = True
            break
    if not populated:
        raise SystemExit("temporary database has no populated user tables")

    plans = [
        ("Mutations", "ix_mut_exp_reg", ["Experiment", "Breseq_registry_ID", "deleted"]),
        ("Mutations", "ix_mut_seqsample", ["Seq_sample", "deleted"]),
        ("Robotic_OD", "ix_rod_sample", ["sample_name", "transfer", "deleted"]),
        ("Copy_numbers", "ix_cn_seq", ["Seqsample", "deleted"]),
        ("Measurements", "ix_meas_sample", ["Sample_ID", "deleted"]),
        ("verAB_barcodes", "ix_vab_deleted", ["deleted"]),
    ]
    for table, name, columns in plans:
        info = {r[1] for r in con.execute(f'PRAGMA table_info("{table}")')}
        if table in tables and set(columns) <= info:
            quoted_columns = ", ".join('"' + c + '"' for c in columns)
            con.execute(f'CREATE INDEX IF NOT EXISTS "{name}" ON "{table}" ({quoted_columns})')
    con.execute("ANALYZE")
    con.commit()
finally:
    con.close()
PY

  if [[ -f "$dest" ]]; then
    archive="$ARCHIVE_DIR/$(basename "${dest%.db}").before-refresh.$(date -u +%Y%m%dT%H%M%SZ).db"
    if [[ -e "$archive" ]]; then
      archive="${archive%.db}.$$.db"
    fi
    cp --reflink=auto "$dest" "$archive"
    echo "archived $dest -> $archive"
  fi

  mv -f "$TMP" "$dest"
  TMP=""
  echo "refreshed $dest from $src"
done

echo
echo "verifying refreshed database(s):"
if [[ "$PROFILE" == "both" ]]; then
  inspect_db "$PUBLIC_DIR/lims_TFMN1_indexed.db" "refreshed[trimmed]"
  inspect_db "$FULL_DIR/lims_indexed.db" "refreshed[full]"
  python3 - "$FULL_DIR/lims_indexed.db" "$PUBLIC_DIR/lims_TFMN1_indexed.db" <<'PY'
import os
import sys

full, trimmed = sys.argv[1], sys.argv[2]
a, b = os.stat(full), os.stat(trimmed)
if (a.st_dev, a.st_ino) == (b.st_dev, b.st_ino):
    raise SystemExit("refreshed full and trimmed databases are the same file/inode")
print(
    "distinct database files: ok "
    f"(full={a.st_dev}:{a.st_ino} trimmed={b.st_dev}:{b.st_ino})"
)
PY
else
  inspect_db "${TARGET_DESTS[0]}" "refreshed[$PROFILE]"
fi

print_restart_note