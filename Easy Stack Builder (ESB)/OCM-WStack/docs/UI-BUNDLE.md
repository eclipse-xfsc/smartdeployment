<!-- SPDX-License-Identifier: Apache-2.0 -->
# Standalone UI installation

This procedure installs only the ORCE UI and its MongoDB in an empty namespace.
The native OCM services, tenant keys, NATS, Gateway API, shared gateway and DNS/TLS
must already be provisioned by the platform operator. It does not install an OCM
stack or certify the FACIS IONOS platform.

## Prepare the release and configuration

Use the reviewed source release containing `charts-runtime/`, `deployment/` and
`image/`. Install Python 3.10+, kubectl and Helm 3.13+ or Helm 4. Set the intended
kubeconfig explicitly. Build the image with `docker build -t <registry>/ocm-ui:<tag>
image/`, publish it to the agreed registry and record its digest. Select
`<registry>/ocm-ui:<tag>@sha256:<digest>` in values. The dependency lockfile is
part of the source; runtime initialization uses `/opt/ocm-dependencies` when
available.

Prepare two private JSON files outside the source checkout:

1. `ui-values.json`: use `charts-runtime/values.yaml` as the field reference.
   Set `host`, immutable `image`, `imagePullSecrets`, storage class/sizes,
   `listenerSetName`, `listenerSectionName` (normally `https`), and `runtimeConfig`.
   Populate runtime configuration from `deployment/templates/runtime-config.json`,
   replacing every `@...@` placeholder. Point every service, NATS and crypto scope
   at the intended native tenant. Include native namespaces in `nativeNamespaces`
   when they differ from the new UI namespace. The shared `infrastructure`
   namespace is already allowed. Set `issuerCredentialEndpoint` to the actual
   native public route, not a guessed URL. When UI and issuer origins differ,
   set `issuerPublicOrigin` to the issuer's actual HTTPS origin (including its
   port, with no path or trailing slash). It defaults to `publicOrigin` for a
   colocated UI. Registration checks use this issuer origin for issuer identity,
   authorization servers, nonce, status and schema endpoints; `publicOrigin`
   continues to identify the UI for session/origin handling. An external tenant
   mismatch remains an error and does not trigger a write.
   Local status ownership uses the same issuer origin together with the configured
   tenant and issuer DIDs; moving the UI does not grant local revocation of peer credentials.
   Use `managedUpstreamTenant: true` when
   the platform owns tenant registration.
2. `ui-secrets.json`: a Kubernetes `v1/List` of Secrets in that same namespace.
   Include `ocm-orce-runtime` of type `Opaque`, containing `secrets.json` and
   `mongo-password`, plus the referenced registry pull Secret. `secrets.json`
   contains `editorUsername`, `editorHash`, `uiAdminHash`, `credentialSecret`,
   `offerKey`, `mongoPassword`, `mongoUri`, `tenantId`, and `tenantHost`.
   Use bcrypt cost 12 hashes for the passwords, independently generated random
   application keys, and a MongoDB URI for the new namespace:
   `mongodb://ocm_ui:<password>@ocm-ui-mongodb.<namespace>.svc.cluster.local:27017/ocm_ui?authSource=admin`.
   Generate these values through the operator's secret-management process.
   `mongo-password` must equal `mongoPassword`. Never place them in Helm values,
   source control, evidence or a PR. `secretChecksum` in values should be a SHA-256
   digest of the private secret configuration, so deliberate rotations restart
   the runtime; the helper itself refuses to overwrite an existing Secret.

The ListenerSet named by the values must expose the host with a valid certificate
and attach to the platform gateway. Configure its allowed namespaces, the
platform's ingress policies and any external OCM egress policies before this
procedure. For an alternate HTTPS listener without port-80 routing, set
`httpRedirectEnabled: false`. Public reachability requires an independent HTTPS
check; internal readiness alone does not prove DNS or TLS.

## Install and verify

```sh
python3 deployment/ui-bundle.py install \
  --namespace facis-ocm-ui --kubeconfig /private/facis-kubeconfig \
  --values /private/ui-values.json --secrets /private/ui-secrets.json --timeout 300
```

The helper runs Helm lint and template before creating resources, labels the
namespace it owns, serializes operations with a namespace lock, and waits for
rollout. It returns JSON with `status`, `revision`, timestamps and an error code
on failure. Check `https://<host>/orce/` and
`https://<host>/orce/ui-api/v1/health/ready`, then sign in and inspect Service
health. Native tenant registration may need its metadata publication interval.
The first administrator must complete the initial password-change flow.

Repeat the exact install command: `status: unchanged`, the same Helm revision
and unchanged Pod UIDs prove idempotency. Do not edit resources manually and
then expect this check to reconcile arbitrary drift; use a new reviewed values
revision for a managed upgrade.

## Rollback and uninstall

A failed upgrade uses Helm 3 `--atomic` or Helm 4 `--rollback-on-failure` with
`--cleanup-on-fail`. JSON reports whether the prior deployment and values were
restored. A failed initial install has no previous revision to restore. Fix the
input, then rerun; inspect `helm history ocm-orce-ui -n <namespace>` if needed.
Never delete a live operation lock while another installation is running.

```sh
# Retain namespace, UI database, PVCs and private configuration for recovery.
python3 deployment/ui-bundle.py uninstall \
  --namespace facis-ocm-ui --kubeconfig /private/facis-kubeconfig

# Only for an intentionally disposable UI installation: remove its UI data too.
python3 deployment/ui-bundle.py uninstall --purge \
  --namespace facis-ocm-ui --kubeconfig /private/facis-kubeconfig
```

Purge refuses an unowned namespace or unrelated resources and waits for namespace
deletion. Check the cloud storage reclaim status separately. Native credentials,
connections and shared infrastructure are outside this helper's deletion scope.

Record the release, image digest, platform version, timings, JSON and operator
identity. N-01 still requires a FACIS operator to execute this procedure unaided
on IONOS; an automated run on another provider is supporting evidence only.
