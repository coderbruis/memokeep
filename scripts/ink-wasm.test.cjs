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
