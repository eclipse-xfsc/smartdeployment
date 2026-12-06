// SPDX-License-Identifier: Apache-2.0
// Dedicated LOCAL rehearsal container. Bind Docker to 127.0.0.1 only.
module.exports = {
  uiPort: 1880,
  flowFile: 'flows.json',
  httpAdminRoot: '/ocm-deployer',
  httpNodeRoot: '/api',
  functionGlobalContext: {},
  // Only serve the pinned ORCE image's static assets; /data contains credentials.
  httpStatic: [{
    path: '/opt/maestro/MBE/.node-red/dynamicsrc',
    root: '/ocm-deployer/dynamicsrc/'
  }],
  editorTheme: {
    projects: { enabled: false },
    page: {
      title: 'XFSC ORCE — ESB deployer',
      css: ['/opt/maestro/MBE/.node-red/guided-style.css', '/opt/maestro/MBE/.node-red/guided-style-dark.css'],
      scripts: '/opt/maestro/MBE/.node-red/guided-script.js'
    }
  }
};
