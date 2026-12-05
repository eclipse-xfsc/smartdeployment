#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
bash "$root/deployment/assets.sh" filters >"$tmp/filters.jq"
jq -n '{procedureVersion:12,instanceName:"test-ocm",domain:"example.org",tenantId:"test",nativeImageOverrides:{
  signer:{repository:"registry.example.org",name:"review/signer",tag:("review-1@sha256:"+("a"*64)),pullSecrets:"review-pull"},
  sdjwt:{repository:"registry.example.org",name:"review/sdjwt",tag:("review-1@sha256:"+("b"*64))},
  status:{repository:"registry.example.org",name:"review/status",tag:("review-1@sha256:"+("c"*64))},
  contentsigner:{repository:"registry.example.org",name:"review/content",tag:("review-1@sha256:"+("d"*64)),pullSecrets:"review-pull"},
  didcomm:{repository:"registry.example.org",name:"review/didcomm",tag:("review-1@sha256:"+("e"*64)),pullSecrets:"review-pull"},
  retrieval:{repository:"registry.example.org",name:"review/retrieval",tag:("review-1@sha256:"+("f"*64)),pullSecrets:"review-pull"}}}' >"$tmp/input.json"
jq -L "$tmp" 'include "filters"; normalize_config' "$tmp/input.json" >"$tmp/config.json"
jq -e -L "$tmp" --slurpfile c "$tmp/config.json" 'include "filters"; native_image_values($c[0]) |
  .["OCM W-Stack/Crypto Service"].signer.image.pullSecrets=="review-pull" and
  .["OCM W-Stack/Status List Service Chart"]["status-list-service"].image.sha=="" and
  .["OCM W-Stack/Dummy Content Signer"].dummycontentsigner.image.pullSecrets=="review-pull" and
  .["OCM W-Stack/Didcomm"]["didcomm-connector"].image.name=="review/didcomm" and
  .["OCM W-Stack/Credential Retrieval"]["credential-retrieval-service"].image.name=="review/retrieval" and
  .["OCM W-Stack/Policy Chart"].policy.image.tag=="1.1.2"' "$root/deployment/templates/native-overrides.json" >/dev/null
for mutation in '.nativeImageOverrides.signer.tag="latest"' '.nativeImageOverrides.signer.extra="unexpected"' '.nativeImageOverrides.unknown=.nativeImageOverrides.signer'; do
  jq "$mutation" "$tmp/input.json" >"$tmp/invalid.json"
  if jq -L "$tmp" 'include "filters"; normalize_config' "$tmp/invalid.json" >/dev/null 2>&1; then echo 'FAIL: invalid image override accepted' >&2; exit 1; fi
done
jq -e -L "$tmp" 'include "filters"; . as $original | native_image_values({}) == $original' "$root/deployment/templates/native-overrides.json" >/dev/null
jq -n -e -L "$tmp" --slurpfile c "$tmp/config.json" 'include "filters";
  {items:[{metadata:{name:"dummycontentsigner",resourceVersion:"fixture"},spec:{template:{spec:{imagePullSecrets:[{}]}}}},
          {metadata:{name:"unrelated"},spec:{template:{spec:{imagePullSecrets:[{}]}}}}]} |
  native_empty_pull_patches($c[0]) | length==1 and .[0].name=="dummycontentsigner" and .[0].patch[2].value[0].name=="review-pull"' >/dev/null
jq -n -e -L "$tmp" --slurpfile c "$tmp/config.json" \
  --slurpfile overrides "$root/deployment/templates/native-overrides.json" \
  --rawfile routing "$root/deployment/templates/routing-patch.yaml" 'include "filters";
  $c[0] | native_values({argoRevision:"fixture"};$overrides[0];$routing) |
  .esbTemplatePatch | startswith("{{ if eq .path.path \"OCM W-Stack/Credential Verification Service Chart\" }}\nmetadata:\n  annotations:\n    argocd.argoproj.io/compare-options: ServerSideDiff=true\n{{ end }}\n" + $routing)' >/dev/null
printf 'PASS: explicit native images are pinned, defaults preserved, and server-side diff is scoped to Verifier\n'
