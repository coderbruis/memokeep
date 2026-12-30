const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup() {
  const draws = [], tasks = new Set();
  function canvas(name) {
    const ctx = {
      save() {}, restore() {}, setTransform() {}, beginPath() {}, closePath() {}, rect() {}, clip() {},
      clearRect() {}, fillRect() {}, moveTo() {}, lineTo() {}, roundRect() {},
      stroke(edge) { if (edge) draws.push([name, 'edge', edge.d]); },
      fill(path) { if (path) draws.push([name, 'ink', path]); },
      translate(x, y) { draws.push([name, 'move', x, y]); },
      measureText: text => ({ width: [...text].length * 10 }),
      fillText(text) { draws.push([name, 'text', text]); },
      getImageData() { return { data: new Uint32Array([0, 1]) }; },
    };
    return { style: {}, getContext: () => ctx, toBlob: done => done({ size: 100 }) };
  }
  const context = vm.createContext({
    TextEncoder, TextDecoder, atob, btoa,
    Path2D: class { constructor(d) { this.d = d; } },
    FileReader: class { readAsDataURL() { this.result = 'data:image/png;base64,AQ=='; this.onload(); } },
    document: { createElement: () => canvas('png') },
    setTimeout(task) { tasks.add(task); return task; }, clearTimeout(task) { tasks.delete(task); },
  });
  for (const file of ['tools', 'canvas-layers', 'canvas-pages', 'canvas-notes', 'canvas-edit-tools', 'canvas-cards',
    'canvas-mindmap-model', 'canvas-mindmap-render', 'canvas-export', 'canvas-overview', 'canvas-renderer']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas', file + '.js'), 'utf8'), context);
  }
  const api = context.MemoKeepCanvas, model = api.mindMapModel;
  api.polygonPath = polygon => polygon;
  const map = { v: 1, layout: 'both', nodes: [] };
  const root = model.add(map, { id: 'root', title: '中心<&>', sub: '说明', x: -30, y: 24 });
  const element = (elementId = 'mm', z = '1') => ({
    kind: 'mindmap', elementId, version: 'a', z, payload: model.payload(map), bounds: model.bounds(map),
  });
  const tick = () => { for (const task of [...tasks]) if (tasks.delete(task)) task(); };
  return { api, model, map, root, element, canvas, draws, tick };
}

test('只导出可见节点和连线，缩略图、PNG、SVG 一致，隐藏分支在解码和确定边界前排除', async () => {
  const { api, model, map, root, element, canvas, draws } = setup();
  const right = model.add(map, { id: 'a', parent: root.id, style: 'card', title: '右边', sub: '注释' });
  const left = model.add(map, { id: 'b', parent: root.id, title: '左边' });
  model.add(map, { id: 'c', parent: left.id, title: '已折叠', x: -2000, y: 0,
    w: 142, h: 64, ink: [{ b: 'AQ==', ox: 0, oy: 0 }] });
  left.folded = true;
  const rows = [element()];
  left.folded = false;
  rows.push(element('other', '1~L~fix'));
  const layout = { layers: [{ id: 'fix', visible: false }] };
  const data = await api.collectStrokes({ queryViewport: async () => rows }, { render() { assert.fail(); } }, 'c', layout);
  assert.equal(data.layers.length, 1);
  assert.equal(data.bounds.minX, left.x);
  assert.equal(data.bounds.maxX, right.x + right.w);
  const svg = api.toSvg(data);
  assert.match(svg, /中心&lt;&amp;&gt;/);
  assert.doesNotMatch(svg, /已折叠/);
  const edge = api.mindMapEdge(root, left);
  assert.ok(edge.startsWith(`M${root.x} ${root.y + root.h / 2} C`));
  assert.ok(svg.includes(edge));
  await api.toPng(data);
  api.drawThumbnail(canvas('list'), data);
  for (const name of ['png', 'list']) {
    assert.deepEqual(draws.filter(d => d[0] === name && d[1] === 'text').map(d => d[2]), ['中心<&>', '说明', '右边', '注释', '左边']);
    assert.equal(draws.filter(d => d[0] === name && d[1] === 'edge').length, 2);
  }
});

test('文字节点按实际可用宽度换行，手写节点加标题保留原迹，多个画面共用一次异步解码', async () => {
  const { api, model, map, root, element, canvas, draws } = setup();
  model.setText(root, '甲'.repeat(48), '乙');
  assert.equal(root.h, Math.ceil(24 + 3 * 14 * 1.35 + 3 + 15));
  const node = model.add(map, { id: 'a', parent: root.id, x: 100, y: 210, w: 142, h: 64,
    style: 'solid', ink: [{ b: 'AQ==', ox: 10, oy: 20 }] });
  model.setText(node, '笔迹标题很长的情况下需要避免覆盖到手写原迹');
  const entry = { map, element: element() };
  let count = 0;
  const ink = { async render(bytes) {
    count++;
    assert.equal(bytes[0][0], 1);
    return [{ tool: 0, color: 0x112233ff, polygon: [22, 30, 28, 37, 30, 35] }];
  } };
  const overlay = canvas('overlay');
  const ready = name => new Promise(done => api.paintLayerMindMap(canvas(name).getContext('2d'), entry, ink, done));
  await Promise.all([ready('dry'), ready('layer'), api.paintMindMapInk(overlay, node, ink, 2)]);
  const mindMap = await api.prepareMindMap(map, ink);
  assert.equal(count, 1);
  assert.equal(overlay.width, 284);
  assert.equal(overlay.height, 184);
  assert.deepEqual(draws.find(d => d[0] === 'overlay' && d[1] === 'move'), ['overlay', 'move', -10, 8]);
  draws.length = 0;
  api.paintLayerMindMap(canvas('dry').getContext('2d'), entry, ink);
  assert.deepEqual(draws.filter(d => d[1] === 'move').slice(-2), [['dry', 'move', 100, 182], ['dry', 'move', -10, 8]]);
  assert.equal(draws.filter(d => d[1] === 'ink').length, 1);
  const svg = api.toSvg({ bounds: entry.element.bounds, layers: [{ mindMap }] });
  assert.match(svg, /M12 38L18 45L20 43Z" fill="#112233"/);
  assert.match(svg, /…<\/text>/);
});

test('制卡截图纳入脑图及版本，查看时发现源图修改', async () => {
  const { api, element, draws } = setup();
  const row = element(), store = { queryViewport: async () => [row] };
  const info = { canvasId: 'board' }, bounds = row.bounds;
  const capture = await api.captureCardRegion({ store, bounds, ...info });
  assert.deepEqual([...capture.elementIds], ['mm']);
  assert.deepEqual([...capture.elementVersions], ['a']);
  assert.ok(draws.some(d => d[2] === '中心<&>'));
  const source = { ...info, ...capture, bounds };
  assert.equal(await api.cardRegionChanged(store, info, source), false);
  row.version = 'b';
  assert.equal(await api.cardRegionChanged(store, info, source), true);
});

test('损坏的手写原迹阻止导出和制卡生成不完整答案', async () => {
  const { api, model, map, root, element } = setup();
  model.add(map, { id: 'a', parent: root.id, w: 142, h: 64, ink: [{ b: 'AQ==', ox: 0, oy: 0 }] });
  const ink = { render: async () => [null] }, row = element();
  const store = { queryViewport: async () => [row] };
  await assert.rejects(api.collectStrokes(store, ink, 'board'), /手写笔迹无法读取/);
  await assert.rejects(api.captureCardRegion({ store, ink, canvasId: 'board', bounds: row.bounds }), /手写笔迹无法读取/);
});

test('迟到的手写解码不会覆盖最新节点，高倍率位图保持在内存上限内', async () => {
  const { api, canvas, draws } = setup();
  let complete;
  const overlay = canvas('overlay');
  const node = { w: 160, h: 80, ink: [{ b: 'AQ==', ox: 0, oy: 0 }] };
  const old = api.paintMindMapInk(overlay, node, { render: () => new Promise(done => { complete = done; }) });
  const row = { tool: 0, color: 0x112233ff, polygon: [22, 30, 28, 37, 30, 35] };
  await api.paintMindMapInk(overlay, { ...node, ink: node.ink.slice() }, { render: async () => [row] }, 100);
  complete([row]);
  await old;
  assert.equal(draws.filter(d => d[1] === 'ink').length, 1);
  assert.ok(overlay.width > node.w && overlay.width <= 4096 && overlay.width * overlay.height <= 4e6);
});

test('离开视口时卸载手写节点，迟到的原迹解码不再分配位图', async () => {
  const { api, canvas, draws } = setup();
  const overlay = canvas('overlay');
  overlay.isConnected = true;
  const node = { w: 180, h: 80, ink: [{ b: 'AQ==', ox: 0, oy: 0 }] };
  const pending = api.paintMindMapInk(overlay, node, { render: async () => [
    { tool: 0, color: 0x112233ff, polygon: [22, 30, 28, 37, 30, 35] },
  ] });
  overlay.isConnected = false;
  overlay.width = overlay.height = 0;
  await pending;
  assert.equal(overlay.width, 0);
  assert.deepEqual(draws, []);
});

test('整板预览缓存脑图，编辑时由浮层接管，隐藏批注不会随手势重现', async () => {
  const { api, map, element, canvas, draws, tick } = setup();
  let editing = false;
  const entry = { map, element: element() };
  const annotation = { element: { kind: 'stroke', elementId: 'a', z: '2~M~', bounds: entry.element.bounds }, path: 'a' };
  const overview = api.createOverview({
    layers: api.createCanvasLayers(), canvas: canvas('overview'), pages: api.createPages(), busy: () => false,
    paper: () => ({ background: '#fff' }), store: { queryViewport: async () => [entry, annotation] }, render: e => e,
    editingMindMap: () => editing, isMindAnnotationHidden: () => editing,
  });
  await overview.load();
  tick();
  const bounds = entry.element.bounds;
  assert.equal(overview.get('mm', 'a'), entry);
  assert.equal(overview.mindMapsIn(bounds).length, 0);
  assert.ok(draws.some(d => d[2] === '中心<&>'));
  assert.ok(draws.some(d => d[2] === 'a'));
  draws.length = 0;
  editing = true;
  overview.relayout();
  tick();
  assert.equal(overview.mindMapsIn(bounds)[0], entry);
  assert.equal(overview.mindMapsIn({ ...bounds, minX: 5000, maxX: 6000 }).length, 0);
  assert.deepEqual(draws, []);
  overview.remove(['mm']);
  assert.equal(overview.mindMapsIn(bounds).length, 0);
  assert.equal(overview.get('mm', 'a'), null);
  overview.put([entry]);
  assert.equal(overview.mindMapsIn(bounds)[0], entry);
  assert.equal(overview.get('mm', 'a'), entry);
  overview.dispose();
  assert.equal(overview.mindMapsIn(bounds), null);
});

test('脑图编辑时批注和高图层画在 DOM 上方，退出后恢复干墨层', () => {
  const { api, map, element, canvas, draws } = setup();
  const stroke = z => ({ path: z, color: 0x223344ff, element: { kind: 'stroke', z } });
  const shared = {
    width: 800, height: 600, dpr: 1, view: { x: 0, y: 0, z: 1 }, layers: api.createCanvasLayers(),
    visible: [stroke('0'), { element: element(), map }, stroke('1~M~'), stroke('2~L~fix')],
    editingMindMap: () => true,
  };
  const dry = canvas('dry'), aboveNotes = canvas('above');
  const renderer = api.createCanvasRenderer(shared, { dry, dctx: dry.getContext(), aboveNotes, pages: api.createPages(),
    paper: {}, gesture: { active: false }, report() {} });
  renderer.paintDry(1);
  assert.deepEqual(draws, [['dry', 'ink', '0'], ['above', 'ink', '1~M~'], ['above', 'ink', '2~L~fix']]);
  draws.length = 0;
  shared.visible.pop();
  renderer.drawDryIncremental([stroke('3~M~')]);
  assert.deepEqual(draws, [['above', 'ink', '3~M~']]);
  draws.length = 0;
  shared.isMindAnnotationHidden = entry => api.isMindAnnotation(entry.element);
  renderer.drawDryIncremental([stroke('4~M~')]);
  assert.deepEqual(draws, []);
  shared.editingMindMap = () => false;
  renderer.paintDry(1);
  assert.ok(draws.some(d => d[2] === '中心<&>'));
  assert.deepEqual(draws.filter(d => d[1] === 'ink'), [['dry', 'ink', '0']]);
});

test('屏外节点和分支无需绘制，跨屏连线即使两端都在屏外也保留', async () => {
  const { api, model, map, root, canvas, draws } = setup();
  model.add(map, { id: 'a', parent: root.id, x: 600, y: 24 });
  model.add(map, { id: 'b', parent: 'a', x: 900, y: 24 });
  const frame = await api.prepareMindMap(map);
  api.paintMindMap(canvas('dry').getContext(), frame, { minX: 300, maxX: 400, minY: 0, maxY: 120 });
  assert.deepEqual(draws, [['dry', 'edge', api.mindMapEdge(root, map.nodes[1])]]);
});
