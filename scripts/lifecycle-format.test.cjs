const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { recordFixture } = require('./fixtures/record-save.cjs');
const { createSaveCoordinator } = require('../web/persistence/save-coordinator.js');
const patches = require('../web/state-merge.js');

function normalizer(now = () => 100000) {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/shell/lifecycle.js'), 'utf8'), context);
  return context.MemoKeepShell.createLifecycle({
    state: {}, actions: {},
    config: { defaults: { streak: {}, settings: {} }, now, uid: () => 'new', NOTE_VERSION_LIMIT: 5 },
    env: { structuredClone, normalizeCardWorkspace: () => ({}), normalizeNoteTags: value => value || [], normalizeNoteTagIds: value => value || [] },
  }).normalize;
}

test('an older card without dueAt adopts a concurrent rating instead of saving its generated default', async () => {
  let now = 100;
  const normalize = normalizer(() => now);
  const h = recordFixture({ count: 1 });
  h.remote().cards.push({ id: 'legacy', question: 'Q', answer: 'A' });
  h.state.baseline = structuredClone(h.remote());
  h.state.data = normalize(structuredClone(h.remote()));
  assert.equal(h.state.data.cards[0].dueAt, 100);
  now = 200;
  Object.assign(h.remote().cards[0], { dueAt: 500, reviewCount: 1 });
  h.state.token = null;
  const saving = createSaveCoordinator({ state: h.state, storage: h.storage, normalize, patches, onError() {} });
  await saving.transactNote(data => { data.documents.push({ id: 'local', title: 'added' }); });
  assert.equal(h.state.data.cards[0].dueAt, 500);
  await saving.transact(data => { data.settings.voice = 'test'; });
  assert.equal(h.remote().cards[0].dueAt, 500);
  assert.equal(h.remote().cards[0].reviewCount, 1);
});

test('a full note response and a subsequent title edit retain inline tags in version history', async () => {
  const h = recordFixture({ count: 1, enabled: false }), normalize = normalizer();
  const saving = createSaveCoordinator({ state: h.state, storage: h.storage, normalize, patches, onError() {} });
  h.state.data = normalize(h.state.data);
  h.state.token = null;
  const inlineTagRows = [{ itemId: 'item', tags: ['tag'] }];
  await saving.transactNote(data => {
    data.documents[0].metadata.versions.push({ savedAt: '2026-11-19T12:00:00Z', title: 'old', inlineTagRows });
  });
  assert.deepEqual(h.state.data.documents[0].metadata.versions[0].inlineTagRows, inlineTagRows);
  await saving.transactNote(data => { data.documents[0].title = 'new title'; });
  assert.deepEqual(h.remote().documents[0].metadata.versions[0].inlineTagRows, inlineTagRows);
});

test('lifecycle preserves opaque card extensions, structured reminders and precise short focus facts', () => {
  const normalize = normalizer();
  const input = { cards: [{ id: 'card', dueAt: 1000, extensions: { provider: { opaqueVersion: 'v' } }, criteria: { format: 'unknown' } }], memos: [{ id: 'memo', title: 'memo', reminder: { kind: 'calendar', timeZone: 'Asia/Shanghai', anchorAt: '2026-11-17T09:00:00Z', repeat: 'daily' } }], focusSessions: [{ id: 'mobile', endedAt: '2026-11-17T12:00:00Z', activeDurationMs: 120000, activeIntervals: [], outcome: 'stopped' }, { id: 'short', endedAt: '2026-11-17T12:00:00Z', activeDurationMs: 10000, outcome: 'skipped' }] };
  const output = normalize(input);
  assert.equal(JSON.stringify(output.cards[0].extensions), JSON.stringify(input.cards[0].extensions)); assert.equal(JSON.stringify(output.cards[0].criteria), JSON.stringify(input.cards[0].criteria));
  assert.equal(JSON.stringify(output.memos[0].reminder), JSON.stringify(input.memos[0].reminder)); assert.equal(output.focusSessions.length, 2); assert.equal(output.focusSessions[0].activeDurationMs, 120000);
});
