const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('草稿连接失效后连续抬笔，共用新连接，重开只恢复一次', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore();
  const info = { canvasId: 'resume', title: '草稿' }, warnings = [], connections = new Set();
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const transaction = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function (...args) {
    if (this.name === 'memokeep-canvas-recovery') connections.add(this);
    return transaction.apply(this, args);
  };
  store.meta = async () => ({ deviceId: 'test', workspaceId: 'work' });
  await store.createCanvas(info.canvasId, info.title);
  let recovered = 0;
  const open = () => C.prepareCanvasStore(store, info, () => { recovered++; return 'recover'; },
    { warn: message => warnings.push(message) });
  const first = await open();
  // 主动关闭不派发 close，覆盖下一笔早于关闭通知的情况。
  const [old] = connections;
  old.close();
  const strokes = C.PEN_TYPES.slice(0, 2).map((type, i) => ({
    ...C.penStyle(type, type.def, C.COLORS[0]), elementId: crypto.randomUUID(), z: String(i),
    version: '1@test', tolerance: 0.5, raw: [100, 100, .5, 0, 0, 0, 140, 110 + i * 20, .5, 0, 0, 40],
  }));
  await Promise.all(strokes.map(s => first.stageStroke(s)));
  first.release();
  check(!warnings.length, warnings.join());
  check(connections.size === 2, '并发重试未共用新连接');
  old.dispatchEvent(new Event('close'));
  (await open()).release();
  (await open()).release();
  const rows = await store.queryViewport(info.canvasId, { minX: 0, minY: 0, maxX: 500, maxY: 500 });
  check(recovered === 1 && rows.length === 2 && strokes.every(s => rows.some(r => r.elementId === s.elementId)),
    '重开后丢笔或重复恢复');
  check(connections.size === 2 && !warnings.length, '旧连接迟到的关闭通知影响了新连接');
});

canvasBrowserTest('原始笔迹事务中断，自动重试同一条草稿，继续书写不重复落笔', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore(), root = document.querySelector('#board');
  const info = { canvasId: 'abort', title: '手写' }, warnings = [], keys = [];
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (value, key) {
    const request = put.call(this, value, key);
    if (this.name === 'pending' && key[3] === 'stroke') {
      keys.push(JSON.stringify(key));
      if (keys.length === 1) this.transaction.abort();
    }
    return request;
  };
  store.meta = async () => ({ deviceId: 'test', workspaceId: 'work' });
  await store.createCanvas(info.canvasId, info.title);
  const open = () => C.prepareCanvasStore(store, info, () => { throw Error('保存成功后不应残留草稿'); },
    { warn: message => warnings.push(message) });
  const guarded = await open();
  const editor = C.mountCanvasEditor(root, { store: guarded, ink: C.canvasInk(), canvasId: info.canvasId });
  try {
    root.querySelector('[data-slot=calligraphy]').click();
    for (const y of [310, 360]) {
      for (const [type, x] of [['down', 310], ['move', 370], ['up', 430]]) {
        root.querySelector('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type, {
          pointerId: 1, pointerType: 'pen', clientX: x, clientY: y, pressure: .5, buttons: type === 'up' ? 0 : 1, bubbles: true,
        }));
      }
    }
    if (!(await editor.flush()).success) throw Error('笔迹未保存');
    if (warnings.length) throw Error(warnings.join());
    if (keys.length !== 3 || keys[0] !== keys[2] || keys[0] === keys[1]) throw Error('没有按原键重试');
  } finally { editor.destroy(); guarded.release(); }
  (await open()).release();
  const rows = await store.queryViewport(info.canvasId, { minX: 0, minY: 0, maxX: 1000, maxY: 800 });
  if (rows.length !== 2 || warnings.length) throw Error('继续书写后笔数异常或草稿未清理');
});

canvasBrowserTest('连续断连只重试一次，配额用尽不重试，草稿与正本均失败时不允许离开', async () => {
  const C = window.MemoKeepCanvas, attempts = [], warnings = [], errors = [];
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (value, key) {
    if (this.name !== 'pending') return put.call(this, value, key);
    attempts.push(key[3]);
    throw new DOMException('test', key[3] === 'stroke' ? 'UnknownError' : 'QuotaExceededError');
  };
  let offline = true, writes = 0;
  const store = {
    meta: async () => ({ deviceId: 'test', workspaceId: 'work' }),
    async saveBatch(id, batch) {
      if (offline) throw Error('offline');
      writes += batch.ops.length;
    },
  };
  const guarded = await C.prepareCanvasStore(store, { canvasId: 'quota' }, () => 'cancel',
    { warn: message => warnings.push(message) });
  const queue = C.createCanvasPersistence({
    store: guarded, canvasId: 'quota', stats: {}, active: () => false, flushNotes() {},
    report() {}, onError: error => errors.push(error.message), onBlocked() {},
  });
  try {
    const input = { elementId: 'pen' };
    await queue.enqueueStroke(input, data => data, element => queue.write([{ op: 'add', element }]));
    if (attempts.join() !== 'stroke,stroke,batch' || warnings.length !== 1) throw Error('草稿重试次数或提示异常');
    if (errors.join() !== 'offline' || !queue.unsavedCount || await queue.canLeaveDraft()) throw Error('误报保存成功');
    offline = false;
    if (!(await queue.flush()).success || writes !== 1 || queue.unsavedCount) throw Error('资料库恢复后补写异常');
  } finally { queue.dispose(); guarded.release(); }
});
