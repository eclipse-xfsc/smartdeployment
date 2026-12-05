"""Regression checks for live-suite failures; no network or operator credentials."""
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent / 'lib'))
from features.steps import ocm_steps


class HarnessTests(unittest.TestCase):
    def context(self):
        return SimpleNamespace(session_api=object(), session_state={'active': False})

    def test_failed_setup_does_not_repeat_logins_for_dependent_scenarios(self):
        for status in (429, 401):
            with self.subTest(status=status):
                context = self.context()
                with patch.object(ocm_steps, 'login', side_effect=AssertionError('Operator login failed (HTTP %s).' % status)) as login:
                    for _ in range(15):
                        with self.assertRaisesRegex(AssertionError, 'HTTP %s' % status):
                            ocm_steps.signed_in(context)
                    self.assertEqual(login.call_count, 1)
                    self.assertFalse(context.session_state['active'])

    def test_password_change_requirement_stops_dependent_actions_and_retains_cleanup(self):
        context = self.context()
        response = SimpleNamespace(payload={'data': {'passwordChangeRequired': True}})
        with patch.object(ocm_steps, 'login', return_value=(response, None)) as login:
            for _ in range(2):
                with self.assertRaisesRegex(AssertionError, 'initial password change'):
                    ocm_steps.signed_in(context)
            self.assertEqual(login.call_count, 1)
            self.assertTrue(context.session_state['active'])

    def test_successful_session_is_reused(self):
        context = self.context()
        response = SimpleNamespace(payload={'data': {'passwordChangeRequired': False}})
        with patch.object(ocm_steps, 'login', return_value=(response, None)) as login:
            ocm_steps.signed_in(context)
            ocm_steps.signed_in(context)
            self.assertEqual(login.call_count, 1)
            self.assertIs(context.api, context.session_api)

    def test_readiness_failure_identifies_component_without_exporting_raw_response(self):
        body = {'ready': True, 'nativeReady': False, 'degraded': False,
                'token': 'PRIVATE_TEST_MARKER', 'dependencies': [
                    {'name': 'retrieval', 'ok': False, 'code': 'UPSTREAM_UNAVAILABLE',
                     'httpStatus': 503, 'reason': 'PRIVATE_TEST_MARKER'},
                    {'name': 'PRIVATE_TEST_MARKER', 'ok': False}]}
        context = SimpleNamespace(response=SimpleNamespace(payload=body))
        with self.assertRaises(AssertionError) as error:
            ocm_steps.ready(context)
        message = str(error.exception)
        self.assertIn('retrieval', message)
        self.assertIn('UPSTREAM_UNAVAILABLE', message)
        self.assertIn('503', message)
        self.assertNotIn('PRIVATE_TEST_MARKER', message)

    def test_ready_requires_all_native_services_and_eventing(self):
        body = {'ready': True, 'nativeReady': True, 'degraded': False,
                'dependencies': [{'name': name, 'ok': True}
                                 for name in ('storage', 'retrieval', 'issuer', 'didcomm', 'nats')]}
        context = SimpleNamespace(response=SimpleNamespace(payload=body))
        ocm_steps.ready(context)
        body['degraded'] = True
        with self.assertRaisesRegex(AssertionError, 'NATS event delivery is degraded'):
            ocm_steps.ready(context)


if __name__ == '__main__':
    unittest.main()
