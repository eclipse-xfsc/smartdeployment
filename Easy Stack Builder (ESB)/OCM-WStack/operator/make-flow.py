#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Generate an importable ESB editor flow from NON-secret deployment config."""
import argparse,json,pathlib

def build_flow(config):
    forbidden={'credentials','kubeconfig','tlsCertificate','tlsPrivateKey','dnsToken','editorPassword','uiAdminPassword','mongoUri','dnsSecretData'}
    if forbidden.intersection(config): raise ValueError('Keep credentials out of the flow/config; upload them in the editor')
    if config.get('procedureVersion')!=12 or not config.get('domainAddress'): raise ValueError('Set procedureVersion and domainAddress')
    allowed={'procedureVersion','instanceName','domainAddress','emailAddress','tenantId','tenantRelease','tenantSubdomain','provider','storageClass','externalTrafficPolicy','externalDns','dnsProvider','publicDashboards','runtimeImage','orceStorageSize','mongoStorageSize','useExternalMongo','editorUsername','uiAdminUsername','uiAdminEmail','timeoutSeconds','nativeImageOverrides'}
    if set(config)-allowed: raise ValueError('Unsupported editor config fields: '+str(sorted(set(config)-allowed)))
    node={'id':'esb-node','type':'OCM-W-Stack','z':'esb-tab','name':'Full ESB on fresh cluster','x':490,'y':300,'wires':[['esb-result'],['esb-progress'],['esb-log']],**config}
    node['nativeImageOverrides']=json.dumps(config.get('nativeImageOverrides',{}))
    flow=[{'id':'esb-tab','type':'tab','label':'ESB fresh-cluster rehearsal','disabled':False,'info':'Upload kubeconfig and TLS in the ESB node. Preflight, deploy, validate; never automatically inject deploy.'},node]
    for i,action in enumerate(['preflight','deploy','validate','inspect','test-credentials']):
        props=[{'p':'action','v':action,'vt':'str'}]
        if action=='test-credentials':props.append({'p':'confirm','v':'CREATE TEST CREDENTIAL','vt':'str'})
        flow.append({'id':'esb-'+action,'type':'inject','z':'esb-tab','name':action,'props':props,'repeat':'','crontab':'','once':False,'onceDelay':0.1,'x':180,'y':80+i*110,'wires':[['esb-node']]})
    for i,label in enumerate(['result','progress','log']):
        flow.append({'id':'esb-'+label,'type':'debug','z':'esb-tab','name':label,'active':True,'tosidebar':True,'console':False,'tostatus':False,'complete':'true','targetType':'full','x':800,'y':190+i*110,'wires':[]})
    return flow

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--config',required=True);p.add_argument('--output',required=True);a=p.parse_args()
    result=build_flow(json.loads(pathlib.Path(a.config).read_text()));pathlib.Path(a.output).write_text(json.dumps(result,indent=2)+'\n');print('Wrote importable flow; no credentials included and no automatic deployment.')
