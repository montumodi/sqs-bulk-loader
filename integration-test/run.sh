#!/bin/sh
# Builds and starts AWS Emulator in a container, runs the integration tests against it, then stops it.
# Uses docker, or podman if docker isn't installed. Override with CONTAINER_CLI.
set -eu

cd "$(dirname "$0")/.."
CLI=${CONTAINER_CLI:-$(command -v docker >/dev/null 2>&1 && echo docker || echo podman)}
PORT=${EMULATOR_PORT:-9297}
NAME=sqs-bulk-loader-aws-emulator
FILES="$HOME/.aws/emulator/$PORT"

if [ "${REBUILD_EMULATOR:-}" = "1" ] || ! "$CLI" image inspect aws-emulator >/dev/null 2>&1; then
  "$CLI" build -t aws-emulator integration-test
fi

USERNS=""
if [ "$CLI" = "podman" ]; then USERNS="--userns=keep-id"; fi

mkdir -p "$HOME/.aws/emulator"
# shellcheck disable=SC2086
"$CLI" run -d --rm --name "$NAME" $USERNS --user "$(id -u):$(id -g)" --memory=2g \
  -p "127.0.0.1:$PORT:$PORT" -e HOME="$HOME" -v "$HOME/.aws/emulator:$HOME/.aws/emulator" \
  aws-emulator -p "$PORT" --telemetry off >/dev/null
trap '"$CLI" stop "$NAME" >/dev/null 2>&1 || true' EXIT

for i in $(seq 60); do
  if [ -f "$FILES/ca.pem" ] && curl -sf --cacert "$FILES/ca.pem" "https://127.0.0.1:$PORT/__admin/health" >/dev/null; then
    break
  fi
  if [ "$i" = 60 ]; then echo "AWS Emulator did not become healthy" >&2; "$CLI" logs "$NAME" >&2; exit 1; fi
  sleep 1
done

# Only the emulator's throwaway credentials may be used, never real ones.
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE
export AWS_ENDPOINT_URL="https://127.0.0.1:$PORT"
export AWS_SHARED_CREDENTIALS_FILE="$FILES/emulator_credentials"
export AWS_CONFIG_FILE="$FILES/config"
export AWS_EC2_METADATA_DISABLED=true
export AWS_REGION=us-east-1
export NODE_EXTRA_CA_CERTS="$FILES/ca.pem"

./node_modules/@hapi/lab/bin/lab ./integration-test/ -v --assert @hapi/code -l -m 30000
