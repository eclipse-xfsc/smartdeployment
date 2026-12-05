<!-- SPDX-License-Identifier: Apache-2.0 -->

# CR01 functional review decisions — 4 December 2026

Status: implemented review candidate, **awaiting principal acceptance**. The baseline is smartdeployment `8f17b33a3c4021bb0950a351b6c2d3a18ad0b1b7`. Version `12.6.4` identifies the package lineage; these changes are unreleased and must not be confused with the previously delivered binary. This document supersedes conflicting implementation descriptions in the October ADR, accessibility and helper-estimate reports. It does not record eco/FACIS approval.

## Runtime and installation

The dedicated ORCE/Vue architecture remains. The optional prebuilt runtime image includes locked dependencies; chart flows and UI are seeded separately. See [UI-BUNDLE.md](UI-BUNDLE.md) for standalone install, repeat install, rollback and uninstall procedures. The default legacy init-install path remains available.

UI MongoDB stores accounts, sessions, coordination, configuration, audit and verification metadata. Native OCM Storage remains the credential system of record. Native Retrieval performs clearance and publishes storage events. Acceptance confirms exact returned payloads by bounded readback, retries transient read failures within 12 seconds, and never issues a second storage PUT or repeats clearance to hide an uncertain result.

## Native compatibility changes and acceptance deviation

Seven native services have explicit review image overrides: Signer, SD-JWT, Status, Content Signer, Storage, DIDComm and Retrieval. This differs from F-09's unchanged-native-images condition and requires an explicit principal decision. The manifest accompanying the patch packet records each base and deployed digest.

- Signer/SD-JWT/Status: native HTTP verdict compatibility, explicit validity, signed status-list verification and index handling.
- Content Signer: four reference business templates, extensible JSON claims, target DID/validity options and preservation of nondefault issuer ports in did:web.
- Storage: bounded concurrent decryption with race-tested aggregation; migration bytes remain LF-stable.
- DIDComm: connection-event properties are copied before enrichment, including when Cassandra returns a nil map.
- Retrieval: did:web issuer binding retains the URI authority's explicit port. Native proof and origin checks remain active. Existing upstream service-test failures are disclosed separately; the full upstream suite is not claimed green.

The four reference templates are not a claim of Gaia-X certification or acceptance of the business vocabulary. Issuer bootstrap validates all owned tenant endpoints and can repair configuration when the runtime owns registration. External tenant configuration conflicts are reported rather than silently taken over.

## UI/API behavior

- Issuance validates JSON object claims, target DID and validity before contacting OCM; unsupported issuance options fail explicitly. Renewal requests a new native offer for the original holder and preserves the old credential.
- Credential status is freshly checked through native Status; unsupported/unavailable status is not shown as active. Open detail views refresh on hints as well as polling. Verification history identifies actual actors without inventing their DIDs.
- Concurrent reads of the same scoped native status entry share only the pending request; completed verdicts are never cached. Revocation clears pending sharing after acknowledgement or an uncertain outcome so a later read cannot join a pre-mutation check.
- Relationships list and detail query the native block registry. Detail exposes `did`, `label`, `createdAt`, `group`, `blocked`, `status`, and available `issuer`, `holder`, `credential`, `direction` metadata. Missing lineage is null/unknown, not inferred.
- Provenance follows explicit credential references and resolves the DID-document envelope. Shared issuer/holder identities alone do not prove a credential lineage.
- Committed mutations publish scoped invalidations on the NATS observer subject `ui.events.ocm`, CloudEvent type `ocm.ui.changed`. Each runtime filters tenant/group before forwarding `ui:hint`. Disconnected NATS uses local refresh plus polling; that fallback is not recorded as successful NATS delivery.
- New DIDComm invitations/acceptances carry tenant/group properties. The UI observes the connector's configured `<didcommTopic>-invitation` completion subject and event type, filtered by those properties. It does not subscribe to the connector command subject. Older unscoped invitations retain the polling fallback.
- Socket `ui:action` uses the same operation permission, scope, CSRF, coordination and audit path as HTTP. A `ui:hint` is an instruction to fetch authorized state, not credential content.

## Evidence and outstanding acceptance

The review packet separates automated regressions, live APIs, browser evidence and human acceptance. Twenty standalone UI installation cycles passed, including repeated install, rollback and cleanup; this is not an independent FACIS/IONOS deployment. The two test OCM tenants have separate processes, issuer keys, NATS and UI databases but share a physical cluster and parts of its infrastructure.

Clearing Center acceptance still requires the agreed operational endpoint and signed input credentials. Approved wireframes, independent operator walkthrough, eco ADR acceptance, cross-browser coverage, recorded handover, actual upstream CI/merge and release are not implied by local tests. Additional security-finding remediation is excluded by the user; no finding is converted into a pass or a principal waiver.

## Permission-specific UI and verifier contract follow-up

Users with an action permission but without the corresponding read permission can use Actions by ID for their permitted credential, relationship or user/role operations. The page never fetches a forbidden list and never adds backend grants. A user with no usable permission receives an explanatory empty landing page rather than an unauthorized Service health request. IDs and full replacement fields must be entered explicitly; ordinary users with read access retain the existing lists and dialogs.

The native Credential Verification Service image is tagged `1.2.2-alpha`. A read-only review of the corresponding official source tag (`1b713833522de712a71eb99e5e1c87ebbae6f22e`) found stateful OID4VP presentation workflows with DCQL, audience and nonce, delegating verification to Crypto Provider. The tenant/group-scoped internal presentation-list endpoint is reachable. These observations do not make the UI's single-credential Signer/Status verdict equivalent to that transaction flow. F-03 still requires an explicitly accepted mapping or a defined OID4VP integration; a reachable endpoint is not a successful verification acceptance test. The source tag was inspected; binary-to-source identity was not independently established.

### Mutation failure correlation

Coordinated mutations retain a durable operation ID distinct from each HTTP attempt. The UI now shows both the HTTP Request ID and the Operation ID on a failure; the latter matches the existing durable audit record. This changes presentation only, not audit storage, authorization or retry behavior.

### Renewal with the issue permission alone

Actions by ID also exposes renewal to users with credentials.issue and no credentials.read. The operator supplies the known credential ID, holder DID and new validity window. Existing native issuer/holder/status/validity validation and confirmation remain in effect; the UI does not fetch a forbidden credential list. The replacement offer still requires acceptance. A deterministic session-boundary regression verifies access one millisecond before 24 hours and rejection exactly at 24 hours even if the Mongo TTL row remains; this is controlled-clock evidence, not an observed 24-hour browser soak.

Lifecycle-result links to credential lists/rechecks require credentials.read. Provenance connection links require relationships.read. The credential identity and declared lineage remain visible to their existing readers; only navigation into another permission scope is hidden. Server permissions remain unchanged.

A receive-only user now sees confirmed Storage persistence after confirmed native receipt, while optional lifecycle inspection is explicitly marked unavailable without read permission. The old summary incorrectly reported Storage not yet confirmed in this case. No extra read is performed or granted; unconfirmed native receipts remain unconfirmed.

### BDD setup failures and readiness evidence

After a failed operator login, dependent scenarios fail without retrying the same login for every scenario. A required initial password change also stops dependent actions while retaining session cleanup. The suite remains failed; there is no skip-to-pass conversion or change to runtime rate limits. Readiness failures now preserve the named dependency, HTTP status and error code from the observed response instead of only a generic assertion. The original remediation-36 readiness failure did not capture those fields, so its component cannot be reconstructed from a later healthy response. Harness regression tests and the receive-summary regressions are included in the existing CI workflow; an external CI run is still pending.

### Final protected-route and native connection checks

The seven permissions named in F-01 now have live authorization-gate coverage for all 47 protected actions over HTTP and raw Socket.IO: 658 checks, combining 182 earlier checks with 476 additional checks. This proves route authorization, including denials; invalid mutation bodies and missing targets do not establish every successful business workflow. Internal-browser navigation and permission-conditioned controls were inspected for all seven actors. Successful business operations retain their separate browser and Socket evidence.

The missing-relationship case exposed a native DIDComm panic: Cassandra returns `(nil, nil)` for an absent record, but GET connection dereferenced it. Native `cr01-3` returns 404 before DID resolution. Go race tests cover absence and database failure, and both live transports now receive 404 for the same missing-target operations. The two original transport failures remain recorded with an uncertain audit outcome, consistent with the coordinator's upstream-failure contract.

A separate acceptance attempt used an invitation after its native one-minute expiry. The expired attempt is retained; a fresh invitation successfully established and removed a connection through a relationships.write-only Socket actor. Neither invitation lifetime nor permissions were changed. All seven temporary users/roles and the temporary credential and connection pair were removed, preserving the original 20 credential hashes and main/peer relationship counts of 3/1. Three subsequent BDD runs passed 19/19 each on the deployed version. This is bounded technical evidence, not formal acceptance or a claim that the complete F-01–F-08 matrix is encoded by those 19 scenarios.

### Current-version performance observation

Two live revocations were observed in the internal browser with 1,023 stored records, including 1,000 synthetic load copies. Socket hint to painted status took 682.9 and 713.1 ms. An independent NATS subscriber and eight clock-calibration exchanges bounded subscriber-receipt to browser paint at 675–704 and 703–732 ms. These two samples meet the proposed two-second target in this test scope. The measurement starts at subscriber receipt, not the exact NATS publication instant; the 1,000 copies share one signed status index. Earlier browser list/detail p95 measurements were 1,720.3/941.9 ms. These are bounded observations, not distinct-status scale or an indefinite latency guarantee.

Sign-in redirected the first attempted measurement to the ordinary app, so that revocation has no timing claim. Its outcome and the earlier 2,140.4 ms sample remain disclosed. All load records and three temporary credentials were removed; the original 20 records were preserved and the five temporary observation files were removed from the runtime. No production runtime code changed for this measurement.
