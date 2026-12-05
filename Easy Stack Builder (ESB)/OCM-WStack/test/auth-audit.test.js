// SPDX-License-Identifier: Apache-2.0
const test = require('node:test');
const assert = require('node:assert/strict');
const load = require('./flow-library.cjs');

function fixture() {
  const events = [], sessions = new Map(), writes = {users: 0, sessions: 0};
  let now = Date.now();
  let auditCalls = 0, failAudit = () => false, attempts = 0;
  const user = {id: 'operator-id', username: 'operator', enabled: true,
    passwordHash: 'hash:old-password-123', authVersion: 1, passwordChangeRequired: true};
  const db = {collection(name) {
    if (name === 'ui_audit_log') return {async insertOne(event) {
      if (failAudit(++auditCalls)) throw Error('private database details');
      events.push(event);
    }};
    if (name === 'ui_login_limits') return {async findOneAndUpdate() { return {attempts}; }};
    if (name === 'ui_users') return {
      async findOne(query) { return query.id === user.id || query.username === user.username ? {...user} : null; },
      async updateOne(query, change) {
        if (query.authVersion !== user.authVersion || query.passwordHash !== user.passwordHash) return {modifiedCount: 0};
        Object.assign(user, change.$set); user.authVersion++; writes.users++;
        return {modifiedCount: 1};
      }
    };
    if (name === 'ui_sessions') return {
      async insertOne(s) { sessions.set(s.tokenHash, s); writes.sessions++; },
      async findOne(q) { return sessions.get(q.tokenHash) || null; },
      async deleteOne(q) { sessions.delete(q.tokenHash); },
      async deleteMany(q) { for (const [key,s] of sessions) if (s.subject === q.subject) sessions.delete(key); }
    };
    throw Error('Unexpected collection: ' + name);
  }};
  const libraries = {http: {}, adapters: {}, 'local-roles': {}, events: {}, 'issuer-bootstrap': {}, offers: {}, clearing: {}};
  const libs = load(['errors', 'coordination', 'local-auth',
    ...['Auth','Credentials','ClearingCenter','Issue','Relationships','Provenance','Base'].map(n=>'modules/'+n), 'runtime'],
    {libraries, platform: {bcrypt: {compare: async (value, hash) => hash === 'hash:'+value,
      hash: async value => 'hash:'+value}}});
  const config = {tenant: 'tenant', account: 'account', group: 'group',
    publicOrigin: 'https://ocm.example', offerKey: 'ab'.repeat(32)};
  const auth = new libs['local-auth'].LocalAuth(config, db, {effective: async () => ['credentials.read']}, () => now);
  auth.dummyHash = 'hash:unusable-dummy';
  const runtime = Object.create(libs.runtime.Runtime.prototype);
  Object.assign(runtime, {ready: true, c: config, db, auth, coordination: new libs.coordination.Coordination(db), counts: new Map(), rates: new Map()});
  async function request(path, body = {}, extra = {}) {
    const res = {statusCode: 200, headers: {}, setHeader(name, value) { this.headers[name]=value; },
      status(code) { this.statusCode=code; return this; }, json(value) { this.body=value; return this; }};
    await runtime.handle({url:'/orce/ui-api/v1'+path, method:'POST', body,
      headers:{origin:config.publicOrigin, ...extra}, socket:{remoteAddress:'192.0.2.1'}}, res);
    return res;
  }
  const login = () => request('/auth/login', {username:'operator', password:'old-password-123'});
  return {events, sessions, writes, user, request, login,
    advance(milliseconds) { now += milliseconds; },
    failAuditWhen(fn) { failAudit=fn; }, rateLimited() { attempts=11; }};
}

test('login audit links request and verified actor without storing password, CSRF or cookie', async () => {
  const f=fixture(), r=await f.login();
  assert.equal(r.statusCode, 200);
  assert.deepEqual(f.events.map(e=>e.outcome), ['started','succeeded']);
  assert.equal(f.events[0].actor.subject, null);
  assert.equal(f.events[1].actor.subject, 'operator-id');
  for (const e of f.events) { assert.equal(e.requestId,r.body.requestId); assert.equal(e.schemaVersion,4); }
  const logged=JSON.stringify(f.events);
  for (const secret of ['old-password-123',r.body.data.csrfToken,r.headers['Set-Cookie'].split(';')[0].split('=')[1]]) {
    assert.equal(logged.includes(secret),false);
  }
});

test('a session expires at 24 hours despite recent use and delayed TTL cleanup', async () => {
  const f = fixture(), login = await f.login();
  const cookie = login.headers['Set-Cookie'].split(';')[0];
  const stored = [...f.sessions.values()][0];
  assert.equal(stored.expiresAt - stored.createdAt, 24 * 60 * 60 * 1000);
  assert.match(login.headers['Set-Cookie'], /Max-Age=86400/);
  f.advance(24 * 60 * 60 * 1000 - 1);
  assert.equal((await f.request('/auth/csrf', {}, {cookie})).statusCode, 200);
  f.advance(1);
  const expired = await f.request('/auth/csrf', {}, {cookie});
  assert.equal(expired.statusCode, 401);
  assert.equal(expired.body.error.code, 'AUTHENTICATION_REQUIRED');
  assert.equal(f.sessions.size, 1, 'deadline is enforced even while the old row still exists');
  assert.equal(f.events.at(-1).outcome, 'denied');
  const fresh = await f.login();
  assert.equal((await f.request('/auth/csrf', {}, {cookie:fresh.headers['Set-Cookie'].split(';')[0]})).statusCode, 200);
  assert.equal((await f.request('/auth/csrf', {}, {cookie})).statusCode, 401);
});

test('invalid login, origin and rate-limit failures are correlated denials', async () => {
  for (const mode of ['password','origin','rate']) {
    const f=fixture(); if(mode==='rate')f.rateLimited();
    const r=await f.request('/auth/login',{username:'operator',password:mode==='password'?'wrong':'old-password-123'},
      mode==='origin'?{origin:'https://other.example'}:{});
    assert.equal(r.statusCode,mode==='rate'?429:mode==='origin'?403:401);
    assert.equal(f.events.at(-1).outcome,'denied');
    assert.equal(f.events.at(-1).requestId,r.body.requestId);
    assert.equal(f.writes.sessions,0);
  }
});

test('unauthenticated logout and invalid-CSRF password changes are audited before mutation', async () => {
  const f=fixture(), anon=await f.request('/auth/logout');
  assert.equal(anon.statusCode,401); assert.equal(f.events.at(-1).action,'logout');
  const login=await f.login();
  const r=await f.request('/auth/password',{currentPassword:'old-password-123',newPassword:'new-password-123'},
    {cookie:login.headers['Set-Cookie'].split(';')[0]});
  assert.equal(r.statusCode,403); assert.equal(r.body.error.code,'CSRF_INVALID');
  assert.equal(f.events.at(-1).action,'password.change'); assert.equal(f.writes.users,0);
});

test('audit outage prevents session creation, and a failed outcome audit withholds the cookie', async () => {
  for (const failureCall of [1,2]) {
    const f=fixture(); f.failAuditWhen(n=>n===failureCall);
    const r=await f.login();
    assert.equal(r.statusCode,503); assert.equal(r.body.error.code,'AUDIT_UNAVAILABLE');
    assert.equal(r.headers['Set-Cookie'],undefined);
    assert.equal(r.body.data,null);
    if(failureCall===1)assert.equal(f.writes.sessions,0);
  }
});

test('CSRF issuance and logout have correlated outcomes; logout invalidates its session', async () => {
  const f=fixture(), login=await f.login(), cookie=login.headers['Set-Cookie'].split(';')[0];
  const csrf=await f.request('/auth/csrf',{}, {cookie});
  assert.equal(csrf.statusCode,200); assert.equal(f.events.at(-1).action,'csrf.issue');
  const logout=await f.request('/auth/logout',{}, {cookie,'x-csrf-token':csrf.body.data.csrfToken});
  assert.equal(logout.statusCode,200); assert.equal(f.events.at(-1).action,'logout');
  assert.equal(f.events.at(-1).requestId,logout.body.requestId);
  assert.ok(f.events.at(-1).target.idSha256);
  assert.equal((await f.request('/auth/csrf',{}, {cookie})).statusCode,401);
});

test('password change outcomes omit both passwords and invalidate existing sessions', async () => {
  const f=fixture(), login=await f.login(), cookie=login.headers['Set-Cookie'].split(';')[0];
  const headers={cookie,'x-csrf-token':login.body.data.csrfToken};
  const bad=await f.request('/auth/password',{currentPassword:'wrong-secret',newPassword:'new-password-123'},headers);
  assert.equal(bad.statusCode,401); assert.equal(f.events.at(-1).code,'PASSWORD_INCORRECT');
  const good=await f.request('/auth/password',{currentPassword:'old-password-123',newPassword:'new-password-123'},headers);
  assert.equal(good.statusCode,200); assert.equal(good.body.data.loginRequired,true);
  assert.equal(f.events.at(-1).requestId,good.body.requestId); assert.equal(f.writes.users,1);
  assert.equal(f.sessions.size,0);
  const serialized=JSON.stringify(f.events);
  for(const value of ['wrong-secret','old-password-123','new-password-123'])assert.equal(serialized.includes(value),false);
});
