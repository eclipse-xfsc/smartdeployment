// SPDX-License-Identifier: Apache-2.0
const test = require('node:test');
const assert = require('node:assert/strict');
const load = require('./flow-library.cjs');

function fixture(globals) {
  const {Adapters} = load(['errors', 'credentials', 'adapters'], {
    libraries: {http: {}, offers: {}}, globals
  }).adapters;
  const adapter = new Adapters({tenant: 'tenant', publicOrigin: 'https://ocm.example', issuerDids: ['did:web:issuer']}, {});
  adapter.records = async () => Object.fromEntries(Array.from({length: 40}, (_, i) => [`id-${String(i).padStart(2, '0')}`, {
    type: ['VerifiableCredential', 'Test'], issuer: 'did:web:issuer',
    credentialSubject: {id: 'did:web:holder'},
    credentialStatus: {type: 'BitstringStatusListEntry', statusPurpose: 'revocation',
      statusListCredential: 'https://ocm.example/api/status/1', statusListIndex: String(i)}
  }]));
  return adapter;
}

test('all 40 native decisions contribute to counts and status filtering beyond record 16', async () => {
  const a = fixture();
  let active = 0, peak = 0, calls = 0;
  a.readStatus = async (_c, ref) => {
    calls++; peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve)); active--;
    return ref.index >= 20 ? 'revoked' : 'active';
  };
  const result = await a.list({}, {status: 'revoked', pageSize: 10});
  assert.equal(calls, 40);
  assert.ok(peak <= 8 && peak > 1);
  assert.equal(result.counts.active, 20);
  assert.equal(result.counts.revoked, 20);
  assert.equal(result.counts.notChecked, 0);
  assert.equal(result.total, 20);
  assert.equal(result.items.length, 10);
  assert.equal(result.items[0].id, 'id-20');
  assert.equal(result.statusCoverage.complete, true);
});

test('slow or unavailable native status remains unknown and reports incomplete coverage', async () => {
  let now = Date.now();
  class Clock extends Date { static now() { return now; } }
  const a = fixture({Date: Clock});
  let calls = 0;
  a.readStatus = async () => { calls++; now += 6000; throw Object.assign(Error(), {code: 'NATIVE_STATUS_UNAVAILABLE'}); };
  const result = await a.list({});
  assert.ok(calls < 40);
  assert.equal(result.counts.active, 0);
  assert.equal(result.counts.notChecked, 40);
  assert.equal(result.statusCoverage.complete, false);
  assert.ok(result.items.some(x => x.status.reason === 'NATIVE_STATUS_CHECK_TIMEOUT'));
});

test('1000 stored copies share one in-flight status check, with no cache across requests', async () => {
  const a=fixture();
  const raw=(await a.records())['id-00'];
  a.records=async()=>Object.fromEntries(Array.from({length:1000},(_,i)=>['copy-'+i,raw]));
  let calls=0,state='active';
  a.readStatus=async()=>{calls++;await new Promise(resolve=>setImmediate(resolve));return state;};
  const first=await a.list({});
  assert.equal(calls,1);assert.equal(first.counts.active,1000);assert.equal(first.statusCoverage.checked,1000);
  state='revoked';
  const second=await a.list({});
  assert.equal(calls,2);assert.equal(second.counts.revoked,1000);assert.equal(second.counts.active,0);
});
