// SPDX-License-Identifier: Apache-2.0
const test=require('node:test'),assert=require('node:assert/strict');
const load=require('./flow-library.cjs');
const libs=load(['errors','credentials','lifecycle','modules/Issue']);
function fixture(){
  let reads=0, issued;
  const claims={id:'did:web:holder.example',name:'Example'};
  const old={issuer:{id:'did:web:issuer.example'},status:{state:'active'},claims:{credentialSubject:claims},types:['VerifiableCredential','MembershipCredential'],expiresAt:new Date(Date.now()+3600000).toISOString()};
  old.raw={issuer:old.issuer.id,credentialStatus:{type:'BitstringStatusListEntry',statusPurpose:'revocation',statusListCredential:'https://issuer.example/api/status/1',statusListIndex:'1'}};
  let nativeStatus='active';
  const runtime={c:{issuerDids:['did:web:issuer.example']},adapters:{detail:async()=>{reads++;return old},
    statusConfiguration:async()=>({issuerDids:['did:web:issuer.example'],publicOrigin:'https://issuer.example'}),readStatus:async()=>nativeStatus},
    registry:{list:async()=>({items:[{id:'MembershipCredential',available:true,issuanceOptionsSupported:true}]}),issue:async(c,body)=>{issued=body;return {state:'succeeded',offer:{id:'native'}}}}};
  const body={targetDid:claims.id,validFrom:new Date().toISOString(),validUntil:new Date(Date.now()+7200000).toISOString()};
  return {runtime,body,old,setStatus:value=>nativeStatus=value,reads:()=>reads,issued:()=>issued,run:()=>libs['modules/Issue'].execute.call(runtime,'refresh',{},'old',body,{},'request')};
}
test('renewal obtains a native replacement offer preserving subject claims and waits for acceptance',async()=>{
  const f=fixture(), before=JSON.stringify(f.old), result=await f.run();
  assert.equal(result.refreshConfirmation,'awaiting-acceptance');
  assert.equal(result.replacesCredentialId,'old');
  assert.equal(f.issued().claims,f.old.claims.credentialSubject);
  assert.equal(f.issued().validUntil,f.body.validUntil);
  assert.equal(JSON.stringify(f.old),before);
});

test('renewal checks native revocation even when the stored declaration has an active status',async()=>{
  const f=fixture();f.setStatus('revoked');
  await assert.rejects(f.run(),{code:'REFRESH_REVOKED'});assert.equal(f.issued(),undefined);
});

test('renewal does not issue when the native status is suspended or unavailable',async()=>{
  const f=fixture();f.setStatus('suspended');
  await assert.rejects(f.run(),{code:'REFRESH_STATUS_NOT_ACTIVE'});assert.equal(f.issued(),undefined);
  f.runtime.adapters.readStatus=async()=>{throw Object.assign(Error('upstream'),{code:'NATIVE_STATUS_UNAVAILABLE'});};
  await assert.rejects(f.run(),{code:'NATIVE_STATUS_UNAVAILABLE'});assert.equal(f.issued(),undefined);
});
test('invalid renewal windows make no native read',async()=>{
  const f=fixture();f.body.validUntil='2020-01-01T00:00:00Z';
  await assert.rejects(f.run(),{code:'INVALID_VALIDITY_PERIOD'}); assert.equal(f.reads(),0);
});
test('foreign issuer, revoked credential and non-extension cannot be renewed',async()=>{
  for (const [field,value,code] of [['issuer',{id:'did:web:foreign.example'},'REFRESH_ISSUER_NOT_LOCAL'],['status',{state:'revoked'},'REFRESH_REVOKED'],['expiresAt',new Date(Date.now()+86400000).toISOString(),'REFRESH_VALIDITY_NOT_EXTENDED']]){
    const f=fixture();f.old[field]=value;
    await assert.rejects(f.run(),{code}); assert.equal(f.issued(),undefined);
  }
});
