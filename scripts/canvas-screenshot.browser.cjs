const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('全屏截图按缩放和平移后的视口导出，保留纸纹、文字、遮挡和最新笔迹', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore(), root = document.querySelector('#board');
  const get = s => root.querySelector(s), click = s => get(s).click();
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const frame = () => new Promise(requestAnimationFrame), files = [];
  const canvasId = 'screen', paper = { kind: 'lines', background: '#fffdf8', guide: '#009900', spacing: 40 };
  await store.createCanvas(canvasId, '全屏测试', paper);
  const tape = { id: 'q', x: 300, y: 180, w: 80, h: 40, color: 0 };
  await store.setLayout(canvasId, { pages: [[0, 0]], anchors: [], tapeLayer: { items: [tape] },
    layers: [{ id: 'fix', visible: false }] });
  const stroke = async (id, z, y) => {
    const [s] = await C.canvasInk().commit({ tool: 0, width: 10, flags: 0, color: 0xee0000ff },
      new Float64Array([180, y, .5, 0, 0, 0, 520, y, .5, 0, 0, 50]), 1, 0);
    const [minX, minY, maxX, maxY] = s.bounds;
    return { kind: 'stroke', elementId: id, z, version: '1', bounds: { minX, minY, maxX, maxY }, payload: s.bytes };
  };
  const note = { elementId: 'note', kind: 'note', z: '3', version: '1',
    bounds: { minX: 220, minY: 260, maxX: 540, maxY: 340 },
    payload: new TextEncoder().encode(JSON.stringify({ text: 'MemoKeep', style: 'textbox', size: 28, w: 320, h: 80 })) };
  await store.applyOps(canvasId, [await stroke('ink', '1', 200), await stroke('hidden', '2~L~fix', 240), note]
    .map(element => ({ op: 'add', element })));
  store.saveExport = async f => { files.push(f); return 'MemoKeep/画布导出/' + f.fileName + '.png'; };
  const board = C.createCanvasBoard(root, { store });
  const capture = async () => {
    const count = files.length;
    click('.mk-canvas-export-btn'); click('[data-format=screen]');
    for (let i = 0; i < 180 && get('.mk-canvas-export-btn').disabled; i++) await frame();
    check(files.length === count + 1, get('.mkc-toast').textContent || '未保存');
    const { bytes, fileName, format } = files.at(-1);
    check(format === 'png' && fileName.includes('全屏截图') && get('.mkc-toast').textContent.includes('画布导出'), '保存渠道或提示错误');
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas'), g = canvas.getContext('2d');
    canvas.width = bitmap.width; canvas.height = bitmap.height; g.drawImage(bitmap, 0, 0); bitmap.close();
    check(canvas.width === 1360 && canvas.height === 1040, '未按屏幕像素导出');
    return (x, y, w = 1, h = 1) => g.getImageData(2*x, 2*y, w*2, h*2).data;
  };
  try {
    await board.openById(canvasId);
    await frame(); await frame();
    click('[data-act=zoom-in]');
    const wet = get('.mkc-wet');
    wet.dispatchEvent(new WheelEvent('wheel', { deltaX: 35, deltaY: 5, bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 220));
    // 屏幕 = 世界 × 1.25 + (-120, -70)
    for (const [type, x] of [['down', 240], ['move', 330], ['up', 400]]) {
      wet.dispatchEvent(new PointerEvent('pointer' + type, { pointerType: 'pen', pointerId: 3, clientX: x, clientY: 420,
        pressure: .8, buttons: type === 'up' ? 0 : 1, bubbles: true }));
    }
    const px = await capture();
    check(px(190, 180)[1] < 40, '缩放或平移后笔迹错位');
    check(px(270, 180)[1] > 190 && px(270, 180)[0] < 175, '胶带下的答案泄露');
    check(px(190, 230)[1] > 100 && px(190, 230)[0] < 80, '未按纸纹相位渲染或含有隐藏层');
    check(px(160, 256, 200, 46).some((v, i) => i % 4 === 1 && v < 90), '缺少编辑层文字');
    check(px(285, 417, 25, 6).some((v, i) => i % 4 === 1 && v < 90), '遗漏刚写完的笔迹');
    check(px(30, 32)[0] === 255 && px(30, 32)[2] === 248, '控件入图或底色不对');
    click('[data-tool=tape]');
    click('[data-tape-action=all]');
    check((await capture())(270, 180)[1] < 40, '已揭晓的胶带仍被盖住');
  } finally { await board.close(); }
}, { width: 680, height: 520 });

canvasBrowserTest('套索截图裁断跨界笔画，圈外透明，矩形截图可单独截取只读锁定图层', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board'), store = C.createMemoryCanvasStore();
  const get = s => root.querySelector(s), click = s => get(s).click();
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const frame = () => new Promise(requestAnimationFrame), files = [], canvasId = 'region';
  await store.createCanvas(canvasId, '选区');
  const [stroke] = await C.canvasInk().commit({ tool: 0, width: 12, color: 0xee0000ff, flags: 0 },
    new Float64Array([170, 320, .5, 0, 0, 0, 620, 320, .5, 0, 0, 40]), 1, 0);
  const [minX, minY, maxX, maxY] = stroke.bounds;
  const image = document.createElement('canvas'), ctx = image.getContext('2d');
  image.width = image.height = 40; ctx.fillStyle = '#0033ff'; ctx.fillRect(0, 0, 40, 40);
  const picture = { kind: 'image', elementId: 'base', z: '2~L~base', version: '1',
    bounds: { minX: 180, minY: 380, maxX: 300, maxY: 500 },
    payload: new TextEncoder().encode(JSON.stringify({ src: image.toDataURL(), nw: 40, nh: 40 })) };
  await store.applyOps(canvasId, [picture, { kind: 'stroke', elementId: 'ink', z: '1', version: '1',
    bounds: { minX, minY, maxX, maxY }, payload: stroke.bytes }].map(element => ({ op: 'add', element })));
  store.saveExport = async f => { files.push(f); return f.fileName; };
  const board = C.createCanvasBoard(root, { store });
  const pen = (type, x, y) => get('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type, {
    pointerId: 3, pointerType: 'pen', clientX: x, clientY: y, bubbles: true, buttons: type === 'up' ? 0 : 1,
  }));
  const select = async points => {
    for (const [i, [x, y]] of points.entries()) {
      pen(i === 0 ? 'down' : i === points.length - 1 ? 'up' : 'move', x, y);
    }
    await board.flush();
    check(get('[data-edit=png]'), '套索截图入口不可用');
  };
  const capture = async (button, w, h) => {
    const count = files.length;
    click(button); click(button);
    for (let i = 0; i < 180 && get('.mk-canvas-export-btn').disabled; i++) await frame();
    check(files.length === count + 1 && files.at(-1).fileName.includes('套索截图'), '未导出或重复保存');
    const bitmap = await createImageBitmap(new Blob([files.at(-1).bytes], { type: 'image/png' }));
    check(bitmap.width === w * 2 && bitmap.height === h * 2, '截到了完整笔画或多余留白');
    const c = document.createElement('canvas'); c.width = bitmap.width; c.height = bitmap.height;
    const g = c.getContext('2d'); g.drawImage(bitmap, 0, 0); bitmap.close();
    return (x, y) => g.getImageData(x * 2, y * 2, 1, 1).data;
  };
  try {
    await board.openById(canvasId);
    const dry = get('.mkc-dry').getContext('2d');
    for (let i = 0; i < 120 && dry.getImageData(600, 640, 1, 1).data[0] !== 238; i++) await frame();
    click('.mk-canvas-export-btn'); click('[data-format=region]');
    check(get('[data-tool=lasso].on') && files.length === 0, '未引导圈选');
    await select([[250, 260], [450, 260], [250, 380], [250, 260]]);
    check(!get('.mkc-sel-box, [data-edit=remove]') && get('.mkc-edit-preview polyline'), '截图模式不应误选可编辑整笔');
    click('[data-edit=redraw]'); click('[data-edit=close]');
    check(get('[data-tool=pen].on') && !files.length, '取消截图没有退回书写');
    click('[data-tool=lasso]');
    await select([[250, 260], [450, 260], [250, 380], [250, 260]]);
    const checkTip = (x, y) => {
      const outline = get('polygon.mkc-sel-box');
      check(outline && !get('rect.mkc-sel-box'), '跨界笔画改变了自由圈选轮廓');
      const tip = outline.points.getItem(1).matrixTransform(outline.getScreenCTM());
      check(Math.hypot(tip.x - x, tip.y - y) < 1, '三角形顶点未跟随选区变换');
    };
    checkTip(450, 260);
    const px = await capture('[data-edit=png]', 200, 120);
    check(px(20, 60)[1] < 40 && px(20, 60)[3] === 255 && px(160, 60)[3] === 0, '未按套索裁剪');
    check(px(10, 20)[3] === 255 && px(185, 110)[3] === 0, '自由选区外纸面没有透明');
    pen('down', 320, 320); pen('move', 350, 380);
    await frame(); await frame();
    checkTip(480, 320);
    const red = y => dry.getImageData(540 * 2, y * 2, 1, 1).data[0] === 238;
    check(!red(320) && red(380), '跨出套索的长笔画拖动时有残影或缺失');
    pen('up', 350, 380); await board.flush();
    checkTip(480, 320);
    const moved = await capture('[data-edit=png]', 200, 120);
    check(moved(20, 60)[1] < 40 && moved(160, 60)[3] === 0, '拖动后套索范围未跟随笔迹');
    pen('down', 480, 320); pen('move', 580, 320);
    checkTip(580, 320);
    pen('up', 580, 320); await board.flush();
    checkTip(580, 320);
    click('[data-edit=rot90]'); await board.flush();
    checkTip(490, 530);
    await board.close();
    await board.open({ ...(await store.listCanvases())[0], writable: false });
    await frame(); await frame();
    click('.mk-canvas-export-btn'); click('[data-format=region]'); click('[data-edit=rect]');
    await select([[200, 400], [280, 480]]);
    check(!get('[data-edit=remove]'), '只读画布出现编辑入口');
    click('.mk-canvas-export-btn');
    const square = await capture('[data-format=region]', 80, 80);
    check(square(40, 40).join() === '0,51,255,255', '只读锁定层图片缺失');
    check(!get('[data-tool=lasso].on'), '保存后没有退出截图模式');
  } finally { await board.close(); }
});

canvasBrowserTest('未命中缓存也能按范围截图，取消、写入失败和切换画布不误报成功', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board'), store = C.createMemoryCanvasStore();
  const get = s => root.querySelector(s), click = s => get(s).click();
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const canvasId = 'stale', frame = () => new Promise(requestAnimationFrame);
  const [s] = await C.canvasInk().commit({ tool: 0, width: 12, color: 0xee0000ff, flags: 0 },
    new Float64Array([50, 180, .5, 0, 0, 0, 280, 180, .5, 0, 0, 40]), 1, 0);
  const [minX, minY, maxX, maxY] = s.bounds;
  await store.createCanvas(canvasId, '测试');
  await store.applyOps(canvasId, [{ op: 'add', element: { kind: 'stroke', elementId: 's', z: '1', version: '1',
    bounds: { minX, minY, maxX, maxY }, payload: s.bytes } }]);
  const query = store.queryViewport;
  let start, resume, file, saves = 0;
  const started = new Promise(r => { start = r; }), gate = new Promise(r => { resume = r; });
  store.queryViewport = async (id, area) => {
    if (area.minX !== 100 || area.maxX !== 200) return [];
    if (saves === 2) { start(); await gate; }
    return query.call(store, id, area);
  };
  store.saveExport = async f => {
    file = f; saves++;
    if (saves === 1) return null;
    throw Error('磁盘已满');
  };
  const board = C.createCanvasBoard(root, { store });
  const wait = async () => {
    for (let i = 0; i < 120 && get('.mk-canvas-export-btn').disabled; i++) await frame();
    check(!get('.mk-canvas-export-btn').disabled, '导出按钮未恢复');
  };
  try {
    await board.openById(canvasId);
    click('.mk-canvas-export-btn');
    for (const name of ['screen', 'region']) {
      const b = get('[data-format=' + name + ']').getBoundingClientRect();
      check(b.width && b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight, '窄屏截图入口越界');
    }
    click('[data-format=region]'); click('[data-edit=rect]');
    for (const [type, x, y] of [['down', 100, 140], ['up', 200, 220]]) {
      get('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type, { pointerId: 1, pointerType: 'pen',
        clientX: x, clientY: y, bubbles: true, buttons: type === 'up' ? 0 : 1 }));
    }
    await board.flush();
    check(!get('.mkc-sel-box') && get('[data-edit=png]'), '空缓存无法截图');
    click('[data-edit=png]'); await wait();
    check(saves === 1 && !get('.mkc-toast').textContent.includes('已保存'), '取消时误报成功');
    const img = await createImageBitmap(new Blob([file.bytes], { type: 'image/png' }));
    const g = document.createElement('canvas').getContext('2d');
    g.drawImage(img, 0, 0); img.close();
    check(g.getImageData(100, 80, 1, 1).data[1] < 40, '未截到缓存外笔迹');
    click('[data-edit=png]'); await wait();
    check(get('.mkc-toast').textContent.includes('磁盘已满'), '未显示原生保存错误');
    click('[data-edit=png]'); await started;
    await board.close(); resume(); await wait();
    check(saves === 2, '离开后保存了过时的截图');
  } finally { resume(); await board.close(); }
}, { width: 320, height: 480 });
