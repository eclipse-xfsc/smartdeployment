#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Start an authenticated ORCE editor on a fresh dedicated target cluster."""
import argparse, datetime, getpass, importlib.util, json, pathlib, re, subprocess

HERE = pathlib.Path(__file__).resolve().parent
NAMESPACE = 'esb-bootstrap'


def resources(image, username, password_hash, storage_class=''):
    settings = (HERE / 'deployer-settings.js').read_text(encoding='utf-8')
    settings += "\nmodule.exports.adminAuth = {type:'credentials',users:[{username:process.env.ESB_DEPLOYER_USERNAME,password:process.env.ESB_DEPLOYER_PASSWORD_HASH,permissions:'*'}]};\n"
    labels = {'app': 'esb-browser-deployer'}
    meta = lambda name: {'name': name, 'namespace': NAMESPACE}
    pvc = {'accessModes': ['ReadWriteOnce'], 'resources': {'requests': {'storage': '2Gi'}}}
    if storage_class:
        pvc['storageClassName'] = storage_class
    return [
        {'apiVersion': 'v1', 'kind': 'Namespace', 'metadata': {'name': NAMESPACE, 'labels': {'purpose': 'esb-rehearsal'}}},
        {'apiVersion': 'v1', 'kind': 'Secret', 'metadata': meta('deployer-login'), 'type': 'Opaque',
         'stringData': {'username': username, 'password-hash': password_hash}},
        {'apiVersion': 'v1', 'kind': 'ConfigMap', 'metadata': meta('deployer-settings'), 'data': {'settings.js': settings}},
        {'apiVersion': 'v1', 'kind': 'PersistentVolumeClaim', 'metadata': meta('deployer-data'), 'spec': pvc},
        {'apiVersion': 'apps/v1', 'kind': 'Deployment', 'metadata': meta('orce-deployer'),
         'spec': {'replicas': 1, 'strategy': {'type': 'Recreate'}, 'selector': {'matchLabels': labels},
                  'template': {'metadata': {'labels': labels}, 'spec': {
                      'automountServiceAccountToken': False,
                      'containers': [{
                          'name': 'orce', 'image': image,
                          'command': ['/sbin/tini', '--', 'node', '/opt/maestro/MBE/packages/node_modules/node-red/red.js',
                                      '--userDir', '/data', '--settings', '/settings/settings.js'],
                          'env': [{'name': env, 'valueFrom': {'secretKeyRef': {'name': 'deployer-login', 'key': key}}}
                                  for env, key in [('ESB_DEPLOYER_USERNAME', 'username'), ('ESB_DEPLOYER_PASSWORD_HASH', 'password-hash')]],
                          'ports': [{'containerPort': 1880, 'name': 'http'}],
                          'resources': {'requests': {'cpu': '100m', 'memory': '256Mi'}, 'limits': {'cpu': '2', 'memory': '2Gi'}},
                          'volumeMounts': [{'name': 'data', 'mountPath': '/data'}, {'name': 'settings', 'mountPath': '/settings', 'readOnly': True}],
                          'readinessProbe': {'httpGet': {'path': '/ocm-deployer/', 'port': 1880}, 'initialDelaySeconds': 10, 'periodSeconds': 5}
                      }],
                      'volumes': [{'name': 'data', 'persistentVolumeClaim': {'claimName': 'deployer-data'}},
                                  {'name': 'settings', 'configMap': {'name': 'deployer-settings'}}]
                  }}}}
    ]


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--kubeconfig', required=True)
    p.add_argument('--cluster-uid', required=True)
    p.add_argument('--username', default='demo-admin')
    p.add_argument('--storage-class', default='')
    p.add_argument('--receipt', required=True)
    a = p.parse_args()
    if not re.fullmatch(r'[A-Za-z0-9._-]{1,64}', a.username):
        raise ValueError('Use a username of 1–64 letters, numbers, dots, underscores or hyphens.')
    try:
        import bcrypt
    except ImportError as exc:
        raise RuntimeError('Install the password-hashing dependency: python -m pip install bcrypt==4.3.0') from exc
    k = ['kubectl', '--kubeconfig', a.kubeconfig, '--request-timeout=30s']

    def run(*args, data=None):
        result = subprocess.run(k + list(args), input=data, capture_output=True, text=True)
        if result.returncode:
            raise RuntimeError('Kubernetes command failed; inspect the target before retrying: ' + ' '.join(args[:5]))
        return result.stdout

    def get(*args):
        return json.loads(run('get', *args, '-o', 'json'))

    if get('namespace', 'kube-system')['metadata']['uid'] != a.cluster_uid:
        raise RuntimeError('Cluster UID does not match; no resources changed.')
    spec = importlib.util.spec_from_file_location('fresh', HERE / 'fresh-cluster.py')
    fresh = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(fresh)
    ns = get('namespaces')
    check = fresh.assess(ns, get('nodes'), get('storageclasses'))
    if (check['reservedNamespacesPresent'] or not check['readySchedulableNodes'] or
            any(x['metadata']['name'] == NAMESPACE for x in ns['items']) or
            any(x['metadata']['name'] == 'esb-ocmwstack-v12' for x in get('configmaps', '-n', 'kube-system')['items'])):
        raise RuntimeError('Target is not fresh/ready or bootstrap namespace exists; no resources changed.')
    storage_valid = (a.storage_class in check['storageClasses'] if a.storage_class
                     else len(check['defaultStorageClasses']) == 1)
    if not storage_valid:
        raise RuntimeError('Choose an existing StorageClass; no resources changed.')
    password = getpass.getpass('New rehearsal deployer password (12–72 UTF-8 bytes): ')
    if not 12 <= len(password.encode('utf-8')) <= 72:
        raise ValueError('Password must contain 12–72 UTF-8 bytes.')
    if password != getpass.getpass('Confirm new password: '):
        raise ValueError('Passwords do not match.')
    password_hash = bcrypt.hashpw(password.encode('utf-8'), bcrypt.gensalt(rounds=10)).decode()
    image = json.loads((HERE / 'deployment.example.json').read_text())['runtimeImage']
    if not re.search(r'@sha256:[a-f0-9]{64}$', image):
        raise ValueError('The ORCE image must be pinned by digest.')
    receipt = {'clusterUid': a.cluster_uid, 'at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
               'before': check, 'namespace': NAMESPACE, 'image': image, 'created': [],
               'authentication': True, 'publicServiceCreated': False, 'ready': False}
    out = pathlib.Path(a.receipt)
    out.parent.mkdir(parents=True, exist_ok=True)
    for resource in resources(image, a.username, password_hash, a.storage_class):
        run('create', '-f', '-', data=json.dumps(resource))
        receipt['created'].append(resource['kind'] + '/' + resource['metadata']['name'])
        out.write_text(json.dumps(receipt, indent=2) + '\n')
        print('Created ' + receipt['created'][-1], flush=True)
    run('-n', NAMESPACE, 'rollout', 'status', 'deployment/orce-deployer', '--timeout=300s')
    receipt['ready'] = True
    out.write_text(json.dumps(receipt, indent=2) + '\n')
    print('ORCE is Ready. Start kubectl port-forward after readiness, then open http://127.0.0.1:1880/ocm-deployer/.')
    print('Install the reviewed ESB .tgz using Manage palette > Install > Upload. No ESB flow runs automatically.')


if __name__ == '__main__':
    main()
