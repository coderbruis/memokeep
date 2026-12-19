const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dir = path.join(__dirname, '../web/canvas');
function load(...files) {
  const context = vm.createContext({ Uint8Array, Math, Number, Date });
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
  assert.equal(NS.PEN_TYPES.length, 8);
  assert.equal(new Set(NS.PEN_TYPES.map(t => t.tool)).size, 8, '每种笔对应不同的工具编号');
  assert.ok(!NS.PEN_TYPES.some(t => t.tool === NS.TOOL.HIGHLIGHTER), '荧光笔单独一个按钮');

  const pen = NS.PEN_TYPES.find(t => t.key === 'calligraphy');
  const s = NS.penStyle(pen, pen.def, 0x2f6bdeff, { tilt: true, azimuth: false });
  assert.equal(s.style.flags, NS.FLAG.TILT | NS.FLAG.NIB);
  assert.equal(s.style.nibFlatness, 0.85);
  assert.ok(Math.abs(s.style.nibAngle - 40 * Math.PI / 180) < 1e-12);
  assert.equal(s.gain, 0.6);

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
  for (const f of ['tools.js', 'canvas-viewport.js', 'canvas-toolbar.js', 'canvas-notes.js', 'canvas-image-edit.js', 'canvas-editor.js']) {
    vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), context);
  }
  const NS = context.MemoKeepCanvas;
  for (const name of ['mountToolbar', 'mountNotes', 'mountImageEditor', 'mountCanvasEditor', 'toolbarMarkup', 'readNote']) assert.equal(typeof NS[name], 'function', name);
  assert.match(NS.toolbarMarkup(), /mkc-toolbar/);
  const note = NS.readNote({ payload: new TextEncoder().encode(JSON.stringify({ text: 'hi', w: 10 })) });
  assert.equal(note.text, 'hi');
  assert.equal(note.w, 140, '宽度不小于最小值');
});
