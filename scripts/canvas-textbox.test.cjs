const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(createElement) {
  const context = vm.createContext({ document: { createElement }, TextEncoder, TextDecoder, clearTimeout, setTimeout });
  for (const file of ['tools', 'canvas-viewport', 'canvas-notes', 'canvas-export']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas', file + '.js'), 'utf8'), context);
  }
  return context.MemoKeepCanvas;
}

for (const [name, w, h, text, lines] of [
  ['iPad 22px 中文末行', 275, 638, '独立文本框换行测试\n'.repeat(20) + '结束标记', 21],
  ['窄框自动折行和空行', 140, 100, '甲乙丙丁戊己庚辛壬癸丑寅\n\n结束标记', 5],
]) {
  test('文本框导出保留全部行并扩展 PNG 和 SVG 边界：' + name, async () => {
    const painted = [];
    const ctx = {
      measureText: s => ({ width: [...s].length * 22 }), fillText: (s, x, y) => painted.push({ s, y }),
      save() {}, restore() {}, setTransform() {}, fillRect() {},
    };
    const api = load(() => ({ getContext: () => ctx, toBlob: cb => cb({}) }));
    const note = { style: 'textbox', w, h, size: 22, text, bold: true, align: 'center' };
    const element = { kind: 'note', bounds: { minX: -100, minY: 0 }, payload: new TextEncoder().encode(JSON.stringify(note)) };
    const data = await api.collectStrokes({ queryViewport: async () => [element] });
    const png = await api.toPng(data, { margin: 0, scale: 1 });
    const svg = api.toSvg(data, { margin: 0 });
    assert.equal(painted.length, lines);
    assert.equal(painted.at(-1).s, '结束标记');
    assert.equal(painted.map(l => l.s).join(''), text.replaceAll('\n', ''));
    assert.equal((svg.match(/<text /g) || []).length, lines);
    assert.match(svg, />结束标记<\/text>/);
    assert.ok(data.bounds.maxY >= painted.at(-1).y + 11);
    assert.ok(png.height >= data.bounds.maxY - data.bounds.minY);
    assert.ok(svg.includes('viewBox="0 0 ' + png.width + ' ' + png.height + '"'));
    assert.equal(data.notes[0].note.h, h);
  });
}

function dragFixture(withInk = false) {
  function node() {
    return {
      dataset: {}, style: {}, events: {}, classList: { toggle() {} }, setAttribute() {},
      appendChild(child) { this.child = child; }, querySelector: node,
      addEventListener(k, fn) { this.events[k] = fn; },
      removeEventListener(k, fn) { if (this.events[k] === fn) delete this.events[k]; },
    };
  }
  const api = load(node), sessions = api.createSessions(), layer = node(), writes = [];
  const bounds = { minX: 50, minY: 20, maxX: 270, maxY: 120 };
  const note = { w: 220, h: 100, style: withInk ? 'plain' : 'textbox', mode: 'text', text: '原文', ink: withInk ? [{}] : [] };
  const cache = new Map([['n', { element: { elementId: 'n', bounds }, note }]]);
  const notes = api.mountNotes({
    root: { ...node(), querySelector: s => s.endsWith('world') ? layer : { getContext: () => ({}) } },
    cache, sessions, view: { z: 1, x: 0, y: 0 }, get visible() { return [...cache.values()]; },
    closePops() {}, drawDry() {}, readJson: () => ({}), putEntry: e => cache.set('n', e),
    nextVersion: () => 2, enqueue: fn => fn(), write: ops => writes.push(...ops),
  });
  notes.render();
  const el = layer.child;
  function send(type, dx = 0, id = 1, handle = 'head') {
    const target = { closest: s => s === '.mkc-note' || s === '.mkc-note-' + handle ? el : null };
    const listener = type === 'pointerdown' ? layer.events[type] : el.events[type];
    listener?.({ type, pointerId: id, target, clientX: 100 + dx, clientY: 50, stopPropagation() {}, preventDefault() {} });
  }
  return { send, el, writes, sessions, bounds, notes, current: () => cache.get('n').element };
}

for (const handle of ['head', 'resize']) {
  test('文本框取消后恢复且正常抬笔仅提交一次：' + handle, () => {
    const { send, writes, current, bounds, sessions, notes, el } = dragFixture();
    send('pointerdown', 0, 1, handle);
    send('pointermove', -40);
    send('pointercancel');
    send('pointerup');
    notes.flush();
    assert.equal(writes.length, 0);
    assert.equal(sessions.has('note-drag'), false);
    assert.deepEqual(current().bounds, bounds);
    assert.doesNotMatch(el.style.cssText, /left:10px|width:180px/);
    send('pointerdown', 0, 1, handle);
    send('pointermove', -40);
    send('pointerup');
    assert.equal(writes.length, 1);
    assert.equal(current().bounds.maxX, 230);
    assert.equal(current().bounds.minX, handle === 'head' ? 10 : 50);
  });
}

test('非发起指针不能结束拖动，双指接管恢复带笔迹便利贴的缓存坐标', () => {
  const { send, current, bounds, sessions, writes } = dragFixture(true);
  send('pointerdown');
  send('pointermove', -40);
  assert.equal(current().bounds.minX, 10);
  send('pointercancel', 0, 2);
  assert.ok(sessions.has('note-drag'));
  sessions.cancelAll();
  assert.deepEqual({ ...current().bounds }, bounds);
  assert.equal(writes.length, 0);
});

test('失去指针捕获后不提交拖动，忽略其他指针移动及迟到的抬笔', () => {
  const { send, el, current, bounds, writes, sessions } = dragFixture();
  send('pointerdown');
  send('pointermove', -40);
  send('pointermove', 90, 2);
  assert.equal(el.style.left, '10px');
  send('lostpointercapture');
  send('pointerup');
  assert.equal(sessions.has('note-drag'), false);
  assert.deepEqual(current().bounds, bounds);
  assert.equal(writes.length, 0);
});
