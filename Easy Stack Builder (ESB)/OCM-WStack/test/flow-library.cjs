// SPDX-License-Identifier: Apache-2.0
// Run the actual Function-node source so regression tests cannot diverge from
// the code shipped in the Helm chart. Native transports are supplied by tests.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const nodes = JSON.parse(fs.readFileSync(path.join(__dirname, '../charts-runtime/files/flows.json'), 'utf8'));
module.exports = function load(names, {libraries = {}, globals = {}, platform = {}} = {}) {
  const context = {Buffer, Date, URL, URLSearchParams, ...globals,
    msg: {}, env: {get: () => undefined}, global: {get: key => key === 'ocmLibraries' ? libraries : {
      URL, URLSearchParams, crypto, timers: {setTimeout, clearTimeout, setInterval, clearInterval}, ...platform
    }}};
  for (const name of names) {
    const node = nodes.find(n => n.func?.startsWith(`// ${name}:`));
    if (!node) throw Error(`Missing Function node: ${name}`);
    vm.runInNewContext(`(function () {\n${node.func}\n})()`, context, {filename: name, timeout: 1000});
  }
  return libraries;
};
