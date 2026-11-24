const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/shell/lifecycle.js'), 'utf8'), context);

async function loadTrash({ cards = [], items = [], trash = [] }) {
  const data = { version: 2, cardOrganizationVersion: 1, cards, items, trash, knowledgeBases: [] };
  const nodes = new Map();
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector, { classList: { add() {}, remove() {} }, setAttribute() {} });
    return nodes.get(selector);
  };
  let removed;
  const state = { persistence: {}, knowledge: {} };
  const lifecycle = context.MemoKeepShell.createLifecycle({ state, config: { $ }, actions: {
    normalize: value => value,
    removeTrashedInlineRows: entries => { removed = entries; },
    renderHome() {}, renderSidebarKnowledgeTree() {}, scheduleReminder() {}, scheduleMemoReminders() {}
  }, env: {
    // Preserve instrumentation getters while exercising the real load flow.
    structuredClone: value => value,
    requestAnimationFrame: callback => callback(), setTimeout: callback => callback(),
    application: { persistence: { storage: { read: async () => data } }, views: { cardEditor: { fillLibrarySelects() {} } } },
    renderCardWorkspace() {}
  } });
  await lifecycle.load();
  assert.equal(state.persistence.applicationDataReady, true, 'The full startup flow must finish');
  return Array.from(removed, entry => entry.id);
}

test('startup repairs only orphaned inline-card trash and preserves strict ID matching', async () => {
  const input = {
    cards: [{ knowledgeItemId: 'live' }, { knowledgeItemId: null }],
    items: [
      { id: 'live', itemType: 'inline-card' }, { id: 'orphan', itemType: 'inline-card' },
      { id: 'normal', itemType: 'note' }, { itemType: 'inline-card' },
      { id: null, itemType: 'inline-card' }, { id: NaN, itemType: 'inline-card' }
    ],
    trash: [
      { id: 'live', type: 'card', card: { knowledgeItemId: 'live' } },
      { id: 'orphan', type: 'card', card: { knowledgeItemId: 'orphan' } },
      { id: 'normal', type: 'card', card: { knowledgeItemId: 'normal' } },
      { id: 'saved-source', type: 'card', inlineSource: {}, card: { knowledgeItemId: 'orphan' } },
      { id: 'other-kind', type: 'note', card: { knowledgeItemId: 'orphan' } },
      { id: 'missing-card', type: 'card' }, { id: 'undefined-id', type: 'card', card: {} },
      { id: 'null-id', type: 'card', card: { knowledgeItemId: null } },
      { id: 'nan-id', type: 'card', card: { knowledgeItemId: NaN } }
    ]
  };
  assert.deepEqual(await loadTrash(input), ['orphan', 'missing-card', 'undefined-id']);
  input.cards.push({});
  assert.deepEqual(await loadTrash(input), ['orphan']);
});

test('startup scans card/item IDs once for thousands of legacy deletions', async t => {
  const size = 1000;
  let reads = 0;
  const input = {
    cards: Array.from({ length: size }, (_, i) => ({ get knowledgeItemId() { reads++; return `live-${i}`; } })),
    items: Array.from({ length: size }, (_, i) => ({ get id() { reads++; return `deleted-${i}`; }, itemType: 'inline-card' })),
    trash: Array.from({ length: size }, (_, i) => ({ id: `trash-${i}`, type: 'card', card: { knowledgeItemId: `deleted-${i}` } }))
  };
  const legacy = input.trash.filter(entry => entry.type === 'card' && !entry.inlineSource
    && !input.cards.some(card => card.knowledgeItemId === entry.card?.knowledgeItemId)
    && input.items.some(item => item.id === entry.card?.knowledgeItemId && item.itemType === 'inline-card'));
  const legacyReads = reads;
  reads = 0;
  assert.deepEqual(await loadTrash(input), legacy.map(entry => entry.id));
  assert.equal(reads, size * 2);
  assert.equal(legacyReads, size * size + size * (size + 1) / 2);
  t.diagnostic(`Legacy ID reads: ${legacyReads}; indexed startup ID reads: ${reads}`);
});

test('startup skips card/item scans when no legacy card deletions need repair', async () => {
  const fail = () => { throw new Error('Unnecessary card/item scan'); };
  assert.deepEqual(await loadTrash({ cards: [{ get knowledgeItemId() { return fail(); } }], items: [{ get itemType() { return fail(); } }], trash: [{ type: 'card', inlineSource: {} }, { type: 'note' }] }), []);
});
