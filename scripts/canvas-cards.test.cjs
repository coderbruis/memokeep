const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../web/domain/canvas-cards.js');
const topics = require('../web/domain/card-topics.js');
require('../web/canvas/canvas-cards.js');
require('../web/canvas/canvas-mindmap-model.js');
require('../web/canvas/canvas-mindmap-cards.js');
const C = global.MemoKeepCanvas;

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

test('胶带卡保存独立快照，整批验证遮挡，禁止普通选区覆盖', async () => {
  require('../web/shell/selectors.js');
  const { createDesktopCanvasCards } = require('../web/application/desktop-canvas-cards.js');
  const data = { cards: [] }, saved = [];
  const config = { now: Date.now, uid: () => crypto.randomUUID(), desktop: { async saveNoteImage() {
    const id = crypto.randomUUID();
    saved.push(id);
    return { id };
  } } };
  const { createCard } = global.MemoKeepShell.createSelectors({ config });
  const api = createDesktopCanvasCards({
    state: { cards: { byId: id => data.cards.find(card => card.id === id) } },
    persistence: { transact: change => change(data) },
  }, { config, actions: { createCard, renderAll() {} } }, D);
  const tape = { id: 'first', x: .2, y: .05, w: .4, h: .2, color: 0, index: 1 };
  const input = { question: '公式', dataUrl: 'data:image/png;base64,aW5r', canvasSource: { canvasId: 'board' } };
  const row = tapes => ({ ...input, canvasSource: { ...input.canvasSource, tapes } });
  const valid = row([tape, { ...tape, id: 'other', y: .4, color: 2, index: 4 }]);
  for (const invalid of [[], null, [tape, tape], [{ ...tape, index: 0 }], [{ ...tape, id: 'x y' }],
    [{ ...tape, x: '0' }], [{ ...tape, y: Infinity }], [{ ...tape, w: 0 }], [{ ...tape, h: 1 }], [{ ...tape, color: 4 }]]) {
    await assert.rejects(api.saveBatch([valid, row(invalid)]), /胶带遮挡/);
  }
  assert.equal(saved.length, 0);
  const card = await api.save(valid);
  assert.equal(card.cardType, 'image-occlusion');
  assert.equal(card.imageOcclusion.reference, 'memokeep-image://' + saved[0]);
  assert.equal(D.snapshotId(card), saved[0]);
  assert.equal(D.sourceOf(card), 'canvas');
  assert.equal(api.describe(card).locateLabel, '回到原题');
  assert.deepEqual(card.canvasSource, valid.canvasSource);
  tape.x = .9;
  assert.equal(card.canvasSource.tapes[0].x, .2);
  await assert.rejects(api.save({ ...input, cardId: card.id }), /无法替换/);
  assert.throws(() => D.replaceSnapshot(card, crypto.randomUUID()), /无法替换/);
  assert.deepEqual(saved, [D.snapshotId(card)]);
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

test('脑图分支按直接子节点预览，折叠不漏卡，叶节点和手写节点可独立制卡', () => {
  const map = { v: 1, layout: 'both', nodes: [] };
  const entry = { element: { elementId: 'map' }, map }, info = { canvasId: 'board', generation: 4 };
  const add = options => C.mindMapModel.add(map, options);
  const root = add({ id: 'root', title: '步骤' });
  const a = add({ id: 'a', parent: 'root', title: '准备', sub: '检查工具' });
  const b = add({ id: 'b', parent: 'root', ink: [{ b: 'YQ==', ox: 12, oy: 4 }], w: 124, h: 75 });
  const c = add({ id: 'c', parent: 'a', title: '尺子', sub: '测量长度' });
  root.folded = true;
  const before = structuredClone(map);
  const drafts = C.mindMapCardDrafts(entry, root, info);
  assert.deepEqual(drafts.map(d => d.canvasSource.nodeId), ['root', 'a', 'b']);
  assert.equal(drafts[0].question, '步骤 包含哪些核心要点？');
  assert.equal(drafts[0].answer, '1. 准备（检查工具）\n2. 手写节点 3');
  assert.equal(drafts[1].question, '解释「准备」的作用是什么？');
  assert.equal(drafts[1].answer, '检查工具');
  assert.deepEqual(drafts.map(d => d.snapshotNodes), [[b], [], [b]]);
  assert.deepEqual(drafts[1].canvasSource, { ...info, title: '未命名画布', mindMapId: 'map', nodeId: 'a',
    bounds: { minX: a.x, minY: a.y, maxX: a.x + a.w, maxY: a.y + a.h } });
  const leaf = C.mindMapCardDrafts(entry, c, info);
  assert.equal(leaf.length, 1);
  assert.equal(leaf[0].question, '关于「尺子」，核心结论是什么？');
  assert.equal(leaf[0].answer, '测量长度');
  assert.equal(C.mindMapCardDrafts(entry, { ...b }, info)[0].question, '关于「手写节点 3」，核心结论是什么？');
  assert.deepEqual(map, before);
});

test('回跳优先使用实时位置，重开或撤销恢复后按稳定编号定位，删除后不误选', async () => {
  const map = { v: 1, layout: 'right', nodes: [] };
  const model = C.mindMapModel;
  const n = model.add(map, { id: 'original', x: 20, y: 40 });
  const element = { elementId: 'map', kind: 'mindmap' };
  const entry = { element, map };
  const [{ canvasSource }] = C.mindMapCardDrafts(entry, n, { canvasId: 'board' });
  model.move(map, n.id, 2500, 3000);
  model.add(map, { id: 'new', x: 20, y: 40 });
  const cache = new Map([['map', entry]]);
  assert.equal((await C.findCardNode({ cache }, canvasSource)).node.x, 2520);
  cache.clear();
  const ctx = { cache, store: { queryViewport: async canvasId => {
    assert.equal(canvasId, 'board');
    return [{ ...element, elementId: 'restored', payload: model.payload(map) }];
  } } };
  const restored = await C.findCardNode(ctx, canvasSource);
  assert.equal(restored.entry.element.elementId, 'restored');
  assert.equal(restored.node.y, 3040);
  model.remove(map, n.id);
  assert.equal(await C.findCardNode(ctx, canvasSource), undefined);
});

test('桌面分支卡整批加入到期队列，附件写入失败时不留下部分卡片', async () => {
  require('../web/shell/selectors.js');
  const { createDesktopCanvasCards } = require('../web/application/desktop-canvas-cards.js');
  const data = { cards: [] }, staged = new Set();
  let fail = true, writes = 0;
  const config = { now: () => 123, uid: () => crypto.randomUUID(), desktop: {
    async saveNoteImage() {
      if (staged.size && fail) throw Error('写入失败');
      const id = crypto.randomUUID();
      staged.add(id);
      return { id };
    },
  } };
  const { createCard } = global.MemoKeepShell.createSelectors({ config });
  const api = createDesktopCanvasCards({
    state: { cards: { byId: id => data.cards.find(card => card.id === id) } },
    persistence: { transact(change) { writes++; change(data); } },
  }, { config, actions: { createCard, renderAll() {}, async deleteUnreferencedNoteImageFiles(ids) {
    for (const id of ids) staged.delete(id);
  } } }, D);
  const inputs = ['root', 'a', 'b'].map((nodeId, i) => ({
    question: '问题' + i, answer: i ? '' : '答案', dataUrl: i ? 'data:image/png;base64,aW5r' : null,
    canvasSource: { canvasId: 'canvas', mindMapId: 'map', nodeId },
  }));
  await assert.rejects(api.saveBatch(inputs), /写入失败/);
  assert.equal(writes, 0);
  assert.equal(staged.size, 0);
  assert.deepEqual(data.cards, []);
  fail = false;
  const saved = await api.saveBatch(inputs);
  assert.equal(writes, 1);
  assert.deepEqual(data.cards, saved);
  assert.equal(saved[0].answer, '答案');
  for (const [i, card] of saved.entries()) {
    assert.equal(card.status, 'active');
    assert.equal(card.cardType, 'qa');
    assert.equal(card.dueAt, 123);
    assert.equal(card.reviewCount, 0);
    assert.deepEqual(card.canvasSource, inputs[i].canvasSource);
    if (i) assert.ok(staged.has(D.snapshotId(card)));
  }
});
