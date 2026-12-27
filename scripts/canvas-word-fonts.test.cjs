const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, webcrypto } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../web/canvas/canvas-word-fonts.js'), 'utf8');
function fixture(records = new Map(), abortWrite = false) {
  const installed = [], opened = [];
  const db = {
    transaction(name, mode) {
      const tx = {
        objectStore: () => ({
          getAllKeys: () => ({ result: [...records.keys()] }),
          get: id => ({ result: records.get(id) }),
          put(value, id) { if (!abortWrite) records.set(id, value); return { result: id }; },
        }),
      };
      queueMicrotask(() => mode === 'readwrite' && abortWrite ? tx.onabort() : tx.oncomplete());
      return tx;
    },
  };
  const context = vm.createContext({
    ArrayBuffer, crypto: webcrypto, document: { fonts: { add: face => installed.push(face) } },
    FontFace: class {
      constructor(family, bytes) { this.family = family; this.bytes = bytes; }
      async load() { if (!new Uint8Array(this.bytes)[28]) throw new Error('invalid'); return this; }
    },
    indexedDB: { open(name) {
      opened.push(name);
      const req = { result: db };
      queueMicrotask(() => req.onsuccess());
      return req;
    } },
  });
  vm.runInContext(source, context);
  return { ...context, api: context.MemoKeepCanvas, installed, opened };
}
function sample(name, marker = 1) {
  const bytes = new Uint8Array(29);
  bytes.set(name.endsWith('.otf') ? [79, 84, 84, 79] : [0, 1, 0, 0]);
  bytes[5] = 1;
  bytes[28] = marker;
  return { name, size: bytes.length, arrayBuffer: async () => bytes.buffer };
}

test('预设无需打开本机字体库，未知编号和注入文本按手写体显示', () => {
  const { api, opened } = fixture();
  const hand = api.wordFont('hand');
  for (const id of ['unknown', 'constructor', '__proto__', '";background:url(abc)', 'local-' + 'f'.repeat(64)]) {
    assert.equal(api.wordFont(id), hand);
  }
  assert.notEqual(api.wordFont('sans'), api.wordFont('serif'));
  assert.match(api.wordFont('caveat'), /Caveat/);
  assert.deepEqual(opened, []);
});

test('TTF 与 OTF 按字节去重，文件名不参加 CSS，重开后单条损坏不影响其他字体', async () => {
  const records = new Map(), { api, installed } = fixture(records);
  const f = sample('自定义";background:url(a).TTF');
  const first = await api.importWordFont(f);
  const hash = createHash('sha256').update(new Uint8Array(await f.arrayBuffer())).digest('hex');
  assert.equal(first.id, 'local-' + hash);
  assert.doesNotMatch(api.wordFont(first.id), /background|url/);
  assert.deepEqual(await api.importWordFont(sample('重复.ttf')), first);
  const second = await api.importWordFont(sample('英文.otf'));
  assert.equal(installed.length, 2);
  assert.equal(records.size, 2);
  records.set(first.id, records.get(second.id));
  const reopened = fixture(records);
  await reopened.api.wordFontsReady;
  assert.equal(reopened.installed.length, 1);
  assert.equal(reopened.api.wordFont(first.id), reopened.api.wordFont('hand'));
  assert.equal(reopened.api.wordFont(second.id), api.wordFont(second.id));
  assert.equal(reopened.api.wordFonts().find(f => f.id === second.id).name, '英文');
});

test('拒绝非字体、伪造格式、过大文件和存储失败，不登记不可恢复的字体', async () => {
  const { api, installed } = fixture(new Map(), true);
  await assert.rejects(api.importWordFont(sample('bad.woff')), /ttf/);
  await assert.rejects(api.importWordFont({ name: 'bad.ttf', size: 33 * 1024 * 1024 }), /32 MB/);
  await assert.rejects(api.importWordFont({ name: 'bad.ttf', arrayBuffer: () => new ArrayBuffer(100) }), /有效/);
  await assert.rejects(api.importWordFont(sample('bad.ttf', 0)), /无法加载/);
  await assert.rejects(api.importWordFont(sample('ok.ttf')), /保存/);
  assert.equal(installed.length, 0);
  assert.ok(api.wordFonts().every(f => !f.id.startsWith('local-')));
});
