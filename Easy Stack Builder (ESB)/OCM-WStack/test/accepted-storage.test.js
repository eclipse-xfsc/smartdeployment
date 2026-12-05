// SPDX-License-Identifier: Apache-2.0
const test = require('node:test');
const assert = require('node:assert/strict');
const load = require('./flow-library.cjs');

function fixture(read) {
  let now = 0, calls = 0;
  class Clock extends Date { static now() { return now; } }
  const libs = load(['errors', 'coordination', 'accepted-storage'], {
    globals: {Date: Clock},
    platform: {timers: {setTimeout: callback => { now += 250; callback(); }}}
  });
  const adapter = {
    storagePath: () => '/scoped/credentials', headers: () => ({}), unpack: value => value,
    http: {call: async (service, path, options) => {
      assert.equal(service, 'storage');
      assert.equal(path, '/scoped/credentials');
      assert.equal(options.method, 'POST', 'readback must never issue a second native write');
      return read(++calls);
    }}
  };
  return {run: credentials => libs['accepted-storage'].persist(adapter, {tenant:'fixture',account:'fixture',group:'fixture'}, 'offer-fixture', {credentials:credentials.map(credential=>({credential}))}), calls:()=>calls};
}

test('a delayed native event creates one stored credential without a racing PUT', async () => {
  const f = fixture(attempt => attempt < 4 ? {} : {'native-id':'signed.fixture.token~'});
  const result = await f.run(['signed.fixture.token~']);
  assert.equal(result.state, 'succeeded');
  assert.equal(result.credentialId, 'native-id');
  assert.equal(result.storageConfirmation, 'confirmed');
  assert.equal(f.calls(), 4);
});

test('readback requires every exact payload, not just an increased record count', async () => {
  const f = fixture(attempt => attempt < 3 ? {unrelated:'another.token~',first:{a:1,b:2}} : {first:{b:2,a:1},second:'second.token~'});
  const result = await f.run([{a:1,b:2}, 'second.token~']);
  assert.equal(result.state, 'succeeded');
  assert.deepEqual(Array.from(result.credentialIds), ['first','second']);
  assert.equal(f.calls(), 3);
});

test('missing native storage remains unconfirmed after the bounded readback', async () => {
  const f = fixture(() => ({unrelated:'another.token~'}));
  const result = await f.run(['signed.fixture.token~']);
  assert.equal(result.state, 'unknown');
  assert.equal(result.storageConfirmation, 'unconfirmed');
  assert.equal(result.code, 'ACCEPTED_STORAGE_UNCONFIRMED');
  assert.ok(f.calls() <= 49);
});

test('a partial native batch never claims complete persistence', async () => {
  const f = fixture(() => ({first:'first.token~'}));
  const result = await f.run(['first.token~','second.token~']);
  assert.equal(result.storageConfirmation, 'unconfirmed');
  assert.deepEqual(Array.from(result.credentialIds), ['first']);
});

test('persistent native read failure stays bounded and never retries issuance or writes', async () => {
  const f = fixture(() => { throw Object.assign(Error('private upstream details'), {code:'UPSTREAM_TIMEOUT'}); });
  const result = await f.run(['signed.fixture.token~']);
  assert.equal(result.state, 'unknown');
  assert.equal(result.storageError, 'UPSTREAM_TIMEOUT');
  assert.ok(f.calls() > 1 && f.calls() <= 49);
  assert.ok(!JSON.stringify(result).includes('private upstream details'));
});

test('a short storage circuit cooldown recovers by exact readback without accepting twice',async()=>{
  const f=fixture(attempt=>{
    if(attempt<4)throw Object.assign(Error('cooldown'),{code:'UPSTREAM_CIRCUIT_OPEN'});
    return {'native-id':'signed.fixture.token~'};
  });
  const result=await f.run(['signed.fixture.token~']);
  assert.equal(result.state,'succeeded');assert.equal(result.credentialId,'native-id');assert.equal(f.calls(),4);
});

test('empty or invalid accepted credentials cannot confirm storage', async () => {
  for (const credentials of [[], [null], [[]]]) {
    const f = fixture(() => { throw Error('must not read'); });
    const result = await f.run(credentials);
    assert.equal(result.code, 'ACCEPTED_CREDENTIAL_RESPONSE_INVALID');
    assert.equal(f.calls(), 0);
  }
});
