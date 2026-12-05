// SPDX-License-Identifier: Apache-2.0
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

// Logging is an allow-list, not a best-effort password regex. Arbitrary output,
// argv, error messages, resource documents and binary/base64 data are excluded.
const STRING_KEYS = new Set(['type', 'id', 'action', 'phase', 'command', 'status',
  'code', 'state', 'signal', 'source', 'startedAt', 'finishedAt', 'timestamp',
  'startedEpoch', 'diagnostic']);
const NUMBER_KEYS = new Set(['exitCode', 'elapsedSeconds', 'timeoutSeconds', 'line',
  'stdoutBytes', 'stderrBytes', 'attempt', 'revision']);
const DIAGNOSTICS = new Set(['', 'authentication failed', 'access was denied',
  'certificate verification failed', 'another Helm operation is pending',
  'request timed out', 'the resource changed during the operation',
  'the requested resource was not found', 'connection interrupted',
  'DNS lookup failed', 'command returned an error']);

function logMetadata(value) {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [key, item] of Object.entries(value)) {
    if (NUMBER_KEYS.has(key) && typeof item === 'number' && Number.isFinite(item)) out[key] = item;
    if (STRING_KEYS.has(key) && typeof item === 'string' && item.length <= 160) {
      if (key === 'diagnostic') { if (DIAGNOSTICS.has(item)) out[key] = item; }
      else if (/^[A-Za-z0-9_.:+ -]*$/.test(item)) out[key] = item;
    }
  }
  if (value.result) out.result = logMetadata(value.result);
  if (Array.isArray(value.activeCommands)) out.activeCommands = value.activeCommands.map(logMetadata);
  return out;
}

async function fullLog(directory, summary) {
  const lines = ['OCM W-Stack deployment metadata log',
    'Raw command output and arguments are intentionally not retained.',
    JSON.stringify(logMetadata(summary), null, 2)];
  async function addJson(label, file, jsonLines = false) {
    let text;
    try { text = await fs.readFile(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
    for (const line of (jsonLines ? text.split('\n') : [text])) {
      if (!line.trim()) continue;
      try { lines.push(label, JSON.stringify(logMetadata(JSON.parse(line)))); }
      catch { lines.push(label, '[Incomplete metadata omitted]'); }
    }
  }
  await addJson('Progress', path.join(directory, 'progress.jsonl'), true);
  await addJson('Process exit', path.join(directory, 'process.json'));
  for (const name of (await fs.readdir(directory)).sort()) {
    if (name.startsWith('shell-error.')) await addJson('Shell error', path.join(directory, name));
    if (!name.startsWith('command.')) continue;
    await addJson(`${name}: start`, path.join(directory, name, 'start.json'));
    await addJson(`${name}: end`, path.join(directory, name, 'end.json'));
  }
  const filename = path.join(directory, 'deployment.log');
  const payload = lines.join('\n') + '\n';
  await fs.writeFile(filename, payload, {mode: 0o600});
  return {filename, payload};
}

module.exports = {logMetadata, fullLog};
