import os
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'lib'))
from client import ApiClient


def before_all(context):
    context.session_api = ApiClient(os.environ['OCM_BASE_URL'])
    context.session_state = {'active': False}
    context.cross_state = {}


def before_scenario(context, scenario):
    context.api = ApiClient(os.environ['OCM_BASE_URL'])


def after_all(context):
    failures = []
    cross = context.cross_state.get('fixture')
    if cross is not None:
        report = cross.cleanup()
        output = Path(context.config.userdata['evidence_dir'])
        (output / 'cross-ocm-cleanup.json').write_text(json.dumps(report, indent=2) + '\n')
        if not report['passed']:
            failures.append('Cross-OCM cleanup/baseline verification failed; see cleanup evidence.')
    if context.session_state['active']:
        try:
            response = context.session_api.request('POST', '/auth/logout', body={}, csrf=True)
            assert response.status == 200
        except Exception:
            failures.append('Test-session cleanup failed; sign out the test operator.')
    assert not failures, ' '.join(failures)
