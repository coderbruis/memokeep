const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dir = path.join(__dirname, '../web/canvas');
function load(...files) {
  const context = vm.createContext({ Uint8Array, Math, Number, Date, TextEncoder, setTimeout, clearTimeout });
  for (const f of files) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), context);
  return context.MemoKeepCanvas;
}
const box = (minX, minY, maxX, maxY) => ({ minX, minY, maxX, maxY });
const plain = v => JSON.parse(JSON.stringify(v));
const el = (elementId, bounds, z = 'a', kind = 'stroke') => ({ elementId, kind, z, bounds, payload: new Uint8Array([1]), version: '1@t' });

test('内存画布存储：视口查询、层级排序、批量原子、墓碑', async () => {
  const NS = load('tools.js', 'memory-store.js');
  const store = NS.createMemoryCanvasStore();
  await store.createCanvas('c', '画布', 1);
  await assert.rejects(store.createCanvas('c', '重复'), /已存在/);
  assert.deepEqual(plain(await store.applyOps('c', [
    { op: 'add', element: el('b', box(0, 0, 10, 10), 'b') },
    { op: 'add', element: el('a2', box(5, 5, 20, 20), 'a') },
    { op: 'add', element: el('a1', box(100, 100, 110, 110), 'a') },
    { op: 'add', element: el('b', box(0, 0, 1, 1), 'z') },
  ], 2)), { applied: 3, ignored: 1 });
  assert.deepEqual(plain((await store.queryViewport('c', box(0, 0, 50, 50))).map(e => e.elementId)), ['a2', 'b'], '按 z 从下到上');
  assert.deepEqual(plain((await store.queryViewport('c', box(-100, -100, 500, 500))).map(e => e.elementId)), ['a1', 'a2', 'b'], '同 z 按 ID');

  // 一批里有非法操作：整批不生效。
  await assert.rejects(store.applyOps('c', [{ op: 'delete', elementId: 'b' }, { op: 'add', element: el('x', box(1, 1, 0, 0)) }]), /无效/);
  await assert.rejects(store.applyOps('c', [{ op: 'update', element: el('b', box(0, 0, 1, 1)) }]), /不可修改/);
  // 错误带错误码，编辑器据此区分「存储明确拒绝」和「暂时失败、稍后重试」。
  await assert.rejects(store.applyOps('c', [{ op: 'nope' }]), error => error.code === 'INVALID_DATA');
  await assert.rejects(store.queryViewport('missing', box(0, 0, 1, 1)), error => error.code === 'NOT_FOUND');
  assert.equal((await store.queryViewport('c', box(0, 0, 50, 50))).length, 2);

  // 删除后迟到的新增不会复活。
  await store.applyOps('c', [{ op: 'delete', elementId: 'b', version: '2@t' }]);
  assert.deepEqual(plain(await store.applyOps('c', [{ op: 'add', element: el('b', box(0, 0, 10, 10)) }])), { applied: 0, ignored: 1 });
  // 先收到删除、后收到新增（另一台设备）：同样不复活。
  await store.applyOps('c', [{ op: 'delete', elementId: 'late', version: '3@t' }]);
  assert.deepEqual(plain(await store.applyOps('c', [{ op: 'add', element: el('late', box(0, 0, 1, 1)) }])), { applied: 0, ignored: 1 });

  // 非笔画元素可更新，同版本忽略。
  await store.applyOps('c', [{ op: 'add', element: el('t', box(0, 0, 1, 1), 'a', 'text') }]);
  assert.deepEqual(plain(await store.applyOps('c', [{ op: 'update', element: { ...el('t', box(0, 0, 2, 2), 'a', 'text'), version: '9@t' } }])), { applied: 1, ignored: 0 });
  assert.deepEqual(plain(await store.applyOps('c', [{ op: 'update', element: { ...el('t', box(0, 0, 3, 3), 'a', 'text'), version: '9@t' } }])), { applied: 0, ignored: 1 });

  assert.equal((await store.listCanvases())[0].title, '画布');
  await store.deleteCanvas('c');
  assert.equal((await store.listCanvases()).length, 0);
  await assert.rejects(store.queryViewport('c', box(0, 0, 1, 1)), /不存在/);
});

test('笔型设置换算成笔画属性', () => {
  const NS = load('tools.js');
  const byKey = new Map(NS.PEN_TYPES.map(t => [t.key, t]));
  assert.equal(byKey.size, NS.PEN_TYPES.length, '预设键不可重复');
  for (const key of ['fountain', 'dynamic']) assert.equal(byKey.get(key).tool, NS.TOOL.PEN);
  assert.notDeepEqual(byKey.get('fountain').def, byKey.get('dynamic').def);
  for (const key of ['pencil', 'ballpoint', 'fineliner', 'brush', 'marker', 'crayon']) {
    assert.equal(byKey.get(key).tool, NS.TOOL[key.toUpperCase()]);
  }
  assert.ok(NS.PEN_TYPES.every(t => Object.values(NS.TOOL).includes(t.tool)));
  assert.ok(!NS.PEN_TYPES.some(t => t.tool === NS.TOOL.HIGHLIGHTER), '荧光笔单独一个按钮');

  const pen = byKey.get('calligraphy');
  assert.equal(NS.TOOL.CALLIGRAPHY, 6);
  assert.equal(NS.TOOL.ART_PEN_V1, 9);
  assert.equal(NS.TOOL.ART_PEN, 10);
  assert.equal(pen.name, '艺术钢笔');
  assert.equal(pen.tool, NS.TOOL.ART_PEN);
  assert.equal(byKey.get('fountain').name, '钢笔');
  assert.equal(byKey.get('fountain').tool, 0);
  const s = NS.penStyle(pen, pen.def, 0x2f6bdeff, { tilt: true, azimuth: false });
  assert.equal(s.style.flags, NS.FLAG.TILT | NS.FLAG.NIB);
  assert.equal(s.style.nibFlatness, 0.4);
  assert.ok(Math.abs(s.style.nibAngle - 15 * Math.PI / 180) < 1e-12);
  assert.equal(s.style.contrast, 0.35);
  assert.equal(s.style.speed, 0.45);
  assert.equal(s.gain, 0.48);

  const round = NS.penStyle(NS.PEN_TYPES[0], { ...NS.PEN_TYPES[0].def, flat: 0.01 }, 0x1b1f27ff);
  assert.equal(round.style.flags, 0, '扁平度很小时按圆头处理，不写扁笔尖');
  const fine = NS.PEN_TYPES.find(t => t.fixed);
  assert.equal(NS.penStyle(fine, { ...fine.def, sens: 0.9 }, 0).gain, 0, '针管笔粗细固定');
  assert.equal(NS.rgba(0xf2c94c73), 'rgba(242,201,76,0.451)');
});

test('内存画布存储：改名不改更新时间，名称去空白并限长', async () => {
  const NS = load('tools.js', 'memory-store.js');
  const store = NS.createMemoryCanvasStore();
  await store.createCanvas('c', '画布 1', 5);
  assert.equal(await store.renameCanvas('c', '  读书笔记 '), '读书笔记');
  const [info] = await store.listCanvases();
  assert.equal(info.title, '读书笔记');
  assert.equal(info.updatedAt, 5);
  await assert.rejects(store.renameCanvas('c', '  '), error => error.code === 'INVALID_DATA');
  await assert.rejects(store.renameCanvas('c', '字'.repeat(81)), error => error.code === 'INVALID_DATA');
  await assert.rejects(store.renameCanvas('missing', 'x'), error => error.code === 'NOT_FOUND');
});

test('导出：整张画布的笔画按层级读出，SVG 与编辑器观感一致', async () => {
  const NS = load('tools.js', 'memory-store.js', 'canvas-export.js');
  const store = NS.createMemoryCanvasStore();
  await store.createCanvas('c', '画布', 1);
  // 假的笔迹核心：payload 第一个字节当工具编号，轮廓是元素包围盒；第二个字节为 0 的当作损坏。
  const elements = new Map();
  const ink = {
    render: async payloads => payloads.map(p => {
      if (!p[1]) return null;
      const e = elements.get(p[2]);
      return { tool: p[0], color: p[0] === NS.TOOL.HIGHLIGHTER ? 0xf2c94c73 : 0x2f6bdeff, polygon: new Float32Array([e.minX, e.minY, e.maxX, e.minY, e.maxX, e.maxY, e.minX, e.maxY]) };
    }),
  };
  const add = (id, tool, bounds, z, ok = 1) => {
    elements.set(id.charCodeAt(0), bounds);
    return { op: 'add', element: { ...el(id, bounds, z), payload: new Uint8Array([tool, ok, id.charCodeAt(0)]) } };
  };
  assert.equal((await NS.collectStrokes(store, ink, 'c')).bounds, null, '空画布没有范围');
  await store.applyOps('c', [
    add('h', NS.TOOL.HIGHLIGHTER, box(-5000, 0, 0, 10), 'b'),
    add('p', NS.TOOL.PEN, box(10, 20, 30, 40), 'a'),
    add('x', NS.TOOL.PEN, box(1e6, 1e6, 1e6 + 1, 1e6 + 1), 'c', 0),
    { op: 'add', element: { ...el('t', box(0, 0, 1, 1), 'a', 'text') } },
  ], 2);
  const data = await NS.collectStrokes(store, ink, 'c');
  assert.equal(data.strokes.length, 2, '损坏的笔画和非笔画元素不导出');
  assert.deepEqual(plain(data.bounds), box(-5000, 0, 30, 40), '远处的笔画也在范围内');
  assert.deepEqual(plain(data.strokes.map(s => s.tool)), [NS.TOOL.PEN, NS.TOOL.HIGHLIGHTER], '从下到上');

  const svg = NS.toSvg(data, { margin: 10 });
  assert.match(svg, /width="5050" height="60" viewBox="0 0 5050 60"/);
  assert.match(svg, /<rect width="100%" height="100%" fill="#FFFDF8"\/>/);
  assert.match(svg, /<path d="M5020 30L5040 30L5040 50L5020 50Z" fill="#2f6bde"\/>/, '坐标平移到左上角，不透明的笔不写透明度');
  assert.match(svg, /fill="#f2c94c" fill-opacity="0\.451" style="mix-blend-mode:multiply"/, '荧光笔半透明、正片叠底');
  assert.throws(() => NS.toSvg({ strokes: [], bounds: null }), /空/);

  assert.equal(NS.exportFileStem(' 读书/笔记:1 '), '读书 笔记 1');
  assert.equal(NS.exportFileStem(''), '画布');
});

test('画布纸张：校验规整、内存存储保存与更换（不改更新时间）', async () => {
  const NS = load('tools.js', 'paper.js', 'memory-store.js');
  assert.deepEqual(plain(NS.normalizePaper({ kind: 'grid', background: '#ffffff', guide: '#c9cdd3', spacing: 24 })),
    { kind: 'grid', background: '#FFFFFF', guide: '#C9CDD3', spacing: 24 });
  for (const bad of [{ kind: 'hex', background: '#FFFFFF', guide: '#000000', spacing: 24 }, { kind: 'grid', background: 'white', guide: '#000000', spacing: 24 },
    { kind: 'grid', background: '#FFFFFF', guide: '#000000', spacing: 4 }, { kind: 'grid', background: '#FFFFFF', guide: '#000000', spacing: 12.5 }]) {
    assert.throws(() => NS.normalizePaper(bad), error => error.code === 'INVALID_DATA');
  }
  assert.deepEqual(plain(NS.paperOf({ paper: null })), plain(NS.DEFAULT_PAPER));
  assert.deepEqual(plain(NS.paperOf({ paper: { kind: '???' } })), plain(NS.DEFAULT_PAPER));
  const store = NS.createMemoryCanvasStore();
  await store.createCanvas('a', '画布', { kind: 'lines', background: '#fffbea', guide: '#b9d3f5', spacing: 28 }, 1);
  await store.createCanvas('b', '旧画布', 2);
  let list = await store.listCanvases();
  assert.equal(list.find(c => c.canvasId === 'a').paper.background, '#FFFBEA');
  assert.equal(list.find(c => c.canvasId === 'b').paper, null);
  await assert.rejects(store.createCanvas('c', 'x', { kind: 'grid', background: '#FFF', guide: '#000000', spacing: 24 }), error => error.code === 'INVALID_DATA');
  const saved = await store.setPaper('a', { kind: 'dots', background: '#1f2125', guide: '#5b5f66', spacing: 16 });
  assert.equal(saved.kind, 'dots');
  list = await store.listCanvases();
  assert.equal(list[0].canvasId, 'b', '换纸不算编辑');
  await assert.rejects(store.setPaper('missing', saved), error => error.code === 'NOT_FOUND');
});

test('画布图片：读取校验、旋转翻转的绘制和 SVG、导出按层级与笔画交错', async () => {
  const context = vm.createContext({ Uint8Array, Math, Number, Date, TextDecoder, TextEncoder, JSON });
  for (const f of ['tools.js', 'canvas-image.js']) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), context);
  const NS = context.MemoKeepCanvas;
  const enc = new TextEncoder();
  const image = meta => ({ elementId: 'i', kind: 'image', z: 'b', bounds: box(0, 0, 40, 20), payload: enc.encode(JSON.stringify(meta)), version: '1@t' });
  const src = 'data:image/png;base64,AAAA';
  assert.deepEqual(plain(NS.readImage(image({ src, nw: 4, nh: 2, flipX: 1, rot: 45 }))), { v: 1, src, nw: 4, nh: 2, flipX: true, flipY: false, rot: 0, extra: {} });
  assert.equal(NS.readImage(image({ src: 'https://example.com/a.png', nw: 1, nh: 1 })), null, '只接受内嵌的 data URL，不加载外部地址');
  assert.equal(NS.readImage({ ...image({}), payload: enc.encode('not json') }), null);
  // 旋转 90° 时包围盒 40×20 对应图片本身 20×40：以中心为原点画。
  const calls = [];
  const ctx = new Proxy({}, { get: (_, k) => (...a) => calls.push([k, ...a]), set: () => true });
  NS.drawCanvasImage(ctx, box(0, 0, 40, 20), { rot: 90, flipX: true, flipY: false }, { tag: 'img' });
  assert.deepEqual(calls.find(c => c[0] === 'translate').slice(1), [20, 10]);
  assert.deepEqual(calls.find(c => c[0] === 'scale').slice(1), [-1, 1]);
  assert.deepEqual(calls.find(c => c[0] === 'drawImage').slice(2), [-10, -20, 20, 40]);
  const svgText = NS.imageSvg(box(10, 10, 50, 30), { src, rot: 180, flipX: false, flipY: true }, 10, 10);
  assert.match(svgText, /translate\(20 10\) rotate\(180\) scale\(1 -1\)/);
  assert.match(svgText, /width="40" height="20"/);
  // 导出：图片解码后和笔画按层级排序。
  vm.runInContext(fs.readFileSync(path.join(dir, 'canvas-export.js'), 'utf8'), context);
  NS.loadImage = async () => ({ tag: 'img' });
  const store = { queryViewport: async () => [
    { ...el('s2', box(0, 0, 5, 5), 'c'), kind: 'stroke' }, image({ src, nw: 4, nh: 2 }), { ...el('s1', box(0, 0, 5, 5), 'a'), kind: 'stroke' }] };
  const ink = { render: async payloads => payloads.map(() => ({ polygon: [0, 0, 5, 0, 5, 5], tool: 0, color: 0xff })) };
  const data = await NS.collectStrokes(store, ink, 'c');
  assert.deepEqual(plain(data.layers.map(l => l.id)), ['s1', 'i', 's2']);
  assert.deepEqual(plain(data.bounds), box(0, 0, 40, 20));
});

test('拖动脑图前检查补页上限，不得只给部分节点补页', () => {
  const NS = load('canvas-pages.js');
  const pages = NS.createPages(null);
  const area = (a, b) => box(a * NS.PAGE_W, 0, (b + 1) * NS.PAGE_W - 1, 1);
  assert.ok(pages.canCover(area(0, 399)));
  assert.ok(!pages.canCover(area(1, 400)));
  assert.ok(!pages.canCover(area(-1001, -1000)));
  assert.ok(!pages.canCover(area(0, 1e12)));
  assert.equal(pages.size, 1);
});

test('画布布局：页面集合、补页、空位，布局校验与内存存储保存', async () => {
  const NS = load('tools.js', 'paper.js', 'memory-store.js', 'canvas-pages.js');
  const pages = NS.createPages(null);
  assert.equal(pages.size, 1, '旧画布只有 (0,0) 一页');
  assert.equal(pages.at(10, 10).c, 0);
  assert.equal(pages.at(-1, 10), null);
  assert.equal(pages.add(1, 0), true);
  assert.equal(pages.add(1, 0), false, '重复加页没有变化');
  assert.equal(pages.cover(box(-10, 10, 5, 20)), true, '内容落到纸外时自动补页');
  assert.equal(pages.has(-1, 0), true);
  assert.equal(pages.cover(box(0, 0, 5, 5)), false);
  assert.deepEqual(plain(pages.bounds()), box(-NS.PAGE_W, 0, 2 * NS.PAGE_W, NS.PAGE_H));
  assert.equal(pages.slots().length, 8, '一行 3 页：上下各 3 个、左右各 1 个空位');
  assert.deepEqual(plain(pages.toPages().sort()), [[-1, 0], [0, 0], [1, 0]]);

  assert.throws(() => NS.normalizeLayout({ pages: [] }), e => e.code === 'INVALID_DATA');
  assert.throws(() => NS.normalizeLayout({ pages: [[0, 0], [0, 0]] }), /页面重复/);
  assert.throws(() => NS.normalizeLayout({ pages: [[0, 0]], anchors: [{ id: 'a', name: '', wx: 0, wy: 0, z: 0 }] }), /定位点位置无效/);
  const clean = NS.normalizeLayout({ pages: [[0, 0]], anchors: [{ id: 'a', name: 'x', wx: 1, wy: 2, z: 1, extra: true }] });
  assert.deepEqual(plain(clean.anchors[0]), { id: 'a', name: 'x', wx: 1, wy: 2, z: 1, extra: true }, '不认识的字段保留');

  const store = NS.createMemoryCanvasStore();
  await store.createCanvas('c', '画布');
  assert.equal((await store.listCanvases())[0].layout, null);
  await store.setLayout('c', { pages: [[0, 0], [0, 1]], anchors: [] });
  assert.deepEqual(plain((await store.listCanvases())[0].layout), { pages: [[0, 0], [0, 1]], anchors: [] });
});

test('画布图片资源：按内容编号（与 Rust 版同为 SHA-256）、只存一份、元素只引用编号', async () => {
  const context = vm.createContext({ Uint8Array, Math, Number, Date, TextDecoder, TextEncoder, JSON, crypto: globalThis.crypto, atob: globalThis.atob });
  for (const f of ['tools.js', 'paper.js', 'memory-store.js', 'canvas-image.js']) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), context);
  const NS = context.MemoKeepCanvas;
  const png = Buffer.from('\x89PNG\r\n\x1a\nfake-png-bytes', 'latin1');
  const data = png.toString('base64');
  const expected = require('node:crypto').createHash('sha256').update(png).digest('hex');
  const store = NS.createMemoryCanvasStore();
  const a = await store.putAsset(data), b = await store.putAsset(data);
  assert.equal(a.assetId, expected);
  assert.deepEqual(plain(a), plain(b));
  assert.equal(a.mime, 'image/png');
  assert.deepEqual(plain(await store.getAsset(a.assetId)), { assetId: expected, mime: 'image/png', data });
  assert.equal(await store.getAsset('0'.repeat(64)), null);
  await assert.rejects(store.putAsset(Buffer.from('hello').toString('base64')), e => e.code === 'INVALID_DATA');
  const enc = new TextEncoder();
  const image = NS.readImage({ payload: enc.encode(JSON.stringify({ v: 2, asset: expected, nw: 4, nh: 2, rot: 270, extra: 1 })) });
  assert.deepEqual(plain(image), { v: 2, asset: expected, nw: 4, nh: 2, flipX: false, flipY: false, rot: 270, extra: { extra: 1 } });
  assert.deepEqual(plain(NS.imageMeta(image)), { v: 2, asset: expected }, '写回 payload 时只有编号，不带图片数据');
  assert.equal(NS.readImage({ payload: enc.encode(JSON.stringify({ v: 2, asset: '../x', nw: 1, nh: 1 })) }), null);
  assert.equal(await NS.imageDataUrl(image, id => store.getAsset(id)), `data:image/png;base64,${data}`);
});

test('新版本加的字段：布局、定位点、图片读进来再写回都不丢', () => {
  const context = vm.createContext({ Uint8Array, Math, Number, Date, TextDecoder, TextEncoder, JSON });
  for (const f of ['tools.js', 'paper.js', 'canvas-pages.js', 'canvas-image.js']) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), context);
  const NS = context.MemoKeepCanvas;
  const layout = plain(NS.normalizeLayout({ pages: [[0, 0]], mode: 'infinite', anchors: [{ id: 'a', name: 'x', wx: 1, wy: 2, z: 1, color: 'red' }] }));
  assert.equal(layout.mode, 'infinite');
  assert.equal(layout.anchors[0].color, 'red');
  assert.throws(() => NS.normalizeLayout({ pages: [[0, 0]], blob: 'x'.repeat(70 * 1024) }), /过大/);
  const id = 'a'.repeat(64);
  const meta = NS.readImage({ payload: new TextEncoder().encode(JSON.stringify({ v: 2, asset: id, nw: 4, nh: 2, crop: [0, 0, 1, 1] })) });
  assert.deepEqual(plain(meta.extra), { crop: [0, 0, 1, 1] }, '图片的未知字段留在 extra 里，编辑器写回时带上');
});

test('指针操作登记：cancelAll 放弃全部进行中的操作，close 只注销', () => {
  const NS = load('canvas-viewport.js');
  const sessions = NS.createSessions();
  const log = [];
  const drag = sessions.open('note-drag', () => log.push('drag'));
  sessions.open('image-hold', () => log.push('hold'));
  const done = sessions.open('image-drag', () => log.push('never'));
  done.close();
  assert.equal(sessions.has('image-hold'), true);
  assert.equal(sessions.has('image-drag'), false);
  sessions.cancelAll();
  assert.deepEqual(log, ['drag', 'hold']);
  drag.cancel();
  assert.deepEqual(log, ['drag', 'hold'], '已放弃的不再执行第二次');
  assert.equal(sessions.has('note-drag'), false);
});

test('工具栏、便利贴、图片模块各自注册到命名空间，便利贴格式定义仍可供导出使用', () => {
  const context = vm.createContext({ Uint8Array, Math, Number, Date, TextDecoder, TextEncoder, atob, btoa });
  for (const f of ['tools.js', 'canvas-viewport.js', 'canvas-toolbar.js', 'canvas-notes.js', 'canvas-image-edit.js', 'canvas-persistence.js', 'canvas-renderer.js', 'canvas-editor.js']) {
    vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), context);
  }
  const NS = context.MemoKeepCanvas;
  for (const name of ['mountToolbar', 'mountNotes', 'mountImageEditor', 'mountCanvasEditor', 'toolbarMarkup', 'readNote']) assert.equal(typeof NS[name], 'function', name);
  assert.match(NS.toolbarMarkup(), /mkc-toolbar/);
  const note = NS.readNote({ payload: new TextEncoder().encode(JSON.stringify({ text: 'hi', w: 10 })) });
  assert.equal(note.text, 'hi');
  assert.equal(note.w, 140, '宽度不小于最小值');
});

test('canvas flush retries the full batch and waits for the latest layout', async () => {
  const { createCanvasPersistence } = load('canvas-persistence.js');
  const batches = [], layouts = [], errors = [];
  let version = 1, release;
  const first = new Promise(resolve => { release = resolve; });
  const queue = createCanvasPersistence({
    canvasId: 'a', stats: {}, onError: error => errors.push(error),
    report() {}, active: () => false, readOnly: () => false, flushNotes() {}, onBlocked() {},
    layout: () => version, onLayout() {},
    store: {
      async applyOps(id, ops) {
        batches.push([id, Array.from(ops)]);
        if (batches.length === 1) throw new Error('busy');
      },
      async setLayout(id, layout) {
        layouts.push([id, layout]);
        if (layout === 1) await first;
      },
    },
  });
  try {
    await queue.enqueue(() => queue.write(['a']));
    assert.equal(queue.unsavedCount, 1);
    assert.equal(await queue.canLeaveDraft(), false);
    await queue.enqueue(() => queue.write(['b']));
    queue.saveLayout({ now: true });
    version++;
    queue.saveLayout();
    const flushed = queue.flush();
    release();
    assert.equal((await flushed).success, true);
    assert.deepEqual(batches, [['a', ['a']], ['a', ['a', 'b']]]);
    assert.deepEqual(layouts, [['a', 1], ['a', 2]]);
    assert.equal(errors.length, 1);
    assert.equal(queue.unsavedCount, 0);
  } finally { queue.dispose(); }
});

test('增量落笔复用待绘制帧，平移后按最新视口作画', () => {
  const frames = [], drawn = [], transforms = [];
  const api = { paintStroke: (_ctx, path) => drawn.push(path) };
  vm.runInNewContext(fs.readFileSync(path.join(dir, 'canvas-renderer.js'), 'utf8'), {
    MemoKeepCanvas: api, requestAnimationFrame: frame => frames.push(frame),
  });
  const shared = { view: { x: 0, y: 0, z: 1 }, dpr: 2 };
  const scene = {
    pages: new Map(), gesture: { active: true, repaint: () => drawn.push('frame') },
    dctx: { save() {}, restore() {}, setTransform: (...args) => transforms.push(args), beginPath() {}, clip() {} },
    report() {},
  };
  const renderer = api.createCanvasRenderer(shared, scene);
  renderer.drawDry();
  renderer.drawDryIncremental([{ path: 'queued' }]);
  assert.equal(frames.length, 1);
  assert.deepEqual(drawn, []);
  frames.shift()();
  renderer.drawDryIncremental([{ path: 'committed-during-zoom' }]);
  assert.deepEqual(drawn, ['frame'], '手势中的异步落笔不能画到带旧变换的图层');
  frames.shift()();
  scene.gesture.active = false;
  shared.view = { x: 3, y: 5, z: 4 };
  renderer.drawDryIncremental([{ path: 'new' }]);
  assert.deepEqual(drawn, ['frame', 'frame', 'new']);
  assert.deepEqual(transforms, [[8, 0, 0, 8, 6, 10]]);
});

test('便利贴防抖期间移出视口仍写入最后一次输入，失败后可重试', async () => {
  const node = () => ({
    dataset: {}, style: {}, events: {}, addEventListener(type, handler) { this.events[type] = handler; },
    appendChild() {}, remove() {}, querySelector: node, classList: { toggle() {} },
  });
  const context = vm.createContext({ document: { createElement: node }, TextEncoder, TextDecoder, setTimeout, clearTimeout });
  for (const file of ['canvas-persistence.js', 'canvas-notes.js']) {
    vm.runInContext(fs.readFileSync(path.join(dir, file), 'utf8'), context);
  }
  const api = context.MemoKeepCanvas, layer = node(), writes = [];
  const cache = new Map([['n', { element: el('n', box(0, 0, 200, 200), 'a', 'note'),
    note: { text: 'old', ink: [], w: 200, h: 200, mode: 'text' } }]]);
  let blocked = true, clock = 0;
  const queue = api.createCanvasPersistence({
    store: { async applyOps(id, ops) { if (blocked) throw new Error('busy'); writes.push(...ops); } },
    canvasId: 'a', stats: {}, report() {}, active: () => false, readOnly: () => false,
    flushNotes: () => notes.flush(), onBlocked() {}, onError() {},
  });
  const notes = api.mountNotes({
    root: { ...node(), querySelector: s => s.endsWith('world') ? layer : { getContext: () => ({}) } },
    cache, view: { x: 0, y: 0, z: 1 }, get visible() { return [...cache.values()]; },
    readJson: () => ({}), nextVersion: () => ++clock, putEntry: entry => cache.set('n', entry),
    enqueue: queue.enqueue, write: queue.write,
  });
  try {
    for (const value of ['new', '最新']) layer.events.input({ target: { value, closest: () => ({ dataset: { id: 'n' } }) } });
    assert.equal(notes.pendingCount, 1);
    cache.clear();
    notes.render();
    assert.equal((await queue.flush()).success, false);
    assert.equal(queue.unsavedCount, 1);
    blocked = false;
    assert.equal((await queue.flush()).success, true);
    assert.equal(writes.length, 1);
    assert.equal(api.readNote(writes[0].element).text, '最新');
    assert.equal(writes[0].element.version, 2);
  } finally { notes.destroy(); queue.dispose(); }
});

test('落笔计算和转换失败保留原任务，关闭及导出检查不能误报成功，重试不重复写入', async () => {
  const { createCanvasPersistence } = load('canvas-persistence.js');
  const writes = [], errors = [];
  const queue = createCanvasPersistence({
    store: { async applyOps(id, ops) { writes.push(...ops); }, verifyDraft: async () => true },
    canvasId: 'a', stats: {}, report() {}, active: () => false, readOnly: () => false,
    flushNotes() {}, onBlocked() {}, onError: error => errors.push(error),
  });
  let attempt = 0;
  try {
    queue.enqueuePrepared(async () => {
      if (++attempt === 1) throw new Error('commit');
      if (attempt === 2) throw new Error('render');
      return ['stroke'];
    }, ops => queue.write(ops));
    for (let i = 0; i < 2; i++) {
      assert.equal((await queue.flush()).success, false);
      assert.equal(queue.unsavedCount, 1);
      assert.equal(await queue.canLeaveDraft(), false);
      assert.deepEqual(writes, []);
    }
    assert.equal(errors.length, 1);
    assert.equal((await queue.flush()).success, true);
    assert.equal((await queue.flush()).success, true);
    assert.equal(queue.unsavedCount, 0);
    assert.deepEqual(writes, ['stroke']);
  } finally { queue.dispose(); }
});

test('并发保存只确认最新布局，等待期间产生的修改一并落盘', async () => {
  const { createCanvasPersistence } = load('canvas-persistence.js');
  const layouts = [], confirmed = [], writes = [];
  let version = 1, release;
  const gate = new Promise(resolve => { release = resolve; });
  const queue = createCanvasPersistence({
    canvasId: 'a', stats: {}, report() {}, active: () => false, readOnly: () => false,
    flushNotes() {}, onBlocked() {}, onError: assert.fail,
    layout: () => version, onLayout: value => confirmed.push(value),
    store: {
      async setLayout(id, value) {
        layouts.push(value);
        if (value === 1) await gate;
        if (value === 50) queue.enqueue(() => queue.write(['late']));
      },
      async applyOps(id, ops) { writes.push(...ops); },
    },
  });
  try {
    queue.saveLayout({ now: true });
    await Promise.resolve();
    const check = queue.flush();
    for (version = 2; version <= 50; version++) {
      queue.saveLayout({ now: true });
      assert.equal(check, queue.flush());
    }
    assert.equal(await queue.canLeaveDraft(), false);
    release();
    assert.equal((await check).success, true);
    assert.deepEqual(layouts, [1, 50]);
    assert.deepEqual(confirmed, [50]);
    assert.deepEqual(writes, ['late']);
    assert.equal(queue.unsavedCount, 0);
  } finally { queue.dispose(); }
});

test('新布局读取失败或校验期间又有修改时不能用旧草稿放行', async () => {
  const { createCanvasPersistence } = load('canvas-persistence.js');
  let broken = false, edit = false;
  const queue = createCanvasPersistence({
    canvasId: 'a', stats: {}, report() {}, active: () => false, readOnly: () => false,
    flushNotes() {}, onBlocked() {}, onError() {}, onLayout() {},
    layout() { if (broken) throw new Error('read'); return {}; },
    store: {
      async setLayout() { throw new Error('disk'); },
      async verifyDraft() { if (edit) queue.saveLayout(); return true; },
    },
  });
  try {
    await queue.saveLayout({ now: true });
    assert.equal(await queue.canLeaveDraft(), true);
    edit = true;
    assert.equal(await queue.canLeaveDraft(), false);
    broken = true;
    await queue.saveLayout({ now: true });
    assert.equal((await queue.flush()).success, false);
    edit = false;
    assert.equal(await queue.canLeaveDraft(), false);
  } finally { queue.dispose(); }
});

test('灵动笔独立调速，兼容旧设置与零响应，钢笔不受影响', () => {
  const ns = load('tools.js', 'canvas-toolbar.js');
  const pen = ns.PEN_TYPES.find(t => t.key === 'fountain');
  const dyn = ns.PEN_TYPES.find(t => t.key === 'dynamic');
  const style = (type, speed) => ns.penStyle(type, { ...type.def, speed }, 0).style;
  assert.equal(style(dyn).speed, 0.65);
  assert.equal(style(dyn, 0).speed, 0);
  assert.equal(style(pen, 1).speed, undefined);
  assert.match(ns.toolbarPopsMarkup(), /data-s="speed"/);
});

test('采集只存真实点，限制预测距离与时间，抬笔保留最后位置和压感', () => {
  const ns = load('tools.js', 'canvas-editor.js');
  const s = { raw: [0, 0, 0.5, 0, 0, 0], start: 30 };
  const pen = (x, t, pressure = 0.2) => ({ pointerType: 'pen', clientX: x, clientY: 20, timeStamp: t, pressure });
  const append = e => ns.appendInkSamples(s, e, { x: e.clientX - 10, y: 0 }, p => ({ x: p.x / 2, y: p.y }));
  append({ ...pen(20, 38), getCoalescedEvents: () => [pen(14, 34), pen(20, 38)],
    getPredictedEvents: () => [pen(24, 42), pen(32, 46)] });
  assert.deepEqual(s.raw, [0, 0, 0.5, 0, 0, 0, 2, 0, 0.2, 0, 0, 4, 5, 0, 0.2, 0, 0, 8]);
  assert.deepEqual(plain(s.predicted), [{ x: 7, y: 0 }]);
  append({ ...pen(22, 40, 0), getPredictedEvents: () => [pen(23, 54)] });
  assert.equal(s.predicted.length, 0);
  append({ ...pen(25, 43, 0), type: 'pointerup' });
  assert.deepEqual(s.raw.slice(-6), [7.5, 0, 0.2, 0, 0, 13]);
  append({ ...pen(25, 45, 0), type: 'pointerup' });
  assert.equal(s.raw.length, 30);
});

test('艺术钢笔预测时间只供预览使用，原地顿笔保留抬笔时间和最后压力', () => {
  const ns = load('tools.js', 'canvas-editor.js');
  const s = { raw: [0, 0, .5, 0, 0, 0], start: 10, style: { tool: ns.TOOL.ART_PEN } };
  const pen = { pointerType: 'pen', clientX: 6, clientY: 0, pressure: .75, timeStamp: 16 };
  const next = { ...pen, clientX: 8, timeStamp: 19 };
  const append = e => ns.appendInkSamples(s, e, { x: 6, y: 0 }, p => p);
  append({ ...pen, getPredictedEvents: () => [next] });
  assert.deepEqual(plain(s.predicted), [{ x: 8, y: 0, t: 9 }]);
  assert.equal(s.raw.at(-1), 6);
  append({ ...pen, type: 'pointerup', pressure: 0, timeStamp: 110 });
  assert.deepEqual(s.raw, [0, 0, .5, 0, 0, 0, 6, 0, .75, 0, 0, 100]);
  assert.equal(s.predicted.length, 0);
});

test('缺失起笔压感时只用近处首个有效轻压修正临时中压，不回改真压感或稳定笔段', () => {
  const ns = load('tools.js', 'canvas-editor.js');
  const stroke = () => ({ raw: [0, 0, .5, 0, 0, 0], start: 0, style: { zoom: 2 }, waitingPressure: true });
  const pen = (x, t, pressure) => ({ pointerType: 'pen', clientX: x, clientY: 0, timeStamp: t, pressure });
  const append = (s, e) => ns.appendInkSamples(s, e, { x: e.clientX, y: 0 }, p => ({ x: p.x / 2, y: 0 }));
  const light = stroke();
  append(light, { ...pen(2, 8, .12), getCoalescedEvents: () => [pen(1, 4, 0), pen(2, 8, .12)] });
  assert.deepEqual(light.raw, [0, 0, .12, 0, 0, 0, .5, 0, .12, 0, 0, 4, 1, 0, .12, 0, 0, 8]);
  append(light, pen(3, 12, .08));
  assert.equal(light.raw[2], .12);
  const dense = stroke();
  for (let i = 1; i <= 4; i++) append(dense, pen(i / 2, i, 0));
  append(dense, pen(3, 5, .08));
  assert.equal(dense.raw[2], .5);
  for (const e of [pen(1, 4, .5), pen(1, 4, .8), pen(1, 40, .1), pen(4, 4, .1)]) {
    const s = stroke();
    append(s, e);
    append(s, pen(2, e.timeStamp + 4, .08));
    assert.equal(s.raw[2], .5);
  }
});

test('只有稳定行笔才临时补点，转折、急停、提笔、预测折返和乱序时及时撤回', () => {
  const ns = load('tools.js', 'canvas-editor.js');
  const pen = (x, y, t, pressure = .5) => ({ pointerType: 'pen', clientX: x, clientY: y, timeStamp: t, pressure });
  const draw = (move, predicted) => {
    const s = { raw: [0, 0, .5, 0, 0, 0, 4, 0, .5, 0, 0, 4], start: 0, predicted: [{ x: 7, y: 0 }] };
    ns.appendInkSamples(s, { ...move, getPredictedEvents: () => predicted },
      { x: move.clientX, y: move.clientY }, p => p);
    assert.deepEqual(s.raw.slice(-6), [move.clientX, move.clientY, move.pressure || .5, 0, 0, move.timeStamp]);
    return plain(s.predicted);
  };
  const move = pen(8, 0, 8);
  assert.deepEqual(draw(move, [pen(10, 0, 12), pen(12, 0, 16), pen(14, 0, 20)]), [{ x: 10, y: 0 }, { x: 12, y: 0 }]);
  assert.deepEqual(draw(move, [pen(10, 2, 12), pen(12, 0, 16)]), [{ x: 10, y: 2 }]);
  for (const second of [pen(9, 0, 16), pen(10, 2, 16), pen(12, 0, 11)]) {
    assert.deepEqual(draw(move, [pen(10, 0, 12), second]), [{ x: 10, y: 0 }]);
  }
  for (const [real, next] of [
    [move, pen(6, 0, 12)], [pen(4, 4, 8), pen(4, 6, 12)], [pen(2, 0, 8), pen(1, 0, 12)],
    [pen(8, 0, 8, .1), pen(10, 0, 12)], [pen(8, 0, 48), pen(10, 0, 52)],
    [pen(4.1, 0, 8), pen(6, 0, 12)], [pen(4, 0, 8), pen(6, 0, 12)],
    [pen(8, 0, 4), pen(10, 0, 8)], [pen(8, 0, 8, 0), pen(10, 0, 12)],
  ]) assert.deepEqual(draw(real, [next]), []);
});

test('同帧连续移动只重绘一次，立即落笔、抬笔会取消排队的旧帧', () => {
  const queue = new Map();
  let id = 0, frames = 0, requests = 0;
  const ctx = vm.createContext({
    requestAnimationFrame(fn) { queue.set(++id, fn); return id; },
    cancelAnimationFrame(key) { queue.delete(key); },
  });
  for (const f of ['tools.js', 'canvas-renderer.js']) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx);
  const wctx = new Proxy({ clearRect() { frames++; } }, { get: (obj, k) => obj[k] || (() => {}) });
  const shared = { view: { x: 0, y: 0, z: 1 }, active: { style: { width: 2 }, raw: [1, 1, 0.5, 0, 0, 0] } };
  const { drawWet } = ctx.MemoKeepCanvas.createCanvasRenderer(shared, {
    pages: {}, tools: { tool: "pen" }, wctx, committing: [], erasing: [], wet: { classList: { remove() {} } }, requestPreview() { requests++; },
  });
  for (let i = 0; i < 12; i++) drawWet();
  assert.equal(queue.size, 1);
  queue.get(1)(); queue.delete(1);
  assert.equal(requests, 1);
  drawWet();
  shared.active = null;
  drawWet(true);
  assert.equal(queue.size, 0);
  assert.equal(frames, 2);
});

function wetInkFixture(ink) {
  const frames = new Map(), tasks = [], cleared = [], clips = [], requests = [];
  let next = 0, depth = 0, now = 0, paints = 0;
  const ctx = vm.createContext({
    document: { createElement: () => ({ getContext: () => ({ fillRect() {} }) }) },
    Path2D: class { moveTo() {} lineTo() {} closePath() {} },
    performance: { now: () => now },
    requestAnimationFrame(fn) { frames.set(++next, fn); return next; },
    cancelAnimationFrame(id) { frames.delete(id); },
    queueMicrotask(fn) { tasks.push(fn); },
  });
  for (const f of ['tools.js', 'canvas-renderer.js']) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx);
  const wctx = new Proxy({
    save() { depth++; }, restore() { depth--; },
    stroke() { paints++; }, fill() { paints++; },
    clearRect(...rect) { cleared.push(rect); },
    rect(...rect) { clips.push(rect); },
  }, { get: (obj, k) => obj[k] ?? (() => {}) });
  const stroke = { style: { width: 3, color: 0x2266cc88, tool: 0 }, gain: 1, raw: [30, 50, 0.4, 0, 0, 0], shown: 0, predicted: [] };
  const shared = { width: 400, height: 300, dpr: 2, view: { x: 10, y: -5, z: 1.5 }, active: stroke };
  const scene = {
    ink, pages: {}, tools: { tool: 'pen' }, wctx, committing: [], erasing: new Set(),
    wet: { width: 800, height: 600, classList: { remove() {} } },
    requestPreview() { requests.push(stroke.raw.length / 6); },
  };
  const api = ctx.MemoKeepCanvas.createCanvasRenderer(shared, scene);
  api.drawWet(true);
  requests.length = cleared.length = 0;
  return { ...api, frames, cleared, clips, stroke, shared, scene, requests,
    move(x, y = 50) { stroke.raw.push(x, y, 0.45, 0, 0, stroke.raw.length); api.moveTip(); },
    tasks() { while (tasks.length) tasks.shift()(); },
    frame(ms = 16) { now += ms; for (const [id, fn] of [...frames]) if (frames.delete(id)) fn(now); },
    paints: () => paints,
    depth: () => depth,
  };
}

test('首次移动同步显墨，同批后续点合并，跨任务突发输入在帧边界补齐', () => {
  const f = wetInkFixture();
  f.move(31);
  assert.equal(f.cleared.length, 1, '不等帧回调或预览');
  for (let x = 32; x <= 42; x++) f.move(x);
  assert.equal(f.cleared.length, 1);
  f.tasks();
  assert.deepEqual(f.requests, [13]);
  assert.equal(f.cleared.length, 2);
  for (let x = 43; x <= 46; x++) { f.move(x); f.tasks(); }
  assert.equal(f.cleared.length, 2);
  f.frame();
  assert.deepEqual(f.requests, [13], '同帧补画不再发送第二份完整笔画');
  assert.equal(f.cleared.length, 3);
  f.move(48); f.move(49); f.tasks(); f.frame();
  assert.deepEqual(f.requests, [13]);
  assert.equal(f.cleared.length, 4);
  assert.equal(f.clips.length, 0);
  assert.ok(f.cleared.every(([, , w, h]) => w < 100 && h < 50));
  f.frame();
  assert.deepEqual(f.requests, [13, 19], '停笔补齐最新采样');
  assert.equal(f.depth(), 0);
});

test('撤销预测点与 Worker 修正覆盖新旧轮廓，稳定前缀保持原样', () => {
  const f = wetInkFixture(), s = f.stroke;
  s.predicted = [{ x: 66, y: 52 }];
  f.move(60); f.tasks(); f.frame();
  s.predicted = [];
  s.path = {}; s.shown = 2;
  s.polygon = [29, 50, 56, 50, 60, 49, 60, 51, 56, 50, 29, 50];
  f.previewReady(s); f.frame();
  const [x, y, w, h] = f.cleared.at(-1);
  assert.ok(x <= 107 && x + w >= 218 && y <= 137 && y + h >= 146);
  // 长轮廓走笔尖裁剪，稳定前缀不能重复叠色。
  const prefix = Array.from({ length: 520 }, () => [29, 50]).flat();
  s.polygon = [...prefix, 56, 50, 60, 49, 60, 51, 56, 50, 29, 50];
  f.previewReady(s); f.frame();
  s.polygon = [...prefix, 56, 50, 77, 40, 76, 59, 56, 50, 29, 50];
  f.previewReady(s); f.frame();
  const [x2, y2, w2, h2] = f.clips.at(-1);
  assert.ok(x2 > 107 && x2 <= 188 && x2 + w2 >= 251);
  assert.ok(y2 <= 110 && y2 + h2 >= 167);
  assert.equal(f.depth(), 0);
});

test('Worker 忙时新增采样，停笔后补请求最新轮廓，完整回包不重复请求', () => {
  const f = wetInkFixture(), s = f.stroke;
  f.move(31); f.tasks(); f.frame();
  f.move(32); f.tasks(); f.frame();
  f.requests.length = 0;
  s.path = {}; s.shown = 2;
  s.polygon = [29, 50, 31, 49, 31, 51];
  const before = f.cleared.length;
  f.previewReady(s); f.frame();
  assert.equal(f.cleared.length, before, '不单独绘制落后的回包');
  assert.deepEqual(f.requests, [3]);
  s.shown = 3;
  s.polygon = [29, 50, 32, 49, 32, 51];
  f.previewReady(s); f.frame();
  assert.deepEqual(f.requests, [3]);
  assert.equal(f.cleared.length, before + 1);
});

test('精确轮廓随下一次移动合画，停笔只补画一次，笔尖不降频', () => {
  const f = wetInkFixture(), s = f.stroke;
  for (let i = 0; i < 9; i++) {
    f.move(31 + i); f.tasks();
    assert.equal(f.cleared.length, i + 1);
    if (f.requests.at(-1) === s.raw.length / 6) {
      s.shown = f.requests.at(-1);
      s.path = {};
      s.polygon = [29, 50, 31 + i, 49, 31 + i, 51];
      f.previewReady(s);
    }
    f.frame();
    assert.equal(f.cleared.length, i + 1, '不为帧内回包另画一遍');
  }
  assert.deepEqual(f.requests, [2, 4, 6, 8, 10]);
  f.frame(); f.frame();
  assert.equal(f.cleared.length, 10);
  assert.equal(f.frames.size, 0);
  assert.equal(f.depth(), 0);
});

test('慢速输入不跳过精确预览，销毁后取消待补画轮廓', () => {
  const f = wetInkFixture(), s = f.stroke;
  f.move(31); f.tasks(); f.frame(35);
  f.move(32); f.tasks();
  assert.deepEqual(f.requests, [2, 3]);
  s.path = {}; s.shown = 3; s.polygon = [29, 50, 32, 49, 32, 51];
  f.previewReady(s); f.frame();
  f.disposeWet(); f.frame();
  assert.equal(f.cleared.length, 2);
  assert.equal(f.frames.size, 0);
});

test('小笔画擦除完整旧范围，覆盖撤回的预测点和超出原始点的精确轮廓', () => {
  const f = wetInkFixture(), s = f.stroke;
  s.predicted = [{ x: 64, y: 45 }];
  f.move(32); f.tasks(); f.frame();
  s.predicted = [];
  s.shown = 2; s.path = {}; s.polygon = [26, 50, 35, 39, 35, 66];
  f.previewReady(s); f.frame();
  const [x, , w] = f.cleared.at(-1);
  assert.ok(x + w >= 20 + 3 * 64);
  f.move(33); f.tasks();
  const [left, top, width, height] = f.cleared.at(-1);
  assert.ok(left <= 20 + 3 * 26 - 2 && left + width >= 20 + 3 * 35 + 2);
  assert.ok(top <= -10 + 3 * 39 - 2 && top + height >= -10 + 3 * 66 + 2);
  assert.equal(f.clips.length, 0);
  assert.equal(f.depth(), 0);
});

test('笔画从屏外进入视口仍然绘制，范围扩大后切回笔尖裁剪', () => {
  const f = wetInkFixture();
  f.stroke.raw[0] = -70;
  f.drawWet(true);
  const before = f.paints();
  f.move(140, 160); f.tasks(); f.frame();
  assert.ok(f.paints() > before);
  assert.equal(f.clips.length, 0);
  f.move(145, 162); f.tasks(); f.frame();
  assert.equal(f.clips.length, 1);
  assert.deepEqual(f.cleared.at(-1), f.clips.at(-1));
  assert.equal(f.depth(), 0);
});

test('结束或取消、切换笔画与销毁不会重放迟到的预览和移动', () => {
  for (const action of ['up', 'cancel', 'switch', 'destroy']) {
    const f = wetInkFixture();
    f.move(31); f.move(32);
    f.previewReady(f.stroke);
    if (action === 'destroy') f.disposeWet();
    else {
      f.shared.active = action === 'switch' ? { ...f.stroke, moved: false } : null;
      f.drawWet(action !== 'cancel');
    }
    f.tasks(); f.frame();
    const n = f.cleared.length;
    f.previewReady(f.stroke); f.tasks(); f.frame();
    assert.equal(f.cleared.length, n);
    assert.equal(n, action === 'destroy' ? 1 : 2);
    assert.equal(f.frames.size, 0);
  }
});

test('缩放、画布尺寸和待提交图层变化后回退全层绘制', () => {
  for (const change of [f => f.shared.view.z++, f => f.shared.width++, f => f.shared.dpr++,
    f => f.scene.committing.push({ ...f.stroke }), f => { f.scene.hover = { x: 0, y: 0 }; }]) {
    const f = wetInkFixture();
    change(f); f.move(39); f.tasks(); f.frame();
    assert.deepEqual(f.cleared, [[0, 0, f.shared.width, f.shared.height]]);
    assert.equal(f.clips.length, 0);
    assert.equal(f.depth(), 0);
  }
});

test('落库或取消清空湿墨后，平移与下一次落笔不重复清屏，悬停仍会清除', () => {
  const f = wetInkFixture({ livePreview: () => [29, 49, 31, 49, 30, 51] });
  f.shared.active = null;
  f.scene.committing.push(f.stroke);
  f.drawWet(true);
  f.scene.committing.pop();
  f.drawWet(true);
  assert.equal(f.cleared.length, 1, '落库时清除上一笔');
  f.shared.view.x++;
  f.drawWet(); f.frame();
  const before = f.paints();
  f.shared.active = { ...f.stroke };
  f.drawWet(true);
  assert.equal(f.paints(), before + 1, '下一笔立即显墨');
  assert.equal(f.cleared.length, 1);
  f.shared.active = null;
  f.drawWet(); f.frame();
  f.drawWet(true);
  assert.equal(f.cleared.length, 2, '取消只清一次');
  Object.assign(f.scene.tools, { tool: 'eraser', eraser: { size: 16 } });
  f.scene.hover = { x: 25, y: 30 };
  f.drawWet(true);
  f.scene.hover = null;
  f.drawWet(true);
  assert.deepEqual(f.cleared.at(-1), [0, 0, f.shared.width, f.shared.height]);
});

test('上一笔保存期间仍局部更新，裁剪内按原顺序补回相交的半透明笔迹', () => {
  const triangle = x => [x - 1, 49, x, 51, x + 1, 49];
  const f = wetInkFixture({ livePreview: ({ points }) => triangle(points.at(-6)) });
  const pending = x => ({ ...f.stroke, raw: [x, 50, 0.5, 0, 0, 0], polygon: triangle(x), path: { x } });
  const a = pending(31), b = pending(40), distant = pending(120);
  f.scene.committing.push(a, distant, b);
  f.drawWet(true);
  f.cleared.length = 0;
  const fills = [];
  f.scene.wctx.fill = path => fills.push(path);
  f.move(42);
  assert.deepEqual(fills, [a.path, b.path, f.stroke.path], '首动立即画，跳过不相交的待提交笔迹');
  f.tasks(); f.frame();
  fills.length = 0;
  f.move(45); f.tasks(); f.frame();
  assert.deepEqual(fills, [b.path, f.stroke.path]);
  assert.deepEqual(f.cleared, f.clips, '只能在清除区域内重画，避免重复叠色');
  assert.equal(f.cleared.length, 2);
  assert.ok(f.cleared.every(([, , w, h]) => w < 100 && h < 50));
  assert.equal(f.depth(), 0);
  f.scene.committing.length = 0;
  f.drawWet(true);
  assert.deepEqual(f.cleared.at(-1), [0, 0, f.shared.width, f.shared.height], '落库后移除旧湿墨');
});

test('连写队首交接时只补回相交的笔迹，不重画远处正在写的笔尖', () => {
  const f = wetInkFixture({ livePreview: ({ points: [x] }) => [x - 1, 49, x, 51, x + 1, 49] });
  const pending = f.scene.committing;
  for (const x of [31, 130]) {
    pending.push(f.shared.active);
    f.shared.active = null;
    f.drawWet(true);
    f.shared.active = { style: f.stroke.style, gain: 1, raw: [x, 50, 0.5, 0, 0, 0], shown: 0, predicted: [] };
    f.drawWet(true);
  }
  const fills = [];
  f.scene.wctx.fill = path => fills.push(path);
  f.cleared.length = f.clips.length = 0;
  pending.shift();
  f.drawWet(true);
  assert.deepEqual(fills, [pending[0].path]);
  assert.deepEqual(f.cleared, f.clips);
  assert.equal(f.cleared.length, 1);
  assert.ok(f.cleared[0][2] < 100);
  assert.equal(f.depth(), 0);
});

test('实时笔尖直接复用 WASM 的笔压、方向、速度、收尖和提交轮廓', async () => {
  const wasm = await import(path.join(dir, '../vendor/memokeep-ink/memokeep_ink_wasm.js'));
  wasm.initSync({ module: fs.readFileSync(path.join(dir, '../vendor/memokeep-ink/memokeep_ink_wasm_bg.wasm')) });
  const { createInkCore } = await import(path.join(dir, 'ink-core.js'));
  const handle = createInkCore(wasm);
  const ns = load('tools.js');
  const configs = ns.PEN_TYPES.map(t => ns.penStyle(t, t.def, ns.COLORS[0]));
  const pen = ns.PEN_TYPES[0];
  for (const size of [1.2, 1.5]) configs.push(ns.penStyle(pen, { ...pen.def, size, sens: 0.05, stab: 0.5 }, ns.COLORS[0]));
  configs.push({ style: ns.HIGHLIGHTER, gain: 0, stabilization: 0.45 });
  for (const config of configs) for (const p of [0.12, 0.5, 0.9]) for (const dt of [2, 16]) {
    const f = wetInkFixture({ livePreview: request => handle(request).result.polygon });
    const s = Object.assign(f.stroke, config, { tolerance: 0.5, shown: 0, raw: [] });
    for (let i = 0; i < 51; i++) s.raw.push(i * 2, 0, p, 0, 0, i * dt);
    f.moveTip();
    assert.equal(s.shown, 51, '首动同任务得到轮廓');
    const request = { ...config, minDistance: s.tolerance, points: Float64Array.from(s.raw) };
    assert.deepEqual(s.polygon, handle({ ...request, op: 'preview' }).result.polygon);
    const { strokes } = handle({ ...request, op: 'commit' }).result;
    const saved = wasm.outlineBytes(strokes[0].bytes);
    const height = poly => Math.max(...poly.filter((_, i) => i % 2)) * 2;
    assert.ok(Math.abs(height(saved) - height(s.polygon)) < 0.05, '仅允许编码量化误差');
    f.tasks(); f.frame(); f.frame();
    assert.deepEqual(f.requests, [], '完整轮廓不再发送重复预览');
    assert.equal(f.frames.size, 0);
    if (s.style.tool === ns.TOOL.ART_PEN) {
      const wet = s.polygon;
      f.shared.active = null;
      s.finishTip = true;
      f.scene.committing.push(s);
      f.drawWet(true);
      assert.notDeepEqual(s.polygon, wet, '抬笔没有新坐标也要完成收锋');
      assert.deepEqual(s.polygon, handle({ ...request, op: 'preview', style: { ...s.style, finished: true } }).result.polygon);
      assert.ok(saved.every((v, i) => Math.abs(v - s.polygon[i]) < .025));
    }
  }
});

test('预测只参与临时绘制，撤回后精确替换，抬笔与提交清除上一笔范围', () => {
  const calls = [];
  const f = wetInkFixture({ livePreview({ points }) {
    calls.push(Array.from(points));
    return [29, 48, points.at(-6), 50, 31, 52];
  } });
  const s = f.stroke;
  s.predicted = [{ x: 66, y: 50 }];
  f.move(40); f.tasks();
  assert.equal(calls.at(-1).at(-6), 66);
  assert.equal(s.raw.length, 12);
  assert.equal(s.raw.at(-6), 40);
  f.frame();
  s.predicted = [];
  f.move(45); f.tasks(); f.frame();
  assert.equal(s.shown, 3);
  assert.equal(s.tip, null);
  assert.ok(f.cleared.at(-1)[0] + f.cleared.at(-1)[2] >= 66 * 3 + 20);
  f.shared.active = null;
  f.scene.committing.push(s);
  f.drawWet(true);
  f.scene.committing.pop();
  f.drawWet(true);
  assert.ok(f.cleared.slice(-2).every(r => r[2] < f.shared.width));
  assert.equal(calls.length, 3);
});

test('长笔有界计算尾段，真实点和笔型标记不变，积压或初始化失败时仍即时显墨', () => {
  const lengths = [], flags = [];
  const f = wetInkFixture({ livePreview({ points, style }) {
    lengths.push(points.length / 6); flags.push(style.flags);
    return [29, 50, 31, 49, 31, 51];
  } });
  const s = f.stroke;
  s.style.flags = 8;
  for (let i = 1; i < 144; i++) s.raw.push(i, 50, 0.4, 0, 0, i);
  f.moveTip(); f.tasks(); f.frame();
  f.move(145); f.tasks(); f.frame();
  assert.deepEqual(lengths, [1, 144, 2]);
  assert.equal(flags.at(-1), 24);
  assert.equal(s.style.flags, 8);
  assert.equal(s.shown, 144);
  assert.deepEqual(f.requests, [145]);
  const count = f.paints();
  for (let i = 0; i < 150; i++) s.raw.push(150 + i, 50, 0.5, 0, 0, 150 + i);
  f.moveTip(); f.tasks();
  assert.ok(f.paints() > count);
  assert.equal(lengths.length, 3);
  assert.equal(s.raw.length, 295 * 6);
  assert.equal(s.tip, null);
  const fallback = wetInkFixture({ livePreview: () => undefined });
  fallback.move(42); fallback.tasks();
  assert.deepEqual(fallback.requests, [2]);
  assert.ok(fallback.paints() >= 2);
});

test('长艺术钢笔的接缝沿用速度和压力，预测及收锋仅处理未显示的笔尖', async () => {
  const wasm = await import(path.join(dir, '../vendor/memokeep-ink/memokeep_ink_wasm.js'));
  wasm.initSync({ module: fs.readFileSync(path.join(dir, '../vendor/memokeep-ink/memokeep_ink_wasm_bg.wasm')) });
  const { createInkCore } = await import(path.join(dir, 'ink-core.js'));
  const handle = createInkCore(wasm), ns = load('tools.js');
  const type = ns.PEN_TYPES.find(t => t.key === 'calligraphy');
  const calls = [];
  const f = wetInkFixture({ livePreview(request) {
    calls.push({ style: request.style, count: request.points.length / 6 });
    return handle(request).result.polygon;
  } });
  const s = Object.assign(f.stroke, ns.penStyle(type, type.def, ns.COLORS[0]), { tolerance: .5 });
  for (let i = 1; i < 144; i++) s.raw.push(30 + i, 50, .45, 0, 0, i * 4);
  f.moveTip(); f.tasks(); f.frame();
  for (let i = 144; i < 154; i++) s.raw.push(30 + i, 50, .45, 0, 0, i * 4);
  s.predicted = [{ x: 186, y: 50, t: 620 }];
  f.moveTip(); f.tasks(); f.frame();
  const { style, count } = calls.at(-1);
  assert.equal(style.history, 6);
  assert.equal(style.predicted, 1);
  assert.equal(count, 6 + 11 + 1);
  assert.ok(style.flags & ns.FLAG.CUT_START);
  const xs = () => s.tip.polygon.filter((_, i) => i % 2 === 0);
  assert.ok(Math.min(...xs()) > 171 && Math.max(...xs()) > 186);
  const raw = s.raw.slice();
  s.predicted = []; s.finishTip = true;
  f.shared.active = null; f.scene.committing.push(s); f.drawWet(true);
  assert.equal(calls.at(-1).style.finished, true);
  assert.equal(calls.at(-1).count, 6 + 11);
  assert.ok(Math.max(...xs()) < 185);
  assert.deepEqual(s.raw, raw);
  assert.equal(s.style.history, undefined);
  assert.equal(s.style.predicted, undefined);
});

test('长笔连续输入按帧更新笔尖，整笔预览限频，停笔或积压时及时补齐', () => {
  const f = wetInkFixture({ livePreview: ({ points }) => [30, 50, points.at(-6), 49, points.at(-6), 51] });
  const s = f.stroke;
  for (let i = 1; i < 144; i++) s.raw.push(i, 50, 0.4, 0, 0, i);
  f.moveTip(); f.tasks(); f.frame();
  const before = f.paints();
  for (let i = 0; i < 6; i++) {
    f.move(145 + i); f.tasks();
    assert.ok(f.paints() > before + i);
    f.frame();
  }
  assert.deepEqual(f.requests, [145, 150]);
  f.move(151); f.tasks(); f.frame();
  assert.deepEqual(f.requests, [145, 150]);
  f.frame();
  assert.deepEqual(f.requests, [145, 150, 151]);
  for (let i = 152; i <= 216; i++) f.move(i);
  f.tasks();
  assert.equal(f.requests.at(-1), 216);
  assert.equal(s.raw.length, 216 * 6);
});

test('短笔预测不重复请求 Worker，停顿后只对真实点请求一次修正', () => {
  const f = wetInkFixture({ livePreview: () => [29, 50, 35, 49, 35, 51] });
  f.stroke.predicted = [{ x: 35, y: 50 }];
  f.move(33); f.tasks(); f.frame();
  assert.deepEqual(f.requests, []);
  f.frame(); f.frame();
  assert.deepEqual(f.requests, [2]);
  assert.equal(f.stroke.raw.at(-6), 33);
});

test('图片禁写：预测点不越界，合并采样遇最近图片收笔，后续抬笔不会续画', () => {
  const ns = load('tools.js', 'canvas-editor.js');
  const images = [box(20, 0, 30, 10), box(5, 0, 10, 10)].map(bounds => ({ element: { bounds } }));
  const s = { raw: [0, 5, .5, 0, 0, 0], start: 0, images, style: { width: 2 } };
  const pen = x => ({ clientX: x, clientY: 5, timeStamp: x, pointerType: 'pen' });
  const append = e => ns.appendInkSamples(s, e, { x: e.clientX, y: 5 }, p => p);
  append({ ...pen(2), getPredictedEvents: () => [pen(6)] });
  assert.equal(s.predicted.length, 0);
  assert.equal(s.raw.at(-6), 2);
  append({ ...pen(40), getCoalescedEvents: () => [pen(3), pen(31), pen(40)] });
  assert.equal(s.raw.at(-6), 4);
  append({ ...pen(50), type: 'pointerup' });
  assert.equal(s.raw.at(-6), 4);
});
