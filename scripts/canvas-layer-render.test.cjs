const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup() {
  const draws = [], tasks = new Set();
  const ctx = {
    save() {}, restore() {}, setTransform() {}, beginPath() {}, rect() {}, clip() {}, fillRect() {},
    moveTo() {}, lineTo() {}, closePath() {}, fill() {}, translate() {}, scale() {}, rotate() {},
    measureText: text => ({ width: text.length * 10 }), fillText: text => draws.push(text),
    drawImage() { draws.push('image'); }, clearRect() { draws.length = 0; },
  };
  const canvas = { style: {}, getContext: () => ctx, toBlob: done => done({}) };
  const context = vm.createContext({ TextEncoder, TextDecoder, atob, crypto: { randomUUID: () => 'scratch' },
    document: { createElement: () => canvas },
    setTimeout(fn) { tasks.add(fn); return fn; }, clearTimeout(fn) { tasks.delete(fn); } });
  for (const file of ['tools', 'canvas-pages', 'canvas-layers', 'canvas-notes', 'canvas-image', 'canvas-export', 'canvas-overview']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas', file + '.js'), 'utf8'), context);
  }
  const api = context.MemoKeepCanvas;
  api.polygonPath = p => p;
  api.paintStroke = () => draws.push('stroke');
  api.loadImage = async meta => { assert.ok(meta.src, '隐藏图片不得解码'); return {}; };
  const ink = { render: async inputs => inputs.map(() => ({ polygon: [1, 1, 20, 1, 20, 20], color: 0x3563eeff })) };
  return { api, layers: api.createCanvasLayers(), ink, canvas, ctx, draws,
    tick() { for (const task of [...tasks]) if (tasks.delete(task)) task(); } };
}

const bounds = { minX: 0, minY: 0, maxX: 140, maxY: 100 };
const element = (elementId, z, kind, data = {}) => ({
  elementId, z, kind, bounds, payload: new TextEncoder().encode(JSON.stringify(data)),
});

test('PNG、SVG 和缩略图按图层混排图片、文本与笔迹，隐藏层在解码和计算边界前剔除', async () => {
  const { api, layers, ink, canvas, draws } = setup();
  const rows = [
    element('a', '0', 'stroke'),
    element('b', '9~L~base', 'image', { src: 'data:image/png;base64,AQ==' }),
    element('c', '1~L~fix', 'note', { style: 'textbox', text: '订正', w: 140, h: 100 }),
  ];
  const store = { queryViewport: async () => rows.slice(), getAsset() { assert.fail('不能读取隐藏层图片'); } };
  const initial = await api.collectStrokes(store, ink, 'c');
  assert.deepEqual([...initial.layers].map(e => e.id), ['b', 'a', 'c']);
  layers.move('fix', 2);
  layers.add('草稿');
  rows.push({ ...element('d', layers.stamp('2'), 'image', { asset: 'a'.repeat(64) }),
    bounds: { minX: 0, minY: 0, maxX: 1e6, maxY: 1e6 } });
  layers.toggleVisible(layers.active);
  const data = await api.collectStrokes(store, ink, 'c', { layers: layers.list });
  assert.equal(data.bounds.maxX, 140);
  assert.deepEqual([...data.layers].map(e => e.id), ['c', 'b', 'a']);
  const svg = api.toSvg(data);
  assert.match(svg, />订正<\/text>.*<image .*<path /);
  await api.toPng(data);
  api.drawThumbnail(canvas, data);
  assert.deepEqual(draws, ['订正', 'image', 'stroke', '订正', 'image', 'stroke']);
  layers.solo(layers.active);
  layers.toggleVisible(layers.active);
  assert.equal((await api.collectStrokes(store, ink, 'c', { layers: layers.list })).bounds, null);
});

test('整板预览只把当前可编辑便签交给 DOM，切层后无需重读即可恢复隐藏内容', async () => {
  const { api, layers, ink, canvas, draws, tick } = setup();
  const note = (id, z) => {
    const e = element(id, z, 'note', { style: 'textbox', text: id });
    return { element: e, note: api.readNote(e) };
  };
  const rows = [note('底图', '9~L~base'), note('作答', '6'), note('订正', '0~L~fix'),
    { element: element('s', '1', 'stroke'), path: {} }];
  const overview = api.createOverview({ layers, ink, canvas, pages: api.createPages(), busy: () => false,
    paper: () => ({ background: '#fff' }), store: { queryViewport: async () => rows }, render: e => e });
  await overview.load();
  tick();
  assert.deepEqual(draws, ['底图', 'stroke', '订正']);
  assert.deepEqual([...overview.notesIn(bounds)], [rows[1]]);
  layers.toggleVisible('answer');
  layers.move('fix', 2);
  overview.relayout();
  tick();
  assert.deepEqual(draws, ['订正', '底图']);
  assert.equal(overview.notesIn(bounds).length, 0);
  assert.equal(overview.entriesIn(bounds).length, 4);
  layers.toggleVisible('answer');
  layers.select('fix');
  overview.relayout();
  tick();
  assert.deepEqual(draws, ['底图', 'stroke', '作答']);
  assert.deepEqual([...overview.notesIn(bounds)], [rows[2]]);
  overview.remove(['底图']);
  tick();
  assert.deepEqual(draws, ['stroke', '作答']);
  overview.dispose();
});

test('当前层美化字随整板预览绘制且保留点选，删除后预览不残留', async () => {
  const { api, layers, ink, canvas, draws, tick } = setup();
  const entry = { element: element('word', '2', 'note'), note: { style: 'textbox', text: '识别',
    w: 100, h: 30, size: 24, foreground: '#252a36', handwriting: { font: 'serif' } } };
  const overview = api.createOverview({ layers, ink, canvas, pages: api.createPages(), busy: () => false,
    paper: () => ({ background: '#fff' }), store: { queryViewport: async () => [entry] }, render: e => e });
  await overview.load();
  tick();
  assert.deepEqual(draws, ['识别']);
  assert.deepEqual([...overview.notesIn(bounds)], [entry]);
  overview.remove(['word']);
  tick();
  assert.deepEqual(draws, []);
  assert.equal(overview.notesIn(bounds).length, 0);
  overview.dispose();
});

test('非编辑层便利贴的内嵌笔迹仅解码一次，完成后同时刷新干墨和手势预览', async () => {
  const { api, ink, ctx, draws } = setup();
  const e = element('n', '9~L~base', 'note', { text: '便签', ink: [{ b: 'AQ==', ox: 0, oy: 0 }] });
  const entry = { element: e, note: api.readNote(e) };
  let decodes = 0;
  const worker = { render(items) { decodes++; return ink.render(items); } };
  await Promise.all([1, 2].map(() => new Promise(done => api.paintLayerNote(ctx, entry, worker, done))));
  draws.length = 0;
  api.paintLayerNote(ctx, entry, worker);
  assert.equal(decodes, 1);
  assert.deepEqual(draws, ['便签', 'stroke']);
});
