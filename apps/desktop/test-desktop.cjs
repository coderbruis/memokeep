const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { run, buildBackupTool, buildDesktop } = require('./desktop-build.cjs');

function smokeConfiguration(config, overrides = {}) {
  return { ...overrides, identifier: `${config.identifier}.smoke-${randomUUID()}`,
    app: { ...overrides.app, windows: (overrides.app?.windows || config.app.windows).map(window => ({ ...window, incognito: true })) } };
}

function testDesktop() {
  if (process.platform !== 'darwin') throw new Error('Tauri 桌面 WebView 自测需要 macOS');
  const config = JSON.parse(fs.readFileSync(path.resolve('src-tauri/tauri.conf.json'), 'utf8'));
  const previousConfig = process.env.TAURI_CONFIG;
  try {
    process.env.TAURI_CONFIG = JSON.stringify(smokeConfiguration(config, previousConfig ? JSON.parse(previousConfig) : {}));
    run('npm', ['run', 'build', '--', '--smoke-test']);
    const backup = buildBackupTool();
    const app = buildDesktop(['smoke-test']);
    run(process.execPath, [path.join(__dirname, 'check-webview.cjs'), app, backup]);
  } finally {
    if (previousConfig === undefined) delete process.env.TAURI_CONFIG;
    else process.env.TAURI_CONFIG = previousConfig;
    run('npm', ['run', 'build']);
    buildDesktop();
  }
}

if (require.main === module) {
  try { testDesktop(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { smokeConfiguration, testDesktop };
