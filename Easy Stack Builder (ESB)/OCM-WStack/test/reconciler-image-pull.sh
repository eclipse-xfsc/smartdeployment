#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
DEPLOYMENT="$ROOT/deployment"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
WORKDIR="$tmp"
JSON_LIB_DIR="$tmp"
CONFIG="$tmp/config.json"
bash "$DEPLOYMENT/assets.sh" filters >"$JSON_LIB_DIR/filters.jq"
source "$DEPLOYMENT/services.sh"

# Exercise the real installer rendering without cluster writes.
config_value() { jq -r "$1" "$CONFIG"; }
discover_api_egress() {
    printf '[]\n' >"$WORKDIR/api-egress.json"
    printf '%s\n' '{"spec":{"clusterIP":"10.96.0.1","ports":[{"name":"https","port":443}]}}' >"$WORKDIR/api-service.json"
}
discover_dns() { printf '[]\n' >"$1"; }
get_optional() { printf 'null\n' >"$1"; }
apply_json() { jq -e '.items|length>0' "$1" >/dev/null; }
emit() { :; }
fail() { printf '%s\n' "$*" >&2; return 1; }

for pull in '' 'existing-runtime-registry' ''; do
    jq -n --arg pull "$pull" '{runtimeImage:"registry.example.org/runtime:review-1",runtimeImagePullSecret:$pull}' >"$CONFIG"
    install_reconciler
    jq -e --arg pull "$pull" '
      [.items[]|select(.kind=="Deployment")][0].spec.template.spec |
      .containers[0].image=="registry.example.org/runtime:review-1" and
      .imagePullSecrets==(if $pull=="" then [] else [{name:$pull}] end) and
      any(.containers[0].env[]; .name=="OCM_GUARD_API_PORT" and .value=="443")
    ' "$WORKDIR/reconciler.json" >/dev/null
done
printf 'PASS: reconciler inherits runtime pull Secret; public and reset configurations clear stale references\n'
