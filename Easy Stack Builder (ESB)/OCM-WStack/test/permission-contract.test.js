// SPDX-License-Identifier: Apache-2.0
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {EventEmitter} = require('node:events');
const load = require('./flow-library.cjs');
const names = ['Auth','Credentials','ClearingCenter','Issue','Relationships','Provenance','Base'];
const libs = load(['errors','coordination','permissions','local-auth',
  ...names.map(n=>'modules/'+n),'runtime'], {libraries:{http:{},adapters:{},
  'local-roles':{},events:{},'issuer-bootstrap':{},offers:{},clearing:{}}});
const csrfToken = 'c'.repeat(43), origin = 'https://ocm.example';

function fixture(permissions) {
  const audits=[], dispatches=[];
  const ctx={subject:'matrix-user',tenant:'t',account:'a',group:'g',permissions,
    csrfHash:crypto.createHash('sha256').update(csrfToken).digest('hex')};
  const auth=Object.create(libs['local-auth'].LocalAuth.prototype);
  Object.assign(auth,{c:{publicOrigin:origin},fromRequest:async()=>ctx});
  const app=Object.create(libs.runtime.Runtime.prototype);
  Object.assign(app,{c:{...ctx,publicOrigin:origin},ready:true,auth,rates:new Map(),counts:new Map(),
    events:{notify(){}},adapters:{},coordination:{
      async audit(...args){audits.push(args);},
      async run(c,action,key,args,fn,reconcile,target){
        await this.audit(c,action,'started',key,null,target);
        const result=await fn(); await this.audit(c,action,'succeeded',key,null,target); return result;
      }
    },async execute(action){dispatches.push(action);return {state:'succeeded'};}});
  const request={headers:{origin,'x-csrf-token':csrfToken,'x-idempotency-key':'test-request'}};
  async function http(route) {
    const res={statusCode:200,setHeader(){},status(code){this.statusCode=code;return this;},
      json(body){this.body=body;return this;}};
    await app.handle({...request,method:route.method,url:'/orce/ui-api/v1'+route.path.replace(':id','fixture-id'),body:{}},res);
    return {...res.body,httpStatus:res.statusCode};
  }
  const socket=route=>app.socketAction(request,{type:route.action,data:route.path.includes(':id')?{key:'fixture-id'}:{},csrfToken,idempotencyKey:'socket-request'});
  return {app,request,http,socket,audits,dispatches};
}

for (const permission of [...libs.permissions.atomic,'all']) test(`every HTTP and Socket action respects ${permission} permissions`,async()=>{
  const permissions=permission==='all'?[...libs.permissions.atomic]:[permission];
  const f=fixture(permissions);
  for (const route of libs.runtime.routes) {
    const allowed=(!route.permission||permissions.includes(route.permission)) &&
      (route.action!=='deleteCredential'||permissions.includes('credentials.revoke'));
    for (const transport of ['http','socket']) {
      const before=f.dispatches.length;
      const result=await f[transport](route);
      assert.equal(result.httpStatus,allowed?200:403,`${transport} ${permission} ${route.action}`);
      assert.equal(f.dispatches.length-before,allowed?1:0);
      assert.equal(result.type,route.action);
      assert.equal(result.auth.subject,'matrix-user');
      assert.equal(f.audits.at(-1)[1],route.action);
      assert.equal(f.audits.at(-1)[2],allowed?'succeeded':'denied');
      if (!allowed) assert.equal(result.error.code,'PERMISSION_DENIED');
    }
  }
});

test('Socket uses HTTP CSRF validation and never dispatches a mismatched token',async()=>{
  const f=fixture(['credentials.verify']);
  const r=await f.app.socketAction(f.request,{type:'verify',data:{key:'fixture-id'},csrfToken:'d'.repeat(43)});
  assert.equal(r.httpStatus,403);assert.equal(r.error.code,'CSRF_INVALID');assert.equal(f.dispatches.length,0);
});
test('Socket rejects client identity, unknown actions and malformed query values',async()=>{
  const f=fixture(libs.permissions.atomic);
  for(const packet of [{type:'credentials',auth:{subject:'another'}},{type:'not-a-route'},
    {type:'credentials',data:{query:{search:{nested:true}}}}]){
    const r=await f.app.socketAction(f.request,packet);assert.equal(r.httpStatus,400);
    assert.equal(f.audits.at(-1)[1],'socket.action');
  }
  assert.equal(f.dispatches.length,0);
});
test('Socket cannot override account scope through the shared HTTP body path',async()=>{
  const f=fixture(['credentials.verify']);
  const r=await f.app.socketAction(f.request,{type:'verify',data:{key:'fixture-id',body:{account:'elsewhere'}},csrfToken});
  assert.equal(r.httpStatus,403);assert.equal(r.error.code,'SCOPE_FORBIDDEN');assert.equal(f.dispatches.length,0);
});
