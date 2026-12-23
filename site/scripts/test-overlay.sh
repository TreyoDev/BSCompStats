#!/usr/bin/env bash
# The site, the One Fifteen server, four games and the real overlay server in one match (apps/mod/test/overlay.test.ts). About 2 minutes.
# Needs the overlay's folder (OVERLAY_DIR, else ../overlay) and docker. With the real mods' own code, taken in turn:
#   SIMS="mono /path/to/sim.exe,/path/to/core-sim" scripts/test-overlay.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export OVERLAY_DIR="$(realpath "${OVERLAY_DIR:-../overlay}")" MOD_FILES_OFFLINE=1
npx tsc -b packages/db/tsconfig.json packages/mod/tsconfig.json
RUN="cd apps/mod && npx vitest run --silent=false test/overlay.test.ts" scripts/test-integration.sh
