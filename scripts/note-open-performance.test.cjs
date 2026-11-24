const test = require('node:test');
const assert = require('node:assert/strict');
const { notebooks, cardMarks } = require('./fixtures/note-open.cjs');

function previousReconcile() {
  // A behavioral oracle for the previous first-unconsumed-line algorithm.
  return (rows, content, uid) => {
    const lines = content.split('\n'), used = new Set();
    const next = lines.map(raw => {
      const index = rows.findIndex((row, i) => !used.has(i) && row.raw === raw);
      if (index < 0) return null;
      used.add(index); return { ...rows[index], tags: [...rows[index].tags] };
    });
    const remaining = rows.filter((_, i) => !used.has(i));
    const missing = next.map((row, i) => row ? -1 : i).filter(i => i >= 0);
    missing.forEach((i, offset) => {
      const previous = remaining.length === missing.length ? remaining[offset] : null;
      next[i] = { raw: lines[i], itemId: previous?.itemId || uid(), tags: [...(previous?.tags || [])] };
    });
    return next;
  };
}

test('inline-row reconciliation preserves duplicate matching and edit/insert/delete fallback behavior', () => {
  const rows = [
    { raw: '重复行', itemId: 'first', tags: ['一'] }, { raw: '其他行', itemId: 'middle', tags: ['二'] },
    { raw: '重复行', itemId: 'second', tags: ['三'] }, { raw: '', itemId: 'empty', tags: [] }
  ];
  const original = structuredClone(rows), legacy = previousReconcile();
  for (const content of [
    '重复行\n其他行\n重复行\n', '重复行\n重复行\n其他行\n',
    '插入行\n重复行\n其他行\n重复行\n', '重复行\n重复行\n',
    '改写行\n其他行\n重复行\n', '改写行\n另一个改写行\n重复行\n', '', '完全新内容',
  ]) {
    let expectedId = 0, actualId = 0;
    const expected = legacy(rows, content, () => `new-${++expectedId}`);
    const actual = notebooks({}, { uid: () => `new-${++actualId}` }).reconcileInlineTagRows(rows, content);
    assert.deepEqual(structuredClone(actual), expected, content);
    assert.equal(actualId, expectedId);
    actual[0].tags.push('临时标签');
    assert.deepEqual(rows, original, 'reconciliation must not mutate prior rows or their tags');
  }
});

test('5000 unchanged inline rows require linear matching work and preserve every row identity', t => {
  const size = 5000;
  let visits = 0;
  const rows = new Proxy(Array.from({ length: size }, (_, i) => ({ raw: `正文 ${i}`, itemId: `row-${i}`, tags: [] })), {
    get(target, key, receiver) {
      if (typeof key === 'string' && key[0] >= '0' && key[0] <= '9') visits++;
      return Reflect.get(target, key, receiver);
    }
  });
  const content = Array.from({ length: size }, (_, i) => `正文 ${i}`).join('\n');
  const legacy = previousReconcile()(rows, content, () => { throw Error('unchanged rows must not allocate IDs'); });
  const beforeVisits = visits; visits = 0;
  const result = notebooks({}, { uid: () => { throw Error('unchanged rows must not allocate IDs'); } }).reconcileInlineTagRows(rows, content);
  assert.deepEqual(structuredClone(result), legacy);
  assert.ok(visits <= size * 5, `expected linear row visits, got ${visits}`);
  assert.ok(beforeVisits >= size * (size + 1) / 2, 'the previous repeated search must visit a quadratic number of array slots');
  t.diagnostic(`Legacy row visits: ${beforeVisits}; queued row visits: ${visits}`);
});

test('inline row indexes retain first matching items/cards, metadata fallback and ID generation', () => {
  let generated = 0;
  const note = { id: 'note', content: '一 -> 一\n二 -> 二\n普通段落\n空ID -> 答案\n第五行\n第六行', metadata: { inlineTagRows: [
    { itemId: 'saved-1', tags: ['旧标签'] }, { itemId: 'saved-2', tags: ['第二行旧标签'] }, { itemId: 'saved-3', tags: ['保留'] },
    { itemId: 'saved-4' }, { itemId: 'saved-5', tags: ['NaN回退'] }
  ] } };
  const data = { items: [
    { id: 'wrong-note', documentId: 'other', itemType: 'inline-card', sourceLocation: { line: 1 } },
    { id: 'first', documentId: 'note', itemType: 'inline-card', sourceLocation: { line: 1 } },
    { id: 'duplicate', documentId: 'note', itemType: 'inline-card', sourceLocation: { line: 1 } },
    { id: 'wrong-kind', documentId: 'note', itemType: 'selection-card', sourceLocation: { line: 2 } },
    { id: 'string-line', documentId: 'note', itemType: 'inline-card', sourceLocation: { line: '2' } },
    { id: '', documentId: 'note', itemType: 'inline-card', sourceLocation: { line: 4 } },
    { id: NaN, documentId: 'note', itemType: 'inline-card', sourceLocation: { line: 5 } }
  ], cards: [{ knowledgeItemId: 'first', tags: ['第一条'] }, { knowledgeItemId: 'first', tags: ['后续重复'] },
    { knowledgeItemId: '', tags: ['空ID标签'] }, { knowledgeItemId: NaN, tags: ['不可严格匹配'] }] };
  const api = notebooks(data, { uid: () => `generated-${++generated}` });
  const rows = structuredClone(api.initialInlineTagRows(note));
  assert.deepEqual(rows.map(row => row.itemId), ['first', 'saved-2', 'saved-3', 'saved-4', 'saved-5', 'generated-1']);
  assert.deepEqual(rows.map(row => row.tags), [['第一条'], ['第二行旧标签'], ['保留'], ['空ID标签'], ['NaN回退'], []]);
  assert.equal(generated, 1);
  rows[0].tags.push('临时编辑');
  assert.deepEqual(data.cards[0].tags, ['第一条']);
  data.items[1] = { ...data.items[1], id: 'replacement' };
  data.cards.unshift({ knowledgeItemId: 'replacement', tags: ['替换后'] });
  assert.equal(api.initialInlineTagRows(note)[0].tags[0], '替换后');
});

test('rich-note initialization scans items once and skips card scans when no inline items belong to it', () => {
  let reads = 0;
  const items = Array.from({ length: 2000 }, (_, i) => ({ get documentId() { reads++; return `other-${i}`; } }));
  const api = notebooks({ items, get cards() { throw Error('unrelated cards must not be scanned'); } });
  const rows = api.initialInlineTagRows({ id: 'rich', content: '正文段落\n'.repeat(200), metadata: { editorMode: 'note' } });
  assert.equal(rows.length, 201);
  assert.equal(reads, 2000);
});

test('card marks build one fresh source index per computation without changing current editor text', () => {
  const data = { items: [{ id: 'item', documentId: 'other' }], cards: [{ id: 'card', knowledgeItemId: 'item', answer: '合成正文中可以被引用的一段话。' }] };
  const h = cardMarks(data);
  h.flush(); assert.equal(h.saved.length, 0); assert.equal(h.sourceIndexesBuilt, 1);
  data.items[0] = { id: 'item', documentId: 'target' };
  const textBefore = JSON.stringify(h.quill.getContents());
  h.textChange(); h.flush();
  assert.equal(h.sourceIndexesBuilt, 2);
  assert.equal(h.saved.length, 1);
  assert.equal(h.saved[0].anchor.documentId, 'target');
  assert.equal(JSON.stringify(h.quill.getContents()), textBefore);
  assert.equal(h.api.count, 1);
  h.state.persistence.data = { ...data, cards: [] };
  h.api.refresh(); h.flush();
  assert.equal(h.api.count, 0);
  h.api.dispose();
});

test('card source indexes retain first item, legacy strict IDs and point fallback', () => {
  const data = { items: [{ id: 'dup', documentId: 'first' }, { id: 'dup', documentId: 'second' },
    { id: undefined, documentId: 'legacy' }, { id: NaN, documentId: 'never' }, { id: 'empty-source', documentId: '' }], cards: [] };
  const h = cardMarks(data), lookup = h.features.createCardSourceDocumentLookup();
  for (const card of [{ knowledgeItemId: 'dup' }, {}, { knowledgeItemId: NaN }, { knowledgeItemId: 'empty-source', pointDocumentId: 'point' }]) {
    assert.equal(lookup(card), h.options.sourceDocumentOf(card));
  }
  data.items[0].id = 'changed'; data.items[1].documentId = 'updated';
  assert.equal(h.features.createCardSourceDocumentLookup()({ knowledgeItemId: 'dup' }), 'updated');
  h.api.dispose();
});

test('disabled, already anchored, dismissed and point cards skip source indexing; deleted anchors stay hidden', () => {
  const data = { items: [], cards: [
    { id: 'anchored', sourceAnchor: { documentId: 'other', quote: '正文' } },
    { id: 'dismissed', sourceAnchorDismissed: true }, { id: 'point', cardType: 'point' },
    { id: 'deleted', status: 'deleted', sourceAnchor: { documentId: 'target', quote: '合成正文' } }
  ] };
  const h = cardMarks(data); h.flush();
  assert.equal(h.sourceIndexesBuilt, 0); assert.equal(h.api.count, 0);
  h.api.dispose();
  const disabled = cardMarks({ items: [], cards: [{ id: 'unanchored' }] }, { enabled: () => false });
  disabled.flush(); assert.equal(disabled.sourceIndexesBuilt, 0); assert.equal(disabled.api.count, 0);
  disabled.api.dispose();
});
