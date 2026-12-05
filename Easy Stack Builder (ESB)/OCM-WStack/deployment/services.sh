#!/usr/bin/env bash
# Native service configuration, dependency checks and guarded startup recovery.

validate_storage_scope() {
    jq -e '[.storageRegion,.storageCountry] | all(type=="string" and length>0 and .!="." and .!=".." and
        (test("[/\\\\\\x00-\\x1f]")|not))' "$CONFIG" >/dev/null ||
        fail STORAGE_SCOPE 'Native Storage geography is invalid.'
}

discover_storage_scope() {
    get_optional "$WORKDIR/retrieval-scope.json" ocm-wstack deployment credential-retrieval-service
    jq -e '[.spec.template.spec.containers[]? | select(.name=="credential-retrieval-service") | .env[]? |
        select(.name=="CREDENTIALRETRIEVAL_REGION" or .name=="CREDENTIALRETRIEVAL_COUNTRY")] | all(.[]; .valueFrom==null)' \
        "$WORKDIR/retrieval-scope.json" >/dev/null ||
        { fail STORAGE_SCOPE 'Resolve indirect Retrieval geography before configuring Storage.'; return 1; }
    update_config '([$deployment[0].spec.template.spec.containers[]? | select(.name=="credential-retrieval-service") | .env[]? |
        {key:.name,value:.value}] | from_entries) as $env |
        .storageRegion=($env.CREDENTIALRETRIEVAL_REGION // .storageRegion // "EU") |
        .storageCountry=($env.CREDENTIALRETRIEVAL_COUNTRY // .storageCountry // "DE")' --slurpfile deployment "$WORKDIR/retrieval-scope.json"
    validate_storage_scope
    emit "$(jq -c '{type:"storage-scope",storageRegion,storageCountry}' "$CONFIG")"
}

cassandra_compatibility() {
    local name=esb-ocm-cassandra-probes
    get_optional "$WORKDIR/cassandra-policy.json" '' clusterpolicy "$name"
    jq -e '.==null or (.metadata.annotations["meta.helm.sh/release-name"]=="esb-ocm-gateway" and
        .metadata.annotations["meta.helm.sh/release-namespace"]=="security")' "$WORKDIR/cassandra-policy.json" >/dev/null ||
        { fail OWNERSHIP 'Cassandra probe policy belongs to another installation.'; return 1; }
    apply_json "$ROOT/charts-gateway/templates/cassandra-probes.yaml"
    wait_resource_condition "clusterpolicy/$name" Ready "$TIMEOUT_SECONDS"
    get_optional "$WORKDIR/cassandra.json" infrastructure statefulset cassandra
    jq -e '.==null' "$WORKDIR/cassandra.json" >/dev/null && return 0
    jq -e '[.spec.template.spec.containers[]|select(.name=="cassandra")][0] |
        (.image|test("(^|/)library/cassandra:")) and
        all([.startupProbe,.readinessProbe,.livenessProbe][]; .exec.command==["/bin/bash","-ec","nodetool statusbinary | grep -q running"])' \
        "$WORKDIR/cassandra.json" >/dev/null || { fail CASSANDRA_CONTRACT 'Cassandra image or probe command differs from the configured native contract.'; return 1; }
    jq '. as $d | [.spec.template.spec.containers|to_entries[]|select(.value.name=="cassandra")][0] as $container |
        [{op:"test",path:"/metadata/resourceVersion",value:$d.metadata.resourceVersion}] +
        ["startupProbe","readinessProbe","livenessProbe" | . as $name |
         (if $container.value[$name].timeoutSeconds!=10 then
            {op:"add",path:("/spec/template/spec/containers/"+($container.key|tostring)+"/"+$name+"/timeoutSeconds"),value:10} else empty end),
         (if $name=="livenessProbe" and $container.value[$name].failureThreshold!=6 then
            {op:"add",path:("/spec/template/spec/containers/"+($container.key|tostring)+"/livenessProbe/failureThreshold"),value:6} else empty end)] +
        [($container.value.env // [] | map(select(.name!="MAX_HEAP_SIZE" and .name!="MAX_DIRECT_MEMORY_SIZE")) +
          [{name:"MAX_HEAP_SIZE",value:"6G"},{name:"MAX_DIRECT_MEMORY_SIZE",value:"2G"}]) as $env |
          if $container.value.env!=$env then
            {op:"add",path:("/spec/template/spec/containers/"+($container.key|tostring)+"/env"),value:$env} else empty end]' \
        "$WORKDIR/cassandra.json" >"$WORKDIR/cassandra-patch.json"
    if jq -e 'length>1' "$WORKDIR/cassandra-patch.json" >/dev/null; then
        run 30 kubectl -n infrastructure patch statefulset cassandra --type=json --patch-file "$WORKDIR/cassandra-patch.json"
        wait_workloads infrastructure statefulset/cassandra
    fi
    emit '{"type":"cassandra-probes","timeoutSeconds":10,"livenessFailureThreshold":6,"heapMax":"6G","directMemoryMax":"2G"}'
}

resolver_preflight() {
    get_optional "$WORKDIR/resolver.json" infrastructure service universal-resolver-service
    jq -e 'any(.spec.ports[]?; .port==8080)' "$WORKDIR/resolver.json" >/dev/null ||
        fail RESOLVER_SERVICE 'The native universal-resolver-service must expose port 8080.'
}

verification_pull_secret() {
    local name=esb-ocm-public-registry
    get_optional "$WORKDIR/pull-secret.json" ocm-wstack secret "$name"
    if jq -e '.!=null' "$WORKDIR/pull-secret.json" >/dev/null; then
        jq -e '.metadata.labels["app.kubernetes.io/managed-by"]=="esb-ocmwstack" and
            .type=="kubernetes.io/dockerconfigjson" and (.data[".dockerconfigjson"]|@base64d|fromjson)=={auths:{}}' \
            "$WORKDIR/pull-secret.json" >/dev/null || { fail OWNERSHIP 'The verification registry Secret belongs to another configuration.'; return 1; }
    else
        jq -n --arg name "$name" '{apiVersion:"v1",kind:"Secret",metadata:{name:$name,namespace:"ocm-wstack",
            labels:{"app.kubernetes.io/managed-by":"esb-ocmwstack"}},type:"kubernetes.io/dockerconfigjson",
            stringData:{".dockerconfigjson":"{\"auths\":{}}"}}' >"$WORKDIR/pull-secret-new.json"
        create_retained "$WORKDIR/pull-secret-new.json"
    fi
    get_optional "$WORKDIR/verification.json" ocm-wstack deployment credential-verification-service
    jq '[{op:"test",path:"/metadata/resourceVersion",value:.metadata.resourceVersion}] +
        [.spec.template.spec.imagePullSecrets // [] | to_entries[] |
         select(.value.name==null or (.value.name|type)!="string" or (.value.name|test("^\\s*$"))) |
         {op:"remove",path:("/spec/template/spec/imagePullSecrets/"+(.key|tostring))}] | .[0:1] + (.[1:]|reverse)' \
        "$WORKDIR/verification.json" >"$WORKDIR/pull-secret-patch.json"
    if jq -e 'length>1' "$WORKDIR/pull-secret-patch.json" >/dev/null; then
        run 30 kubectl -n ocm-wstack patch deployment credential-verification-service --type=json --patch-file "$WORKDIR/pull-secret-patch.json"
    fi
}

native_prerequisites() {
    install_reconciler
    resolver_preflight
    verification_pull_secret
    local name=esb-credential-verification-cassandra
    get_optional "$WORKDIR/cassandra-secret-ref.json" ocm-wstack externalsecret "$name"
    jq -e '.==null or .metadata.labels["app.kubernetes.io/managed-by"]=="esb-ocmwstack"' \
        "$WORKDIR/cassandra-secret-ref.json" >/dev/null || { fail OWNERSHIP 'The native Cassandra ExternalSecret has another owner.'; return 1; }
    jq -n --arg name "$name" '{apiVersion:"external-secrets.io/v1",kind:"ExternalSecret",
        metadata:{name:$name,namespace:"ocm-wstack",labels:{"app.kubernetes.io/managed-by":"esb-ocmwstack"}},
        spec:{refreshInterval:"15m",secretStoreRef:{name:"infrastructure-openbao",kind:"ClusterSecretStore"},
        target:{name:$name,creationPolicy:"Owner",deletionPolicy:"Retain"},
        data:[{secretKey:"cassandra-password",remoteRef:{key:"cassandra/cassandra",property:"password"}}]}}' >"$WORKDIR/cassandra-secret-ref-new.json"
    apply_json "$WORKDIR/cassandra-secret-ref-new.json"
    wait_resource_condition "externalsecret/$name" Ready "$TIMEOUT_SECONDS" ocm-wstack
    emit '{"type":"ocm-prerequisites","cassandraSecret":"esb-credential-verification-cassandra"}'
}

discover_api_egress() {
    kube_json "$WORKDIR/api-service.json" -n default get service kubernetes -o json
    kube_json "$WORKDIR/api-slices.json" -n default get endpointslices.discovery.k8s.io -l kubernetes.io/service-name=kubernetes -o json
    printf 'null\n' >"$WORKDIR/api-endpoints.json"
    jq -L "$JSON_LIB_DIR" --slurpfile slices "$WORKDIR/api-slices.json" 'include "filters"; api_backends($slices[0];null)' \
        "$WORKDIR/api-service.json" >"$WORKDIR/api-backends.json"
    if jq -e 'length==0' "$WORKDIR/api-backends.json" >/dev/null; then
        kube_json "$WORKDIR/api-endpoints.json" -n default get endpoints kubernetes -o json
        jq -L "$JSON_LIB_DIR" --slurpfile slices "$WORKDIR/api-slices.json" --slurpfile endpoints "$WORKDIR/api-endpoints.json" \
            'include "filters"; api_backends($slices[0];$endpoints[0])' "$WORKDIR/api-service.json" >"$WORKDIR/api-backends.json"
    fi
    jq -L "$JSON_LIB_DIR" --slurpfile backends "$WORKDIR/api-backends.json" \
        'include "filters"; api_egress($backends[0])' "$WORKDIR/api-service.json" >"$WORKDIR/api-egress.json"
}

install_reconciler() {
    discover_api_egress
    discover_dns "$WORKDIR/guard-dns-egress.json"
    local checksum
    checksum=$(cat "$DEPLOYMENT/reconcile.sh" "$JSON_LIB_DIR/filters.jq" | sha256sum | cut -d ' ' -f 1)
    jq -L "$JSON_LIB_DIR" --arg image "$(config_value '.runtimeImage')" \
        --arg pullSecret "$(config_value '.runtimeImagePullSecret')" --arg checksum "$checksum" \
        --rawfile script "$DEPLOYMENT/reconcile.sh" --rawfile filters "$JSON_LIB_DIR/filters.jq" --slurpfile egress "$WORKDIR/api-egress.json" \
        --slurpfile dns "$WORKDIR/guard-dns-egress.json" --slurpfile api "$WORKDIR/api-service.json" '
        include "filters";
        .items |= map(if .kind=="ConfigMap" then .data={"reconcile.sh":$script,"filters.jq":$filters}
        elif .kind=="Deployment" then .spec.template.spec.containers[0].image=$image |
            .spec.template.spec.imagePullSecrets=(if $pullSecret=="" then [] else [{name:$pullSecret}] end) |
            .spec.template.spec.containers[0].env=[
                {name:"OCM_GUARD_API_ADDRESS",value:$api[0].spec.clusterIP},
                {name:"OCM_GUARD_API_PORT",value:($api[0]|api_https_port|.port|tostring)}] |
            .spec.template.metadata.annotations["esb.xfsc.io/source"]=$checksum
        elif .kind=="NetworkPolicy" then .spec.egress=(.spec.egress[0:1]+$dns[0]+$egress[0]+.spec.egress[1:]) else . end)' \
        "$DEPLOYMENT/templates/reconciler.json" >"$WORKDIR/reconciler.json"
    local kind namespace name
    while IFS=$'\t' read -r kind namespace name; do
        [[ $namespace != '-' ]] || namespace=''
        get_optional "$WORKDIR/guard-existing.json" "$namespace" "$kind" "$name"
        jq -e '.==null or .metadata.labels["app.kubernetes.io/managed-by"]=="esb-ocmwstack"' "$WORKDIR/guard-existing.json" >/dev/null ||
            { fail OWNERSHIP 'A reconciler resource belongs to another owner.'; return 1; }
    done < <(jq -r '.items[] | [.kind,(.metadata.namespace // "-"),.metadata.name] | @tsv' "$WORKDIR/reconciler.json")
    apply_json "$WORKDIR/reconciler.json"
    emit "$(jq -cn --arg image "$(config_value '.runtimeImage')" '{type:"ocm-guard",state:"installed",image:$image}')"
}

guard_status() {
    if ! run_capture "$WORKDIR/guard-response.json" 20 kubectl get --raw=/api/v1/namespaces/ocm-wstack/services/http:esb-ocm-guard:8080/proxy/status; then
        printf '{"ready":false,"code":"GUARD_UNREACHABLE"}\n' >"$WORKDIR/guard-status.json"
        return 0
    fi
    if ! jq -e 'type=="object" and (.ready|type)=="boolean"' "$WORKDIR/guard-response.json" >/dev/null; then
        printf '{"ready":false,"code":"GUARD_INVALID_RESPONSE"}\n' >"$WORKDIR/guard-status.json"
        return 0
    fi
    kube_json "$WORKDIR/guard-deployments.json" -n ocm-wstack get deployments -o json
    kube_json "$WORKDIR/guard-pods.json" -n ocm-wstack get pods -o json
    kube_json "$WORKDIR/guard-replicasets.json" -n ocm-wstack get replicasets -o json
    jq -L "$JSON_LIB_DIR" --slurpfile deployments "$WORKDIR/guard-deployments.json" \
        --slurpfile pods "$WORKDIR/guard-pods.json" --slurpfile replicasets "$WORKDIR/guard-replicasets.json" --argjson now "$(date +%s)" '
        include "filters"; validate_guard_status($deployments[0].items;$pods[0].items;$replicasets[0].items;$now)' \
        "$WORKDIR/guard-response.json" >"$WORKDIR/guard-status.json"
}

save_recovery_evidence() {
    get_optional "$WORKDIR/recovery-marker.json" ocm-wstack configmap esb-retrieval-migration-recovery
    jq -e '.==null or .metadata.labels["app.kubernetes.io/managed-by"]=="esb-ocmwstack"' "$WORKDIR/recovery-marker.json" >/dev/null ||
        { fail OWNERSHIP 'Retrieval recovery evidence belongs to another owner.'; return 1; }
    jq '{apiVersion:"v1",kind:"ConfigMap",metadata:{name:"esb-retrieval-migration-recovery",namespace:"ocm-wstack",
        labels:{"app.kubernetes.io/managed-by":"esb-ocmwstack"}},data:{"recovery.json":(.|tojson)}}' \
        "$WORKDIR/recovery-evidence.json" >"$WORKDIR/recovery-marker-new.json"
    apply_json "$WORKDIR/recovery-marker-new.json"
}

retrieval_recovery_contract() {
    jq -L "$JSON_LIB_DIR" --slurpfile pods "$WORKDIR/retrieval-pods.json" \
        'include "filters"; retrieval_recovery_contract($pods[0])' "$WORKDIR/retrieval-deployment.json"
}

repair_retrieval() {
    retrieval_recovery_contract >"$WORKDIR/recovery-contract.json"
    jq -e '.==null' "$WORKDIR/recovery-contract.json" >/dev/null && return 0
    local secret pod checksum
    secret=$(jq -r '.secret' "$WORKDIR/recovery-contract.json")
    kube_json "$WORKDIR/retrieval-secret.json" -n ocm-wstack get secret "$secret" -o json
    kube_json "$WORKDIR/cassandra-pods.json" -n infrastructure get pods -l app.kubernetes.io/name=cassandra -o json
    pod=$(jq -er '[.items[] | select(.metadata.deletionTimestamp==null and any(.status.containerStatuses[]?; .name=="cassandra" and .ready))][0].metadata.name // empty' "$WORKDIR/cassandra-pods.json") ||
        { fail RETRIEVAL_RECOVERY_DATABASE 'No ready Cassandra container is available.'; return 1; }
    bash "$DEPLOYMENT/retrieval-recovery.sh" schema >"$WORKDIR/retrieval-v001.cql"
    bash "$DEPLOYMENT/retrieval-recovery.sh" schema >"$WORKDIR/retrieval-v001.cql"
    checksum=8968c7a3719d337d84846d35aa370462e9977641cb2a876046ee82ade7bbb864
    [[ $(sha256sum "$WORKDIR/retrieval-v001.cql" | cut -d ' ' -f 1) == "$checksum" ]] ||
        { fail RETRIEVAL_MIGRATION_CHECKSUM 'Packaged native migration checksum changed.'; return 1; }
    jq --arg checksum "$checksum" --rawfile cql "$WORKDIR/retrieval-v001.cql" \
        '{username:(.data.username|@base64d),password:(.data.password|@base64d),host:"cassandra.infrastructure.svc.cluster.local",port:9042,cql:$cql,checksum:$checksum,mode:"inspect"}' \
        "$WORKDIR/retrieval-secret.json" >"$WORKDIR/recovery-input.json"
    local program
    program=$(bash "$DEPLOYMENT/retrieval-recovery.sh" program)
    if ! run_capture "$WORKDIR/recovery-inspection.json" 180 kubectl -n infrastructure exec -i "$pod" -c cassandra \
        -- python3 -c "$program" <"$WORKDIR/recovery-input.json"; then
        fail RETRIEVAL_RECOVERY 'Native migration inspection failed.'
        return 1
    fi
    jq -e '.state!="blocked" and (.state|type)=="string"' "$WORKDIR/recovery-inspection.json" >/dev/null ||
        { fail RETRIEVAL_RECOVERY 'Native migration inspection did not return a supported result.'; return 1; }
    jq -e '.state=="repairable"' "$WORKDIR/recovery-inspection.json" >/dev/null || return 0
    jq --slurpfile contract "$WORKDIR/recovery-contract.json" --arg checksum "$checksum" --arg now "$(timestamp)" \
        '.+$contract[0]+{checksum:$checksum,checkedAt:$now}|del(.secret)' "$WORKDIR/recovery-inspection.json" >"$WORKDIR/recovery-evidence.json"
    save_recovery_evidence
    kube_json "$WORKDIR/retrieval-deployment.json" -n ocm-wstack get deployment credential-retrieval-service -o json
    kube_json "$WORKDIR/retrieval-current-pods.json" -n ocm-wstack get pods -l app.kubernetes.io/name=credential-retrieval-service -o json
    jq '.items' "$WORKDIR/retrieval-current-pods.json" >"$WORKDIR/retrieval-pods.json"
    retrieval_recovery_contract >"$WORKDIR/recovery-contract-next.json"
    jq -e '.==null' "$WORKDIR/recovery-contract-next.json" >/dev/null && return 0
    jq -e --slurpfile old "$WORKDIR/recovery-contract.json" '.==$old[0]' "$WORKDIR/recovery-contract-next.json" >/dev/null ||
        { fail RETRIEVAL_RECOVERY_CONTRACT 'The Retrieval recovery contract changed during inspection.'; return 1; }
    jq --slurpfile inspection "$WORKDIR/recovery-inspection.json" '.mode="repair"|.expected=$inspection[0].before' \
        "$WORKDIR/recovery-input.json" >"$WORKDIR/recovery-repair-input.json"
    if ! run_capture "$WORKDIR/recovery-result.json" 180 kubectl -n infrastructure exec -i "$pod" -c cassandra \
        -- python3 -c "$program" <"$WORKDIR/recovery-repair-input.json"; then
        fail RETRIEVAL_RECOVERY 'Native migration recovery stopped; inspect its evidence before retrying.'
        return 1
    fi
    jq -e '.state=="repaired" or .state=="not-needed"' "$WORKDIR/recovery-result.json" >/dev/null ||
        { fail RETRIEVAL_RECOVERY 'Native migration recovery was not confirmed.'; return 1; }
    jq --slurpfile result "$WORKDIR/recovery-result.json" --arg now "$(timestamp)" '.+$result[0]+{finishedAt:$now}' \
        "$WORKDIR/recovery-evidence.json" >"$WORKDIR/recovery-evidence-next.json"
    mv "$WORKDIR/recovery-evidence-next.json" "$WORKDIR/recovery-evidence.json"
    save_recovery_evidence
    emit "$(jq -c '{type:"migration-recovery",service:"credential-retrieval",state,version:1,checksum,evidence:"ocm-wstack/esb-retrieval-migration-recovery"}' "$WORKDIR/recovery-evidence.json")"
}

native_credential_status() {
    kube_json "$WORKDIR/startup-claims.json" -n ocm-wstack get resourceclaims.resources.xfsc.io -o json
    kube_json "$WORKDIR/startup-external.json" -n ocm-wstack get externalsecrets.external-secrets.io -o json
    kube_json "$WORKDIR/startup-secrets.json" -n ocm-wstack get secrets -o json
    json_program '.items | native_credential_status($claims[0].items;$external[0].items;$secrets[0].items)' \
        --slurpfile claims "$WORKDIR/startup-claims.json" --slurpfile external "$WORKDIR/startup-external.json" \
        --slurpfile secrets "$WORKDIR/startup-secrets.json" "$WORKDIR/startup-deployments.json" >"$WORKDIR/credential-status.json"
    emit "$(jq '.+{type:"ocm-credentials",phase:"ocm-startup"}' "$WORKDIR/credential-status.json")"
}

refresh_pending_credentials() {
    [[ -f $WORKDIR/provider-documents.json ]] ||
        { fail CHART_PLAN 'The validated credential plan is unavailable.'; return 1; }
    json_program '.items | credential_refresh_targets($pending[0];$claims[0].items;$planned[0])' \
        --slurpfile pending "$WORKDIR/credential-status.json" --slurpfile claims "$WORKDIR/startup-claims.json" \
        --slurpfile planned "$WORKDIR/provider-documents.json" "$WORKDIR/startup-external.json" >"$WORKDIR/credential-refresh.json"
    local name uid previous now
    [[ -f $WORKDIR/credential-refresh-times.json ]] || printf '{}\n' >"$WORKDIR/credential-refresh-times.json"
    while IFS=$'\t' read -r name uid; do
        now=$SECONDS
        previous=$(jq -r --arg uid "$uid" '.[$uid] // -60' "$WORKDIR/credential-refresh-times.json")
        ((now-previous >= 60)) || continue
        jq --arg uid "$uid" --arg sync "${ESB_LEASE_HOLDER:-esb}-$(date +%s)-$now" '
            .[] | select(.metadata.uid==$uid) |
            [{op:"test",path:"/metadata/uid",value:.metadata.uid},
             {op:"test",path:"/metadata/resourceVersion",value:.metadata.resourceVersion},
             {op:"add",path:"/metadata/annotations",value:((.metadata.annotations // {})+{"force-sync":$sync})}]' \
            "$WORKDIR/credential-refresh.json" >"$WORKDIR/credential-refresh-patch.json"
        verify_lease
        if run_capture "$WORKDIR/credential-refreshed.json" 30 kubectl -n ocm-wstack patch externalsecret "$name" \
            --type=json --patch-file "$WORKDIR/credential-refresh-patch.json"; then
            jq --arg uid "$uid" --argjson now "$now" '.[$uid]=$now' "$WORKDIR/credential-refresh-times.json" >"$WORKDIR/credential-refresh-times-next.json"
            mv "$WORKDIR/credential-refresh-times-next.json" "$WORKDIR/credential-refresh-times.json"
            emit "$(jq -cn --arg name "$name" '{type:"credential-refresh",phase:"ocm-startup",externalSecret:$name}')"
        elif grep -Eiq 'Conflict|object has been modified|test failed|test operation does not apply|NotFound' "$LAST_ERROR"; then
            # Read the updated resource on the next startup pass.
            continue
        else
            fail KUBERNETES "Credential refresh failed for $name: $(safe_error "$LAST_ERROR")"
            return 1
        fi
    done < <(jq -r '.[] | [.metadata.name,.metadata.uid] | @tsv' "$WORKDIR/credential-refresh.json")
}

native_startup() {
    local started=$SECONDS name pod dirty
    local targets=(credential-retrieval-service)
    [[ $(optional_value '.runtimeServices.didcomm') != '' ]] || targets+=(didcomm-connector)
    while ((SECONDS-started < TIMEOUT_SECONDS)); do
        kube_json "$WORKDIR/startup-deployments.json" -n ocm-wstack get deployments -o json
        jq -L "$JSON_LIB_DIR" --slurpfile c "$CONFIG" 'include "filters"; native_empty_pull_patches($c[0])' \
            "$WORKDIR/startup-deployments.json" >"$WORKDIR/native-empty-pulls.json"
        while IFS= read -r name; do
            jq --arg name "$name" '.[]|select(.name==$name)|.patch' "$WORKDIR/native-empty-pulls.json" >"$WORKDIR/native-pull-patch.json"
            run 30 kubectl -n ocm-wstack patch deployment "$name" --type=json --patch-file "$WORKDIR/native-pull-patch.json"
        done < <(jq -r '.[].name' "$WORKDIR/native-empty-pulls.json")
        native_credential_status
        refresh_pending_credentials
        jq '[.items[]|select(.metadata.name=="credential-retrieval-service")][0]' "$WORKDIR/startup-deployments.json" >"$WORKDIR/retrieval-deployment.json"
        if jq -e '.!=null and .spec.strategy.type!="Recreate"' "$WORKDIR/retrieval-deployment.json" >/dev/null; then
            jq '[{op:"test",path:"/metadata/resourceVersion",value:.metadata.resourceVersion},{op:"add",path:"/spec/strategy",value:{type:"Recreate"}}]' \
                "$WORKDIR/retrieval-deployment.json" >"$WORKDIR/retrieval-strategy.json"
            run 30 kubectl -n ocm-wstack patch deployment credential-retrieval-service --type=json --patch-file "$WORKDIR/retrieval-strategy.json"
            sleep 1
            continue
        fi
        jq -L "$JSON_LIB_DIR" --args 'include "filters"; [.items[]|select(.metadata.name as $name | $ARGS.positional|index($name)!=null)|
            {name:.metadata.name,ready:ready_workload,available:(.status.availableReplicas // 0)}]' \
            "${targets[@]}" <"$WORKDIR/startup-deployments.json" >"$WORKDIR/startup-status.json"
        if jq -e --argjson count "${#targets[@]}" 'length==$count and all(.[];.ready)' "$WORKDIR/startup-status.json" >/dev/null &&
            jq -e '.ready' "$WORKDIR/credential-status.json" >/dev/null; then
            guard_status
            jq -e '.ready' "$WORKDIR/guard-status.json" >/dev/null && return 0
            emit "$(jq '.+{type:"ocm-guard",phase:"ocm-startup"}' "$WORKDIR/guard-status.json")"
        fi
        kube_json "$WORKDIR/startup-pods.json" -n ocm-wstack get pods -o json
        jq '[.items[] | select(.metadata.labels["app.kubernetes.io/name"]=="credential-retrieval-service")]' \
            "$WORKDIR/startup-pods.json" >"$WORKDIR/retrieval-pods.json"
        dirty=false
        while IFS= read -r pod; do
            if run_capture "$WORKDIR/retrieval-log" 20 kubectl -n ocm-wstack logs "$pod" -c credential-retrieval-service --tail=25 --previous &&
                grep -qF 'migration V001 (create offerings table) is marked dirty' "$WORKDIR/retrieval-log"; then dirty=true; fi
        done < <(jq -r '.[] | select(any(.status.containerStatuses[]?; .name=="credential-retrieval-service" and .ready!=true and .restartCount>0)) | .metadata.name' "$WORKDIR/retrieval-pods.json")
        emit "$(jq -cn --slurpfile services "$WORKDIR/startup-status.json" --argjson elapsed "$((SECONDS-started))" \
            '{type:"ocm-startup",phase:"ocm-wstack",services:$services[0],elapsedSeconds:$elapsed}')"
        [[ $dirty != true ]] || repair_retrieval
        sleep 10
    done
    if jq -e '.ready==false' "$WORKDIR/credential-status.json" >/dev/null; then
        fail OCM_CREDENTIALS_PENDING "Native credentials are pending for: $(jq -r '[.pending[].workload]|unique|join(", ")' "$WORKDIR/credential-status.json"). See ocm-credentials progress for claim and Secret status."
        return 1
    fi
    fail OCM_STARTUP 'Native services and their credential/listener checks did not become ready.'
}
