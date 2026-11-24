const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { selectCardList } = require('../web/domain/card-list.js');
const { createApplicationState } = require('../web/state/application-state.js');

const cards = [
  { id: 'regular', question: 'HTTP 缓存', answer: '条件请求', tags: ['网络'], knowledgeBaseId: 'a', dueAt: 3, createdAt: '2026-01-01', updatedAt: '2026-01-03' },
  { id: 'point', question: '索引', answer: 'B+ 树', cardType: 'point', knowledgeBaseId: 'b', dueAt: 1, createdAt: '2026-01-03', updatedAt: '2026-01-01' },
  { id: 'other', question: '任务', answer: '拆分', knowledgeBaseId: 'a', dueAt: 3, createdAt: '2026-01-02', updatedAt: '2026-01-02' },
];
const base = { cards, query: '', stage: 'all', libraryId: 'all', sort: 'due', stageOf: card => card.id === 'other' ? 'paused' : 'due',
  sourceLabel: card => card.id === 'point' ? '数据库笔记' : '后端资料', matchesTags: () => true };
const ids = options => selectCardList({ ...base, ...options }).map(card => card.id);

test('empty card queries skip source/body lookup and keep stable non-mutating order', () => {
  const before = structuredClone(cards);
  const unneeded = () => { throw Error('empty query must not resolve source labels'); };
  assert.deepEqual(ids({ sourceLabel: unneeded }), ['point', 'regular', 'other']);
  assert.deepEqual(ids({ sort: 'created', sourceLabel: unneeded }), ['point', 'other', 'regular']);
  assert.deepEqual(ids({ sort: 'updated', sourceLabel: unneeded }), ['regular', 'other', 'point']);
  assert.deepEqual(cards, before);
});

test('card queries still match questions, answers, tags and source labels', () => {
  assert.deepEqual(ids({ query: 'http' }), ['regular']);
  assert.deepEqual(ids({ query: 'b+ 树' }), ['point']);
  assert.deepEqual(ids({ query: '网络' }), ['regular']);
  assert.deepEqual(ids({ query: '数据库笔记' }), ['point']);
  assert.deepEqual(ids({ query: '未匹配' }), []);
});

test('card filters reject unrelated cards before resolving search sources', () => {
  const resolved = [];
  assert.deepEqual(ids({ query: '资料', stage: 'due', libraryId: 'a', kind: 'card',
    sourceLabel: card => { resolved.push(card.id); return base.sourceLabel(card); } }), ['regular']);
  assert.deepEqual(resolved, ['regular']);
  assert.deepEqual(ids({ stage: 'point' }), ['point']);
  assert.deepEqual(ids({ kind: 'point' }), ['point']);
  assert.deepEqual(ids({ matchesTags: card => card.tags?.includes('网络') }), ['regular']);
  assert.deepEqual(ids({ extra: card => card.id === 'other' }), ['other']);
  assert.deepEqual(ids({ query: '未匹配', extra: () => { throw Error('unmatched queries must skip expensive recall analysis'); } }), []);
});

test('query-local source labels retain ordinary, point, card-note, draft and legacy lookup behavior', () => {
  const data = { documents: [{ id: 'note', title: '知识笔记' }, { id: 'duplicate', title: '第一篇' }, { id: 'duplicate', title: '第二篇' }],
    cardDocuments: [{ id: 'card-note', title: '卡片笔记' }, { id: 'note', title: '后备同名笔记' }],
    knowledgeBases: [{ id: 'library', name: '知识库' }, { id: NaN, name: '不可匹配' }],
    items: [{ id: 'regular', documentId: 'note' }, { id: 'card-item', documentId: 'card-note' }, { id: 'draft-item', documentId: 'draft' },
      { id: 'duplicate', documentId: 'duplicate' }, { id: undefined, documentId: 'note' }] };
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(require.resolve('../web/shell/selectors.js'), 'utf8'), context);
  const actions = {}, state = createApplicationState({ read: () => data, replace() {} });
  const selectors = context.MemoKeepShell.createSelectors({ state: {}, config: {}, actions,
    env: { application: { state }, noteDraftTab: id => id === 'draft' ? { draftDocument: { title: '未保存笔记' } } : null } });
  Object.assign(actions, selectors);
  const lookup = selectors.createSourceLabelLookup();
  const samples = [
    { knowledgeItemId: 'regular' }, { cardType: 'point', pointDocumentId: 'note' }, { knowledgeItemId: 'card-item' },
    { knowledgeItemId: 'draft-item' }, { knowledgeItemId: 'duplicate' }, { knowledgeItemId: 'missing', knowledgeBaseId: 'library' },
    { knowledgeItemId: 'missing' }, { knowledgeItemId: NaN, knowledgeBaseId: NaN }, {},
  ];
  for (const card of samples) assert.equal(lookup(card), selectors.sourceLabel(card));
  assert.equal(lookup(samples[4]), '第一篇');
  assert.equal(lookup(samples[7]), '手动创建');
});
