const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(createElement) {
  const context = vm.createContext({ document: { createElement }, TextEncoder, TextDecoder, clearTimeout, setTimeout });
  for (const file of ['tools', 'canvas-viewport', 'canvas-notes', 'canvas-writing', 'canvas-export']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas', file + '.js'), 'utf8'), context);
  }
  return context.MemoKeepCanvas;
}

function wordElement(overrides = {}) {
  const bounds = { minX: -10, minY: 35, maxX: 38, maxY: 47 };
  const stroke = { b: 'AQAA/wAAAG4AAQAAAAAAAAAAgA==', z: 'stroke1', bounds };
  const note = { v: 1, style: 'textbox', text: "don't", size: 8, w: 48, h: 12, bold: true,
    foreground: '#254080', handwriting: { font: 'custom-1', strokes: [stroke] }, ...overrides };
  return { kind: 'note', elementId: 'word', version: '1', bounds, payload: new TextEncoder().encode(JSON.stringify(note)) };
}

test('识别词重开保留小尺寸、异机字体编号和完整原迹，坏数据不得部分恢复', () => {
  const api = load();
  const note = api.readNote(wordElement());
  assert.deepEqual([note.text, note.size, note.w, note.h, note.handwriting.font], ["don't", 8, 48, 12, 'custom-1']);
  assert.equal(note.ink.length, 0);
  const [stroke] = note.handwriting.strokes;
  assert.equal(stroke.b, 'AQAA/wAAAG4AAQAAAAAAAAAAgA==');
  for (const text of ['学习', 'co-op']) assert.ok(api.readNote(wordElement({ text })).handwriting);
  for (const bad of [{ b: 'x' }, { z: null }, { bounds: { ...stroke.bounds, maxX: -22 } }]) {
    const read = api.readNote(wordElement({ handwriting: { font: 'serif', strokes: [stroke, { ...stroke, ...bad }] } }));
    assert.equal(read.handwriting, undefined);
    assert.equal(read.text, note.text);
  }
  assert.equal(api.readNote(wordElement({ text: '<svg/>' })).handwriting, undefined);
  assert.equal(api.readNote(wordElement({ foreground: 'red" onload="x' })).foreground, '#252a36');
});

test('内置字体无需等待本机导入库，首屏先用后备字体时会通知重新排版', async () => {
  const loaded = [];
  const context = vm.createContext({ document: { fonts: {
    check: () => false, load: async (font, text) => loaded.push([font, text]),
  } }, TextEncoder, TextDecoder });
  for (const file of ['canvas-word-fonts', 'canvas-notes']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas', file + '.js'), 'utf8'), context);
  }
  const api = context.MemoKeepCanvas;
  const pending = api.loadWordFont({ text: '春风入画', handwriting: { font: 'yisu-huasha' } });
  assert.deepEqual(loaded, [['400 100px ' + api.wordFont('yisu-huasha'), '春风入画']]);
  assert.equal(await pending, true);
});

test('识别词导出和缩略图按指定字号左下对齐，不折行、不绘制原始笔画', async () => {
  const painted = [];
  const ctx = {
    measureText: () => ({ actualBoundingBoxLeft: 5, actualBoundingBoxRight: 195, actualBoundingBoxAscent: 80, actualBoundingBoxDescent: 20 }),
    translate(x, y) { this.position = [x, y].map(v => +v.toFixed(3)); }, scale(x, y) { this.ratio = [x, y]; },
    fillText(text) { painted.push([text, this.font, this.fillStyle, this.position, this.ratio]); },
    save() {}, restore() {}, setTransform() {}, fillRect() {},
  };
  const canvas = { getContext: () => ctx, toBlob: cb => cb({}) };
  const api = load(() => canvas);
  api.wordFontsReady = Promise.resolve().then(() => { api.wordFont = id => id === 'custom-1' ? '"A B", serif' : 'sans-serif'; });
  const data = await api.collectStrokes({ queryViewport: async () => [wordElement()] });
  const png = await api.toPng(data, { margin: 0, scale: 1 });
  assert.deepEqual([png.width, png.height], [48, 12]);
  api.drawThumbnail(canvas, data);
  assert.equal(painted.length, 2);
  assert.deepEqual(painted[0], ["don't", '600 100px "A B", serif', '#254080', [-9.6, 45.4], [.08, .08]]);
  assert.deepEqual(painted[1], painted[0]);
  const svg = api.toSvg(data, { margin: 0 });
  assert.match(svg, /translate\(0.4 10.4\) scale\(0.08\).*font-family="&quot;A B&quot;, serif".*font-weight="600".*#254080.*>don't<\/text>/);
  assert.doesNotMatch(svg, /stroke1|AQAA|<path/);
});

test('字间距按画布单位保存，缩略图、PNG 和 SVG 使用相同字形位置，超宽不裁字', async () => {
  const positions = [];
  const ctx = {
    measureText: () => ({ width: 60, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 60,
      actualBoundingBoxAscent: 80, actualBoundingBoxDescent: 20 }),
    fillText: (ch, x) => positions.push([ch, x]),
    translate() {}, scale() {}, save() {}, restore() {}, setTransform() {}, fillRect() {},
  };
  const canvas = { getContext: () => ctx, toBlob: cb => cb({}) };
  const api = load(() => canvas);
  for (const spacing of [-2, 4, 8]) {
    const word = wordElement({ text: '学习', size: 10, spacing });
    const note = api.readNote(word), t = api.wordLayout(note);
    assert.equal(note.spacing, spacing);
    assert.equal(t.width, 12 + spacing);
    const data = await api.collectStrokes({ queryViewport: async () => [word] });
    positions.length = 0;
    await api.toPng(data, { margin: 0, scale: 1 });
    api.drawThumbnail(canvas, data);
    const pair = [['学', 0], ['习', 60 + spacing * 10]];
    assert.deepEqual(positions, pair.concat(pair));
    assert.ok(api.toSvg(data).includes(' x="0 ' + pair[1][1] + '"'));
  }
  for (const spacing of [undefined, -3, 9, '4']) {
    const note = api.readNote(wordElement({ spacing }));
    assert.equal(note.spacing, 0);
    assert.equal(api.wordLayout(note).offsets, null);
  }
  const wide = wordElement({ text: '学习', size: 10, spacing: 8, w: 15 });
  const data = await api.collectStrokes({ queryViewport: async () => [wide] });
  assert.equal(data.bounds.maxX - data.bounds.minX, 20);
});

test('混排局部擦除只保留对应原迹，允许留下单字母和标点，字间空隙不命中', () => {
  const api = load(() => ({ getContext: () => ({ measureText: () => ({
    width: 100, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 80, actualBoundingBoxAscent: 80, actualBoundingBoxDescent: 20,
  }) }) }));
  const raw = api.readNote(wordElement()).handwriting.strokes[0];
  const strokes = [0,1,2].map(i => ({ ...raw, z: String(i),
    bounds:{ minX:i*12, maxX:i*12+8, minY:10, maxY:20 } }));
  const element = wordElement({ text: 'A美！', w:36, size:10, spacing:2,
    handwriting:{ font:'serif', strokes, candidates:['B美！'] } });
  const entry = { element, note:api.readNote(element) };
  const at = x => b => x >= b.minX && x <= b.maxX;
  assert.equal(api.eraseWord(entry, at(0)), null);
  const pieces = api.eraseWord(entry, at(6));
  assert.equal(pieces.length, 2);
  for (const [i, ch] of [[0,'A'],[1,'！']]) {
    const part = pieces[i], saved = api.readNote(part.element);
    assert.equal(saved.text, ch);
    assert.equal(saved.handwriting.strokes.length, 1);
    assert.equal(saved.handwriting.strokes[0].z, String(i * 2));
    assert.equal(saved.handwriting.candidates, undefined);
    assert.equal(api.wordBounds(part).minX, -10 + i * 24);
    assert.equal(api.eraseWord(part, () => true).length, 0);
  }
  assert.equal(api.isWordText('！'), true);
  assert.equal(api.isWordText('A'), false);
});

test('所有键盘标点、中文标点与常用算符都能独立保存和重开，仍拒绝非法候选', () => {
  const api = load();
  const ascii = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)).filter(c => !/[a-z0-9]/i.test(c));
  for (const text of [...ascii, ...'，。！？、：；（）‘’“”《》【】…—·￥＋－＝×÷±≤≥≠％＃＆＠～｜', '?!', '...', '==']) {
    assert.equal(api.isSymbolText(text), true, text);
    assert.ok(api.readNote(wordElement({ text })).handwriting, text);
  }
  for (const text of ['-12.5', '2+3=5', '1<2', '80%', '12:30', '3×4']) {
    assert.ok(api.isNumericText(text) && api.isWordText(text), text);
  }
  for (const text of ['A', 'test-', '<字>', '<svg/>', '....', 'a b', '3\n', '\x7f', '🙂']) {
    assert.equal(api.isWordText(text), false, text);
  }
});

test('套索可间隔选字，跨字连笔不重复分配，整选保留原词和候选', () => {
  const api = load(() => ({ getContext: () => ({ measureText: () => ({
    width: 100, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 80, actualBoundingBoxAscent: 80, actualBoundingBoxDescent: 20,
  }) }) }));
  const strokes = api.readNote(wordElement()).handwriting.strokes;
  const element = wordElement({ text: '字迹美化', size: 10, spacing: 2,
    handwriting: { font: 'serif', strokes, candidates: ['字跡美化'] } });
  const entry = { element, note: api.readNote(element) };
  assert.equal(api.partitionWord(entry, () => false), null);
  const { picked, kept } = api.partitionWord(entry, b => b.minX === -10 || b.minX === 14);
  const fragments = parts => Array.from(parts, part => {
    const saved = api.readNote(part.element);
    assert.equal(saved.handwriting.strokes.length, 0);
    assert.equal(saved.handwriting.candidates, undefined);
    return [saved.text, api.wordBounds(part).minX];
  });
  assert.deepEqual(fragments(picked), [['字', -10], ['美', 14]]);
  assert.deepEqual(fragments(kept), [['迹', 2], ['化', 26]]);
  const whole = api.partitionWord(entry, () => true);
  assert.equal(whole.kept.length, 0);
  assert.equal(whole.picked[0], entry);
  assert.equal(entry.note.handwriting.strokes.length, 1);
  assert.equal(entry.note.handwriting.candidates[0], '字跡美化');
});

test('切开连笔只影响连写的两字，第三字的独立原笔仍可恢复，同一笔的多段不可拆用', () => {
  const api = load(() => ({ getContext: () => ({ measureText: () => ({
    width: 100, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 80, actualBoundingBoxAscent: 80, actualBoundingBoxDescent: 20,
  }) }) }));
  const raw = api.readNote(wordElement()).handwriting.strokes[0];
  const stroke = (z,minX,maxX) => ({ ...raw, z, bounds: { minX, maxX, minY: 0, maxY: 10 } });
  for (const joined of [[stroke('a',0,20)], [stroke('a',0,8),stroke('a',12,20)]]) {
    const element = wordElement({ text: '字迹美', size: 10, spacing: 2,
      handwriting: { font: 'serif', strokes: [...joined, stroke('b',24,32)] } });
    const entry = { element, note: api.readNote(element) };
    const first = b => b.minX < 0, pair = b => b.minX < 14;
    const { picked, kept } = api.partitionWord(entry, first);
    const saved = parts => Array.from(parts, p => {
      const n = api.readNote(p.element);
      return [n.text, Array.from(n.handwriting.strokes, s => s.z)];
    });
    assert.deepEqual(saved(picked), [['字', []]]);
    assert.deepEqual(saved(kept), [['迹', []], ['美', ['b']]]);
    assert.deepEqual(saved(api.eraseWord(entry, first)), saved(kept));
    assert.deepEqual(saved(api.partitionWord(entry, pair).picked), [['字迹', joined.map(s => s.z)]]);
  }
});

function wordFixture() {
  const measured = [];
  function node() {
    return {
      dataset: {}, style: {}, events: {}, classList: { toggle() {}, add() {}, remove() {} },
      addEventListener(k, fn) { this.events[k] = fn; }, appendChild(child) { this.child = child; },
      getBoundingClientRect: () => ({ top: 0, left: 0, bottom: 12 }), closest() { return this; },
      querySelector(key) { return this[key] ||= node(); },
      setAttribute(key, value) { this[key] = value; }, removeAttribute(key) { delete this[key]; }, remove() {},
      getContext: () => ({ measureText() { measured.push(this.font); return { width: this.font.endsWith(' serif') ? 750 : 100 }; } }),
    };
  }
  const api = load(node), root = node(), layer = node(), element = wordElement();
  root.querySelector = s => s.endsWith('world') ? layer : node();
  const entry = { element, note: api.readNote(element) }, restored = [];
  const ctx = {
    root, cache: new Map([[element.elementId, entry]]), visible: [entry], view: { x: 0, y: 0, z: 1 },
    width: 600, height: 400, readOnly: false, readJson: () => ({}), closePops() {}, onSelect() {},
    restoreWord: source => restored.push(source),
  };
  const notes = api.mountNotes(ctx);
  notes.render();
  return { api, notes, layer, root, entry, ctx, restored, measured };
}

test('跨屏折返复用识别词排版，切换字体后重新测量一次', async () => {
  const { api, notes, layer, entry, measured } = wordFixture();
  async function revisit() {
    const previous = layer.child;
    notes.moveGesture([]);
    notes.moveGesture([entry]);
    assert.notEqual(layer.child, previous);
    await new Promise(setImmediate);
  }
  await new Promise(setImmediate);
  await revisit();
  assert.deepEqual(measured, ['600 100px sans-serif']);
  api.wordFont = () => 'serif';
  await revisit();
  await revisit();
  assert.deepEqual(measured, ['600 100px sans-serif', '600 100px serif']);
  notes.destroy();
});

test('字体就绪前折返且视口接管同版识别词，只量一次后备字形并更新当前节点', async () => {
  const { api, notes, layer, entry, ctx, measured } = wordFixture();
  notes.moveGesture([]);
  notes.moveGesture([entry]);
  const visible = { element: entry.element, note: api.readNote(entry.element) };
  ctx.visible = [visible];
  notes.render();
  api.wordFont = () => 'serif';
  await new Promise(setImmediate);
  assert.equal(layer.child.style.width, '60px');
  assert.deepEqual(measured, ['600 100px sans-serif', '600 100px serif']);
  notes.destroy();
});

test('旧字库就绪时不能覆盖同一位置的新版本', async () => {
  const { api, notes, layer, ctx } = wordFixture();
  api.wordFont = () => 'serif';
  const element = { ...wordElement({ text: 'news' }), version: '2' };
  ctx.visible = [{ element, note: api.readNote(element) }];
  notes.render();
  await new Promise(setImmediate);
  assert.equal(layer.child['aria-label'], 'news');
  notes.destroy();
});

test('书写轻点和抬笔补发的点击不弹窗，套索点选仍能改字和恢复', () => {
  const { notes, layer, root, entry, ctx, restored } = wordFixture();
  const target = layer.child, menu = root.child;
  assert.equal(target.dataset.note, 'word');
  assert.equal(target['aria-label'], entry.note.text);
  assert.doesNotMatch(target.innerHTML || '', /textarea/);
  ctx.tool = 'pen';
  layer.events.pointerdown({ target });
  layer.events.click({ target });
  assert.equal(menu.innerHTML, undefined);
  ctx.tool = 'lasso';
  layer.events.click({ target });
  assert.match(menu.innerHTML, /改字.*恢复原迹.*删除/);
  assert.doesNotMatch(menu.innerHTML, /<input/);
  assert.doesNotMatch(menu.innerHTML, /加粗|复制|对齐/);
  const restore = { target: { closest: () => ({ dataset: { format: 'restore' } }) } };
  menu.events.click(restore);
  ctx.readOnly = true;
  notes.render();
  assert.equal(target.disabled, true);
  menu.events.click(restore);
  assert.deepEqual(restored, [entry]);
  notes.destroy();
});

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
