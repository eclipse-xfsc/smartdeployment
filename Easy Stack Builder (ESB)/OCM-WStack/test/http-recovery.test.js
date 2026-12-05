// SPDX-License-Identifier: Apache-2.0
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),https=require('node:https');
const load=require('./flow-library.cjs');
test('upstream circuit permits recovery five seconds after repeated failures without retrying mutations',async()=>{
  let now=Date.now(),requests=0,healthy=false;
  class Clock extends Date {static now(){return now;}}
  const server=http.createServer((req,res)=>{requests++;res.writeHead(healthy?200:503,{'content-type':'application/json'});res.end(healthy?'{}':'{"error":"Unavailable"}');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const libs=load(['errors','http'],{globals:{Date:Clock},platform:{http,https}});
    const client=new libs.http.Client({storage:`http://127.0.0.1:${server.address().port}`});
    for(let i=0;i<3;i++)await assert.rejects(client.call('storage','/',{method:'POST'}),{code:'UPSTREAM_REJECTED'});
    assert.equal(requests,3);
    await assert.rejects(client.call('storage','/'),{code:'UPSTREAM_CIRCUIT_OPEN'});
    assert.equal(requests,3);
    healthy=true;now+=5001;
    await client.call('storage','/');
    assert.equal(requests,4);assert.equal(client.health()[0].circuit,'closed');
  }finally{await new Promise(resolve=>server.close(resolve));}
});

test('a silent upstream produces a bounded timeout rather than waiting for the gateway timeout',async()=>{
  const server=http.createServer(()=>{}),sockets=new Set();
  server.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const libs=load(['errors','http'],{platform:{http,https}}),start=Date.now();
    await assert.rejects(libs.http.request(`http://127.0.0.1:${server.address().port}`,{timeout:100}),{code:'UPSTREAM_TIMEOUT'});
    assert.ok(Date.now()-start<2000);
  }finally{for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));}
});
