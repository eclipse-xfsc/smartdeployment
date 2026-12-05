// SPDX-License-Identifier: Apache-2.0
const test=require('node:test'), assert=require('node:assert/strict');
const load=require('./flow-library.cjs');
const {provenance:p}=load(['errors','credentials','provenance']);
const vc=(id,type,extra={})=>({'@context':['https://www.w3.org/2018/credentials/v1'],id,
  type:['VerifiableCredential',type],issuer:'did:web:issuer.example',issuanceDate:'2026-12-01T10:00:00Z',
  credentialSubject:{id:'did:web:holder.example',...extra}});

test('membership includes only its explicit compliance reference, not a shared issuer',()=>{
  const records={membership:vc('urn:member','MembershipCredential',{evidence:{id:'urn:compliance'}}),
    compliance:vc('urn:compliance','ComplianceCredential'), unrelated:vc('urn:other','ParticipantCredential')};
  const g=p.graph(records,'membership');
  assert.deepEqual(Array.from(g.nodes.filter(n=>n.kind==='credential'),n=>n.credentialId).sort(),['compliance','membership']);
  assert.equal(g.edges.filter(e=>e.role==='supports').length,1);
  p.joinConnections(g,[{did:'did:web:holder.example',label:'Peer',status:'active'}]);
  assert.equal(g.nodes.find(n=>n.did==='did:web:holder.example').connection.url,'/orce/#relationship=did%3Aweb%3Aholder.example');
});

test('DID resolution requires matching native document ID and preserves failures',async()=>{
  const g=p.graph({one:vc('urn:one','MembershipCredential')},'one');
  await p.resolveIdentities(g,async did=>({didDocument:{id:did.includes('issuer')?did:'did:web:wrong.example'}}));
  assert.equal(g.nodes.find(n=>n.did==='did:web:issuer.example').resolution,'resolved');
  assert.equal(g.nodes.find(n=>n.did==='did:web:holder.example').resolution,'unavailable');
  assert.equal(g.verified,false,'Resolution is not credential verification');
  await p.resolveIdentities(g,async did=>({id:did}));
  assert.ok(g.nodes.filter(n=>n.did).every(n=>n.resolution==='resolved'), 'native application/json returns a DID document directly');
});

test('verifier nodes represent recorded local actors without inventing their DIDs',()=>{
  const g=p.graph({one:vc('urn:one','MembershipCredential')},'one');
  p.joinVerifications(g,[{verifier:'operator',verifierName:'Operator',credentialId:'one',overall:'valid',timestamp:'2026-12-04T10:00:00Z',service:'XFSC Signer'}]);
  const node=g.nodes.find(n=>n.role==='verifier');
  assert.equal(node.identityType,'local-user'); assert.equal(node.did,undefined);
  const edge=g.edges.find(e=>e.role==='verifier');
  assert.equal(edge.from,'identity:did:web:holder.example'); assert.equal(edge.verified,true);
});
