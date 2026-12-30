const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function board(clock) {
  const g = { fillRect() {}, setTransform() {}, fill() {}, getImageData: () => ({ data: [0, 0, 0, 255] }) };
  const node = () => ({ getContext: () => g, toDataURL: () => 'data:image/png;base64,abc',
    addEventListener() {}, setAttribute() {}, replaceChildren() {} });
  const context = vm.createContext({ document: { createElement: node, createElementNS: node },
    btoa, atob, TextEncoder, TextDecoder, performance, clearTimeout, setTimeout, ...clock });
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
  function add(x = 10, y = 10, raw, start, liftedAt) {
    const element = { kind: 'stroke', version: 1, elementId: ctx.newId(), z: String(id),
      payload: new Uint8Array(24).fill(id), bounds: { minX: x, minY: y, maxX: x + 18, maxY: y + 20 } };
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
