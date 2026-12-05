// SPDX-License-Identifier: Apache-2.0
const test = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const load = require('./flow-library.cjs');

function fixture() {
  const libraries = {'local-auth': {}, http: {}, adapters: {}, 'local-roles': {}, events: {},
    'issuer-bootstrap': {}, offers: {}, clearing: {}};
  const names = ['Auth', 'Credentials', 'ClearingCenter', 'Issue', 'Relationships', 'Provenance', 'Base'];
  const libs = load(['errors', 'coordination', ...names.map(n => 'modules/' + n), 'runtime'], {libraries});
  const events = [];
  const runtime = Object.create(libs.runtime.Runtime.prototype);
  const ctx = {subject: 'subject-1', username: 'operator', tenant: 'tenant', account: 'account', group: 'group'};
  Object.assign(runtime, {ready: true, c: {...ctx, publicOrigin: 'https://ocm.example'}, counts: new Map(),
    rates: new Map(), auth: {fromRequest: async () => ctx, require() {}, csrf() {}},
    coordination: new libs.coordination.Coordination({collection: () => ({insertOne: async event => events.push(event)})}),
    adapters: {detail: async (_ctx, key) => ({id: key}), verify: async () => ({overall: 'valid'})}});
  async function request(url, method = 'GET', body = {}) {
    const response = {statusCode: 200, setHeader() {}, status(code) { this.statusCode = code; return this; },
      json(value) { this.body = value; return this; }};
    await runtime.handle({url: '/orce/ui-api/v1' + url, method, headers: {}, body}, response);
    return response;
  }
  return {runtime, events, request};
}

test('reading a credential records actor, outcome and a stable target reference without claims', async () => {
  const f = fixture();
  const response = await f.request('/credentials/credential-42');
  assert.equal(response.statusCode, 200);
  assert.deepEqual(f.events.map(e => e.outcome), ['started', 'succeeded']);
  assert.equal(f.events[1].actor.subject, 'subject-1');
  assert.equal(f.events[1].target.idSha256, createHash('sha256').update('credential-42').digest('hex'));
  assert.equal(f.events[1].requestId, response.body.requestId);
  assert.equal(f.events[1].target.resource, 'credentials');
});

test('permission denial and unauthenticated access are audited before any adapter runs', async () => {
  const f = fixture();
  let dispatches = 0;
  f.runtime.adapters.detail = async () => { dispatches++; };
  f.runtime.auth.require = () => { throw Object.assign(Error(), {status: 403, code: 'PERMISSION_DENIED'}); };
  assert.equal((await f.request('/credentials/private')).statusCode, 403);
  assert.equal(f.events[0].outcome, 'denied');
  assert.ok(f.events[0].target.idSha256);
  f.runtime.auth.fromRequest = async () => { throw Object.assign(Error(), {status: 401, code: 'AUTHENTICATION_REQUIRED'}); };
  assert.equal((await f.request('/credentials/private')).statusCode, 401);
  assert.equal(f.events[1].actor.subject, null);
  assert.equal(dispatches, 0);
});

test('verification failures retain a diagnostic code, never the request payload', async () => {
  const f = fixture();
  f.runtime.adapters.verify = async () => { throw Object.assign(Error('sensitive-claim'), {status: 503, code: 'UPSTREAM_UNAVAILABLE'}); };
  const response = await f.request('/credentials/key/verify', 'POST', {secret: 'sensitive-claim'});
  assert.equal(response.statusCode, 503);
  assert.equal(f.events.at(-1).code, 'UPSTREAM_UNAVAILABLE');
  assert.equal(JSON.stringify(f.events).includes('sensitive-claim'), false);
});

test('audit storage outage fails closed before dispatching a read', async () => {
  const f = fixture();
  f.runtime.coordination.audit = async () => { throw Error('database offline'); };
  f.runtime.adapters.detail = async () => assert.fail('must not dispatch without durable audit');
  const response = await f.request('/credentials/key');
  assert.equal(response.statusCode, 503);
  assert.equal(response.body.error.code, 'AUDIT_UNAVAILABLE');
});
