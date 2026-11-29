#!/usr/bin/env bash
# Disposable hosted fixture only. The caller must keep Wings stopped throughout.
set -euo pipefail
server=${1:-}
operation=${2:-}
name=${3:-}
root=${RELAY_WINGS_CONTRACT_DATA:-}
daemon=relay-wings-contract
[[ ${RELAY_DISPOSABLE_WINGS_CI:-} == 1 && ${RUNNER_ENVIRONMENT:-} == github-hosted && ${RELAY_BOOTSTRAP_SCENARIO:-} == legacy-panel ]]
[[ $root =~ ^/tmp/tmp\.[A-Za-z0-9]+/data/volumes$ ]]
[[ $server =~ ^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$ && $operation =~ ^[0-9a-f]{32}$ ]]
[[ $name =~ ^[A-Za-z0-9_][A-Za-z0-9_.\ -]{0,75}\.bin$ && $name != relay-transfer-* ]]
[[ $(docker inspect --format '{{.State.Status}}' "$daemon") == exited ]]
docker run --rm --pull never --network none --mount "type=bind,src=$root,dst=/volumes" --entrypoint /bin/sh relay-wings-contract-workload:ci -eu -c '
  base="/volumes/$1/fixture-docs"
  [ "$(realpath "$base")" = "$base" ] && [ -d "$base" ] || exit 1
  pending="$base/relay-transfer-$2.bin"
  published="$base/$3"
  [ ! -e "$published" ] && [ ! -L "$published" ] || exit 1
  [ ! -L "$pending" ] || exit 1
  if [ -e "$pending" ]; then
    [ -f "$pending" ] || exit 1
    rm -f -- "$pending"
  fi
  [ ! -e "$pending" ] && [ ! -L "$pending" ]
' fixture "$server" "$operation" "$name"
[[ $(docker inspect --format '{{.State.Status}}' "$daemon") == exited ]]
