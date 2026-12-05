<!-- SPDX-License-Identifier: Apache-2.0 -->

# CR01 functional review handover

This document describes the assisted review candidate, not an accepted release.
Use the PR head, deployed source hashes, image digests and timestamp in the accompanying
evidence packet. A green local test or an open PR is not principal acceptance.

## UI corrections and repeatable checks

The compact header wraps its account controls at narrow widths, including increased
letter/word spacing and the EN/DE/FR labels. Local issuance and renewal validation
identifies the invalid control with `aria-invalid`, connects it to the error message,
and moves keyboard focus to it. Editing that control clears the stale local error.
Errors from actions in the credential dialog render inside that dialog; the background
remains inert and no duplicate error announcement is rendered behind it. Request and
operation identifiers remain available for server-side failures.

Check on the candidate:

1. At 320 CSS pixels, apply line height 1.5, letter spacing .12em, word spacing .16em
   and paragraph spacing 2em. Switch EN/DE/FR. Account controls must remain reachable
   without document-level horizontal scrolling. Tables/graphs retain their own scrolling.
2. In Issue credential, submit an empty target, missing dates, inverted dates and
   malformed claims JSON separately. The relevant control receives focus and references
   the visible error. Correcting a field must not issue a credential automatically.
3. Open an existing credential, expand Renew credential and leave a date missing.
   The error must be announced inside the dialog. An expiry that does not extend the
   original is also rejected. These checks must not send a native issuance/refresh request.
4. Traverse the detail dialog with Tab/Shift+Tab, including its summaries, raw JSON,
   download and provenance links. Focus must remain inside; Escape restores the opener.
5. Run axe on the rendered views and record both violations and incomplete checks.
   Zero automatic violations alone is not WCAG conformance or four-browser acceptance.

Run the local regressions with `node --test test/*.test.js test/*.test.mjs`.
The CI workflow includes the field-validation regressions and chart asset packaging.

Receive-offer receipts distinguish the stable native offer ID from the current
durable operation ID. Import and acceptance of the same offer must have different
operation IDs that match their audit records. A pending imported offer is labelled
as ready for acceptance, not as a credential already received. The EN/DE/FR labels
for accepted and rejected offers are localized separately from credential states.
Raw credential import also displays its operation ID even without an offer ID.

## A full fresh installation needs its own cluster

`deploy.sh deploy` owns fixed namespaces (`ocm-wstack`, `argocd`, `infrastructure`,
`security`, `observability`) and shared cluster resources. Replaying it on an existing
review cluster resumes/reconciles that installation. It is not a second clean install.
The standalone UI procedure in [UI-BUNDLE.md](UI-BUNDLE.md) deliberately keeps native
services external and must be reported with that scope.

The 4 December capacity snapshot of the review cluster had one node, 90 active pods
out of 110 and approximately 3,948 MiB of unrequested allocatable memory. The observed
main application plus shared prerequisite namespaces occupied 64 pods and requested
22,955 MiB before node-system overhead and rollout headroom. These are scheduling
requests, not measured usage or a universal sizing guarantee. There is not enough
headroom to duplicate that footprint alongside the retained main and peer environments.

For a full fresh run, the operator supplies an empty supported Kubernetes cluster,
storage class, registry access, DNS/TLS and the accepted immutable native baseline.
Use the complete configuration and credential-file examples in [README.md](../README.md#installing-the-deployer-node):

1. Record the module commit/package hash, Kubernetes/platform identity, operator,
   empty target namespaces and all image digests.
2. Run `bash deploy.sh check`, then `preflight` with the operator's configuration,
   kubeconfig, runtime credentials and certificate files. Preserve the result.
3. Run `deploy` with those same inputs, followed by `validate` and `diagnose-storage`.
   Record actual start/readiness timestamps and every intervention.
4. Run all agreed F01–F08 scenarios using the selected Clearing and Verifier contracts.
   The `functional` and `cross-ocm` BDD suites are evidence for their selected scenarios,
   not an assertion that every matrix subcase is covered.
5. Repeat on three genuinely fresh environments if that remains the accepted F09
   criterion. Retain the first failed result; do not retry/select runs into a pass.
   The deployer's `teardown` removes the tenant only, not the complete stack. Do not
   count a tenant-only teardown as a clean full-stack reset.

Independent FACIS/IONOS execution, a recorded handover and the selected three README
procedures still require an independent operator. An assisted DigitalOcean run cannot
supply that evidence, even when its software tests pass.

## Decisions and external inputs still needed

| Area | Input or decision | Expected evidence |
| --- | --- | --- |
| Clearing F05 | Agreed URL/API, access, issuer DID and signed LegalPerson/VatID/Terms inputs from the Clearing owner | Actual accepted/stored/verified receipt and error-path run |
| Verifier/provenance F03/F08 | Accept Signer/Status/validity mapping or specify OID4VP flow, policy, identity and lineage semantics | Written contract and tests against its reference outcomes |
| UI F01/N07 | Approved wireframe/version; human credential-entry tests; actual Chrome/Firefox/Edge/Safari coverage | Per-browser, keyboard/accessibility and acceptance records |
| Installation F09/N01 | Accepted native image baseline/deviation and full-stack versus external-native scope | Independent fresh-run logs and digest comparison |
| Documentation N08 | Approved plan/TDR/inspection requirements, thresholds and Vue ADR | Versioned written principal decisions |
| PR/release N09 | Independent reviews, shared CI workflow decision, Eclipse IP review, then authorized merge/tag | Review, workflow, IP and release URLs |
| Excluded N03/N04 | Principal's formal scope/risk decision | Recorded decision; exclusion does not mean Pass |

The evidence packet names the proposed coordinators and lists the exact owner inputs.
Those roles do not imply that the people have accepted assignments or approved a result.

## Eclipse IP review information

The Dash job requests review for these pinned direct runtime dependencies:

| Coordinate | Runtime use | Upstream package |
| --- | --- | --- |
| `npm/npmjs/-/mongodb/6.13.0` | MongoDB coordination, sessions, account data and audit persistence | https://www.npmjs.com/package/mongodb/v/6.13.0 |
| `npm/npmjs/-/nats/2.29.2` | Native messaging and scoped live-update observation | https://www.npmjs.com/package/nats/v/2.29.2 |
| `npm/npmjs/-/node-red-contrib-uibuilder/7.5.0` | Serving the ORCE UI and Socket.IO integration | https://www.npmjs.com/package/node-red-contrib-uibuilder/v/7.5.0 |

The authoritative pin/lock files are `charts-runtime/files/seed.sh`,
`image/package.json` and `image/package-lock.json`. Attach the current Dash log and PR
head to an IP request, then record its ID and decision. This packet does not judge
licence compatibility, submit a request, or bypass the failing check.
