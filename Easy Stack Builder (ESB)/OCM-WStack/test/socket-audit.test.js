// SPDX-License-Identifier: Apache-2.0
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const crypto = require('node:crypto');
const {EventEmitter} = require('node:events');
const nodes = require('../charts-runtime/files/flows.json');
const load = require('./flow-library.cjs');

function fixture({anonymous=false, unavailable=false}={}) {
  const entries = [], timers = new Map();
  const libraries = load(['errors','coordination']);
  const events = new EventEmitter();
  let seq=0, denied=anonymous;
  const actor={subject:'operator',tenant:'t',account:'a',group:'g',permissions:['credentials.view'],expiresAt:Date.now()/1000+60};
  const app={ready:true,c:actor,events,limit(){},auth:{
    async fromRequest() { if (denied) throw Error('private-cookie-must-not-leak'); return actor; },csrf(){}
  },coordination:{async audit(...args) { if (unavailable) throw Error('db-down'); entries.push(args); }}};
  const bridge={app};
  const platform={crypto,timers:{
    setTimeout(fn) { timers.set(++seq,fn); return seq; },
    setInterval(fn) { timers.set(++seq,fn); return seq; },
    clearTimeout(id) { timers.delete(id); },clearInterval(id) { timers.delete(id); }
  }};
  vm.runInNewContext(`(function(){${nodes.find(n=>n.id==='ocm-sockets').func}})()`,{
    global:{get:key=>({ocmBridge:bridge,ocmPlatform:platform,ocmLibraries:libraries})[key]},msg:{},Date
  });
  const socket=new EventEmitter();
  Object.assign(socket,{id:'connection-id',data:{},handshake:{headers:{cookie:'private-cookie-must-not-leak'},auth:{csrfToken:'csrf-must-not-leak'}},
    use(handler){this.middleware=handler;},disconnect(){this.disconnected=true;this.emit('disconnect');}});
  return {entries,events,timers,socket,revoke(){denied=true;},
    connect:()=>new Promise(resolve=>bridge.socketMiddleware(socket,resolve)),
    packet:packet=>new Promise(resolve=>socket.middleware(packet,resolve))};
}
test('socket handshake and acknowledgement have durable actor and hashed-target audit',async()=>{
  const f=fixture();
  assert.equal(await f.connect(),undefined);
  assert.equal(await f.packet(['ui:ack',{secret:'payload-must-not-leak'}]),undefined);
  assert.deepEqual(f.entries.map(e=>e[1]),['socket.connect','socket.ack']);
  assert.equal(f.entries[1][0].subject,'operator');
  assert.equal(f.entries[1][5].idSha256,crypto.createHash('sha256').update('connection-id').digest('hex'));
  assert.doesNotMatch(JSON.stringify(f.entries),/must-not-leak|connection-id/);
  f.socket.disconnect();assert.equal(f.timers.size,0);assert.equal(f.events.listenerCount('hint'),0);
});
test('anonymous socket access is denied and audited without credential material',async()=>{
  const f=fixture({anonymous:true});
  assert.equal((await f.connect()).message,'AUTHENTICATION_REQUIRED');
  assert.equal(f.entries[0][0].subject,null);
  assert.equal(f.entries[0][2],'denied');
  assert.doesNotMatch(JSON.stringify(f.entries),/must-not-leak/);
  assert.equal(f.timers.size,0);
});
test('unknown socket messages are denied, audited and disconnected',async()=>{
  const f=fixture();await f.connect();
  assert.equal((await f.packet(['delete-secret',{token:'must-not-leak'}])).message,'PERMISSION_DENIED');
  assert.equal(f.entries.at(-1)[1],'socket.message');
  assert.equal(f.entries.at(-1)[2],'denied');
  assert.equal(f.socket.disconnected,true);
  assert.doesNotMatch(JSON.stringify(f.entries),/delete-secret|must-not-leak/);
});
test('audit storage outage fails closed before admitting a socket',async()=>{
  const f=fixture({unavailable:true});
  assert.equal((await f.connect()).message,'AUDIT_UNAVAILABLE');
  assert.equal(f.events.listenerCount('hint'),0);assert.equal(f.timers.size,0);
});
test('revoked sessions disconnect and record the denial once',async()=>{
  const f=fixture();await f.connect();f.revoke();
  f.events.emit('hint',{type:'resync'});f.events.emit('hint',{type:'resync'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.socket.disconnected,true);
  assert.equal(f.entries.filter(e=>e[1]==='socket.session').length,1);
  assert.equal(f.timers.size,0);
});
