<!-- SPDX-License-Identifier: Apache-2.0 -->

# OCM W-Stack: acceptance test checklist

The current assisted candidate and remaining full-install prerequisites are described
in [FINAL-REVIEW-HANDOVER.md](FINAL-REVIEW-HANDOVER.md). Historical assisted-run counts
below must not be substituted for the exact-version evidence packet or the blank
independent OSC/IONOS acceptance records.

This checklist is executed once per instance, on OSC and on IONOS, against the release that is handed over. The results and the evidence files form the test evidence of the handover.

## How to record the evidence

- Record before testing: instance URL, commit hash of the release, version of the deployer node, SHA-256 of the installed `orce-esb-ocmwstack-<version>.tgz`, date and tester.
- Write every BDD run to a new directory outside the repository (`run.py --output`). Keep `summary.json`, `behave.json` and the JUnit file.
- Take screenshots for the manual steps. Remove credentials, tokens and personal data before the files leave the team.
- Never put passwords, tokens or kubeconfigs into the evidence, e-mails or chats.
- A failed step is recorded as failed, with the error code and an issue in the repository. It is not repeated until it passes without a record.

## Steps

| No. | Area | What to do | Expected result |
|---|---|---|---|
| 1 | Reachability | Open `https://<host>/orce/`, `/orce/ui-api/v1/health/live`, `/orce/ui-api/v1/health/ready`, `/orce/ui-api/v1/auth/config` without logging in; call `/orce/ui-api/v1/credentials` without a session | UI page loads; `alive: true`; `ready: true` with all dependencies ok; `/credentials` returns 401 |
| 2 | Deployer | In the deployer's shell, run `bash deploy.sh check`; in ORCE, run the deployer actions `preflight`, `validate` and `diagnose-storage`; then run `deploy` again on the existing tenant | `validate` returns `ready` with internet verified; the repeated `deploy` keeps accounts, keys and stored credentials |
| 3 | BDD core | In the module directory, with `OCM_BASE_URL`, `OCM_USERNAME` and `OCM_PASSWORD` set as in the README: `python test/bdd/run.py --suite core --output <new dir outside the repository>` | 15 of 15 scenarios pass |
| 4 | BDD credential | Prepare one ldp_vc and one SD-JWT credential; run the suite twice, once per credential: `OCM_CREDENTIAL_ID=<id> python test/bdd/run.py --suite credential --output <new dir>` | 3 of 3 scenarios pass in each run |
| 5 | BDD clearing | Prepare the three Gaia-X input credentials (LegalPerson, VatID, Issuer) and their inputs file: `OCM_CLEARING_INPUTS_FILE=<file> python test/bdd/run.py --suite clearing --output <new dir>` | The compliance credential is received, verified and stored |
| 6 | Accounts and roles | First login of the admin with password change; wrong password several times; log in with the role `auditor` | Password change enforced; login rate limit applies; `auditor` cannot verify, revoke or delete (403, buttons hidden). The role `viewer` may verify |
| 7 | Issue and receive | Issue a DeveloperCredential and an SDJWTCredential; take the offer; receive and accept it (with transaction code if asked) | Credential appears in the list and exact native Storage readback confirms acceptance. JSON-LD receipt was exercised with native Retrieval 1.1.7; record the actual deployed version and any format error |
| 8 | Verify | Verify a valid ldp_vc and a valid SD-JWT; verify a modified copy; verify a Gaia-X jwt_vc_json credential | Valid; Invalid; Unsupported (known limitation) |
| 9 | Revoke | Revoke a credential issued by this tenant; check its status; verify it again | Native status is revoked and Verify is invalid. If Status is unavailable, show and record that state; never treat it as active. Record whether the signed Token Status List compatibility path or a conformant JSON-LD status path was used |
| 10 | Remove | Delete the local copy of a credential | It disappears from the list; it is not revoked |
| 11 | Provenance | Open the provenance view of an issued and of a received credential | Issuer, holder and verification history are shown; relationships are linked |
| 12 | Clearing Center in the UI | Run the Loire flow in the UI from start to "stored"; interrupt one run and reopen the page | All phases are shown; the interrupted request is not repeated automatically; the history is kept |
| 13 | Relationships | Configure the intended peer hosts, create an invitation, accept it, label it, block and unblock it, delete it; try an unconfigured host | Configured-peer operations are reflected by native Connection Management; an unconfigured host is rejected with `RELATIONSHIP_HOST_NOT_ALLOWED`. An independent second OCM is required to validate the paired flow |
| 14 | Live updates and languages | Watch a new offer arrive without reloading; check the audit log; switch between English, German and French | Offer appears live; actions are in the audit log; all three languages work |
| 15 | Accessibility | Keyboard-only run through login, list, detail and dialogs; axe in Chrome, Firefox, Safari and Edge, and Lighthouse in Chrome or Edge | Results entered in `docs/ACCESSIBILITY.md` |
| 16 | Resilience | Restart the ORCE pod and the MongoDB pod; interrupt the NATS connection | Service recovers without data loss; `ready` reports `degraded: true` while NATS is down |
| 17 | Security exposure | Record whether `/orce/editor/` is reachable from the internet; record the response headers of `/orce/` and of an API route | Reachable unless the restriction in the README Security notes was applied (Known limitation 6); headers recorded |
| 18 | Test offering endpoint | `curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{}' https://<host>/test/offering/create` | 404 (the deployer does not render this route). A 400 with `identifier is required` means a route rendered by an older deployer version is still present and must be removed |

## Results

| No. | OSC: result | OSC: evidence | IONOS: result | IONOS: evidence |
|---|---|---|---|---|
| 1 | | | | |
| 2 | | | | |
| 3 | | | | |
| 4 | | | | |
| 5 | | | | |
| 6 | | | | |
| 7 | | | | |
| 8 | | | | |
| 9 | | | | |
| 10 | | | | |
| 11 | | | | |
| 12 | | | | |
| 13 | | | | |
| 14 | | | | |
| 15 | | | | |
| 16 | | | | |
| 17 | | | | |
| 18 | | | | |

### Run record

| Field | OSC (`ocm-osc.facis.cloud`) | IONOS (`ocm-ionos.facis.cloud`) |
| --- | --- | --- |
| Tested commit (branch or tag) | | |
| `orce-esb-ocmwstack-12.6.4.tgz` SHA-256 installed in the deployer | | |
| Deployer ORCE version | | |
| Kubernetes version / node pool | | |
| `validate` result (date) | | |
| BDD `core` (summary.json: passed/total) | | |
| BDD `credential` (two runs: ldp_vc, SD-JWT) | | |
| BDD `clearing` | | |
| BDD `refresh` | Requires a configured, working native refresh endpoint and fixture | Requires a configured, working native refresh endpoint and fixture |
| Accessibility ([ACCESSIBILITY.md](ACCESSIBILITY.md)) | | |
| Evidence location (outside the repository) | | |
| Tester / date | | |



Note: announced maintenance windows of a provider affect the single-replica pods; schedule the run outside them.

## Assisted CR01 review run, 4 December 2026

The review environment at `https://ocm-cr01.leanea.com/orce/` uses DigitalOcean Kubernetes 1.37.2 and a dirty review branch based on `8f17b33a3c4021bb0950a351b6c2d3a18ad0b1b7`. It is not a released tag or either operator-run OSC/IONOS environment above. The separate review bundle records patch hashes, live file hashes, image digests, timestamps and evidence; the blank OSC/IONOS result cells remain unclaimed.

The functional evidence includes 35 Node regressions, six Bash regression scripts, Helm lint/render, live core BDD, credential BDD, native signed valid/tampered/expired/revoked cases, both demo issuance formats, exact Storage readback, EN/DE/FR switching and modal focus checks. Controlled Storage, NATS and UI MongoDB restarts retained records; MongoDB interruption temporarily returned HTTP 500/503. These restarts do not establish the full network-outage/recovery criterion.

A load exercise stored 1,000 additional copies of one valid synthetic SD-JWT, sharing one native status entry. After per-request status-read coalescing, HTTPS API p95 was 2.753 s for the list and 2.583 s for detail (10 requests each). It does not establish the proposed 2 s/1 s targets, browser paint time, event latency, or 1,000 distinct status entries. All 1,000 disposable records were removed and the original five records retained.

The review deliberately changes three native service images for functional interoperability; this differs from F-09's unchanged-image condition and requires an explicit acceptance deviation. Native JSON-LD status publication remains unsigned/incompatible with the current proof API; local lifecycle checks use its signed Token Status List representation. Business schemas, a second OCM, Clearing inputs, native refresh, full permission/browser/accessibility coverage, clean installation cycles and operator handover remain open. Security-finding remediation was excluded by the user; retained findings do not become passing results. No complete matrix row or final CR01 acceptance is claimed by this assisted run.
