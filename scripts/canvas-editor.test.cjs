const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dir = path.join(__dirname, '../web/canvas');
function load(...files) {
  const context = vm.createContext({ Uint8Array, Math, Number, Date });
  for (const f of files) vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), context);
  return context.MemoKeepCanvas;
}
const box = (minX, minY, maxX, maxY) => ({ minX, minY, maxX, maxY });
const plain = v => JSON.parse(JSON.stringify(v));
const el = (elementId, bounds, z = 'a', kind = 'stroke') => ({ elementId, kind, z, bounds, payload: new Uint8Array([1]), version: '1@t' });

test('内存画布存储：视口查询、层级排序、批量原子、墓碑', async () => {
  const NS = load('tools.js', 'memory-store.js');
  const store = NS.createMemoryCanvasStore();
  await store.createCanvas('c', '画布', 1);
  await assert.rejects(store.createCanvas('c', '重复'), /已存在/);
  assert.deepEqual(plain(await store.applyOps('c', [
    { op: 'add', element: el('b', box(0, 0, 10, 10), 'b') },
    { op: 'add', element: el('a2', box(5, 5, 20, 20), 'a') },
    { op: 'add', element: el('a1', box(100, 100, 110, 110), 'a') },
    { op: 'add', element: el('b', box(0, 0, 1, 1), 'z') },
  ], 2)), { applied: 3, ignored: 1 });
  assert.deepEqual(plain((await store.queryViewport('c', box(0, 0, 50, 50))).map(e => e.elementId)), ['a2', 'b'], '按 z 从下到上');
  assert.deepEqual(plain((await store.queryViewport('c', box(-100, -100, 500, 500))).map(e => e.elementId)), ['a1', 'a2', 'b'], '同 z 按 ID');

  // 一批里有非法操作：整批不生效。
  await assert.rejects(store.applyOps('c', [{ op: 'delete', elementId: 'b' }, { op: 'add', element: el('x', box(1, 1, 0, 0)) }]), /无效/);
  await assert.rejects(store.applyOps('c', [{ op: 'update', element: el('b', box(0, 0, 1, 1)) }]), /不可修改/);
  // 错误带错误码，编辑器据此区分「存储明确拒绝」和「暂时失败、稍后重试」。
  await assert.rejects(store.applyOps('c', [{ op: 'nope' }]), error => error.code === 'INVALID_DATA');
  await assert.rejects(store.queryViewport('missing', box(0, 0, 1, 1)), error => error.code === 'NOT_FOUND');
  assert.equal((await store.queryViewport('c', box(0, 0, 50, 50))).length, 2);

  // 删除后迟到的新增不会复活。
  await store.applyOps('c', [{ op: 'delete', elementId: 'b', version: '2@t' }]);
  assert.deepEqual(plain(await store.applyOps('c', [{ op: 'add', element: el('b', box(0, 0, 10, 10)) }])), { applied: 0, ignored: 1 });
  // 先收到删除、后收到新增（另一台设备）：同样不复活。
  await store.applyOps('c', [{ op: 'delete', elementId: 'late', version: '3@t' }]);
  assert.deepEqual(plain(await store.applyOps('c', [{ op: 'add', element: el('late', box(0, 0, 1, 1)) }])), { applied: 0, ignored: 1 });

  // 非笔画元素可更新，同版本忽略。
  await store.applyOps('c', [{ op: 'add', element: el('t', box(0, 0, 1, 1), 'a', 'text') }]);
  assert.deepEqual(plain(await store.applyOps('c', [{ op: 'update', element: { ...el('t', box(0, 0, 2, 2), 'a', 'text'), version: '9@t' } }])), { applied: 1, ignored: 0 });
  assert.deepEqual(plain(await store.applyOps('c', [{ op: 'update', element: { ...el('t', box(0, 0, 3, 3), 'a', 'text'), version: '9@t' } }])), { applied: 0, ignored: 1 });

  assert.equal((await store.listCanvases())[0].title, '画布');
  await store.deleteCanvas('c');
  assert.equal((await store.listCanvases()).length, 0);
  await assert.rejects(store.queryViewport('c', box(0, 0, 1, 1)), /不存在/);
});

test('笔型设置换算成笔画属性', () => {
  const NS = load('tools.js');
  assert.equal(NS.PEN_TYPES.length, 8);
  assert.equal(new Set(NS.PEN_TYPES.map(t => t.tool)).size, 8, '每种笔对应不同的工具编号');
  assert.ok(!NS.PEN_TYPES.some(t => t.tool === NS.TOOL.HIGHLIGHTER), '荧光笔单独一个按钮');

  const pen = NS.PEN_TYPES.find(t => t.key === 'calligraphy');
  const s = NS.penStyle(pen, pen.def, 0x2f6bdeff, { tilt: true, azimuth: false });
  assert.equal(s.style.flags, NS.FLAG.TILT | NS.FLAG.NIB);
  assert.equal(s.style.nibFlatness, 0.85);
  assert.ok(Math.abs(s.style.nibAngle - 40 * Math.PI / 180) < 1e-12);
  assert.equal(s.gain, 0.6);

  const round = NS.penStyle(NS.PEN_TYPES[0], { ...NS.PEN_TYPES[0].def, flat: 0.01 }, 0x1b1f27ff);
  assert.equal(round.style.flags, 0, '扁平度很小时按圆头处理，不写扁笔尖');
  const fine = NS.PEN_TYPES.find(t => t.fixed);
  assert.equal(NS.penStyle(fine, { ...fine.def, sens: 0.9 }, 0).gain, 0, '针管笔粗细固定');
  assert.equal(NS.rgba(0xf2c94c73), 'rgba(242,201,76,0.451)');
});
