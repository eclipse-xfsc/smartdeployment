// SPDX-License-Identifier: Apache-2.0
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {logMetadata, fullLog} = require('../lib/deployment-log');

test('diagnostic metadata does not retain resource bodies, argv or free-form errors', () => {
  const secret = 'canary-password-DO-NOT-LOG';
  const result = logMetadata({type: 'command-end', command: 'kubectl', exitCode: 1,
    message: secret, argv: ['--token', secret], data: {password: secret},
    diagnostic: secret, result: {status: 'failed', message: secret}});
  assert.deepEqual(result, {type: 'command-end', command: 'kubectl', exitCode: 1,
    result: {status: 'failed'}});
});

test('reconstructing an interrupted legacy run excludes raw Secret output and binary logs', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'esb-log-test-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const secret = 'canary-secret-never-in-export';
  const command = path.join(root, 'command.test');
  await fs.mkdir(command);
  for (const name of ['script.stderr', 'script.stdout']) await fs.writeFile(path.join(root, name), secret);
  await fs.writeFile(path.join(command, 'stdout'), JSON.stringify({kind: 'Secret', data: {token: Buffer.from(secret).toString('base64')}}));
  await fs.writeFile(path.join(command, 'stderr'), Buffer.from([0, ...Buffer.from(secret)]));
  await fs.writeFile(path.join(command, 'command.txt'), `kubectl --token=${secret}`);
  await fs.writeFile(path.join(command, 'start.json'), JSON.stringify({command: 'kubectl', phase: 'preflight'}));
  await fs.writeFile(path.join(command, 'end.json'), JSON.stringify({exitCode: 1, diagnostic: 'access was denied', stderrBytes: 27}));
  await fs.writeFile(path.join(root, 'progress.jsonl'), JSON.stringify({type: 'phase', phase: 'preflight', message: secret}) + '\n{partial');
  const result = await fullLog(root, {action: 'deploy', result: {status: 'failed', message: secret}});
  assert.match(result.payload, /access was denied/);
  assert.match(result.payload, /Incomplete metadata omitted/);
  assert.doesNotMatch(result.payload, /canary|--token|"data"|"message"/);
  assert.ok(!result.payload.includes(Buffer.from(secret).toString('base64')));
  assert.equal(await fs.readFile(result.filename, 'utf8'), result.payload);
});
