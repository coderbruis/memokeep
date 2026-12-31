const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('双指分帧快滑松手延续惯性，落笔立即接管并保留完整笔迹', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore(), ink = C.canvasInk();
  const root = document.querySelector('#board'), get = s => root.querySelector(s);
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const frame = () => new Promise(requestAnimationFrame);
  await store.createCanvas('pan', '双指平移');
  const editor = C.mountCanvasEditor(root, { store, ink, canvasId: 'pan' });
  const wet = get('.mkc-wet'), dry = get('.mkc-dry'), ctx = dry.getContext('2d');
  const moving = () => root.classList.contains('mkc-gesturing');
  const shift = () => new DOMMatrix(dry.style.transform).e;
  const send = (type, id, x, time) => {
    const event = new PointerEvent('pointer' + type, {
      pointerType: id === 3 ? 'pen' : 'touch', pointerId: id, clientX: x, clientY: 345,
      width: 12, height: 12, pressure: .5, buttons: type === 'up' ? 0 : 1, bubbles: true, cancelable: true,
    });
    Object.defineProperty(event, 'timeStamp', { value: time });
    wet.dispatchEvent(event);
  };
  try {
    const deadline = performance.now() + 2500;
    while (get('.mkc-ovl').width !== C.PAGE_W) { check(performance.now() < deadline, '预览未就绪'); await frame(); }
    const clear = ctx.clearRect;
    let clears = 0;
    ctx.clearRect = function (...args) { clears++; return clear.apply(this, args); };
    send('down', 1, 200, 0); send('down', 2, 440, 1);
    // 两指同向加速时，第二指的坐标晚到一帧。中间指距从 240 缩到 180，不能误缩至 75% 再弹回。
    let previous = 0;
    for (const [a, b, time] of [[240, null, 16], [300, 480, 32], [360, 540, 48], [360, 600, 64], [384, 624, 80], [408, 648, 96]]) {
      send('move', 1, a, time);
      if (b !== null) send('move', 2, b, time + 1);
      await frame();
      check(get('.mkc-zoom-text').textContent === '100%' && new DOMMatrix(dry.style.transform).a === 1,
        '双指同向加速误缩放 ' + dry.style.transform);
      check(shift() > previous, '快滑中途停止或回跳 ' + dry.style.transform);
      previous = shift();
    }
    check(Math.abs(previous - 208) < 1, '同向滑动丢位移');
    send('up', 1, 408, 102); await frame();
    check(moving() && shift() === previous, '第二指仍按住时提前滑动或结束手势');
    send('up', 2, 648, 112);
    await frame(); await frame();
    check(moving() && shift() > previous, '双指快滑松手后没有向右惯性');
    check(!clears, '拖动切换到惯性时重复清屏');
    delete ctx.clearRect;
    const expected = 580 - shift();
    send('down', 3, 580, 150);
    check(!moving() && !dry.style.transform, '落笔没有立即结束惯性');
    await frame();
    send('move', 3, 610, 166); send('up', 3, 640, 182);
    check((await editor.flush()).success, '写入失败');
    const rows = await store.queryViewport('pan', { minX: 0, minY: 0, maxX: C.PAGE_W, maxY: C.PAGE_H });
    check(rows.length === 1 && rows[0].kind === 'stroke', '手指误落笔或吞掉了第一笔');
    const [xy] = await ink.recognitionStrokes([rows[0].payload], 10000);
    check(Math.abs(xy[0] - expected) < .1 && Math.abs(xy.at(-2) - expected - 60) < .1, '惯性改变了实际落笔位置或笔迹长度');
  } finally { editor.destroy(); }
});

canvasBrowserTest('双指延迟起步不跳帧，慢拖、停稳、取消及捏合后不会滑走', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore();
  const root = document.querySelector('#board'), frame = () => new Promise(requestAnimationFrame);
  await store.createCanvas('stop', '双指收尾');
  const editor = C.mountCanvasEditor(root, { store, ink: C.canvasInk(), canvasId: 'stop' });
  const wet = root.querySelector('.mkc-wet'), dry = root.querySelector('.mkc-dry');
  const pair = (type, a, b, time) => {
    for (const [pointerId, x] of [[1, a], [2, b]]) {
      if (x === null) continue;
      const event = new PointerEvent('pointer' + type, {
        pointerType: 'touch', pointerId, clientX: x, clientY: 340, width: 12, height: 12, bubbles: true, cancelable: true,
      });
      Object.defineProperty(event, 'timeStamp', { value: time });
      wet.dispatchEvent(event);
    }
  };
  try {
    while (root.querySelector('.mkc-ovl').width !== C.PAGE_W) await frame();
    // 先有一次小抖动，分屏切回时晚到的首批大位移仍应先走一半。
    const shift = () => new DOMMatrix(dry.style.transform).e;
    pair('down', 200, 440, 0); pair('move', 202, 442, 32);
    await frame();
    pair('move', 290, 530, 50);
    await Promise.resolve();
    if (shift() !== 45) throw Error('双指起步没有补出中间位置 ' + dry.style.transform);
    for (let i = 0; i < 6 && shift() < 90; i++) await frame();
    if (shift() !== 90) throw Error('双指补帧丢失位移');
    pair('move', 200, 440, 130); await frame();
    if (shift() !== 0) throw Error('双指回拖没有跟手');
    pair('cancel', 200, 440, 140);
    pair('down', 200, 440, 200); pair('move', 290, 530, 250);
    await Promise.resolve();
    pair('cancel', 290, 530, 255);
    await frame(); await frame();
    if (root.classList.contains('mkc-gesturing') || dry.style.transform) throw Error('取消后残留双指起步动画');

    // 同时平移和放大，固定在双指中心下的画布点不能漂走。分帧到达时沿用已确认倍率。
    pair('down', 200, 440, 260);
    for (let i = 1; i <= 6; i++) {
      pair('move', 200 + 8 * i, 440 + 12 * i, 260 + i * 16);
      await frame();
      const m = new DOMMatrix(dry.style.transform);
      if (Math.abs(320 * m.a + m.e - 320 - 10 * i) > .1 || Math.abs(340 * m.d + m.f - 340) > .1)
        throw Error('捏合中心漂移 ' + dry.style.transform);
    }
    for (const [a, b, time] of [[272, null, 372], [null, 536, 388]]) {
      pair('move', a, b, time);
      await frame();
      if (Math.abs(new DOMMatrix(dry.style.transform).a - 1.1) > .001) throw Error('错帧平移时倍率跳动');
    }
    pair('move', 200, 440, 404); await frame();
    pair('up', 200, 440, 420);
    let time = 500;
    for (const [mode, step = 20, dt = 16, count = 3] of [
      ['轻微抖动', 2, 8, 2], ['慢拖', 4, 100], ['停稳'], ['取消'], ['先抬后取消'], ['捏合'],
    ]) {
      let a = 200, b = 440;
      pair('down', a, b, time);
      for (let i = 0; i < count; i++) {
        time += dt;
        a += step; b += mode === '捏合' ? -4 : step;
        pair('move', a, b, time);
        await frame();
      }
      if (mode !== '轻微抖动' && shift() <= 0) throw Error(mode + '未带动画布');
      if (mode === '停稳') await new Promise(resolve => setTimeout(resolve, 130));
      time += mode === '停稳' ? 130 : 5;
      if (mode === '先抬后取消') {
        pair('up', a, null, time); await frame();
        pair('cancel', null, b, time + 16);
      } else pair(mode === '取消' ? 'cancel' : 'up', a, b, time);
      time += 100;
      await frame(); await frame();
      if (root.classList.contains('mkc-gesturing') || dry.style.transform) throw Error(mode + '后不应触发惯性');
      const label = root.querySelector('.mkc-zoom-text').textContent;
      if (label !== (mode === '捏合' ? '70%' : '100%')) throw Error(mode + '后倍率错误 ' + label);
    }
  } finally { editor.destroy(); }
});
