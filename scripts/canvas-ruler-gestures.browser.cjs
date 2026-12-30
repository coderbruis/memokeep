const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('直尺拖动与旋转、精确角度和缩放后的斜线落点', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk();
  const get = s => root.querySelector(s), check = (ok, message) => { if (!ok) throw Error(message); };
  await store.createCanvas('angle', '角度');
  const editor = C.mountCanvasEditor(root, { store, ink, canvasId: 'angle' });
  const ruler = get('.mkc-ruler'), body = get('.mkc-ruler-body'), wet = get('.mkc-wet');
  const angle = get('[data-ruler-action=angle]'), menu = get('.mkc-ruler-menu');
  const scale = () => get('.mkc-ruler canvas').toDataURL();
  function mouse(el, type, x, y) {
    el.dispatchEvent(new PointerEvent('pointer' + type, { pointerType: 'mouse', pointerId: 1,
      clientX: x, clientY: y, pressure: .5, buttons: type === 'up' ? 0 : 1, bubbles: true, cancelable: true }));
  }
  try {
    get('[data-act=ruler]').click();
    const start = ruler.getBoundingClientRect(), cm = scale();
    mouse(body, 'down', 230, 384);
    mouse(body, 'move', 270, 400);
    mouse(body, 'up', 270, 400);
    const moved = ruler.getBoundingClientRect();
    check(moved.x === start.x + 40 && moved.y === start.y + 16, '鼠标拖动未跟手');
    mouse(get('[data-ruler-action=rotate]'), 'down', 700, 400);
    mouse(body, 'move', 424, 660);
    mouse(body, 'up', 424, 660);
    check(angle.textContent.trim() === '90°' && cm === scale(), '旋转改变了刻度或没有转至直角');
    angle.click();
    get('[data-ruler-action=center]').click();
    angle.click();
    get('[data-angle="45"]').click();
    check(angle.textContent.trim() === '45°' && menu.hidden, '预设角度未生效');
    get('[data-ruler-action=unit]').click();
    const inches = scale();
    check(inches !== cm, '切换单位没有更新刻度');
    angle.click();
    get('[data-ruler-action=digits]').click();
    check(inches !== scale(), '隐藏数字没有更新刻度');
    menu.querySelector('input').value = '37.5';
    menu.querySelector('[type=submit]').click();
    check(angle.textContent.trim() === '37.5°' && menu.hidden, '小数角度被吸附或截断');
    const before = scale();
    get('[data-act=zoom-in]').click();
    await new Promise(requestAnimationFrame);
    check(before !== scale() && get('.mkc-zoom-text').textContent === '125%', '缩放后刻度未更新');
    const a = 37.5 * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a), edge = -ruler.offsetHeight / 2;
    function draw(type, along, drift) {
      mouse(wet, type, 384 + along * cos - (edge + drift) * sin, 384 + along * sin + (edge + drift) * cos);
    }
    draw('down', -120, -3); draw('move', -50, 40); draw('move', 80, -30); draw('up', 120, 8);
    check((await editor.flush()).success, '未保存');
    const rows = await store.queryViewport('angle', { minX: 0, minY: 0, maxX: 768, maxY: 1024 });
    check(rows.length === 1, '拖动或调角时误写');
    const [xy] = await ink.recognitionStrokes([rows[0].payload], 10000);
    for (let i = 0; i < xy.length; i += 2) {
      const distance = ((xy[i + 1] - 384) * cos - (xy[i] - 384) * sin) * 1.25;
      check(Math.abs(distance - edge) < 1.5, '缩放旋转后笔迹偏离尺边 ' + distance);
    }
    get('[data-tool=lasso]').click();
    check(ruler.hidden, '切换套索后直尺继续拦截操作');
    get('[data-act=ruler]').click();
    check(!ruler.hidden && get('[data-tool=pen].on'), '从套索开尺没有恢复书写');
    editor.setReadOnly(true);
    check(ruler.hidden, '只读状态仍有直尺');
  } finally { editor.destroy(); }
}, { width: 768, height: 768 });

canvasBrowserTest('尺身双指转动和跨尺平移分流，掌根、丢失捕获和持尺落笔互不干扰', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board'), store = C.createMemoryCanvasStore();
  const get = s => root.querySelector(s), check = (ok, message) => { if (!ok) throw Error(message); };
  await store.createCanvas('pair', '双指');
  const editor = C.mountCanvasEditor(root, { store, ink: C.canvasInk(), canvasId: 'pair' });
  const ruler = get('.mkc-ruler'), body = get('.mkc-ruler-body'), wet = get('.mkc-wet');
  const pose = () => ruler.style.transform, moving = () => root.classList.contains('mkc-gesturing');
  function send(el, type, id, x, y, size = 16, kind = 'touch') {
    el.dispatchEvent(new PointerEvent(type === 'lostpointercapture' ? type : 'pointer' + type, {
      pointerId: id, pointerType: kind, clientX: x, clientY: y, width: size, height: size,
      pressure: .5, buttons: type === 'up' ? 0 : 1, bubbles: true, cancelable: true }));
  }
  try {
    // 首屏预览准备好了才能用干墨的合成层位移来观测平移，否则编辑器会立即重画并归零位移。
    const deadline = performance.now() + 2500;
    while (get('.mkc-ovl').width !== C.PAGE_W) {
      check(performance.now() < deadline, '预览未就绪');
      await new Promise(requestAnimationFrame);
    }
    get('[data-act=ruler]').click();
    const initial = pose();
    for (const [size, end] of [[110, 'up'], [30, 'up'], [30, 'cancel'], [30, 'lostpointercapture']]) {
      send(body, 'down', 1, 284, 384, size);
      send(body, 'move', 1, 300, 404, size);
      check((pose() === initial) === (size > 80), '掌根移动了直尺或手指无法拖动');
      if (end === 'up') send(body, 'move', 1, 320, 430, 115);
      send(body, end, 1, 320, 430);
      check(pose() === initial, '触点变宽或取消后没有回退直尺');
    }
    send(body, 'down', 1, 284, 384);
    send(body, 'down', 2, 484, 384);
    send(body, 'move', 1, 384, 244);
    send(body, 'move', 2, 384, 524);
    send(wet, 'down', 3, 600, 260);
    send(wet, 'up', 3, 600, 260);
    send(body, 'up', 2, 384, 524);
    send(body, 'up', 1, 384, 244);
    check(!moving() && get('[data-ruler-action=angle]').textContent.trim() === '90°', '双指旋转被画布接管');
    const rotated = pose(), ctx = get('.mkc-ruler canvas').getContext('2d');
    let redraws = 0;
    const stroke = ctx.stroke;
    ctx.stroke = function () { redraws++; stroke.call(this); };
    for (const first of [wet, body]) {
      const second = first === wet ? body : wet;
      send(first, 'down', 1, first === wet ? 600 : 384, 300);
      send(second, 'down', 2, second === wet ? 600 : 384, 300);
      send(body, 'move', first === body ? 1 : 2, 414, 300);
      send(wet, 'move', first === wet ? 1 : 2, 630, 300);
      await new Promise(requestAnimationFrame);
      const shift = new DOMMatrix(get('.mkc-dry').style.transform).e;
      check(moving() && shift > 0 && pose() === rotated,
        '跨尺平移异常 ' + [first.className, moving(), shift, pose(), rotated].join(' '));
      send(first, 'cancel', 1, 414, 300);
      send(second, 'up', 2, 630, 300);
      check(!moving(), '取消平移后画布仍在手势模式');
    }
    check(!redraws, '纯平移重复重绘刻度');
    send(body, 'down', 1, 384, 280);
    send(body, 'move', 1, 414, 280);
    const held = pose();
    check(held !== rotated, '平移后无法继续拖动直尺');
    send(wet, 'down', 4, 368, 260, 1, 'pen');
    send(body, 'move', 1, 470, 300);
    send(body, 'up', 1, 470, 300);
    send(wet, 'move', 4, 350, 420, 1, 'pen');
    send(wet, 'up', 4, 330, 500, 1, 'pen');
    send(body, 'down', 2, 414, 300);
    send(body, 'up', 2, 500, 400);
    check(pose() === held, '落笔、抬笔时尺子回跳或被手掌拖走');
    check((await editor.flush()).success, '未保存');
    const rows = await store.queryViewport('pair', { minX: 0, minY: 0, maxX: 768, maxY: 1024 });
    check(rows.length === 1, '误写或吞笔');
  } finally { editor.destroy(); }
}, { width: 768, height: 768 });
