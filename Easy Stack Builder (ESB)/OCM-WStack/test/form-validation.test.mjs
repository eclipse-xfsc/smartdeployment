// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {invalidField, validateValidity} from '../charts-runtime/files/ui/form-validation.mjs';

test('invalid input preserves a localized code and the control to announce', () => {
  const error=invalidField('INVALID_TARGET_DID','f-targetDid');
  assert.ok(error instanceof Error);
  assert.equal(error.message,'INVALID_TARGET_DID');
  assert.deepEqual(error.fields,['f-targetDid']);
});
test('missing start directs focus to start, not the submit button', () => {
  assert.throws(()=>validateValidity(NaN,300,'start','end',100),e=>e.fields[0]==='start'&&e.message==='INVALID_VALIDITY_PERIOD');
});
test('missing or non-finite expiry directs focus to expiry', () => {
  for(const end of [NaN,Infinity,-Infinity])
    assert.throws(()=>validateValidity(100,end,'start','end',100),e=>e.fields[0]==='end');
});
test('inverted, zero-length and expired windows are rejected before dispatch', () => {
  for(const [from,until,now] of [[200,199,100],[200,200,100],[100,200,200],[100,150,200]])
    assert.throws(()=>validateValidity(from,until,'start','end',now),e=>e.fields[0]==='end');
});
test('both current and future validity windows remain supported', () => {
  assert.doesNotThrow(()=>validateValidity(90,200,'start','end',100));
  assert.doesNotThrow(()=>validateValidity(150,200,'start','end',100));
});
