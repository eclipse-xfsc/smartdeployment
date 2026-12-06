# SPDX-License-Identifier: Apache-2.0
import importlib.util,pathlib,subprocess,unittest
from unittest.mock import patch
ROOT=pathlib.Path(__file__).resolve().parents[1]
def load(name):
    s=importlib.util.spec_from_file_location(name,ROOT/'operator'/(name+'.py'));m=importlib.util.module_from_spec(s);s.loader.exec_module(m);return m

class OperatorTests(unittest.TestCase):
    def test_pull_secret_read_recovers_after_connection_loss(self):
        m=load('seed-pull-secret')
        results=[subprocess.CompletedProcess([],1,'','Unable to connect to the server: EOF'),
                 subprocess.CompletedProcess([],0,'{"items":[]}','')]
        with patch.object(m.subprocess,'run',side_effect=results) as run, patch.object(m.time,'sleep'):
            self.assertEqual(m.read_resource(['kubectl'],'namespaces'),{'items':[]})
            self.assertEqual(run.call_count,2)
            self.assertTrue(all(call.args[0][1]=='get' for call in run.call_args_list))
    def test_pull_secret_read_rejects_denied_access_without_retry(self):
        m=load('seed-pull-secret')
        with patch.object(m.subprocess,'run',return_value=subprocess.CompletedProcess([],1,'','Forbidden')) as run, patch.object(m.time,'sleep') as sleep:
            with self.assertRaises(RuntimeError):m.read_resource(['kubectl'],'namespaces')
            self.assertEqual(run.call_count,1);sleep.assert_not_called()
    def test_pull_secret_read_stops_after_repeated_timeouts(self):
        m=load('seed-pull-secret')
        with patch.object(m.subprocess,'run',side_effect=subprocess.TimeoutExpired('kubectl',40)) as run, patch.object(m.time,'sleep'):
            with self.assertRaises(RuntimeError):m.read_resource(['kubectl'],'namespaces')
            self.assertEqual(run.call_count,5)
    def test_import_digest_and_secret(self):
        m=load('import-images');lock={'images':[{'component':n,'manifestDigest':'sha256:'+'a'*64} for n in m.COMPONENTS]}
        result=m.make_overrides(lock,'registry.example.org','esb-cr01','review-pull')['nativeImageOverrides']
        self.assertEqual(len(result),7);self.assertEqual(result['signer']['pullSecrets'],'review-pull');self.assertIn('@sha256:',result['signer']['tag'])
        lock['images'][0]['manifestDigest']='latest'
        with self.assertRaises(ValueError):m.make_overrides(lock,'registry.example.org','esb-cr01','')
    def test_existing_namespace_is_not_fresh(self):
        m=load('fresh-cluster');r=m.assess({'items':[{'metadata':{'name':'ocm-wstack'}}]},{'items':[]},{'items':[]})
        self.assertEqual(r['reservedNamespacesPresent'],['ocm-wstack']);self.assertEqual(r['readySchedulableNodes'],0)
    def test_config_preserved_no_automatic_deploy(self):
        m=load('make-flow');config={'procedureVersion':12,'domainAddress':'example.org','nativeImageOverrides':{'signer':{'tag':'candidate'}}}
        flow=m.build_flow(config);node=next(x for x in flow if x['type']=='OCM-W-Stack')
        self.assertIn('candidate',node['nativeImageOverrides']);self.assertTrue(all(not x['once'] for x in flow if x['type']=='inject'))
        config['uiAdminPassword']='do-not-export'
        with self.assertRaises(ValueError):m.build_flow(config)

if __name__=='__main__':unittest.main()
