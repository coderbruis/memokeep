const test = require('node:test');
const assert = require('node:assert/strict');
require('../web/canvas/canvas-pages.js');
require('../web/canvas/canvas-tape-model.js');
require('../web/canvas/canvas-export.js');
const C = globalThis.MemoKeepCanvas, model = C.tapeModel;
const strip = { id: 'one', x: 20, y: 50, w: 60, h: 42, color: 2 };
const page = { x: -C.PAGE_W, y: -C.PAGE_H, w: C.PAGE_W, h: C.PAGE_H };

test('胶带布局兼容旧画布，保留新字段，忽略损坏或重复的遮挡区', () => {
  assert.deepEqual(model.read(), { visible: true, locked: false, items: [] });
  const layer = model.read({ locked: true, visible: false, revision: 2, items: [
    null, strip, strip, { ...strip, id: 'a', w: -1 }, { ...strip, id: 'b', x: NaN },
    { ...strip, id: 'invalid!' }, { ...strip, id: 'new', color: 8, extra: true },
  ] });
  assert.deepEqual(layer.items, [strip, { ...strip, id: 'new', color: 0, extra: true }]);
  assert.deepEqual(C.normalizeLayout({ pages: [[0, 0]], tapeLayer: layer }).tapeLayer,
    { locked: true, visible: false, revision: 2, items: layer.items });
});

test('手指优先命中真实范围，同位置从上层开始，鼠标不会跨空选中', () => {
  const items = [strip, { ...strip, id: 'next', x: 85 }];
  assert.equal(model.hit(items, { x: 79, y: 68 }, 10).id, 'one');
  assert.equal(model.hit(items, { x: 82, y: 68 }, 10).id, 'next');
  assert.equal(model.hit(items, { x: 82, y: 68 }, 0), null);
  assert.equal(model.hit([...items, { ...strip, id: 'top' }], { x: 26, y: 57 }).id, 'top');
});

test('反向划直条、框选、拖动与缩放均限制在目标纸张，负坐标也可定位', () => {
  const drag = { kind: 'new', shape: 'line', width: 42, origin: { x: -25, y: -8 }, item: { id: 'two', color: 3 } };
  const line = model.geometry(drag, { x: -110, y: -500 }, page);
  assert.deepEqual(line, { id: 'two', color: 3, x: -110, y: -42, w: 85, h: 42 });
  assert.equal(model.pageKey(line), '-1,-1');
  const box = model.geometry({ ...drag, shape: 'box' }, { x: -1000, y: -1234 }, page);
  assert.deepEqual(model.bounds(box), { minX: page.x, minY: page.y, maxX: -25, maxY: -8 });
  const moved = model.geometry({ ...drag, kind: 'move', item: line }, { x: 77, y: 77 }, page);
  assert.equal(moved.x, -85);
  const larger = model.geometry({ ...drag, kind: 'resize', item: line }, { x: 10, y: 20 }, page);
  assert.equal(larger.w, 110);
  assert.equal(larger.h, 42);
});

test('布局接近上限时拒绝继续贴胶带，允许删除，保留扩页和定位点空间', () => {
  const layout = { pages: [[0, 0]], anchors: [], extra: '题'.repeat(20000) };
  const next = { ...layout, tapeLayer: { items: [strip] } };
  assert.ok(C.layoutFits(next));
  assert.equal(C.canExtendLayout(layout, next), false);
  assert.equal(C.canExtendLayout(next, layout), true);
});

test('缩略图随胶带层显隐，普通圈选卡的图层列表独立于胶带', async () => {
  const store = { queryViewport: async () => [] };
  const layout = { tapeLayer: { items: [strip] } };
  const collect = region => C.collectStrokes(store, {}, 'paper', layout, region);
  assert.deepEqual((await collect()).layers, [{ tape: strip }]);
  assert.deepEqual((await collect({ bounds: model.bounds(strip) })).layers, []);
  layout.tapeLayer.visible = false;
  assert.equal((await collect()).bounds, null);
});
