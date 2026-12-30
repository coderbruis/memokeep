const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function runtime() {
  const context = vm.createContext({
    URL, TextEncoder, TextDecoder, btoa, atob, setTimeout, clearTimeout, crypto: require('node:crypto').webcrypto, document: { baseURI: 'https://example.invalid/' },
    MemoKeepInk: { startInkWorker: () => ({}) },
  });
  for (const name of ['canvas-pages', 'canvas-notes', 'canvas-persistence', 'canvas-recovery', 'canvas-board']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas', name + '.js'), 'utf8'), context);
  }
  return context.MemoKeepCanvas;
}

function fixture() {
  const ns = runtime(), drafts = new Map(), elements = new Map();
  const warnings = [];
  const log = {
    keys: async prefix => [...drafts.keys()].map(key => JSON.parse(key)).filter(key => prefix.every((v, i) => v === key[i])),
    read: async key => structuredClone(drafts.get(JSON.stringify(key))),
    exists: async key => drafts.has(JSON.stringify(key)),
    async replace(key, value, previous, strokes = []) {
      drafts.set(JSON.stringify(key), structuredClone(value));
      if (previous) drafts.delete(JSON.stringify(previous));
      for (const raw of strokes) drafts.delete(JSON.stringify(raw));
    },
    remove: async key => drafts.delete(JSON.stringify(key)),
  };
  const info = { canvasId: 'a', title: '测试' };
  const store = {
    meta: async () => ({ deviceId: 'device', workspaceId: 'work' }),
    async applyOps(id, ops) {
      for (const { element } of ops) elements.set(element.elementId, element);
    },
    async setLayout(id, layout) { return layout; },
  };
  const open = (choose = () => assert.fail('不应恢复其他库的草稿')) => ns.prepareCanvasStore(store, info, choose, { log, warn: message => warnings.push(message) });
  return { open, info, store, drafts, elements, log, warnings, ns };
}

const ops = [{ op: 'add', element: { elementId: 'stroke', version: '1@test', payload: new Uint8Array([0, 255]) } }];

test('写入失败后重开可恢复二进制笔迹和布局，取消和二次失败保留草稿', async () => {
  const { open, info, store, drafts, elements } = fixture();
  const original = { ...store };
  const fail = async () => { throw new Error('disk full'); };
  store.applyOps = store.setLayout = fail;
  const first = await open();
  await assert.rejects(first.applyOps('a', ops), /disk full/);
  await assert.rejects(first.setLayout('a', { pages: [[1, 2]] }), /disk full/);
  assert.equal(first.hasDraft('ops'), true);
  first.release();
  assert.equal(await open(() => 'cancel'), null);
  await assert.rejects(open(() => 'recover'), /disk full/);
  assert.equal(drafts.size, 2);
  Object.assign(store, original);
  await open(() => 'recover');
  assert.deepEqual(elements.get('stroke'), ops[0].element);
  assert.deepEqual(info.layout.pages, [[1, 2]]);
  assert.equal(drafts.size, 0);
  await open();
});

test('提交后丢失响应，恢复沿用原始编号和版本，已完成的批次不重复恢复', async () => {
  const { open, store, drafts, elements } = fixture();
  const apply = store.applyOps;
  store.applyOps = async (...args) => { await apply(...args); throw new Error('lost reply'); };
  const first = await open();
  await assert.rejects(first.applyOps('a', ops), /lost reply/);
  first.release();
  assert.equal(elements.size, 1);
  store.applyOps = apply;
  await open(() => 'recover');
  assert.equal(elements.size, 1);
  assert.equal(drafts.size, 0);
  await open();
});

test('不同工作空间、恢复后的设备和其他画布不会读取原草稿，明确放弃才删除', async () => {
  const { open, store, info, drafts } = fixture();
  const meta = store.meta;
  store.applyOps = async () => { throw new Error('denied'); };
  const first = await open();
  await assert.rejects(first.applyOps('a', ops), /denied/);
  first.release();
  store.meta = async () => ({ deviceId: 'device', workspaceId: 'other' });
  await open();
  store.meta = async () => ({ deviceId: 'restored', workspaceId: 'work' });
  await open();
  store.meta = meta;
  info.canvasId = 'b';
  await open();
  info.canvasId = 'a';
  assert.equal(drafts.size, 1);
  await open(() => 'discard');
  assert.equal(drafts.size, 0);
});

function boardFixture() {
  const ns = runtime(), handlers = {}, events = [];
  const container = {
    classList: { add() {}, toggle() {} }, addEventListener() {},
    querySelector(selector) {
      return { cloneNode() {}, replaceWith() {}, setAttribute() {}, addEventListener(type, fn) { handlers[selector] = fn; } };
    },
  };
  const editor = { flush: async () => ({ success: false }), destroy: () => events.push('destroy') };
  ns.mountCanvasEditor = () => editor;
  ns.paperOf = () => ({});
  ns.exportCanvas = async (_, ink, options) => { events.push(options.canvasId); return {}; };
  const board = ns.createCanvasBoard(container, { store: {}, onBack: () => events.push('back') });
  const exportPng = async () => {
    handlers['.mk-canvas-export-menu']({ target: { closest: () => ({ dataset: { format: 'png' } }) } });
    await new Promise(setImmediate);
  };
  return { board, editor, events, exportPng, back: handlers['.mk-canvas-back'] };
}

test('布局或笔迹失败阻止返回、切换和导出，重试成功后才能离开', async () => {
  const { board, editor, events, exportPng, back } = boardFixture();
  await board.open({ canvasId: 'a' });
  await back();
  assert.equal(await board.open({ canvasId: 'b' }), false);
  await exportPng();
  editor.flush = async () => { throw new Error('disk full'); };
  assert.equal(await board.close(), false);
  assert.equal(board.current.canvasId, 'a');
  assert.deepEqual(events, []);
  editor.flush = async () => ({ success: true });
  await exportPng();
  await back();
  assert.deepEqual(events, ['a', 'destroy', 'back']);
  assert.equal(board.current, null);
});

test('并发切换只允许最后一次挂载，过期导出不能导出另一张画布', async () => {
  const { board, editor, events, exportPng } = boardFixture();
  await board.open({ canvasId: 'a' });
  let release;
  editor.flush = () => new Promise(resolve => { release = resolve; });
  const exporting = exportPng();
  editor.flush = async () => ({ success: true });
  const first = board.open({ canvasId: 'b' });
  const second = board.open({ canvasId: 'c' });
  assert.deepEqual(await Promise.all([first, second]), [false, true]);
  release({ success: true });
  await exporting;
  assert.deepEqual(events, ['destroy']);
  assert.equal(board.current.canvasId, 'c');
});

test('两个编辑实例各自保存笔迹和布局，另一实例成功不能清掉失败草稿', async () => {
  const { open, store, drafts, elements } = fixture();
  const original = { ...store };
  const a = await open(), b = await open();
  store.applyOps = store.setLayout = async () => { throw new Error('busy'); };
  await assert.rejects(a.applyOps('a', ops), /busy/);
  await assert.rejects(a.setLayout('a', { pages: [[0, 0]] }), /busy/);
  const keys = [...drafts.keys()];
  const third = await open(); // 不提示恢复其他活跃编辑器的草稿
  third.release();
  Object.assign(store, original);
  await b.applyOps('a', [{ element: { elementId: 'other' } }]);
  await b.setLayout('a', { pages: [[0, 1]] });
  assert.deepEqual([...drafts.keys()], keys);
  assert.ok(a.hasDraft('ops') && a.hasDraft('layout'));
  assert.ok(!b.hasDraft('ops') && !b.hasDraft('layout'));
  a.release();
  await open(() => 'recover');
  assert.equal(drafts.size, 0);
  assert.equal(elements.size, 2);
});

test('两份失败草稿可独立选择处理，同一会话的重试只更新自己的批次', async () => {
  const { open, store, drafts } = fixture();
  const a = await open(), b = await open();
  store.applyOps = async () => { throw new Error('busy'); };
  await assert.rejects(a.applyOps('a', ops), /busy/);
  const [old] = drafts.keys();
  await assert.rejects(b.applyOps('a', ops), /busy/);
  await assert.rejects(a.applyOps('a', ops), /busy/);
  assert.equal(drafts.size, 2);
  assert.equal(drafts.has(old), false);
  a.release(); b.release();
  const choices = ['discard', 'cancel'];
  assert.equal(await open(() => choices.shift()), null);
  assert.equal(drafts.size, 1);
});

test('配额耗尽时笔迹和布局仍写入正本，草稿与正本均失败不能声称已有草稿', async () => {
  const { open, store, elements, log, warnings, drafts } = fixture();
  const editor = await open();
  log.replace = async () => { throw new Error('QuotaExceededError'); };
  await editor.applyOps('a', ops);
  assert.equal(elements.size, 1);
  const layout = { pages: [[1, 1]] };
  assert.equal(await editor.setLayout('a', layout), layout);
  assert.equal(warnings.length, 1);
  store.applyOps = store.setLayout = async () => { throw new Error('disk full'); };
  await assert.rejects(editor.applyOps('a', ops), /disk full/);
  await assert.rejects(editor.setLayout('a', layout), /disk full/);
  assert.ok(!editor.hasDraft('ops') && !editor.hasDraft('layout'));
  assert.equal(drafts.size, 0);
});

test('新批次草稿失败不冒用上一批确认，正本重试成功才清理旧草稿', async () => {
  const { open, store, drafts, log } = fixture();
  const editor = await open();
  const apply = store.applyOps;
  store.applyOps = async () => { throw new Error('disk full'); };
  await assert.rejects(editor.applyOps('a', ops), /disk full/);
  log.replace = async () => { throw new Error('quota'); };
  await assert.rejects(editor.applyOps('a', [...ops, ...ops]), /disk full/);
  assert.equal(editor.hasDraft('ops'), false);
  assert.equal(drafts.size, 1);
  store.applyOps = apply;
  await editor.applyOps('a', [...ops, ...ops]);
  assert.equal(drafts.size, 0);
});

test('草稿库打不开或清理失败不把已提交的写入报告为失败', async () => {
  const { open, log, elements, warnings } = fixture();
  log.keys = log.remove = async () => { throw new Error('unavailable'); };
  const editor = await open();
  await editor.applyOps('a', ops);
  assert.equal(elements.size, 1);
  assert.equal(editor.hasDraft('ops'), false);
  assert.ok(warnings.length);
});

test('旧版四段键仍能恢复，不会误删其他画布', async () => {
  const { open, drafts, elements } = fixture();
  for (const id of ['a', 'b']) drafts.set(JSON.stringify(['device', 'work', id, 'ops']), ops);
  await open(() => 'recover');
  assert.equal(elements.size, 1);
  assert.equal(drafts.size, 1);
});

test('离开前按会话和批次复核草稿，外部清理后拒绝依赖过时的内存标记', async () => {
  const { open, store, drafts } = fixture();
  const editor = await open();
  store.applyOps = async () => { throw new Error('busy'); };
  await assert.rejects(editor.applyOps('a', ops), /busy/);
  assert.equal(await editor.verifyDraft('ops'), true);
  drafts.clear();
  assert.equal(await editor.verifyDraft('ops'), false);
});

test('较早的提交回执不能删除新批次的草稿', async () => {
  const { open, store, drafts } = fixture();
  const editor = await open();
  const first = Promise.withResolvers(), written = Promise.withResolvers();
  store.applyOps = async () => { written.resolve(); await first.promise; };
  const save = editor.applyOps('a', ops);
  await written.promise;
  store.applyOps = async () => { throw new Error('busy'); };
  await assert.rejects(editor.applyOps('a', [...ops, ...ops]), /busy/);
  first.resolve();
  await save;
  assert.equal(drafts.size, 1);
  assert.equal(await editor.verifyDraft('ops'), true);
});

const input = { elementId: '01234567-1234-7000-8000-1234ffffffff', z: '1', version: '3@test', raw: [1, 2, 3] };
const pieces = [1, 2].map(n => ({ bounds: [0, n, 10, 20], bytes: new Uint8Array([n]) }));

test('原始笔迹重开经确认后再计算，失败保留，响应丢失后跨分段重放不重复', async () => {
  const { open, ns, store, drafts, elements } = fixture();
  const first = await open();
  await first.stageStroke(input);
  await first.stageStroke(input);
  first.release();
  assert.equal(drafts.size, 1);
  assert.equal(await open(() => 'cancel'), null);
  ns.canvasInk().commit = async () => { throw new Error('worker'); };
  await assert.rejects(open(() => 'recover'), /worker/);
  ns.canvasInk().commit = async (_, raw) => { assert.deepEqual([...raw], input.raw); return pieces; };
  const apply = store.applyOps;
  store.applyOps = async (...args) => { await apply(...args); throw new Error('lost'); };
  await assert.rejects(open(() => 'recover'), /lost/);
  assert.equal(drafts.size, 1);
  store.applyOps = apply;
  await open(() => 'recover');
  assert.equal(elements.size, 2);
  assert.equal(elements.get(input.elementId).version, input.version);
  assert.equal(elements.get('01234567-1234-7000-8000-123400000000').bounds.minY, 2);
  assert.equal(drafts.size, 0);
});

test('笔迹重算后由操作草稿接管，恢复时无需再次调用笔迹引擎', async () => {
  const { open, ns, store, drafts, elements } = fixture();
  const first = await open();
  await first.stageStroke(input);
  const result = await ns.strokeElements({ commit: async () => pieces }, input);
  const apply = store.applyOps;
  store.applyOps = async () => { throw new Error('disk'); };
  await assert.rejects(first.applyOps('a', result.map(element => ({ op: 'add', element }))), /disk/);
  first.release();
  assert.deepEqual([...drafts.keys()].map(key => JSON.parse(key)[3]), ['ops']);
  store.applyOps = apply;
  await open(() => 'recover');
  assert.equal(elements.size, 2);
  assert.equal(drafts.size, 0);
});

function persistence(ns, store, layout, confirmed = []) {
  return ns.createCanvasPersistence({
    canvasId: 'a', store, stats: {}, report() {}, onError() {}, onBlocked() {},
    active: () => false, readOnly: () => false, flushNotes() {}, layout,
    onLayout: value => confirmed.push(value),
  });
}

test('自动补页与元素是同一批，失败保留整批并复核后才能离开，重开原子恢复', async () => {
  const { open, ns, store, drafts, info } = fixture();
  const layout = { pages: [[0, 0], [1, 0]], anchors: [] };
  const attempts = [];
  store.saveBatch = async (id, batch) => { attempts.push(batch); throw new Error('disk'); };
  const first = await open();
  const queue = persistence(ns, first, () => layout);
  try {
    await queue.enqueue(async () => { queue.saveLayout(); await queue.write(ops); });
    assert.equal((await queue.flush()).success, false);
    assert.equal(await queue.canLeaveDraft(), true);
    assert.equal(drafts.size, 1);
    assert.equal(JSON.parse([...drafts.keys()][0])[3], 'batch');
    assert.ok(attempts.length >= 2);
    for (const batch of attempts) {
      assert.deepEqual(structuredClone(batch.ops), ops);
      assert.deepEqual(batch.layout, layout);
    }
    queue.saveLayout();
    assert.equal(await queue.canLeaveDraft(), false);
  } finally { queue.dispose(); first.release(); }
  await assert.rejects(open(() => 'recover'), /disk/);
  assert.equal(info.layout, undefined);
  assert.equal(drafts.size, 1);
  let recovered;
  store.saveBatch = async (id, value) => { recovered = value; };
  (await open(() => 'recover')).release();
  assert.deepEqual(recovered, { ops, layout });
  assert.deepEqual(info.layout, layout);
  assert.equal(drafts.size, 0);
});

test('混合批次在途时编辑新版布局，旧回执不覆盖新版本', async () => {
  const { open, ns, store } = fixture();
  let release, start, revision = 1;
  const started = new Promise(resolve => { start = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const confirmed = [], writes = [];
  store.saveBatch = async (id, batch) => {
    writes.push([batch.ops.length, batch.layout.revision]);
    start(); await gate;
  };
  const first = await open();
  const queue = persistence(ns, first, () => ({ revision }), confirmed);
  try {
    queue.enqueue(() => { queue.saveLayout(); return queue.write(ops); });
    await started;
    revision++;
    queue.saveLayout({ now: true });
    release();
    assert.equal((await queue.flush()).success, true);
    assert.deepEqual(writes, [[1, 1], [0, 2]]);
    assert.deepEqual(confirmed, [{ revision: 2 }]);
  } finally { queue.dispose(); first.release(); }
});

test('抬笔立即暂存，前一笔阻塞或 Worker 尚未返回时重开也能恢复并补页', async () => {
  const { open, ns, store, drafts, info } = fixture();
  const writes = [];
  store.saveBatch = async (id, batch) => { writes.push(batch); };
  ns.canvasInk().commit = async () => [{ bytes: new Uint8Array([1]), bounds: [770, 10, 780, 20] }];
  const first = await open(), queue = persistence(ns, first, () => ({}));
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  queue.enqueueStroke(input, async () => {
    assert.equal(drafts.size, 1);
    entered();
    await new Promise(() => {});
  }, assert.fail);
  await started;
  queue.enqueueStroke({ ...input, elementId: '01234567-1234-7000-8000-2234ffffffff' }, assert.fail, assert.fail);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(drafts.size, 2);
  assert.equal(queue.unsavedCount, 2);
  queue.dispose(); first.release();
  (await open(() => 'recover')).release();
  assert.equal(writes.length, 2);
  assert.equal(writes[0].ops[0].element.elementId, input.elementId);
  assert.deepEqual(structuredClone(info.layout.pages), [[0, 0], [1, 0]]);
  assert.equal(drafts.size, 0);
});

test('便利贴原始笔迹恢复保留新文字，响应丢失后不重复追加', async () => {
  const { open, ns, store, drafts } = fixture();
  const noteBounds = { minX: 1, minY: 2, maxX: 201, maxY: 202 };
  const first = await open();
  await first.stageStroke({ ...input, noteId: 'note', noteBounds });
  first.release();
  ns.canvasInk().commit = async () => pieces;
  let element = { elementId: 'note', kind: 'note', bounds: noteBounds, version: '9@other',
    payload: new TextEncoder().encode(JSON.stringify({ text: 'later', ink: [] })) };
  store.queryViewport = async () => [];
  await assert.rejects(open(() => 'recover'), /便利贴/);
  assert.equal(drafts.size, 1);
  store.queryViewport = async () => [element];
  let writes = 0;
  store.applyOps = async (id, rows) => { writes++; element = rows[0].element; throw new Error('lost'); };
  await assert.rejects(open(() => 'recover'), /lost/);
  (await open(() => 'recover')).release();
  assert.equal(writes, 1);
  assert.equal(ns.readNote(element).text, 'later');
  assert.equal(ns.readNote(element).ink.length, 2);
  assert.equal(drafts.size, 0);
});

test('正常落笔将原始采样原子替换成混合批次，原生提交后才清理', async () => {
  const { open, ns, store, drafts } = fixture();
  const seen = [];
  store.saveBatch = async () => { seen.push([...drafts.keys()].map(k => JSON.parse(k)[3])); };
  const first = await open(), queue = persistence(ns, first, () => ({ pages: [[0, 0]] }));
  try {
    await queue.enqueueStroke(input, async data => {
      seen.push([...drafts.keys()].map(k => JSON.parse(k)[3]));
      return ns.strokeElements({ commit: async () => pieces }, data);
    }, elements => {
      queue.saveLayout();
      return queue.write(elements.map(element => ({ op: 'add', element })));
    });
    assert.deepEqual(seen, [['stroke'], ['batch']]);
    assert.equal(drafts.size, 0);
    assert.equal((await queue.flush()).success, true);
  } finally { queue.dispose(); first.release(); }
});

test('同一版布局再次读取失败时，旧混合草稿不能覆盖新加入的元素', async () => {
  const { open, ns, store } = fixture();
  let unreadable = false;
  store.saveBatch = async () => { throw new Error('disk'); };
  const first = await open(), queue = persistence(ns, first, () => {
    if (unreadable) throw new Error('layout');
    return { pages: [[0, 0]] };
  });
  try {
    await queue.enqueue(() => { queue.saveLayout(); return queue.write(ops); });
    assert.equal(await queue.canLeaveDraft(), true);
    unreadable = true;
    await queue.enqueue(() => queue.write([{ op: 'delete', elementId: 'other', version: '2@test' }]));
    assert.equal(await queue.canLeaveDraft(), false);
  } finally { queue.dispose(); first.release(); }
});
