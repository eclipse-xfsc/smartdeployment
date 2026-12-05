#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
bash "$root/deployment/assets.sh" filters >"$tmp/filters.jq"
cat >"$tmp/desired.json" <<'JSON'
[{"kind":"CustomResourceDefinition","metadata":{"name":"gateways.gateway.networking.k8s.io"},"spec":{"group":"gateway.networking.k8s.io","versions":[{"name":"v1","served":true,"storage":true}]}},
 {"kind":"CustomResourceDefinition","metadata":{"name":"envoyproxies.gateway.envoyproxy.io"},"spec":{"group":"gateway.envoyproxy.io","versions":[{"name":"v1alpha1","served":true,"storage":true}]}}]
JSON
jq '{items:[.[0] | .metadata.annotations={"gateway.networking.k8s.io/bundle-version":"v1.6.1","gateway.networking.k8s.io/channel":"standard"}]}' "$tmp/desired.json" >"$tmp/live.json"
jq -L "$tmp" --slurpfile live "$tmp/live.json" 'include "filters"; gateway_crd_plan($live[0])' "$tmp/desired.json" >"$tmp/plan.json"
jq -e '.retained==["gateways.gateway.networking.k8s.io"] and [.missing[].metadata.name]==["envoyproxies.gateway.envoyproxy.io"]' "$tmp/plan.json" >/dev/null
jq '.[0].spec.versions += [{name:"v1alpha3",served:true,storage:false}]' "$tmp/desired.json" >"$tmp/aliases.json"
jq -e -L "$tmp" --slurpfile live "$tmp/live.json" 'include "filters"; gateway_crd_plan($live[0]) | .retained==["gateways.gateway.networking.k8s.io"]' "$tmp/aliases.json" >/dev/null
jq --slurpfile plan "$tmp/plan.json" '.items += $plan[0].missing' "$tmp/live.json" >"$tmp/complete.json"
jq -e -L "$tmp" --slurpfile live "$tmp/complete.json" 'include "filters"; gateway_crd_plan($live[0]) | .missing==[]' "$tmp/desired.json" >/dev/null
jq '.items[0].metadata.annotations["gateway.networking.k8s.io/bundle-version"]="v1.4.0"' "$tmp/live.json" >"$tmp/old.json"
if jq -L "$tmp" --slurpfile live "$tmp/old.json" 'include "filters"; gateway_crd_plan($live[0])' "$tmp/desired.json" >/dev/null 2>&1; then
    echo 'FAIL: incompatible managed Gateway API accepted' >&2; exit 1
fi
jq '.items[0].spec.versions[0].served=false' "$tmp/live.json" >"$tmp/unserved.json"
if jq -L "$tmp" --slurpfile live "$tmp/unserved.json" 'include "filters"; gateway_crd_plan($live[0])' "$tmp/desired.json" >/dev/null 2>&1; then
    echo 'FAIL: unserved required API accepted' >&2; exit 1
fi
for managed in true false; do
    jq -n -L "$tmp" --argjson managed "$managed" 'include "filters";
      {gatewayApiManaged:$managed,externalDns:false,resolvedLbAnnotations:{},upstreamAnnotationKeys:[]} |
      network_values({argoRevision:"test"}).esbTemplatePatch' >"$tmp/patch-$managed.json"
done
jq -e 'contains("skipCrds: true") and contains("valuesObject: null")' "$tmp/patch-true.json" >/dev/null
jq -e 'contains("skipCrds: true") | not' "$tmp/patch-false.json" >/dev/null
jq -en -L "$tmp" 'include "filters";
  {gatewayApiManaged:true,externalDns:false,resolvedLbAnnotations:{"service.beta.kubernetes.io/do-loadbalancer-name":"esb-test"},
   upstreamAnnotationKeys:["load-balancer.hetzner.cloud/type"]} | network_overrides({})["INFRA/network/envoy"] |
  if has("envoy-gateway") then error("Preflight must render all CRDs") else . end |
  envoy_application_values(true) |
  .["envoy-gateway"].crds.enabled==false and
  .envoyProxy.service.annotations["load-balancer.hetzner.cloud/type"]==null and
  .envoyProxy.service.annotations["service.beta.kubernetes.io/do-loadbalancer-name"]=="esb-test"' >/dev/null
printf 'PASS: managed Gateway CRDs preserved, missing Envoy CRDs planned, incompatible APIs rejected\n'
