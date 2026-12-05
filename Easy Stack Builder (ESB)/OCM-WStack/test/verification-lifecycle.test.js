// SPDX-License-Identifier: Apache-2.0
const test = require('node:test');
const assert = require('node:assert/strict');
const load = require('./flow-library.cjs');
function fixture({nativeValid=true, state='active', expiresAt, startsAt, declared=true}={}) {
  const libs=load(['errors','credentials','adapters'],{libraries:{http:{},offers:{}}});
  const config={publicOrigin:'https://ocm.example',issuerDids:['did:web:ocm.example'],tenant:'ocm'};
  const raw={type:['VerifiableCredential','Test'],issuer:'did:web:ocm.example',credentialSubject:{id:'did:web:holder'},
    ...(declared?{credentialStatus:{type:'BitstringStatusList',statusPurpose:'revocation',statusListCredential:'https://ocm.example/api/status/2',statusListIndex:1}}:{}),
    ...(expiresAt?{expirationDate:expiresAt}:{}),...(startsAt?{issuanceDate:startsAt}:{})};
  const adapter=new libs.adapters.Adapters(config,{call:async()=>({valid:nativeValid})});
  adapter.raw=async()=>raw;
  adapter.statusTransport={checkStatus:async(_c,ref)=>{
    assert.equal(ref.type,'TokenStatusList');assert.equal(ref.declaredType,'BitstringStatusList');assert.equal(ref.index,1);
    if(state==='unavailable')throw Object.assign(Error(),{code:'NATIVE_STATUS_UNAVAILABLE'});
    return {revocated:state==='revoked',suspended:state==='suspended'};
  }};
  return {adapter,libs,raw,config};
}
test('JSON-LD proof success is combined with native revocation, never reported as valid after revoke',async()=>{
  for(const [state,overall] of [['active','valid'],['revoked','invalid'],['suspended','invalid']]){
    const r=await fixture({state}).adapter.verify({},'fixture');
    assert.equal(r.nativeValid,true);assert.equal(r.overall,overall);assert.equal(r.status.state,state);
    assert.equal(r.cryptographic.state,'not_separately_reported');
  }
});
test('expired and not-yet-valid dates are visible even when Signer has a single verdict',async()=>{
  const expired=await fixture({nativeValid:false,expiresAt:'2000-01-01T00:00:00Z'}).adapter.verify({},'fixture');
  assert.equal(expired.overall,'invalid');assert.equal(expired.status.state,'expired');assert.equal(expired.status.nativeState,'active');
  const future=await fixture({startsAt:'2100-01-01T00:00:00Z'}).adapter.verify({},'fixture');
  assert.equal(future.overall,'invalid');assert.equal(future.status.state,'not_yet_valid');
});
test('missing native status is indeterminate, while a failed Signer verdict remains invalid',async()=>{
  const unknown=await fixture({state:'unavailable'}).adapter.verify({},'fixture');
  assert.equal(unknown.overall,'indeterminate');assert.equal(unknown.status.reason,'NATIVE_STATUS_UNAVAILABLE');
  assert.equal((await fixture({nativeValid:false,state:'unavailable'}).adapter.verify({},'fixture')).overall,'invalid');
});
test('credentials without a declared status can report the native verdict with explicit no-status state',async()=>{
  const r=await fixture({declared:false}).adapter.verify({},'fixture');
  assert.equal(r.overall,'valid');assert.equal(r.status.state,'not_applicable');
});
test('legacy transport compatibility still requires the managed issuer and exact local list URL',()=>{
  const {libs,raw,config}=fixture();
  raw.credentialStatus.statusListCredential='https://other.example/api/status/2';
  assert.throws(()=>libs.credentials.statusRef(raw,config),e=>e.code==='STATUS_NOT_MANAGED_HERE');
});
