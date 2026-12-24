#!/usr/bin/env bash
# The One Fifteen server against fake games: throwaway Postgres + Redis, migrations, the fixture tournament, then
# apps/mod/test. Every test file gets its own copy of the database, so they run side by side.
#   scripts/test-mod.sh [who|playing|ready|next|drops|leaving|crash|mistakes|live|replays|pictures|chaos|browse|manage|watch3|plays ...]     who_2, who_3... are the same file again, at the same time
# With a real mod's code instead of the pretend game: SIM="mono ../build/sim/sim.exe" scripts/test-mod.sh
# Two at once: give the second TEST_PG_PORT, TEST_REDIS_PORT and COMPOSE_PROJECT_NAME of its own.
# With real games: REAL=1 scripts/test-mod.sh real (see the test for what it needs)
set -euo pipefail
cd "$(dirname "$0")/.."
[ -z "${SIM:-}" ] || { SIM="${SIM/..\//$PWD/../}"; export SIM; }
db() { echo "postgresql://bscs_test:bscs_test@127.0.0.1:${TEST_PG_PORT:-55432}/$1?schema=public&connection_limit=8"; }
export DATABASE_URL="$(db bscs_test)" MOD_FILES_OFFLINE=1
FIXTURE_FILE="$(mktemp)"; export FIXTURE_FILE
logs="$(mktemp -d)"
compose() { docker compose -f docker-compose.test.yml "$@"; }
trap 'compose down -v >/dev/null 2>&1 || true' EXIT
compose down -v >/dev/null 2>&1 || true
compose up -d --wait >/dev/null
npx prisma migrate deploy --schema packages/db/prisma/schema.prisma >/dev/null
npm run build --workspace @bscs/core >/dev/null
npx tsc -b packages/db/tsconfig.json packages/mod/tsconfig.json
node --experimental-strip-types --no-warnings apps/web/test/fixture.ts "$FIXTURE_FILE"
if [ $# -eq 0 ]; then
  set -- who playing ready next drops leaving crash chaos mistakes live replays pictures browse manage watch3 plays logs
fi
n=0; pids=()
for name in "$@"; do
  compose exec -T postgres createdb -U bscs_test -T bscs_test "mod_$name"
done
for name in "$@"; do
  n=$((n + 1))
  (cd apps/mod && DATABASE_URL="$(db "mod_$name")" REDIS_URL="redis://127.0.0.1:${TEST_REDIS_PORT:-56379}/$n" npx vitest run "test/${name%%_*}.test.ts") > "$logs/$name.log" 2>&1 &
  pids+=($!)
done
bad=0
for pid in "${pids[@]}"; do wait "$pid" || bad=1; done
for name in "$@"; do echo "== $name"; grep -v 'npm notice' "$logs/$name.log"; done
exit $bad
