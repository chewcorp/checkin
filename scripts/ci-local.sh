#!/usr/bin/env bash
set -euo pipefail

bash test/curl-request.sh
npm ci
node --experimental-strip-types scripts/generate-feeling-catalog.mjs
if ! git diff --exit-code -- src/feeling-catalog.data.ts >/dev/null || [ -n "$(git status --porcelain -- src/feeling-catalog.data.ts)" ]; then
  echo "Catalogue data is stale. Re-run scripts/generate-feeling-catalog.mjs and commit src/feeling-catalog.data.ts." >&2
  git status --porcelain -- src/feeling-catalog.data.ts >&2
  git diff --stat -- src/feeling-catalog.data.ts >&2
  exit 1
fi
# Every test D1 write waits for a disk sync, and slow CI disks time tests out: keep the databases in memory (CCP-1608).
if [ -d /dev/shm ]; then export TMPDIR=/dev/shm; fi
npm run ci
