// SPDX-License-Identifier: Apache-2.0
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Render the shipped view with inert VNodes; no copied presentation logic.
const source = fs.readFileSync(path.join(__dirname, '../charts-runtime/files/ui/index.js'), 'utf8');
const component = source.slice(source.indexOf('const ReceiveCredentialsView ='), source.indexOf('// CredentialsView'));
const h = (tag, props, children) => ({tag, children: children === undefined ? props : children});
function render(result, states = []) {
  const context = {h};
  vm.runInNewContext(component + '\nthis.view = ReceiveCredentialsView;', context);
  const controller = {
    s: {result, offer: '', items: states.map((state, index) => ({requestId:'offer-' + index, state}))},
    t: key => key, can: () => false, ocmPath: value => value,
    area: () => null, input: () => null, select: () => null, button: () => null,
    lifecycleResults: () => null, table: (_headers, rows) => rows,
    pill: state => ({tag: 'pill', children: state})
  };
  const tree = context.view.setup({controller})();
  function texts(node) {
    if (node == null) return [];
    if (Array.isArray(node)) return node.flatMap(texts);
    if (typeof node === 'object') return texts(node.children);
    return [String(node)];
  }
  return texts(tree);
}
test('import receipt distinguishes the offer reference from the current durable operation', () => {
  const text = render({upstreamRequestId:'native-offer',requestId:'import-operation'});
  assert.ok(text.includes('offerId: native-offer'));
  assert.ok(text.includes('operationId: import-operation'));
  assert.ok(!text.includes('requestId: native-offer'));
});
test('acceptance keeps the offer reference but displays the acceptance operation', () => {
  const text = render({upstreamRequestId:'native-offer',requestId:'accept-operation',accepted:true,storageConfirmation:'confirmed'});
  assert.ok(text.includes('offerId: native-offer'));
  assert.ok(text.includes('operationId: accept-operation'));
  assert.ok(text.includes('acceptedStored'));
  assert.ok(!text.some(value => value.includes('import-operation')));
});
test('raw credential import has an operation receipt without inventing an offer reference', () => {
  const text = render({requestId:'file-import-operation',credentialId:'credential'});
  assert.ok(text.includes('operationId: file-import-operation'));
  assert.ok(!text.some(value => value.startsWith('offerId:')));
});
test('pending offers never claim credential receipt and terminal states have their own labels', () => {
  const text = render(null, ['received','accepted','rejected','unknown']);
  for (const label of ['offerReady','offerAccepted','offerRejected','unknown']) assert.ok(text.includes(label));
  assert.ok(!text.includes('received'));
});
