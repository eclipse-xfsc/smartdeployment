# SPDX-License-Identifier: Apache-2.0
"""Disposable cross-OCM fixtures; never remove records inferred from a failed call."""
import hashlib
import json
import time
import uuid
from datetime import datetime, timedelta, timezone
from urllib.parse import quote

from client import ApiClient


def encoded(value):
    assert isinstance(value, str) and value, 'Expected a resource identifier.'
    return quote(value, safe='')


def raw_credential(detail):
    raw = detail['raw']
    value = json.loads(raw) if isinstance(raw, str) else raw
    assert isinstance(value, dict), 'Expected a JSON credential.'
    return value


def same_instant(one, two):
    return (datetime.fromisoformat(one.replace('Z', '+00:00')) ==
            datetime.fromisoformat(two.replace('Z', '+00:00')))


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


class CrossOCM:
    def __init__(self, env, client_factory=ApiClient):
        self.clients = [client_factory(env['OCM_BASE_URL']),
                        client_factory(env['OCM_PEER_BASE_URL'])]
        assert self.clients[0].origin != self.clients[1].origin, 'Two distinct HTTPS origins are required.'
        self.dids = [env['OCM_ISSUER_DID'], env['OCM_PEER_ISSUER_DID']]
        assert all(d.startswith('did:') for d in self.dids) and self.dids[0] != self.dids[1], (
            'Two distinct issuer DIDs are required.')
        self.env = env
        self.started = False
        self.ready = False
        self.logged_in = []
        self.baselines = {}
        self.relationship_baselines = {}
        self.credentials = []
        self.connections = []
        self.next_request = [0.0, 0.0]

    def request(self, side, method, path, body=None):
        # Bound test traffic below the runtime's 180 requests/minute account limit.
        # This schedules first attempts; failures are never retried.
        delay = self.next_request[side] - time.monotonic()
        if delay > 0:
            time.sleep(delay)
        self.next_request[side] = time.monotonic() + 0.5
        return self.clients[side].request(method, path, body=body, csrf=method != 'GET',
                                          key=uuid.uuid4().hex if method != 'GET' else None)

    def call(self, side, method, path, body=None):
        response = self.request(side, method, path, body)
        # Do not export arbitrary upstream error messages or response bodies.
        assert response.status == 200, 'Cross-OCM operation failed (HTTP %s).' % response.status
        assert isinstance(response.payload, dict) and isinstance(response.payload.get('data'), dict), (
            'Expected an object in response.data.')
        return response.payload['data']

    def credential_inventory(self, side):
        rows = {}
        expected = None
        for page in range(1, 1001):
            data = self.call(side, 'GET', '/credentials?pageSize=100&page=' + str(page))
            total, items = data.get('total'), data.get('items')
            assert isinstance(total, int) and total >= 0 and isinstance(items, list)
            if expected is None:
                expected = total
            assert total == expected, 'Credential inventory changed during pagination.'
            for item in items:
                key = item['id']
                assert key not in rows, 'Duplicate credential in paginated inventory.'
                rows[key] = fingerprint(self.call(side, 'GET', '/credentials/' + encoded(key))['raw'])
            if len(rows) == expected:
                return rows
            assert items and len(rows) < expected, 'Incomplete credential pagination.'
        raise AssertionError('Credential inventory exceeds the bounded test size.')

    def relationship_inventory(self, side):
        items = self.call(side, 'GET', '/relationships')['items']
        assert isinstance(items, list)
        ids = {x['did'] for x in items}
        assert len(ids) == len(items), 'Duplicate relationship identifier.'
        return ids

    def setup(self):
        if self.ready:
            return
        assert not self.started, 'Cross-OCM setup already failed; no login retry.'
        self.started = True
        for side, prefix in enumerate(('OCM_', 'OCM_PEER_')):
            api = self.clients[side]
            response = api.request('POST', '/auth/login', body={
                'username': self.env[prefix + 'USERNAME'], 'password': self.env[prefix + 'PASSWORD']})
            assert response.status == 200, 'Cross-OCM login failed (HTTP %s).' % response.status
            data = response.payload['data']
            api.csrf = data['csrfToken']
            self.logged_in.append(side)
            assert not data.get('passwordChangeRequired'), 'Complete initial operator setup before BDD.'
            required = {'credentials.read', 'credentials.issue', 'credentials.receive',
                        'credentials.verify', 'credentials.delete', 'credentials.revoke',
                        'relationships.read', 'relationships.write'}
            identity = self.call(side, 'GET', '/auth/me')
            assert required <= set(identity.get('permissions', [])), 'Cross-OCM operator lacks fixture permissions.'
            self.baselines[side] = self.credential_inventory(side)
            self.relationship_baselines[side] = self.relationship_inventory(side)
        self.ready = True

    def own_credential(self, side, result):
        key = result.get('credentialId')
        assert isinstance(key, str) and key, 'Native receipt did not confirm a credential ID.'
        assert key not in self.baselines[side], 'Receipt unexpectedly identifies a pre-existing record.'
        if (side, key) not in self.credentials:
            self.credentials.append((side, key))
        return key

    def accept(self, side, offer):
        imported = self.call(side, 'POST', '/offers/import', {'offer': offer['offerUrl'], 'source': 'paste'})
        receipt = self.call(side, 'POST', '/offers/' + encoded(imported['upstreamRequestId']) + '/accept', {})
        return self.own_credential(side, receipt)

    def body(self, kind, recipient):
        now = datetime.now(timezone.utc)
        return {'credentialConfigurationId': kind,
                'claims': {'name': 'CR01 BDD ' + kind + ' ' + uuid.uuid4().hex},
                'targetDid': self.dids[recipient],
                'validFrom': (now - timedelta(minutes=1)).isoformat(timespec='milliseconds'),
                'validUntil': (now + timedelta(days=30)).isoformat(timespec='milliseconds')}

    def issue(self, kind, issuer=0, recipient=1):
        body = self.body(kind, recipient)
        if kind == 'MembershipCredential':
            anchor = self.issue('ComplianceCredential', issuer, recipient)
            body['claims']['evidence'] = {'id': anchor['raw'].get('id') or anchor['id']}
        offer = self.call(issuer, 'POST', '/issuance', body)
        key = self.accept(recipient, offer)
        detail = self.call(recipient, 'GET', '/credentials/' + encoded(key))
        return {'id': key, 'issuer': issuer, 'recipient': recipient, 'body': body,
                'raw': raw_credential(detail), 'detail': detail}

    def validate(self, record):
        body, raw = record['body'], record['raw']
        assert body['credentialConfigurationId'] in raw.get('type', [])
        assert raw.get('issuer') == self.dids[record['issuer']], 'Unexpected credential issuer.'
        assert raw.get('credentialSubject') == dict(body['claims'], id=body['targetDid']), 'Claims or holder differ.'
        assert same_instant(raw['issuanceDate'], body['validFrom']), 'Issued validity differs.'
        assert same_instant(raw['expirationDate'], body['validUntil']), 'Expiry differs.'
        verdict = self.call(record['recipient'], 'POST', '/credentials/' + encoded(record['id']) + '/verify', {})
        assert verdict.get('overall') == 'valid' and verdict.get('nativeValid') is True, 'Native verification failed.'
        assert record['detail']['capabilities']['revoke'] is False, 'Receiver gained local revocation rights.'

    def renew(self):
        old = self.issue('MembershipCredential')
        self.validate(old)
        receipt = self.call(0, 'POST', '/credentials/import', {'credential': old['raw']})
        issuer_key = self.own_credential(0, receipt)
        end = (datetime.now(timezone.utc) + timedelta(days=60)).isoformat(timespec='milliseconds')
        body = {'targetDid': self.dids[1], 'validFrom': old['body']['validFrom'], 'validUntil': end}
        offer = self.call(0, 'POST', '/credentials/' + encoded(issuer_key) + '/refresh', body)
        key = self.accept(1, offer)
        detail = self.call(1, 'GET', '/credentials/' + encoded(key))
        new = dict(old, id=key, detail=detail, raw=raw_credential(detail), body=dict(old['body'], validUntil=end))
        return old, new

    def connect(self):
        # A fresh peer-generated invitation avoids changing existing main-to-peer relationships.
        before = {side: self.relationship_inventory(side) for side in (0, 1)}
        offer = self.call(1, 'POST', '/relationships/invitations', {})
        receipt = self.call(0, 'POST', '/relationships/accept', {'invitation': offer['invitation']})
        found = []
        for side in (0, 1):
            deadline = time.monotonic() + 10
            while True:
                added = self.relationship_inventory(side) - before[side]
                if added or time.monotonic() >= deadline:
                    break
                time.sleep(0.5)  # Observe asynchronous state; never resubmit a mutation.
            assert len(added) == 1, 'Cannot unambiguously identify the new native connection.'
            key = next(iter(added))
            assert key not in self.relationship_baselines[side]
            self.connections.append((side, key))
            found.append((side, key))
        assert receipt.get('relationshipConfirmation') == 'confirmed', 'Native connection readback was not confirmed.'
        assert receipt.get('peer') == found[0][1], 'Acceptance returned a routing DID instead of the connection key.'
        return found

    def manage_connections(self, connections):
        for side, key in connections:
            path = '/relationships/' + encoded(key)
            assert self.call(side, 'GET', path).get('did') == key
            label = 'CR01 BDD ' + uuid.uuid4().hex
            self.call(side, 'PATCH', path, {'label': label})
            assert self.call(side, 'GET', path).get('label') == label
            self.call(side, 'POST', path + '/block', {})
            blocked = self.call(side, 'GET', path)
            assert blocked.get('blocked') is True and blocked.get('status') == 'blocked'
            self.call(side, 'POST', path + '/unblock', {})
            unblocked = self.call(side, 'GET', path)
            assert unblocked.get('blocked') is False and unblocked.get('status') == 'connected'
            self.call(side, 'DELETE', path, {})
            assert key not in self.relationship_inventory(side)

    def cleanup(self):
        report = {'passed': True, 'credentialsCreated': len(self.credentials),
                  'connectionsCreated': len(self.connections), 'errors': [], 'baselineCounts': {},
                  'baselineCredentialHashes': {str(side): hashes for side, hashes in self.baselines.items()}}

        def attempt(label, action):
            try:
                action()
            except Exception:
                report['errors'].append(label)
                report['passed'] = False

        for side, key in reversed(self.credentials):
            attempt('credential removal side=%s id=%s' % (side, key),
                    lambda side=side, key=key: self.call(side, 'DELETE', '/credentials/' + encoded(key), {}))
        for side, key in self.connections:
            def remove_connection(side=side, key=key):
                if key in self.relationship_inventory(side):
                    self.call(side, 'DELETE', '/relationships/' + encoded(key), {})
            attempt('connection removal side=%s id=%s' % (side, key), remove_connection)
        for side, before in self.baselines.items():
            report['baselineCounts'][str(side)] = len(before)
            def check_credentials(side=side, before=before):
                assert self.credential_inventory(side) == before
            attempt('credential inventory/content preservation side=%s' % side, check_credentials)
        for side, before in self.relationship_baselines.items():
            def check_relationships(side=side, before=before):
                assert self.relationship_inventory(side) == before
            attempt('relationship inventory preservation side=%s' % side, check_relationships)
        for side in self.logged_in:
            attempt('logout side=%s' % side, lambda side=side: self.call(side, 'POST', '/auth/logout', {}))
        report['allBaselineHashesPreserved'] = report['passed'] and len(self.baselines) == 2
        return report
