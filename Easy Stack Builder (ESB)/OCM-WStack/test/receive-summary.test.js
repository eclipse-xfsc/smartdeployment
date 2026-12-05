// SPDX-License-Identifier: Apache-2.0
const test = require('node:test');
const assert = require('node:assert/strict');
const load = require('./flow-library.cjs');

async function receive(permissions, confirmation) {
  let detailCalls = 0;
  const libs = load(['errors', 'lifecycle', 'modules/Credentials']);
  const result = await libs['modules/Credentials'].execute.call({adapters: {
    accept: async () => ({accepted:true, storageConfirmation:confirmation,
      ...(confirmation==='confirmed'?{credentialId:'received-fixture'}:{})}),
    detail: async () => { detailCalls++; return {status:{state:'active'},capabilities:{}}; }
  }}, 'accept', {permissions}, 'offer-fixture', {}, {}, 'request-fixture');
  return {result, detailCalls};
}

test('receive-only users see confirmed storage without a forbidden lifecycle read', async () => {
  const {result,detailCalls} = await receive(['credentials.receive'], 'confirmed');
  assert.equal(result.accepted, true);
  assert.equal(result.lifecycle.persistence, 'confirmed');
  assert.equal(result.lifecycle.code, 'LIFECYCLE_READ_PERMISSION_REQUIRED');
  assert.equal(result.lifecycle.state, 'not_inspected');
  assert.equal(result.lifecycle.options.length, 0);
  assert.equal(detailCalls, 0);
});

test('read permission retains the independent lifecycle inspection after receipt', async () => {
  const {result,detailCalls} = await receive(['credentials.receive','credentials.read'], 'confirmed');
  assert.equal(result.lifecycle.persistence, 'confirmed');
  assert.equal(result.lifecycle.state, 'checked');
  assert.equal(result.lifecycle.status, 'active');
  assert.equal(detailCalls, 1);
});

test('unconfirmed receipt is never promoted to confirmed storage', async () => {
  const {result,detailCalls} = await receive(['credentials.receive','credentials.read'], 'unconfirmed');
  assert.equal(result.lifecycle.persistence, 'not_yet_confirmed');
  assert.equal(result.lifecycle.state, 'pending');
  assert.equal(detailCalls, 0);
});
