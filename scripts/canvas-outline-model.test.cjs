const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const context = vm.createContext({ TextEncoder });
for (const name of ['canvas-pages', 'canvas-outline-model', 'canvas-layers']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas', name + '.js'), 'utf8'), context);
}
const { createPages, normalizeLayout, layoutFits, outlineModel: model, PAGE_W, PAGE_H } = context.MemoKeepCanvas;
const board = () => createPages({ pages: [[0, 0], [1, 0], [-1, 0], [0, 1], [1, 1], [0, -1]] });
const order = nav => Array.from(nav.outline, row => row.page);

test('长标题不能占满后续书写空间，图层校验读取最新布局，超大旧大纲仍可缩减', () => {
  const { createCanvasLayers, canExtendLayout } = context.MemoKeepCanvas;
  const initial = { pages: Array.from({ length: 400 }, (_, i) => [i, 0]), anchors: [] };
  let live = initial;
  const layers = createCanvasLayers(initial, () => live);
  const outline = initial.pages.slice(0, 383).map(([i]) => ({
    page: i + ',0', title: '字'.repeat(40), ...(i ? { parent: '0,0' } : {}),
  }));
  const large = { ...initial, navigation: { favorites: [], outline } };
  assert.equal(layoutFits(large), true);
  assert.equal(canExtendLayout(initial, large), false);
  live = large;
  assert.equal(layers.toggleVisible('fix'), false);
  assert.equal(layers.list[0].visible, true);
  const smaller = { ...large, navigation: model.remove(large.navigation, '382,0') };
  assert.ok(canExtendLayout(large, smaller));
  live = { ...large, navigation: { outline: outline.slice(0, 300) } };
  assert.ok(layers.toggleVisible('fix'));
  assert.ok(layoutFits({ ...live, ...layers.layoutFields }));
});

test('旧画布可打开，重读时过滤无效页、空标题和重复项，保留未知字段和逻辑顺序', () => {
  const pages = board();
  assert.deepEqual(structuredClone(model.read(createPages())), { favorites: [], outline: [] });
  const raw = {
    future: { color: 'red' }, favorites: ['0,1', '0,1', '9,9', null, '0,-1'],
    outline: [null, { page: '1,0', title: '  分支  ', parent: '0,0', future: true },
      { page: '9,9', title: '失效页' }, { page: '0,0', title: ' ' }, { page: '0,0', title: 1 },
      { page: '0,-1', title: '引言' }, { page: '0,0', title: '章节' }, { page: '0,0', title: '重复' }],
  };
  const initial = structuredClone(raw);
  const nav = model.read(pages, raw);
  assert.deepEqual(raw, initial);
  assert.deepEqual(structuredClone(nav), {
    future: raw.future, favorites: ['0,1', '0,-1'],
    outline: [{ page: '0,-1', title: '引言' }, { page: '0,0', title: '章节' },
      { page: '1,0', title: '分支', parent: '0,0', future: true }],
  });
  const layout = normalizeLayout({ pages: pages.toPages(), anchors: [], navigation: nav });
  assert.deepEqual(model.read(createPages(layout), layout.navigation), nav);
});

test('失效父级、自引用、循环和超出二级的标题可以独立定位', () => {
  const outline = [
    { page: '0,0', parent: '0,0' }, { page: '1,0', parent: '-1,0' }, { page: '-1,0', parent: '1,0' },
    { page: '0,1', parent: '9,9' }, { page: '1,1', parent: '0,1' }, { page: '0,-1', parent: '1,1' },
  ].map(row => ({ ...row, title: row.page }));
  const nav = model.read(board(), { outline });
  assert.equal(nav.outline.length, 6);
  assert.ok(nav.outline.every(row => !row.parent));
});

test('大纲重命名、归入分组、提升、删除和收藏互不覆盖，也不改变上个保存快照', () => {
  const original = model.read(board(), {
    favorites: ['0,0'], outline: [
      { page: '0,0', title: '章节', future: '保留' }, { page: '1,0', title: '第一节', parent: '0,0' },
      { page: '0,1', title: '总结' },
    ],
  });
  const before = structuredClone(original);
  let nav = model.toggleStar(original, '1,0');
  nav = model.edit(nav, '0,0', '🌳'.repeat(45));
  assert.equal(nav.outline[0].title, '🌳'.repeat(40));
  assert.equal(nav.outline[0].future, '保留');
  nav = model.edit(nav, '1,1', '第二节', '0,0');
  assert.deepEqual(order(nav), ['0,0', '1,0', '1,1', '0,1']);
  assert.throws(() => model.edit(nav, '0,0', '章节', '0,1'), /子项/);
  assert.throws(() => model.edit(nav, '0,1', '总结', '1,0'), /一级/);
  assert.throws(() => model.edit(nav, '0,1', '总结', '0,1'), /一级/);
  assert.throws(() => model.edit(nav, '1,0', '   '), /标题/);
  nav = model.edit(nav, '1,0', '第一节');
  assert.deepEqual(order(nav), ['0,0', '1,1', '1,0', '0,1']);
  nav = model.edit(nav, '1,0', '附录', '0,1');
  nav = model.remove(nav, '0,0');
  assert.deepEqual(order(nav), ['1,1', '0,1', '1,0']);
  assert.equal(nav.outline[0].parent, undefined);
  assert.equal(nav.outline[2].parent, '0,1');
  assert.deepEqual(Array.from(nav.favorites), ['0,0', '1,0']);
  assert.deepEqual(Array.from(model.toggleStar(nav, '0,0').favorites), ['1,0']);
  assert.deepEqual(structuredClone(original), before);
});

test('地图沿用扩页顺序编号，真实行列保留空位、上下左右、居中和方向名称', () => {
  const pages = board();
  const [center, right, left, down, diagonal, up] = model.mapTiles(pages, 276, 198);
  assert.equal(center.key, '0,0');
  assert.equal(center.x + center.w / 2, 138);
  assert.equal(center.y + center.h / 2, 99);
  assert.equal(center.w, (198 - 28 - 12) / 3 * .78);
  assert.equal(center.x, up.x);
  assert.equal(down.x, up.x);
  assert.equal(diagonal.y, down.y);
  assert.equal(diagonal.x, right.x);
  assert.ok(left.x < center.x && center.x < right.x && up.y < center.y && center.y < down.y);
  assert.equal(model.direction({ c: 0, r: 0 }), '中心页 (0,0)');
  assert.equal(model.direction({ c: -2, r: 4 }), '下 4·左 2 (-2,4)');
  assert.equal(model.direction({ c: 1, r: -3 }), '上 3·右 1 (1,-3)');
});

test('单页、400 页长条与边界稀疏页均在地图内，格子正尺寸且互不覆盖', () => {
  for (const list of [[[0, 0]], Array.from({ length: 400 }, (_, i) => [i, 0]),
    Array.from({ length: 400 }, (_, i) => [0, -i]), [[-1000, -1000], [999, 999], [1000, 1000]]]) {
    const tiles = model.mapTiles(createPages({ pages: list }), 276, 198);
    assert.equal(tiles.length, list.length);
    for (const [i, a] of tiles.entries()) {
      assert.ok(a.w > 0 && a.h > 0 && a.x >= 0 && a.y >= 0 && a.x + a.w <= 276 && a.y + a.h <= 198);
      for (let j = 0; j < i; j++) {
        const b = tiles[j];
        assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
      }
    }
  }
});

test('平移缩放后按视口中心高亮，落在空白时选择距纸面最近的页', () => {
  const pages = board();
  const active = (x, y, z) => model.activePage(pages, { x: 300 - x * z, y: 200 - y * z, z }, 600, 400);
  assert.equal(active(-1, 0, 2), '-1,0');
  assert.equal(active(PAGE_W, PAGE_H, .25), '1,1');
  assert.equal(active(0, -1, .5), '0,-1');
  assert.equal(active(PAGE_W + 50, -5, 4), '1,0');
  assert.equal(active(PAGE_W + 5, -50, 4), '0,-1');
});

test('从当前页沿指定方向跳过连续页，遵循扩展模式、坐标与数量上限', () => {
  const pages = board();
  assert.deepEqual(structuredClone(model.expansion(pages, '-1,0', 1, 0)), { c: 2, r: 0, dir: '右' });
  assert.deepEqual(structuredClone(model.expansion(pages, '0,0', 0, -1)), { c: 0, r: -2, dir: '上' });
  assert.equal(pages.size, 6);
  assert.equal(model.expansion(pages, '0,0', 0, 0), null);
  assert.equal(model.expansion(pages, '0,0', 1, 1), null);
  assert.equal(model.expansion(pages, '9,9', 0, 1), null);
  pages.replace({ expand: 'vertical', pages: [[0, 0]] });
  assert.equal(model.expansion(pages, '0,0', 1, 0), null);
  assert.equal(model.expansion(pages, '0,0', 0, 1).dir, '下');
  pages.replace({ expand: 'horizontal', pages: [[-999, 0], [-1000, 0]] });
  assert.equal(model.expansion(pages, '-999,0', 0, 1), null);
  assert.equal(model.expansion(pages, '-999,0', -1, 0), null);
  pages.replace({ pages: Array.from({ length: 400 }, (_, i) => [i, 0]) });
  assert.equal(model.expansion(pages, '0,0', -1, 0), null);
  assert.equal(pages.slots().length, 0);
});

test('页边加号和直接加页都不能超出行列边界', () => {
  const pages = createPages({ pages: [[1000, -1000]] });
  assert.deepEqual(Array.from(pages.slots(), s => s.dir), ['左', '下']);
  assert.equal(pages.add(1001, -1000), false);
  assert.equal(pages.add(1000, -1001), false);
  assert.equal(pages.add(.5, 1), false);
  assert.equal(pages.size, 1);
  assert.equal(pages.add(999, -1000), true);
  assert.doesNotThrow(() => normalizeLayout({ pages: pages.toPages() }));
});

test('页面布局的 64 KiB 上限按 UTF-8 计算，中文和表情与原生端一致', () => {
  const layout = { pages: [[0, 0]], anchors: [], navigation: { outline: [{ page: '0,0', title: '题目🌳' }] }, extra: '汉'.repeat(16000) };
  layout.extra += 'a'.repeat(65536 - Buffer.byteLength(JSON.stringify(layout)));
  assert.equal(layoutFits(layout), true);
  assert.doesNotThrow(() => normalizeLayout(layout));
  layout.extra += 'x';
  assert.equal(layoutFits(layout), false);
  assert.throws(() => normalizeLayout(layout), /布局数据过大/);
});
