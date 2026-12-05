// SPDX-License-Identifier: Apache-2.0
const test = require('node:test');
const assert = require('node:assert/strict');
const load = require('./flow-library.cjs');
test('an owned issuer tenant repairs missing status, nonce and schema endpoints including the port', async () => {
  const libraries = load(['errors', 'issuer-bootstrap']);
  const writes = [];
  const origin = 'https://issuer.example:8443';
  const current = {credentialIssuer: origin, authorizationServers: [origin], credentialEndpoint: origin + '/api/issuance/credential'};
  const bootstrap = new libraries['issuer-bootstrap'].IssuerBootstrap({tenant:'peer',publicOrigin:origin}, {
    async call(service, path, options) { if (options) writes.push(JSON.parse(JSON.stringify(options.body))); else return current; }
  });
  await assert.rejects(bootstrap.ensure(), {code:'ISSUER_INITIALIZING'});
  assert.deepEqual(writes, [{...current,nonceEndpoint:origin+'/api/nonce',statusEndpoint:origin+'/api/status',schemaEndpoint:origin+'/api/schema'}]);
});
test('an externally managed tenant configuration is verified without overwriting it', async () => {
  const libraries = load(['errors', 'issuer-bootstrap']);
  let writes = 0;
  const bootstrap = new libraries['issuer-bootstrap'].IssuerBootstrap({tenant:'peer',publicOrigin:'https://issuer.example',managedUpstreamTenant:true}, {
    async call(service,path,options) { if (options) writes++; else return {credentialIssuer:'https://other.example'}; }
  });
  await assert.rejects(bootstrap.ensure(), {code:'ISSUER_TENANT_CONFIGURATION_CONFLICT'});
  assert.equal(writes, 0);
});

test('a separately hosted UI verifies the external issuer origin without rewriting its tenant', async () => {
  const libraries = load(['errors', 'issuer-bootstrap']);
  const origin = 'https://issuer.example:8443';
  const current = {credentialIssuer:origin,authorizationServers:[origin],
    credentialEndpoint:origin+'/api/credential',nonceEndpoint:origin+'/api/nonce',
    statusEndpoint:origin+'/api/status',schemaEndpoint:origin+'/api/schema'};
  let writes = 0;
  const bootstrap = new libraries['issuer-bootstrap'].IssuerBootstrap({tenant:'external',
    publicOrigin:'https://ui.example:8444',issuerPublicOrigin:origin,
    issuerCredentialEndpoint:origin+'/api/credential',managedUpstreamTenant:true}, {
      async call(service,path,options) { if (options) writes++; else return current; }
    });
  await bootstrap.ensure();
  assert.equal(bootstrap.state,'registered');
  assert.equal(writes,0);
});

test('issuer origin configuration accepts only an explicit HTTPS origin', () => {
  const config={publicOrigin:'https://ui.example',tenant:'t',account:'a',group:'g',cryptoNamespace:'ns',
    cryptoGroup:'g',holderKey:'holder',uiAdminUsername:'admin'};
  const secrets={mongoUri:'mongodb://fixture',editorUsername:'editor',editorHash:'fixture',
    credentialSecret:'fixture',offerKey:'a'.repeat(64),uiAdminHash:'fixture'};
  const read = value => load(['config'],{platform:{fs:{readFileSync:path =>
    JSON.stringify(path==='/data/config.json'?value:secrets)}}}).config.load();
  assert.equal(read(config).publicOrigin,config.publicOrigin);
  assert.equal(read({...config,issuerPublicOrigin:'https://issuer.example:8443'}).issuerPublicOrigin,'https://issuer.example:8443');
  for (const value of ['','http://issuer.example','https://issuer.example/path',
    'https://issuer.example?x=1','https://issuer.example#fragment','https://user:pass@issuer.example',7]) {
    assert.throws(()=>read({...config,issuerPublicOrigin:value}),/Invalid issuer public origin/);
  }
});
