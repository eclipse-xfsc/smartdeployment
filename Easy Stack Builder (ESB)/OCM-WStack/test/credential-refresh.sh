#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
bash "$root/deployment/assets.sh" filters >"$tmp/filters.jq"
cat >"$tmp/fixture.json" <<'JSON'
{
 "pending":{"pending":[{"present":true,"claimReady":true,"claimReason":"Provisioned","externalSecretReason":"SecretDeleted","claim":"retrieval","externalSecret":"retrieval"}]},
 "claims":[{"kind":"ResourceClaim","metadata":{"name":"retrieval","namespace":"ocm-wstack","generation":1},"spec":{"externalSecretRef":{"name":"retrieval"}},"status":{"conditions":[{"type":"Ready","status":"True","reason":"Provisioned","observedGeneration":1}]}}],
 "external":[{"kind":"ExternalSecret","metadata":{"name":"retrieval","namespace":"ocm-wstack","uid":"owned-uid","resourceVersion":"42"},"spec":{"target":{"name":"retrieval"},"secretStoreRef":{"kind":"SecretStore","name":"openbao"},"data":[{"secretKey":"password","remoteRef":{"key":"ocm-wstack/system/cassandra","property":"password"}}]}}]
}
JSON
jq '.planned=(.claims+.external)' "$tmp/fixture.json" >"$tmp/valid.json"
check() { jq -L "$tmp" 'include "filters"; . as $f | .external | credential_refresh_targets($f.pending;$f.claims;$f.planned) | length' "$1"; }
[[ $(check "$tmp/valid.json") == 1 ]]
jq '.pending.pending[0].externalSecretReason="SecretSynced"' "$tmp/valid.json" >"$tmp/ready.json"
[[ $(check "$tmp/ready.json") == 0 ]]
jq '.claims[0].status.conditions[0].observedGeneration=0' "$tmp/valid.json" >"$tmp/stale.json"
[[ $(check "$tmp/stale.json") == 0 ]]
jq '.external[0].spec.data[0].remoteRef.key="another-tenant/passwords"' "$tmp/valid.json" >"$tmp/changed.json"
[[ $(check "$tmp/changed.json") == 0 ]]
jq '.pending.pending[0] += {present:false,claimReady:false,claimReason:"ClaimSecretPending"} |
    .claims[0].status.conditions[0] += {status:"False",reason:"ClaimSecretPending"}' "$tmp/valid.json" >"$tmp/initial.json"
[[ $(check "$tmp/initial.json") == 1 ]]
printf 'PASS: stale deletion status refreshes only the current validated credential claim\n'
