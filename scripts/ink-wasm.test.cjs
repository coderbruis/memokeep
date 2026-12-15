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
  await assert.rejects(client.commit(PEN, new Float64Array([1]), 1, 0, 0), /截断|数据/);

  const silent = { postMessage() {}, terminate() {} };
  const stuck = context.MemoKeepInk.createInkClient(silent);
  const waiting = stuck.render([]);
  silent.onerror({ message: 'Worker 崩溃' });
  await assert.rejects(waiting, /Worker 崩溃/);
});
