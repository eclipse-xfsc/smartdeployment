# SPDX-License-Identifier: Apache-2.0
"""Failure-path regressions for a suite that mutates two live test tenants."""
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent / 'lib'))
from cross_ocm import CrossOCM, fingerprint
from features.steps import cross_ocm_steps


ENV = {'OCM_BASE_URL': 'https://one.example', 'OCM_PEER_BASE_URL': 'https://two.example',
       'OCM_ISSUER_DID': 'did:web:one.example', 'OCM_PEER_ISSUER_DID': 'did:web:two.example',
       'OCM_USERNAME': 'one', 'OCM_PASSWORD': 'test-only',
       'OCM_PEER_USERNAME': 'two', 'OCM_PEER_PASSWORD': 'test-only'}


class CrossOCMTests(unittest.TestCase):
    def fixture(self):
        return CrossOCM(ENV, client_factory=lambda origin: SimpleNamespace(origin=origin, request=Mock()))

    def test_setup_failure_is_not_retried_by_later_scenarios(self):
        fixture = self.fixture()
        fixture.clients[0].request.return_value = SimpleNamespace(status=429)
        for _ in range(3):
            with self.assertRaises(AssertionError):
                fixture.setup()
        self.assertEqual(fixture.clients[0].request.call_count, 1)
        fixture.clients[1].request.assert_not_called()

    def test_requests_are_paced_per_origin_without_replaying_failure(self):
        fixture = self.fixture()
        fixture.clients[0].request.return_value = SimpleNamespace(status=429)
        with patch('cross_ocm.time.monotonic', side_effect=[10, 10, 10.1, 10.5, 10.5, 10.5]), patch('cross_ocm.time.sleep') as sleep:
            self.assertEqual(fixture.request(0, 'GET', '/credentials').status, 429)
            self.assertEqual(fixture.request(0, 'GET', '/relationships').status, 429)
            fixture.request(1, 'GET', '/credentials')
            sleep.assert_called_once()
            self.assertAlmostEqual(sleep.call_args.args[0], 0.4)
        self.assertEqual(fixture.clients[0].request.call_count, 2)
        self.assertEqual(fixture.clients[1].request.call_count, 1)

    def test_scenario_scope_reuses_the_suite_fixture(self):
        state = {}
        with patch.object(cross_ocm_steps, 'CrossOCM') as factory:
            first = SimpleNamespace(cross_state=state)
            second = SimpleNamespace(cross_state=state)
            cross_ocm_steps.setup(first)
            cross_ocm_steps.setup(second)
            factory.assert_called_once()
            self.assertIs(first.cross_ocm, second.cross_ocm)

    def test_receipt_cannot_claim_an_existing_record_for_cleanup(self):
        fixture = self.fixture()
        fixture.baselines = {0: {'original': 'hash'}}
        with self.assertRaisesRegex(AssertionError, 'pre-existing'):
            fixture.own_credential(0, {'credentialId': 'original'})
        self.assertEqual(fixture.credentials, [])

    def test_inventory_reads_every_page_and_rejects_repeated_pages(self):
        fixture = self.fixture()
        def response(side, method, path):
            if path.startswith('/credentials?'):
                return {'total': 2, 'items': [{'id': 'first' if path.endswith('page=1') else 'second'}]}
            return {'raw': {'credential': path.rsplit('/', 1)[-1]}}
        fixture.call = Mock(side_effect=response)
        self.assertEqual(fixture.credential_inventory(0), {
            'first': fingerprint({'credential': 'first'}), 'second': fingerprint({'credential': 'second'})})
        fixture.call.side_effect = lambda *args: (
            {'total': 2, 'items': [{'id': 'same'}]} if '?' in args[2] else {'raw': {}})
        with self.assertRaisesRegex(AssertionError, 'Duplicate'):
            fixture.credential_inventory(0)

    def test_cleanup_attempts_remaining_owned_records_and_logout_after_failure(self):
        fixture = self.fixture()
        fixture.credentials = [(0, 'owned-one'), (1, 'owned-two')]
        fixture.logged_in = [0, 1]
        fixture.baselines = {0: {'original': 'sha'}, 1: {}}
        fixture.relationship_baselines = {0: {'existing-connection'}, 1: set()}
        fixture.credential_inventory = Mock(side_effect=lambda side: fixture.baselines[side])
        fixture.relationship_inventory = Mock(side_effect=lambda side: fixture.relationship_baselines[side])
        def call(side, method, path, body):
            if path.endswith('owned-two'):
                raise AssertionError('PRIVATE_UPSTREAM_MARKER')
            return {}
        fixture.call = Mock(side_effect=call)
        result = fixture.cleanup()
        self.assertFalse(result['passed'])
        self.assertFalse(result['allBaselineHashesPreserved'])
        self.assertNotIn('PRIVATE_UPSTREAM_MARKER', str(result))
        self.assertEqual([x.args[2] for x in fixture.call.call_args_list], [
            '/credentials/owned-two', '/credentials/owned-one', '/auth/logout', '/auth/logout'])

    def test_changed_baseline_fails_and_unknown_record_is_never_deleted(self):
        fixture = self.fixture()
        fixture.baselines = {0: {'original': 'before'}, 1: {}}
        fixture.credential_inventory = Mock(side_effect=lambda side: (
            {'original': 'after', 'concurrent-record': 'hash'} if side == 0 else {}))
        fixture.call = Mock()
        result = fixture.cleanup()
        self.assertFalse(result['passed'])
        fixture.call.assert_not_called()


if __name__ == '__main__':
    unittest.main()
