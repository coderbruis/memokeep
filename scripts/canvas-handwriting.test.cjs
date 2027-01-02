const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function board(clock) {
  const g = { fillRect() {}, setTransform() {}, fill() {}, getImageData: () => ({ data: [0, 0, 0, 255] }),
    measureText: () => ({ width: 100, actualBoundingBoxLeft: 0, actualBoundingBoxRight: 95,
      actualBoundingBoxAscent: 80, actualBoundingBoxDescent: 20 }) };
  const node = () => ({ getContext: () => g, toDataURL: () => 'data:image/png;base64,abc',
    addEventListener() {}, setAttribute() {}, replaceChildren() {} });
  const context = vm.createContext({ document: { createElement: node, createElementNS: node },
    btoa, atob, TextEncoder, TextDecoder, performance, clearTimeout, setTimeout, ...clock });
  for (const file of ['tools', 'canvas-notes', 'canvas-writing', 'canvas-handwriting', 'canvas-edit-tools']) {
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
  function add(x = 10, y = 10, raw, start, liftedAt, width = 18) {
    const element = { kind: 'stroke', version: 1, elementId: ctx.newId(), z: String(id),
      payload: new Uint8Array(24).fill(id), bounds: { minX: x, minY: y, maxX: x + width, maxY: y + 20 } };
    cache.set(element.elementId, { element, path: {}, tool: 0, color: 0x123456ff });
    queue.add({ added: [element] }, raw, start, liftedAt);
    return element;
  }
  return { ctx, api, settings, cache, queue, add, writes, history, edits,
    setReply(value) { reply = value; }, get calls() { return calls; } };
}

const pen = [10, 12, .5, 0, 0, 0, 20, 27, .7, 0, 0, 17];

function timedBoard() {
  let now = 0;
  const timers = new Map();
  const b = board({
    performance: { now: () => now },
    setTimeout(fn, delay) { const id = {}; timers.set(id, { fn, at: now + delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
  });
  b.until = async time => {
    while (timers.size) {
      const [id, timer] = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (timer.at > time) break;
      now = timer.at;
      timers.delete(id);
      timer.fn();
      await new Promise(setImmediate);
    }
    now = time;
  };
  return b;
}

test('从抬笔而非保存完成开始计时，慢写时等待补笔，最后一笔未落盘不识别', async () => {
  const b = timedBoard();
  b.ctx.recognizeInk = ({ strokes }) => {
    assert.equal(strokes.length, 3);
    return { accepted: true, text: 'good' };
  };
  await b.until(210);
  b.add(0, 10, pen, 0, 17);
  await b.until(420);
  b.add(14, 10, pen, 380, 397);
  await b.until(960);
  assert.equal(b.writes.length, 0);
  b.ctx.inkBusy = true;
  await b.until(1700);
  assert.equal(b.writes.length, 0);
  b.add(28, 10, pen, 950, 967);
  b.ctx.inkBusy = false;
  await b.until(1700);
  assert.equal(b.writes.length, 1);
  assert.equal(b.history[0].removed.length, 3);
});

test('平移跨过停笔截止时间只等空闲，退出后没有残余计时', async () => {
  for (const dispose of [false, true]) {
    const b = timedBoard();
    const fonts = [];
    b.api.loadWordFont = note => {
      fonts.push(note.handwriting.font);
      return new Promise(() => {}); // 字库尚未就绪也不能阻塞识别。
    };
    b.add();
    await b.until(479);
    assert.equal(b.calls, 0);
    b.ctx.inkBusy = true;
    await b.until(565);
    assert.equal(b.calls, 0);
    assert.deepEqual(fonts, []);
    if (dispose) b.queue.dispose();
    b.ctx.inkBusy = false;
    await b.until(625);
    assert.equal(b.writes.length, dispose ? 0 : 1);
    assert.deepEqual(fonts, dispose ? [] : [b.settings.font]);
    assert.equal(b.queue.pending, false);
    await b.until(3000);
    assert.equal(b.calls, dispose ? 0 : 1);
  }
});

test('识别时续写，旧结果无效，下一批只补剩余停笔时间且只提交一次', async () => {
  for (const finishedAt of [750, 1200]) {
    const b = timedBoard();
    let finish;
    b.setReply(new Promise(resolve => { finish = resolve; }));
    b.add();
    await b.until(480);
    assert.equal(b.calls, 1);
    await b.until(600);
    b.add(25);
    b.setReply({ text: 'good', confidence: .98 });
    await b.until(finishedAt);
    assert.equal(b.calls, 1);
    finish({ text: 'late', confidence: 1 });
    await new Promise(setImmediate);
    assert.equal(b.writes.length, 0);
    if (finishedAt < 1080) {
      await b.until(1079);
      assert.equal(b.calls, 1);
    }
    await b.until(Math.max(1080, finishedAt));
    assert.equal(b.calls, 2);
    assert.equal(b.history.length, 1);
    assert.equal(b.history[0].removed.length, 2);
    assert.equal(b.api.readNote(b.history[0].added[0]).text, 'good');
  }
});

function phrase(b, n = 2) {
  return Array.from({ length: n }, (_, i) => [
    b.add(44 * i, 10, pen, i * 250), b.add(44 * i + 16, 10, pen, i * 250 + 90),
  ]);
}

test('自动语言与简体中文在停笔后识别单字和连续 24 笔，重读及恢复逐笔无损', async () => {
  for (const language of ['auto', 'zh']) for (const text of ['好', '测试字迹']) {
    const b = board(), requests = [];
    b.ctx.chineseInk = true;
    b.ctx.recognizeInk = request => { requests.push(request); return { accepted: true, text }; };
    Object.assign(b.settings, { language, font: 'sans' });
    const originals = Array.from({ length: text.length * 6 }, (_, i) =>
      b.add(17 * Math.floor(i / 6), 10, pen, 100 + i * 240));
    assert.equal(requests.length, 0);
    await b.queue.flush();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].language, language);
    assert.equal(requests[0].timed, true);
    assert.deepEqual(Array.from(requests[0].strokes, s => s[2]), originals.map((_, i) => i * 240));
    assert.equal(b.calls, 0);
    const [element] = b.history[0].added;
    const note = b.api.readNote(element);
    assert.equal(note.text, text);
    assert.equal(note.handwriting.font, 'sans');
    assert.equal(note.handwriting.strokes.length, originals.length);
    await b.edits.restoreWord({ element, note });
    assert.deepEqual([...b.cache.values()].map(e => [...e.element.payload]), originals.map(e => [...e.payload]));
  }
});

test('自动语言不按英文词距把左右偏旁拆为两个单字', async () => {
  const b = board(), counts = [];
  b.ctx.chineseInk = true;
  b.ctx.recognizeInk = ({ strokes }) => {
    counts.push(strokes.length);
    return { accepted:true, text:'明' };
  };
  for (let i = 0; i < 8; i++) {
    const x = i < 4 ? 0 : 13;
    b.add(x, 10, pen, i * 240).bounds.maxX = x + 8;
  }
  await b.queue.flush();
  assert.deepEqual(counts, [8]);
  assert.equal(b.history[0].added.length, 1);
});

test('自动中文首次识图超过四秒仍可完成，英文、过期结果和续写保持原保护', async () => {
  for (const mode of ['cold', 'expired', 'english', 'continued']) {
    let now = 0;
    const b = board({ Date: { now: () => now } });
    b.ctx.chineseInk = true;
    const english = mode === 'english';
    let request;
    b.ctx.recognizeInk = input => {
      request = input;
      now = mode === 'expired' ? 8001 : 4500;
      if (mode === 'continued') b.add(64, 10, pen, 6000);
      return { accepted:true, text:english ? 'Good' : '测试字迹' };
    };
    for (let i = 0; i < (english ? 4 : 24); i++) {
      b.add(16 * Math.floor(i / (english ? 1 : 6)), 10, pen, i * 240);
    }
    await b.queue.flush();
    assert.equal(!!request.preferHan, !english);
    assert.equal(b.writes.length, mode === 'cold' ? 1 : 0);
    b.queue.dispose();
  }
});

test('单汉字支持识图回退，拒绝错语种、混合候选、超长汉字和单个英文字母', async () => {
  for (const [language, text, fallback, expected] of [
    ['zh', '我', true, '我'], ['auto', '字', true, '字'], ['zh', '𠮷', false, '𠮷'],
    ['zh', 'good'], ['en', '你'], ['auto', '中文A'], ['auto', '测 试'], ['auto', 'x'], ['en', 'I', true],
    ['zh', '好'.repeat(33)], ['zh', '好'.repeat(33), true], ['auto', '𠮷'.repeat(32), false, '𠮷'.repeat(32)],
  ]) {
    const b = board();
    b.settings.language = language;
    b.ctx.chineseInk = true;
    b.ctx.recognizeInk = () => fallback ? null : { accepted: true, text };
    b.setReply({ text, confidence: 1 });
    b.add(10, 10, pen, 100);
    await b.queue.flush();
    assert.equal(b.calls, fallback ? 1 : 0);
    assert.equal([...b.cache.values()][0].note?.text, expected);
    assert.equal(b.writes.length, expected ? 1 : 0);
  }
});

test('轨迹和识图都不能让单字候选覆盖长行或横线，补充平面汉字按一个字计算', async () => {
  for (const fallback of [false, true]) for (const text of ['好', '𠮷']) {
    const b = board();
    b.ctx.chineseInk = true;
    b.ctx.recognizeInk = () => fallback ? null : { accepted: true, text };
    b.setReply({ text, confidence: 1 });
    for (const x of [0, 16, 32]) b.add(x, 10, pen, 100 + 2 * x);
    await b.queue.flush();
    assert.equal(b.writes.length, 0);
    assert.equal(b.cache.size, 3);
    const line = b.add(0, 60, pen, 350);
    line.bounds.maxX = 120;
    line.bounds.maxY = 66;
    await b.queue.flush();
    assert.equal(b.writes.length, 0);
  }
});

test('自动分组后独立接收可信中英文，拒绝组不重复识别也不吞掉原笔', async () => {
  const b = board(), replies = [{ accepted: true, text: 'Good' }, { accepted: true, text: '中文' },
    { accepted: false }, { text: '好', confidence: .99 }];
  b.ctx.chineseInk = true;
  b.ctx.recognizeInk = () => replies.shift();
  const parts = phrase(b, 4);
  await b.queue.flush();
  assert.equal(replies.length, 0);
  assert.equal(b.calls, 0);
  assert.equal(b.history.length, 1);
  for (const original of parts[2]) assert.equal(b.cache.get(original.elementId).element, original);
  assert.deepEqual(Array.from(b.history[0].added, e => b.api.readNote(e).text), ['Good', '中文', '好']);
  assert.deepEqual(Array.from(b.history[0].removed), [...parts[0], ...parts[1], ...parts[3]]);
});

test('中文套索按原笔顺序解码，保留连续字，明显空白两侧各自确认', async () => {
  const b = board(), requests = [];
  Object.assign(b.settings, { auto: false, language: 'zh' });
  b.ctx.chineseInk = true;
  b.ctx.ink = { recognitionStrokes: payloads => payloads.map(p => [p[0], 0, 2, 3]) };
  b.ctx.recognizeInk = request => {
    requests.push(request);
    return { accepted: true, text: requests.length === 1 ? '你好' : '呀' };
  };
  const originals = [0, 28, 62].map(x => b.add(x));
  await b.queue.convert(originals.reverse());
  assert.deepEqual(requests.map(r => [r.language, r.timed, ...r.strokes.map(s => s[0])]),
    [['zh', false, 1, 2], ['zh', false, 3]]);
  assert.deepEqual([...b.cache.values()].map(e => e.note.text), ['你好', '呀']);
});

test('中文多段识别共享截止时间，续写或切换语言使整批旧结果失效', async () => {
  for (const mode of ['more', 'language', 'timeout']) {
    let now = 0, count = 0, finish;
    const b = board({ Date: { now: () => now } });
    b.settings.language = 'zh';
    b.ctx.chineseInk = true;
    b.ctx.recognizeInk = () => {
      if (++count === 1) { now = 3500; return { accepted: true, text: '我' }; }
      return new Promise(resolve => { finish = resolve; });
    };
    for (const x of [0, 36, 72]) b.add(x, 10, pen, 100 + x);
    const pending = b.queue.flush();
    await new Promise(setImmediate);
    assert.equal(b.writes.length, 0);
    if (mode === 'more') b.add(75, 10, pen, 250);
    if (mode === 'language') b.settings.language = 'en';
    if (mode === 'timeout') now = 4000;
    finish({ accepted: true, text: '们' });
    await pending;
    assert.equal(count, 2);
    assert.equal(b.writes.length, 0);
    b.queue.dispose();
  }
});

test('同排连写停笔后按词识别，每词的时间归零，合并写入并可逐词恢复', async () => {
  const b = board(), requests = [];
  b.ctx.recognizeInk = request => {
    requests.push(request);
    return { accepted: true, text: requests.length === 1 ? 'good' : 'news' };
  };
  // 有下伸笔的首词比次词高很多，间距约为整行高度的四分之一。
  const originals = [[0, 8, 9, 26], [10, 8, 16, 16], [17, 8, 23, 16], [24, 0, 36, 16],
    [42.4, 8, 53, 16], [50, 7, 59, 16], [58, 6, 71, 16], [68, 6, 74, 18]].map(([x,y,r,d], i) => {
    const stroke = b.add(x, y, [x, y, .5, 0, 0, 0, r, d, .5, 0, 0, 100], 150 * i);
    Object.assign(stroke.bounds, { maxX: r, maxY: d });
    return stroke;
  });
  assert.equal(requests.length, 0);
  await b.queue.flush();
  assert.deepEqual(requests.map(r => [r.language, r.timed, r.strokes.length, ...r.strokes[0].slice(0,3)]),
    [['auto', true, 4, 0, 8, 0], ['auto', true, 4, 42.4, 8, 0]]);
  assert.equal(b.history.length, 1);
  assert.equal(b.writes.length, 1);
  assert.equal(b.writes[0].length, 10);
  const [good, news] = b.cache.values();
  assert.deepEqual([good.note.text, news.note.text], ['good', 'news']);
  assert.equal(news.element.bounds.minX, 42.4);
  assert.equal(news.note.handwriting.font, 'hand');
  await b.edits.restoreWord(good);
  assert.equal(b.cache.get(news.element.elementId), news);
  await b.edits.restoreWord(news);
  assert.deepEqual([...b.cache.values()].map(e => [...e.element.payload]), originals.map(e => [...e.payload]));
});

test('同一行三词部分低分或混写，只替换确认的英文，原迹 ID 和版本保持不变', async () => {
  for (const middle of [{ accepted: false }, { text: '你好', confidence: .99 }, { text: 'low', confidence: .65 }]) {
    const b = board(), replies = [{ accepted: true, text: 'Good' }, middle, { accepted: true, text: 'today' }];
    b.ctx.recognizeInk = () => replies.shift();
    const parts = phrase(b, 3);
    await b.queue.flush();
    assert.equal(replies.length, 0);
    assert.equal(b.history.length, 1);
    for (const original of parts[1]) assert.equal(b.cache.get(original.elementId).element, original);
    assert.deepEqual([...b.cache.values()].map(e => e.note?.text).filter(Boolean), ['Good', 'today']);
    assert.deepEqual(Array.from(b.history[0].removed), [...parts[0], ...parts[2]]);
  }
});

test('套索多词按落笔顺序分组，模型不可用时逐词独立识图', async () => {
  const b = board(), decoded = [];
  b.settings.auto = false;
  b.settings.language = 'en';
  const originals = phrase(b).flat();
  b.ctx.ink = { recognitionStrokes(payloads) {
    decoded.push(Array.from(payloads, p => p[0]));
    return payloads.map(() => [0, 0, 1, 1]);
  } };
  b.ctx.recognizeInk = () => null;
  b.ctx.recognizeHandwriting = () => ({ text: decoded.length === 1 ? 'good' : 'news', confidence: .98 });
  await b.queue.convert(originals.reverse());
  assert.deepEqual(decoded, [[1, 2], [3, 4]]);
  assert.deepEqual([...b.cache.values()].map(e => e.note.text), ['good', 'news']);
});

test('较小词距结合抬笔间隔，单笔多段保留一份原始采样，中文不分词', async () => {
  for (const mode of ['pause', 'fast', 'zh']) {
    const b = board(), calls = [];
    b.settings.auto = false;
    const strokes = [0, 16, 38, 54].map(x => b.add(x));
    b.settings.auto = true;
    b.settings.language = mode === 'zh' ? 'zh' : 'auto';
    b.ctx.recognizeInk = ({strokes}) => { calls.push(strokes.length); return { accepted: false }; };
    b.queue.add({ added: strokes.slice(0, 2) }, pen, 0);
    b.queue.add({ added: strokes.slice(2) }, pen, mode === 'fast' ? 90 : 280);
    b.setReply({ text: '中文', confidence: .99 });
    await b.queue.flush();
    assert.deepEqual(calls, mode === 'zh' ? [] : mode === 'fast' ? [2] : [1,1]);
    assert.equal(b.calls, mode === 'zh' ? 1 : 0);
  }
});

test('词内字母间距稍大时优先按明显空格分词，整笔连写和回补横画不拆开', async () => {
  for (const [positions, expected] of [[[0, 23, 51], [2, 1]], [[0, 23], [2]], [[0, 28, 12], [3]]]) {
    const b = board(), requests = [];
    b.ctx.recognizeInk = ({ strokes }) => { requests.push(strokes.length); return { accepted: false }; };
    positions.forEach((x, i) => b.add(x, 10, pen, 100 * i));
    await b.queue.flush();
    assert.deepEqual(requests, expected);
  }
});

test('多词识别中续写、擦除或超时，首词也不提前替换，不再派发下一词', async () => {
  for (const mode of ['more', 'erase', 'timeout']) {
    let now = 0, count = 0, finish;
    const b = board({ Date: { now: () => now } });
    b.ctx.recognizeInk = () => ++count === 1 ? { accepted: true, text: 'good' } :
      new Promise(resolve => { finish = resolve; });
    const parts = phrase(b, 3);
    const pending = b.queue.flush();
    await new Promise(setImmediate);
    assert.equal(b.writes.length, 0);
    if (mode === 'more') b.add(121, 10, pen, 750);
    if (mode === 'erase') b.cache.delete(parts[0][0].elementId);
    if (mode === 'timeout') now = 4000;
    finish({ accepted: true, text: 'news' });
    await pending;
    assert.equal(count, 2);
    assert.equal(b.writes.length, 0);
    b.queue.dispose();
  }
});

test('停笔后按落笔顺序发送整词时间、轨迹与图片，识别后可逐字节还原，不持久化时间', async () => {
  const b = board(), requests = [];
  b.ctx.recognizeInk = request => { requests.push(request); return { accepted: true, text: 'Test' }; };
  Object.assign(b.settings, { language: 'en', font: 'serif', dynamicBold: true });
  const first = b.add(10, 10, pen, 320), second = b.add(32, 10, [35, 19, .8, 0, 0, 0], 410);
  assert.equal(requests.length, 0);
  await b.queue.flush();
  assert.deepEqual(structuredClone(requests), [{ timed: true, language: 'en', png: 'abc',
    strokes: [[10, 12, 0, 20, 27, 17], [35, 19, 90]] }]);
  assert.equal(b.calls, 0);
  const [entry] = b.cache.values();
  assert.equal(entry.note.text, 'Test');
  assert.equal(entry.note.bold, true);
  assert.equal(entry.note.handwriting.font, 'serif');
  assert.deepEqual(Object.keys(entry.note.handwriting.strokes[0]).sort(), ['b', 'bounds', 'z']);
  assert.equal(b.history.length, 1);
  await b.edits.restoreWord(entry);
  assert.deepEqual([...b.cache.values()].map(e => [...e.element.payload]), [[...first.payload], [...second.payload]]);
});

test('轨迹明确拒绝、无效英文及低分不二次识图，自动语言接受高分中文，中文模式只走原识图', async () => {
  for (const [language, reply, expected] of [
    ['auto', { accepted: false, text: 'good', confidence: 1 }],
    ['auto', { accepted: true, text: '你好' }],
    ['en', { accepted: true, text: 'hello world' }],
    ['auto', { accepted: true, text: 'a' }],
    ['auto', { accepted: true, text: 'good早' }],
    ['en', { accepted: true, text: 're-read' }, 're-read'],
    ['auto', { text: '你好', confidence: .72 }, '你好'],
    ['en', { text: '你好', confidence: 1 }],
    ['auto', { text: '你好', confidence: .719 }],
    ['zh', null, '中文'],
  ]) {
    const b = board();
    b.settings.language = language;
    const calls = [];
    b.ctx.recognizeInk = r => { calls.push(r.language); return reply; };
    b.setReply({ text: '中文', confidence: .99 });
    b.add(10, 10, pen, 50);
    await b.queue.flush();
    assert.deepEqual(calls, language === 'zh' ? [] : [language]);
    assert.equal(b.calls, language === 'zh' ? 1 : 0);
    assert.equal([...b.cache.values()][0].note?.text, expected);
  }
});

test('套索按层级解码保存的原迹，不推算时间；解码失败、轨迹缺失或宿主异常时只回退一次', async () => {
  for (const mode of ['ok', 'decode', 'partial', 'missing', 'unavailable', 'throw']) {
    const b = board(), requests = [];
    b.settings.auto = false;
    const first = b.add(), second = b.add(30);
    let decoded;
    b.ctx.ink = { recognitionStrokes(payloads, limit) {
      assert.equal(limit, 16384);
      decoded = payloads.map(p => p[0]);
      if (mode === 'decode') throw Error();
      if (mode === 'partial') return [[1, 2]];
      if (mode === 'missing') return null;
      return [[1, 2], [3, 4]];
    } };
    b.ctx.recognizeInk = request => {
      requests.push(request);
      if (mode === 'throw') throw Error();
      return mode === 'unavailable' ? null : { accepted: true, text: 'word' };
    };
    await b.queue.convert([second, first]);
    assert.deepEqual([...decoded], [1, 2]);
    const skip = ['decode', 'partial', 'missing'].includes(mode);
    assert.deepEqual(structuredClone(requests), skip ? [] :
      [{ timed: false, strokes: [[1, 2], [3, 4]], png: 'abc', language: 'auto' }]);
    assert.equal(b.calls, mode === 'ok' ? 0 : 1);
    assert.equal([...b.cache.values()][0].note.text, mode === 'ok' ? 'word' : 'Good');
  }
});

test('64 笔、16384 点仍可识别并重开恢复，超限套索不提交部分原迹', async () => {
  const b = board();
  b.settings.letterSpacing = 3;
  const requests = [];
  b.ctx.recognizeInk = ({ strokes }) => {
    requests.push([strokes.length, strokes.reduce((n, path) => n + path.length / 3, 0)]);
    return { accepted: true, text: 'Good' };
  };
  const input = Array.from({ length: 64 }, (_, i) => b.add(10, 10, new Float64Array(256 * 6), i));
  await b.queue.flush();
  assert.deepEqual(requests, [[64, 16384]]);
  const word = b.history[0].added[0], note = b.api.readNote(word);
  assert.equal(note.handwriting.strokes.length, 64);
  assert.equal(note.spacing, 3);
  await b.edits.restoreWord({ element: word, note });
  assert.deepEqual([...b.cache.values()].map(e => [...e.element.payload]), input.map(e => [...e.payload]));
  b.settings.auto = false;
  const extra = b.add();
  await b.queue.convert([...b.cache.values()].map(en => en.element));
  assert.equal(b.calls, 0);
  assert.equal(b.cache.size, 65);
  assert.equal(b.cache.get(extra.elementId).element, extra);
});

test('图片识别保留 72% 阈值，达到阈值可转换，低于阈值保留原迹', async () => {
  for (const confidence of [.719, .72, .89]) {
    const b = board();
    b.setReply({ text: 'Good', confidence });
    const source = b.add();
    await b.queue.flush();
    assert.equal(b.writes.length, confidence >= .72 ? 1 : 0);
    assert.equal(b.cache.has(source.elementId), confidence < .72);
  }
});

test('原始采样缺失或累计超限，整词回退并沿用图片置信度，下一词重新计数', async () => {
  for (const raw of [undefined, [NaN, 0, 0, 0, 0, 0], new Float64Array(16383 * 6)]) {
    const b = board();
    let calls = 0;
    b.ctx.recognizeInk = () => { calls++; return { accepted: true, text: 'good' }; };
    b.setReply({ text: 'good', confidence: .719 });
    b.add(10, 10, pen, 10);
    b.add(30, 10, raw, 30);
    await b.queue.flush();
    assert.equal(calls, 0);
    assert.equal(b.calls, 1);
    assert.equal(b.writes.length, 0);
    b.add(10, 45, pen, 500);
    await b.queue.flush();
    assert.equal(calls, 1);
    assert.equal(b.writes.length, 1);
  }
});

test('识别未结束时撤销或继续书写，旧结果不触发图片回退或覆盖新笔迹', async () => {
  for (const state of ['undo', 'more', 'language']) {
    const b = board(), calls = [];
    let finish;
    b.ctx.recognizeInk = ({ strokes }) => {
      calls.push(strokes.length);
      if (calls.length === 1) return new Promise(resolve => { finish = resolve; });
      return { accepted: true, text: 'test' };
    };
    const first = b.add(10, 10, pen, 100);
    const pending = b.queue.flush();
    await new Promise(setImmediate);
    if (state === 'undo') b.cache.delete(first.elementId);
    if (state === 'more') b.add(30, 10, pen, 150);
    if (state === 'language') b.settings.language = 'zh';
    finish(state === 'language' ? { accepted: true, text: 'bad' } : null);
    await pending;
    assert.equal(b.calls, 0);
    assert.equal(b.writes.length, 0);
    if (state === 'more') {
      await b.queue.flush();
      assert.deepEqual(calls, [1, 2]);
      assert.equal(b.writes.length, 1);
    }
  }
});

test('套索识别期间切换语言，旧结果不能覆盖原笔', async () => {
  const b = board();
  b.settings.auto = false;
  b.settings.language = 'en';
  b.ctx.ink = { recognitionStrokes: () => [[0, 1, 2, 3]] };
  let finish;
  b.ctx.recognizeInk = () => new Promise(resolve => { finish = resolve; });
  const source = b.add();
  const job = b.queue.convert([source]);
  await Promise.resolve();
  b.settings.language = 'zh';
  finish({ accepted: true, text: 'good' });
  await job;
  assert.equal(b.writes.length, 0);
  assert.equal(b.cache.get(source.elementId).element, source);
  assert.equal(b.queue.pending, false);
});

test('套索提取、轨迹判定及回退识图共享四秒，到期后既不替换也不发新请求', async () => {
  for (const phase of ['decode', 'ink', 'image']) {
    const codes = [];
    let now = 0, expire, finish, calls = 0;
    const b = board({ MemoKeepDiagnostics: { record: code => codes.push(code) },
      Date: { now: () => now }, setTimeout(fn, delay) {
      assert.equal(delay, 4000);
      assert.equal(expire, undefined);
      expire = fn;
    } });
    b.settings.auto = false;
    const slow = new Promise(done => { finish = done; });
    b.ctx.ink = { recognitionStrokes() { now = 2000; return phase === 'decode' ? slow : [[5, 6]]; } };
    b.ctx.recognizeInk = () => { calls++; now = 3500; return phase === 'ink' ? slow : null; };
    b.setReply(slow);
    const pending = b.queue.convert([b.add()]);
    await new Promise(setImmediate);
    now = 4000;
    expire();
    await pending;
    assert.deepEqual(codes, ['ink.timeout']);
    finish(phase === 'decode' ? [[5, 6]] : phase === 'ink' ? null : { text: 'late', confidence: 1 });
    await new Promise(setImmediate);
    assert.equal(calls, phase === 'decode' ? 0 : 1);
    assert.equal(b.calls, phase === 'image' ? 1 : 0);
    assert.equal(b.writes.length, 0);
    assert.equal(b.queue.pending, false);
  }
});

test('即使已识别，写队列等待超过截止时间后仍保留原笔', async () => {
  let now = 0;
  const b = board({ Date: { now: () => now } });
  b.ctx.recognizeInk = () => ({ accepted: true, text: 'good' });
  b.ctx.enqueue = task => { now = 4000; return task(); };
  b.add(10, 10, pen, 100);
  await b.queue.flush();
  assert.equal(now, 4000);
  assert.equal(b.writes.length, 0);
  assert.equal(b.cache.size, 1);
});

test('同批多词只报告拒绝原因，不传正文或轨迹，不替换原笔', async () => {
  for (const result of [{ text: '', confidence: 0, blocksEnglish: true, multipleWords: true },
    { text: 'news', confidence: 1, multipleWords: true },
    { text: 'news', accepted: true, multipleWords: true },
    { text: 'good news', confidence: 1 }]) {
    const events = [];
    const b = board({ MemoKeepDiagnostics: { record: (...args) => events.push(args) } });
    if (result.accepted) b.ctx.recognizeInk = () => result;
    else b.setReply(result);
    b.add(10, 10, pen, 0);
    b.add(33, 10, pen, 50);
    await b.queue.flush();
    assert.deepEqual(events, [['ink.multiword']]);
    assert.equal(b.writes.length, 0);
    assert.equal(b.cache.size, 2);
  }
});

test('原迹数据不完整时，即使识别可信也不写入无法还原的词', async () => {
  const b = board();
  b.add();
  b.add(20).payload = new Uint8Array(4);
  await b.queue.flush();
  assert.equal(b.calls, 1);
  assert.equal(b.writes.length, 0);
  assert.equal(b.cache.size, 2);
});

test('低置信、空词、错语言、多个单词和混色均保留手写', async () => {
  for (const [text, confidence, language, mixed] of [
    ['Good', .719], ['good', NaN], ['', 1], ['A', 1], ['two words', 1], ['OK!', 1],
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
  assert.equal(word.bounds.minY, 10 + 20 * 1.45);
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

test('自动语言等待窄偏旁补笔，完整字仍按正常停笔时间处理', async () => {
  const b = timedBoard();
  b.setReply({ text: '明', confidence: 1 });
  b.add(0, 0, pen, 0, 17, 9);
  await b.until(530);
  assert.equal(b.calls, 0);
  b.add(10, 0);
  await b.until(1010);
  assert.equal(b.history[0].removed.length, 2);
});

test('二、三的横画留白不当作跨行，字形不符时保留整组', async () => {
  for (const [rows, text, ok] of [[[0, 12], '二', true], [[0, 7, 14], '三', true], [[0, 12], '三', false]]) {
    const b = board(), requests = [];
    b.ctx.chineseInk = true;
    b.ctx.recognizeInk = request => { requests.push(request); return { accepted: true, text }; };
    for (const y of rows) {
      const bar = b.add(0, y, pen, y * 20);
      bar.bounds.maxY = y + 2;
      bar.bounds.maxX = 28;
    }
    await b.queue.flush();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].preferHan, true);
    assert.equal(b.writes.length, ok ? 1 : 0);
    assert.equal([...b.cache.values()][0].note?.text, ok ? text : undefined);
  }
});

test('混写、数字和标点重开后逐笔可恢复，漏字、错语种和低分结果不替换', async () => {
  for (const [text, ok, language = 'auto', confidence = 1] of [
    ['第2章', true], ['AI笔记', true], ['人人。', true], ['2026', true], ['第2章', true, 'zh'],
    ['第章', false], ['第2章', false, 'en'], ['AI笔记', false, 'zh'], ['第2章', false, 'auto', .89],
  ]) {
    const b = board();
    b.settings.language = language;
    b.setReply({ text, confidence });
    const originals = [0, 21, 42].map(x => b.add(x, 0));
    await b.queue.flush();
    assert.equal(b.writes.length, ok ? 1 : 0, text);
    if (ok) {
      const [element] = b.history[0].added;
      const note = b.api.readNote(element);
      assert.equal(note.text, text);
      await b.edits.restoreWord({ element, note });
    }
    assert.deepEqual([...b.cache.values()].map(e => [...e.element.payload]), originals.map(e => [...e.payload]));
  }
});

test('首字按当前纸张和强度吸附，跨格大字保留原高，换纸后不再沿用旧网格', async () => {
  for (const [kind, snap, snapPaper, expected] of [
    ['grid', 100, true, 48], ['lines', 50, true, 50], ['grid', 0, true, 52],
    ['grid', 100, false, 52], ['dots', 100, true, 52], ['blank', 100, true, 52],
  ]) {
    const b = board();
    Object.assign(b.settings, { snap, snapPaper, uniform: true });
    b.ctx.paper = { kind, spacing: 24 };
    b.add(0, 10).bounds.maxY = 52;
    await b.queue.flush();
    const [word] = b.history[0].added;
    assert.equal(word.bounds.maxY, expected, kind);
    assert.equal(word.bounds.minY, expected - 42);
    assert.equal(b.api.readNote(word).handwriting.strokes[0].bounds.maxY, 52);
    b.ctx.paper = { kind: 'blank' };
    b.add(300, 10);
    await b.queue.flush();
    assert.equal(b.history[1].added[0].bounds.maxY, 30);
  }
});

test('切到保留手写后，迟到的自动识别和套索识别都不能改写原笔', async () => {
  for (const manual of [false, true]) {
    const b = board();
    let resolve;
    b.setReply(new Promise(done => { resolve = done; }));
    const original = b.add();
    const task = manual ? b.queue.convert([original]) : b.queue.flush();
    assert.equal(b.calls, 1);
    b.settings.preserveInk = true;
    b.edits.changeHandwriting();
    assert.equal(b.edits.natural.convert, undefined);
    resolve({ text: 'Hello', confidence: 1 });
    await task;
    assert.equal(b.writes.length, 0);
    assert.equal(b.cache.get(original.elementId).element, original);
    b.settings.preserveInk = false;
    b.edits.changeHandwriting();
    await b.edits.natural.convert([original]);
    assert.equal(b.writes.length, 1);
  }
});

test('连续 80 笔按已完成的字提前识别，尾字留待停笔，逐字原笔不重复不丢失', async () => {
  const b = timedBoard(), original = [], calls = [];
  b.ctx.chineseInk = true;
  b.ctx.recognizeInk = ({ strokes }) => {
    calls.push(strokes.length);
    return { accepted: true, text: '用'.repeat(strokes.length / 8) };
  };
  for (let i = 0; i < 80; i++) {
    const t = 70 * i;
    await b.until(t);
    original.push(b.add(21 * Math.floor(i / 8), 10, pen, t, t + 17));
  }
  assert.ok(calls.length && b.queue.pending);
  await b.queue.flush();
  assert.equal(calls.reduce((n, v) => n + v, 0), 80);
  assert.equal(b.cache.size, 10);
  for (const entry of [...b.cache.values()]) {
    assert.equal(entry.note.text, '用');
    assert.equal(entry.note.handwriting.strokes.length, 8);
    await b.edits.restoreWord(entry);
  }
  assert.deepEqual([...b.cache.values()].map(v => [...v.element.payload]), original.map(e => [...e.payload]));
});

test('根据最近的抬笔间隔调整停笔时长，快写和慢写均限制在 250–800ms', async () => {
  for (const [gap, delay] of [[10, 250], [460, 800]]) {
    const b = timedBoard();
    let t = 0;
    for (let i = 0; i < 6; i++) {
      t += gap + 17;
      await b.until(t);
      b.add(10, 10, pen, t - 17, t);
    }
    await b.until(t + delay - 1);
    assert.equal(b.calls, 0);
    await b.until(t + delay);
    assert.equal(b.calls, 1);
  }
});

test('重复字的变体重开后固定，候选纠错及局部恢复不影响邻字，连笔保留整词', async () => {
  const b = board();
  b.setReply({ text: '人人', candidates: ['入人', '大人', '人人', '人从', '<img>'], confidence: 1 });
  for (const x of [0, 0, 21, 21]) b.add(x, 0);
  await b.queue.flush();
  const [a, c] = b.cache.values();
  assert.equal(a.note.text, '人');
  assert.deepEqual([...a.note.handwriting.candidates], ['入', '大']);
  assert.notEqual(a.note.handwriting.style.stretch, c.note.handwriting.style.stretch);
  assert.equal(a.note.handwriting.style.angle, 0);
  assert.equal(c.note.handwriting.style.angle, 0);
  assert.deepEqual(b.api.readNote(a.element).handwriting.style, a.note.handwriting.style);
  assert.equal(a.note.handwriting.strokes.length, 2);
  await b.edits.correctWord(a, '入');
  assert.equal(b.cache.get(c.element.elementId), c);
  const corrected = [...b.cache.values()].find(e => e.note.text === '入');
  await b.edits.restoreWord(corrected);
  assert.deepEqual([...b.cache.values()].filter(e => !e.note).map(e => e.element.payload[0]), [1, 2]);
  const joined = board();
  joined.setReply({ text: '人人', confidence: 1 });
  for (const x of [0, 0, 16, 16]) joined.add(x, 0);
  // 第一字的捺延伸进第二字，不能沿重叠区拆笔。
  [...joined.cache.values()][1].element.bounds.maxX = 25;
  await joined.queue.flush();
  assert.equal([...joined.cache.values()][0].note.handwriting.strokes.length, 4);
});

test('不等宽的单笔汉字整词美化后，套索按实际笔间空隙分配原迹，重开各自可还原', async () => {
  const b = board();
  b.settings.language = 'zh';
  b.ctx.chineseInk = true;
  b.ctx.recognizeInk = () => ({ text: '山水', accepted: true });
  // 两笔之间有明确空隙 [12, 14]，按排版等分的切线 x=17 却会穿过第二笔。
  const raw = [[0, 12], [14, 34]].map(([x, end], i) =>
    b.add(x, 0, [x, 0, .5, 0, 0, 0, end, 20, .5, 0, 0, 100], 150 * i, 150 * i + 100, end - x));
  await b.queue.flush();
  assert.equal(b.cache.size, 1);
  const [word] = b.cache.values();
  assert.equal(word.note.text, '山水');
  const { picked, kept } = b.api.partitionWord(word, box => (box.minX + box.maxX) / 2 < 17);
  assert.equal(picked.length, 1);
  assert.equal(kept.length, 1);
  for (const [i, part] of [picked[0], kept[0]].entries()) {
    const saved = b.api.readNote(part.element);
    assert.equal(saved.text, '山水'[i]);
    assert.equal(saved.handwriting.strokes.length, 1);
    const [stroke] = saved.handwriting.strokes;
    assert.equal(stroke.z, raw[i].z);
    assert.deepEqual({ ...stroke.bounds }, raw[i].bounds);
    assert.deepEqual([...b.api.noteInkBytes(stroke.b)], [...raw[i].payload]);
  }
});

test('上下文优先提示人工智能，确认的纠错仅影响本机排序，不自动替换正文', async () => {
  const b = board(), local = new Map();
  b.ctx.readJson = key => local.get(key);
  b.ctx.writeJson = (key, value) => local.set(key, structuredClone(value));
  b.setReply({ text: '人工智熊', candidates: ['人工智熏', '人工智熟', '人工智能'], confidence: 1 });
  for (const x of [0, 21, 42, 63]) { b.add(x, 0); b.add(x, 0); }
  await b.queue.flush();
  const last = [...b.cache.values()].at(-1);
  assert.equal(last.note.text, '熊');
  assert.equal(b.api.wordChoices(b.ctx, last)[0], '能');
  await b.edits.correctWord(last, '能');
  assert.equal([...local.values()][0].fixes[0].to, '能');
  assert.ok([...local.values()][0].count > 0);
  b.setReply({ text: '熊', candidates: ['熏', '熟'], confidence: 1 });
  b.add(0, 60);
  await b.queue.flush();
  const later = [...b.cache.values()].at(-1);
  assert.equal(later.note.text, '熊');
  assert.equal(b.api.wordChoices(b.ctx, later)[0], '能');
  assert.doesNotMatch(JSON.stringify([...local.values()]), /strokes|raw|payload|人工智/);
});

test('停笔分批美化时，偏大和偏小的续写沿用已保存的行高与基线，换行不串行', async () => {
  const b = board();
  Object.assign(b.settings, { uniform: true, snap: 80, language: 'zh' });
  b.ctx.paper = { kind: 'lines', spacing: 32 };
  async function write(text, x, y, h, w) {
    b.setReply({ text, confidence: 1 });
    const raw = b.add(x, y, undefined, undefined, undefined, w);
    raw.bounds.maxY = y + h;
    await b.queue.flush();
    const [word] = b.history.at(-1).added;
    const note = b.api.readNote(word);
    assert.equal(note.text, text);
    assert.deepEqual({ ...note.handwriting.strokes[0].bounds }, raw.bounds);
    return [note.size, word.bounds.maxY];
  }
  assert.deepEqual(await write('字迹', 12, 12, 20, 38), [20, 32]);
  assert.deepEqual(await write('美化', 54, 3, 31, 51), [20, 32]);
  assert.deepEqual(await write('前后', 110, 18, 10, 21), [20, 32]);
  assert.deepEqual(await write('大小', 39, 51, 14, 29), [20, 64.2]);
});

test('重新打开后紧写的中文连笔与单字美化等高，窄词不越过自身字框', async () => {
  const b = board();
  Object.assign(b.settings, { uniform: true, language: 'zh' });
  b.setReply({ text: '字', confidence: 1 });
  b.add(0, 0);
  await b.queue.flush();
  const reopened = board();
  Object.assign(reopened.settings, b.settings);
  const first = { ...b.history[0].added[0], elementId: 'saved' };
  reopened.cache.set(first.elementId, { element: first, note: reopened.api.readNote(first) });
  reopened.setReply({ text: '大小', confidence: 1 });
  reopened.add(22, 0, undefined, undefined, undefined, 24);
  await reopened.queue.flush();
  const [word] = reopened.history[0].added;
  const note = reopened.api.readNote(word), layout = reopened.api.wordLayout(note);
  assert.equal(note.text, '大小');
  assert.equal(note.size, 20);
  assert.equal(layout.height, 20);
  assert.ok(layout.width <= note.w);
  assert.equal(reopened.cache.size, 2);
});

test('统一字号关闭时保留续写高度，手动指定字号优先，旧连笔仍按原比例显示', async () => {
  const b = board();
  Object.assign(b.settings, { uniform: false, language: 'zh' });
  b.setReply({ text: '字', confidence: 1 });
  b.add(0, 0);
  await b.queue.flush();
  b.setReply({ text: '大小', confidence: 1 });
  b.add(23, 4, undefined, undefined, undefined, 24).bounds.maxY = 20;
  await b.queue.flush();
  assert.equal(b.api.readNote(b.history[1].added[0]).size, 16);
  Object.assign(b.settings, { uniform: true, fixedSize: 26 });
  b.add(52, 0, undefined, undefined, undefined, 24);
  await b.queue.flush();
  const note = b.api.readNote(b.history[2].added[0]);
  assert.equal(note.size, 26);
  assert.equal(b.api.wordLayout(note).height, 26);
  delete note.handwriting.style.lockHeight;
  assert.ok(b.api.wordLayout(note).height < 26);
});

test('统一字号取整行中位数，锁定水平基线，保留大标题和缩进', () => {
  const b = board();
  Object.assign(b.settings, { uniform: true, snap: 100 });
  const line = b.api.writingLine(b.ctx, b.settings);
  for (const [x, h, y] of [[0,20,30], [24,20,31], [48,28,32]]) {
    line.append({ note: { text: '甲', h, handwriting: {} }, element: { bounds: { minX:x, maxX:x+20, maxY:y } } });
  }
  const next = line.place({ x:72, y:12, w:20, h:22 }, '乙').box;
  assert.equal(next.h, 20);
  assert.equal(next.y + next.h, 31);
  assert.equal(line.place({ x:80, y:-10, w:42, h:44 }, '题').box.h, 44);
  assert.equal(line.place({ x:3, y:40, w:20, h:20 }, '新').box.x, 0);
});

test('完整算式保留运算符，漏掉或看错加号、等号，长箭头与涂鸦均保留原笔', async () => {
  for (const op of ['+', '=']) for (const result of ['123', '1+2', '1=2', '1＋2', '1＝2']) {
    const b = board();
    b.setReply({ text: result, confidence: 1 });
    b.add(0, 0);
    Object.assign(b.add(21, 9).bounds, { maxX: 35, maxY: 10 });
    if (op === '=') Object.assign(b.add(21, 14).bounds, { maxX: 35, maxY: 15 });
    else Object.assign(b.add(27, 3).bounds, { maxX: 28, maxY: 17 });
    b.add(38, 0);
    await b.queue.flush();
    const ok = result.normalize('NFKC').includes(op);
    assert.equal(b.cache.size, ok ? 1 : 4);
    assert.equal(b.writes.length, ok ? 1 : 0);
  }
  for (const samples of [
    [[0,10],[65,10],[100,10],[82,0],[100,10],[82,20]],
    Array.from({ length: 18 }, (_, i) => [i % 2 ? 100 : 0, i]),
  ]) {
    const b = board();
    b.add(0, 0, samples.flatMap(([x,y],i) => [x,y,.5,0,0,i*8]), 0).bounds.maxX = 100;
    await b.queue.flush();
    assert.equal(b.calls, 0);
  }
});

test('换行前的连续笔迹可独立确认，在异步识别期间取消时两行都不能晚到替换', async () => {
  const b = board();
  let done;
  b.setReply(new Promise(resolve => { done = resolve; }));
  for (const x of [0, 0, 21, 21]) b.add(x, 0);
  b.add(0, 42);
  const task = b.queue.flush();
  assert.equal(b.calls, 1);
  b.queue.cancelPending();
  done({ text: '人人', confidence: 1 });
  await task;
  assert.equal(b.queue.pending, false);
  assert.equal(b.writes.length, 0);
  assert.equal(b.cache.size, 5);
});

test('字形能响应压力、速度和原始倾斜，关闭动态加粗后不改变字重', () => {
  const b = board(), box = { x:0, y:0, w:20, h:20 };
  const traits = (pressure, t, x, enabled) => b.api.penTraits(box,
    [{ raw: [10,0,pressure,0,0,0,x,20,pressure,0,0,t] }], [{}], 0, false, enabled).style;
  const slow = traits(.9, 400, 6, true), fast = traits(.1, 20, 14, true);
  assert.ok(slow.stretch !== fast.stretch && slow.weight > fast.weight);
  assert.ok(slow.angle === 0 && fast.angle === 0 && Math.abs(slow.stretch - 1) <= .031);
  assert.equal(traits(.9, 400, 6, false).weight, 400);
});

test('160 笔紧写，字框轻微重叠也能分批，整段拒识后逐字回退并保留所有原笔', async () => {
  const b = board(), counts = [], originals = [];
  b.ctx.chineseInk = true;
  b.ctx.recognizeInk = ({ strokes }) => {
    counts.push(strokes.length);
    return strokes.length === 8 ? { accepted:true, text:'用' } : { multipleWords:true };
  };
  Object.assign(b.settings, { uniform:true, snap:80 });
  for (let i = 0; i < 160; i++) {
    const n = Math.floor(i / 8);
    originals.push(b.add(16 * n, 10 + n % 3, pen, i * 90));
  }
  await b.queue.flush();
  assert.ok(counts.some(n => n > 8) && Math.max(...counts) <= 64);
  const entries = [...b.cache.values()];
  assert.equal(entries.length, 20);
  assert.equal(entries.map(e => e.note?.text).join(''), '用'.repeat(20));
  for (const [index, { element, note }] of entries.entries()) {
    assert.equal(note.handwriting.strokes.length, 8);
    assert.equal(element.bounds.maxY, entries[0].element.bounds.maxY);
    if (index) assert.ok(element.bounds.minX > entries[index - 1].element.bounds.maxX);
  }
  for (const e of entries) await b.edits.restoreWord(e);
  assert.deepEqual([...b.cache.values()].map(e => [...e.element.payload]), originals.map(e => [...e.payload]));
});

test('长句中单字拒识只保留该字的原笔，已识别字不能挤入它的位置', async () => {
  const b = board();
  b.ctx.chineseInk = true;
  const replies = [null, '字', null, '美'];
  b.ctx.recognizeInk = () => {
    const text = replies.shift();
    return text ? { accepted: true, text } : { accepted: false };
  };
  const input = [];
  for (let i = 0; i < 9; i++) input.push(b.add(Math.floor(i / 3) * 21, 10, pen, i * 80));
  await b.queue.flush();
  assert.equal(replies.length, 0);
  assert.deepEqual([...b.cache.values()].filter(e => !e.note).map(e => e.element), input.slice(3, 6));
  const [first, last] = [...b.cache.values()].filter(e => e.note);
  assert.ok(first.element.bounds.maxX < 21 && last.element.bounds.minX > 39);
});

function contextualBoard(recognizeInk, local = new Map(), canvasId = 'one') {
  const b = board();
  Object.assign(b.ctx, { canvasId, inkContext: true, chineseInk: true, recognizeInk,
    readJson: key => local.get(key), writeJson: (key, value) => local.set(key, structuredClone(value)) });
  b.settings.language = 'zh';
  let time = 0;
  b.cell = (x, y = 0, count = 2) => {
    for (let i = 0; i < count; i++) b.add(x, y, pen, time += 60);
  };
  b.text = () => [...b.cache.values()].map(e => e.note?.text || '_').join('');
  return b;
}

test('独立窄竖后紧写数字，两榜共同候选 12 优先于单个汉字，歧义保留原迹', async () => {
  for (const [original, review, vision, expected] of [
    [['江','12'], ['江','12'], '', '12'], [['江','12'], ['江','12'], '12', '12'],
    [['12','江'], ['12','江'], '', '12'], [['江','13'], ['江','13'], '', '13'],
    [['江','12'], ['江'], '', '__'], [['江'], ['江'], '', '__'], [['2'], ['2'], '', '__'],
    [['江','12','17'], ['江','12','17'], '', '__'], [['12'], ['12'], '江', '__'],
  ]) {
    let input;
    const b = contextualBoard(r => { input = r; return { rankings: { original, review, vision } }; });
    b.settings.language = 'auto';
    const one = b.add(0, 0, [1,0,.5,0,0,0, 0,20,.6,0,0,20], 0, undefined, 2);
    const two = b.add(5, 0, [5,4,.5,0,0,0, 12,0,.5,0,0,10, 15,5,.5,0,0,20, 5,19,.5,0,0,30, 16,19,.5,0,0,40], 60, undefined, 11);
    await b.queue.flush();
    assert.equal(input.preferDigits, true);
    assert.equal(input.preferHan, undefined);
    assert.equal(b.text(), expected);
    if (expected !== '__') {
      const [entry] = b.cache.values();
      const note = b.api.readNote(entry.element);
      if (original.includes('江')) assert.ok(note.handwriting.candidates.includes('江'));
      await b.edits.restoreWord({ ...entry, note });
    }
    assert.deepEqual([...b.cache.values()].map(e => [...e.element.payload]), [[...one.payload], [...two.payload]]);
  }
});

test('连续写窄数字时按大间隔分组，紧贴的两位数及其补横整组复核', async () => {
  const inputs = [];
  const b = contextualBoard(input => {
    if (input.line) return null;
    inputs.push(input);
    const text = ['1','2','3','江'][inputs.length - 1];
    const rank = text === '江' ? [text, '12'] : [text];
    return { rankings:{ original:rank, review:rank } };
  });
  b.settings.language = 'auto';
  for (const [x,w] of [[0,2],[22,10],[50,10],[79,3],[82,10]]) b.add(x, 0, pen, x*10, undefined, w);
  b.add(82, 18, pen, 900, undefined, 11).bounds.maxY = 20;
  await b.queue.flush();
  assert.equal(b.text(), '12312');
  assert.deepEqual(inputs.map(i => i.strokes.length), [1,1,1,3]);
  assert.ok(inputs.every(i => i.preferDigits));
});

test('同行已有数字，真正的江仍走中文轨迹，图片回退不能把两位数字吞成一个字', async () => {
  const inputs = [];
  const b = contextualBoard(input => {
    inputs.push(input);
    return inputs.length === 1 ? { accepted: true, text: '11' } : { rankings: { original: ['江','12'], review: ['江','12'] } };
  });
  b.settings.language = 'auto';
  b.cell(0);
  await b.queue.flush();
  for (const [x, y, w, h] of [[23,0,4,4], [22,7,4,4], [22,14,5,6], [30,2,10,2], [34,3,2,14], [28,17,13,2]]) {
    b.add(x, y, pen, 100 * b.cache.size, undefined, w).bounds.maxY = y + h;
  }
  await b.queue.flush();
  assert.equal(inputs.at(-1).preContext, '11');
  assert.equal(inputs.at(-1).preferHan, true);
  assert.equal(inputs.at(-1).preferDigits, undefined);
  assert.equal(b.text(), '11江');
  const c = board();
  c.setReply({ text:'江', confidence:1 });
  c.add(0,0,undefined,undefined,undefined,2);
  c.add(5,0,undefined,undefined,undefined,11);
  await c.queue.flush();
  assert.equal(c.cache.size, 2);
  assert.equal(c.writes.length, 0);
});

test('窄数字 1、11 保持原中心和字号，标点沿用原位置且不影响下一字基线', async () => {
  for (const text of ['1','11']) {
    const b = contextualBoard(() => ({ rankings: { original:[text], review:[text] } }));
    Object.assign(b.settings, { uniform: true, language: 'auto' });
    b.add(0, 0, pen, 0, undefined, 2);
    if (text === '11') b.add(4, 0, pen, 50, undefined, 2);
    await b.queue.flush();
    const [entry] = b.cache.values();
    assert.equal(b.text(), text);
    assert.ok(entry.note.w >= text.length * 6.4);
    assert.equal(entry.note.h, 20);
    assert.equal((entry.element.bounds.minX + entry.element.bounds.maxX) / 2, text === '11' ? 3 : 1);
    b.ctx.recognizeInk = () => ({ accepted:true, text:'.' });
    const dot = b.add(16, 15, pen, 120, undefined, 2);
    dot.bounds.maxY = 17;
    await b.queue.flush();
    const mark = [...b.cache.values()][1];
    assert.deepEqual(structuredClone(mark.element.bounds), dot.bounds);
    assert.equal(mark.note.size, 20);
    assert.equal(mark.note.text, '.');
    b.ctx.recognizeInk = () => ({ accepted:true, text:'2' });
    b.add(19, 3, pen, 200, undefined, 10);
    await b.queue.flush();
    assert.equal([...b.cache.values()].at(-1).element.bounds.maxY, 20);
    assert.ok([...b.cache.values()].at(-1).element.bounds.minX >= dot.bounds.maxX);
  }
});

test('独立横竖和点状标点需可信识别，跨行笔迹、低分和错认的汉字不替换', async () => {
  for (const [text, boxes, ok, confidence = .9] of [
    ['!', [[0,0,2,12],[0,18,2,2]], true], ['?', [[0,0,12,12],[4,18,2,2]], true],
    [':', [[0,0,2,2],[0,10,2,2]], true], ['=', [[0,0,20,1],[0,6,20,1]], true],
    ['"', [[0,0,2,10],[4,0,2,10]], true],
    ['|', [[0,0,2,20]], true], ['-', [[0,0,20,2]], true], ['@', [[0,0,20,20]], true],
    ['!', [[0,0,2,12],[0,18,2,2]], false, .89], ['明', [[0,0,2,12],[0,18,2,2]], false],
    ['江', [[0,0,2,20]], false], [':', [[0,0,12,12],[0,24,12,12]], false],
  ]) {
    const b = board();
    b.setReply({ text, confidence });
    for (const [x,y,w,h] of boxes) b.add(x, y, undefined, undefined, undefined, w).bounds.maxY = y+h;
    await b.queue.flush();
    assert.equal(b.writes.length, ok ? 1 : 0, text);
    if (ok) assert.equal(b.api.readNote(b.history[0].added[0]).text, text);
  }
});

test('先核对整行再按笔组消歧，后段收到同行前文，原笔按组可恢复', async () => {
  const inputs = [];
  const b = contextualBoard(input => {
    inputs.push(input);
    if (input.line) return { text: '学习' };
    return input.preContext ? { rankings: { original: ['刁', '习'], review: ['习', '刁'] } } :
      { rankings: { original: ['学'], review: ['学'] } };
  });
  b.cell(0); b.cell(32);
  await b.queue.flush();
  assert.equal(b.text(), '学习');
  assert.deepEqual(inputs.map(i => [i.strokes.length, i.preContext, i.writingArea.width, i.writingArea.height]),
    [[4, '', 50, 20], [2, '', 18, 20], [2, '学', 18, 20]]);
  assert.equal(b.history.length, 1);
  for (const entry of b.cache.values()) assert.equal(entry.note.handwriting.strokes.length, 2);
  assert.equal([...b.cache.values()][1].note.handwriting.candidates[0], '刁');
});

test('整行字数不匹配、候选平票或系统识图否决时不猜字，双榜与识图有共识才替换', async () => {
  for (const [vision, expected] of [['', '____'], ['和', '____'], ['甲', '甲甲']]) {
    const b = contextualBoard(input => input.line ? { text: '甲甲甲' } :
      { rankings: { original: ['申', '甲'], review: ['甲', '申'], vision } });
    b.cell(0); b.cell(32);
    await b.queue.flush();
    assert.equal(b.text(), expected);
  }
});

test('连续书写保留长词，跨停笔用同行前文消歧，换行及远处不借用前文', async () => {
  const inputs = [];
  const b = contextualBoard(input => {
    inputs.push([input.preContext, input.strokes.length]);
    return input.strokes.length > 2 ? { rankings: { original: ['人工智'], review: ['人工智'] } } :
      { rankings: { original: ['熊', '能'], review: ['能', '熊'] } };
  });
  for (const x of [0, 21, 42]) b.cell(x, 0, 6);
  await b.queue.flush();
  b.cell(63); await b.queue.flush();
  b.cell(84, 32); await b.queue.flush();
  b.cell(180); await b.queue.flush();
  assert.equal(b.text(), '人工智能____');
  assert.deepEqual(inputs, [['', 18], ['人工智', 2], ['', 2], ['', 2]]);
});

test('相同字形纠正两次才影响新笔，隔离不同画布、笔数、模型缺失候选和可信识图', async () => {
  const local = new Map();
  const ranks = { original: ['未', '末'], review: ['未', '末'] };
  const b = contextualBoard(() => ({ rankings: ranks }), local);
  for (const y of [0, 40]) {
    b.cell(0, y); await b.queue.flush();
    const last = [...b.cache.values()].at(-1);
    assert.equal(last.note.text, '未');
    await b.edits.correctWord(last, '末');
  }
  assert.doesNotMatch(JSON.stringify([...local.values()]), /strokes|raw|payload|bounds/);
  for (const [canvas, count, rankings, expected] of [
    ['one', 2, ranks, '末'], ['two', 2, ranks, '未'], ['one', 4, ranks, '未'],
    ['one', 2, { original: ['未'], review: ['未'] }, '未'], ['one', 2, { ...ranks, vision: '未' }, '未'],
  ]) {
    const next = contextualBoard(() => ({ rankings }), local, canvas);
    next.cell(20, 60, count); await next.queue.flush();
    assert.equal(next.text(), expected);
  }
  const joined = contextualBoard(() => ({ rankings: { original: ['周未', '周末'], review: ['周未', '周末'] } }), local);
  for (const y of [0, 40, 80]) {
    joined.cell(0, y); joined.cell(21, y); await joined.queue.flush();
    const last = [...joined.cache.values()].at(-1);
    assert.equal(last.note.text, y === 80 ? '末' : '未');
    if (y < 80) await joined.edits.correctWord(last, '末');
  }
  assert.equal(joined.text(), '周末周末周末');
});

test('长句套索按字分段，传递上段前文，后段失败只保留该段，无切口不部分覆盖', async () => {
  for (const mode of ['ok', 'reject', 'overlap']) {
    const calls = [];
    const b = contextualBoard(input => {
      calls.push([input.strokes.length, input.preContext]);
      if (mode === 'reject' && calls.length > 1) return { accepted: false };
      const text = '字'.repeat(input.strokes.length / 8);
      return { rankings: { original: [text], review: [text] } };
    });
    b.settings.auto = false;
    b.ctx.ink = { recognitionStrokes: payloads => payloads.map(() => [0, 1, 2, 3]) };
    const source = Array.from({ length: 80 }, (_, i) => {
      const stroke = b.add(mode === 'overlap' ? 0 : Math.floor(i / 8) * 21, 0);
      stroke.z = String(i).padStart(3, '0');
      return stroke;
    });
    await b.queue.convert(source);
    if (mode === 'ok') {
      assert.deepEqual(calls, [[64, ''], [16, '字'.repeat(8)]]);
      assert.equal(b.text(), '字'.repeat(10));
      assert.equal(b.history.length, 1);
      assert.equal(b.history[0].removed.length, 80);
    } else if (mode === 'reject') {
      assert.equal(b.history.length, 1);
      assert.equal(b.history[0].removed.length, 64);
      assert.deepEqual([...b.cache.values()].filter(e => !e.note).map(e => e.element), source.slice(64));
    } else {
      assert.equal(b.history.length, 0);
      assert.equal(b.cache.size, 80);
      assert.equal(calls.length, 0);
    }
  }
});

// 轨迹和外接框来自同一条线，覆盖重叠时撇捺内部也可能被分列的情况。
function writeLines(b, segments) {
  return segments.map(([x, y, endX, endY, pressure = .5], i) => {
    const raw = Array.from({ length: 6 }, (_, j) =>
      [x + (endX - x) * j / 5, y + (endY - y) * j / 5, pressure, 0, 0, j * 7]).flat();
    const e = b.add(Math.min(x, endX), Math.min(y, endY), raw, i * 80, undefined, Math.abs(endX - x));
    e.bounds.maxY = Math.max(y, endY);
    return e;
  });
}

test('紧写重字整组漏识别时逐字复核，轻重笔各自保存，重开恢复不丢笔', async () => {
  for (const gap of [-2, 1, 2, 3]) for (const first of ['人', '人人']) {
    const calls = [];
    const b = contextualBoard(({ strokes }) => {
      calls.push(strokes.length);
      const t = strokes.length === 4 ? first : '人';
      return { rankings: { original: [t], review: [t] } };
    });
    const x = 18 + gap;
    const strokes = writeLines(b, [[9, 0, 0, 20, .15], [8, 6, 18, 20, .15],
      [x + 9, 0, x, 20, .85], [x + 8, 6, x + 18, 20, .85]]);
    await b.queue.flush();
    assert.deepEqual(calls, first === '人' ? [4, 2, 2] : [4]);
    assert.equal(b.text(), '人人');
    assert.equal(b.history.length, 1);
    const entries = [...b.cache.values()];
    assert.deepEqual(entries.map(e => e.note.handwriting.strokes.length), [2, 2]);
    const [light, heavy] = entries.map(e => b.api.readNote(e.element).handwriting.style);
    assert.ok(heavy.outline > light.outline + 1 && heavy.weight > light.weight);
    assert.ok(Math.abs(light.slant - heavy.slant) >= .027);
    assert.equal(entries[0].element.bounds.maxY, entries[1].element.bounds.maxY);
    assert.ok(entries[0].element.bounds.maxX < entries[1].element.bounds.minX);
    for (const entry of entries) await b.edits.restoreWord(entry);
    assert.deepEqual([...b.cache.values()].map(e => [...e.element.payload]), strokes.map(e => [...e.payload]));
  }
});

test('双字复核失败不复制首字，原笔保留；关闭动态加粗不描边', async () => {
  const b = contextualBoard(({ strokes }) => strokes.length === 4 ?
    { accepted:true, text:'人' } : { accepted:false });
  b.cell(0); b.cell(16);
  await b.queue.flush();
  assert.equal(b.writes.length, 0);
  assert.equal(b.cache.size, 4);
  const c = contextualBoard(() => ({ accepted:true, text:'人人' }));
  c.settings.dynamicBold = false;
  c.cell(0); c.cell(21);
  await c.queue.flush();
  const [a, d] = [...c.cache.values()].map(e => e.note.handwriting.style);
  assert.equal(a.outline + d.outline, 0);
  assert.equal(a.weight + d.weight, 800);
  assert.notEqual(a.slant, d.slant);
});

test('个人纠错区分相同笔数和外框的未与末，支持缩放、反向纠正，旧记录仅作提示', async () => {
  const local = new Map(), key = 'memokeep.canvas.writing.one';
  const ranks = { original: ['未', '末'], review: ['未', '末'] };
  async function write(longFirst, correct, scale = 1) {
    const b = contextualBoard(() => ({ rankings: ranks }), local);
    const [a, d] = longFirst ? [9, 5] : [5, 9];
    writeLines(b, [[9-a, 4, 9+a, 4], [9-d, 9, 9+d, 9], [9, 0, 9, 20], [9, 10, 0, 19], [9, 10, 18, 19]]
      .map(line => line.map(v => v * scale + 30)));
    await b.queue.flush();
    const entry = [...b.cache.values()][0];
    if (correct) await b.edits.correctWord(entry, correct);
    return entry.note.text;
  }
  local.set(key, { fixes: [{ from:'未', to:'末', count:5, left:'', right:'', shape:[5, 5, 4, 3, 4, 2] }] });
  assert.equal(await write(false), '未');
  assert.equal(await write(true, '末'), '未');
  assert.equal(await write(true, '末'), '未');
  assert.equal(await write(false), '未');
  assert.equal(await write(true, '未', 1.5), '末');
  assert.equal(await write(true), '未');
});

test('连续紧写 100 字，窗口共享末字复核且 800 笔只提交一次，不截断原迹', async () => {
  const calls = [];
  const b = contextualBoard(input => {
    const text = '字'.repeat(input.strokes.length / 8);
    calls.push([input.strokes.length, !!input.line, input.preContext]);
    return input.line ? { text } : { rankings: { original:[text], review:[text] } };
  });
  b.settings.language = 'auto';
  for (let i = 0; i < 100; i++) b.cell(i * 14, 0, 8);
  await b.queue.flush();
  assert.equal(b.text(), '字'.repeat(100));
  const removed = b.history.flatMap(step => step.removed.map(e => e.elementId));
  assert.equal(removed.length, 800);
  assert.equal(new Set(removed).size, 800);
  assert.ok(calls.some(([n, row]) => n === 40 && row));
  assert.ok(calls.some(([,row, before]) => !row && before.endsWith('字')));
  assert.ok(calls.every(([n]) => n <= 64));
  assert.equal(calls.filter(([, row]) => !row).reduce((n, [count]) => n + count, 0), 800);
});

test('窗口首字候选冲突仅在上一窗口末字核对一致时采用联合提示', async () => {
  for (const match of [true, false]) {
    const b = contextualBoard(({ strokes, line }) => {
      if (line) return { text: match ? '丁戊' : '错戊' };
      if (strokes.length === 32) return { accepted:true, text:'甲乙丙丁' };
      return { rankings: { original:['戌','戊'], review:['戊','戌'] } };
    });
    for (let i = 0; i < 5; i++) b.cell(i * 21, 0, 8);
    await b.queue.flush();
    assert.equal([...b.cache.values()].filter(e => e.note).map(e => e.note.text).join(''),
      match ? '甲乙丙丁戊' : '甲乙丙丁');
    assert.equal([...b.cache.values()].filter(e => !e.note).length, match ? 0 : 8);
  }
});

test('首段在途时回头补一笔，旧回包不能覆盖，只有对应字多一笔', async () => {
  let finish;
  const b = contextualBoard(({ strokes, line }) => {
    if (!finish) return new Promise(resolve => { finish = resolve; });
    if (line) return null;
    return { accepted:true, text:strokes.length === 9 ? '犬' : '大'.repeat(strokes.length / 8) };
  });
  for (let i = 0; i < 5; i++) b.cell(i * 21, 0, 8);
  const running = b.queue.flush();
  await new Promise(setImmediate);
  b.add(21, 0, pen, 3000);
  finish({ accepted:true, text:'旧旧旧旧' });
  await running;
  assert.equal(b.text(), '大犬大大大');
  assert.deepEqual([...b.cache.values()].map(e => e.note.handwriting.strokes.length), [8,9,8,8,8]);
  assert.equal(new Set(b.history.flatMap(step => step.removed.map(e => e.elementId))).size, 41);
});

test('13 字连续拒识逐级回退到单字，局部失败保留原笔且不覆盖邻字', async () => {
  const calls = [];
  const b = contextualBoard(({ strokes, line }) => {
    if (line) return null;
    calls.push(strokes.length);
    if (strokes.length > 2 || strokes[0][0] === 42) return { accepted:false };
    return { accepted:true, text:'文' };
  });
  for (let i = 0; i < 13; i++) {
    const x = i * 21;
    for (let j = 0; j < 2; j++) b.add(x, 0, [x,0,.5,0,0,0, x+18,20,.5,0,0,18], i*100+j*50);
  }
  await b.queue.flush();
  assert.ok(calls.includes(12) && calls.includes(8));
  assert.equal(calls.filter(n => n === 2).length, 13);
  const entries = [...b.cache.values()];
  assert.equal(entries.filter(e => e.note).length, 12);
  assert.deepEqual(entries.filter(e => !e.note).map(e => e.element.bounds.minX), [42,42]);
  assert.ok(entries.filter(e => e.note).every(e => e.element.bounds.maxX < 42 || e.element.bounds.minX > 60));
});

test('草写每字一笔，整段和短语都失败时仍能复核分离的字框', async () => {
  const b = contextualBoard(({ strokes }) => strokes.length > 1 ? { accepted:false } : { accepted:true, text:'草' });
  for (let i = 0; i < 6; i++) b.cell(i * 21, 0, 1);
  await b.queue.flush();
  assert.equal(b.text(), '草'.repeat(6));
});

test('局部复核结合右侧已有文字，在双榜候选中消歧', async () => {
  const b = contextualBoard(input => input.strokes.length > 2 ? { accepted:true, text:'工智能' } :
    { rankings: { original:['入','人'], review:['人','入'] } });
  for (const x of [21,42,63]) b.cell(x);
  await b.queue.flush();
  b.cell(0);
  await b.queue.flush();
  assert.equal([...b.cache.values()].sort((a,b) => a.element.bounds.minX - b.element.bounds.minX)
    .map(e => e.note?.text).join(''), '人工智能');
});

test('中段识别阻塞或异常时保留局部原迹，前后可信字可提交，迟到结果不覆盖', async () => {
  for (const mode of ['hang','throw']) {
    const b = timedBoard();
    let calls = 0, finish;
    b.settings.language = 'zh';
    Object.assign(b.ctx, { inkContext:true, chineseInk:true, recognizeInk: input => {
      if (input.line) return null;
      calls++;
      if (calls === 2) return mode === 'hang' ? new Promise(resolve => { finish = resolve; }) : null;
      return {accepted:true, text:calls === 1 ? '甲' : '丙'};
    }, recognizeHandwriting: () => { throw Error('Vision'); } });
    for (let i = 0; i < 6; i++) b.add(Math.floor(i / 2) * 34, 0, pen, i * 40, i * 40 + 17);
    await b.until(6000);
    if (finish) finish({accepted:true,text:'乙'});
    await b.queue.flush();
    assert.equal(calls, 3);
    assert.equal(b.history.length, 1);
    assert.equal([...b.cache.values()].filter(e => e.note).map(e => e.note.text).join(''), '甲丙');
    assert.deepEqual([...b.cache.values()].filter(e => !e.note).map(e => e.element.bounds.minX), [34,34]);
  }
});

test('密写字框重叠四分之一行高，连续书写及套索均沿整字切分，原笔不重不漏', async () => {
  for (const manual of [false, true]) {
    const calls = [], rows = [];
    const b = contextualBoard(({ strokes, line }) => {
      const text = '字'.repeat(strokes.length / 8);
      if (line) { rows.push(text); return { text }; }
      calls.push(strokes.length);
      return { rankings: { original:[text], review:[text] } };
    });
    b.settings.language = 'auto';
    b.settings.auto = !manual;
    b.ctx.ink = { recognitionStrokes: payloads => payloads.map(() => [0,0,18,20]) };
    const source = [];
    for (let i = 0; i < 72; i++) {
      const x = Math.floor(i / 8) * 13;
      const stroke = b.add(x, 0, [x,0,.5,0,0,0,x+6,8,.5,0,0,6,x+12,14,.5,0,0,12,x+18,20,.5,0,0,18], i * 45);
      stroke.z = String(i).padStart(3, '0');
      source.push(stroke);
    }
    if (manual) await b.queue.convert(source);
    else await b.queue.flush();
    assert.equal(b.text(), '字'.repeat(9));
    if (!manual) assert.ok(rows.some(t => t.length === 5));
    assert.ok(calls.length >= 2 && calls.every(n => n <= 64 && n % 8 === 0));
    assert.deepEqual(b.history.flatMap(s => s.removed.map(e => e.elementId)), source.map(e => e.elementId));
  }
});

test('紧贴的单笔草字能逐字补救，局部拒识不吞笔，跨字长笔不能拆成单字', async () => {
  for (const step of [18,19]) {
    const b = contextualBoard(({ strokes }) => strokes.length === 1 && strokes[0][0] !== step * 2 ?
      { accepted:true, text:'草' } : { accepted:false });
    b.settings.language = 'auto';
    for (let i = 0; i < 6; i++) {
      const x = step * i;
      b.add(x,0,[x,0,.5,0,0,0,x+18,6,.5,0,0,7,x,14,.5,0,0,14,x+14,20,.5,0,0,24],i*60);
    }
    await b.queue.flush();
    assert.equal(b.text(), '_草草草草草');
    assert.equal([...b.cache.values()][0].element.bounds.minX, step * 2);
  }
  const calls = [];
  const b = contextualBoard(({ strokes }) => { calls.push(strokes.length); return {accepted:false}; });
  b.cell(0,0,1); b.add(18,0,pen,120,undefined,42); b.add(60,0,pen,180);
  await b.queue.flush();
  assert.deepEqual(calls, [3]);
});

test('每字一笔无字距的长行能持续识别，不超过单词长度限制', async () => {
  const b = contextualBoard(({ strokes, line }) => {
    if (line || strokes.length > 32) return { accepted:false };
    return { accepted:true, text:'学'.repeat(strokes.length) };
  });
  b.settings.language = 'auto';
  for (let i = 0; i < 100; i++) b.cell(i * 18, 0, 1);
  await b.queue.flush();
  assert.equal(b.text(), '学'.repeat(100));
  assert.equal(new Set(b.history.flatMap(step => step.removed.map(e => e.elementId))).size, 100);
});

test('双榜同错时仅重排共同的近邻候选，保留原选项，保护数字、冲突识图和多字差异', async () => {
  for (const [first, next, vision, expected] of [
    ['人工智熊','人工智能','','人工智能'], ['人工智熊','人工智能','人工智能','人工智能'],
    ['机器学刁','机器学习','','机器学习'], ['人工智熊','人工智能','人工智熊','人工智熊'],
    ['人工智熊','人工智能','人工智熏','____'], ['人工智熊2','人工智能2','','人工智熊2'],
    ['人工织熊','人工智能','','人工织熊'], ['人工智熊','人工智能学','','人工智熊'],
    ['人工智熊笔记','人工智熊比记','','人工智熊笔记'],
  ]) {
    const b = contextualBoard(() => ({ rankings: { original:[first,next], review:[first,next], vision } }));
    for (let i = 0; i < 4; i++) b.cell(i * 21, 0, 1);
    await b.queue.flush();
    assert.equal(b.text(), expected);
    if (expected === next) assert.equal([...b.cache.values()][0].note.handwriting.candidates[0], first);
  }
});

test('一笔横跨多个字时区分行中起伏与末端箭头，整体提交和还原', async () => {
  for (const arrow of [false, true]) {
    const calls = [];
    const b = contextualBoard(({ strokes }) => {
      calls.push(strokes.length);
      return { rankings:{ original:['连续书写'], review:['连续书写'] } };
    });
    const path = arrow ? [[0,10],[65,10],[100,10],[82,0],[100,10],[82,20]] :
      [[0,10],[14,2],[18,20],[31,0],[44,16],[53,3],[64,18],[75,1],[87,16],[100,10]];
    const raw = path.flatMap(([x,y],i) => [x,y,.5,0,0,i*12]);
    const stroke = b.add(0,0,raw,0,undefined,100);
    await b.queue.flush();
    assert.deepEqual(calls, arrow ? [] : [1]);
    if (!arrow) {
      assert.equal(b.text(), '连续书写');
      await b.edits.restoreWord([...b.cache.values()][0]);
    }
    assert.deepEqual([...b.cache.values().next().value.element.payload], [...stroke.payload]);
  }
});

test('单笔紧写窗口借末字消歧且不重复落笔，套索 40 字也按字数切开', async () => {
  for (const manual of [false,true]) {
    const calls = [];
    const b = contextualBoard(({strokes,line}) => {
      const n = strokes.length;
      calls.push([n,!!line]);
      if (line) return {text:'学'.repeat(n)};
      if (!manual && n === 3) return {rankings:{original:['字字字','学学学'],review:['学学学','字字字']}};
      return {accepted:true,text:'学'.repeat(n)};
    });
    b.settings.auto = !manual;
    b.ctx.ink = { recognitionStrokes: payloads => payloads.map(() => [0,0,18,20]) };
    const source = Array.from({length:manual ? 40 : 9}, (_,i) => {
      const x = i*18;
      const e = b.add(x,0,[x,0,.5,0,0,0,x+9,5,.5,0,0,6,x,15,.5,0,0,12,x+18,20,.5,0,0,20],i*55);
      e.z = String(i).padStart(3,'0');
      return e;
    });
    if (manual) await b.queue.convert(source);
    else await b.queue.flush();
    assert.equal(b.text(), '学'.repeat(source.length));
    assert.deepEqual(calls, manual ? [[24,false],[16,false]] : [[6,false],[4,true],[3,false]]);
    assert.deepEqual(b.history.flatMap(s => s.removed.map(e => e.elementId)),source.map(e => e.elementId));
  }
});

test('一笔中英混写需额外识图确认，数字与标点不凭轨迹猜测', async () => {
  for (const text of ['第2章','人人。','AI笔记']) for (const vision of [text,'','别的内容']) {
    const b = contextualBoard(() => ({ rankings:{original:[text], review:[text], vision} }));
    b.settings.language = 'auto';
    b.add(0,0,[0,0,.5,0,0,0,20,10,.5,0,0,8,41,8,.5,0,0,14,51,20,.5,0,0,25],0,undefined,51);
    await b.queue.flush();
    assert.equal(b.text(), vision === text ? text : '_');
  }
});

test('同一行出现过的术语用于近邻纠错，换行或第二轮缺少候选时不改', async () => {
  for (const [y, shared] of [[0,true],[32,true],[0,false]]) {
    const b = contextualBoard(({strokes}) => strokes[0][0] === 0 ? {accepted:true,text:'量子力学'} :
      { rankings:{original:['量子力字','量子力学'],review:shared ? ['量子力字','量子力学'] : ['量子力字']} });
    for (const start of [0,84]) {
      for (let i = 0; i < 4; i++) {
        const x = start + i * 21;
        b.add(x,start ? y : 0,[x,0,.5,0,0,0,x+18,20,.5,0,0,16],x*5);
      }
      await b.queue.flush();
    }
    assert.equal(b.text(), '量子力学' + (!y && shared ? '量子力学' : '量子力字'));
  }
});

test('续写不等待上一轮识别超时，旧回调不能覆盖新整词', async () => {
  const b = timedBoard();
  let finish;
  b.setReply(new Promise(resolve => { finish = resolve; }));
  const first = b.add();
  await b.until(480);
  assert.equal(b.calls, 1);
  await b.until(600);
  const second = b.add(25);
  b.setReply({ text: 'good', confidence: 1 });
  await new Promise(setImmediate);
  await b.until(1079);
  assert.equal(b.writes.length, 0);
  await b.until(1080);
  assert.equal(b.calls, 2);
  assert.equal(b.history.length, 1);
  assert.deepEqual(Array.from(b.history[0].removed), [first, second]);
  finish({ text: 'late', confidence: 1 });
  await new Promise(setImmediate);
  await b.until(5000);
  assert.equal(b.queue.pending, false);
  assert.equal(b.writes.length, 1);
  assert.equal(b.api.readNote(b.history[0].added[0]).text, 'good');
});

test('保存期间又抬笔，未处理的新笔仍能在下一次停笔自动完成', async () => {
  const b = timedBoard();
  let finish;
  b.setReply(new Promise(resolve => { finish = resolve; }));
  b.add();
  const flushing = b.queue.flush();
  await new Promise(setImmediate);
  b.add(25);
  b.setReply({ text: 'good', confidence: 1 });
  finish({ text: 'late', confidence: 1 });
  await flushing;
  assert.equal(b.writes.length, 0);
  await b.until(481);
  assert.equal(b.writes.length, 1);
  assert.equal(b.history[0].removed.length, 2);
  assert.equal(b.queue.pending, false);
});

test('旧词已替换但写入回执很慢时续写，下一轮只处理新笔', async () => {
  const b = timedBoard();
  let release;
  const saved = new Promise(resolve => { release = resolve; });
  b.ctx.write = () => saved;
  const first = b.add();
  await b.until(480);
  assert.deepEqual(Array.from(b.history[0].removed), [first]);
  b.ctx.inkBusy = true;
  b.queue.interrupt();
  release();
  await new Promise(setImmediate);
  b.ctx.inkBusy = false;
  const next = b.add(35);
  await b.until(960);
  assert.equal(b.history.length, 2);
  assert.deepEqual(Array.from(b.history[1].removed), [next]);
  assert.equal(b.queue.pending, false);
});

test('切换美化方式不等未回包的套索识别，迟到后仍保留原笔', async () => {
  const b = timedBoard();
  b.settings.auto = false;
  const first = b.add();
  let finish;
  b.setReply(new Promise(resolve => { finish = resolve; }));
  const pending = b.queue.convert([first]);
  assert.equal(b.calls, 1);
  b.settings.preserveInk = true;
  b.edits.changeHandwriting();
  await pending;
  finish({ text: 'late', confidence: 1 });
  await new Promise(setImmediate);
  assert.equal(b.queue.pending, false);
  assert.equal(b.writes.length, 0);
  assert.ok(b.cache.has(first.elementId));
});
