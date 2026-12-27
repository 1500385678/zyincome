#!/usr/bin/env bash
# Build the bundled Python backend runtime for macOS (arm64 or x64, matching the host).
#
# Layout produced under desktop/runtime/backend:
#   python/                 relocatable CPython 3.12 (uv-managed standalone build)
#   python/bin/python3.12   interpreter used by the Electron main process
#   python/lib/python3.12/  site-packages (deps + api_server) and frontend/dist
#
# Run on macOS after `cd frontend && npm ci && npm run build`.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DESKTOP="$(cd "$HERE/.." && pwd)"
ROOT="$(cd "$DESKTOP/.." && pwd)"
RUNTIME="$DESKTOP/runtime/backend"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "build-backend-mac.sh must run on macOS" >&2
  exit 1
fi

if [[ ! -f "$ROOT/frontend/dist/index.html" ]]; then
  echo "frontend/dist is missing; build the frontend first (cd frontend && npm ci && npm run build)" >&2
  exit 1
fi

if ! command -v uv >/dev/null 2>&1; then
  curl -LsSf https://astral.sh/uv/install.sh | sh
  export PATH="$HOME/.local/bin:$PATH"
fi

echo "[mac-runtime] host arch: $(uname -m)"
uv python install 3.12
PY_BIN="$(uv python find 3.12)"
echo "[mac-runtime] python: $PY_BIN"
"$PY_BIN" --version

rm -rf "$RUNTIME"
mkdir -p "$RUNTIME/python"
PY_ROOT="$(cd "$(dirname "$PY_BIN")/.." && pwd)"
cp -R "$PY_ROOT/." "$RUNTIME/python/"
find "$RUNTIME/python/bin" -maxdepth 1 -type f -exec chmod +x {} \; 2>/dev/null || true
RB_PY="$RUNTIME/python/bin/$(basename "$PY_BIN")"
chmod +x "$RB_PY"
test -x "$RB_PY"

# uv-managed CPython ships an EXTERNALLY-MANAGED marker that blocks
# `uv pip install --system`; this runtime copy is ours to install into.
find "$RUNTIME/python/lib" -maxdepth 2 -name EXTERNALLY-MANAGED -delete 2>/dev/null || true

export UV_LINK_MODE=copy
echo "[mac-runtime] installing base requirements"
uv pip install --system --python "$RB_PY" -r "$ROOT/agent/requirements.txt"
echo "[mac-runtime] installing project (no-deps)"
uv pip install --system --python "$RB_PY" --no-deps "$ROOT"
echo "[mac-runtime] installing extra runtime requirements"
uv pip install --system --python "$RB_PY" -r "$DESKTOP/requirements-runtime-extra.txt"

# api_server resolves its repo_root as site-packages/.. — place the built frontend there.
SITE="$("$RB_PY" -c 'import sysconfig; print(sysconfig.get_paths()["purelib"])')"
REPO_ROOT="$(cd "$SITE/.." && pwd)"
rm -rf "$REPO_ROOT/frontend/dist"
mkdir -p "$REPO_ROOT/frontend"
cp -R "$ROOT/frontend/dist" "$REPO_ROOT/frontend/dist"

cp "$ROOT/LICENSE" "$RUNTIME/LICENSE.txt"
cp "$ROOT/NOTICE" "$RUNTIME/NOTICE.txt"

echo "[mac-runtime] import smoke"
(cd "$RUNTIME/python" && "$RB_PY" -c "import api_server, cli; print('embedded backend import OK')")

du -sh "$RUNTIME"
echo "[mac-runtime] Backend runtime ready: $RUNTIME"
