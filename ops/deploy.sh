#!/usr/bin/env bash
# Build and run the dynamic two-database viewer as a detached Node listener.
#
# Safe by default: without --apply this only validates the databases and prints
# the plan. It never writes a ModelSEED webroot; an external reverse proxy must
# forward the target prefix to the listener. Port 4096 is reserved for the
# user's development server and is always refused.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT="$PWD"
FULL_DB="$ROOT/data/full/lims_indexed.db"
PUBLIC_DB="$ROOT/data/public/lims_TFMN1_indexed.db"

TARGET="aiale-dev"
PORT="3457"
HOST="127.0.0.1"
BASE_PATH=""
BASE_PATH_SET=0
APPLY=0
DRY_RUN=0
SKIP_BUILD=0

usage() {
  cat <<'EOF'
Usage:
  ops/deploy.sh [--target aiale-dev|aiale] [--port 3457] [--host 127.0.0.1]
                [--base-path /annotation/projects/aiale-dev] [--dry-run]
  ops/deploy.sh --apply [--skip-build] [--target aiale-dev|aiale]
                [--port 3457] [--host 127.0.0.1] [--base-path PATH]

Default is a dry run: validate both databases and print the plan without
building, starting, or writing anything. --apply is required to build/start.

Options:
  --target aiale-dev|aiale  Build identity/base-path target (default: aiale-dev).
  --port PORT               Listener port (default: 3457; 4096 is refused).
  --host HOST               Listener host (default: 127.0.0.1).
  --base-path PATH          External base path (default: target mapping:
                            /annotation/projects/aiale-dev or
                            /annotation/projects/aiale).
  --skip-build              With --apply, reuse the existing per-port build.
  --apply                   Build and start the detached Node listener.
  --dry-run                 Validate and print only (default unless --apply).
  -h, --help                Show this help.

Runtime files live under .local/deploy/<port>/ (PID, logs, and a dedicated
NEXT_DIST_DIR build directory). The dedicated dist dir keeps a production
build/start from clobbering the .next directory used by the port-4096 dev
server. Full-profile HTTP is not required; public table counts are checked via
the API and full counts are read directly from SQLite.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target) TARGET="${2:?--target requires a value}"; shift 2 ;;
    --port) PORT="${2:?--port requires a value}"; shift 2 ;;
    --host) HOST="${2:?--host requires a value}"; shift 2 ;;
    --base-path) BASE_PATH="${2:?--base-path requires a value}"; BASE_PATH_SET=1; shift 2 ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --apply) APPLY=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "ERROR: unknown option: $1" >&2; exit 2 ;;
  esac
done

fail() { echo "ERROR: $*" >&2; exit 2; }

case "$TARGET" in
  aiale-dev|aiale) ;;
  *) fail "--target must be aiale-dev or aiale" ;;
esac
[[ "$PORT" =~ ^[0-9]+$ ]] || fail "--port must be numeric"
if (( PORT < 1 || PORT > 65535 )); then
  fail "--port must be between 1 and 65535"
fi
if [[ "$PORT" == "4096" ]]; then
  fail "port 4096 is reserved for the user's dev server; refusing to build or stop anything for it"
fi
[[ -n "$HOST" ]] || fail "--host must not be empty"
case "$HOST" in
  *[!A-Za-z0-9.:_-]*) fail "invalid --host: $HOST" ;;
esac
if [[ "$APPLY" -eq 1 && "$DRY_RUN" -eq 1 ]]; then
  fail "--apply and --dry-run are mutually exclusive"
fi
if [[ "$SKIP_BUILD" -eq 1 && "$APPLY" -ne 1 ]]; then
  fail "--skip-build is only valid with --apply"
fi

if [[ "$BASE_PATH_SET" -eq 0 ]]; then
  case "$TARGET" in
    aiale-dev) BASE_PATH="/annotation/projects/aiale-dev" ;;
    aiale) BASE_PATH="/annotation/projects/aiale" ;;
  esac
fi
if [[ -n "$BASE_PATH" ]]; then
  [[ "$BASE_PATH" == /* ]] || fail "--base-path must start with /"
  while [[ "$BASE_PATH" == */ ]]; do BASE_PATH="${BASE_PATH%/}"; done
  case "$BASE_PATH" in
    *[[:space:?]#]*) fail "invalid --base-path: $BASE_PATH" ;;
  esac
fi

case "$TARGET" in
  aiale-dev) CHANNEL="server"; BRANCH="ui-reorg" ;;
  aiale) CHANNEL="dynamic"; BRANCH="dynamic" ;;
esac

DEPLOY_DIR_REL=".local/deploy/$PORT"
DEPLOY_DIR="$ROOT/$DEPLOY_DIR_REL"
DIST_DIR_REL="$DEPLOY_DIR_REL/dist"
DIST_DIR="$ROOT/$DIST_DIR_REL"
PIDFILE="$DEPLOY_DIR/server.pid"
LOGFILE="$DEPLOY_DIR/server.log"
BUILD_LOG="$DEPLOY_DIR/build.log"
NEXT_CLI="$ROOT/node_modules/next/dist/bin/next"

VERSION="$(python3 -c 'import json; print(json.load(open("package.json"))["version"])' 2>/dev/null || true)"
[[ -n "$VERSION" ]] || VERSION="1.15.0"
COMMIT="$(git rev-parse --short HEAD 2>/dev/null || true)"
[[ -n "$COMMIT" ]] || COMMIT="local"

verify_databases() {
  python3 - "$FULL_DB" "$PUBLIC_DB" <<'PY'
import sqlite3
import sys
from pathlib import Path


def inspect(path, label):
    p = Path(path)
    if not p.is_file():
        raise SystemExit(f"ERROR: {label} database is missing: {path}")
    st = p.stat()
    if st.st_size == 0:
        raise SystemExit(f"ERROR: {label} database is empty: {path}")
    try:
        con = sqlite3.connect(p.resolve().as_uri() + "?mode=ro", uri=True)
        try:
            integrity = [r[0] for r in con.execute("PRAGMA integrity_check")]
            if integrity != ["ok"]:
                raise SystemExit(
                    f"ERROR: {label} integrity_check failed: {integrity[:5]!r}"
                )
            tables = [r[0] for r in con.execute(
                "SELECT name FROM sqlite_master WHERE type='table' "
                "AND name NOT LIKE 'sqlite_%' ORDER BY name"
            )]
            if not tables:
                raise SystemExit(f"ERROR: {label} database has no user tables")
            counts = {}
            for table in tables:
                quoted = '"' + table.replace('"', '""') + '"'
                counts[table] = con.execute(
                    f"SELECT COUNT(*) FROM {quoted}"
                ).fetchone()[0]
            populated = sum(1 for value in counts.values() if value > 0)
            if populated == 0:
                raise SystemExit(
                    f"ERROR: {label} database has no populated user tables"
                )
            return {
                "path": str(p),
                "bytes": st.st_size,
                "dev": st.st_dev,
                "ino": st.st_ino,
                "tables": len(tables),
                "populated": populated,
                "rows": sum(counts.values()),
            }
        finally:
            con.close()
    except sqlite3.Error as exc:
        raise SystemExit(f"ERROR: {label} SQLite error: {exc}")


full = inspect(sys.argv[1], "full")
public = inspect(sys.argv[2], "public")
if (full["dev"], full["ino"]) == (public["dev"], public["ino"]):
    raise SystemExit("ERROR: full and public databases are the same file/inode")
print(
    f"database ok: full tables={full['tables']} populated={full['populated']} "
    f"rows={full['rows']} bytes={full['bytes']} path={full['path']}"
)
print(
    f"database ok: public tables={public['tables']} "
    f"populated={public['populated']} rows={public['rows']} "
    f"bytes={public['bytes']} path={public['path']}"
)
print("database identity ok: full and public are distinct files/inodes")
PY
}

NODE_BIN=""
NPM_BIN=""
resolve_node_tools() {
  local dir
  if command -v node >/dev/null 2>&1; then NODE_BIN="$(command -v node)"; fi
  if command -v npm >/dev/null 2>&1; then NPM_BIN="$(command -v npm)"; fi
  if [[ -z "$NODE_BIN" || -z "$NPM_BIN" ]]; then
    for dir in \
      ${NODE_HOME:+"$NODE_HOME/bin"} \
      ${CONDA_PREFIX:+"$CONDA_PREFIX/bin"} \
      "$HOME/anaconda3/bin" "$HOME/miniconda3/bin" \
      /scratch/vsetlur/anaconda3/bin /scratch/fliu/envs/node/bin \
      /opt/conda/bin /usr/local/bin /usr/bin
    do
      [[ -n "$dir" && -d "$dir" ]] || continue
      if [[ -z "$NODE_BIN" && -x "$dir/node" ]]; then NODE_BIN="$dir/node"; fi
      if [[ -z "$NPM_BIN" && -x "$dir/npm" ]]; then NPM_BIN="$dir/npm"; fi
    done
  fi
  if [[ -n "$NODE_BIN" ]]; then PATH="$(dirname "$NODE_BIN"):$PATH"; fi
  if [[ -n "$NPM_BIN" ]]; then PATH="$(dirname "$NPM_BIN"):$PATH"; fi
  export PATH
  [[ -n "$NODE_BIN" ]]
}

is_live_pid() {
  local pid="$1" rest state
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  if [[ -r "/proc/$pid/stat" ]]; then
    rest="$(cat "/proc/$pid/stat" 2>/dev/null || true)"
    rest="${rest##*) }"
    state="${rest%% *}"
    [[ "$state" == "Z" ]] && return 1
  fi
  return 0
}

wait_for_exit() {
  local pid="$1" timeout="$2" iterations=0
  local max=$(( timeout * 5 ))
  while (( iterations < max )); do
    if ! is_live_pid "$pid"; then return 0; fi
    sleep 0.2
    iterations=$(( iterations + 1 ))
  done
  if is_live_pid "$pid"; then return 1; fi
  return 0
}

# Confirm a recorded PID is this repository's Next listener for this port.
# The per-port NEXT_DIST_DIR is the strongest identity check because Next may
# rewrite its process title and hide the original command-line arguments.
confirm_repo_server() {
  local pid="$1" port="$2" cwd cmd
  [[ "$port" != "4096" ]] || return 1
  cwd="$(readlink -f "/proc/$pid/cwd" 2>/dev/null || true)"
  [[ "$cwd" == "$ROOT" ]] || return 1
  cmd="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
  case "$cmd" in
    *next-server*|*next*start*|*node_modules/next*|*npm*start*) ;;
    *) return 1 ;;
  esac
  case "$cmd" in
    *" -p 4096 "*|*" -p 4096"|*" --port 4096 "*|*" --port 4096"|*" --port=4096 "*) return 1 ;;
  esac
  if [[ -r "/proc/$pid/environ" ]]; then
    if tr '\0' '\n' < "/proc/$pid/environ" 2>/dev/null | grep -qx "NEXT_DIST_DIR=$DIST_DIR_REL"; then
      return 0
    fi
    if tr '\0' '\n' < "/proc/$pid/environ" 2>/dev/null | grep -qx "NEXT_DIST_DIR=$DIST_DIR"; then
      return 0
    fi
    if tr '\0' '\n' < "/proc/$pid/environ" 2>/dev/null | grep -qE '^NEXT_DIST_DIR=.*/deploy/4096/'; then
      return 1
    fi
  fi
  case "$cmd" in
    *" -p $port "*|*" -p $port"|*" --port $port "*|*" --port $port"|*" --port=$port "*) return 0 ;;
    *) return 1 ;;
  esac
}

stop_started_pid() {
  local pid="$1"
  is_live_pid "$pid" || return 0
  if ! confirm_repo_server "$pid" "$PORT"; then
    echo "WARNING: started PID $pid no longer matches the expected Next server; leaving it alone" >&2
    return 0
  fi
  kill -TERM "$pid" 2>/dev/null || true
  if ! wait_for_exit "$pid" 15; then
    kill -KILL "$pid" 2>/dev/null || true
    wait_for_exit "$pid" 5 || true
  fi
}

stop_existing_server() {
  local pid=""
  [[ -f "$PIDFILE" ]] || return 0
  IFS= read -r pid < "$PIDFILE" || true
  if [[ -z "$pid" ]]; then
    rm -f "$PIDFILE"
    return 0
  fi
  if ! [[ "$pid" =~ ^[0-9]+$ ]]; then
    fail "invalid PID in $PIDFILE: $pid"
  fi
  if ! is_live_pid "$pid"; then
    echo "removing stale PID file $PIDFILE (PID $pid is not running)"
    rm -f "$PIDFILE"
    return 0
  fi
  if ! confirm_repo_server "$pid" "$PORT"; then
    fail "PID $pid from $PIDFILE is live but is not confirmed as this repository's Next server on port $PORT; refusing to stop it"
  fi
  echo "stopping existing server PID $pid (port $PORT)"
  kill -TERM "$pid" 2>/dev/null || true
  if ! wait_for_exit "$pid" 20; then
    echo "PID $pid did not stop after SIGTERM; sending SIGKILL"
    kill -KILL "$pid" 2>/dev/null || true
    wait_for_exit "$pid" 5 || fail "could not stop PID $pid"
  fi
  rm -f "$PIDFILE"
}

wait_for_health() {
  local pid="$1"
  python3 - "$HOST" "$PORT" "$BASE_PATH" "$pid" <<'PY'
import json
import os
import sys
import time
import urllib.error
import urllib.request

host, port, base, pid_raw = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
pid = int(pid_raw)
connect_host = "127.0.0.1" if host in {"0.0.0.0", "::", "[::]"} else host
if ":" in connect_host and not connect_host.startswith("["):
    connect_host = f"[{connect_host}]"
url = f"http://{connect_host}:{port}{base}/api/health?profile=public"


def process_alive(pid_value):
    try:
        os.kill(pid_value, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    try:
        with open(f"/proc/{pid_value}/stat") as fh:
            data = fh.read()
        rest = data[data.rfind(")") + 2:].split()
        if rest and rest[0] == "Z":
            return False
    except OSError:
        pass
    return True


deadline = time.time() + 90
last = "no response"
while time.time() < deadline:
    if not process_alive(pid):
        print(f"ERROR: server process {pid} exited before becoming healthy", file=sys.stderr)
        sys.exit(1)
    try:
        with urllib.request.urlopen(url, timeout=2) as response:
            body = response.read().decode("utf-8", "replace")
            payload = json.loads(body)
            if (
                response.status == 200
                and payload.get("status") == "ok"
                and payload.get("db", {}).get("ok") is True
            ):
                print("health ok: " + json.dumps(payload, sort_keys=True))
                sys.exit(0)
            last = f"HTTP {response.status}: {body[:200]}"
    except urllib.error.HTTPError as exc:
        last = f"HTTP {exc.code}: {exc.read()[:200]!r}"
    except Exception as exc:
        last = str(exc)
    time.sleep(0.5)
print(f"ERROR: timed out waiting for {url}: {last}", file=sys.stderr)
sys.exit(1)
PY
}

verify_public_api_and_full_db() {
  python3 - "$HOST" "$PORT" "$BASE_PATH" "$PUBLIC_DB" "$FULL_DB" <<'PY'
import json
import sqlite3
import sys
import urllib.request
from pathlib import Path

host, port, base, public_path, full_path = sys.argv[1:6]
connect_host = "127.0.0.1" if host in {"0.0.0.0", "::", "[::]"} else host
if ":" in connect_host and not connect_host.startswith("["):
    connect_host = f"[{connect_host}]"
url = (
    f"http://{connect_host}:{port}{base}"
    "/api/tables?profile=public&withCounts=1"
)
with urllib.request.urlopen(url, timeout=30) as response:
    payload = json.load(response)
rows = payload.get("tables")
if not isinstance(rows, list):
    raise SystemExit(f"ERROR: public API returned no table list: {payload!r})


def direct_counts(path, label):
    p = Path(path)
    con = sqlite3.connect(p.resolve().as_uri() + "?mode=ro", uri=True)
    try:
        integrity = [r[0] for r in con.execute("PRAGMA integrity_check")]
        if integrity != ["ok"]:
            raise SystemExit(
                f"ERROR: {label} integrity_check failed: {integrity[:5]!r}"
            )
        tables = [r[0] for r in con.execute(
            "SELECT name FROM sqlite_master WHERE type='table' "
            "AND name NOT LIKE 'sqlite_%' ORDER BY name"
        )]
        counts = {}
        for table in tables:
            quoted = '"' + table.replace('"', '""') + '"'
            counts[table] = con.execute(
                f"SELECT COUNT(*) FROM {quoted}"
            ).fetchone()[0]
        if not counts or not any(value > 0 for value in counts.values()):
            raise SystemExit(f"ERROR: {label} database has no populated user tables")
        return counts
    finally:
        con.close()


api_counts = {}
for row in rows:
    if not isinstance(row, dict) or not isinstance(row.get("name"), str):
        raise SystemExit(f"ERROR: malformed public table row: {row!r}")
    api_counts[row["name"]] = int(row.get("rowCount", -1))
if not any(value > 0 for value in api_counts.values()):
    raise SystemExit("ERROR: public API response contains no public data")

public_counts = direct_counts(public_path, "public")
if api_counts != public_counts:
    missing = sorted(set(public_counts) - set(api_counts))
    extra = sorted(set(api_counts) - set(public_counts))
    mismatched = sorted(
        name for name in set(api_counts) & set(public_counts)
        if api_counts[name] != public_counts[name]
    )
    raise SystemExit(
        "ERROR: public API table counts differ from SQLite: "
        f"missing={missing[:10]} extra={extra[:10]} mismatched={mismatched[:10]}"
    )
full_counts = direct_counts(full_path, "full")
print(
    f"public API verified: tables={len(api_counts)} "
    f"populated={sum(1 for value in api_counts.values() if value > 0)} "
    f"rows={sum(api_counts.values())} (matches {public_path})"
)
print(
    "full DB table counts (direct SQLite; no full HTTP request): "
    + json.dumps(full_counts, sort_keys=True)
)
PY
}

verify_databases

NODE_READY=0
if resolve_node_tools; then NODE_READY=1; fi

if [[ "$APPLY" -ne 1 ]]; then
  cat <<EOF
dynamic deploy plan (dry run)
  target:          $TARGET
  channel/branch:  $CHANNEL / $BRANCH
  base path:       ${BASE_PATH:-/}
  listener:        http://$HOST:$PORT
  public URL:      http://$HOST:$PORT${BASE_PATH}/
  full DB:         $FULL_DB
  public DB:       $PUBLIC_DB
  runtime dir:     $DEPLOY_DIR
  build dist dir:  $DIST_DIR (NEXT_DIST_DIR=$DIST_DIR_REL)
  build command:   npm run build (dynamic; static export disabled)
  start command:   node node_modules/next/dist/bin/next start -H $HOST -p $PORT
  health check:    http://$HOST:$PORT${BASE_PATH}/api/health?profile=public
  node:            ${NODE_BIN:-not found}
  npm:             ${NPM_BIN:-not found}
EOF
  if [[ "$NODE_READY" -ne 1 ]]; then
    echo "WARNING: node was not found; --apply cannot build/start until Node.js is on PATH or NODE_HOME is set"
  fi
  echo "dry run only: no build, server start, or webroot write; use --apply to execute"
  echo "note: --target only sets base path/build metadata; an external reverse proxy must forward to the listener"
  exit 0
fi

resolve_node_tools || fail "Node.js is required for --apply (set PATH or NODE_HOME)"
[[ -x "$NODE_BIN" ]] || fail "node is not executable: $NODE_BIN"
if [[ "$SKIP_BUILD" -ne 1 ]]; then
  [[ -n "$NPM_BIN" ]] || fail "npm is required to build (or use --skip-build with an existing per-port build)"
fi
[[ -f "$NEXT_CLI" ]] || fail "Next.js CLI not found: $NEXT_CLI"

if [[ "$SKIP_BUILD" -eq 1 ]]; then
  [[ -f "$DIST_DIR/BUILD_ID" ]] || fail "--skip-build requested but $DIST_DIR/BUILD_ID is missing; run a build first"
fi

mkdir -p "$DEPLOY_DIR"
stop_existing_server

if [[ "$SKIP_BUILD" -eq 1 ]]; then
  echo "skipping build; using existing $DIST_DIR"
else
  echo "building dynamic viewer into $DIST_DIR_REL ..."
  if ! (
    unset STATIC_EXPORT NEXT_PUBLIC_STATIC
    export SQLITE_PATH="$FULL_DB"
    export SQLITE_PATH_PUBLIC="$PUBLIC_DB"
    export NEXT_PUBLIC_BASE_PATH="$BASE_PATH"
    export NEXT_PUBLIC_DEPLOYMENT_CHANNEL="$CHANNEL"
    export NEXT_PUBLIC_DEPLOYMENT_BRANCH="$BRANCH"
    export NEXT_PUBLIC_GIT_COMMIT="$COMMIT"
    export NEXT_PUBLIC_VIEWER_VERSION="$VERSION"
    export NEXT_DIST_DIR="$DIST_DIR_REL"
    export NEXT_TELEMETRY_DISABLED=1
    "$NPM_BIN" run build
  ) >"$BUILD_LOG" 2>&1; then
    echo "ERROR: dynamic build failed (log: $BUILD_LOG)" >&2
    tail -n 50 "$BUILD_LOG" >&2 || true
    exit 1
  fi
  echo "build complete (log: $BUILD_LOG)"
fi

STARTED_PID=""
KEEP_RUNNING=0
cleanup_on_exit() {
  local rc=$?
  trap - EXIT
  if [[ -n "$STARTED_PID" && "$KEEP_RUNNING" -ne 1 ]]; then
    echo "cleaning up server PID $STARTED_PID" >&2
    stop_started_pid "$STARTED_PID"
    if [[ -f "$PIDFILE" ]] && [[ "$(cat "$PIDFILE" 2>/dev/null || true)" == "$STARTED_PID" ]]; then
      rm -f "$PIDFILE"
    fi
  fi
  exit "$rc"
}
trap cleanup_on_exit EXIT

# Start the same per-port dist dir that was just built. STATIC_EXPORT and
# NEXT_PUBLIC_STATIC are explicitly removed so the listener is dynamic.
unset STATIC_EXPORT NEXT_PUBLIC_STATIC
nohup env \
  SQLITE_PATH="$FULL_DB" \
  SQLITE_PATH_PUBLIC="$PUBLIC_DB" \
  NEXT_PUBLIC_BASE_PATH="$BASE_PATH" \
  NEXT_PUBLIC_DEPLOYMENT_CHANNEL="$CHANNEL" \
  NEXT_PUBLIC_DEPLOYMENT_BRANCH="$BRANCH" \
  NEXT_PUBLIC_GIT_COMMIT="$COMMIT" \
  NEXT_PUBLIC_VIEWER_VERSION="$VERSION" \
  NEXT_DIST_DIR="$DIST_DIR_REL" \
  NEXT_TELEMETRY_DISABLED=1 \
  "$NODE_BIN" "$NEXT_CLI" start -H "$HOST" -p "$PORT" \
  >>"$LOGFILE" 2>&1 </dev/null &
STARTED_PID=$!
echo "$STARTED_PID" > "$PIDFILE"
echo "started server PID $STARTED_PID (log: $LOGFILE)"

if ! wait_for_health "$STARTED_PID"; then
  echo "ERROR: server did not become healthy (log: $LOGFILE)" >&2
  tail -n 60 "$LOGFILE" >&2 || true
  exit 1
fi

if ! verify_public_api_and_full_db; then
  echo "ERROR: post-start verification failed (log: $LOGFILE)" >&2
  tail -n 60 "$LOGFILE" >&2 || true
  exit 1
fi

KEEP_RUNNING=1
STARTED_PID=""

cat <<EOF

dynamic viewer is running
  URL:        http://$HOST:$PORT${BASE_PATH}/
  health:     http://$HOST:$PORT${BASE_PATH}/api/health?profile=public
  target:     $TARGET (channel=$CHANNEL branch=$BRANCH)
  full DB:    $FULL_DB
  public DB:  $PUBLIC_DB
  dist dir:   $DIST_DIR (NEXT_DIST_DIR=$DIST_DIR_REL)
  PID:        $(cat "$PIDFILE")
  PID file:   $PIDFILE
  server log: $LOGFILE
  build log:  $BUILD_LOG
EOF
echo "note: no ModelSEED webroot was written; an external reverse proxy must forward to this listener."