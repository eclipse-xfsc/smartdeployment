// SPDX-License-Identifier: Apache-2.0
const test=require('node:test');
const assert=require('node:assert/strict');
const load=require('./flow-library.cjs');
function fixture(){
 const libs=load(['errors','credentials','adapters'],{libraries:{http:{},offers:{}}});
 const peer={publicOrigin:'https://peer.example:8443',tenant:'peer',issuerDids:['did:web:peer.example%3A8443']};
 const config={publicOrigin:'https://local.example',tenant:'local',issuerDids:['did:web:local.example'],trustedStatusIssuers:[peer]};
 const raw={type:['VerifiableCredential','MembershipCredential'],issuer:peer.issuerDids[0],credentialSubject:{id:config.issuerDids[0]},credentialStatus:{type:'BitstringStatusList',statusPurpose:'revocation',statusListCredential:peer.publicOrigin+'/api/status/7',statusListIndex:3}};
 const a=new libs.adapters.Adapters(config,{call:async()=>({valid:true})});
 a.raw=async()=>raw;a.records=async()=>({peer:raw});
 let state='active',reads=0,mutations=0;
 a.statusTransport={checkStatus:async(_c,ref)=>{reads++;assert.equal(ref.url,peer.publicOrigin+'/api/status/7');return {revocated:state==='revoked',suspended:state==='suspended'};}};
 a.call=async()=>{mutations++;throw Error('Unexpected mutation');};
 return {a,libs,raw,config,peer,setState:s=>state=s,counts:()=>({reads,mutations})};
}

test('a separately hosted UI keeps local status ownership bound to the configured native issuer',()=>{
 const {credentials}=load(['errors','credentials']);
 const config={publicOrigin:'https://ui.example:8444',issuerPublicOrigin:'https://issuer.example',
   tenant:'tenant',issuerDids:['did:web:issuer.example']};
 const raw={issuer:'did:web:issuer.example',credentialStatus:{type:'BitstringStatusList',
   statusPurpose:'revocation',statusListCredential:'https://issuer.example/api/status/7',statusListIndex:3}};
 assert.equal(credentials.statusRef(raw,config).listId,'7');
 raw.credentialStatus.statusListCredential='https://ui.example:8444/api/status/7';
 assert.throws(()=>credentials.statusRef(raw,config),{code:'STATUS_NOT_MANAGED_HERE'});
 raw.credentialStatus.statusListCredential='https://issuer.example/api/status/7';
 raw.issuer='did:web:peer.example';
 assert.throws(()=>credentials.statusRef(raw,config),{code:'STATUS_NOT_MANAGED_HERE'});
});
test('configured peer status is fresh in verification, list and detail while local revocation stays unavailable',async()=>{
 const f=fixture();
 assert.equal((await f.a.verify({},'peer')).overall,'valid');
 const detail=await f.a.detail({},'peer');
 assert.equal(detail.status.state,'active');assert.equal(detail.capabilities.revoke,false);
 assert.equal(detail.capabilities.revocationReason,'STATUS_NOT_MANAGED_HERE');
 f.setState('revoked');
 assert.equal((await f.a.verify({},'peer')).overall,'invalid');
 assert.equal((await f.a.list({},{})).counts.revoked,1);
 assert.equal((await f.a.detail({},'peer')).status.state,'revoked');
 await assert.rejects(f.a.revoke({},'peer'),e=>e.code==='STATUS_NOT_MANAGED_HERE');
 assert.equal(f.counts().mutations,0);assert.equal(f.counts().reads,5);
});
test('unconfigured or mismatched issuer/list combinations do not dispatch a status request',async()=>{
 for(const change of [f=>f.config.trustedStatusIssuers=[],f=>f.raw.issuer='did:web:unknown.example',f=>f.raw.credentialStatus.statusListCredential='https://other.example/api/status/7',f=>f.raw.credentialStatus.statusListCredential=f.peer.publicOrigin+'/status/other/7']){
  const f=fixture();change(f);
  const r=await f.a.verify({},'peer');assert.equal(r.overall,'indeterminate');assert.equal(r.status.reason,'STATUS_NOT_MANAGED_HERE');assert.equal(f.counts().reads,0);
 }
});
