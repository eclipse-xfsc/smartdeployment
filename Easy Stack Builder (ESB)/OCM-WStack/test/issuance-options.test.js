// SPDX-License-Identifier: Apache-2.0
const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const load = require('./flow-library.cjs');
const libs = load(['errors', 'credentials', 'events', 'registry'], {platform:{events:{EventEmitter}}});
const valid = () => ({credentialConfigurationId:'MembershipCredential', claims:{name:'Example'},
  targetDid:'did:web:example.org', validFrom:new Date(Date.now()-60000).toISOString(),
  validUntil:new Date(Date.now()+3600000).toISOString()});

test('all four native business types require target and validity', () => {
  for (const id of ['ComplianceCredential','MembershipCredential','ParticipantCredential','ServiceOfferingCredential']) {
    const body = {...valid(), credentialConfigurationId:id};
    assert.equal(libs.credentials.issuanceOptions(body).targetDid, body.targetDid);
    delete body.targetDid;
    assert.throws(() => libs.credentials.issuanceOptions(body), {code:'INVALID_TARGET_DID'});
  }
  assert.equal(libs.credentials.issuanceOptions({credentialConfigurationId:'DeveloperCredential'}), null);
});

test('malformed targets and dates are rejected before metadata or native calls', async () => {
  const registry = Object.create(libs.registry.Registry.prototype);
  let calls=0;
  registry.list = async () => { calls++; throw Error('Must not look up metadata'); };
  const cases = [
    {targetDid:'https://example.org'}, {targetDid:'did:web:'}, {targetDid:'did:web:example.org#key'},
    {validFrom:'2026-02-30T10:00:00Z'}, {validFrom:'not a date'},
    {validUntil:'2026-01-01T10:00:00Z'}, {validUntil:'2027-13-01T10:00:00Z'},
    {claims:{id:'did:web:other.example'}}, {claims:{_ocmIssuance:{}}}
  ];
  for (const patch of cases) await assert.rejects(registry.issue({}, {...valid(),...patch}, 'request'),
    e => ['INVALID_TARGET_DID','INVALID_VALIDITY_PERIOD','TARGET_DID_MISMATCH','VALIDATION_ERROR'].includes(e.code));
  assert.equal(calls,0);
});

test('NATS preserves options and claims in a separate reserved field', async () => {
  const events = new libs.events.Events({credentialTypes:[{id:'MembershipCredential',identifier:'MembershipCredential',
    subject:'issuer.fixture',fields:{},issuanceOptionsSupported:true}]});
  events.connected=true;
  const body=valid(); let sent;
  events.nc={request:async(subject, payload)=>{
    assert.equal(subject,'issuer.fixture'); sent=JSON.parse(payload).data;
    return {data:Buffer.from(JSON.stringify({request_id:'request',tenant_id:'tenant',group_id:'group',offer:{id:'fixture'}}))};
  }};
  const result=await events.issue({tenant:'tenant',group:'group'},body,'request');
  assert.equal(result.state,'succeeded');
  assert.equal(sent.identifier,'MembershipCredential');
  assert.deepEqual(sent.payload,{...body.claims,_ocmIssuance:{targetDid:body.targetDid,validFrom:body.validFrom,validUntil:body.validUntil}});
  assert.equal(body.claims._ocmIssuance,undefined);
});

test('unsupported issuer cannot silently discard validity options', async () => {
  const events=new libs.events.Events({credentialTypes:[{id:'MembershipCredential',fields:{}}]});
  await assert.rejects(events.issue({tenant:'tenant',group:'group'},valid(),'request'),{code:'ISSUANCE_OPTIONS_UNSUPPORTED'});
});
