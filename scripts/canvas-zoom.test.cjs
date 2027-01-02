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
  return { api, shared, scene, dry, dctx, layer, gesture, renderer, tick, fills, clears, notes };
}

test('预取便签后首次分层，局部刷新不会清掉修补区外的上层笔迹', () => {
  const { shared, scene, dry, dctx, renderer, tick, clears } = setup();
  const painted = [];
  const upper = { ...dctx, fill: path => painted.push(path) };
  scene.aboveNotes = { width: 0, height: 0, getContext: () => upper };
  shared.layers = { canEdit: e => !e.upper, aboveActive: e => e.upper };
  shared.visible.push(
    { note: {}, element: { bounds: { minX: 900, minY: 500, maxX: 990, maxY: 600 } } },
    { path: '订正', tool: 0, color: 0xff0000ff, element: { upper: true,
      bounds: { minX: 500, minY: 500, maxX: 600, maxY: 600 } } },
  );
  renderer.drawDryArea({ minX: 10, minY: 10, maxX: 50, maxY: 20 });
  tick();
  assert.deepEqual(clears[0].args, [0, 0, dry.width, dry.height]);
  assert.deepEqual(painted, ['订正']);
});

test('分屏切回迟到的单次位移分两步，微任务和同帧回调只前进一步，速度只取原始采样', () => {
  const { api } = setup();
  const view = { x: 71, y: -40, z: 1.1 };
  const pan = { lastAt: 0, vx: 0, vy: 0 }, raw = { ...pan };
  api.trackPan(raw, -21, 87, 50);
  api.movePan(view, pan, -21, 87, 50, true);
  assert.ok(api.advancePanStart(view, pan));
  assert.deepEqual(view, { x: 60.5, y: 3.5, z: 1.1 });
  assert.ok(api.advancePanStart(view, pan, 502));
  assert.equal(view.y, 3.5);
  assert.equal(api.advancePanStart(view, pan, 517), false);
  assert.deepEqual(view, { x: 50, y: 47, z: 1.1 });
  assert.equal(pan.start, null);
  assert.deepEqual([pan.vx, pan.vy, pan.lastAt], [raw.vx, raw.vy, raw.lastAt]);
});

test('起步补帧遇到间隔很短的回调，也要显示新位移，不能停一帧再跳两步', () => {
  const { api } = setup();
  const view = { x: 0, y: 0 }, pan = { lastAt: 0, vx: 0, vy: 0 };
  api.movePan(view, pan, 90, 0, 50, true);
  api.advancePanStart(view, pan, 50);
  assert.equal(view.x, 45);
  api.movePan(view, pan, 30, 2, 55);
  api.advancePanStart(view, pan, 55);
  assert.deepEqual(view, { x: 75, y: 2 });
  api.advancePanStart(view, pan, 56);
  assert.deepEqual(view, { x: 75, y: 2 });
  assert.equal(api.advancePanStart(view, pan, 67), false);
  assert.deepEqual(view, { x: 120, y: 2 });
});

test('延迟起步只补首批，续拖不积压，折返不会越过新目标', () => {
  const { api } = setup();
  function replay(deltas) {
    const view = { x: 0, y: 0 }, pan = { lastAt: 0, vx: 0, vy: 0 };
    return deltas.map((dx, i) => {
      const t = 50 + i * (1000 / 60);
      api.movePan(view, pan, dx, 0, t, i === 0);
      if (pan.start) api.advancePanStart(view, pan, t);
      return Math.round(view.x * 100) / 100;
    });
  }
  assert.deepEqual(replay([90, 30, 30, 30, 30]), [45, 90, 135, 180, 210]);
  assert.deepEqual(replay([90, -40, -30, -30]), [45, 50, 20, -10]);
  assert.deepEqual(replay([90, -90, -15]), [45, 0, -15]);
});

test('60Hz 和 120Hz 匀速续拖经过相同位置，转向直接跟手，长帧后不重播过期坐标', () => {
  const { api } = setup();
  for (const hz of [60, 120]) {
    const view = { x: 0, y: 0 }, pan = { lastAt: 0, vx: 0, vy: 0 };
    api.movePan(view, pan, 90, 0, 50, true);
    api.advancePanStart(view, pan, 50);
    for (let i = 1; i <= hz / 20; i++) {
      const t = 50 + i * 1000 / hz;
      api.movePan(view, pan, 1800 / hz, 5, t);
      api.advancePanStart(view, pan, t);
      assert.ok(Math.abs(view.x - (45 + 2700 * i / hz)) < 1e-6);
      assert.equal(view.y, 5 * i);
    }
    assert.equal(pan.start, null);
    api.movePan(view, pan, 90, 0, 150, true);
    api.advancePanStart(view, pan, 150);
    api.movePan(view, pan, 100, 0, 210);
    assert.equal(api.advancePanStart(view, pan, 210), false);
    assert.equal(view.x, 370);
  }
});

test('正常起步、慢移、长按和非触摸拖动直达，首批多个采样只补一次', () => {
  const { api } = setup();
  for (const [dx, time, touch] of [[60, 8, true], [42, 17, true], [10, 50, true], [40, 500, true], [80, 50, false]]) {
    const view = { x: 0, y: 0 }, pan = { lastAt: 0, vx: 0, vy: 0 };
    api.movePan(view, pan, dx, 0, time, touch);
    assert.equal(view.x, dx);
    assert.ok(!pan.start?.pending);
  }
  const view = { x: 0, y: 0 }, pan = { lastAt: 0, vx: 0, vy: 0 };
  api.movePan(view, pan, 4, 0, 5, true);
  api.movePan(view, pan, 60, 0, 38);
  assert.ok(api.advancePanStart(view, pan, 533));
  assert.equal(view.x, 32);
  assert.equal(api.advancePanStart(view, pan, 550), false);
  assert.equal(view.x, 64);
  api.movePan(view, pan, 50, 0, 88);
  assert.equal(view.x, 114);
});

test('首批已直接显示时，下一次输入间隔较长也不重新进入起步补偿', () => {
  const { api } = setup();
  for (const first of [4, 30]) {
    const view = { x: 0, y: 0 }, pan = { lastAt: 0, vx: 0, vy: 0 };
    api.movePan(view, pan, first, 0, 8, true);
    assert.equal(api.advancePanStart(view, pan), false);
    api.movePan(view, pan, 35, 0, 41);
    assert.equal(view.x, first + 35);
    assert.equal(pan.start, null);
  }
});

test('相同匀速轨迹按不同间隔派发，抬手速度和惯性位移保持一致', () => {
  const { api } = setup();
  function replay(steps) {
    const pan = { lastAt: 0, vx: 0, vy: 0 }, view = { x: 0, y: 0 };
    for (const ms of steps) api.trackPan(pan, 1.2 * ms, -.6 * ms, pan.lastAt + ms);
    const release = [pan.vx, pan.vy];
    for (const ms of steps) api.advanceInertia(view, pan, ms);
    return [...release, view.x, view.y, pan.vx, pan.vy];
  }
  const single = replay([50]);
  assert.ok(Math.abs(single[0] - 20 * (1 - .55 ** 3)) < 1e-8);
  replay([8, 8, 17, 17]).forEach((v, i) => assert.ok(Math.abs(v - single[i]) < 1e-8));
  const view = { x: 0, y: 0 }, velocity = { vx: 10, vy: -5 };
  api.advanceInertia(view, velocity, -1);
  assert.deepEqual(view, { x: 0, y: 0 });
  api.advanceInertia(view, velocity, 1000 / 60);
  assert.ok(Math.abs(view.x - 9.2) < 1e-8 && Math.abs(view.y + 4.6) < 1e-8);
});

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

test('双指同向加速时允许一指短暂落后，重复绘制不误缩放，之后仍能捏合', () => {
  const { api } = setup(), p = x => ({ x, y: 200 });
  for (const sign of [-1, 1]) {
    const b = p(440), scale = api.createPinchScale(p(200), b);
    assert.equal(scale(p(200 + sign * 40), b, 0), null);
    const first = p(200 + sign * 100), second = p(440 + sign * 40);
    assert.equal(scale(first, second, 16), 1);
    assert.equal(scale(first, second, 32), 1);
    assert.equal(scale(first, second, 80), 1);
    assert.equal(scale(p(200 + sign * 160), p(440 + sign * 100), 96), 1);
    assert.equal(scale(p(200 + sign * 160), p(440 + sign * 160), 112), 1);
    assert.equal(scale(p(230 + sign * 160), p(410 + sign * 160), 128), .75);
  }
});

test('双指轻移后连续加速不误判，真正持续拉开指距仍能缩放', () => {
  const { api } = setup(), p = x => ({ x, y: 200 });
  for (const steps of [[5, 45, 85], [10, 42, 120]]) {
    let b = p(440);
    const scale = api.createPinchScale(p(200), b);
    for (const [i, dx] of steps.entries()) {
      if (i) b = p(440 + steps[i - 1]);
      assert.equal(scale(p(200 + dx), b, 16 * i), 1);
    }
    assert.equal(scale(p(200 + steps[2]), p(440 + steps[2]), 48, true), 1);
  }
  const scale = api.createPinchScale(p(200), p(440));
  scale(p(210), p(490), 16);
  assert.ok(scale(p(220), p(540), 32) > 1.3);
});

test('双指同向斜移时持续拉开或收拢，不能一直停在平移状态', () => {
  const { api } = setup(), p = (x, y) => ({ x, y });
  for (const sign of [-1, 1]) {
    const scale = api.createPinchScale(p(100, 100), p(340, 100));
    let prev = 1;
    for (let i = 1; i <= 15; i++) {
      const x = 100 + 10 * i, y = 100 + 5 * i;
      const zoom = scale(p(x - sign * 2 * i, y), p(x + 240 + sign * 2 * i, y), i * 16);
      if (i >= 3) assert.ok(sign * (zoom - prev) > 0, '移动中倍率停住或回跳 ' + i);
      prev = zoom;
    }
    assert.equal(prev, 1 + sign * .25);
  }
});

test('明确对向捏合比单指抖动更早响应，固定一指的拉伸只等一帧', () => {
  const { api } = setup(), p = x => ({ x, y: 100 });
  const a = p(0), b = p(400);
  for (const direction of [-1, 1]) {
    const scale = api.createPinchScale(a, b);
    assert.equal(scale(p(-2 * direction), p(400 + 2 * direction), 0), 1);
    const start = scale(p(-6 * direction), p(400 + 6 * direction), 16);
    assert.ok((start - 1) * direction > 0 && Math.abs(start - 1) <= .03);
  }
  const stretch = api.createPinchScale(a, b), right = p(510);
  assert.equal(stretch(a, right, 0), null);
  assert.equal(stretch(a, right, 16), 510 / 400);
});

test('小幅缩放后立即回捏，不再卡在起步阈值内', () => {
  const { api } = setup(), p = x => ({ x, y: 100 });
  const scale = api.createPinchScale(p(0), p(240));
  const ratios = [12, 8, 4, 0, -4].map((step, i) => scale(p(-step), p(240 + step), i * 16));
  assert.equal(ratios[3], 1);
  assert.ok(ratios.every((r, i) => !i || r < ratios[i - 1]));
});

test('已缩放后平移，迟到一帧的另一指不引起倍率往返跳动，单指仍可继续缩放', () => {
  const { api } = setup(), p = x => ({ x, y: 200 });
  const scale = api.createPinchScale(p(200), p(440));
  const a = p(160), b = p(520);
  assert.equal(scale(a, b, 16), 1.5);
  const left = p(186), right = p(546);
  assert.equal(scale(left, b, 32), null);
  assert.equal(scale(left, right, 48), 1.5);
  const wider = p(570);
  assert.equal(scale(left, wider, 64), null);
  assert.equal(scale(left, wider, 81), 1.6);
  assert.equal(scale(left, p(594), 96, true), 1.7);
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

test('整板尚未就绪时，小幅平移首次露边即补画，来回移动不应逐帧重绘', () => {
  const { shared, gesture, tick, clears } = setup();
  gesture.begin();
  shared.view.x = -8;
  gesture.frame();
  tick();
  assert.equal(clears.length, 1);
  for (const x of [-13, -22, -34, -42]) {
    shared.view.x = x;
    gesture.frame();
    tick();
  }
  assert.equal(clears.length, 1);
  gesture.end();
});

test('缩小停顿保留原像素，放大停稳才补画，反向和松手取消过期重画', () => {
  const timers = new Map(), frames = new Map(), renders = [];
  let seq = 0, delay;
  const context = vm.createContext({
    performance: { now: () => 500 },
    setTimeout(fn, ms) { delay = ms; timers.set(++seq, fn); return seq; },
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
  assert.equal(timers.size, 0);
  view.z = 1.8;
  gesture.frame();
  assert.equal(delay, 180);
  run(timers);
  view.z = .52;
  gesture.frame();
  run(timers); run(frames);
  assert.deepEqual(renders, []);
  view.z = 2;
  gesture.frame();
  run(timers); run(frames);
  assert.deepEqual(renders, [[2, 1]]);
  view.z = 4;
  gesture.frame();
  gesture.end();
  assert.equal(timers.size, 0);
  run(frames);
  assert.equal(renders.length, 1);
  gesture.begin();
  view.x += 500;
  gesture.frame();
  assert.equal(delay, 180);
  gesture.end();
  assert.equal(timers.size, 0);
});

function setupOverview() {
  const tasks = new Map(), delays = [];
  const ctx = vm.createContext({
    performance: { now: () => 0 },
    requestAnimationFrame: fn => queueMicrotask(fn),
    setTimeout(fn, ms) { delays.push(ms); tasks.set(delays.length, fn); return delays.length; },
    clearTimeout(id) { tasks.delete(id); },
  });
  for (const name of ['tools', 'paper', 'canvas-pages', 'canvas-overview', 'canvas-viewport']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas', name + '.js'), 'utf8'), ctx);
  }
  const api = ctx.MemoKeepCanvas;
  function tick() {
    for (const [id, fn] of [...tasks]) if (tasks.delete(id)) fn();
  }
  function create(options = {}) {
    const c = { save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, setTransform() {}, clearRect() {}, fillRect() {} };
    return api.createOverview({
      canvas: { style: {}, getContext: () => c }, paper: () => ({ kind: 'blank' }), pages: api.createPages(),
      store: { queryViewport: async () => [] }, render: rows => rows, busy: () => false, ...options,
    });
  }
  return { api, tick, create, delays };
}

test('整板预览复用同一张画布，负坐标拼页缩放只改变换，不再复制整屏', async () => {
  const { create, tick } = setupOverview();
  let clears = 0;
  const c = {
    save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, setTransform() {}, fillRect() {},
    clearRect() { clears++; }, drawImage() { assert.fail('手势中不应复制整屏'); },
  };
  const canvas = { getContext: () => c, style: {} };
  const overview = create({ canvas,
    pages: { values: () => [], bounds: () => ({ minX: -1024, minY: -512, maxX: 3072, maxY: 1536 }) },
  });
  const view = { x: 10, y: 20, z: .25 };
  assert.equal(overview.paint(view), false);
  await overview.load(); tick();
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

test('首屏外分批补读，跨区域重叠笔迹只解码一次，保留待删除和补读期间的修改', async () => {
  const { create } = setupOverview();
  const all = { minX: -900, minY: -800, maxX: 1200, maxY: 1300 };
  const bounds = { minX: -100, minY: -100, maxX: 600, maxY: 600 };
  const row = elementId => ({ elementId, bounds: all, version: '1' });
  const entry = element => ({ element, path: {} });
  const crossing = entry(row('crossing')), edited = entry({ ...row('edited'), version: '2' });
  const rows = ['crossing', 'deleted', 'edited', 'removed', ...Array.from({ length: 265 }, (_, i) => 's' + i)].map(row);
  const queries = [], decoded = [];
  const overview = create({
    pages: { bounds: () => all },
    store: { async queryViewport(id, r) { queries.push(r); return rows; } },
    async render(batch) {
      if (!decoded.length) { overview.put([edited]); overview.remove(['removed']); }
      decoded.push(batch);
      return batch.map(entry);
    },
  });
  await overview.load({ entries: [crossing], bounds, deleted: ['deleted'] });
  assert.equal(queries.length, 4);
  const area = b => (b.maxX - b.minX) * (b.maxY - b.minY);
  assert.equal(queries.reduce((sum, r) => sum + area(r), 0), area(all) - area(bounds));
  assert.ok(decoded.length > 1);
  assert.equal(decoded.flat().length, rows.length - 2);
  assert.equal(overview.get('crossing', '1'), crossing);
  assert.equal(overview.get('edited', '2'), edited);
  assert.equal(overview.get('removed', '1'), null);
  assert.equal(overview.get('deleted', '1'), null);
  assert.ok(overview.covers(all));
  overview.dispose();
});

test('密集单页松手只复制原精度的新鲜预览，变更、跨页、图片和像素错位退回矢量', async () => {
  const { api, create, tick } = setupOverview(), pages = api.createPages();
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
  const paper = { kind: 'blank' };
  const overview = create({
    canvas, pages, guides: { style: {} }, dpr: () => 2, paper: () => paper,
    store: { queryViewport: async () => rows },
  });
  const dst = { setTransform() {}, drawImage(src, x, y) {
    assert.equal(src, canvas); assert.deepEqual([x, y], [8, -10]); copied++;
  } };
  const copy = (view = {}, list = rows) => overview.copyPage(dst, { x: 4, y: -5, z: 1, ...view }, 2, list);
  await overview.load();
  assert.equal(copy(), false);
  tick();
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
  tick();
  assert.equal(copy(), false);
  rows[0] = overview.get(0, 1);
  assert.equal(copy(), true);
  paper.kind = 'lines';
  overview.relayout();
  assert.equal(copy(), false);
  tick();
  assert.equal(copy(), true);
  let offset;
  const moved = x => overview.copyPage({ setTransform() {}, drawImage(_, dx) { offset = dx; } }, { x, y: 0, z: 1 }, 2, rows);
  assert.equal(moved(4.5), true);
  assert.equal(offset, 9);
  assert.equal(moved(4.25), false);
  // 荧光笔要在实际纸面上做正片叠底，不能把透明预览直接当成松手后的成品。
  rows[0].tool = api.TOOL.HIGHLIGHTER;
  assert.equal(copy(), false);
  delete rows[0].tool;
  pages.add(1, 0);
  assert.equal(copy(), false);
  overview.dispose();
  assert.deepEqual([canvas.width, canvas.height], [0, 0]);
  assert.equal(copy(), false);
});

test('最小倍率复用跨负坐标页面的墨层，保留当前纸纹，预览过期或精度不足时回退', async () => {
  const { api, create, tick } = setupOverview();
  const pages = api.createPages({ pages: [[-1, 0], [0, 0], [1, 0], [2, 0]] });
  const bounds = { minX: -200, minY: 90, maxX: -120, maxY: 140 };
  const rows = Array.from({ length: 512 }, (_, i) => ({ element: { elementId: i, bounds }, path: {} }));
  rows.push({ element: { elementId: 'word', bounds }, note: { handwriting: {} } });
  api.byLayer = () => 0;
  api.paintStroke = () => {};
  api.wordBounds = entry => entry.element.bounds;
  api.paintLayerNote = () => {};
  const paper = { ...api.DEFAULT_PAPER };
  const overview = create({ pages, guides: { style: {} }, paper: () => paper });
  const copies = [], dst = { drawImage(...args) { copies.push(args); } };
  const copy = (list = rows, dpr = 2) => overview.copyPage(dst, { x: 41.5, y: -12.3, z: .2 }, dpr, list);
  await overview.load({ bounds: pages.bounds(), entries: rows });
  tick();
  assert.equal(copy(), true);
  const [src, x, y, w, h] = copies[0];
  assert.deepEqual([x, y, w], [-768, 0, 3072]);
  assert.ok(Math.abs(h - 1024) < 1);
  assert.match(src.style.backgroundImage, /radial-gradient/);
  assert.equal(copy(rows, 4), false);
  assert.equal(copy(rows.slice(1)), false);
  assert.equal(copy([...rows.slice(0, -1), { ...rows.at(-1) }]), false);
  rows[0].tool = api.TOOL.HIGHLIGHTER;
  assert.equal(copy(), false);
  delete rows[0].tool;
  for (const kind of ['lines', 'grid', 'blank']) {
    paper.kind = kind;
    overview.relayout();
    assert.equal(copy(), false);
    tick();
    assert.equal(copy(), true);
  }
  overview.remove(['word']);
  assert.equal(copy(rows.slice(0, -1)), false);
  tick();
  assert.equal(copy(rows.slice(0, -1)), true);
  pages.add(3, 0);
  assert.equal(copy(rows.slice(0, -1)), false);
  overview.dispose();
});

test('平移和放大只在露出新纸面时开启整板预览，回到覆盖区不反复切换', async () => {
  const { api, create, tick } = setupOverview();
  const c = { save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, setTransform() {}, clearRect() {}, fillRect() {} };
  const canvas = { style: { visibility: 'hidden' }, getContext: () => c };
  const overview = create({ canvas });
  await overview.load();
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

test('横线纸按干墨基准排线，跨负坐标拼页平移复用纸纹，半分辨率重画后换基准', async () => {
  const { api, create, tick } = setupOverview();
  const pages = api.createPages({ pages: [[-1, 0], [0, 0], [1, 0]] });
  let builds = 0, clears = 0;
  const c = { save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, setTransform() {},
    clearRect() { clears++; }, fillRect() { assert.fail('整板预览不应烘入横线纸'); } };
  const canvas = { style: {}, getContext: () => c };
  const lines = { setAttribute(key, value) { this[key] = value; if (key === 'd') builds++; } };
  const guides = { style: {}, children: [{ setAttribute() {} }, lines] };
  const paper = { kind: 'lines', background: '#1F2125', guide: '#C9CDD3', spacing: 24 };
  const overview = create({ canvas, guides, pages, paper: () => paper });
  await overview.load(); tick();
  const view = { x: 240, y: -123.52, z: 1.64 }, dry = { style: {} };
  const gesture = api.createGestureView({ view, overview, dry, layers: () => [], renderDry() {},
    size: () => ({ width: 508, height: 768, dpr: 2 }) });
  gesture.begin();
  view.x -= 50; view.y -= 12.75; gesture.frame();
  assert.match(dry.style.transform, /^translate3d\(-50px,/);
  assert.equal(guides.style.transform, dry.style.transform.replace('-50px,', '0px,'));
  assert.equal(lines.stroke, paper.guide);
  assert.match(lines.d, /M0 33\.5H508/); // 跨越负坐标拼页的同一横线只画一次
  for (let i = 0; i < 42; i++) { view.x -= 42; gesture.frame(); }
  assert.equal(builds, 1);
  gesture.repaint();
  view.x -= 16; gesture.frame();
  assert.equal(guides.style.transform, 'translate3d(0px, 0px, 0) scale(1)');
  assert.match(lines.d, /M0 21\.5H508/);
  assert.equal(builds, 2);
  assert.equal(clears, 1);
  view.x -= 500; gesture.frame(); // 右边露出桌面，恢复真实纸边
  assert.equal(guides.style.transform, 'translate3d(-516px, 0px, 0) scale(1)');
  assert.equal(builds, 3);
  view.x += 500; gesture.frame();
  assert.equal(builds, 4);
  overview.relayout(); gesture.frame();
  assert.equal(guides.style.visibility, 'hidden');
  gesture.end();
  pages.replace({ pages: [[0, 0], [0, 1], [1, 1]] });
  tick();
  Object.assign(view, { x: -930, y: -100, z: 1.64 });
  gesture.begin(); view.x -= 60; gesture.frame();
  assert.equal(guides.style.transform, dry.style.transform);
  const end = Number(lines.d.match(/H([\d.]+)/)[1]);
  assert.ok(Math.abs(end - (768 * 1.64 - 930)) < .001); // L 形拼页右上缺页，不得铺满
  gesture.end(); overview.dispose();
});

test('大幅缩小时横线和网格按干墨坐标裁到屏幕，放大后清除裁剪', () => {
  const { api } = setupOverview();
  const pages = api.createPages({ pages: [[-1, 0], [0, 0]] });
  const path = () => ({ setAttribute(key, value) { this[key] = value; } });
  for (const kind of ['lines', 'grid']) {
    const svg = { ...path(), style: {}, removeAttribute(key) { delete this[key]; }, children: [path(), path()] };
    const move = api.createPaperPreview(svg, { ...api.DEFAULT_PAPER, kind, spacing: 24 }, pages, pages.bounds());
    const base = { x: 20, y: -31.3, z: 1 };
    const cover = { width: 768, height: 1024, base, dx: 240, dy: -10, ds: .2 };
    move(cover);
    assert.equal(svg.viewBox, '-2160 -1230 5760 7680');
    assert.equal(svg.style.overflow, 'hidden');
    assert.equal(svg.style.transform, 'translate3d(-192px, -256px, 0) scale(1.5)');
    assert.match(svg.children[1].d, / 64\.5H/);
    assert.equal(svg.children[1].d.includes('M-3.5 '), kind === 'grid');
    move({ ...cover, dx: 239 });
    assert.equal(svg.viewBox, '-2160 -1230 5760 7680');
    assert.equal(svg.style.transform, 'translate3d(-193px, -256px, 0) scale(1.5)');
    move({ ...cover, ds: .68 });
    const clipped = svg.viewBox;
    move({ ...cover, ds: .72 });
    assert.equal(svg.viewBox, clipped);
    move({ ...cover, ds: .69 });
    assert.equal(svg.viewBox, clipped);
    move({ ...cover, ds: 1 });
    assert.equal(svg.viewBox, undefined);
    assert.equal(svg.style.overflow, '');
    assert.equal(svg.style.transform, `translate3d(${kind === 'lines' ? 0 : 240}px, -10px, 0) scale(1)`);
  }
});

test('擦除后立即缩小先清除已删笔段，连续移动复用已清理的预览', async () => {
  const { api, create, tick } = setupOverview();
  let clears = 0, paths = 0;
  const c = {
    save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, setTransform() {}, fillRect() {},
    clearRect() { clears++; paths = 0; },
  };
  api.paintStroke = () => paths++;
  const canvas = { style: {}, getContext: () => c };
  const overview = create({ canvas });
  await overview.load();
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

test('手势途中整板就绪，文字只在预取区按层级出现，迟到快照不复活删除或覆盖改字', async () => {
  const { create, tick } = setupOverview();
  let resolve, ready = 0, reads = 0;
  const bounds = { minX: -512, maxX: -320, minY: 0, maxY: 96 };
  const note = (elementId, z, version = '1', x = -410) => ({
    element: { elementId, z, version, bounds: { minX: x, maxX: x + 42, minY: 25, maxY: 65 } },
    note: { text: elementId + version }
  });
  const overview = create({
    store: { queryViewport() { reads++; return new Promise(r => { resolve = r; }); } },
    onReady() { ready++; },
  });
  const pending = overview.load();
  assert.equal(overview.notesIn(bounds), null);
  const fresh = note('edited', '2', '2');
  overview.put([fresh]);
  overview.remove(['gone']);
  const other = note('other', '1');
  resolve([note('gone', '3'), note('edited', '2'), other, note('distant', '4', '1', 1200)]);
  await pending;
  tick();
  assert.equal(ready, 1);
  assert.deepEqual([...overview.notesIn(bounds)], [other, fresh]);
  assert.deepEqual([...overview.entriesIn(bounds, new Map([['other', other]]))], [fresh]);
  assert.equal(overview.get('edited', '1'), null);
  overview.put([note('edited', '2', '3', 400)]);
  overview.remove(['other']);
  assert.equal(overview.notesIn(bounds).length, 0);
  assert.equal(reads, 1);
  overview.dispose();
});

test('首张预览立即准备，已加载纸面可跨屏预取，扩页和读取失败保留存储回退', async () => {
  const { api, create, delays } = setupOverview(), pages = api.createPages();
  const bounds = { minX: -60, minY: -10, maxX: 640, maxY: 740 };
  const stroke = id => ({ element: { elementId: id, bounds }, path: {} });
  let fail = true;
  const overview = create({
    pages,
    store: { async queryViewport() { if (fail) throw Error('offline'); return [stroke(1)]; } },
  });
  await overview.load();
  assert.equal(overview.covers(bounds), false);
  fail = false;
  await overview.load();
  assert.deepEqual(delays, [0]);
  assert.equal(overview.covers(bounds), true);
  assert.equal(overview.covers({ ...bounds, maxX: -2 }), false);
  overview.remove([1]);
  const fresh = stroke(2);
  overview.put([fresh]);
  assert.deepEqual([...overview.entriesIn(bounds)], [fresh]);
  pages.add(-1, 0);
  assert.equal(overview.covers(bounds), false);
  overview.dispose();
  assert.equal(overview.covers(bounds), false);
});

test('整板缩略图解码晚于增删改时，保留新笔迹、最新版本及删除结果', async () => {
  const { create } = setupOverview();
  const entry = (elementId, version = '1') => ({ path: {}, element: { elementId, version, bounds: {} } });
  let finish, started;
  const decoding = new Promise(resolve => { started = resolve; });
  const overview = create({
    store: { queryViewport: async () => ['edited', 'deleted', 'untouched'].map(elementId => ({ elementId })) },
    render: () => new Promise(resolve => { finish = resolve; started(); }),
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

test('整板读取失败后局部改动不能冒充完整预览，恢复成功后才能复用', async () => {
  const { create, tick } = setupOverview();
  const bounds = { minX: 20, minY: 30, maxX: 40, maxY: 60 };
  const entry = { element: { elementId: 'local', bounds }, note: {} };
  const view = { x: -10, y: -20, z: 1 };
  let available = false, ready = 0;
  const overview = create({
    store: { async queryViewport() { if (!available) throw Error('offline'); return [entry]; } },
    onReady() { ready++; },
  });
  await overview.load();
  overview.put([entry]);
  overview.relayout();
  tick();
  assert.equal(overview.ready, false);
  assert.equal(overview.paint(view), false);
  assert.equal(ready, 0);
  available = true;
  await overview.load();
  tick();
  assert.equal(overview.paint(view), true);
  assert.equal(ready, 1);
  available = false;
  await overview.load();
  assert.equal(overview.covers(bounds), false);
  assert.equal(overview.notesIn(bounds), null);
  assert.equal(overview.paint(view), false);
  assert.equal(overview.entriesIn(bounds).length, 0);
  overview.dispose();
});
