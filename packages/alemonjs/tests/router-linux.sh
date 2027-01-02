#!/usr/bin/env bash
# Run after building the workspace. Supply a local Linux image with Node >=22.19.0.
set -euo pipefail
cd "$(dirname "$0")/.."
image=${1:?Specify a local Node Linux image}
mounts=(-v "$PWD/tests:/input-tests:ro")
if [[ -n ${ALEMON_LINUX_PACK:-} ]]; then
  base=/r
  cache=$(npm config get cache --workspaces=false)
  [[ -d "$cache/_cacache/content-v2" && -f "$ALEMON_LINUX_PACK/package-lock.json" ]]
  mounts+=(-v "$ALEMON_LINUX_PACK:/input-pack:ro" -v "$cache/_cacache/content-v2:/cache/_cacache/content-v2:ro")
else
  base=/r/packages/alemonjs
  mounts+=(-v "$(cd ../.. && pwd)/node_modules:/r/node_modules:ro" -v "$PWD/lib:/input-lib:ro")
  for path in package.json node_modules/*; do
    [[ -e "$path" ]] || continue
    mounts+=(-v "$PWD/$path:$base/${path}:ro")
  done
fi
# Keep package-local node_modules writable only inside the disposable container
# for generated plugin fixtures. Existing dependencies are read-only.
docker run -i --rm --pull never --network none -e LOG_FILE=false -e LOG_LEVEL=off \
  -e ALEMON_ROTATION_LIMIT="${ALEMON_ROTATION_LIMIT:-1}" -e ALEMON_ROTATION_ROUNDS="${ALEMON_ROTATION_ROUNDS:-1}" \
  -e ALEMON_ROTATION_REQUESTS="${ALEMON_ROTATION_REQUESTS:-0}" \
  "${mounts[@]}" -w "$base" --entrypoint bash "$image" -se <<'LINUX'
if [[ -d /input-pack ]]; then
  cp /input-pack/{package.json,package-lock.json,*.tgz} .
  npm ci --offline --cache /cache --ignore-scripts --no-audit --no-fund --omit=dev
  cd node_modules/alemonjs
  mkdir -p node_modules
else
  cp -R /input-lib ./lib
fi
mkdir tests
cp /input-tests/*.mjs tests/
for mode in compat scoped; do
  export ALEMON_PROMISE_OBSERVATION="$mode" ALEMON_API_STRESS=0
  node -e 'console.log(process.platform, process.arch, process.version, process.env.ALEMON_PROMISE_OBSERVATION, require.resolve("@koa/router")); if(process.platform!=="linux"||!require("node:module").registerHooks) process.exit(1)'
  node --test --test-timeout=120000 tests/{http-drain,api-router,api-router-client,api-router-slope,api-router-reload,generation-lifetime,file-router,file-router-reload,app-hot-reload,router-budget,router-combined,router-control-flow,router-space,testing}.test.mjs
  ALEMON_ISOLATED=1 ALEMON_QUEUE_PROBE=1 ALEMON_SOAK_RATE=500 ALEMON_SOAK_OVERLAP=64 \
    ALEMON_SOAK_PAIRED=1 ALEMON_SOAK_FOLLOW_PARALLEL=4 ALEMON_API_PROBE=1 ALEMON_SOAK_BREAKDOWN=1 \
    ALEMON_API_DEPTH=3 ALEMON_API_STRIDE=3 ALEMON_SOAK_DIRECTORY_LINK=1 \
    node --expose-gc tests/api-router.soak.mjs 50 8 3 50
  node tests/router-rotation.mjs
  export ALEMON_API_STRESS=1
  node --expose-gc --test --test-timeout=180000 tests/{api-router.stress,api-router-reload.test,generation-lifetime.test,file-router.stress}.mjs
done
LINUX
