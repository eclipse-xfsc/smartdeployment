// SPDX-License-Identifier: Apache-2.0
const test=require('node:test'),assert=require('node:assert/strict');
const load=require('./flow-library.cjs');
const c={tenant:'t',account:'a',group:'g'},ref={url:'https://issuer.example/api/status/1',type:'TokenStatusList',index:3};
function fixture(){
 const lib=load(['errors','credentials','storage-path','adapters'],{libraries:{http:{},offers:{}}});
 const a=new lib.adapters.Adapters({cryptoNamespace:'ns',cryptoGroup:'g',tenant:'t',publicOrigin:'https://issuer.example',issuerDids:['did:web:issuer.example']},{}),requests=[];
 a.raw=async()=>({type:['VerifiableCredential'],issuer:'did:web:issuer.example',credentialStatus:{type:'BitstringStatusList',statusPurpose:'revocation',statusListCredential:ref.url,statusListIndex:3}});
 a.statusTransport={checkStatus(){return new Promise((resolve,reject)=>requests.push({resolve,reject}));}};
 return {a,requests};
}
test('a concurrent burst shares a native status check; completed verdicts are never cached',async()=>{
 const {a,requests}=fixture();const reads=Array.from({length:50},()=>a.readStatus(c,ref));
 assert.equal(requests.length,1);requests[0].resolve({revocated:false,suspended:false});
 assert((await Promise.all(reads)).every(x=>x==='active'));
 const next=a.readStatus(c,ref);assert.equal(requests.length,2);
 requests[1].resolve({revocated:true,suspended:false});assert.equal(await next,'revoked');
});
test('concurrent status checks are isolated by scope, native reference and transport token',async()=>{
 const {a,requests}=fixture();
 const reads=[a.readStatus(c,ref),a.readStatus({...c,tenant:'other'},ref),a.readStatus({...c,group:'other'},ref),a.readStatus({...c,account:'other'},ref),a.readStatus({...c,token:'other'},ref),a.readStatus(c,{...ref,index:4}),a.readStatus(c,{...ref,url:'https://peer.example/api/status/1'})];
 assert.equal(requests.length,7);requests.forEach(x=>x.resolve({revocated:false,suspended:true}));
 assert((await Promise.all(reads)).every(x=>x==='suspended'));
});
test('failed native checks are not retained, and clearing an old check cannot evict its replacement',async()=>{
 const {a,requests}=fixture();const first=a.readStatus(c,ref),second=a.readStatus(c,ref);
 requests[0].reject(Error('offline'));await assert.rejects(first,/offline/);await assert.rejects(second,/offline/);
 const old=a.readStatus(c,ref);
 a.http={call:async()=>({tenantId:'t',listId:'1',index:3,status:'revoked'})};
 await a.revoke(c,'fixture');const current=a.readStatus(c,ref);
 requests[1].resolve({revocated:false,suspended:false});assert.equal(await old,'active');
 const joined=a.readStatus(c,ref);assert.equal(requests.length,3);
 requests[2].resolve({revocated:true,suspended:false});assert.deepEqual(await Promise.all([current,joined]),['revoked','revoked']);
});
