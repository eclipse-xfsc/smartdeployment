#!/usr/bin/env python3
"""Install the UI bundle in an owned namespace; keep shared OCM services external.

Values are JSON Helm values. Secrets are a Kubernetes Secret manifest named
ocm-orce-runtime plus optional image-pull/TLS Secrets in a v1 List. Existing
Secrets must be unchanged. Purge removes only a namespace this helper created.
"""
# SPDX-License-Identifier: Apache-2.0
import argparse, base64, datetime, hashlib, json, os, pathlib, re, subprocess, sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
OWNER = 'esb-ui-bundle'
RELEASE = 'ocm-orce-ui'
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('action', choices=['install', 'uninstall'])
parser.add_argument('--namespace', required=True)
parser.add_argument('--kubeconfig', required=True)
parser.add_argument('--values', type=pathlib.Path)
parser.add_argument('--secrets', type=pathlib.Path)
parser.add_argument('--timeout', type=int, default=300)
parser.add_argument('--purge', action='store_true', help='Remove this helper-owned namespace, including its UI data')
args = parser.parse_args()
if not re.fullmatch(r'[a-z][a-z0-9-]{1,48}[a-z0-9]', args.namespace) or args.namespace in ('default','ocm-wstack','ocm-wstack-peer') or args.namespace.startswith('kube-'):
    parser.error('Use a dedicated UI namespace, distinct from the existing OCM instances.')
if not 30 <= args.timeout <= 1800: parser.error('Timeout must be 30–1800 seconds.')
env = dict(os.environ, KUBECONFIG=args.kubeconfig)
report = {'namespace': args.namespace, 'action': args.action, 'startedAt': datetime.datetime.now(datetime.timezone.utc).isoformat()}
locked = False

def command(argv, payload=None, check=True, timeout=None):
    result = subprocess.run(argv, input=None if payload is None else json.dumps(payload).encode(), stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, env=env, timeout=timeout or args.timeout*2+60)
    if check and result.returncode:
        # Helm/Kubernetes errors can contain submitted configuration. Keep them private.
        raise RuntimeError(argv[0].upper()+'_COMMAND_FAILED')
    return result

def kubectl(*tail, payload=None, check=True):
    return command(['kubectl','--request-timeout=30s',*tail],payload,check)

def get(kind, name, optional=False, namespaced=True):
    result = kubectl(*(['-n',args.namespace] if namespaced else []),'get',kind,name,'-o','json',*(['--ignore-not-found'] if optional else []))
    return json.loads(result.stdout) if result.stdout.strip() else None

def apply(value):
    kubectl('apply','-f','-',payload=value)

def status():
    r=command(['helm','status',RELEASE,'-n',args.namespace,'-o','json'],check=False)
    if r.returncode:
        if b'release: not found' in r.stderr: return None
        raise RuntimeError('HELM_STATUS_UNAVAILABLE')
    return json.loads(r.stdout)

def secret_data(secret):
    data=dict(secret.get('data',{}))
    data.update({k:base64.b64encode(v.encode()).decode() for k,v in secret.get('stringData',{}).items()})
    return data

try:
    ns=get('namespace',args.namespace,True,False)
    if ns and ns['metadata'].get('labels',{}).get('app.kubernetes.io/managed-by') != OWNER:
        raise RuntimeError('NAMESPACE_NOT_OWNED')
    if args.action=='install':
        if not args.values or not args.secrets: parser.error('Install requires --values and --secrets.')
        values=json.loads(args.values.read_text()); manifest=json.loads(args.secrets.read_text())
        secrets=manifest['items'] if manifest.get('kind')=='List' else [manifest]
        if not secrets or any(s.get('kind')!='Secret' for s in secrets): raise RuntimeError('SECRET_MANIFEST_REQUIRED')
        if 'ocm-orce-runtime' not in [s.get('metadata',{}).get('name') for s in secrets]: raise RuntimeError('RUNTIME_SECRET_REQUIRED')
        for secret in secrets:
            if secret['metadata'].get('namespace',args.namespace)!=args.namespace: raise RuntimeError('SECRET_NAMESPACE_MISMATCH')
        command(['helm','lint',str(ROOT/'charts-runtime'),'-f',str(args.values)])
        rendered=command(['helm','template',RELEASE,str(ROOT/'charts-runtime'),'-n',args.namespace,'-f',str(args.values)]).stdout
        digest=hashlib.sha256(rendered+json.dumps(secrets,sort_keys=True).encode()).hexdigest()
        if not ns:
            kubectl('create','-f','-',payload={'apiVersion':'v1','kind':'Namespace','metadata':{'name':args.namespace,'labels':{'app.kubernetes.io/managed-by':OWNER}}})
    elif not ns:
        report.update(status='absent',namespaceRemoved=True)
    if ns or args.action=='install':
        lock={'apiVersion':'v1','kind':'ConfigMap','metadata':{'name':'esb-ui-operation-lock','namespace':args.namespace},'data':{'startedAt':report['startedAt']}}
        kubectl('create','-f','-',payload=lock);locked=True
        current=status()
        if current and current['info']['status'].startswith('pending-'): raise RuntimeError('HELM_OPERATION_PENDING')
        if args.action=='install':
            for secret in secrets:
                name=secret['metadata']['name'];existing=get('secret',name,True)
                if existing and (secret_data(existing)!=secret_data(secret) or existing.get('type','Opaque')!=secret.get('type','Opaque')):
                    raise RuntimeError('EXISTING_SECRET_DIFFERS')
                if not existing:
                    secret['metadata']={'name':name,'namespace':args.namespace,'labels':{'app.kubernetes.io/managed-by':OWNER}}
                    kubectl('create','-f','-',payload=secret)
            state=get('configmap','esb-ui-bundle-state',True)
            if current and current['info']['status']=='deployed' and state and state['data']['digest']==digest and state['data']['revision']==str(current['version']):
                kubectl('-n',args.namespace,'rollout','status','deployment/ocm-orce','--timeout='+str(args.timeout)+'s')
                report.update(status='unchanged',revision=current['version'])
            else:
                version=command(['helm','version','--short']).stdout.decode().strip()
                rollback='--rollback-on-failure' if version.startswith('v4.') else '--atomic'
                result=command(['helm','upgrade','--install',RELEASE,str(ROOT/'charts-runtime'),'-n',args.namespace,'-f',str(args.values),
                                '--wait','--timeout',str(args.timeout)+'s',rollback,'--cleanup-on-fail'],check=False)
                after=status()
                if result.returncode:
                    report.update(status='failed',rolledBack=bool(current and after and after['info']['status']=='deployed'))
                    if report['rolledBack']:
                        old=command(['helm','get','values',RELEASE,'-n',args.namespace,'--revision',str(current['version']),'-o','json']).stdout
                        restored=command(['helm','get','values',RELEASE,'-n',args.namespace,'-o','json']).stdout
                        report['restoredPreviousValues']=json.loads(old)==json.loads(restored)
                        kubectl('-n',args.namespace,'rollout','status','deployment/ocm-orce','--timeout='+str(args.timeout)+'s')
                    raise RuntimeError('HELM_DEPLOYMENT_FAILED')
                if not after or after['info']['status']!='deployed': raise RuntimeError('DEPLOYMENT_NOT_CONFIRMED')
                apply({'apiVersion':'v1','kind':'ConfigMap','metadata':{'name':'esb-ui-bundle-state','namespace':args.namespace},'data':{'digest':digest,'revision':str(after['version'])}})
                report.update(status='deployed',revision=after['version'])
        else:
            if args.purge:
                # Refuse to erase unrelated, user-created resources in a namespace that
                # has since been reused. Helm-owned UI resources and helper Secrets only.
                resources=json.loads(kubectl('-n',args.namespace,'get','deploy,sts,ds,job,cronjob,svc,pvc,secret,configmap,sa,role,rolebinding,ingress,httproute,networkpolicy','-o','json').stdout)['items']
                for item in resources:
                    m=item['metadata'];name=m['name'];labels=m.get('labels',{});annotations=m.get('annotations',{})
                    system=(item['kind']=='ServiceAccount' and name=='default') or (item['kind']=='ConfigMap' and name=='kube-root-ca.crt')
                    helper=name in ('esb-ui-operation-lock','esb-ui-bundle-state') or labels.get('app.kubernetes.io/managed-by')==OWNER
                    owned=annotations.get('meta.helm.sh/release-name')==RELEASE or (item['kind']=='Secret' and labels.get('owner')=='helm' and labels.get('name')==RELEASE)
                    if not (system or helper or owned): raise RuntimeError('UNRELATED_NAMESPACE_RESOURCE')
            if current: command(['helm','uninstall',RELEASE,'-n',args.namespace,'--wait','--timeout',str(args.timeout)+'s'])
            report.update(status='uninstalled',retainedUIData=not args.purge)
            if args.purge:
                kubectl('delete','namespace',args.namespace,'--wait=false')
                kubectl('wait','--for=delete','namespace/'+args.namespace,'--timeout='+str(args.timeout)+'s')
                locked=False;report['namespaceRemoved']=get('namespace',args.namespace,True,False) is None
except Exception as error:
    report.update(error=str(error) if re.fullmatch(r'[A-Z_]+',str(error)) else 'UI_BUNDLE_FAILED')
finally:
    if locked: kubectl('-n',args.namespace,'delete','configmap','esb-ui-operation-lock','--ignore-not-found',check=False)
    report['finishedAt']=datetime.datetime.now(datetime.timezone.utc).isoformat()
    print(json.dumps(report))
sys.exit(1 if 'error' in report else 0)
