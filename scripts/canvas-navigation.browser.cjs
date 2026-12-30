const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('远页首帧、预取清理和定位动画中的落笔与防误触', async () => {
  const C = window.MemoKeepCanvas, ink = C.canvasInk(), store = C.createMemoryCanvasStore();
  const root = document.querySelector('#board'), get = s => root.querySelector(s);
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const frame = () => new Promise(requestAnimationFrame);
  const until = async (ready, message) => {
    const deadline = performance.now() + 2500;
    while (!ready()) { check(performance.now() < deadline, message); await frame(); }
  };
  const far = 6 * C.PAGE_W;
  const layout = { pages: Array.from({ length: 7 }, (_, i) => [i, 0]), anchors: [
    { id: 'near', wx: 590, wy: 410, z: 1 }, { id: 'far', wx: far + 590, wy: 410, z: 1 },
  ] };
  await store.createCanvas('nav', '导航');
  // 首尾各放一笔，近页还有一个文本框，预取时应卸载它而无需重画干墨。
  const elements = [{ elementId: 'label', kind: C.NOTE_KIND, z: '1', version: '1@test',
    bounds: { minX: 100, minY: 70, maxX: 270, maxY: 180 },
    payload: new TextEncoder().encode(JSON.stringify({ v: 1, style: 'textbox', text: '近页', w: 170, h: 110 })) }];
  for (const x of [160, 160 + far]) {
    const [s] = await ink.commit({ tool: 0, color: 0x101010ff, width: 3, flags: 4 },
      new Float64Array([x, 250, .5, 0, 0, 0, x + 50, 250, .5, 0, 0, 20]), 1, .14);
    const [minX, minY, maxX, maxY] = s.bounds;
    elements.push({ elementId: 'stroke' + x, kind: 'stroke', z: '1', version: '1@test',
      bounds: { minX, minY, maxX, maxY }, payload: s.bytes });
  }
  await store.saveBatch('nav', { layout, ops: elements.map(element => ({ op: 'add', element })) });
  let seen;
  const ed = C.mountCanvasEditor(root, { canvasId: 'nav', store, ink, layout, onStats: s => { seen = s.strokes; } });
  const wet = get('.mkc-wet'), dry = get('.mkc-dry'), ctx = dry.getContext('2d');
  const anchor = id => get('.mkc-anchor-btn[data-anchor-id=' + id + ']').click();
  const moving = () => root.classList.contains('mkc-gesturing');
  const atFar = () => seen === 1 && !get('.mkc-note') && !moving();
  const pointer = (type, x, palm = false) => wet.dispatchEvent(new PointerEvent('pointer' + type, {
    pointerType: palm ? 'touch' : 'pen', pointerId: palm ? 2 : 1, clientX: x, clientY: 290,
    width: palm ? 105 : 1, height: palm ? 105 : 1, pressure: .5, bubbles: true, cancelable: true,
  }));
  try {
    await until(() => seen === 2 && get('.mkc-note') && get('.mkc-ovl').width === 2048, '初始画面未就绪');
    const draws = [], clear = ctx.clearRect, fill = ctx.fill;
    ctx.clearRect = function (...args) { draws.push(0); return clear.apply(this, args); };
    ctx.fill = function (...args) {
      if (args[0] instanceof Path2D && draws.length) draws[draws.length - 1]++;
      return fill.apply(this, args);
    };
    get('[data-act=outline]').click();
    get('[data-outline-tile="6,0"]').click();
    await frame();
    check(draws[0] === 1, '大纲跳转首帧缺少远页笔迹');
    await until(atFar, '远页预取后仍残留近页文字');
    await frame();
    check(draws.length === 1, '淘汰屏外文字时重复清屏');
    get('[data-outline-action=close]').click();
    anchor('near');
    await until(() => seen === 2 && get('.mkc-note') && !moving(), '定位点未返回近页');
    draws.length = 0;
    anchor('near');
    await frame(); await frame();
    check(!moving() && !draws.length, '重复点击同一视角不应重播定位动画');
    wet.dispatchEvent(new WheelEvent('wheel', { deltaX: far, cancelable: true }));
    await until(atFar, '滚轮跨页没有就绪');
    await frame();
    check(draws.length === 1 && draws[0] === 1, '跨页松手与预取重复绘制');
    draws.length = 0;
    anchor('near');
    await until(() => moving() && dry.style.transform && new DOMMatrix(dry.style.transform).e > 0, '定位动画没有合成位移');
    pointer('down', 565, true); pointer('up', 565, true);
    check(moving(), '掌根误触中止了定位动画');
    const expectedX = 350 + far - new DOMMatrix(dry.style.transform).e;
    pointer('down', 350);
    check(!moving() && !dry.style.transform, '落笔未同步结束动画');
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }));
    await frame(); pointer('move', 353);
    await frame(); pointer('up', 355);
    check(!moving() && draws.length === 1, '定位期间重复绘制，或书写期间快捷键重启了动画');
    check((await ed.flush()).success, '书写未保存');
    const rows = await store.queryViewport('nav', { minX: 0, minY: 0, maxX: far + C.PAGE_W, maxY: C.PAGE_H });
    const added = rows.filter(e => !elements.some(old => old.elementId === e.elementId));
    check(added.length === 1 && added[0].kind === 'stroke', '误吞笔迹或手掌额外落笔');
    const [xy] = await ink.recognitionStrokes([added[0].payload], 10000);
    check(Math.abs(xy[0] - expectedX) < .1 && Math.abs(xy.at(-2) - xy[0] - 5) < .1,
      '定位动画改变了保存的首点或拉长了笔迹');
  } finally { ed.destroy(); }
});
