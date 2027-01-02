const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { vendorDir } = require('./build-ink-wasm.cjs');

const dir = path.join(__dirname, '../web/canvas');
const context = vm.createContext({ URL });
vm.runInContext(fs.readFileSync(path.join(dir, 'ink-client.js'), 'utf8'), context);
vm.runInContext(fs.readFileSync(path.join(dir, 'tools.js'), 'utf8'), context);
const C = context.MemoKeepCanvas;
const penArgs = key => {
  const type = C.PEN_TYPES.find(p => p.key === key);
  const { style, gain, stabilization } = C.penStyle(type, type.def, C.COLORS[0]);
  return [style, gain, stabilization, .5];
};
const [pen, ...args] = penArgs('fountain');
const [art] = penArgs('calligraphy');

async function fixture() {
  const wasm = await import(path.join(vendorDir, 'memokeep_ink_wasm.js'));
  wasm.initSync({ module: fs.readFileSync(path.join(vendorDir, 'memokeep_ink_wasm_bg.wasm')) });
  const { createInkCore } = await import(path.join(dir, 'ink-core.js'));
  const handle = createInkCore(wasm);
  const sent = [];
  const worker = {
    postMessage(message, transfer = []) {
      const { id, request } = structuredClone(message, { transfer });
      sent.push({ op: request.op, session: request.session, bytes: request.points?.byteLength });
      const reply = handle(request);
      if (id != null) {
        const data = structuredClone({ id, ...reply.result }, { transfer: reply.transfer });
        queueMicrotask(() => worker.onmessage({ data }));
      }
    },
  };
  return { client: context.MemoKeepInk.createInkClient(worker), sent, worker, handle };
}

function extend(raw, count) {
  for (let i = raw.length / 6; i < count; i++) raw.push(i, Math.sin(i / 8) * 12, .5 + .3 * Math.sin(i / 11), 0, 0, i * 4);
}

test('长笔只传新增的真实点，预览逐点等同整笔，提交不引用临时缓存', async () => {
  const { client, sent } = await fixture();
  for (const [style, ...args] of [penArgs('fountain'), penArgs('calligraphy')]) {
    const raw = [], stream = client.createPreviewStream(style, ...args);
    sent.length = 0;
    let bytes = 0;
    for (let end = 145; ; end = Math.min(2048, end + 20)) {
      extend(raw, end);
      const polygon = await stream.append(raw);
      const expected = await client.preview(style, Float64Array.from(raw), ...args);
      assert.deepEqual(polygon, expected);
      bytes += end * 48;
      if (end === 2048) break;
    }
    const increments = sent.filter(x => x.op === 'previewAppend');
    assert.equal(increments.length, 97);
    assert.equal(increments.reduce((n, x) => n + x.bytes, 0), 2048 * 48);
    assert.equal(bytes, 5144064);
    assert.equal(raw.length, 2048 * 6);
    const saved = await client.commit(style, Float64Array.from(raw), ...args);
    stream.close();
    assert.deepEqual(await client.commit(style, Float64Array.from(raw), ...args), saved);
  }
});

test('共享 Worker 切换画布后，从原笔快照恢复，迟到的关闭不影响新笔', async () => {
  const { client, sent } = await fixture();
  const first = client.createPreviewStream(pen, ...args), next = client.createPreviewStream(art, ...args);
  const a = [], b = [];
  extend(a, 145); extend(b, 145);
  b[0] = -100;
  await first.append(a); await next.append(b);
  extend(a, 150);
  const snapshot = Float64Array.from(a);
  const delayed = first.append(a);
  extend(a, 170);
  assert.deepEqual(await delayed, await client.preview(pen, snapshot, ...args));
  assert.deepEqual(await first.append(a), await client.preview(pen, Float64Array.from(a), ...args));
  first.close();
  extend(b, 146);
  const polygon = await next.append(b);
  assert.equal(sent.at(-1).bytes, 48);
  assert.deepEqual(polygon, await client.preview(art, Float64Array.from(b), ...args));
  next.close();
});

test('释放、超限及偏移不匹配时不拼接旧前缀，已关闭的笔不再发出重试', async () => {
  const { client, sent, handle } = await fixture();
  const raw = [];
  extend(raw, 160);
  const stream = client.createPreviewStream(pen, ...args);
  await stream.append(raw);
  const append = { op: 'previewAppend', session: sent[0].session, offset: raw.length, points: Float64Array.from(raw), style: pen };
  stream.close();
  assert.equal(handle(append).result.reset, true);
  assert.equal(handle({ ...append, offset: 0, points: new Float64Array(16385 * 6) }).result.reset, true);
  assert.ok(handle({ ...append, offset: 0 }).result.polygon);
  assert.equal(handle({ ...append, offset: raw.length + 6 }).result.reset, true);
  const other = client.createPreviewStream(art, ...args);
  await other.append(raw);
  handle({ op: 'closePreview', session: sent.at(-1).session });
  extend(raw, 165);
  const pending = other.append(raw);
  other.close();
  assert.equal(await pending, undefined);
  assert.equal(sent.at(-1).op, 'closePreview');
});

test('Worker 失败时中止在途预览，释放失败也不阻止后续提交', async () => {
  const { client, worker } = await fixture();
  const post = worker.postMessage;
  const stream = client.createPreviewStream(art, ...args);
  const raw = [];
  extend(raw, 145);
  worker.postMessage = () => {};
  const pending = stream.append(raw);
  worker.onerror({ message: 'Worker 失效' });
  await assert.rejects(pending, /Worker 失效/);
  worker.postMessage = () => { throw new Error('已退出'); };
  assert.doesNotThrow(() => stream.close());
  worker.postMessage = post;
  assert.equal((await client.commit(art, Float64Array.from(raw), ...args)).length, 1);
});
