const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { sourceHash, vendorDir } = require('./build-ink-wasm.cjs');

// 直接测试随源码提交的 web/vendor/memokeep-ink（应用实际加载的就是它），不需要 WASM 工具链。
// 用与 Rust 相同的测试向量核对，确认 Web Worker 拿到的结果与原生一致。
const vectors = JSON.parse(fs.readFileSync(path.join(__dirname, '../crates/memokeep-ink/tests/vectors/stroke-v1.json'), 'utf8'));
const hex = s => Buffer.from(s.replace(/\s/g, ''), 'hex');

let ink;
async function load() {
  if (ink) return ink;
  ink = await import(path.join(vendorDir, 'memokeep_ink_wasm.js'));
  ink.initSync({ module: fs.readFileSync(path.join(vendorDir, 'memokeep_ink_wasm_bg.wasm')) });
  return ink;
}
async function core() {
  const { createInkCore } = await import(path.join(__dirname, '../web/canvas/ink-core.js'));
  return createInkCore(await load());
}

const flat = points => new Float64Array(points.flatMap(p => [p.x, p.y, p.pressure, p.tilt || 0, p.azimuth || 0, p.t || 0]));
const flagsOf = (f, nib) => (f.tilt ? 1 : 0) | (f.azimuth ? 2 : 0) | (f.time ? 4 : 0) | (nib ? 8 : 0) | (f.cut_start ? 16 : 0) | (f.cut_end ? 32 : 0);
const styleOf = c => ({ tool: c.tool, color: parseInt(c.color, 16), width: c.width, flags: flagsOf(c.flags, c.nib), nibFlatness: c.nib?.flatness || 0, nibAngle: c.nib?.angle || 0 });
const line = n => new Float64Array(Array.from({ length: n }, (_, i) => [i, 0, 0.5, 0, 0, 0]).flat());
const PEN = { tool: 0, color: 0x1f2328ff, width: 2, flags: 0 };

function preset(key) {
  const ctx = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas/tools.js'), 'utf8'), ctx);
  const c = ctx.MemoKeepCanvas, type = c.PEN_TYPES.find(t => t.key === key);
  return { ...c.penStyle(type, type.def, PEN.color), minDistance: .5 };
}

function centerline(handle, request) {
  const { strokes } = handle({ ...request, op: 'commit' }).result;
  const decoded = ink.decodeStroke(strokes[0].bytes);
  try {
    const p = decoded.points;
    return Array.from({ length: p.length / 6 }, (_, i) => ({ x: p[i*6], y: p[i*6+1], pressure: p[i*6+2] }));
  } finally { decoded.free(); }
}

test('普通钢笔点到短横不突然收窄，旧草稿和灵动笔保留原响应', async () => {
  const handle = await core(), pen = preset('fountain');
  const height = poly => {
    const y = poly.filter((_, i) => i % 2);
    return Math.max(...y) - Math.min(...y);
  };
  assert.equal(preset('dynamic').style.penInput, undefined);
  assert.equal(preset('brush').style.penInput, undefined);
  const legacy = { ...pen.style, penInput: undefined };
  for (const zoom of [.5, 1, 2]) for (const pressure of [.1, .5, .9]) {
    let previous;
    for (let i = 0; i <= 12; i++) {
      const points = flat(Array.from({ length: i + 1 }, (_, j) => ({ x: j/zoom, y: 0, t: j*4, pressure })));
      const input = { ...pen, style: { ...pen.style, zoom }, points, minDistance: .5/zoom };
      const h = height(handle({ ...input, op: 'preview' }).result.polygon);
      const [{ bytes }] = handle({ ...input, op: 'commit' }).result.strokes;
      assert.ok(Math.abs(height(ink.outlineBytes(bytes)) - h) < .04);
      if (i) assert.ok(Math.abs(previous - h) < pen.style.width * .10, [zoom, pressure, i, previous, h].join(','));
      previous = h;
      if (i === 1 && zoom === 1 && pressure === .5) {
        const old = height(handle({ ...input, style: legacy, op: 'preview' }).result.polygon);
        assert.ok(old < 1.8 && h > 2.4);
      }
    }
  }
});

test('相同横折不同密度保持折点，快写少干预，细小弧线与回勾保形', async () => {
  const handle = await core();
  for (const key of ['fountain', 'calligraphy']) {
    const pen = preset(key);
    const write = (xy, dt = 4, stabilization = pen.stabilization, zoom = 1) => centerline(handle, {
      ...pen, style: { ...pen.style, zoom }, minDistance: .5/zoom, stabilization,
      points: flat(xy.map(([x, y], i) => ({ x: x/zoom, y: y/zoom, pressure: .5, t: i*dt }))),
    }).map(p => [p.x*zoom, p.y*zoom]);
    const trace = Array.from({ length: 97 }, (_, i) => [Math.min(64, i),
      i < 48 ? .4*[0, 1, 2, 1, 0, -1, -2, -1][i%8] : Math.max(0, i-64)]);
    const sparse = trace.filter((_, i) => i % 2 === 0);
    const wave = path => Math.max(...path.filter(([x]) => x >= 8 && x <= 40).map(([, y]) => Math.abs(y)));
    for (const zoom of [1, 2]) {
      const dense = write(trace, 4, .32, zoom), light = write(sparse, 8, .32, zoom);
      for (const p of [dense, light]) {
        assert.ok(p.some(([x,y]) => x === 64 && y === 0));
        assert.ok(wave(p) <= .45);
      }
      assert.ok(Math.abs(wave(dense) - wave(light)) < .1);
    }
    assert.ok(wave(write(sparse, 2)) > wave(write(sparse, 16)));
    assert.ok(wave(write(sparse, 8, 0)) >= .75);
    const hook = write([[0,0],[0,2],[0,4],[0,6],[-1,5]]);
    assert.deepEqual(hook.slice(-2), [[0,6],[-1,5]]);
    const loop = write(Array.from({ length: 33 }, (_, i) => [2*Math.cos(i*Math.PI/16), 2*Math.sin(i*Math.PI/16)]));
    assert.ok(loop.length >= 12 && loop.every(([x,y]) => Math.hypot(x,y) > 1.75));
    const spike = write(Array.from({ length: 17 }, (_, i) => [i, i === 8 ? 1.5 : 0]));
    assert.ok(Math.max(...spike.map(([,y]) => y)) < 1.25);
  }
});

test('压力响应与位置防抖独立，时间重复不制造压力尖峰，预览预测不参与真点成形', async () => {
  const handle = await core();
  for (const key of ['fountain', 'calligraphy']) {
    const pen = preset(key);
    const points = flat(Array.from({ length: 41 }, (_, i) => ({ x: i, y: 0, pressure: i === 20 ? .9 : .5, t: i*4 })));
    const peak = stabilization => centerline(handle, { ...pen, points, stabilization }).find(p => p.x === 20).pressure;
    assert.equal(peak(0), peak(1));
    assert.ok(peak(.32) > .55);
    const repeated = points.slice();
    repeated[20*6+5] = repeated[19*6+5];
    assert.ok(handle({ ...pen, op: 'preview', points: repeated }).result.polygon.every(Number.isFinite));
    const draw = (x, pressure) => handle({ ...pen, op: 'preview', style: { ...pen.style, predicted: 1 },
      points: Float64Array.from([...points, x, 0, pressure, 0, 0, 161]) }).result.polygon;
    assert.deepEqual(draw(43, 0), draw(43, 1));
    assert.notDeepEqual(draw(43, 1), draw(46, 1));
  }
});

test('艺术钢笔转弯减速不鼓包，真正重按和直线放慢仍可加粗', async () => {
  const handle = await core(), pen = preset('calligraphy');
  // 关闭方向反差，单独检查横折后第一段从 4 px 减到 1 px 时的压力。
  const draw = (turn, press) => centerline(handle, {
    ...pen, style: { ...pen.style, contrast: 0, speed: 1 }, stabilization: 0,
    points: flat(Array.from({ length: 16 }, (_, i) => {
      const after = i > 8 ? 1 + 4 * (i - 9) : 0;
      return { x: Math.min(i, 8) * 4 + (turn ? 0 : after), y: turn ? after : 0,
        pressure: press && i === 9 ? .9 : .5, t: i * 8 };
    })),
  });
  const normal = draw(true, false);
  assert.equal(normal[9].pressure, normal[8].pressure);
  assert.ok(draw(false, false)[9].pressure > normal[9].pressure + .03);
  assert.ok(draw(true, true)[9].pressure > normal[9].pressure + .06);
});

test('随源码提交的 WASM 与 Rust 源码一致（改了笔迹核心要重新运行 node scripts/build-ink-wasm.cjs）', () => {
  const recorded = JSON.parse(fs.readFileSync(path.join(vendorDir, 'source.json'), 'utf8'));
  assert.equal(recorded.sourceHash, sourceHash());
});

test('WASM 编码结果与共享测试向量逐字节一致', async () => {
  const m = await load();
  assert.equal(m.formatVersion(), 1);
  for (const c of vectors.cases) {
    const s = styleOf(c);
    const style = new m.StrokeStyle(s.tool, s.color, s.width, s.flags, s.nibFlatness, s.nibAngle);
    const out = m.commitStroke(style, flat(c.points), 0);
    assert.equal(out.length, 1);
    assert.deepEqual(Buffer.from(out[0].bytes), hex(c.encoded), c.name);
    const d = m.decodeStroke(out[0].bytes);
    assert.equal(d.style.tool, c.tool);
    assert.equal(d.style.color, parseInt(c.color, 16));
    assert.equal(d.style.flags, s.flags);
    if (c.nib) {
      assert.ok(Math.abs(d.style.nibFlatness - c.decoded_nib[0]) < 1e-9);
      assert.ok(Math.abs(d.style.nibAngle - c.decoded_nib[1]) < 1e-9);
    }
    const pressure = Array.from(d.points).filter((_, i) => i % 6 === 2);
    pressure.forEach((p, i) => assert.ok(Math.abs(p - c.decoded_pressure[i]) < 1e-9));
  }
});

test('WASM 拒绝非法数据而不崩溃', async () => {
  const m = await load();
  for (const c of vectors.invalid) assert.throws(() => m.decodeStroke(hex(c.encoded)), c.name);
  const pen = new m.StrokeStyle(0, 0, 2, 0, 0, 0);
  assert.throws(() => m.commitStroke(pen, new Float64Array([1, 2, 3]), 0), /截断|数据/);
  // 出错后模块仍然可用。
  assert.equal(m.commitStroke(pen, new Float64Array([0, 0, 0.5, 0, 0, 0]), 0).length, 1);
});

test('Worker 消息处理：预览、提交、渲染、命中与橡皮擦', async () => {
  const handle = await core();
  const live = handle({ op: 'preview', style: PEN, points: line(100), gain: 1, stabilization: 0.3 });
  assert.ok(live.result.polygon.length > 0);
  assert.equal(live.transfer[0], live.result.polygon.buffer);

  const { result: { strokes }, transfer } = handle({ op: 'commit', style: PEN, points: line(100), gain: 0, stabilization: 0.3, minDistance: 0 });
  assert.equal(strokes.length, 1);
  assert.ok(strokes[0].bytes instanceof Uint8Array && strokes[0].bounds.length === 4);
  assert.deepEqual(transfer, [strokes[0].bytes.buffer]);
  const decoded = (await load()).decodeStroke(strokes[0].bytes);
  assert.ok(Array.from(decoded.points).filter((_, i) => i % 6 === 2).every(p => Math.abs(p - 128 / 255) < 1e-9), '提交时按灵敏度 0 换算压力');

  const [rendered, broken] = handle({ op: 'render', payloads: [strokes[0].bytes, new Uint8Array([9, 9])] }).result.strokes;
  assert.equal(rendered.tool, 0);
  assert.equal(rendered.color, PEN.color);
  assert.ok(rendered.polygon.length > 0);
  assert.equal(broken, null, '损坏的数据不影响其他笔画');

  const far = handle({ op: 'commit', style: PEN, points: new Float64Array([0, 50, 0.5, 0, 0, 0, 10, 50, 0.5, 0, 0, 0]), minDistance: 0 }).result.strokes[0].bytes;
  const items = [{ id: 'a', bytes: strokes[0].bytes }, { id: 'far', bytes: far }];
  assert.deepEqual(handle({ op: 'hit', items, circles: new Float64Array([50, 0.5, 200, 200]), tolerance: 1 }).result.ids, ['a']);
  const { changes } = handle({ op: 'erase', items, circles: new Float64Array([30, 0, 70, 0]), r: 3 }).result;
  assert.equal(changes.length, 1, '只返回擦到的笔画');
  assert.equal(changes[0].id, 'a');
  assert.equal(changes[0].pieces.length, 3, '沿路径擦断两处');

  assert.match(handle({ op: 'nope' }).result.error, /未知操作/);
  assert.match(handle({ op: 'commit', style: PEN, points: new Float64Array([1]), minDistance: 0 }).result.error, /截断|数据/);
});

test('整笔拖擦每笔只调用一次 WASM，坏笔画不影响后面的命中和顺序', async () => {
  const { createInkCore } = await import(path.join(__dirname, '../web/canvas/ink-core.js'));
  const wasm = await load();
  let calls = 0;
  const handle = createInkCore({
    ...wasm,
    hitPath(...args) { calls++; return wasm.hitPath(...args); },
  });
  const stored = n => handle({ op: 'commit', style: PEN, points: line(n) }).result.strokes[0].bytes;
  const items = [
    { id: 'long', bytes: stored(100) }, { id: 'broken', bytes: new Uint8Array([9]) },
    { id: 'short', bytes: stored(10) }, { id: 'dot', bytes: stored(1) },
  ];
  const hit = circles => handle({ op: 'hit', items, circles, tolerance: 1 }).result.ids;
  assert.deepEqual(hit([]), []);
  assert.equal(calls, 0);
  assert.deepEqual(hit(new Float64Array([200, 200, 60, 0, 7, 0])), ['long', 'short']);
  assert.equal(calls, items.length);
  assert.deepEqual(hit([0, 0]), ['long', 'short', 'dot'], '保留点选单个坐标的用法');
  assert.deepEqual(hit([200, 200, 7, 0, 9]), ['long', 'short'], '忽略不完整的末尾圆心');
});

test('页面客户端按 id 对应回复，出错时拒绝而不是挂起', async () => {
  const handle = await core();
  const context = vm.createContext({ URL });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas/ink-client.js'), 'utf8'), context);
  const posted = [];
  const worker = {
    postMessage(message, transfer) {
      posted.push(transfer);
      const { result } = handle(message.request);
      // 倒序异步回复，检验按 id 对应。
      setTimeout(() => worker.onmessage({ data: { id: message.id, ...result } }), 10 - posted.length);
    },
    terminate() {},
  };
  const client = context.MemoKeepInk.createInkClient(worker);
  const points = line(20);
  const [polygon, strokes] = await Promise.all([client.preview(PEN, line(20), 1, 0), client.commit(PEN, points, 1, 0, 0)]);
  assert.ok(polygon.length > 0);
  assert.equal(strokes.length, 1);
  assert.equal(posted[1][0], points.buffer, '点数组的缓冲区转移给 Worker');
  const [xy] = await client.recognitionStrokes([strokes[0].bytes], 20);
  assert.deepEqual(xy, Array.from(points).filter((_, i) => i % 6 < 2));
  assert.equal(posted.at(-1).length, 0, '识别不能转移仍在画布中的原笔数据');
  assert.equal(await client.recognitionStrokes([strokes[0].bytes, strokes[0].bytes], 39), null, '总点数超限不返回部分轨迹');
  await assert.rejects(client.recognitionStrokes([strokes[0].bytes, new Uint8Array([0])], 40));
  await assert.rejects(client.commit(PEN, new Float64Array([1]), 1, 0, 0), /截断|数据/);

  const silent = { postMessage() {}, terminate() {} };
  const stuck = context.MemoKeepInk.createInkClient(silent);
  const waiting = stuck.render([]);
  silent.onerror({ message: 'Worker 崩溃' });
  await assert.rejects(waiting, /Worker 崩溃/);
});

test('动态粗细随屏幕速度变化，缩放保持相同响应，等压或无时间时安全降级', async () => {
  const handle = await core(), m = await load();
  function pressure(dt, zoom = 1, speed = 0.65, gain = 1) {
    const points = flat(Array.from({ length: 24 }, (_, i) => ({ x: 2 * i / zoom, y: 0, pressure: 0.5, t: i * dt })));
    const { strokes } = handle({ op: 'commit', style: { ...PEN, zoom, speed }, points, gain, stabilization: 0.3 }).result;
    const decoded = m.decodeStroke(strokes[0].bytes);
    try { return decoded.points[62]; } finally { decoded.free(); }
  }
  assert.ok(pressure(16) > 0.53);
  assert.ok(pressure(2) < 0.47);
  assert.equal(pressure(16), pressure(16, 2));
  for (const dt of [0, 100, 2, 16]) assert.equal(pressure(dt, 1, 1, 0), 128 / 255);
  assert.equal(pressure(0), pressure(16, 1, 0));
  assert.equal(pressure(100), pressure(2, 1, 0));
});

test('快速两点划线补足笔腹，预览和落盘同形，旧格式回放保持原样', async () => {
  const handle = await core(), m = await load();
  const points = flat([0, 40].map(x => ({ x, y: 0, pressure: 128 / 255 })));
  const request = { style: PEN, points, minDistance: 0.5 };
  const live = handle({ ...request, op: 'preview' }).result.polygon;
  const bytes = handle({ ...request, op: 'commit' }).result.strokes[0].bytes;
  const stored = m.outlineBytes(bytes);
  assert.deepEqual(live, stored);
  const height = poly => Math.max(...poly.filter((_, i) => i % 2)) * 2;
  assert.ok(height(live) >= 2);
  const style = new m.StrokeStyle(0, PEN.color, 2, 0, 0, 0);
  const [legacy] = m.commitStroke(style, points, 0);
  assert.ok(height(m.outlineBytes(legacy.bytes)) < 0.4);
  style.free(); legacy.free();
  const dot = handle({ ...request, op: 'preview', points: points.slice(0, 6) }).result.polygon;
  assert.ok(height(dot) >= 2);
});

test('美化只影响显示轨迹，重调、移动、换色与部分擦除后保留原迹', async () => {
  const handle = await core();
  const run = request => {
    const { result } = handle(request);
    assert.ifError(result.error);
    return result;
  };
  const points = line(65);
  for (let i = 0; i < 65; i++) points[i * 6 + 1] = i % 2 ? .1875 : -.1875;
  const raw = run({ op: 'commit', style: PEN, points, minDistance: 0 }).strokes[0].bytes;
  const style = (bytes, strength) => run({ op: 'restyle', payloads: [bytes], strength }).strokes[0];
  const { bytes, bounds } = style(raw, 80);
  const [original, fromStyled] = run({ op: 'recognitionStrokes', payloads: [raw, bytes], maxPoints: 130 }).strokes;
  assert.deepEqual(fromStyled, original, '识别应使用美化前的笔迹');
  const render = input => run({ op: 'render', payloads: [input] }).strokes[0];
  assert.notDeepEqual(render(bytes).polygon, render(raw).polygon);
  assert.equal(render(bytes).color, PEN.color);
  const styled = (await load()).decodeStroke(bytes);
  try { assert.equal(styled.strength, 80); } finally { styled.free(); }
  assert.ok(bounds.every(Number.isFinite));
  assert.equal(style(bytes, 80), null);
  assert.equal(style(raw, 0), null);
  assert.deepEqual(style(bytes, 20), style(raw, 20));
  assert.deepEqual(style(bytes, 0).bytes, raw);
  const transform = input => run({ op: 'transform', payloads: [input],
    change: { dx: 10, dy: 17, scale: 1.5, color: 0xaabcdeff } }).strokes[0];
  assert.deepEqual(style(transform(bytes).bytes, 0), transform(raw));
  const items = [{ id: 'styled', bytes }], circles = new Float64Array([32, 0]);
  assert.deepEqual(run({ op: 'hit', items, circles, tolerance: 0 }).ids, ['styled']);
  const edge = new Float64Array([200, 200, 32, -1.1]);
  assert.deepEqual(run({ op: 'hit', items: [...items, { id: 'raw', bytes: raw }], circles: edge, tolerance: 0 }).ids,
    ['raw'], '整笔拖擦按美化后的显示轨迹命中');
  const [cut] = run({ op: 'erase', items, circles, r: 4 }).changes;
  assert.equal(cut.pieces.length, 2);
  const kept = cut.pieces.map(piece => style(piece.bytes, 0));
  assert.ok(kept[0].bounds[2] < 32 && kept[1].bounds[0] > 32);
  assert.equal(style(kept[0].bytes, 80).bytes[1], 80);
  for (const strength of [-1, .5, NaN, 101, 256]) {
    assert.match(handle({ op: 'restyle', payloads: [raw], strength }).result.error, /强度/);
  }
});

test('细圆珠笔开启书写防抖后，美化仍能减弱连续波浪，保留 v2 原迹和跨版本可见范围', async () => {
  const handle = await core(), wasm = await load();
  const points = flat(Array.from({ length: 121 }, (_, i) => ({
    x: i * .8, y: .58 * Math.sin(i * .55), pressure: .5, t: i * 8,
  })));
  const request = { style: { ...PEN, tool: 3, width: 1.1, flags: 4 }, points, gain: 0, stabilization: .5, minDistance: .5 };
  const preview = () => handle({ ...request, op: 'preview' }).result.polygon;
  const live = preview();
  const raw = handle({ ...request, op: 'commit' }).result.strokes[0];
  const style = (bytes, strength) => handle({ op: 'restyle', payloads: [bytes], strength }).result.strokes[0];
  function deviation(bytes) {
    const s = wasm.decodeStroke(bytes);
    try {
      const ys = s.points.filter((_, i) => i % 6 === 1);
      return Math.sqrt(ys.reduce((sum, y) => sum + y * y, 0) / ys.length);
    } finally { s.free(); }
  }
  const medium = style(raw.bytes, 50), strong = style(medium.bytes, 100);
  assert.deepEqual(medium.bytes, Uint8Array.of(2, 50, ...raw.bytes));
  assert.deepEqual(medium.bounds, raw.bounds);
  assert.ok(deviation(medium.bytes) < deviation(raw.bytes) * .6);
  assert.ok(deviation(strong.bytes) < deviation(medium.bytes) * .8);
  assert.deepEqual(style(strong.bytes, 0), raw);
  assert.deepEqual(preview(), live);
});

test('独立笔锋在等压时也生效，预览、提交及回放一致，单点不收尖', async () => {
  const handle = await core();
  const draw = (sharpness, count) => {
    const request = { style: { ...PEN, sharpness }, gain: 0, points: line(count) };
    const { polygon } = handle({ op: 'preview', ...request }).result;
    const { strokes } = handle({ op: 'commit', ...request }).result;
    const saved = handle({ op: 'render', payloads: [strokes[0].bytes] }).result.strokes[0].polygon;
    assert.equal(saved.length, polygon.length);
    assert.ok(saved.every((v, i) => Math.abs(v - polygon[i]) < .01));
    return polygon;
  };
  const blunt = draw(0, 30), fine = draw(1, 30);
  assert.ok(Math.abs(blunt[1]) > Math.abs(fine[1]) * 2);
  assert.equal(blunt[21], fine[21]);
  assert.deepEqual(draw(0, 1), draw(1, 1));
});

test('荧光笔点线和虚线跨越稀疏样点，间距一致，保留工具类型', async () => {
  const handle = await core();
  for (const pattern of [1, 2]) {
    const style = { ...PEN, tool: 2, width: 5, pattern };
    const points = new Float64Array([0, 0, .5, 0, 0, 0, 80, 0, .5, 0, 0, 20]);
    const { strokes } = handle({ op: 'commit', style, points }).result;
    const payloads = strokes.map(s => s.bytes);
    const paths = handle({ op: 'recognitionStrokes', payloads, maxPoints: 100 }).result.strokes;
    assert.equal(paths.length, pattern === 1 ? 9 : 5);
    assert.equal(paths[1][0], pattern === 1 ? 9 : 19);
    assert.equal(paths[0].at(-2), pattern === 1 ? 0 : 10);
    assert.ok(handle({ op: 'render', payloads }).result.strokes.every(s => s.tool === 2));
  }
});

test('流线独立于稳定性，保留起止坐标，书法反差受笔尖方向控制', async () => {
  const handle = await core();
  const draw = (style, points) => {
    const { strokes } = handle({ op: 'commit', points, style: { ...PEN, ...style }, stabilization: 0 }).result;
    const decoded = ink.decodeStroke(strokes[0].bytes);
    try { return decoded.points; } finally { decoded.free(); }
  };
  const points = flat([{ x: 0, y: 0, pressure: .45 }, { x: 10, y: 10, pressure: .7 }, { x: 20, y: 0, pressure: .4 }]);
  const raw = draw({ tool: 3 }, points), smooth = draw({ tool: 3, streamline: 1 }, points);
  assert.deepEqual(raw, draw({ tool: 3, streamline: 0 }, points));
  assert.deepEqual(smooth.slice(0, 6), raw.slice(0, 6));
  assert.deepEqual(smooth.slice(-6), raw.slice(-6));
  assert.ok(smooth[7] < raw[7] && smooth[8] === raw[8]);
  const pressure = (contrast, nibAngle) => draw({ tool: 6, contrast, nibAngle }, line(30))[8];
  assert.ok(pressure(1, 0) < pressure(0, 0) && pressure(1, Math.PI / 2) > pressure(0, 0));
});

for (const tool of [9, 10]) {
test(`艺术钢笔 ${tool} 等压保留方向反差，压感可调，选区旋转和擦除保留笔尖`, async () => {
  const handle = await core();
  const run = request => handle(request).result;
  const style = { ...PEN, tool, flags: 8, width: 4, nibFlatness: .5, nibAngle: 0, contrast: .5 };
  const draw = (vertical, pressure, gain = 0, overrides = {}) => {
    const points = flat(Array.from({ length: 61 }, (_, i) => ({ x: vertical ? 0 : i, y: vertical ? i : 0, pressure })));
    const input = { style: { ...style, ...overrides }, points, gain };
    const { polygon } = run({ op: 'preview', ...input });
    const [{ bytes }] = run({ op: 'commit', ...input }).strokes;
    const [saved] = run({ op: 'render', payloads: [bytes] }).strokes;
    assert.equal(saved.tool, tool);
    const width = poly => {
      const across = poly.filter((_, i) => i % 2 === (vertical ? 0 : 1));
      return Math.max(...across) - Math.min(...across);
    };
    assert.ok(Math.abs(width(polygon) - width(saved.polygon)) < .02);
    return { bytes, width: width(saved.polygon) };
  };
  const horizontal = draw(false, .1), vertical = draw(true, .1);
  assert.deepEqual(horizontal.bytes, draw(false, .9).bytes);
  assert.ok(vertical.width > 2 * horizontal.width);
  assert.ok(draw(false, .5, 0, { contrast: 0 }).width > horizontal.width);
  assert.ok(draw(false, .5, 0, { nibAngle: Math.PI / 2 }).width > 2 * horizontal.width);
  assert.ok(draw(true, .9, 1).width > draw(true, .1, 1).width);
  const [rotated] = run({ op: 'transform', payloads: [horizontal.bytes], change: { angle: Math.PI / 2 } }).strokes;
  const [turned] = run({ op: 'render', payloads: [rotated.bytes] }).strokes;
  const xs = turned.polygon.filter((_, i) => i % 2 === 0);
  assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - horizontal.width) < .01);
  const [cut] = run({ op: 'erase', items: [{ id: 'art', bytes: rotated.bytes }], circles: new Float64Array([0, 30]), r: 3 }).changes;
  assert.equal(cut.pieces.length, 2);
  for (const piece of cut.pieces) {
    const decoded = ink.decodeStroke(piece.bytes), nib = decoded.style;
    try {
      assert.equal(nib.tool, tool);
      assert.equal(nib.nibAngle, Math.PI / 2);
      assert.ok(Math.abs(nib.nibFlatness - .5) < .01);
    } finally { nib.free(); decoded.free(); }
  }
});

test(`艺术钢笔 ${tool} 连续书写超过单笔上限，接缝不断墨，保留手写美化可以还原原迹`, async () => {
  const handle = await core();
  const run = request => handle(request).result;
  const style = { ...PEN, tool, width: 2.8, flags: 8, nibFlatness: .45, nibAngle: Math.PI / 6, contrast: .45, streamline: .12, speed: .7 };
  const points = flat(Array.from({ length: 5000 }, (_, i) => ({
    x: i * .5, y: 12 * Math.sin(i / 8), pressure: .5 + .3 * Math.sin(i / 11), t: i * 4,
  })));
  const { strokes } = run({ op: 'commit', style, points, gain: .76, stabilization: .25 });
  assert.equal(strokes.length, 2);
  const payloads = strokes.map(s => s.bytes);
  assert.ok(payloads[0][2] & 32);
  assert.ok(payloads[1][2] & 16);
  const [a, b] = run({ op: 'recognitionStrokes', payloads, maxPoints: 5100 }).strokes;
  assert.deepEqual(a.slice(-2), b.slice(0, 2));
  const styled = run({ op: 'restyle', payloads, strength: 65 }).strokes.map(s => s.bytes);
  const rendered = run({ op: 'render', payloads: styled }).strokes;
  assert.ok(rendered.every(s => s.tool === tool && s.polygon.length && s.polygon.every(Number.isFinite)));
  assert.deepEqual(run({ op: 'restyle', payloads: styled, strength: 0 }).strokes.map(s => s.bytes), payloads);
});
}

test('艺术钢笔短点不缩成细线，运笔前端保持笔腹，抬笔后的样字和落盘一致', async () => {
  const handle = await core();
  const style = { ...PEN, tool: 10, width: 2.6, speed: .45, flags: 8, nibFlatness: .4, nibAngle: Math.PI / 12, contrast: .35 };
  const draw = (n, dt = 8, speed = .45) => {
    const points = flat(Array.from({ length: n + 1 }, (_, i) => ({ x: i, y: 0, pressure: .5, t: i * dt })));
    const input = { style: { ...style, speed }, points, gain: 0, stabilization: .375, minDistance: .5 };
    const wet = handle({ op: 'preview', ...input }).result.polygon;
    const sample = handle({ op: 'preview', ...input, style: { ...input.style, finished: true } }).result.polygon;
    const [{ bytes }] = handle({ op: 'commit', ...input }).result.strokes;
    const saved = ink.outlineBytes(bytes);
    assert.equal(sample.length, saved.length);
    assert.ok(sample.every((v, i) => Math.abs(v - saved[i]) < .025));
    return { wet, saved };
  };
  const height = polygon => {
    const ys = polygon.filter((_, i) => i % 2);
    return Math.max(...ys) - Math.min(...ys);
  };
  const dot = height(draw(0).saved);
  for (const n of [1, 2, 3, 4, 5]) assert.ok(Math.abs(height(draw(n).saved) / dot - 1) < .15);
  const { wet, saved } = draw(60);
  const reach = polygon => Math.max(...polygon.filter((_, i) => !(i % 2))) - 60;
  assert.ok(reach(wet) > 1 && reach(saved) < reach(wet) * .8);
  assert.ok(height(draw(60, 16).saved) > height(draw(60, 2).saved) * 1.09);
  assert.deepEqual(draw(60, 2, 0).saved, draw(60, 16, 0).saved);
});

test('圆珠笔点线、虚线及划线笔波浪、锯齿、双线共用现有编码与回放', async () => {
  const handle = await core();
  const points = new Float64Array([0, 0, .5, 0, 0, 0, 120, 0, .5, 0, 0, 40]);
  const paths = (pattern, waveHeight = 3, waveWidth = 6) => {
    const style = { ...PEN, tool: pattern < 3 ? 3 : 4, pattern, underline: pattern >= 3, waveHeight, waveWidth };
    const { strokes } = handle({ op: 'commit', style, points }).result;
    const payloads = strokes.map(s => s.bytes);
    assert.ok(handle({ op: 'render', payloads }).result.strokes.every(s => s.tool === style.tool));
    const preview = handle({ op: 'preview', style, points }).result.polygon;
    assert.ok(preview.length && preview.every(Number.isFinite));
    return handle({ op: 'recognitionStrokes', payloads, maxPoints: 2000 }).result.strokes;
  };
  assert.ok(paths(1).length > paths(2).length && paths(2).length > 1);
  const [wave] = paths(3), [zig] = paths(4);
  assert.equal(Math.max(...wave.filter((_, i) => i % 2)), 3);
  assert.equal(Math.min(...paths(3, 6)[0].filter((_, i) => i % 2)), -6);
  assert.ok(wave.length > zig.length && paths(4, 3, 10)[0].length < zig.length);
  const double = paths(5);
  assert.equal(double.length, 2);
  assert.equal(double[0][1], -3);
  assert.equal(double[1][1], 3);
});
