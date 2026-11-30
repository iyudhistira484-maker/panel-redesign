#!/usr/bin/env bash
set -euo pipefail
[[ "${RUNNER_ENVIRONMENT:-}" == github-hosted && "${GITHUB_WORKFLOW:-}" == Foundation ]]
: "${RELAY_CI_MYSQL_CONTAINER:?}" "${RELAY_CI_MYSQL_PORT:?}"
[[ "$RELAY_CI_MYSQL_CONTAINER" =~ ^[a-f0-9]+$ && "$RELAY_CI_MYSQL_PORT" =~ ^[0-9]+$ ]]
docker exec -i -e MYSQL_PWD=disposable-root-ci "$RELAY_CI_MYSQL_CONTAINER" mysql -uroot <<'SQL'
CREATE DATABASE relay_companion_ci;
CREATE USER 'relay_schema_ci'@'%' IDENTIFIED BY 'schema-fixture-ci';
CREATE USER 'relay_runtime_ci'@'%' IDENTIFIED BY 'runtime-fixture-ci';
GRANT ALL ON relay_companion_ci.* TO 'relay_schema_ci'@'%';
GRANT SELECT,INSERT,UPDATE,DELETE ON relay_companion_ci.* TO 'relay_runtime_ci'@'%';
SQL
export RELAY_ENV=production RELAY_COMPANION_PRODUCTION_OPT_IN=1
export RELAY_COMPANION_DATABASE_URL="mysql://relay_schema_ci:schema-fixture-ci@127.0.0.1:${RELAY_CI_MYSQL_PORT}/relay_companion_ci"
RELAY_COMPANION_SCHEMA_INIT=1 npm run companion:schema-init
if RELAY_COMPANION_SCHEMA_INIT=1 npm run companion:schema-init; then
  echo 'Already initialized schema was unexpectedly accepted' >&2
  exit 1
fi
work=$(mktemp -d)
pid=''
trap 'if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi; rm -rf "$work"' EXIT
export RELAY_COMPANION_CONFIG="$work/companion.json" RELAY_API_PORT=13211 RELAY_ORIGIN=https://relay.example.test
export RELAY_TOTP_KEY=$(openssl rand -base64 32) RELAY_TOKEN_PEPPER=$(openssl rand -base64 32)
export RELAY_COMPANION_DATABASE_URL="mysql://relay_runtime_ci:runtime-fixture-ci@127.0.0.1:${RELAY_CI_MYSQL_PORT}/relay_companion_ci"
(umask 077; printf '%s\n' '{"upstream":"https://panel.example.test","accounts":{},"targets":[]}' > "$RELAY_COMPANION_CONFIG")
node --import tsx api/companion-staging.ts > "$work/runtime.log" 2>&1 &
pid=$!
for _ in {1..30}; do
  kill -0 "$pid" || { cat "$work/runtime.log" >&2; exit 1; }
  if curl -fsS --max-time 1 http://127.0.0.1:13211/companion/ > "$work/index.html" 2>/dev/null; then break; fi
  sleep 1
done
grep -q 'companion/assets/' "$work/index.html"
[[ $(curl -sS --max-time 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:13211/api/v1/companion/servers) == 401 ]]
[[ $(curl -sS --max-time 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:13211/api/v1/account/keys) == 404 ]]
for _ in {1..5}; do
  if grep -q '"event":"companion_health_cycle"' "$work/runtime.log"; then break; fi
  sleep 1
done
grep -q '"event":"companion_health_cycle"' "$work/runtime.log"
echo '::notice::Companion candidate initialized a disposable schema and started with DML-only credentials'
