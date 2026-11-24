const test = require('node:test');
const assert = require('node:assert/strict');
const { smokeConfiguration } = require('../apps/desktop/test-desktop.cjs');

test('desktop smoke uses a unique identifier and nonpersistent windows without mutating production config', () => {
  const config = { identifier: 'com.memokeep.test', app: { windows: [{ label: 'main', url: 'web/index.html', width: 900 }] } };
  const before = structuredClone(config), first = smokeConfiguration(config), second = smokeConfiguration(config);
  assert.ok(first.identifier.startsWith(config.identifier + '.smoke-'));
  assert.notEqual(first.identifier, second.identifier);
  assert.deepEqual(first.app.windows, [{ label: 'main', url: 'web/index.html', width: 900, incognito: true }]);
  assert.deepEqual(config, before);
});

test('desktop smoke preserves explicit build, security and window overrides while isolating every window', () => {
  const config = { identifier: 'com.memokeep.test', app: { windows: [] } };
  const overrides = { identifier: 'com.custom.app', build: { frontendDist: '/tmp/synthetic-frontend' },
    app: { security: { capabilities: ['test-main'] }, windows: [{ label: 'main' }, { label: 'secondary', incognito: false }] } };
  const before = structuredClone(overrides), result = smokeConfiguration(config, overrides);
  assert.deepEqual(result.build, overrides.build);
  assert.deepEqual(result.app.security, overrides.app.security);
  assert.deepEqual(result.app.windows, [{ label: 'main', incognito: true }, { label: 'secondary', incognito: true }]);
  assert.notEqual(result.identifier, overrides.identifier);
  assert.deepEqual(overrides, before);
});
