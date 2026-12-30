const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('慢首屏只读一次，跨层书写与擦除只重放相交笔迹，结果与全量重绘一致', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore(), ink = C.canvasInk();
  const root = document.querySelector('#board'), get = selector => root.querySelector(selector);
  const frame = () => new Promise(requestAnimationFrame);
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const paper = { kind: 'lines', background: '#FFFDF8', guide: '#D9D3C4', spacing: 24 };
  const stroke = async (x, y) => {
    const [s] = await ink.commit({ tool: 0, color: 0xdd2200ff, width: 12, flags: 4 },
      new Float64Array([x, y, .6, 0, 0, 0, x, y + 80, .6, 0, 0, 100]), 1, .14);
    const [minX, minY, maxX, maxY] = s.bounds;
    return { kind: 'stroke', version: '1@test', bounds: { minX, minY, maxX, maxY }, payload: s.bytes };
  };
  await store.createCanvas('regions', '遮挡');
  const far = await stroke(120, 150);
  const rows = Array.from({ length: 520 }, (_, i) => ({ ...far, elementId: 's' + i, z: '0' + i }));
  rows.push({ ...await stroke(370, 300), elementId: 'fix', z: '1~L~fix' });
  await store.applyOps('regions', rows.map(element => ({ op: 'add', element })));
  const query = store.queryViewport, render = ink.render, batches = [];
  let reads = 0, count;
  store.queryViewport = async (...args) => { reads++; await sleep(95); return query(...args); };
  ink.render = async items => { batches.push(items.length); return render(items); };
  const editor = C.mountCanvasEditor(root, { store, ink, canvasId: 'regions', paper, onStats: s => { count = s.strokes; } });
  const wet = get('.mkc-wet'), dry = get('.mkc-dry').getContext('2d');
  const settle = async () => {
    check((await editor.flush()).success, '写入失败');
    await frame(); await frame();
  };
  const pen = (type, x, y) => wet.dispatchEvent(new PointerEvent('pointer' + type, {
    pointerType: 'pen', pointerId: 5, clientX: x, clientY: y, pressure: .5, bubbles: true, cancelable: true,
    buttons: type === 'up' ? 0 : 1,
  }));
  try {
    const deadline = performance.now() + 3000;
    while (count !== rows.length) { check(performance.now() < deadline, '首屏超时'); await frame(); }
    await sleep(150);
    check(reads === 1 && batches.length > 1 && batches.reduce((n, size) => n + size, 0) === rows.length,
      '首屏重复查询或未分批解码 ' + JSON.stringify({ reads, batches }));
    const fill = dry.fill, clear = dry.clearRect, regions = [];
    let paths = 0;
    dry.fill = function (...args) { if (args[0] instanceof Path2D) paths++; return fill.apply(this, args); };
    dry.clearRect = function (...args) { regions.push(args); return clear.apply(this, args); };
    const pixels = () => dry.getImageData(500, 540, 500, 490).data;
    const compareFull = async () => {
      const before = pixels();
      editor.setPaper(paper);
      await frame();
      check(pixels().every((v, i) => v === before[i]), '局部修补后出现遮挡、断笔或残影');
      paths = regions.length = 0;
    };
    const write = async y => {
      pen('down', 300, y); pen('move', 360, y); pen('up', 430, y);
      await settle();
    };
    await write(470);
    check(paths === 1 && !regions.length, '远处订正阻断了增量绘制');
    paths = 0;
    await write(335);
    check(paths === 2 && regions.length === 1 && regions[0][2] < 400, '下层书写未按区域恢复订正');
    await compareFull();
    get('[data-tool=eraser]').click();
    await settle();
    paths = regions.length = 0;
    pen('down', 330, 335); pen('up', 330, 335);
    await settle();
    check(count === rows.length + 1 && paths === 1 && regions.length === 1 && regions[0][2] < 400,
      '整笔擦除重画了无关笔画或擦到了其他层');
    await compareFull();
    get('[data-act=undo]').click();
    await settle();
    check(count === rows.length + 2, '撤销未恢复原笔');
    get('[data-mode=partial]').click();
    await settle();
    paths = regions.length = 0;
    pen('down', 330, 335); pen('up', 330, 335);
    await settle();
    check(count > rows.length + 2 && paths < 6 && regions.length === 1 && regions[0][2] < 400, '分段擦除未合并局部刷新');
    await compareFull();
  } finally { ink.render = render; editor.destroy(); }
});

canvasBrowserTest('首屏读取失败时等待新笔保存，随后从视口重试', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore();
  const root = document.querySelector('#board'), sleep = ms => new Promise(r => setTimeout(r, ms));
  await store.createCanvas('retry', '重试');
  const query = store.queryViewport, save = store.saveBatch;
  let reading, saving, fail, release, reads = 0, count;
  const started = new Promise(resolve => { reading = resolve; });
  const pending = new Promise(resolve => { saving = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  store.queryViewport = (...args) => {
    if (++reads > 1) return query(...args);
    return new Promise((_, reject) => { fail = reject; reading(); });
  };
  store.saveBatch = async (...args) => { saving(); await gate; return save(...args); };
  const editor = C.mountCanvasEditor(root, { store, ink: C.canvasInk(), canvasId: 'retry', onStats: s => { count = s.strokes; } });
  try {
    await started;
    for (const [type, x] of [['down', 300], ['move', 360], ['up', 430]]) {
      root.querySelector('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type, {
        pointerType: 'pen', pointerId: 5, clientX: x, clientY: 310, pressure: .5, bubbles: true,
        cancelable: true, buttons: type === 'up' ? 0 : 1,
      }));
    }
    await pending;
    fail(Error('snapshot unavailable'));
    await sleep(150);
    if (reads !== 1 || count !== 1) throw Error('保存期间错误重读了旧快照');
    release();
    if (!(await editor.flush()).success) throw Error('保存失败');
    await sleep(220);
    if (reads !== 2 || count !== 1 || root.querySelector('.mkc-ovl').width !== C.PAGE_W) throw Error('未正确恢复首屏');
  } finally { release(); editor.destroy(); }
});
