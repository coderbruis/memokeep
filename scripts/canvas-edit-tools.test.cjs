const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const dir = path.join(__dirname, '../web/canvas');
function load() {
  const context = vm.createContext({ TextEncoder, TextDecoder, Uint8Array,
    document: { createElement: () => ({ getContext: () => ({ measureText: s => ({ width: s.length * 12 }) }) }) } });
  for (const f of ['tools', 'canvas-edit-tools', 'canvas-toolbar', 'canvas-notes', 'canvas-export']) {
    vm.runInContext(fs.readFileSync(path.join(dir, f + '.js'), 'utf8'), context);
  }
  return context.MemoKeepCanvas;
}
const ns = load();
const point = (x, y) => ({ x, y });
const a = point(20, 30), b = point(140, 120);
test('工具栏与社区入口注册编辑工具，普通笔保持默认入口', () => {
  for (const key of ['shape', 'lasso', 'text', 'pen']) assert.ok(ns.toolbarMarkup().includes('data-tool="' + key + '"'));
  const ruler = ns.toolbarMarkup().match(/<button\b[^>]*data-act="ruler"[^>]*>/)?.[0];
  assert.match(ruler, /aria-label="直尺"/);
  assert.match(ruler, /aria-pressed="false"/);
  assert.doesNotMatch(ruler, /data-tool=/);
  for (const name of ['../index.html', 'playground.html']) {
    const s = fs.readFileSync(path.join(dir, name), 'utf8');
    assert.match(s, /canvas-edit-tools\.js[\s\S]+canvas-editor\.js/);
    assert.match(s, /canvas-ruler-model\.js[\s\S]+canvas-ruler\.js[\s\S]+canvas-editor\.js/);
  }
});
test('图形支持反向拖拽、闭合、等距虚线、箭头和点击取消', () => {
  for (const kind of ['rect', 'round', 'oval', 'triangle']) {
    const [p] = ns.shapePaths(kind, [b, a]);
    assert.deepEqual(p[0], p.at(-1));
    assert.ok(p.every(q => q.x >= a.x && q.x <= b.x && q.y >= a.y && q.y <= b.y));
    assert.equal(ns.shapePaths(kind, [a, a]).length, 0);
  }
  assert.equal(ns.shapePaths('arrow', [b, a])[0][1], a);
  assert.equal(ns.shapePaths('line', [a, b])[0].length, 2);
  const dash = ns.shapePaths('dash', [a, b]);
  assert.ok(dash.length > 1 && dash.every(line => line.length === 2));
});
test('手绘规整仅在图形模式匹配直线、矩形、三角和椭圆', () => {
  for (const kind of ['line', 'rect', 'triangle', 'oval']) {
    const expected = ns.shapePaths(kind, [a, b]);
    assert.deepEqual(ns.shapePaths('auto', expected[0]), expected);
  }
});
test('自由套索按凹多边形命中，不把外接矩形里的空白算入', () => {
  const poly = [point(0, 0), point(60, 0), point(30, 20), point(60, 60), point(0, 60)];
  assert.ok(ns.insideSelection(point(20, 30), poly));
  assert.ok(!ns.insideSelection(point(55, 30), poly));
});
test('独立文本框读取、样式限制、透明 SVG、安全转义和普通便利贴兼容', () => {
  const read = data => ns.readNote({ payload: new TextEncoder().encode(JSON.stringify(data)) });
  const n = read({ style: 'textbox', text: '<b>中&文', size: 25, foreground: '#cd0033', align: 'right', bold: true });
  const svg = ns.toSvg({ notes: [{ x: 0, y: 0, w: n.w, h: n.h, note: n }], strokes: [],
    bounds: { minX: 0, minY: 0, maxX: 220, maxY: 200 } });
  assert.match(svg, /text-anchor="end".*font-weight="700".*font-size="25".*#cd0033.*&lt;b&gt;中&amp;文/);
  assert.doesNotMatch(svg, /FFE88A/);
  assert.equal(read({ style: 'textbox', size: 200, foreground: 'red" onclick="' }).foreground, '#252a36');
  assert.equal(read({ style: 'textbox', size: 200 }).size, 96);
  assert.equal(read({ text: '旧便利贴' }).mode, 'ink');
});
test('WASM 已保存笔迹移动、缩放和换色保留压力、时间、笔锋及透明度', async () => {
  const wasm = await import(path.join(dir, '../vendor/memokeep-ink/memokeep_ink_wasm.js'));
  wasm.initSync({ module: fs.readFileSync(path.join(dir, '../vendor/memokeep-ink/memokeep_ink_wasm_bg.wasm')) });
  const { createInkCore } = await import(path.join(dir, 'ink-core.js'));
  const run = createInkCore(wasm);
  const style = { tool: 0, width: 2, flags: 15, nibFlatness: .4, nibAngle: .75, color: 0x22334488 };
  const points = new Float64Array([10, 20, .3, .1, .2, 0, 50, 30, .7, .2, .3, 25]);
  const original = run({ op: 'commit', points, style }).result.strokes[0].bytes;
  const apply = change => run({ op: 'transform', payloads: [original], change }).result;
  const changed = apply({ x: 10, y: 20, dx: 12, dy: -4, scale: 2, color: 0xFF3322FF });
  const src = wasm.decodeStroke(original), dst = wasm.decodeStroke(changed.strokes[0].bytes);
  const from = src.points, to = dst.points, pen = dst.style;
  assert.equal(pen.color, 0xFF332288);
  assert.equal(pen.width, 4);
  assert.equal(pen.flags, 15);
  assert.equal(to.length, from.length);
  for (let i = 0; i < from.length; i += 6) {
    assert.equal(to[i], (from[i] - 10) * 2 + 22);
    assert.equal(to[i + 1], (from[i + 1] - 20) * 2 + 16);
    assert.deepEqual(to.slice(i + 2, i + 6), from.slice(i + 2, i + 6));
  }
  assert.ok(apply({ scale: 0 }).error);
  assert.ok(run({ op: 'transform', payloads: [original, new Uint8Array(1)], change: {} }).result.error);
  pen.free(); src.free(); dst.free();
});
test('细长笔画穿过选区、完全包含选区及边界接触均可命中，空白处不命中', () => {
  const polygon = ns.shapePaths('rect', [a, b])[0];
  const hit = raw => ns.intersectsSelection(new Float32Array(raw), polygon);
  assert.ok(hit([0, 60, 200, 60, 200, 61, 0, 61]));
  assert.ok(hit([0, 0, 200, 0, 200, 200, 0, 200]));
  assert.ok(hit([0, 30, 20, 30, 20, 31, 0, 31]));
  assert.equal(hit([0, 0, 200, 0, 200, 20, 0, 20]), false);
});

test('编辑工具不接管普通笔和只读输入，双指打断、指针取消和迟到的选区结果不提交', async () => {
  const node = () => ({
    attrs: {}, children: [], samples: [],
    classList: { toggle() {}, remove() {} },
    setAttribute(key, value) { this.attrs[key] = String(value); },
    replaceChildren() { this.children = []; }, append(child) { this.children.push(child); },
    addEventListener() {}, createSVGPoint: () => ({}),
    get points() { return { appendItem: p => this.samples.push(p) }; },
  });
  const context = vm.createContext({ clearTimeout, document: { createElement: node, createElementNS: node } });
  for (const file of ['tools', 'canvas-viewport', 'canvas-edit-tools']) {
    vm.runInContext(fs.readFileSync(path.join(dir, file + '.js'), 'utf8'), context);
  }
  const api = context.MemoKeepCanvas;
  const sessions = api.createSessions();
  let bar, finish, pending, preview;
  const tools = { tool: 'pen', strokeStyle: () => ({ style: { width: 2, color: 255 } }) };
  const ctx = {
    sessions, root: { append(svg, el) { preview = svg; bar = el; } }, view: { x: 0, y: 0, z: 1 },
    local: e => e, toWorld: p => p, enqueue: fn => { pending = fn(); },
    visible: [{ element: { kind: 'stroke', bounds: { minX: 60, minY: 40, maxX: 80, maxY: 60 } } }],
    ink: { render: () => new Promise(resolve => { finish = resolve; }) },
  };
  const edit = api.mountEditTools(ctx, tools);
  const e = { pointerId: 1, x: 140, y: 120 };
  assert.equal(edit.down(e, a), false);
  tools.tool = 'shape';
  ctx.readOnly = true;
  assert.equal(edit.down(e, a), false);
  ctx.readOnly = false;
  edit.down(e, a);
  edit.move(e);
  sessions.cancelAll();
  assert.equal(edit.move(e, true), false);
  edit.down(e, a);
  edit.move({ ...e, type: 'pointercancel' }, true);
  assert.equal(pending, undefined);
  tools.tool = 'lasso';
  edit.down(e, a);
  edit.move({ ...e, y: 30 });
  const line = preview.children[0];
  edit.move({ ...e, y: 80 });
  assert.equal(preview.children.length, 1);
  assert.equal(preview.children[0], line);
  assert.deepEqual(line.samples, [a, point(140, 30), point(140, 80)], '笔尖与起点间没有额外的闭合线');
  assert.deepEqual(line.attrs, {
    fill: 'none', stroke: '#38aef8', 'stroke-width': '2.2', 'stroke-dasharray': '7 6',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round',
  });
  edit.move(e, true);
  assert.equal(preview.children.length, 0);
  tools.tool = 'pen';
  edit.reset();
  finish([{ polygon: [60, 40, 80, 40, 80, 60] }]);
  await pending;
  assert.equal(bar.hidden, true);
  tools.tool = 'lasso';
  ctx.toast = message => assert.fail('圈选空白处不应弹出提示：' + message);
  edit.down(e, a);
  edit.move({ ...e, x: 40, y: 30 });
  edit.move({ ...e, x: 40, y: 60 }, true);
  await pending;
  assert.equal(preview.children.length, 0);
  assert.match(bar.innerHTML, /自由圈选/);
  assert.match(bar.innerHTML, /矩形框选/);
  assert.doesNotMatch(bar.innerHTML, /剪切/);
  assert.equal(edit.screenshotRegion, null);
  ctx.screenshot = () => {};
  ctx.readOnly = true;
  edit.down(e, a);
  edit.move({ ...e, x: 40, y: 30 });
  edit.move({ ...e, x: 40, y: 60 }, true);
  await pending;
  assert.equal(preview.children.length, 1);
  assert.deepEqual(Array.from(edit.screenshotRegion.polygon, p => point(p.x, p.y)), [a, point(40, 30), point(40, 60)]);
  assert.match(bar.innerHTML, /套索截图/);
  assert.doesNotMatch(bar.innerHTML, /制卡|剪切|删除/);
  edit.reset();
  assert.equal(edit.screenshotRegion, null);
});

test('前一笔的美化任务已排队时，后一笔仍须等新的停笔计时结束', async () => {
  const timers = new Set(), queued = [], batches = [];
  const context = vm.createContext({
    document: { createElement: () => ({ addEventListener() {} }), createElementNS: () => ({ setAttribute() {} }) },
    setTimeout(fn, ms) { assert.equal(ms, 600); timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  vm.runInContext(fs.readFileSync(path.join(dir, 'canvas-edit-tools.js'), 'utf8'), context);
  const cache = new Map();
  const { natural } = context.MemoKeepCanvas.mountEditTools({
    root: { append() {} }, cache, enqueue: fn => queued.push(fn),
    ink: { restyle(items) { batches.push([...items]); return items.map(() => null); } },
  }, { natural: { auto: true, strength: 50 } });
  function write(id) {
    const element = { elementId: id, version: 1, payload: id };
    cache.set(id, { element });
    natural.add({ added: [element] });
  }
  function expire() {
    assert.equal(timers.size, 1);
    const [fn] = timers;
    timers.delete(fn);
    fn();
  }
  write('a');
  expire();
  write('b');
  await queued.shift()();
  assert.deepEqual(batches, []);
  expire();
  await queued.shift()();
  assert.deepEqual(batches, [['a', 'b']]);
  assert.equal(natural.pending, false);
});

function penEdits(clock = {}) {
  const dom = { created: 0, replaced: 0, writes: 0 };
  const node = () => ({
    classList: { toggle() {}, remove() {} },
    addEventListener(name, handle) { this[name] = handle; }, querySelector() { return this; },
    style: {}, attrs: {}, children: [], get firstChild() { return this.children[0]; },
    append(...children) { this.children.push(...children); }, insertAdjacentHTML() {},
    setAttribute(key, value) { dom.writes++; this.attrs[key] = String(value); },
    replaceChildren(...children) { dom.replaced++; this.children = children; },
  });
  const context = vm.createContext({ clearTimeout, setTimeout, ...clock,
    document: { createElement: node, createElementNS() { dom.created++; return node(); } } });
  for (const file of ['tools', 'canvas-viewport', 'canvas-edit-tools']) {
    vm.runInContext(fs.readFileSync(path.join(dir, file + '.js'), 'utf8'), context);
  }
  const api = context.MemoKeepCanvas;
  const element = { elementId: 'raw', version: 1, kind: 'stroke', payload: 0, bounds: { minX: 60, minY: 40, maxX: 80, maxY: 60 } };
  const full = new Map([['raw', { element }]]), cache = new Map(full), writes = [], history = [];
  const tools = { tool: 'lasso', natural: { auto: true, strength: 50 } };
  let bar, pending = Promise.resolve(), id = 1;
  const ctx = {
    root: { append(svg, el) { dom.svg = svg; bar = el; } }, sessions: api.createSessions(),
    view: { x: 0, y: 0, z: 1 }, local: e => e, toWorld: p => p,
    visible: [...cache.values()], cache, overview: { get: (key, version) => full.get(key)?.element.version === version && full.get(key) },
    enqueue: fn => (pending = pending.then(fn)), newId: () => String(++id), nextVersion: () => id,
    removeIds(ids) { for (const key of ids) { cache.delete(key); full.delete(key); } },
    addEntries(entries) { for (const en of entries) { cache.set(en.element.elementId, en); full.set(en.element.elementId, en); } },
    drawDry() {}, write: ops => writes.push(ops), record: step => history.push(step),
    ink: {
      render: () => [{ polygon: [60, 40, 80, 40, 80, 60] }],
      restyle: ([value], strength) => [value === strength ? null : { bytes: strength, bounds: [60, 40, 80, 60] }],
    },
  };
  const edit = api.mountEditTools(ctx, tools, null, list => list.map(element => ({ element })));
  const click = id => bar.click({ target: { closest: () => ({ dataset: { edit: id } }) } });
  return {
    ctx, tools, element, full, writes, history, edit, click, dom, wait: () => pending,
    select() {
      click('rect');
      edit.down({ pointerId: 1 }, a);
      edit.move({ pointerId: 1, ...b }, true);
      return pending;
    },
  };
}

test('套索和图形选框同步更新移动、缩放和旋转，复用 SVG，取消后复位', () => {
  const { ctx, tools, element, edit, dom } = penEdits();
  ctx.view = { x: 4, y: 10, z: 2 };
  ctx.toWorld = p => point((p.x - 4) / 2, (p.y - 10) / 2);
  element.bounds = { minX: 10, minY: 15, maxX: 110, maxY: 65 };
  const start = (x, y) => edit.down({ pointerId: 1 }, point(x, y));
  const move = (x, y) => edit.move({ pointerId: 1, x, y });
  for (const tool of ['lasso', 'shape']) {
    tools.tool = tool;
    edit.selectElements([element]);
    const { created, replaced, writes } = dom;
    const center = dom.svg.firstChild, [body, label] = center.children;
    const rect = body.firstChild;
    assert.equal(center.attrs.transform, 'translate(124 90)');
    start(124, 90);
    for (let i = 1; i <= 30; i++) move(124 + i, 90 + i);
    assert.equal(center.attrs.transform, 'translate(154 120)');
    assert.equal(dom.writes - writes, 30, '每次平移只更新一次变换');
    ctx.sessions.cancelAll();
    assert.equal(center.attrs.transform, 'translate(124 90)');
    start(224, 140);
    move(264, 180);
    assert.equal(center.attrs.transform, 'translate(144 110)');
    assert.equal(rect.attrs.width, '240');
    assert.equal(rect.attrs.height, '140');
    move(24, 40);
    assert.equal(rect.attrs.width, '28');
    assert.equal(rect.attrs.height, '28');
    ctx.sessions.cancelAll();
    start(124, 12);
    move(202, 90);
    assert.equal(body.attrs.transform, 'rotate(90.00)');
    assert.equal(label.textContent, '90°');
    move(46, 90);
    assert.equal(label.textContent, '-90°');
    edit.move({ pointerId: 1, type: 'pointercancel', x: 46, y: 90 }, true);
    assert.equal(body.attrs.transform, 'rotate(0.00)');
    assert.equal(label.textContent, '');
    assert.equal(dom.created, created);
    assert.equal(dom.replaced, replaced);
    edit.reset();
    assert.equal(dom.svg.children.length, 0);
  }
});

test('停笔前快速平移，整板中仍存在的笔迹可自动美化，撤销和换版的笔迹不复活', async () => {
  for (const state of ['offscreen', 'undone', 'replaced']) {
    const { ctx, element, full, writes, edit } = penEdits();
    const step = { added: [element], removed: [] };
    edit.natural.add(step);
    ctx.cache.clear();
    if (state === 'undone') full.clear();
    if (state === 'replaced') full.set('raw', { element: { ...element, version: 2 } });
    await edit.natural.flush();
    assert.equal(edit.natural.pending, false);
    assert.equal(writes.length, state === 'offscreen' ? 1 : 0, state);
    assert.equal(step.added[0].payload, state === 'offscreen' ? 50 : 0);
  }
});

test('原迹美化 Worker 超时后释放写队列，丢弃迟到结果且原笔可恢复', async () => {
  const timers = new Map();
  const { ctx, element, edit, writes, full } = penEdits({
    setTimeout(fn, delay) { timers.set(fn, delay); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  let finish;
  ctx.ink.restyle = () => new Promise(resolve => { finish = resolve; });
  edit.natural.add({ added: [element] });
  const pending = edit.natural.flush();
  await new Promise(setImmediate);
  assert.equal(timers.size, 1);
  const [[expire, delay]] = timers;
  assert.ok(delay > 0 && delay <= 4000);
  expire();
  await assert.rejects(pending, /美化超时/);
  finish([{ bytes: 20, bounds: [60, 40, 80, 60] }]);
  await new Promise(setImmediate);
  assert.equal(edit.natural.pending, false);
  assert.equal(full.get('raw').element, element);
  assert.equal(writes.length, 0);
  assert.equal(timers.size, 0);
});

test('套索点美化后立即完成、换工具或重排，保留已确认的写入且不重开选框', async () => {
  for (const action of ['close', 'pen', 'resize', 'readonly', 'destroy', 'remove']) {
    const { ctx, tools, edit, select, click, wait, writes, history } = penEdits();
    await select();
    assert.equal(edit.selecting, true);
    click('natural');
    await Promise.resolve(); // Worker 已开始，结果未返回。
    if (action === 'pen') tools.tool = 'pen';
    if (action === 'readonly') ctx.readOnly = true;
    if (action === 'destroy') ctx.disposed = true;
    if (action === 'remove') ctx.removeIds(['raw']);
    if (action === 'close') click('close'); else edit.reset();
    await wait();
    assert.equal(writes.length, ['close', 'pen', 'resize'].includes(action) ? 1 : 0, action);
    assert.equal(history.length, writes.length);
    assert.equal(edit.selecting, false);
  }
});

test('套索连续点击美化和恢复时，后一个操作使用前一个的新 ID', async () => {
  const { select, click, wait, writes, history } = penEdits();
  await select();
  click('natural');
  click('original');
  await wait();
  assert.equal(writes.length, 2);
  assert.equal(history[0].added[0].payload, 50);
  assert.equal(history[1].removed[0], history[0].added[0]);
  assert.equal(history[1].added[0].payload, 0);
});

test('圈擦和套索精确命中轮廓，空角、损坏笔迹和非笔迹不删除，支持便利贴偏移', async () => {
  const poly = [point(0, 0), point(10, 0), point(10, 10), point(0, 10)];
  const diagonal = [0, 99, 99, 0, 100, 1, 1, 100];
  const across = [-10, 4, 100, 4, 100, 6, -10, 6];
  const entry = (payload, kind = 'stroke') => ({
    element: { kind, payload, bounds: { minX: -10, minY: 0, maxX: 100, maxY: 100 } },
  });
  const entries = [entry(diagonal), entry(across), entry(null), entry(across, 'note')];
  const ink = { render: async items => items.map(polygon => polygon && { polygon }) };
  const result = await ns.strokesInSelection(ink, entries, poly);
  assert.deepEqual([...result], [entries[1].element]);
  assert.equal(ns.intersectsSelection(across, poly, 0, 100), false);
  assert.equal(ns.intersectsSelection(diagonal, poly, -45, -45), true);
  assert.equal((await ns.strokesInSelection(ink, entries, poly, () => true)).length, 0);
});
