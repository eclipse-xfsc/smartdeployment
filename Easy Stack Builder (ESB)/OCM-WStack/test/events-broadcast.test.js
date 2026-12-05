// SPDX-License-Identifier: Apache-2.0
const test=require('node:test'), assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const load=require('./flow-library.cjs');
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('a committed mutation reaches both scoped runtimes through the NATS observer subject',async()=>{
  const subscriptions=[], published=[];
  function queue(subject){
    const values=[];let wake,done=false;
    const q={subject,push(v){values.push(v);wake?.();wake=null;},close(){done=true;wake?.();},
      async *[Symbol.asyncIterator](){while(!done){if(!values.length)await new Promise(r=>wake=r);while(values.length)yield values.shift();}}};
    subscriptions.push(q);return q;
  }
  const nats={async connect(){return {
    status(){return queue(null);},subscribe(subject){return queue(subject);},
    publish(subject,data){published.push({subject,data:JSON.parse(data)});for(const q of subscriptions)if(q.subject===subject)q.push({data});},
    async drain(){for(const q of subscriptions)q.close();}
  };}};
  const lib=load(['errors','events'],{platform:{events:{EventEmitter},nats}});
  const configs=[{tenant:'one',group:'g'},{tenant:'one',group:'g'},{tenant:'two',group:'g'},{tenant:'one',group:'other'}].map(c=>({...c,didcommTopic:'didcomm-connector',didcommEventType:'didcomm.message'}));
  const runtimes=configs.map(c=>new lib.events.Events(c));
  const hints=configs.map(()=>[]);
  for(let i=0;i<runtimes.length;i++){await runtimes[i].start();runtimes[i].on('hint',h=>hints[i].push(h));}
  runtimes[0].notify({...configs[0],subject:'must-not-be-published'});
  assert.equal(hints[0].length,0,'No direct local success hint while connected');
  await tick();
  assert.deepEqual(hints.map(x=>x.length),[1,1,0,0]);
  assert.deepEqual(published[0].data.data,{tenant_id:'one',group_id:'g'});
  assert.equal(published[0].subject,'ui.events.ocm');
  assert.equal(hints[1][0].type,'resync');
  assert(!subscriptions.some(s=>s.subject==='didcomm-connector'),'Never consume the native command subject');
  const event={specversion:'1.0',type:'didcomm.message',data:{tenant_id:'one',group_id:'g',remoteDid:'did:peer:sample'}};
  for(const q of subscriptions)if(q.subject==='didcomm-connector-invitation')q.push({data:Buffer.from(JSON.stringify(event))});
  await tick();assert.deepEqual(hints.map(x=>x.length),[2,2,0,0]);
  assert.equal(hints[0][1].type,'relationships.changed');
  delete event.data.group_id;
  for(const q of subscriptions)if(q.subject==='didcomm-connector-invitation')q.push({data:Buffer.from(JSON.stringify(event))});
  await tick();assert.deepEqual(hints.map(x=>x.length),[2,2,0,0]);
  for(const runtime of runtimes)await runtime.close();
});

test('disconnected or closed NATS retains a local refresh without claiming a bus delivery',()=>{
  const lib=load(['errors','events'],{platform:{events:{EventEmitter}}});
  const events=new lib.events.Events({});let hints=0;events.on('hint',()=>hints++);
  events.notify({tenant:'t',group:'g'});
  events.connected=true;events.nc={publish(){throw Error('closed');}};
  assert.doesNotThrow(()=>events.notify({tenant:'t',group:'g'}));
  assert.equal(hints,2);
});
