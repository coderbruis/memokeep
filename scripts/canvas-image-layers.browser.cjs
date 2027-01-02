const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('图层改名不刷屏，连写和撤销只合并刷新有变化的缩略图', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore();
  const root = document.querySelector('#board'), get = s => root.querySelector(s);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const frame = () => new Promise(requestAnimationFrame);
  const check = (ok, message) => { if (!ok) throw Error(message); };
  await store.createCanvas('previews', '图层');
  const editor = C.mountCanvasEditor(root, { store, ink: C.canvasInk(), canvasId: 'previews' });
  const wet = get('.mkc-wet');
  const send = (type, x, y) => wet.dispatchEvent(new PointerEvent('pointer' + type, {
    pointerType: 'pen', pointerId: 7, clientX: x, clientY: y, pressure: .6,
    buttons: type === 'up' ? 0 : 1, bubbles: true, cancelable: true,
  }));
  const clears = [];
  function track(canvas, key) {
    const ctx = canvas.getContext('2d'), clear = ctx.clearRect;
    ctx.clearRect = function (...args) { clears.push(key); return clear.apply(this, args); };
  }
  get('[data-act=layers]').click();
  await wait(230);
  const thumb = get('.mkc-layer-row.on canvas');
  const painted = () => thumb.getContext('2d').getImageData(0, 0, thumb.width, thumb.height).data.some(v => v);
  for (const row of root.querySelectorAll('.mkc-layer-row')) track(row.querySelector('canvas'), row.dataset.layerId);
  track(get('.mkc-dry'), 'dry');
  track(get('.mkc-ovl'), 'preview');
  get('[data-layer-action=rename]').click();
  get('.mkc-layer-panel input').value = '课堂练习';
  get('.mkc-layer-panel form').requestSubmit();
  await editor.flush();
  await wait(200);
  const layers = get('.mkc-layers-btn');
  check(thumb === get('.mkc-layer-row.on canvas') && layers.querySelector('span').textContent === '图层' &&
    layers.title.includes('课堂练习') && layers.getAttribute('aria-label') === layers.title &&
    get('.mkc-layer-row.on [data-layer-action=select]').title.includes('课堂练习'), '改名没有就地更新图层信息');
  check(!clears.length, '改名触发重绘 ' + clears);
  for (const id of ['fix', 'base', 'answer']) {
    const button = get(`[data-layer-id="${id}"] [data-layer-action=select]`);
    button.click();
    await frame();
    check(button === get('.mkc-layer-row.on [aria-pressed=true]') &&
      root.querySelectorAll('.mkc-layer-row [aria-pressed=true]').length === 1, '切层后选中标记异常');
  }
  await wait(200);
  check(!clears.length && thumb === get('.mkc-layer-row.on canvas'), '仅切换图层不应重建缩略图或清屏 ' + clears);
  for (const y of [300, 330, 360]) {
    send('down', 300, y); send('move', 350, y + 4); send('up', 410, y);
    await frame();
  }
  await editor.flush();
  await wait(230);
  const previews = () => clears.filter(id => id !== 'dry' && id !== 'preview').join(',');
  check(previews() === 'answer' && painted(), '连写应只重画一次当前图层缩略图 ' + clears);
  clears.length = 0;
  for (let i = 0; i < 3; i++) { get('[data-act=undo]').click(); await editor.flush(); }
  await wait(230);
  check(previews() === 'answer' && !painted(), '撤销最后一笔应清空缩略图 ' + clears);
  editor.destroy();
});

canvasBrowserTest('图片拖动局部绘制保留上下层笔迹、透明度和撤销，松手不重复绘制', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore(), ink = C.canvasInk();
  const root = document.querySelector('#board'), get = s => root.querySelector(s);
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const frame = () => new Promise(requestAnimationFrame);
  const source = document.createElement('canvas'), ctx = source.getContext('2d');
  ctx.fillStyle = 'rgba(20,160,200,.6)';
  ctx.fillRect(0, 0, source.width, source.height);
  const image = { elementId: 'img', version: '1@local', kind: 'image', z: '2',
    bounds: { minX: 160, minY: 220, maxX: 280, maxY: 340 },
    payload: new TextEncoder().encode(JSON.stringify({ src: source.toDataURL(), nw: 120, nh: 120 })) };
  await C.loadImage(C.readImage(image));
  const entries = [image];
  for (const [z, y, style] of [['1', 265, {}], ['3', 295, C.HIGHLIGHTER], ['4', 500, {}]]) {
    const [stroke] = await ink.commit({ tool: 0, color: 0x101010ff, width: 8, flags: 4, ...style },
      new Float64Array([100, y, .6, 0, 0, 0, 540, y, .6, 0, 0, 30]), 1, .14);
    const [minX, minY, maxX, maxY] = stroke.bounds;
    entries.push({ elementId: 'ink' + z, kind: 'stroke', z, version: '1@local',
      payload: stroke.bytes, bounds: { minX, minY, maxX, maxY } });
  }
  await store.createCanvas('move', '图片');
  await store.applyOps('move', entries.map(element => ({ op: 'add', element })));
  const paper = { kind: 'plain', background: '#fffdf8' };
  let loaded;
  const ready = new Promise(resolve => { loaded = resolve; });
  const editor = C.mountCanvasEditor(root, { store, ink, canvasId: 'move', paper,
    onStats: stats => { if (stats.strokes === entries.length) loaded(); } });
  await ready;
  const wet = get('.mkc-wet'), layer = get('.mkc-imgedit'), dry = get('.mkc-dry').getContext('2d');
  const canWrite = () => editor.canStartInk({ target: wet, clientX: 220, clientY: 280 });
  check(!canWrite(), '当前层的图片应可编辑');
  get('[data-act=layers]').click();
  get('[data-layer-id=fix] [data-layer-action=select]').click();
  check(canWrite(), '切换到订正层后，作答层图片不应拦截落笔');
  get('[data-layer-id=answer] [data-layer-action=select]').click();
  check(!canWrite(), '切回作答层后，原图应可再次命中');
  get('[data-act=layers]').click();
  const send = (el, type, x) => el.dispatchEvent(new PointerEvent('pointer' + type, {
    pointerType: 'mouse', pointerId: 8, clientX: x, clientY: 280, buttons: type === 'up' ? 0 : 1,
    bubbles: true, cancelable: true,
  }));
  const clear = dry.clearRect, fill = dry.fill, regions = [];
  let paths = 0;
  dry.clearRect = function (...args) { regions.push(args); return clear.apply(this, args); };
  dry.fill = function (...args) { if (args[0] instanceof Path2D) paths++; return fill.apply(this, args); };
  const pixels = () => dry.getImageData(160, 380, 880, 380).data;
  const same = expected => pixels().every((v, i) => v === expected[i]);
  const original = pixels();
  send(wet, 'down', 220); send(wet, 'up', 220);
  send(layer, 'down', 220);
  for (const x of [260, 300, 400.25]) send(layer, 'move', x);
  await frame();
  check(regions.length === 1 && regions[0][2] < dry.canvas.width && paths === 2,
    '图片预览应合并同帧输入，仅重放相交的笔迹 ' + JSON.stringify({ regions, paths }));
  const moved = pixels();
  check(!same(original) && Math.abs(get('.mkc-imgsel').getBoundingClientRect().left - 340.25) < .1, '图片或选框未移动');
  send(layer, 'up', 400.25);
  await editor.flush(); await frame();
  check(regions.length === 1 && same(moved), '松手重复绘制或叠色');
  editor.setPaper(paper);
  await frame();
  check(same(moved), '局部重绘和全量重绘结果不一致');
  get('[data-act=undo]').click();
  await editor.flush(); await frame();
  check(same(original), '撤销图片未恢复原始位置');
  send(layer, 'down', 220); send(layer, 'move', 400);
  await frame();
  check(!same(original), '撤销后无法再拖动图片');
  send(layer, 'cancel', 400);
  await frame();
  check(same(original), '拖动取消后还有预览残影');
  const savedX = async () => (await store.queryViewport('move',
    { minX: 0, minY: 0, maxX: 2500, maxY: 400 })).find(e => e.kind === 'image').bounds.minX;
  send(layer, 'down', 220); send(layer, 'move', 950);
  await frame();
  const pixel = () => dry.getImageData(1900, 560, 1, 1).data[0];
  check(pixel() < 200, '跨页拖动未补齐预览');
  editor.setReadOnly(true);
  send(layer, 'up', 950);
  await frame();
  check(same(original) && pixel() > 240 && await savedX() === 160, '切到只读未取消跨页预览');
  editor.setReadOnly(false);
  send(wet, 'down', 220); send(wet, 'up', 220);
  send(layer, 'down', 220); send(layer, 'move', 1820);
  // 松手前滚到另一页，原坐标已在视口预取区外。
  let searched;
  const refreshed = new Promise(resolve => { searched = resolve; });
  const query = store.queryViewport;
  store.queryViewport = async (id, rect) => {
    const rows = await query.call(store, id, rect);
    if (rect.minX > 280) searched();
    return rows;
  };
  layer.dispatchEvent(new WheelEvent('wheel', { deltaX: 1600, cancelable: true }));
  await refreshed; await frame(); await frame();
  check(get('.mkc-imgsel').offsetLeft === 160, '视口预取替换了正在拖动的图片');
  send(layer, 'up', 1820);
  await editor.flush();
  check(await savedX() === 1760, '跨预取区松手未保存图片');
  get('[data-act=undo]').click();
  await editor.flush();
  check(await savedX() === 160, '跨预取区撤销未恢复图片');
  editor.destroy();
});
