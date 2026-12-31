const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('旧颜色、笔位副本、样字、笔锋和完整预设重置', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk(), canvasId = 'pens';
  const get = s => root.querySelector(s), click = s => get(s).click();
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  const key = 'memokeep.canvas.pens', read = () => JSON.parse(localStorage.getItem(key));
  const change = (name, value) => {
    const input = get('[data-s=' + name + ']');
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const blue = C.COLORS[2], red = C.COLORS[8];
  localStorage.setItem(key, JSON.stringify({ color: blue, current: 'dynamic', dynamic: { size: 1.8 } }));
  await store.createCanvas(canvasId, '笔盒');
  const mount = () => C.mountCanvasEditor(root, { store, ink, canvasId });
  let editor = mount();
  try {
    click('[data-slot=dynamic]');
    check(get('[data-v=size]').textContent === '1.8', '旧粗细未保留');
    click('[data-preset="0"]');
    const samples = [...root.querySelectorAll('[data-preset] canvas')];
    for (let i = 0; i < 90 && samples.some(c => c.height === 150); i++) await new Promise(requestAnimationFrame);
    check(samples.length === 5 && samples.every(c => c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(v => v)), '未渲染样字');
    click('[data-act=pen-adv]');
    for (const [field, changed, original] of [['angle', 86, 42], ['flat', .9, .12], ['sharpness', 0, .6], ['speed', 0, .65]]) {
      change(field, changed);
      check(!get('[data-preset].on') && !get('[data-act=pen-reset]').disabled, field + ' 未参与匹配');
      click('[data-act=pen-reset]');
      check(read().dynamic[field] === original && get('[data-preset="0"].on'), field + ' 未重置');
    }
    click('[data-act=pen-copy]');
    const id = read().current;
    check(read().copies[id] === 'dynamic', '未复制画笔');
    change('sharpness', .15);
    click('[data-pop-color="' + red + '"]');
    check(read()[id].color === red && read().dynamic.color === blue && read().dynamic.sharpness === .6, '副本污染原笔');
    editor.destroy();
    editor = mount();
    check(get('.mkc-pen.on').dataset.slot === id, '重新打开丢失当前笔位');
    click('.mkc-pen.on');
    check(get('[data-v=sharpness]').textContent === '15%', '未保留副本参数');
    click('[data-act=pen-remove]');
    check(!read()[id] && read().current === 'dynamic' && read().color === blue, '移除副本影响原始笔位');
  } finally { editor.destroy(); }
}, { width: 768, height: 820 });

canvasBrowserTest('荧光笔独立调色、直线虚线落盘与整笔撤销', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board'), canvasId = 'highlight';
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk();
  await store.createCanvas(canvasId, '荧光');
  const editor = C.mountCanvasEditor(root, { store, ink, canvasId });
  const get = s => root.querySelector(s), click = s => get(s).click();
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  const rows = async () => {
    check((await editor.flush()).success, '未保存');
    return store.queryViewport(canvasId, { minX: 0, minY: 0, maxX: C.PAGE_W, maxY: C.PAGE_H });
  };
  try {
    click('[data-tool=highlighter]');
    click('[data-tool=highlighter]');
    click('[data-preset="1"]');
    click('[data-pattern="2"]');
    click('[data-pop-color="' + C.COLORS[2] + '"]');
    check(get('[data-s=straight]').checked && get('[data-v=size]').textContent === '18.0', '直线配置错误');
    editor.closePops();
    for (const [type, x, y] of [['down', 320, 300], ['move', 425, 375], ['up', 600, 300]]) {
      get('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type, {
        pointerId: 1, pointerType: 'pen', clientX: x, clientY: y, buttons: type === 'up' ? 0 : 1, bubbles: true,
      }));
    }
    const payloads = (await rows()).map(row => row.payload);
    check(payloads.length >= 3, '虚线未分段');
    const strokes = await ink.render(payloads);
    check(strokes.every(s => s.tool === C.TOOL.HIGHLIGHTER && (s.color >>> 8) === (C.COLORS[2] >>> 8) && (s.color & 255) === 128), '荧光笔颜色或浓度丢失');
    const paths = await ink.recognitionStrokes(payloads, 1000);
    check(paths.every(path => path.every((v, i) => i % 2 === 0 || v === paths[0][1])), '直线仍有拐点');
    click('[data-act=undo]');
    check(!(await rows()).length, '虚线没有一起撤销');
    click('[data-act=redo]');
    check((await rows()).length === payloads.length, '重做丢失虚线段');
  } finally { editor.destroy(); }
});

canvasBrowserTest('横竖笔盒的前两支钢笔同时可见，艺术钢笔紧邻普通钢笔且能直接点选', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk(), canvasId = 'pen-order';
  await store.createCanvas(canvasId, '钢笔位置');
  for (const [dock, width, height] of [['left', 1024, 768], ['right', 768, 1024], ['top', 1024, 768], ['bottom', 768, 1024]]) {
    const vertical = dock === 'left' || dock === 'right';
    root.style.cssText = 'width:' + width + 'px;height:' + height + 'px';
    localStorage.setItem('memokeep.canvas.dock', JSON.stringify(dock));
    localStorage.setItem('memokeep.canvas.pens', JSON.stringify({ current: 'fountain' }));
    const editor = C.mountCanvasEditor(root, { store, ink, canvasId });
    try {
      const tray = root.querySelector('.mkc-tray'), [pen, art] = tray.children;
      const check = (ok, msg) => { if (!ok) throw Error(dock + ' ' + msg); };
      check(pen.dataset.slot === 'fountain' && art.dataset.slot === 'calligraphy', '钢笔顺序错误');
      const a = pen.getBoundingClientRect(), b = art.getBoundingClientRect(), area = tray.getBoundingClientRect();
      check(vertical ? b.top >= a.bottom && b.bottom <= area.bottom : b.left >= a.right && b.right <= area.right, '第二支钢笔被挤出笔盒');
      const paint = button => getComputedStyle(button.querySelector('.mkc-b2')).stopColor;
      check(paint(pen) !== paint(art), '两支钢笔的杆色相同');
      const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
      check(art.contains(hit), '艺术钢笔被遮挡');
      hit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      check(art.classList.contains('on') && !pen.classList.contains('on'), '未切换到艺术钢笔');
      const toolbar = root.querySelector('.mkc-toolbar').getBoundingClientRect();
      check(root.querySelector('.mkc-sizes').getBoundingClientRect().right <= toolbar.right, '粗细按钮被挤出工具栏');
    } finally { editor.destroy(); }
  }
}, { width: 1024, height: 1024 });

canvasBrowserTest('艺术钢笔接替旧笔位，三种预设、旧副本和普通钢笔独立，切换后能落盘和撤销', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board'), canvasId = 'art';
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk();
  const get = s => root.querySelector(s), click = s => get(s).click();
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  const key = 'memokeep.canvas.pens', read = () => JSON.parse(localStorage.getItem(key));
  const old = { size: 6, contrast: 0, sens: .3, flat: .85, angle: 40, stab: .4, ink: 1, streamline: 0, color: C.COLORS[2] };
  localStorage.setItem(key, JSON.stringify({ current: 'calligraphy', calligraphy: { ...old, preset: 1 }, deviceCards: true,
    fountain: { size: 1.9, sharpness: .7 }, copies: { pen_copy: 'calligraphy' }, pen_copy: { ...old, angle: 58, size: 18 } }));
  await store.createCanvas(canvasId, '试笔');
  const mount = () => C.mountCanvasEditor(root, { store, ink, canvasId });
  let editor = mount();
  const rows = async () => {
    check((await editor.flush()).success, '保存笔画失败');
    return store.queryViewport(canvasId, { minX: 0, minY: 0, maxX: C.PAGE_W, maxY: C.PAGE_H });
  };
  const write = y => {
    editor.closePops();
    for (const [type, x] of [['down', 320], ['move', 450], ['up', 600]]) {
      get('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type, {
        pointerId: 1, pointerType: 'pen', clientX: x, clientY: y, pressure: .5, buttons: type === 'up' ? 0 : 1, bubbles: true,
      }));
    }
  };
  try {
    check(get('[data-slot=calligraphy]').getAttribute('aria-label') === '艺术钢笔', '旧笔位未升级');
    click('[data-slot=calligraphy]');
    check(get('[data-preset].on .mkc-preset-name').textContent === '日常楷书' && get('[data-v=size]').textContent === '2.6', '旧出厂参数未升级');
    check(!get('[data-row=angle]').hidden && !get('[data-row=contrast]').hidden, '未显示笔尖调节');
    const speed = get('[data-s=speed]');
    check(!get('[data-row=speed]').hidden && +speed.value === .45, '日常楷书速度响应');
    click('[data-preset="1"]');
    check(+speed.value === .7, '行书应增强速度变化');
    check(get('[data-preset].on').textContent.includes('行书') && read().calligraphy.streamline > 0, '行书缺少流线');
    click('[data-preset="2"]');
    check(+speed.value === .25, '标题应减弱速度变化');
    check(get('[data-preset].on').textContent.includes('标题') && read().calligraphy.angle === 75 && read().calligraphy.contrast === .25, '标题笔尖参数');
    check(read().pen_copy.angle === 58 && read().pen_copy.size === 18 && read().fountain.size === 1.9, '其他笔位被覆盖');
    click('[data-preset="4"]');
    check(read().calligraphy.sens === 0 && read().calligraphy.contrast > 0, '无压感时仍需方向反差');
    check(!speed.disabled && +speed.value === .65, '无压感笔应能独立调节速度');
    speed.value = 0;
    speed.dispatchEvent(new Event('input', { bubbles: true }));
    check(read().calligraphy.speed === 0 && !get('[data-preset].on'), '可关闭速度响应');
    click('[data-act=pen-reset]');
    check(read().calligraphy.speed === .65, '平替笔速度响应未重置');
    write(320);
    click('[data-slot=fountain]');
    write(390);
    const strokes = await ink.render((await rows()).map(row => row.payload));
    check(strokes.length === 2 && strokes[0].tool === C.TOOL.ART_PEN && strokes[0].color === old.color, '艺术钢笔编号或旧颜色丢失');
    check(strokes[1].tool === C.TOOL.PEN && read().fountain.sharpness === .7, '普通钢笔参数或编号改变');
    click('[data-act=undo]');
    check((await rows()).length === 1, '普通钢笔无法独立撤销');
    editor.destroy();
    const previous = read();
    delete previous.calligraphy.speed;
    localStorage.setItem(key, JSON.stringify(previous));
    editor = mount();
    click('[data-slot=calligraphy]'); click('[data-slot=calligraphy]');
    check(get('[data-preset].on').textContent.includes('平替笔') && +get('[data-s=speed]').value === .65, '重开丢失艺术钢笔预设');
  } finally { editor.destroy(); }
}, { width: 1024, height: 768 });

canvasBrowserTest('原装和平替笔推荐、旧自定义卡、流线、艺术钢笔反差及可选缩放', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), canvasId = 'devices';
  const get = s => root.querySelector(s), click = s => get(s).click();
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  const key = 'memokeep.canvas.pens', read = () => JSON.parse(localStorage.getItem(key));
  localStorage.setItem(key, JSON.stringify({ current: 'fountain', fountain: { size: 3.1, preset: 3 },
    customPresets: { fountain: [{ id: 'c1', name: '旧参数', size: 3.1 }] } }));
  await store.createCanvas(canvasId, '推荐');
  const editor = C.mountCanvasEditor(root, { store, ink: C.canvasInk(), canvasId });
  try {
    click('[data-slot=fountain]');
    check(get('[data-preset].on .is-custom'), '旧预设索引未升级');
    click('[data-act=pen-adv]');
    const slider = get('[data-s=streamline]');
    slider.value = .55; slider.dispatchEvent(new Event('input', { bubbles: true }));
    check(read().customPresets.fountain[0].streamline === .55, '流线未随自定义预设保存');
    const zoom = get('.mkc-zoom-text').textContent;
    // 旧自定义卡现在排在三张推荐卡和两张设备卡之前。
    click('[data-preset="4"]');
    check(get('[data-preset].on').textContent.includes('原装笔') && read().fountain.sens > 0, '原装笔');
    click('[data-preset="5"]');
    check(read().fountain.sens === 0 && get('.mkc-zoom-text').textContent === zoom, '选平替笔不应自动缩放');
    click('[data-act=preset-zoom]');
    await new Promise(requestAnimationFrame);
    check(get('.mkc-zoom-text').textContent === '300%', '未应用推荐缩放');
    click('[data-slot=calligraphy]'); click('[data-slot=calligraphy]');
    click('[data-preset="3"]');
    const contrast = get('[data-s=contrast]');
    contrast.value = .15; contrast.dispatchEvent(new Event('input', { bubbles: true }));
    check(!get('[data-preset].on') && read().calligraphy.angle === 30 && read().calligraphy.flat === .55, '反差没有独立调节');
    click('[data-act=pen-reset]');
    check(read().calligraphy.contrast === .8, '反差未重置');
  } finally { editor.destroy(); }
}, { width: 390, height: 780 });

canvasBrowserTest('划线笔水平约束、双线撤销和激光笔拖尾不留墨', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk(), canvasId = 'line';
  const get = s => root.querySelector(s), click = s => get(s).click();
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  const send = (type, x, y) => get('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type,
    { pointerId: 2, pointerType: 'mouse', clientX: x, clientY: y, bubbles: true, buttons: type === 'up' ? 0 : 1 }));
  await store.createCanvas(canvasId, '划线');
  const editor = C.mountCanvasEditor(root, { store, ink, canvasId });
  const rows = async () => {
    check((await editor.flush()).success, '保存失败');
    return store.queryViewport(canvasId, { minX: 0, minY: 0, maxX: C.PAGE_W, maxY: C.PAGE_H });
  };
  try {
    click('[data-slot=underline]'); click('[data-slot=underline]');
    click('[data-pattern="5"]');
    check(get('[data-s=horizontal]').checked && get('[data-row=waveWidth]').hidden, '双线设置');
    editor.closePops();
    send('down', 300, 250); send('move', 400, 300); send('up', 500, 320);
    const paths = await ink.recognitionStrokes((await rows()).map(row => row.payload), 500);
    check(paths.length === 2 && paths.every(p => p[1] === p.at(-1)) && paths[0][1] !== paths[1][1], '双线未水平');
    click('[data-act=undo]');
    check(!(await rows()).length, '双线撤销');
    click('[data-slot=laser]');
    const beam = get('.mkc-laser');
    send('down', 300, 250); send('move', 350, 290);
    check(!beam.hasAttribute('hidden') && !beam.querySelector('path').hasAttribute('d'), '无拖尾光点');
    send('up', 350, 290);
    check(beam.hasAttribute('hidden'), '抬笔残留');
    click('[data-slot=laser]'); click('[data-s=trail]'); editor.closePops();
    send('down', 300, 250); send('move', 410, 340); send('up', 480, 300);
    await new Promise(requestAnimationFrame);
    check(beam.querySelector('path').getAttribute('d')?.includes('L'), '未显示拖尾');
    await new Promise(resolve => setTimeout(resolve, 600));
    check(beam.hasAttribute('hidden') && !(await rows()).length, '拖尾残留或写入画布');
    click('[data-act=redo]');
    check((await rows()).length === 2, '激光笔清空了重做栈');
    click('[data-slot=dynamic]');
    editor.setReadOnly(true);
    click('[data-slot=laser]');
    send('down', 300, 250); send('move', 410, 340);
    check(!beam.hasAttribute('hidden'), '只读演示不可用');
    send('cancel', 410, 340);
    check(beam.hasAttribute('hidden') && (await rows()).length === 2, '取消演示后残留');
  } finally { editor.destroy(); }
});

canvasBrowserTest('压感改变擦除半径，胶带开关与仅荧光互斥，胶带和笔画一起撤销', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk(), canvasId = 'erasing';
  const get = s => root.querySelector(s), click = s => get(s).click();
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  const send = (type, x, y, pressure = .5) => get('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type, {
    pointerId: 1, pointerType: 'pen', clientX: x, clientY: y, buttons: type === 'up' ? 0 : 1, pressure, bubbles: true,
  }));
  await store.createCanvas(canvasId, '压感');
  const editor = C.mountCanvasEditor(root, { store, ink, canvasId });
  const rows = async () => {
    check((await editor.flush()).success, '保存失败');
    return store.queryViewport(canvasId, { minX: 0, minY: 0, maxX: C.PAGE_W, maxY: C.PAGE_H });
  };
  try {
    send('down', 320, 300); send('move', 480, 300); send('up', 480, 300);
    check((await rows()).length === 1, '初始笔迹');
    click('[data-tool=tape]');
    send('down', 310, 300); send('move', 500, 300); send('up', 500, 300);
    check(get('.mkc-tape'), '未创建胶带');
    click('[data-tool=eraser]'); click('[data-tool=eraser]');
    click('[data-s=pressure]');
    editor.closePops();
    send('down', 375, 314, .1); send('up', 375, 314, .1);
    check((await rows()).length === 1 && get('.mkc-tape'), '轻压或关闭胶带擦除时误删');
    click('[data-tool=eraser]');
    click('[data-s=hlOnly]'); click('[data-s=eraseTape]');
    check(!get('[data-s=hlOnly]').checked && get('[data-s=eraseTape]').checked, '仅荧光与胶带擦除互斥');
    editor.closePops();
    send('down', 350, 314, .1); send('move', 410, 314, 1); send('up', 410, 314, 1);
    check(!(await rows()).length && !get('.mkc-tape'), '重压未同时擦除');
    click('[data-act=undo]');
    check((await rows()).length === 1 && get('.mkc-tape'), '撤销未恢复胶带与笔迹');
    click('[data-act=redo]');
    check(!(await rows()).length && !get('.mkc-tape'), '重做失败');
    click('[data-act=undo]'); await rows();
    click('[data-act=layers]'); click('[data-layer-action=tape-locked]'); click('[data-act=layers]');
    send('down', 410, 300); send('up', 410, 300);
    check(!(await rows()).length && get('.mkc-tape'), '锁定胶带不应被擦除');
    click('[data-act=undo]'); await rows();
    click('[data-tool=eraser]'); click('[data-mode=partial]'); editor.closePops();
    send('down', 380, 260, .1);
    for (let i = 0; i <= 20; i++) send('move', 380, 260 + i * 4, i % 2 ? .1 : .95);
    send('up', 380, 340, 0);
    check((await rows()).length === 2, '连续变压精确擦除未正确分段');
    click('[data-act=undo]');
    check((await rows()).length === 1, '连续擦除未整步撤销');
  } finally { editor.destroy(); }
});
