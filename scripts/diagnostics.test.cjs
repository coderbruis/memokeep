const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../web/diagnostics.js'), 'utf8');
const key = 'memokeep.diagnostics.v1';
function client(localStorage = new Map()) {
  const events = {};
  let now = 0, writes = 0;
  const env = {
    localStorage: {
      getItem: k => localStorage.get(k),
      setItem(k, value) { writes++; localStorage.set(k, value); },
    },
    addEventListener(name, fn) { events[name] = fn; },
    Date: class extends Date { static now() { return now; } },
  };
  vm.runInNewContext(source, env);
  return { env, events, record: env.MemoKeepDiagnostics.record, advance(ms) { now += ms; },
    get log() { return localStorage.get(key); }, get writes() { return writes; } };
}

test('运行异常和异步失败只保留固定短码与脚本位置，拒绝路径、正文和任意错误码', () => {
  const store = new Map(), c = client(store);
  c.events.error({ error: new TypeError('private text'), filename: 'file:///private/app.js?token=private', lineno: 12, colno: 9 });
  c.events.error({ error: { code: 'private', name: 'private' }, filename: '/canvas-private.js', lineno: 34 });
  c.events.unhandledrejection({ reason: { code: 'STORAGE_FAILURE', message: 'private' } });
  c.record('private', new Error('private'));
  assert.deepEqual([...store.keys()], [key]);
  assert.deepEqual(c.log.split('\n').map(line => line.slice(25)),
    ['runtime TypeError app:12:9', 'runtime script:34', 'promise STORAGE_FAILURE']);
  const next = client(store);
  next.record('ink.multiword', { text: 'good news', strokes: 'private' });
  assert.equal(next.log.split('\n').length, 4);
  next.record('canvas.draft', { name: 'AbortError', message: 'private', raw: 'private' });
  assert.match(next.log, /canvas\.draft AbortError$/);
  assert.doesNotMatch(next.log, /private|good|news|token/);
});

test('同类报错一分钟只写一次，轮换按完整行，保留最近 32 条且不超过 4 KiB', () => {
  const c = client();
  c.record('save');
  c.advance(59999);
  for (let i = 0; i < 1000; i++) c.record('save');
  assert.equal(c.writes, 1);
  c.advance(1);
  c.record('save');
  assert.equal(c.writes, 2);
  for (let i = 0; i < 40; i++) { c.advance(60000); c.record('sync'); }
  assert.equal(c.log.split('\n').length, 32);
  assert.doesNotMatch(c.log, /save/);
  for (let i = 1; i <= 40; i++) {
    c.advance(60000);
    c.events.error({ error: { name: 'QuotaExceededError' }, filename: 'canvas-handwriting.js', lineno: i, colno: 1 });
  }
  assert.ok(Buffer.byteLength(c.log, 'utf16le') <= 4096);
  assert.ok(c.log.split('\n').every(line => line.startsWith('1970-01-01T')));
  assert.match(c.log, /canvas-handwriting:40:1$/);
});

test('存储写满、禁用或异常属性无法读取时，记录失败不抛出二次异常', () => {
  const c = client();
  c.env.localStorage.setItem = () => { throw Error('quota'); };
  c.record('save');
  assert.equal(c.log, undefined);
  Object.defineProperty(c.env, 'localStorage', { get() { throw Error('disabled'); } });
  c.events.unhandledrejection({ reason: new TypeError() });
  c.record('sync', { get code() { throw Error('invalid'); } });
});
