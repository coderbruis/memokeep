const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dir = path.join(__dirname, '../web/canvas');
const context = vm.createContext({ TextEncoder, TextDecoder, Uint8Array, btoa, atob });
for (const name of ['canvas-notes', 'canvas-mindmap-model']) {
  vm.runInContext(fs.readFileSync(path.join(dir, name + '.js'), 'utf8'), context);
}
const api = context.MemoKeepCanvas, model = api.mindMapModel;
const empty = () => ({ v: 1, layout: 'right', nodes: [] });
const reopen = map => model.read({ kind: 'mindmap', payload: model.payload(map) });
const ids = nodes => Array.from(nodes, n => n.id);
const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
function assertSeparate({ nodes }) {
  for (const [i, a] of nodes.entries()) {
    for (const b of nodes.slice(i + 1)) assert.ok(!overlaps(a, b), a.id + ' 与 ' + b.id + ' 重叠');
  }
}

test('脑图 JSON 支持非拓扑顺序、中文和多个根，拒读非法节点、断链和环', () => {
  const map = empty();
  const a = model.add(map, { id: 'a', title: '中文🌱', sub: '<&>' });
  const b = model.add(map, { id: 'b', parent: 'a' });
  const c = model.add(map, { id: 'c' });
  map.nodes.reverse();
  assert.ok(model.payload(map) instanceof Uint8Array);
  assert.deepEqual(structuredClone(reopen(map)), structuredClone(map));
  assert.equal(model.read({ payload: Uint8Array.of(255) }), null);
  assert.equal(reopen({ ...map, layout: 'bad' }), null);
  assert.equal(reopen({ ...map, v: 2 }), null);
  for (const invalid of [
    { id: 'b' }, { id: '' }, { parent: 'missing' }, { parent: 'a' }, { parent: 'b' },
    { w: -1 }, { y: Infinity }, { color: 'url(abc)' }, { style: 'unknown' },
    { ink: [{ b: '!!!!', ox: 0, oy: 0 }] }, { ink: [{ b: 'AQID', ox: null, oy: 0 }] },
  ]) assert.equal(reopen({ ...map, nodes: [{ ...a, ...invalid }, b, c] }), null);
});

test('折叠只影响可见节点和包围盒，移动和删除包含全部后代', () => {
  const map = empty();
  assert.equal(model.bounds(map), null);
  const root = model.add(map, { id: 'root', x: -120, y: 41 });
  const a = model.add(map, { id: 'a', parent: 'root' });
  const b = model.add(map, { id: 'b', parent: 'a' });
  a.folded = true;
  assert.deepEqual(ids(model.visible(map)), ['root', 'a']);
  assert.deepEqual(ids(model.branch(map, 'a')), ['a', 'b']);
  assert.deepEqual({ ...model.bounds(map) }, { minX: root.x, minY: root.y, maxX: a.x + a.w, maxY: root.y + root.h });
  const before = structuredClone([a, b]);
  assert.ok(model.move(map, 'a', 123, -200));
  for (const [i, n] of [a, b].entries()) {
    assert.equal(n.x, before[i].x + 123);
    assert.equal(n.y, before[i].y - 200);
  }
  assert.equal(root.x, -120);
  assert.equal(model.move(map, 'a', NaN, 0), false);
  assert.equal(model.remove(map, 'missing'), false);
  assert.ok(model.remove(map, 'a'));
  assert.deepEqual(ids(map.nodes), ['root']);
});

test('添加时自动避让已有节点，挂接后展开父节点、继承颜色并保持整支相对位置', () => {
  const map = empty();
  const a = model.add(map, { id: 'a' });
  const b = model.add(map, { id: 'b', parent: 'a' });
  const c = model.add(map, { id: 'c', parent: 'a', color: model.colors[2] });
  const d = model.add(map, { id: 'd', parent: 'b' });
  const e = model.add(map, { id: 'e', parent: 'c' });
  assertSeparate(map);
  assert.equal(model.add(map, { id: 'a' }), null);
  assert.equal(model.add(map, { id: 'f', parent: 'missing' }), null);
  assert.equal(model.reparent(map, 'a', 'd'), false);
  assert.equal(model.reparent(map, 'b', 'b'), false);
  assert.equal(model.reparent(map, 'b', 'missing'), false);
  assert.equal(a.parent, null);
  assert.equal(b.parent, 'a');
  const offset = [d.x - b.x, d.y - b.y];
  model.move(map, 'b', c.x - b.x, c.y - b.y);
  c.folded = true;
  assert.ok(model.reparent(map, 'b', 'c'));
  assert.equal(c.folded, false);
  assert.equal(b.color, c.color);
  assert.equal(b.parent, 'c');
  assert.equal(e.parent, 'c');
  assert.deepEqual([d.x - b.x, d.y - b.y], offset);
  assertSeparate(map);
  assert.ok(model.reparent(map, 'b', null));
  assert.equal(b.parent, null);
  assert.equal(d.parent, 'b');
  b.folded = true;
  model.add(map, { id: 'f', parent: 'b' });
  assert.equal(b.folded, false);
});

test('两种排版均按实际节点尺寸避让，同一侧各层方向一致，重排稳定', () => {
  const map = empty();
  for (let i = 0; i < 80; i++) {
    const parent = i < 2 ? null : 'n' + (Math.floor(i / 3) - (i === 2 ? 0 : 1));
    model.add(map, { id: 'n' + i, parent, x: -25, y: 50, w: 100 + i * 2, h: 60 + i % 5 * 45 });
  }
  map.nodes[4].folded = true;
  for (const layout of ['both', 'right']) {
    map.layout = layout;
    model.tidy(map);
    assertSeparate(map);
    for (const root of map.nodes.slice(0, 2)) {
      const children = map.nodes.filter(n => n.parent === root.id);
      children.forEach((n, i) => {
        const left = layout === 'both' && i % 2 === 1;
        for (const node of model.branch(map, n.id)) {
          const p = map.nodes.find(other => other.id === node.parent);
          assert.ok(left ? node.x + node.w < p.x : node.x > p.x + p.w);
        }
      });
    }
    const once = model.payload(map);
    model.tidy(map);
    assert.deepEqual(model.payload(map), once);
  }
});

test('深层分支的读取、排版与移动不依赖递归栈', () => {
  const map = empty(), root = model.add(map, { id: 'n0' });
  for (let i = 1; i < 12000; i++) map.nodes.push({ ...root, id: 'n' + i, parent: 'n' + (i - 1) });
  const deep = reopen(map);
  model.tidy(deep);
  assert.equal(model.visible(deep).length, map.nodes.length);
  assert.ok(deep.nodes.at(-1).x > deep.nodes.at(-2).x);
  assert.ok(model.move(deep, root.id, -20, 53));
  assert.equal(deep.nodes.at(-1).y, 53);
});

test('文本尺寸跟随标题、副标题和实际量字高度，缩短后收回', () => {
  const n = model.add(empty(), { id: 'n' });
  const { w, h } = n;
  api.mindMapTextHeight = n => n.sub ? 123 : 40;
  try {
    model.setText(n, '标题'.repeat(30), '副标题');
    assert.ok(n.w > w);
    assert.equal(n.h, 123);
    assert.equal(n.sub, '副标题');
    model.setText(n, '标题', '');
    assert.equal(n.w, w);
    assert.equal(n.h, h);
  } finally { delete api.mindMapTextHeight; }
});

test('套索转换保留每笔 WASM 字节和坐标，标题增减、吸附、移动及保存重开均不重写笔迹', async () => {
  const wasm = await import(path.join(dir, '../vendor/memokeep-ink/memokeep_ink_wasm.js'));
  wasm.initSync({ module: fs.readFileSync(path.join(dir, '../vendor/memokeep-ink/memokeep_ink_wasm_bg.wasm')) });
  const { createInkCore } = await import(path.join(dir, 'ink-core.js'));
  const run = createInkCore(wasm);
  const strokes = [0, 120].map(x => {
    const style = { tool: 0, width: 2, flags: 15, color: 0x22334488 };
    const points = new Float64Array([x, 12, .3, .1, .2, 0, x + 70, 60, .7, .2, .3, 25]);
    const { bytes, bounds: [minX, minY, maxX, maxY] } = run({ op: 'commit', style, points }).result.strokes[0];
    return { kind: 'stroke', payload: bytes, bounds: { minX, minY, maxX, maxY } };
  });
  const map = empty();
  assert.equal(model.fromStrokes(map, 'ink', []), null);
  assert.equal(model.fromStrokes(map, 'ink', [...strokes, { kind: 'note' }]), null);
  assert.equal(model.fromStrokes(map, 'ink', [...strokes, { ...strokes[0], payload: new Uint8Array() }]), null);
  assert.equal(map.nodes.length, 0);
  const n = model.fromStrokes(map, 'ink', strokes);
  const { x, y, h } = n;
  assert.ok(n.loose);
  assert.equal(n.title, '');
  assert.ok(x <= strokes[0].bounds.minX - 14 && x + n.w >= strokes[1].bounds.maxX + 14);
  model.setText(n, '标题');
  assert.equal(n.h, h + 28);
  assert.equal(n.y, y - 28);
  model.setText(n, '改名');
  model.setText(n, '');
  assert.equal(n.h, h);
  assert.equal(n.y, y);
  const root = model.add(map, { id: 'root', x, y });
  model.tidy(map);
  assertSeparate(map);
  assert.equal(n.parent, null);
  assert.equal(root.y, y);
  model.move(map, 'ink', root.x - n.x, root.y - n.y);
  assert.ok(model.reparent(map, 'ink', 'root'));
  assert.ok(!n.loose);
  assertSeparate(map);
  model.tidy(map);
  const saved = reopen(map).nodes.find(item => item.id === n.id);
  assert.equal(saved.parent, root.id);
  assert.equal(saved.ink.length, 2);
  saved.ink.forEach(({ b, ox, oy }, i) => {
    assert.deepEqual([ox, oy], [x, y]);
    assert.deepEqual(api.noteInkBytes(b), strokes[i].payload);
  });
});
