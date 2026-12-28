const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, '../web/canvas/canvas-notes.js'), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));
const note = (x, count) => ({
  element: { bounds: { minX: x, minY: 5, maxX: x + 80, maxY: 65 } },
  note: { w: 80, h: 60, ink: Array.from({ length: count }, (_, i) => ({ b: btoa(String(i)), ox: 0, oy: 0 })) },
});

function fixture() {
  const node = () => ({ addEventListener() {} });
  const draws = [], clips = [], batches = [];
  const pen = { save() {}, restore() {}, beginPath() {}, rect() {}, clip(rule) { clips.push(rule); },
    clearRect() {}, setTransform() {}, translate() {} };
  const canvas = { width: 300, height: 150, getContext: () => pen };
  const api = { polygonPath: p => p, paintStroke: (_, p) => draws.push(p) };
  vm.runInNewContext(script, { MemoKeepCanvas: api, document: { createElement: node }, TextEncoder, atob });
  const ctx = {
    width: 100, height: 70, dpr: 2, view: { x: 0, y: 0, z: 1 }, visible: [],
    root: { appendChild() {}, querySelector: s => s.endsWith('world') ? node() : canvas },
    readJson: () => ({}), drawDry() { throw Error('更新便利贴手写不应重画整个画布'); },
    ink: { async render(data) {
      batches.push(data.length);
      return data.map(bytes => ({ polygon: Buffer.from(bytes).toString() }));
    } },
  };
  const notes = api.mountNotes(ctx);
  return { ctx, notes, draws, clips, batches, size: () => [canvas.width, canvas.height] };
}

test('便利贴笔迹只在视口内分配像素，折叠、移出后释放，恢复时复用轮廓并保留遮挡', async () => {
  const { ctx, notes, draws, clips, batches, size } = fixture();
  const entry = note(110, 1);
  ctx.visible = [entry, note(115, 0)];
  notes.paintInk();
  assert.deepEqual(size(), [0, 0]);
  assert.deepEqual(batches, []);
  ctx.view.x = -20;
  notes.paintInk();
  await settle();
  assert.deepEqual(size(), [200, 140]);
  assert.deepEqual(draws, ['0']);
  assert.ok(clips.includes('evenodd'));
  entry.note.collapsed = true;
  notes.paintInk();
  assert.deepEqual(size(), [0, 0]);
  entry.note.collapsed = false;
  ctx.dpr = 3;
  notes.paintInk();
  assert.deepEqual(size(), [300, 210]);
  assert.deepEqual(draws, ['0', '0']);
  assert.deepEqual(batches, [1]);
  ctx.view.z = 2;
  notes.paintInk();
  assert.deepEqual(size(), [0, 0]);
});

test('透明文本框和识别词叠在便利贴上时不裁掉底下的笔画', async () => {
  const { ctx, notes, draws, clips } = fixture();
  const text = note(8, 0), word = note(12, 0);
  text.note.style = word.note.style = 'textbox';
  word.note.handwriting = { font: 'hand' };
  ctx.visible = [note(0, 1), text, word];
  notes.paintInk();
  await settle();
  assert.deepEqual(draws, ['0']);
  assert.ok(!clips.includes('evenodd'));
});

test('超过 4000 条在屏笔迹一次加载后稳定显示，清空时释放像素', async () => {
  const { ctx, notes, batches, draws, size } = fixture();
  ctx.visible = [note(0, 4001)];
  notes.paintInk();
  await settle();
  assert.equal(draws.length, 4001);
  notes.paintInk();
  assert.equal(draws.length, 8002);
  assert.deepEqual(batches, [4001]);
  ctx.visible = [];
  notes.paintInk();
  assert.deepEqual(size(), [0, 0]);
});

test('渲染失败不空转，下次刷新可重试，销毁后忽略迟到结果', async () => {
  const { ctx, notes, draws, size } = fixture();
  let calls = 0;
  const render = ctx.ink.render;
  ctx.ink.render = async data => {
    if (++calls === 1) throw Error('暂时不可用');
    return render(data);
  };
  ctx.visible = [note(0, 1)];
  notes.paintInk();
  await settle();
  assert.equal(calls, 1);
  assert.deepEqual(size(), [0, 0]);
  notes.paintInk();
  await settle();
  assert.deepEqual(draws, ['0']);
  ctx.visible = [note(0, 2)];
  notes.paintInk();
  notes.destroy();
  const before = draws.length;
  await settle();
  assert.equal(draws.length, before);
});

test('加载期间切到另一页，旧请求失败也能补画新页，手势中不叠加变换', async () => {
  const { ctx, notes, draws, batches } = fixture();
  const render = ctx.ink.render;
  let rejectOld;
  ctx.ink.render = () => new Promise((_, reject) => { rejectOld = reject; });
  ctx.visible = [note(0, 1), note(200, 2)];
  notes.paintInk();
  ctx.view.x = -200;
  ctx.ink.render = render;
  notes.paintInk();
  rejectOld(Error('旧请求失败'));
  await settle();
  assert.deepEqual(draws, ['0', '1']);
  ctx.visible = [note(200, 3)];
  notes.paintInk();
  ctx.root.classList = { contains: name => name === 'mkc-gesturing' };
  const before = draws.length;
  await settle();
  assert.equal(draws.length, before);
  ctx.root.classList = null;
  notes.paintInk();
  assert.deepEqual(draws.slice(before), ['0', '1', '2']);
  assert.deepEqual(batches, [2, 1]);
});
