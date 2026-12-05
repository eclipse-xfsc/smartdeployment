// SPDX-License-Identifier: Apache-2.0
const test=require('node:test');
const assert=require('node:assert/strict');
const load=require('./flow-library.cjs');
const libs=load(['errors','clearing'],{libraries:{'clearing-transport':{httpsUrl:x=>new URL(x)},'clearing-jwt':{}}});
const ctx={tenant:'t',account:'a',group:'g',subject:'u',permissions:['clearing.request']};

test('clearing.request independently permits required input selection, without generic wallet permissions',async()=>{
  const c=new libs.clearing.Clearing();let reads=0;
  c.adapters={records:async()=>{reads++;return {};}};
  assert.equal((await c.inputs(ctx)).items.length,3);assert.equal(reads,1);
  await assert.rejects(c.inputs({...ctx,permissions:['credentials.read','credentials.receive']}),e=>e.code==='PERMISSION_DENIED');
  assert.equal(reads,1);
});
for(const code of ['UPSTREAM_UNAVAILABLE','CLEARING_REQUEST_REJECTED']) test(`Clearing ${code} creates no partial native credential`,async()=>{
  const c=new libs.clearing.Clearing({}, {request:async()=>{throw Object.assign(Error(),{code,upstreamStatus:code==='CLEARING_REQUEST_REJECTED'?400:503});}});
  const changes=[],audits=[];let stores=0;
  c.metadata=async()=>({issuer:{}});
  c.update=async(_c,id,value)=>changes.push({id,...value});
  c.coordination={audit:async(...a)=>audits.push(a)};
  c.store=async()=>{stores++;};
  await c.exchange(ctx,'test-job',{},'urn:test:legalperson');
  assert.equal(stores,0);assert.equal(changes.at(-1).state,'failed');
  assert.equal(changes.at(-1).code,code);assert.equal(audits.at(-1)[2],'failed');
  assert.equal(changes.some(x=>x.encryptedCredential||x.credentialId),false);
});
