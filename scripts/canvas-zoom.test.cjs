const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup() {
  const frames = new Map(), fills = [], clears = [], notes = [];
  let seq = 0;
  const context = vm.createContext({
    performance: { now: () => 500 },
    requestAnimationFrame(fn) { frames.set(++seq, fn); return seq; },
    cancelAnimationFrame(id) { frames.delete(id); },
  });
  for (const name of ['tools', 'canvas-viewport', 'canvas-renderer']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas', name + '.js'), 'utf8'), context);
  }
  const shared = { width: 768, height: 1004, dpr: 2, view: { x: 0, y: 0, z: 1 }, visible: [] };
  const dry = { width: 1536, height: 2008, style: {} }, layer = { style: {} };
  // 记录每次投影生效时的设备像素裁剪范围。模拟拼页超出视口的场景。
  const stack = [];
  let rect, clip = null, scale = 1;
  const dctx = {
    globalCompositeOperation: 'source-over',
    save() { stack.push({ clip, scale, fill: this.fillStyle, blend: this.globalCompositeOperation }); },
    restore() { ({ clip, scale, fill: this.fillStyle, blend: this.globalCompositeOperation } = stack.pop()); },
    setTransform(k) { scale = k; },
    clearRect(...args) { clears.push({ clip, args }); },
    beginPath() {}, stroke() {},
    rect(x, y, w, h) { rect = [x * scale, y * scale, w * scale, h * scale]; },
    clip() { clip = rect; },
    fillRect() { fills.push(clip); },
  };
  const scene = {
    dry, dctx, paper: { background: '#fff' }, anchors: [], zoomText: {},
    pages: { values: () => [{ x: 0, y: 0, w: 2304, h: 3072 }], rect: p => p, has: () => false },
    notes: { render() { notes.push(shared.view.z); }, paintInk() {} },
    images: { renderSel() {} }, report() {}, placePageAdds() {},
  };
  const api = context.MemoKeepCanvas;
  const renderer = api.createCanvasRenderer(shared, scene);
  const gesture = scene.gesture = api.createGestureView({
    view: shared.view, dry, layers: () => [layer], size: () => shared,
    overview: { paint() {}, hide() {} }, renderDry: renderer.paintDry,
  });
  const tick = () => { for (const [id, fn] of [...frames]) if (frames.delete(id)) fn(); };
  return { api, shared, dry, dctx, layer, gesture, renderer, tick, fills, clears, notes };
}

test('双指快拖连续错开一帧，沿指距方向来回移动和斜向移动均不缩放', () => {
  const { api } = setup();
  for (const dx of [-50, -24, 24, 40, 50]) {
    const at = t => ({ x: 100 + dx * t, y: 100 + 12 * t });
    const other = t => ({ x: 340 + dx * t, y: 100 + 12 * t });
    const b = other(0), scale = api.createPinchScale(at(0), b);
    assert.equal(scale(at(1), b, 0), null);
    for (let i = 1; i < 7; i++) assert.equal(scale(at(i + 1), other(i), i * 16), 1);
    assert.equal(scale(at(7), other(7), 128, true), 1);
  }
});

test('平移中自然指距缓慢漂移不累积，转为明确捏合后连续缩放', () => {
  const { api } = setup();
  const p = x => ({ x, y: 100 });
  const scale = api.createPinchScale(p(0), p(200));
  for (let i = 1; i <= 30; i++) assert.equal(scale(p(i * 5), p(200 + i * 6), i * 16), 1);
  assert.equal(scale(p(158), p(372), 500), 1);
  const crossing = scale(p(160), p(370), 516);
  assert.ok(crossing < 1 && crossing > .98, '越过阈值不能突然跳到实际指距比例');
  assert.equal(scale(p(207.5), p(322.5), 532), .5);
  assert.equal(scale(p(155), p(375), 548), 220 / 230, '缩放启动后反向缩放不应再受起步阈值干扰');
});

test('指距抖动不缩放，固定一指仍支持拉伸和快速松手，下一轮手势独立判定', () => {
  const { api } = setup(), p = y => ({ x: 100, y });
  for (const [span, wobble] of [[60, 12], [240, 18], [640, 30]]) {
    const a = p(0), scale = api.createPinchScale(a, p(span));
    assert.equal(scale(a, p(span + wobble), 0), 1);
    assert.equal(scale(a, p(span - wobble), 64, true), 1);
    const b = p(span * 2);
    assert.equal(scale(a, b, 80), null);
    assert.equal(scale(a, b, 120), 2);
    assert.equal(api.createPinchScale(a, p(span))(a, b, 0, true), 2);
  }
});

test('放大后跳过屏外预取内容，保留边缘笔迹、叠色顺序和荧光笔混合模式', () => {
  const { shared, dctx, renderer } = setup();
  Object.assign(shared.view, { x: -400, y: -800, z: 4 });
  const stroke = (path, x, y, tool = 0, color = 0xff0000ff) => ({
    path, tool, color, element: { bounds: { minX: x, minY: y, maxX: x + 1, maxY: y + 1 } },
  });
  shared.visible.push(
    stroke('left', 97, 210), stroke('top', 130, 197),
    stroke('edge', 98.75, 210), stroke('highlight', 120, 210, 2),
    stroke('normal', 120, 210), stroke('blue', 120, 210, 0, 0x0000ffff),
    stroke('bottom', 130, 452), { ...stroke(null, 293, 210), image: {} },
  );
  for (const k of [1, 2]) {
    const painted = [];
    dctx.fill = path => painted.push([path, dctx.fillStyle, dctx.globalCompositeOperation]);
    renderer.paintDry(k);
    assert.deepEqual(painted, [
      ['edge', 'rgba(255,0,0,1.000)', 'source-over'],
      ['highlight', 'rgba(255,0,0,1.000)', 'multiply'],
      ['normal', 'rgba(255,0,0,1.000)', 'source-over'],
      ['blue', 'rgba(0,0,255,1.000)', 'source-over'],
    ]);
  }
});

test('双指连续缩小只在低分辨率有效区域画投影，整张缓冲区先清空', () => {
  const { shared, gesture, tick, fills, clears, renderer } = setup();
  gesture.begin();
  shared.view.z = .5;
  gesture.frame();
  tick();
  shared.view.z = .34;
  gesture.frame();
  assert.deepEqual(fills[0], [0, 0, 768, 1004]);
  assert.deepEqual(clears[0], { clip: null, args: [0, 0, 1536, 2008] });
  gesture.end();
  renderer.flushDry();
  assert.equal(fills.length, 4);
  assert.equal(fills[2], null, '松手恢复全分辨率，不能残留半幅裁剪');
  assert.equal(clears[1].clip, null);
});

test('小幅放大和快速松手都同步还原图层，取消未执行的中途重画和旧帧', () => {
  for (const z of [1.08, 2, .4]) {
    const { shared, gesture, renderer, tick, dry, layer, clears, notes } = setup();
    gesture.begin();
    shared.view.z = z;
    gesture.frame();
    renderer.drawDry();
    gesture.end();
    renderer.flushDry();
    assert.equal(dry.style.transform, '');
    assert.equal(layer.style.transform, '');
    assert.deepEqual(notes, [z]);
    assert.equal(clears.length, 1);
    tick();
    assert.equal(clears.length, 1);
  }
});

test('双指连续移动使用缓存预览，停顿后只补画一次，松手取消尚未执行的重画', () => {
  const timers = new Map(), frames = new Map(), renders = [];
  let seq = 0;
  const context = vm.createContext({
    performance: { now: () => 500 },
    setTimeout(fn) { timers.set(++seq, fn); return seq; },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(fn) { frames.set(++seq, fn); return seq; },
    cancelAnimationFrame(id) { frames.delete(id); },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas/canvas-viewport.js'), 'utf8'), context);
  const view = { x: 0, y: 0, z: 1 };
  const gesture = context.MemoKeepCanvas.createGestureView({
    view, dry: { style: {} }, layers: () => [], size: () => ({ width: 768, height: 1024, dpr: 2 }),
    overview: { paint: () => true, hide() {} }, renderDry: k => renders.push([view.z, k]),
  });
  function run(queue) { for (const [id, fn] of [...queue]) if (queue.delete(id)) fn(); }
  gesture.begin();
  for (const z of [.6, .5, .45, .4]) {
    view.z = z;
    gesture.frame();
    run(frames);
  }
  assert.deepEqual(renders, []);
  assert.equal(timers.size, 1);
  run(timers); run(frames);
  assert.deepEqual(renders, [[.4, 1]]);
  view.z = 2;
  gesture.frame();
  gesture.end();
  assert.equal(timers.size, 0);
  run(frames);
  assert.equal(renders.length, 1);
});

test('整板预览复用同一张画布，负坐标拼页缩放只改变换，不再复制整屏', () => {
  let paint, clears = 0;
  const ctx = vm.createContext({ setTimeout(fn) { paint = fn; return 1; }, clearTimeout() {} });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas/canvas-overview.js'), 'utf8'), ctx);
  const c = {
    save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, setTransform() {}, fillRect() {},
    clearRect() { clears++; }, drawImage() { assert.fail('手势中不应复制整屏'); },
  };
  const canvas = { getContext: () => c, style: {} };
  const overview = ctx.MemoKeepCanvas.createOverview({
    canvas, busy: () => false, store: {}, paper: () => ({ background: '#fff' }),
    pages: { signature: () => 'pages', values: () => [], bounds: () => ({ minX: -1024, minY: -512, maxX: 3072, maxY: 1536 }) },
  });
  const view = { x: 10, y: 20, z: .25 };
  assert.equal(overview.paint(view), false);
  overview.relayout(); paint();
  assert.equal(canvas.width, 2048);
  assert.equal(canvas.height, 1024);
  assert.equal(overview.paint(view), true);
  assert.equal(canvas.style.transform, 'translate3d(-246px, -108px, 0) scale(0.5)');
  view.z = 2;
  overview.paint(view);
  assert.equal(canvas.style.transform, 'translate3d(-2038px, -1004px, 0) scale(4)');
  assert.equal(clears, 1);
  overview.hide();
  assert.equal(canvas.style.visibility, 'hidden');
  assert.equal(canvas.style.transform, '');
});

test('密集单页松手只复制原精度的新鲜预览，变更、跨页、图片和像素错位退回矢量', async () => {
  let paint;
  const ctx = vm.createContext({ setTimeout(fn) { paint = fn; return 1; }, clearTimeout() {} });
  for (const name of ['canvas-pages', 'canvas-overview']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas', name + '.js'), 'utf8'), ctx);
  }
  const api = ctx.MemoKeepCanvas, pages = api.createPages();
  let strokes = 0, copied = 0;
  const c = { save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, setTransform() {}, clearRect() {} };
  const canvas = { getContext: () => c, style: {} };
  const bounds = { minX: 40, minY: 42, maxX: 80, maxY: 90 };
  const rows = Array.from({ length: 1700 }, (_, i) => ({ element: { elementId: i, version: 1, bounds }, path: {} }));
  api.byLayer = (a, b) => a.elementId - b.elementId;
  api.paintStroke = () => strokes++;
  api.drawPaper = (_, paper, view, w, h) => {
    assert.equal(view.z, 1); assert.equal(w, 768); assert.equal(h, 1024);
  };
  const overview = api.createOverview({
    canvas, pages, dpr: () => 2, paper: () => ({}), busy: () => false,
    store: { queryViewport: async () => rows }, render: list => list,
  });
  const dst = { setTransform() {}, drawImage(src, x, y) {
    assert.equal(src, canvas); assert.deepEqual([x, y], [8, -10]); copied++;
  } };
  const copy = (view = {}, list = rows) => overview.copyPage(dst, { x: 4, y: -5, z: 1, ...view }, 2, list);
  await overview.load();
  assert.equal(copy(), false);
  paint();
  assert.deepEqual([canvas.width, canvas.height, strokes], [1536, 2048, 1700]);
  assert.equal(copy(), true);
  assert.equal(copy({ z: .99 }), false);
  assert.equal(copy({ x: 4.5 }), false);
  assert.equal(copy({}, rows.slice(1)), false);
  assert.equal(copy({}, [{ ...rows[0] }, ...rows.slice(1)]), false);
  assert.equal(copy({}, [{ image: {}, element: rows[0].element }, ...rows.slice(1)]), false);
  assert.deepEqual([copied, strokes], [1, 1700]);
  overview.put([{ ...rows[0], path: {} }]);
  assert.equal(copy(), false);
  paint();
  assert.equal(copy(), false);
  rows[0] = overview.get(0, 1);
  assert.equal(copy(), true);
  overview.relayout();
  assert.equal(copy(), false);
  paint();
  pages.add(1, 0);
  assert.equal(copy(), false);
  overview.dispose();
  assert.deepEqual([canvas.width, canvas.height], [0, 0]);
  assert.equal(copy(), false);
});

test('平移和放大只在露出新纸面时开启整板预览，回到覆盖区不反复切换', () => {
  let tick;
  const ctx = vm.createContext({ setTimeout(fn) { tick = fn; return 1; }, clearTimeout() {} });
  for (const name of ['canvas-pages', 'canvas-overview', 'canvas-viewport']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas', name + '.js'), 'utf8'), ctx);
  }
  const api = ctx.MemoKeepCanvas;
  const c = { save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, setTransform() {}, clearRect() {}, fillRect() {} };
  const canvas = { style: { visibility: 'hidden' }, getContext: () => c };
  const overview = api.createOverview({ canvas, busy: () => false, pages: api.createPages(), paper: () => ({}), store: {} });
  overview.relayout();
  tick();
  const view = { x: 0, y: 0, z: 1 };
  const gesture = api.createGestureView({
    view, overview, dry: { style: {} }, layers: () => [], size: () => ({ width: 768, height: 1004, dpr: 2 }),
  });
  gesture.begin();
  function check(x, y, z, visibility) {
    Object.assign(view, { x, y, z });
    gesture.frame();
    assert.equal(canvas.style.visibility, visibility);
  }
  check(6, 6, 1, 'hidden'); // 只露出桌面
  check(-1152, -1506, 4, 'hidden');
  check(0, -1, 1, 'visible'); // 下方露出 1px 纸面
  check(0, 0, 1, 'visible');
  gesture.end();
  assert.equal(canvas.style.visibility, 'hidden');
  Object.assign(view, { x: -1152, y: -1506, z: 4 });
  gesture.begin();
  check(0, 0, 1, 'visible');
  gesture.end();
  overview.dispose();
});

test('擦除后立即缩小先清除已删笔段，连续移动复用已清理的预览', () => {
  let tick, clears = 0, paths = 0;
  const ctx = vm.createContext({ setTimeout(fn) { tick = fn; return 1; }, clearTimeout() {} });
  for (const name of ['canvas-pages', 'canvas-overview']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas', name + '.js'), 'utf8'), ctx);
  }
  const api = ctx.MemoKeepCanvas;
  const c = {
    save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, setTransform() {}, fillRect() {},
    clearRect() { clears++; paths = 0; },
  };
  api.paintStroke = () => paths++;
  const canvas = { style: {}, getContext: () => c };
  const overview = api.createOverview({ canvas, busy: () => false, pages: api.createPages(), paper: () => ({}), store: {} });
  overview.put([{ element: { elementId: 'a', bounds: { minX: 340, minY: 20, maxX: 600, maxY: 80 } }, path: {} }]);
  tick();
  assert.equal(paths, 1);
  overview.remove(['a']);
  for (const z of [1.8, 1.5, 1]) {
    assert.equal(overview.paint({ x: 0, y: 0, z }), true);
    assert.deepEqual([clears, paths], [2, 0]);
  }
  overview.relayout();
  assert.equal(overview.paint({ x: 0, y: 0, z: .8 }), false);
  assert.equal(canvas.style.visibility, 'hidden');
  overview.dispose();
});

test('整板缩略图解码晚于增删改时，保留新笔迹、最新版本及删除结果', async () => {
  const ctx = vm.createContext({ setTimeout: () => 1, clearTimeout() {} });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas/canvas-overview.js'), 'utf8'), ctx);
  const entry = (elementId, version = '1') => ({ path: {}, element: { elementId, version, bounds: {} } });
  let finish, started;
  const decoding = new Promise(resolve => { started = resolve; });
  const overview = ctx.MemoKeepCanvas.createOverview({
    canvas: { getContext: () => ({}), style: {} }, pages: { bounds: () => ({}) },
    store: { queryViewport: async () => [] }, render: () => new Promise(resolve => { finish = resolve; started(); }),
  });
  const loading = overview.load();
  await decoding;
  overview.put([entry('new'), entry('edited', '2')]);
  overview.remove(['deleted']);
  finish([entry('edited'), entry('deleted'), entry('untouched')]);
  await loading;
  assert.ok(overview.get('new', '1'));
  assert.ok(overview.get('edited', '2'));
  assert.ok(overview.get('untouched', '1'));
  assert.equal(overview.get('deleted', '1'), null);
  overview.dispose();
});
