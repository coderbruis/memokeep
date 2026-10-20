const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const bounds = { minX: -100, minY: 0, maxX: 100, maxY: 100 };
const triangle = [{ x: -100, y: 0 }, { x: 100, y: 0 }, { x: -100, y: 100 }];
const element = (elementId, z, kind, value = {}) => ({
  elementId, z, kind, bounds, payload: new TextEncoder().encode(JSON.stringify(value)),
});

function fixture(rows, { bytes = [20], blank = false } = {}) {
  const sizes = [], draws = [], clip = [], queries = [];
  const ctx = {
    save() {}, restore() {}, setTransform() {}, fillRect() {}, translate() {}, rotate() {}, scale() {},
    beginPath() {}, moveTo(x, y) { clip.push({ x, y }); }, lineTo(x, y) { clip.push({ x, y }); },
    closePath() {}, clip(rule) { assert.equal(rule, 'evenodd'); },
    measureText: text => ({ width: text.length * 10 }), fillText: text => draws.push(text),
    drawImage() { draws.push('image'); },
    getImageData() { return { data: new Uint32Array([0, blank ? 0 : 1]) }; },
  };
  const canvas = { getContext: () => ctx, toBlob(done, mime) {
    assert.equal(mime, 'image/png');
    sizes.push([this.width, this.height]);
    const size = bytes.shift();
    done(size && { size });
  } };
  class FileReader {
    readAsDataURL() { this.result = 'data:image/png;base64,AQ=='; this.onload(); }
  }
  const context = vm.createContext({ TextDecoder, TextEncoder, FileReader, document: { createElement: () => canvas } });
  for (const file of ['tools', 'canvas-notes', 'canvas-image', 'canvas-layers', 'canvas-export', 'canvas-edit-tools', 'canvas-cards']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas', file + '.js'), 'utf8'), context);
  }
  const api = context.MemoKeepCanvas;
  api.polygonPath = p => p;
  api.paintStroke = () => draws.push('stroke');
  api.loadImage = async meta => { assert.ok(meta.src, '隐藏层和圈外图片不应解码'); return {}; };
  const store = { queryViewport: async (id, region) => { queries.push({ id, region }); return rows.slice(); } };
  const ink = { render: async batch => batch.map(payload => JSON.parse(new TextDecoder().decode(payload))) };
  api.canvasInk = () => ink;
  const capture = options => api.captureCardRegion({ store, ink, canvasId: 'board', bounds, ...options });
  return { capture, api, queries, sizes, draws, clip, canvas, store };
}

test('制卡按世界坐标读取并裁剪套索，混排可见底图、笔迹、文本，排除圈外和隐藏层', async () => {
  const rows = [
    element('ink', '1', 'stroke', { polygon: [-20, 10, 10, 20, -30, 32] }),
    element('paper', '5~L~base', 'image', { src: 'data:image/png;base64,AQ==' }),
    element('text', '2~L~fix', 'note', { text: '订正', style: 'textbox', w: 200, h: 100 }),
    element('hidden', '2~L~private', 'image', { asset: 'a'.repeat(64) }),
    element('outside', '5', 'stroke', { polygon: [80, 80, 90, 80, 80, 90] }),
    { ...element('outsideImg', '3', 'image', { asset: 'b'.repeat(64) }),
      bounds: { minX: 60, minY: 60, maxX: 90, maxY: 90 } },
  ];
  const { capture, queries, sizes, draws, clip, canvas } = fixture(rows);
  const result = await capture({ polygon: triangle, layout: { layers: [{ id: 'private', visible: false }] } });
  assert.deepEqual(queries, [{ id: 'board', region: bounds }]);
  assert.deepEqual(draws, ['image', 'stroke', '订正']);
  assert.deepEqual([...result.elementIds], ['paper', 'ink', 'text']);
  assert.deepEqual(clip, triangle);
  assert.equal(result.dataUrl, 'data:image/png;base64,AQ==');
  assert.deepEqual(sizes, [[416, 216]]);
  assert.equal(canvas.width, 0);
});

test('矩形快照限制像素和 PNG 大小，超过上限时从原图重绘', async () => {
  const { capture, sizes, draws, clip } = fixture([element('s', '1', 'stroke', { polygon: [0, 0, 20, 0, 20, 20] })],
    { bytes: [2 * 1024 * 1024, 256] });
  await capture({ bounds: { minX: -10, minY: -10, maxX: 3990, maxY: 2990 } });
  assert.deepEqual(draws, ['stroke', 'stroke']);
  assert.equal(clip.length, 8);
  assert.ok(sizes[0][0] <= 1600 && sizes[0][0] * sizes[0][1] < 1.5e6);
  assert.ok(sizes[1][0] < sizes[0][0]);
});

test('查看答案时仅提示选区内可见内容的变化，保留原附件，不重新绘制快照', async () => {
  const rows = [
    element('ink', '1', 'stroke', { polygon: [-40, 10, 10, 20, -30, 32] }),
    element('text', '2', 'note', { text: '原文', style: 'textbox', w: 200, h: 100 }),
  ];
  const { capture, api, store, sizes } = fixture(rows);
  const info = { canvasId: 'board', generation: 1, layout: { layers: [{ id: 'fix', visible: false }] } };
  const source = { ...await capture({ layout: info.layout, polygon: triangle }), bounds, polygon: triangle,
    canvasId: 'board', generation: 1 };
  const changed = () => api.cardRegionChanged(store, info, source);
  rows.push(element('hidden', '3~L~fix', 'stroke', { polygon: [-40, 10, 10, 20, -30, 32] }));
  rows.push(element('outside', '4', 'stroke', { polygon: [80, 80, 90, 80, 80, 90] }));
  assert.equal(await changed(), false);
  rows[1].version = 'v2';
  assert.equal(await changed(), true);
  rows[1].version = '';
  info.layout.layers[0].visible = true;
  assert.equal(await changed(), true);
  info.layout.layers[0].visible = false;
  rows.shift();
  assert.equal(await changed(), true);
  info.generation = 2;
  assert.equal(await changed(), false);
  assert.equal(sizes.length, 1);
});

test('拒绝非法选区、空白、缺失图片和编码失败，避免落下无效答案', async () => {
  const { capture, queries } = fixture([]);
  await assert.rejects(capture({ polygon: triangle.slice(0, 2) }), /重新圈选/);
  await assert.rejects(capture({ bounds: { ...bounds, maxX: Infinity } }), /重新圈选/);
  assert.equal(queries.length, 0);
  await assert.rejects(capture(), /没有可见内容/);
  const note = element('note', '1', 'note', { text: '注释', style: 'textbox', w: 200, h: 100 });
  await assert.rejects(fixture([note], { blank: true }).capture(), /没有可见内容/);
  const missing = fixture([element('picture', '3', 'image', { asset: 'f'.repeat(64) })]);
  missing.api.loadImage = async () => null;
  await assert.rejects(missing.capture(), /未加载/);
  const failed = fixture([note], { bytes: [null] });
  await assert.rejects(failed.capture(), /生成快照失败/);
  assert.equal(failed.canvas.height, 0);
});
