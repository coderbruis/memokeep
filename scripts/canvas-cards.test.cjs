const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../web/domain/canvas-cards.js');
const topics = require('../web/domain/card-topics.js');
require('../web/canvas/canvas-cards.js');

test('主题、题型、来源互不替代，历史笔记卡与独立手动卡可区分', () => {
  const data = { items: [{ id: 'a', documentId: 'note' }, { id: 'b' }], cardNotebooks: [{ id: 'n', sourceDocumentId: 'note' }] };
  const source = D.sourceLookup(data);
  for (const card of [{ sourceAnchor: { documentId: 'd' } }, { knowledgeItemId: 'a' }, { cardNotebookId: 'n' },
    { source: { noteId: 'd' } }, { cardType: 'point', pointDocumentId: 'd' }]) assert.equal(source(card), 'note');
  assert.equal(source({ knowledgeItemId: 'b', knowledgeBaseId: 'kb', cardType: 'cloze' }), 'manual');
  assert.equal(source({ canvasSource: { canvasId: 'old' }, knowledgeBaseId: 'kb', cardType: 'qa' }), 'canvas');
});

test('只推荐卡片目录和未分类，保留主题别名，跳过历史知识库和已删除目录', () => {
  const data = { cardFolders: [{ id: 'f', name: '数学' }, { id: 'g', name: '几何', parentId: 'f' }],
    knowledgeBases: [{ id: 'k', name: '数学' }], cards: [],
    settings: { cardTopicNames: { 'folder:g': '平面几何', 'library:k': '错误选项', unfiled: '零散' } } };
  const info = { canvasId: 'board', layout: { organization: { folder: '数学/几何' } } };
  data.cards.push({ canvasSource: info, knowledgeBaseId: 'k', createdAt: 3 });
  assert.deepEqual(D.topicOptions(data, info), [
    { value: 'folder:g', label: '数学 / 平面几何' }, { value: '', label: '零散' }, { value: 'folder:f', label: '数学' }
  ]);
  assert.equal(topics.topicOf(D.topicFields('folder:g', data), data).topicName, '平面几何');
  data.cards.push({ canvasSource: info, cardFolderId: 'f', createdAt: 1 },
    { canvasSource: info, cardFolderId: 'gone', createdAt: 2 });
  assert.equal(D.topicOptions(data, info)[0].value, 'folder:f');
  data.cards.push({ canvasSource: info, createdAt: 4 });
  assert.equal(D.topicOptions(data, info)[0].value, '');
  assert.deepEqual(D.topicOptions({ knowledgeBases: data.knowledgeBases }, info), [{ value: '', label: '未分类' }]);
  for (const value of ['library:k', 'folder:', 'folder:gone', 'unknown']) {
    assert.throws(() => D.topicFields(value, data), /重新选择/);
  }
});

test('桌面新建画布卡不关联知识库，旧卡更新快照时保留原归属', async () => {
  require('../web/shell/selectors.js');
  const { createDesktopCanvasCards } = require('../web/application/desktop-canvas-cards.js');
  const data = { cardFolders: [{ id: 'f', name: '数学' }], knowledgeBases: [{ id: 'k', name: '笔记' }], cards: [] };
  const config = { now: Date.now, uid: () => crypto.randomUUID(), desktop: { saveNoteImage: async () => ({ id: crypto.randomUUID() }) } };
  const { createCard } = global.MemoKeepShell.createSelectors({ config });
  const api = createDesktopCanvasCards({
    state: { cards: { byId: id => data.cards.find(card => card.id === id) } },
    persistence: { transact: change => change(data) }
  }, { config, actions: { createCard, renderAll() {}, async deleteUnreferencedNoteImageFiles() {} } }, D);
  const input = { canvasSource: { canvasId: 'c' }, question: '问', dataUrl: 'data:image/png;base64,aW5r' };
  await assert.rejects(api.save({ ...input, topic: 'library:k' }), /重新选择/);
  assert.equal(data.cards.length, 0);
  const folder = await api.save({ ...input, topic: 'folder:f' });
  assert.equal(folder.cardFolderId, 'f');
  assert.equal(folder.knowledgeBaseId, null);
  const card = await api.save({ ...input, topic: '' });
  assert.equal(card.knowledgeBaseId, null);
  assert.equal(topics.topicOf(card, data).topicId, 'unfiled');
  card.knowledgeBaseId = 'k';
  const before = card.answer;
  const updated = await api.save({ ...input, cardId: card.id, topic: 'library:k' });
  assert.notEqual(updated.answer, before);
  assert.equal(updated.knowledgeBaseId, 'k');
});

test('更新只替换快照引用，保留标题外的答案文字、缩放宽度、其他图片', () => {
  const oldId = '11345678-9123-4123-8123-123456789aba', id = '22345678-9123-4123-8123-123456789abc';
  const text = '附注 ![题目](memokeep-image://' + oldId + ')';
  const card = { answer: text + ' ' + D.snapshotAnswer(oldId).replace(')', '#w=48)') };
  assert.equal(D.snapshotId(card), oldId);
  assert.equal(D.snapshotText(card), text);
  assert.equal(D.replaceSnapshot(card, id), text + ' ![画布快照](memokeep-image://' + id + '#w=48)');
  assert.equal(D.snapshotId({ answer: text }), '');
});

test('损坏的来源不能影响画布视口', () => {
  const valid = global.MemoKeepCanvas.isCardRegion;
  const bounds = { minX: -10, maxX: 50, minY: 10, maxY: 100 };
  assert.ok(valid({ bounds }));
  assert.ok(!valid({ bounds: { ...bounds, minY: Infinity } }));
  assert.ok(!valid({ bounds: { ...bounds, maxX: -10 } }));
  assert.ok(!valid({ bounds, polygon: [{ x: 2, y: 12 }, { x: 3, y: 50 }, { x: 1, y: 110 }] }));
});
