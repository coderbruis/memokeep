const test = require('node:test');
const assert = require('node:assert/strict');
for (const name of ['canvas-pages', 'canvas-notes', 'canvas-library', 'memory-store']) require('../web/canvas/' + name + '.js');
const C = globalThis.MemoKeepCanvas;

test('画布目录按完整层级匹配，标签忽略大小写，允许组合收藏与未归类', () => {
  const org = C.normalizeOrganization({ folder: ' 学习 / Kafka / ', tags: ' MQ，mq, 消息', favorite: true });
  assert.deepEqual(org, { folder: '学习/Kafka', tags: ['MQ', '消息'], favorite: true });
  assert.ok(C.matchesScope(org, { folder: '学习', tag: 'mq', favorite: true }));
  for (const scope of [{ folder: '学' }, { folder: '/' }, { tag: 'm' }]) assert.ok(!C.matchesScope(org, scope));
  assert.ok(C.matchesScope(C.organizationOf({}), { folder: '/' }));
  assert.throws(() => C.normalizeOrganization({ folder: '学习/..' }));
  assert.throws(() => C.normalizeOrganization({ tags: ['字'.repeat(33)] }));
});

test('画布创建、整理和重新保存布局互不覆盖，重命名保留分类', async () => {
  const store = C.createMemoryCanvasStore();
  await store.createCanvas('c', '旧名', null, { folder: '工作' });
  const [info] = await store.listCanvases();
  assert.equal(info.layout.organization.folder, '工作');
  info.layout.anchors.push({ id: 'a', name: '重点', wx: 800, wy: 50, z: 2 });
  await store.setLayout('c', info.layout);
  const next = await store.organize('c', { folder: '归档', tags: ['待办'], favorite: true });
  assert.deepEqual(next.anchors, info.layout.anchors);
  await store.saveBatch('c', { ops: [], layout: info.layout });
  await store.renameCanvas('c', '新名');
  assert.deepEqual((await store.listCanvases())[0].layout, next);
});

test('改名与删除目录只改归属，子目录保留，同名前缀与已有目录不被覆盖', async () => {
  const store = C.createMemoryCanvasStore();
  for (const folder of ['工作', '工作/记录', '工作台', '记录']) {
    await store.createCanvas(folder, folder, null, { folder, tags: ['笔记'], favorite: true });
  }
  const before = await store.listCanvases();
  for (const to of ['工作台', '工作/子目录', '..', '', '/']) {
    await assert.rejects(store.moveFolder('工作', to));
  }
  assert.deepEqual(await store.listCanvases(), before);
  assert.equal(await store.moveFolder('工作', '归档'), 2);
  assert.equal(await store.moveFolder('记录', '旧记录'), 1);
  assert.equal(await store.moveFolder('归档', ''), 2);
  const renamed = { '工作': '', '工作/记录': '记录', '记录': '旧记录', '工作台': '工作台' };
  for (const c of before) c.layout.organization.folder = renamed[c.canvasId];
  assert.deepEqual(await store.listCanvases(), before);
});

test('正文命中返回元素和位置，修改、删除、限定范围后无过期结果', async () => {
  const store = C.createMemoryCanvasStore();
  await store.createCanvas('c', '图');
  const bounds = { minX: 9000, minY: -1200, maxX: 9300, maxY: -1100 };
  const note = (id, text, style) => ({ elementId: id, kind: 'note', version: text, bounds,
    payload: new TextEncoder().encode(JSON.stringify({ text, style })) });
  await store.applyOps('c', [note('a', '分析 API', 'textbox'), note('b', 'API')].map(element => ({ op: 'add', element })));
  const hits = await store.searchNotes('api');
  assert.deepEqual(hits.map(h => h.kind), ['textbox', 'note']);
  assert.deepEqual(hits[0].bounds, bounds);
  assert.deepEqual(await store.searchNotes('API', 0, []), []);
  assert.deepEqual(await store.searchNotes('API', hits[0].cursor), hits.slice(1));
  await store.applyOps('c', [{ op: 'update', element: note('a', '修改') }, { op: 'delete', elementId: 'b' }]);
  assert.deepEqual(await store.searchNotes('API'), []);
  assert.equal((await store.searchNotes('修改')).length, 1);
  await store.deleteCanvas('c');
  assert.deepEqual(await store.searchNotes('修改'), []);
});

test('搜索定位使用世界坐标，恢复原定位点缩放，删除后的定位点不再跳转', () => {
  const anchors = [{ id: 'a', wx: 6200, wy: -850, z: 2 }];
  const center = target => C.searchView(target, anchors, 800, 600, .2, 6);
  assert.deepEqual(center({ anchorId: 'a' }), { x: -12000, y: 2000, z: 2 });
  assert.equal(center({ anchorId: 'gone' }), null);
  const view = center({ bounds: { minX: 6100, minY: -950, maxX: 6300, maxY: -750 } });
  assert.equal(view.x + 6200 * view.z, 400);
  assert.equal(view.y - 850 * view.z, 300);
  assert.equal(center({ bounds: { minX: 0, minY: 0, maxX: 300, maxY: 9000 } }).z, .2);
});
