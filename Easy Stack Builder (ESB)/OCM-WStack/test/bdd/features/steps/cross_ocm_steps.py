# SPDX-License-Identifier: Apache-2.0
import os
from datetime import datetime, timedelta, timezone

from behave import given, when, then
from cross_ocm import CrossOCM, encoded, raw_credential


@given('two configured OCM operators and preserved native inventories')
def setup(context):
    if 'fixture' not in context.cross_state:
        context.cross_state['fixture'] = CrossOCM(os.environ)
    context.cross_ocm = context.cross_state['fixture']
    context.cross_ocm.setup()


@when('I issue and accept a "{kind}" on the peer')
def issue(context, kind):
    context.cross_record = context.cross_ocm.issue(kind)


@then('its type issuer holder claims and validity match and native verification succeeds')
def validate(context):
    context.cross_ocm.validate(context.cross_record)


@when('I renew a disposable Membership credential for its original peer holder')
def renew(context):
    context.cross_old, context.cross_record = context.cross_ocm.renew()


@then('the replacement preserves claims extends validity and verifies while the original is unchanged')
def renewed(context):
    cross, old, new = context.cross_ocm, context.cross_old, context.cross_record
    cross.validate(new)
    assert new['id'] != old['id']
    assert new['raw']['credentialSubject'] == old['raw']['credentialSubject']
    assert datetime.fromisoformat(new['body']['validUntil']) > datetime.fromisoformat(old['body']['validUntil'])
    unchanged = cross.call(1, 'GET', '/credentials/' + encoded(old['id']))
    assert raw_credential(unchanged) == old['raw'], 'Renewal modified the original credential.'


@when('the peer issues a Participant credential back to the main OCM')
def reverse(context):
    context.cross_record = context.cross_ocm.issue('ParticipantCredential', issuer=1, recipient=0)


@when('I attempt issuance with an invalid target DID')
def invalid_did(context):
    body = context.cross_ocm.body('ParticipantCredential', 1)
    body['targetDid'] = 'not-a-did'
    context.cross_response = context.cross_ocm.request(0, 'POST', '/issuance', body)


@when('I attempt issuance with an expired validity period')
def expired(context):
    body = context.cross_ocm.body('ParticipantCredential', 1)
    now = datetime.now(timezone.utc)
    body.update(validFrom=(now - timedelta(days=2)).isoformat(), validUntil=(now - timedelta(days=1)).isoformat())
    context.cross_response = context.cross_ocm.request(0, 'POST', '/issuance', body)


@then('issuance returns the validation error "{code}"')
def invalid(context, code):
    assert context.cross_response.status == 400
    assert context.cross_response.payload.get('error', {}).get('code') == code


@when('I accept a fresh peer invitation on the main OCM')
def connect(context):
    context.cross_connections = context.cross_ocm.connect()


@then('both new connections support detail label block unblock and removal')
def manage(context):
    context.cross_ocm.manage_connections(context.cross_connections)
