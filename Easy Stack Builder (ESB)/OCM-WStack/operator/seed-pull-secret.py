#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Wait for ESB to own a new cluster, then create its optional pull Secret."""
import argparse, base64, json, pathlib, re, subprocess, time

def read_resource(k, *args):
    """Retry bounded transient API reads; never retry the Secret create here."""
    for attempt in range(5):
        try:
            r=subprocess.run(k+['get',*args,'-o','json'],capture_output=True,text=True,timeout=40)
            if r.returncode==0: return json.loads(r.stdout)
            transient=bool(re.search(r'EOF|connection (reset|refused)|timed out|timeout|TLS handshake|no such host|ServiceUnavailable|TooManyRequests|InternalError|server is currently unable',r.stderr,re.I))
        except subprocess.TimeoutExpired:
            transient=True
        if not transient or attempt==4:
            raise RuntimeError('Kubernetes read failed; no resources changed')
        time.sleep(min(2**(attempt+1),15))

def main():
    p=argparse.ArgumentParser(); p.add_argument('--kubeconfig',required=True); p.add_argument('--cluster-uid',required=True)
    p.add_argument('--tenant-host',required=True); p.add_argument('--dockerconfig',required=True); p.add_argument('--name',default='esb-native-pull')
    p.add_argument('--timeout',type=int,default=14400); a=p.parse_args()
    if not re.fullmatch(r'[a-z0-9]([a-z0-9.-]*[a-z0-9])?',a.name): raise ValueError('Invalid Secret name')
    data=pathlib.Path(a.dockerconfig).read_bytes(); obj=json.loads(data)
    if not isinstance(obj.get('auths'),dict) or not obj['auths']: raise ValueError('Supply a registry auths JSON file')
    # Kubernetes cannot use a workstation credential helper.
    if any(not (x.get('auth') or (x.get('username') and x.get('password'))) for x in obj['auths'].values()): raise ValueError('Embedded registry credentials required')
    k=['kubectl','--kubeconfig',a.kubeconfig,'--request-timeout=30s']
    def get(*args):
        return read_resource(k,*args)
    if get('namespace','kube-system')['metadata']['uid']!=a.cluster_uid: raise RuntimeError('Wrong cluster UID')
    deadline=time.monotonic()+a.timeout
    while time.monotonic()<deadline:
        markers=get('configmaps','-n','kube-system')['items']
        marker=next((x for x in markers if x['metadata']['name']=='esb-ocmwstack-v12'),None)
        if marker:
            if marker['data'].get('clusterUid')!=a.cluster_uid or marker['data'].get('tenantHost')!=a.tenant_host: raise RuntimeError('ESB ownership does not match intended new cluster/host')
            if any(x['metadata']['name']=='ocm-wstack' for x in get('namespaces')['items']):
                # Create only: never replace an existing registry Secret.
                secret={'apiVersion':'v1','kind':'Secret','metadata':{'name':a.name,'namespace':'ocm-wstack'},'type':'kubernetes.io/dockerconfigjson','data':{'.dockerconfigjson':base64.b64encode(data).decode()}}
                r=subprocess.run(k+['create','-f','-'],input=json.dumps(secret),capture_output=True,text=True)
                if r.returncode: raise RuntimeError('Secret create failed (possibly already exists); inspect privately. Existing value was not overwritten.')
                print('Pull Secret created after ESB ownership and namespace creation. No credential data emitted.');return
        time.sleep(5)
    raise TimeoutError('No matching ESB namespace before timeout; no Secret created')

if __name__=='__main__':main()
