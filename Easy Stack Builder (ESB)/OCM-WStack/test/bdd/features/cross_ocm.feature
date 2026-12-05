Feature: Reproducible cross-OCM credential and connection lifecycles
  Uses two existing isolated OCM tenants with distinct issuer DIDs and configured
  peer trust. It creates disposable records, deletes only records owned by this
  run, and checks both original credential inventories and content hashes.
  These API scenarios do not assert browser behavior or full CR01 acceptance.

  @cross-ocm
  Scenario: A Compliance credential is issued and accepted by the peer
    Given two configured OCM operators and preserved native inventories
    When I issue and accept a "ComplianceCredential" on the peer
    Then its type issuer holder claims and validity match and native verification succeeds

  @cross-ocm
  Scenario: A Membership credential is issued and accepted by the peer
    Given two configured OCM operators and preserved native inventories
    When I issue and accept a "MembershipCredential" on the peer
    Then its type issuer holder claims and validity match and native verification succeeds

  @cross-ocm
  Scenario: A Participant credential is issued and accepted by the peer
    Given two configured OCM operators and preserved native inventories
    When I issue and accept a "ParticipantCredential" on the peer
    Then its type issuer holder claims and validity match and native verification succeeds

  @cross-ocm
  Scenario: A ServiceOffering credential is issued and accepted by the peer
    Given two configured OCM operators and preserved native inventories
    When I issue and accept a "ServiceOfferingCredential" on the peer
    Then its type issuer holder claims and validity match and native verification succeeds

  @cross-ocm
  Scenario: Renewal extends validity and preserves the original received credential
    Given two configured OCM operators and preserved native inventories
    When I renew a disposable Membership credential for its original peer holder
    Then the replacement preserves claims extends validity and verifies while the original is unchanged

  @cross-ocm
  Scenario: The peer issues a credential back to the main OCM
    Given two configured OCM operators and preserved native inventories
    When the peer issues a Participant credential back to the main OCM
    Then its type issuer holder claims and validity match and native verification succeeds

  @cross-ocm
  Scenario: An invalid target DID is rejected
    Given two configured OCM operators and preserved native inventories
    When I attempt issuance with an invalid target DID
    Then issuance returns the validation error "INVALID_TARGET_DID"

  @cross-ocm
  Scenario: A validity period that has already ended is rejected
    Given two configured OCM operators and preserved native inventories
    When I attempt issuance with an expired validity period
    Then issuance returns the validation error "INVALID_VALIDITY_PERIOD"

  @cross-ocm
  Scenario: A peer invitation establishes a connection that can be managed on both OCMs
    Given two configured OCM operators and preserved native inventories
    When I accept a fresh peer invitation on the main OCM
    Then both new connections support detail label block unblock and removal
