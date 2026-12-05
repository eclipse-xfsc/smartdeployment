// SPDX-License-Identifier: Apache-2.0
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const template = fs.readFileSync(path.join(__dirname, '../deployment/templates/routing-patch.yaml'), 'utf8');
const blocks = [...template.matchAll(/^        - >-\r?\n((?: {10}[^\r\n]*\r?\n)+)/gm)];
assert.equal(blocks.length, 1, 'Expected one guarded Verifier injection expression');
const expressions = blocks.map(block => block[1].split(/\r?\n/).map(line => line.slice(10)).join('\n').trim());
const entry = (name, value) => ({name: 'CREDENTIALVERIFICATION_' + name, value});
const storage = entry('STORAGE_URL', 'http://storage-service.ocm-wstack.svc.cluster.local:8080');
// The chart declares STORAGE_URL. Resource injection adds these other values.
const injected = [
  entry('CASSANDRA_DATACENTER', 'dc1'),
  entry('CASSANDRA_HOSTS', 'cassandra.infrastructure.svc.cluster.local'),
  entry('CASSANDRA_PORT', '9042'),
  entry('DID_RESOLVER', 'http://universal-resolver-service.infrastructure.svc.cluster.local:8080'),
  entry('SIGNER_CREDENTIAL_URL', 'http://signer.ocm-wstack.svc.cluster.local:8080/v1/credential'),
  entry('SIGNER_PRESENTATIONSIGNURL', 'http://signer.ocm-wstack.svc.cluster.local:8080/v1/presentation/proof'),
  entry('SIGNER_PRESENTATIONVERIFYURL', 'http://signer.ocm-wstack.svc.cluster.local:8080/v1/presentation/verify'),
  entry('SIGNER_SIGN_URL', 'http://signer.ocm-wstack.svc.cluster.local:8080/v1/sign'),
  entry('SIGNER_TOPIC', 'signer-topic'),
  entry('SIGNER_URL', 'http://signer.ocm-wstack.svc.cluster.local:8080'),
  entry('STORAGE_TOPIC', 'storage.service.store')
];
const deployment = env => ({spec: {template: {spec: {containers: [
  {name: 'credential-verification-service', env}
]}}}});
const desired = deployment([entry('SERVERMODE', 'production'), storage, entry('LOG_LEVEL', 'info')]);
// Match the operator's ordering: preserve other chart entries and append providers.
const live = deployment([entry('SERVERMODE', 'production'), entry('LOG_LEVEL', 'info'), ...injected, storage]);
function normalize(document) {
  return JSON.parse(execFileSync('jq', ['-c', expressions.map(expression => `del(${expression})`).join(' | ')], {
    input: JSON.stringify(document), encoding: 'utf8'
  }));
}
test('equivalent chart and injected environments compare equally despite Storage URL ordering', () => {
  const fields = document => document.spec.template.spec.containers[0].env.toSorted((a, b) => a.name.localeCompare(b.name));
  assert.deepEqual(fields(normalize(live)), fields(normalize(desired)));
  assert.deepEqual(normalize(desired), desired);
});
test('a different configured Storage URL still produces a diff', () => {
  const changed = structuredClone(live);
  changed.spec.template.spec.containers[0].env.find(e => e.name === storage.name).value = 'http://different-storage:8080';
  assert.notDeepEqual(normalize(changed), normalize(desired));
  assert.equal(normalize(changed).spec.template.spec.containers[0].env.find(e => e.name === storage.name).value, 'http://different-storage:8080');
});
test('changed, missing, duplicated and valueFrom injected entries remain visible', () => {
  const base = live.spec.template.spec.containers[0].env;
  for (const env of [
    base.map(e => e.name.endsWith('CASSANDRA_PORT') ? {...e, value: '9999'} : e),
    base.filter(e => !e.name.endsWith('CASSANDRA_PORT')),
    [...base, injected[2]],
    base.map(e => e.name.endsWith('CASSANDRA_PORT') ? {name: e.name, valueFrom: {fieldRef: {fieldPath: 'metadata.name'}}} : e)
  ]) {
    const changed = deployment(env);
    assert.deepEqual(normalize(changed), changed);
    assert.notDeepEqual(normalize(changed), normalize(desired));
  }
});
test('missing, duplicated or valueFrom chart-owned Storage URL is not hidden', () => {
  const base = live.spec.template.spec.containers[0].env;
  for (const env of [
    base.filter(e => e.name !== storage.name),
    [...base, storage],
    base.map(e => e.name === storage.name ? {name: e.name, valueFrom: {fieldRef: {fieldPath: 'metadata.name'}}} : e)
  ]) {
    assert.notDeepEqual(normalize(deployment(env)), normalize(desired));
  }
});
