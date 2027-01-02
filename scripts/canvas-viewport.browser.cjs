const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('视口按世界坐标恢复，只有手动操作发出变化，关闭后旧接口失效', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore();
  const root = document.querySelector('#board'), board = C.createCanvasBoard(root, { store });
  const check = (ok, message) => { if (!ok) throw Error(message); };
  await store.createCanvas('sample', '画布');
  await board.openById('sample');
  const stage = root.querySelector('.mk-canvas-stage'), viewport = C.canvasViewport(stage);
  check(viewport.canvasId === 'sample', '画布 ID 不符');
  let changes = 0;
  viewport.addEventListener('change', () => changes++);
  const pos = { wx: 150, wy: 320, z: 2, w: 400, h: 380 };
  check(viewport.restore(pos), '有效位置未恢复');
  const { wx, wy, w, h } = viewport.read();
  check(Math.abs(wx - 150) < 1e-5 && Math.abs(wy - 320) < 1e-5 && w >= 399.99 && h >= 379.99, '世界中心或缩放错误');
  check(!viewport.restore({ ...pos, wx: -9400 }) && !viewport.restore({ ...pos, z: Infinity }), '无效页面或缩放');
  check(viewport.restore({ ...pos, wx: 820, page: null }), '宽屏中心落在纸外但仍可见纸张');
  check(!viewport.restore({ ...pos, wx: 820, page: [1, 0] }), '不可跳到已删除的拼页');
  check(!changes, '恢复位置触发了手势事件');
  root.querySelector('[data-act=zoom-in]').click();
  check(changes === 1, '手动缩放后没有通知');
  await board.close();
  check(!C.canvasViewport(stage) && !viewport.read() && !viewport.restore(pos), '关闭后旧视口仍可访问');
}, { width: 928, height: 768 });

canvasBrowserTest('双指缩到 20% 只复用一次整板墨层，负坐标笔迹和分批挂载的文字可定位', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore(), ink = C.canvasInk();
  const root = document.querySelector('#board'), get = s => root.querySelector(s);
  const frame = () => new Promise(requestAnimationFrame);
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const canvasId = 'zoom-all', layout = { pages: [[-1, 0], [0, 0]] }, paper = { ...C.DEFAULT_PAPER, kind: 'lines' };
  const [stroke] = await ink.commit({ tool: 0, color: 0xdd2200ff, width: 24, flags: 4 },
    new Float64Array([-620, 880, .8, 0, 0, 0, -620, 960, .8, 0, 0, 100]), 1, .14);
  const [minX, minY, maxX, maxY] = stroke.bounds;
  const source = { elementId: 'ink', kind: 'stroke', z: '0', version: '1', payload: stroke.bytes, bounds: { minX, minY, maxX, maxY } };
  const rows = Array.from({ length: 512 }, (_, i) => {
    const word = C.makeWordEntry([source], { x: -748 + i % 16 * 17, y: 40 + Math.floor(i / 16) * 25, w: 15, h: 20 },
      { text: '8', font: 'serif', color: 0x111111ff });
    return { ...word.element, elementId: 'w' + i, z: String(i + 1).padStart(4, '0'), version: '1' };
  });
  await store.createCanvas(canvasId, '跨页缩小', paper);
  await store.saveBatch(canvasId, { layout, ops: [source, ...rows].map(element => ({ op: 'add', element })) });
  const editor = C.mountCanvasEditor(root, { store, ink, canvasId, layout, paper });
  const viewport = C.canvasViewport(root), wet = get('.mkc-wet'), overview = get('.mkc-ovl');
  const ctx = get('.mkc-dry').getContext('2d'), drawImage = ctx.drawImage, fillText = ctx.fillText;
  const pair = (type, distance) => [-1, 1].forEach(side => wet.dispatchEvent(new PointerEvent('pointer' + type, {
    pointerId: 4 + side, pointerType: 'touch', clientX: 464 + side * distance / 2, clientY: 384,
    width: 6, height: 6, bubbles: true, buttons: type === 'up' ? 0 : 1,
  })));
  try {
    for (let i = 0; i < 180 && overview.width !== 1536; i++) await frame();
    check(overview.width === 1536, '整板预览未就绪');
    let copies = 0, words = 0, changes = 0;
    ctx.drawImage = function (...args) { if (args[0] === overview) copies++; return drawImage.apply(this, args); };
    ctx.fillText = function (...args) { words++; return fillText.apply(this, args); };
    viewport.addEventListener('change', () => changes++);
    pair('down', 800); pair('move', 120); await frame();
    const transform = get('.mkc-words-world').style.transform;
    const hit = new DOMMatrix(transform), notes = new DOMMatrix(get('.mkc-notes-world').style.transform);
    check(transform.startsWith('translate(') && hit.a === notes.a && hit.e === notes.e && hit.f === notes.f,
      '透明点击区应以二维变换跟随纸面 ' + transform);
    pair('up', 120);
    const { z, wx, wy } = viewport.read();
    check(z === .2 && copies === 1 && words === 0, '缩小后重复回放字迹 ' + JSON.stringify({ z, copies, words }));
    const x = v => 464 + (v - wx) * z, y = v => 384 + (v - wy) * z;
    const [r, g] = ctx.getImageData(2 * x(-620), 2 * y(920), 1, 1).data;
    check(r > 150 && g < 100, '负坐标笔迹缺失或偏移');
    const buttons = () => root.querySelectorAll('.mkc-note-word').length;
    check(buttons() < rows.length, '一次性布局了整板按钮');
    get('[data-act=zoom-out]').click();
    wet.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, ctrlKey: true, bubbles: true }));
    check(!root.classList.contains('mkc-gesturing'), '到达下限后又开启了手势');
    // 直接点选尚未轮到的末字，不等所有透明按钮挂载完。
    get('[data-tool=lasso]').click();
    const element = rows.at(-1), b = C.wordBounds({ element, note: C.readNote(element) });
    check(!get('[data-id=w511]'), '末字已提前挂载');
    for (const type of ['down', 'up']) wet.dispatchEvent(new PointerEvent('pointer' + type, {
      pointerId: 8, pointerType: 'pen', bubbles: true, buttons: type === 'down' ? 1 : 0,
      clientX: x((b.minX + b.maxX) / 2), clientY: y((b.minY + b.maxY) / 2),
    }));
    await frame();
    check(get('.mkc-word-pop.on')?.dataset.id === 'w511', '分批布局期间未能点选末字');
    for (let i = 0; i < 20 && buttons() < rows.length; i++) await frame();
    check(changes === 1 && copies === 1 && buttons() === rows.length, '下限重复重绘或文字未挂载');
    const box = get('[data-id=w511]').getBoundingClientRect();
    check(Math.abs(box.left - x(rows.at(-1).bounds.minX)) < 1, '点击区偏离墨迹');
    get('[data-act=zoom-in]').click();
    await frame();
    check(viewport.read().z > .2, '到达下限后无法再放大');
  } finally { editor.destroy(); }
}, { width: 928, height: 768 });

canvasBrowserTest('连续缩放复用预览，松手恢复高清可被下一轮接管，立即落笔不丢失', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore(), ink = C.canvasInk();
  const root = document.querySelector('#board'), get = s => root.querySelector(s);
  const frame = () => new Promise(requestAnimationFrame);
  const check = (ok, why) => { if (!ok) throw Error(why); };
  const canvasId = 'zoom-reverse', paper = { ...C.DEFAULT_PAPER, kind: 'lines' };
  const [stroke] = await ink.commit({ tool: 0, color: 0xdd2200ff, width: 12, flags: 4 },
    new Float64Array([380, 360, .8, 0, 0, 0, 380, 420, .8, 0, 0, 100]), 1, .14);
  const [minX, minY, maxX, maxY] = stroke.bounds;
  const source = { elementId: 'ink', kind: 'stroke', z: '0', version: '1', payload: stroke.bytes, bounds: { minX, minY, maxX, maxY } };
  const words = Array.from({ length: 240 }, (_, i) => {
    const word = C.makeWordEntry([source], { x: 20 + i % 20 * 30, y: 40 + Math.floor(i / 20) * 22, w: 16, h: 19 },
      { text: '文', font: 'serif', color: 0x111111ff });
    return { ...word.element, elementId: 'w' + i, z: String(i + 1).padStart(4, '0'), version: '1' };
  });
  await store.createCanvas(canvasId, '折返', paper);
  await store.saveBatch(canvasId, { ops: [source, ...words].map(element => ({ op: 'add', element })) });
  const editor = C.mountCanvasEditor(root, { store, canvasId, ink, paper });
  const viewport = C.canvasViewport(root), wet = get('.mkc-wet'), dry = get('.mkc-dry'), ctx = dry.getContext('2d');
  function send(type, id, x, time) {
    const e = new PointerEvent('pointer' + type, { pointerId: id, pointerType: id === 3 ? 'pen' : 'touch',
      clientX: x, clientY: 384, pressure: .6, buttons: type === 'up' ? 0 : 1, width: 6, height: 6, bubbles: true });
    Object.defineProperty(e, 'timeStamp', { value: time });
    wet.dispatchEvent(e);
  }
  function pair(type, distance, time) {
    send(type, 1, 380 - distance / 2, time);
    send(type, 2, 380 + distance / 2, time);
  }
  try {
    for (let i = 0; i < 180 && !get('[data-id=w239]'); i++) await frame();
    check(get('[data-id=w239]'), '初始文字未就绪');
    await document.fonts.ready;
    await new Promise(resolve => setTimeout(resolve, 150));
    const clear = ctx.clearRect, copy = ctx.drawImage;
    let clears = 0, copies = 0;
    ctx.clearRect = function (...args) { clears++; return clear.apply(this, args); };
    ctx.drawImage = function (...args) { copies++; return copy.apply(this, args); };
    const observer = new MutationObserver(() => {});
    observer.observe(get('.mkc-words-world'), { childList: true });
    pair('down', 400, 0);
    pair('move', 416, 16); await frame();
    pair('move', 584, 49); await frame();
    check(viewport.read().z > 1.04 && viewport.read().z < 1.46, '长帧跳过中间倍率');
    pair('move', 208, 65); await frame();
    check(viewport.read().z === .52, '折返仍在追赶旧倍率');
    await new Promise(resolve => setTimeout(resolve, 120));
    check(!clears && !observer.takeRecords().length, '停顿重复重绘或挂载点击区');
    observer.disconnect();
    pair('up', 208, 190);
    check(!clears && dry.style.transform, '松手同步清掉了预览');
    pair('down', 208, 200); pair('move', 600, 216); await frame();
    check(!copies && Math.abs(new DOMMatrix(dry.style.transform).a - 1.5) < .001, '旧帧覆盖了新手势');
    pair('up', 600, 232);
    for (let i = 0; i < 30 && dry.style.transform; i++) await frame();
    check(copies === 1 && !dry.style.transform, '高清画面未一次替换成功');
    const [r, g] = ctx.getImageData(760, 768, 1, 1).data;
    check(r > 150 && g < 100, '原笔在高清替换后丢失或移位');
    pair('down', 600, 300); pair('move', 360, 316); await frame(); pair('up', 360, 332);
    send('down', 3, 470, 340); send('move', 3, 488, 356); send('up', 3, 506, 372);
    check((await editor.flush()).success, '松手后首笔写入失败');
    const rows = await store.queryViewport(canvasId, { minX: 0, minY: 0, maxX: 768, maxY: 1024 });
    const added = rows.filter(e => e.kind === 'stroke' && e.elementId !== 'ink');
    check(added.length === 1, '松手后漏笔或误写');
    const [xy] = await ink.recognitionStrokes([added[0].payload], 10000);
    check(Math.abs(xy[0] - 480) < .1 && Math.abs(xy.at(-2) - 520) < .1, '首笔使用了旧倍率');
  } finally { editor.destroy(); }
}, { width: 760, height: 768 });
