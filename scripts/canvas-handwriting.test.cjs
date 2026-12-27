const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function board() {
  const g = { fillRect() {}, setTransform() {}, fill() {}, getImageData: () => ({ data: [0, 0, 0, 255] }) };
  const node = () => ({ getContext: () => g, toDataURL: () => 'data:image/png;base64,abc',
    addEventListener() {}, setAttribute() {}, replaceChildren() {} });
  const context = vm.createContext({ document: { createElement: node, createElementNS: node },
    btoa, atob, TextEncoder, TextDecoder, clearTimeout, setTimeout });
  for (const file of ['tools', 'canvas-notes', 'canvas-handwriting', 'canvas-edit-tools']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas', file + '.js'), 'utf8'), context);
  }
  const api = context.MemoKeepCanvas;
  const settings = { auto: true, font: 'hand', language: 'auto', snap: 50 };
  const cache = new Map(), writes = [], history = [];
  let reply = { text: 'Good', confidence: .99 }, id = 0, calls = 0;
  const ctx = {
    root: { append() {} }, cache, enqueue: fn => Promise.resolve().then(fn),
    recognizeHandwriting: () => { calls++; return reply; }, toast() {}, drawDry() {},
    newId: () => String(++id), nextVersion: () => ++id,
    removeIds: ids => ids.forEach(key => cache.delete(key)),
    addEntries: entries => entries.forEach(en => cache.set(en.element.elementId, en)),
    record: step => history.push(step), write: ops => writes.push(ops),
  };
  const edits = api.mountEditTools(ctx, { tool: 'pen', natural: settings }, null, list =>
    list.map(element => ({ element, note: api.readNote(element) })));
  const queue = edits.natural;
  function add(x = 10, y = 10) {
    const element = { kind: 'stroke', version: 1, elementId: ctx.newId(), z: String(id),
      payload: new Uint8Array(24).fill(id), bounds: { minX: x, minY: y, maxX: x + 18, maxY: y + 20 } };
    cache.set(element.elementId, { element, path: {}, tool: 0, color: 0x123456ff });
    queue.add({ added: [element] });
    return element;
  }
  return { ctx, api, settings, cache, queue, add, writes, history, edits,
    setReply(value) { reply = value; }, get calls() { return calls; } };
}

test('低置信、空词、错语言、多个单词和混色均保留手写', async () => {
  for (const [text, confidence, language, mixed] of [
    ['Good', .89], ['good', NaN], ['', 1], ['A', 1], ['two words', 1], ['OK!', 1],
    ['good', 1, 'zh'], ['你好', 1, 'en'], ['Good', 1, 'auto', true],
  ]) {
    const b = board();
    b.settings.language = language || 'auto';
    b.setReply({ text, confidence });
    b.add();
    if (mixed) b.cache.get(b.add(33).elementId).color = 255;
    await b.queue.flush();
    assert.equal(b.writes.length, 0);
    assert.equal(b.queue.pending, false);
  }
});

test('撤销、擦除、手动编辑、关闭或只读后，不应用迟到的结果', async () => {
  for (const state of ['undo', 'erase', 'exclude', 'dispose', 'readonly', 'off']) {
    const b = board(), first = b.add();
    b.add(30);
    let resolve;
    b.setReply(new Promise(done => { resolve = done; }));
    const pending = b.queue.flush();
    await new Promise(setImmediate);
    assert.equal(b.calls, 1);
    if (state === 'undo') b.cache.delete(first.elementId);
    if (state === 'erase') b.cache.set(first.elementId, { element: { ...first, version: 2 } });
    if (state === 'dispose') b.queue.dispose();
    if (state === 'exclude') b.queue.exclude([first]);
    if (state === 'readonly') b.ctx.readOnly = true;
    if (state === 'off') b.settings.auto = false;
    resolve({ text: 'good', confidence: 1 });
    await pending;
    assert.equal(b.writes.length, 0, state);
    assert.equal(b.queue.pending, false);
  }
});

test('识别期间继续书写，将新笔合并后再识别，整词只写一次且可完整恢复', async () => {
  const b = board(), first = b.add();
  let resolve;
  b.setReply(new Promise(done => { resolve = done; }));
  const pending = b.queue.flush();
  await new Promise(setImmediate);
  const second = b.add(30);
  resolve({ text: 'go', confidence: 1 });
  await pending;
  assert.equal(b.writes.length, 0);
  b.setReply({ text: 'good', confidence: .97 });
  await b.queue.flush();
  assert.equal(b.writes.length, 1);
  assert.equal(b.writes[0].map(op => op.op).join(), 'delete,delete,add');
  const [entry] = b.cache.values();
  assert.equal(entry.note.text, 'good');
  assert.equal(entry.note.foreground, '#123456');
  await b.edits.restoreWord(entry);
  assert.equal(b.history.length, 2);
  assert.deepEqual([...b.cache.values()].map(e => [...e.element.payload]), [[...first.payload], [...second.payload]]);
  assert.equal(b.queue.pending, false);
});

test('邻近词启用统一行距和加粗，原笔位置仍独立保存', async () => {
  const b = board();
  Object.assign(b.settings, { uniform: true, dynamicBold: true, snap: 100 });
  b.add();
  await b.queue.flush();
  const next = b.add(10, 45);
  await b.queue.flush();
  const word = b.history[1].added[0], n = b.api.readNote(word);
  assert.equal(word.bounds.minY, 40);
  assert.equal(n.bold, true);
  assert.equal(n.handwriting.strokes[0].bounds.minY, next.bounds.minY);
});

test('跨行、远处散笔和超过整词上限的笔画不能局部转写，忙碌退出保留原迹', async () => {
  for (const state of ['row', 'far', 'overflow', 'busy']) {
    const b = board();
    b.add();
    if (state === 'row') b.add(28, 45);
    if (state === 'far') b.add(300, 10);
    if (state === 'overflow') for (let i = 0; i < 64; i++) b.add();
    if (state === 'busy') b.ctx.inkBusy = true;
    await b.queue.flush();
    assert.equal(b.calls, 0, state);
    assert.equal(b.queue.pending, false);
    assert.equal(b.writes.length, 0);
  }
});
