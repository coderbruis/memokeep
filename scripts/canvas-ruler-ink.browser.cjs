const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('钢笔和荧光笔分别沿尺子两边落墨，保留原笔型、图层与撤销，普通书写仍可美化', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk(), canvasId = 'ruler';
  const get = s => root.querySelector(s), check = (ok, message) => { if (!ok) throw Error(message); };
  await store.createCanvas(canvasId, '沿尺作图');
  localStorage.setItem('memokeep.canvas.activeLayer.' + canvasId, JSON.stringify('fix'));
  localStorage.setItem('memokeep.canvas.pens', JSON.stringify({ natural: { auto: true, autoShape: true } }));
  const recognize = C.recognizeAutoShape, restyle = ink.restyle;
  let shapes = 0, styles = 0;
  C.recognizeAutoShape = (...args) => { shapes++; return recognize(...args); };
  ink.restyle = (...args) => { styles++; return restyle(...args); };
  const editor = C.mountCanvasEditor(root, { store, ink, canvasId });
  const wet = get('.mkc-wet'), ruler = get('[data-act=ruler]');
  async function saved(count) {
    check((await editor.flush()).success, '笔迹未保存');
    const rows = await store.queryViewport(canvasId, { minX: 0, minY: 0, maxX: C.PAGE_W, maxY: C.PAGE_H });
    const layers = C.createCanvasLayers();
    check(rows.length === count && rows.every(e => e.kind === 'stroke' && layers.idOf(e) === 'fix'),
      '笔迹数量或图层错误，应为订正层 ' + count + ' 笔');
    return rows.map(e => e.payload);
  }
  function send(type, x, y, kind) {
    const palm = kind === 'touch';
    const e = new PointerEvent('pointer' + type, { pointerId: palm ? 2 : 1, pointerType: kind,
      clientX: x, clientY: y, width: palm ? 110 : 1, height: palm ? 110 : 1, pressure: .5,
      buttons: type === 'up' ? 0 : 1, bubbles: true, cancelable: true });
    wet.dispatchEvent(e);
  }
  try {
    ruler.click();
    const { left, width, top, bottom } = get('.mkc-ruler').getBoundingClientRect();
    check(width > 180 && bottom > top, '直尺未展开');
    const start = Math.round(left + width / 2) - 80;
    function draw(y, drift, kind) {
      send('down', start, y, kind);
      if (kind === 'pen') send('down', start + 50, y, 'touch');
      send('move', start + 45, y + drift, kind);
      send('move', start + 100, y - 28, kind);
      send('up', start + 160, y + 12, kind);
      if (kind === 'pen') send('up', start + 50, y, 'touch');
    }
    // 轨迹中途穿过另一条尺边，直到抬笔都应以起笔时的边为准。
    draw(top - 3, bottom - top + 10, 'pen');
    get('[data-tool=highlighter]').click();
    draw(bottom + 3, top - bottom - 10, 'mouse');
    const lines = await saved(2);
    const [pen, marker] = await ink.render(lines);
    check(pen.tool === C.TOOL.PEN && marker.tool === C.TOOL.HIGHLIGHTER, '沿尺作图改变了笔型');
    const paths = await ink.recognitionStrokes(lines, 10000);
    for (const [i, edge] of [top, bottom].entries()) {
      const xy = paths[i];
      check(Math.abs(xy[0] - start) < 1 && Math.abs(xy.at(-2) - start - 160) < 1, '沿尺首尾被截断');
      check(xy.every((v, j) => j % 2 === 0 || Math.abs(v - edge) < .5), '已保存的笔迹偏离尺边');
    }
    check(!shapes && !styles, '沿尺直线又被图形规整或字迹美化处理');
    get('[data-act=undo]').click();
    check((await ink.render(await saved(1)))[0].tool === C.TOOL.PEN, '撤销应只移除荧光笔');
    get('[data-act=redo]').click();
    await saved(2);

    get('[data-tool=pen][data-type=fountain]').click();
    draw(top - 75, 75, 'pen');
    ruler.click();
    draw(top - 3, 40, 'pen');
    const free = await ink.recognitionStrokes((await saved(4)).slice(2), 10000);
    check(free.every(xy => xy.some((v, j) => j % 2 && Math.abs(v - xy[1]) > 20)), '远离尺边或收尺后仍被吸附');
    check(shapes && styles, '普通笔迹未恢复自动规整和美化');
  } finally {
    C.recognizeAutoShape = recognize;
    ink.restyle = restyle;
    editor.destroy();
  }
}, { width: 768, height: 768 });

canvasBrowserTest('吸附首点落入同层图片或纸外时保留原线，正常跨页仍能补页', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board'), store = C.createMemoryCanvasStore();
  const ink = C.canvasInk(), get = s => root.querySelector(s);
  await store.createCanvas('bounds', '尺边');
  const source = document.createElement('canvas');
  source.getContext('2d').fillRect(0, 0, source.width, source.height);
  const image = { elementId: 'img', kind: 'image', z: '2', version: '1@local',
    bounds: { minX: 160, minY: 335, maxX: 280, maxY: 455 },
    payload: new TextEncoder().encode(JSON.stringify({ src: source.toDataURL(), nw: 120, nh: 120 })) };
  await C.loadImage(C.readImage(image));
  await store.applyOps('bounds', [{ op: 'add', element: image }]);
  let loaded;
  const ready = new Promise(resolve => { loaded = resolve; });
  const editor = C.mountCanvasEditor(root, { store, ink, canvasId: 'bounds', onStats: stats => { if (stats.strokes === 1) loaded(); } });
  function drag(target, x, y, dx, dy) {
    for (let i = 0; i <= 10; i++) target.dispatchEvent(new PointerEvent(i === 0 ? 'pointerdown' : i === 10 ? 'pointerup' : 'pointermove', {
      pointerType: 'mouse', pointerId: 1, clientX: x + dx * i / 10, clientY: y + dy * i / 10,
      pressure: .5, buttons: i === 10 ? 0 : 1, bubbles: true, cancelable: true,
    }));
  }
  try {
    await ready;
    const wet = get('.mkc-wet');
    get('[data-act=ruler]').click();
    // 尺边 y=340 落在图片内，但笔在图外。
    drag(wet, 180, 332, 130, 0);
    get('[data-ruler-action=angle]').click();
    get('[data-angle="90"]').click();
    drag(get('.mkc-ruler-body'), 500, 265, 230, 0);
    // 纸张止于 x=768，尺边在 x=774。
    drag(wet, 764, 270, 0, 120);
    if (!(await editor.flush()).success || editor.exportLayout.pages.length !== 1) throw Error('尺边越界误加页');
    const rows = await store.queryViewport('bounds', { minX: 0, minY: 0, maxX: 1000, maxY: 1024 });
    const paths = await ink.recognitionStrokes(rows.filter(r => r.kind === 'stroke').map(r => r.payload), 10000);
    if (paths.length !== 2 || !paths.some(xy => xy[0] === 180 && xy[1] === 332 && xy.at(-2) === 310 && xy.at(-1) === 332) ||
        !paths.some(xy => xy[0] === 764 && xy[1] === 270 && xy.at(-2) === 764 && xy.at(-1) === 390)) throw Error('没有保留原始起止位置');
    get('[data-ruler-action=angle]').click();
    get('[data-angle="0"]').click();
    drag(wet, 680, 332, 130, 0);
    if (!(await editor.flush()).success || editor.exportLayout.pages.length !== 2) throw Error('正常沿尺跨页无法补页');
  } finally { editor.destroy(); }
}, { width: 1000, height: 768 });

canvasBrowserTest('轻点关闭角度菜单不落墨、不清重做，直接书写保留起点', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board'), store = C.createMemoryCanvasStore();
  const ink = C.canvasInk(), get = s => root.querySelector(s);
  await store.createCanvas('dismiss', '角度菜单');
  const editor = C.mountCanvasEditor(root, { store, ink, canvasId: 'dismiss' });
  function send(type, x, kind) {
    get('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type, { pointerType: kind, pointerId: 1,
      clientX: x, clientY: 540, pressure: .5, buttons: type === 'up' ? 0 : 1, bubbles: true, cancelable: true }));
  }
  async function saved(count) {
    if (!(await editor.flush()).success) throw Error('写入失败');
    const rows = await store.queryViewport('dismiss', { minX: 0, minY: 0, maxX: 768, maxY: 1024 });
    if (rows.length !== count) throw Error('期望 ' + count + ' 笔，实际 ' + rows.length);
    return rows.map(r => r.payload);
  }
  try {
    get('[data-act=ruler]').click();
    const angle = get('[data-ruler-action=angle]');
    send('down', 210, 'mouse'); send('up', 290, 'mouse');
    await saved(1);
    get('[data-act=undo]').click();
    await saved(0);
    for (const kind of ['mouse', 'touch', 'pen']) {
      angle.click();
      send('down', 310, kind); send('up', 310, kind);
      if (!get('.mkc-ruler-menu').hidden) throw Error('未关闭角度菜单');
      await saved(0);
    }
    get('[data-act=redo]').click();
    await saved(1);
    angle.click();
    send('down', 400, 'pen'); send('move', 450, 'pen'); send('up', 510, 'pen');
    const paths = await ink.recognitionStrokes(await saved(2), 10000);
    if (!paths.some(xy => xy[0] === 400 && xy.at(-2) === 510)) throw Error('收起菜单时丢了起笔');
  } finally { editor.destroy(); }
}, { width: 768, height: 768 });
