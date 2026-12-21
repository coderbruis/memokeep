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
  for (const name of ['canvas-viewport', 'canvas-renderer']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas', name + '.js'), 'utf8'), context);
  }
  const shared = { width: 768, height: 1004, dpr: 2, view: { x: 0, y: 0, z: 1 }, visible: [] };
  const dry = { width: 1536, height: 2008, style: {} }, layer = { style: {} };
  // 记录每次投影生效时的设备像素裁剪范围。模拟拼页超出视口的场景。
  const stack = [];
  let rect, clip = null, scale = 1;
  const dctx = {
    save() { stack.push({ clip, scale }); },
    restore() { ({ clip, scale } = stack.pop()); },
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
  return { shared, dry, layer, gesture, renderer, tick, fills, clears, notes };
}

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
    gesture.frame(true);
    run(frames);
  }
  assert.deepEqual(renders, []);
  assert.equal(timers.size, 1);
  run(timers); run(frames);
  assert.deepEqual(renders, [[.4, 1]]);
  view.z = 2;
  gesture.frame(true);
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
