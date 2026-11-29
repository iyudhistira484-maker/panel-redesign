#!/usr/bin/env bash
# Same-runner recovery into an empty volume directory, before any HTTP cutover.
set -Eeuo pipefail
trap 'printf "HTTP checkpoint helper failed at line %s\n" "$LINENO" >&2' ERR
[[ ${RELAY_ENV:-} == staging && ${RELAY_DISPOSABLE_WINGS_CI:-} == 1 && ${RUNNER_ENVIRONMENT:-} == github-hosted && ${RELAY_BOOTSTRAP_SCENARIO:-} == legacy-panel ]]
root=${RELAY_WINGS_CONTRACT_DATA:?}
id=${1:?}
[[ $root =~ ^/tmp/tmp\.[A-Za-z0-9]+/data/volumes$ ]]
[[ $id =~ ^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$ ]]
daemon=relay-wings-contract
if docker inspect --format '{{.State.Running}}' "$id" 2>/dev/null | grep -qx true; then
  echo 'Refusing to restore while the HTTP workload is running' >&2
  exit 1
fi
umask 077
archive=$(mktemp "${root%/data/volumes}/http-pilot.XXXXXXXX.tar")
trap 'rm -f -- "$archive"' EXIT
docker exec "$daemon" tar --sort=name -C "$root/$id" -cf - . > "$archive"
size=$(stat -c %s "$archive")
[[ $size -gt 0 && $size -le 41943040 ]]
digest=$(sha256sum "$archive" | cut -d ' ' -f 1)
docker exec -i "$daemon" sh -euc '
  root=$1 id=$2 expected=$3
  src="$root/$id"
  [ -d "$src" ] && [ ! -L "$src" ]
  fresh=$(mktemp -d "$root/.http-pilot-restored.XXXXXXXX")
  trap '\''rm -rf -- "$fresh"'\'' EXIT
  cat > "$fresh/checkpoint.tar"
  actual=$(sha256sum "$fresh/checkpoint.tar" | cut -d " " -f 1)
  [ "$actual" = "$expected" ]
  mkdir "$fresh/restored"
  tar -C "$fresh/restored" --numeric-owner --same-owner -xf "$fresh/checkpoint.tar"
  tar --numeric-owner -C "$fresh/restored" --compare -f "$fresh/checkpoint.tar"
  [ ! -e "$root/.http-pilot-original-$id" ] && [ ! -L "$root/.http-pilot-original-$id" ]
  mv -- "$src" "$root/.http-pilot-original-$id"
  if ! mv -- "$fresh/restored" "$src"; then
    mv -- "$root/.http-pilot-original-$id" "$src"
    exit 1
  fi
' http-pilot "$root" "$id" "$digest" < "$archive"
printf '%s %s\n' "$size" "$digest"
