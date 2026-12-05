#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
bash "$root/deployment/assets.sh" filters >"$tmp/filters.jq"
jq -n '{procedureVersion:12,instanceName:"test-ocm",domain:"example.org",tenantId:"test",peerHosts:["peer.example.org","peer.example.org"],credentialRefreshUrl:"https://issuer.example.org/refresh/{credentialId}",clearingCenterUrl:"https://clearing.example.org/v3"}' >"$tmp/config.json"
jq -L "$tmp" 'include "filters"; normalize_config' "$tmp/config.json" >"$tmp/normalized.json"
jq -e -L "$tmp" --slurpfile c "$tmp/normalized.json" 'include "filters"; template_values($c[0]) | runtime_integration_values($c[0]) |
  .offerIssuerHosts==["peer.example.org","test.example.org"] and .relationshipHosts==.offerIssuerHosts and
  .issuerDids==["did:web:test.example.org"] and .credentialRefreshUrl=="https://issuer.example.org/refresh/{credentialId}" and .clearingCenter.url=="https://clearing.example.org/v3"' "$root/deployment/templates/runtime-config.json" >/dev/null
for mutation in '.peerHosts=["*.example.org"]' '.peerHosts=["https://peer.example.org"]' '.credentialRefreshUrl="https://user:password@example.org/refresh/{credentialId}"' '.credentialRefreshUrl="https://issuer.example.org/refresh"' '.credentialRefreshUrl="https://issuer.example.org/{credentialId}/{unknown}"' '.clearingCenterUrl="http://clearing.example.org/v3"' '.clearingCenterUrl="https://clearing.example.org:8443/v3"' '.clearingCenterUrl="https://clearing.example.org/"' '.clearingCenterUrl="https://127.0.0.1/v3"'; do
  jq "$mutation" "$tmp/config.json" >"$tmp/invalid.json"
  if jq -L "$tmp" 'include "filters"; normalize_config' "$tmp/invalid.json" >/dev/null 2>&1; then echo 'FAIL: invalid integration setting accepted' >&2; exit 1; fi
done
jq -e -L "$tmp" 'include "filters"; . as $original | runtime_integration_values({}) == $original' "$root/deployment/templates/runtime-config.json" >/dev/null
jq '.trustedStatusIssuers=[{publicOrigin:"https://peer.example.org:8443",tenant:"peer",issuerDids:["did:web:peer.example.org%3A8443"]}]' "$tmp/config.json" >"$tmp/peer.json"
jq -e -L "$tmp" 'include "filters"; normalize_config | . as $c | runtime_integration_values($c) | .trustedStatusIssuers[0].tenant=="peer"' "$tmp/peer.json" >/dev/null
for mutation in '.trustedStatusIssuers=[{}]' '.trustedStatusIssuers=[{publicOrigin:"http://peer.example.org",tenant:"peer",issuerDids:["did:web:peer"]}]'; do
  jq "$mutation" "$tmp/config.json" >"$tmp/invalid.json"
  if jq -L "$tmp" 'include "filters"; normalize_config' "$tmp/invalid.json" >/dev/null 2>&1; then echo 'FAIL: invalid status issuer accepted' >&2; exit 1; fi
done
printf 'PASS: explicit peer and endpoint settings reach runtime; defaults remain unchanged\n'
