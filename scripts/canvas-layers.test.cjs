const test = require('node:test');
const assert = require('node:assert/strict');
for (const name of ['tools', 'canvas-pages', 'canvas-library', 'memory-store', 'canvas-layers']) {
  require('../web/canvas/' + name + '.js');
}
const C = globalThis.MemoKeepCanvas;
const element = (elementId, z) => ({ elementId, z });

test('脑图批注在本层节点上方，换层、隐藏、锁定保留笔迹归属', () => {
  const layers = C.createCanvasLayers();
  const root = { kind: 'mindmap', z: layers.stamp('z') };
  const ink = { kind: 'stroke', z: layers.stamp('a', true) };
  assert.ok(C.isMindAnnotation(ink));
  assert.ok(layers.compare(root, ink) < 0);
  layers.select('fix');
  const fix = { kind: 'stroke', z: layers.stamp('a', true) };
  assert.equal(layers.idOf(fix), 'fix');
  assert.ok(C.isMindAnnotation(fix));
  assert.ok(!layers.canEdit(ink));
  assert.ok(layers.compare(ink, fix) < 0);
  layers.toggleLock('fix');
  assert.ok(!layers.canEdit(fix));
  layers.toggleVisible('fix');
  assert.ok(!layers.isVisible(fix));
  assert.ok(layers.isVisible(ink));
});

test('旧元素和未知图层标记归作答层，排序兼容旧 z 和元素 ID', () => {
  const layers = C.createCanvasLayers(null);
  assert.deepEqual(layers.list.map(l => l.name), ['订正', '作答', '底图']);
  assert.equal(layers.active, 'answer');
  assert.equal(layers.writable, true);
  assert.equal(layers.stamp('abc'), 'abc');
  const rows = [element('b', 'ab'), element('a', 'ab'), element('c', '9'), element('d', 'a~L~unknown')];
  for (const row of rows) {
    assert.equal(layers.idOf(row), 'answer');
    assert.ok(layers.isVisible(row) && layers.canEdit(row));
  }
  assert.deepEqual(rows.slice().sort(layers.compare), rows.slice().sort(C.byLayer));
});

test('选层不改变堆叠，隐藏或锁定不切层，只有选中的可写层能编辑', () => {
  const layers = C.createCanvasLayers();
  const answer = element('a', layers.stamp('1'));
  const before = layers.list;
  assert.ok(layers.select('base'));
  assert.equal(layers.list, before);
  const base = element('b', layers.stamp('9'));
  assert.ok(layers.isVisible(base));
  assert.ok(!layers.writable && !layers.canEdit(base) && !layers.canEdit(answer));
  assert.ok(layers.toggleLock('base'));
  assert.ok(layers.writable && layers.canEdit(base) && !layers.canEdit(answer));
  assert.ok(layers.toggleVisible('base'));
  assert.equal(layers.active, 'base');
  assert.ok(!layers.writable && !layers.isVisible(base) && !layers.canEdit(base));
  assert.ok(layers.toggleLock('base'));
  assert.ok(!layers.isVisible(base));
  assert.ok(layers.solo('base'));
  assert.ok(layers.isVisible(base) && !layers.canEdit(base) && !layers.isVisible(answer));
  assert.ok(layers.solo('base'));
  assert.ok(layers.list.every(l => l.visible));
  assert.equal(before[2].locked, true);
  assert.equal(before[2].visible, true);
});

test('移动图层只更新布局顺序，绘制从底到顶，元素本身不改写', () => {
  const layers = C.createCanvasLayers();
  const rows = ['fix', 'answer', 'base'].map((id, i) => {
    layers.select(id);
    return Object.freeze(element(id, layers.stamp(String(i))));
  });
  const original = layers.list;
  const order = () => rows.slice().sort(layers.compare).map(layers.idOf);
  assert.deepEqual(order(), ['base', 'answer', 'fix']);
  assert.ok(layers.move('fix', 2));
  assert.deepEqual(order(), ['fix', 'base', 'answer']);
  assert.equal(layers.active, 'base');
  assert.ok(layers.move('base', 0));
  assert.deepEqual(order(), ['fix', 'answer', 'base']);
  assert.deepEqual(original.map(l => l.id), ['fix', 'answer', 'base']);
});

test('新增图层位于当前层上方，接收远端布局后保留有效选择、扩展字段和旧快照', () => {
  const layers = C.createCanvasLayers();
  assert.ok(layers.add('  草稿  '));
  const id = layers.active;
  assert.equal(layers.list[1].id, id);
  assert.equal(layers.list[1].name, '草稿');
  const stroke = element('a', layers.stamp('0'));
  const saved = { layers: layers.list.map(l => ({ ...l, future: 1 })) };
  saved.layers[1].locked = true;
  layers.replace(saved);
  assert.equal(layers.active, id);
  assert.equal(layers.writable, false);
  assert.ok(layers.toggleLock(id));
  assert.equal(layers.list[1].future, 1);
  assert.equal(saved.layers[1].locked, true);
  assert.equal(layers.canEdit(stroke), true);
  layers.replace(null);
  assert.equal(layers.active, 'answer');
  assert.ok(layers.isVisible(stroke) && layers.canEdit(stroke));
  layers.replace(saved);
  assert.equal(layers.idOf(stroke), id);
});

test('元数据有缺失或重复时不覆盖已有设置，并恢复可选的默认层', () => {
  const layers = C.createCanvasLayers({ layers: [null, { id: 'base', visible: false }, { id: 'base', locked: false }] });
  assert.deepEqual(layers.list.map(l => l.id), ['fix', 'answer', 'base']);
  assert.equal(layers.list[2].visible, false);
  assert.equal(layers.list[2].locked, true);
  assert.ok(layers.canEdit(element('old', 'one')));
});

test('重命名保留层 ID、堆叠、锁定及原始快照，和新增使用相同的名称校验', () => {
  const layers = C.createCanvasLayers();
  layers.select('base');
  const before = layers.list, picture = element('photo', layers.stamp('1'));
  for (const name of [null, '', '  ', ' 作答 ', '字'.repeat(21), 'a\nb']) {
    assert.equal(layers.rename('base', name), false);
  }
  assert.equal(layers.rename('missing', '底稿'), false);
  assert.equal(layers.list, before);
  assert.equal(layers.nameError('底图', 'base'), '');
  assert.ok(layers.rename('base', '  题目  '));
  assert.equal(before[2].name, '底图');
  assert.deepEqual(layers.list[2], { ...before[2], name: '题目' });
  assert.equal(layers.idOf(picture), 'base');
  assert.equal(layers.writable, false);
  assert.equal(layers.add('题目'), false);
  assert.ok(layers.add('底图'));
  assert.ok(layers.rename(layers.active, '草稿'));
  assert.equal(C.createCanvasLayers(layers.layoutFields).list.find(l => l.id === layers.active).name, '草稿');
});

test('删除内置层后重开不复活，保留有效的书写层和旧元素归属，锁定层和最后一层不可删', () => {
  const layers = C.createCanvasLayers();
  assert.equal(layers.remove('missing'), false);
  assert.equal(layers.remove('base'), false);
  const initial = layers.layoutFields;
  assert.ok(layers.remove('answer'));
  assert.equal(initial.layers.length, 3);
  assert.equal(layers.active, 'fix');
  const legacy = element('old', 'unused');
  assert.ok(layers.canEdit(legacy));
  assert.ok(layers.move('base', 0));
  assert.equal(layers.idOf(legacy), 'fix');
  assert.ok(layers.add('汇总'));
  const id = layers.active, item = element('custom', layers.stamp('1'));
  assert.ok(layers.remove('fix'));
  assert.ok(layers.toggleLock('base'));
  assert.ok(layers.remove('base'));
  const reopened = C.createCanvasLayers(layers.layoutFields);
  assert.deepEqual(reopened.list.map(l => l.id), [id]);
  assert.ok(reopened.canEdit(item) && reopened.canEdit(legacy));
  assert.equal(reopened.remove(id), false);
  assert.ok(reopened.add('作答'));
  assert.equal(reopened.idOf(item), id);
  assert.equal(C.createCanvasLayers({ layers: [], layersComplete: true }).list.length, 3);
});

test('无效操作不改状态，层数、名称和 UTF-8 布局字节数受限', () => {
  const layers = C.createCanvasLayers();
  const before = layers.list;
  for (const op of ['select', 'toggleVisible', 'toggleLock', 'solo']) assert.equal(layers[op]('missing'), false);
  assert.equal(layers.select('answer'), false);
  for (const to of [1, -1, 3, 0.5, NaN]) assert.equal(layers.move('answer', to), false);
  for (const name of ['', '   ', null, ' 作答 ', '字'.repeat(21)]) assert.equal(layers.add(name), false);
  assert.equal(layers.list, before);
  for (let i = 0; i < 29; i++) assert.ok(layers.add('草稿' + i));
  assert.equal(layers.add('超限'), false);
  assert.equal(layers.list.length, 32);
  const full = C.createCanvasLayers({ pages: [[0, 0]], extra: '字'.repeat(21780) });
  assert.equal(full.add('草稿'), false);
  assert.equal(full.active, 'answer');
  assert.equal(full.list.length, 3);
});

test('布局与元素整批保存，整理目录后重新打开保留图层归属、显隐和锁定', async () => {
  const store = C.createMemoryCanvasStore();
  await store.createCanvas('c', '错题本');
  const layers = C.createCanvasLayers();
  layers.add('复习');
  const id = layers.active;
  const bounds = { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  const stroke = { elementId: 's', kind: 'stroke', bounds, payload: new Uint8Array([1]), z: layers.stamp('a'), version: '1@test' };
  layers.toggleLock(id);
  layers.toggleVisible(id);
  await store.saveBatch('c', {
    ops: [{ op: 'add', element: stroke }],
    layout: { pages: [[0, 0]], anchors: [], layers: layers.list, future: '保留' },
  });
  await store.organize('c', { folder: '几何' });
  const [{ layout }] = await store.listCanvases();
  const [saved] = await store.queryViewport('c', bounds);
  assert.equal(layout.future, '保留');
  assert.equal(layout.organization.folder, '几何');
  const reopened = C.createCanvasLayers(layout);
  assert.equal(reopened.idOf(saved), id);
  assert.equal(reopened.isVisible(saved), false);
  reopened.select(id);
  reopened.toggleVisible(id);
  assert.equal(reopened.canEdit(saved), false);
  reopened.toggleLock(id);
  assert.equal(reopened.canEdit(saved), true);
});
