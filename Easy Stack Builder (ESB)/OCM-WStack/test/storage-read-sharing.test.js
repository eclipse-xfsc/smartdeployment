// SPDX-License-Identifier: Apache-2.0
const test=require('node:test'),assert=require('node:assert/strict');
const load=require('./flow-library.cjs');
test('concurrent scoped native reads are shared, isolated and never cached after completion',async()=>{
  const lib=load(['errors','credentials','storage-path','adapters'],{libraries:{http:{},offers:{}}});
  const pending=[];
  const adapter=new lib.adapters.Adapters({storageRegion:'EU',storageCountry:'DE'},
    {call(){return new Promise(resolve=>pending.push(resolve));}});
  const c={tenant:'t',account:'a',group:'g'};
  const reads=[adapter.records(c),adapter.records(c),adapter.records({...c,group:'other'})];
  assert.equal(pending.length,2);
  pending[0]({credentials:{one:'first'}});pending[1]({credentials:{two:'second'}});
  const [a,b,other]=await Promise.all(reads);assert.equal(a,b);assert.equal(other.two,'second');
  const fresh=adapter.records(c);assert.equal(pending.length,3);pending[2]({credentials:{three:'fresh'}});
  assert.equal((await fresh).three,'fresh');
});
