const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('笔拖直尺优先于掌触，正常抬笔、取消和丢失捕获都保护已有笔迹并恢复手指书写', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board'), store = C.createMemoryCanvasStore();
  const get = s => root.querySelector(s), wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  localStorage.setItem('memokeep.canvas.finger', JSON.stringify({ draws: true, manual: true }));
  await store.createCanvas('guard', '笔拖尺');
  const editor = C.mountCanvasEditor(root, { store, ink: C.canvasInk(), canvasId: 'guard' });
  const wet = get('.mkc-wet'), body = get('.mkc-ruler-body'), ruler = get('.mkc-ruler');
  function send(el, type, id, x, kind = 'touch') {
    const size = kind === 'touch' ? 24 : 1;
    el.dispatchEvent(new PointerEvent(type === 'lostpointercapture' ? type : 'pointer' + type, {
      pointerId: id, pointerType: kind, clientX: x, clientY: el === wet ? 200 : 384, width: size, height: size,
      pressure: .5, buttons: type === 'up' ? 0 : 1, bubbles: true, cancelable: true,
    }));
  }
  async function saved() {
    if (!(await editor.flush()).success) throw Error('笔迹保存失败');
    return store.queryViewport('guard', { minX: 0, minY: 0, maxX: 768, maxY: 1024 });
  }
  try {
    get('[data-act=ruler]').click();
    send(wet, 'down', 1, 130, 'mouse');
    for (let x = 134; x < 270; x += 4) send(wet, 'move', 1, x, 'mouse');
    send(wet, 'up', 1, 270, 'mouse');
    const [original] = await saved();
    // 掌边先压在已有字上，或紧跟着抬笔落下。停留超过临时橡皮的 380ms 门槛。
    for (const [index, end] of ['up', 'up', 'cancel', 'lostpointercapture'].entries()) {
      const start = ruler.getBoundingClientRect().x, id = index + 3;
      if (!index) send(wet, 'down', 2, 200);
      send(body, 'down', id, 220, 'pen');
      send(body, 'move', id, 245, 'pen');
      if (index) {
        send(body, end, id, 245, 'pen');
        send(wet, 'down', 2, 200);
      }
      await wait(450);
      if (!index) send(body, end, id, 245, 'pen');
      send(wet, 'up', 2, 200);
      const rows = await saved();
      if (rows.length !== 1 || rows[0].elementId !== original.elementId) throw Error(end + ' 前后掌触误擦或误写');
      if (end === 'up' && ruler.getBoundingClientRect().x !== start + 25) throw Error('掌触阻止了笔拖尺');
    }
    await wait(620);
    send(wet, 'down', 2, 320);
    send(wet, 'up', 2, 380);
    if ((await saved()).length !== 2) throw Error('笔结束后仍拦截正常手指书写');
  } finally { editor.destroy(); }
}, { width: 768, height: 768 });

canvasBrowserTest('手指写字时尺身掌触不吞笔，拇指跨尺平移和抬笔后双指接续不误写', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board'), store = C.createMemoryCanvasStore();
  const ink = C.canvasInk(), get = s => root.querySelector(s), frame = () => new Promise(requestAnimationFrame);
  localStorage.setItem('memokeep.canvas.finger', JSON.stringify({ draws: true, manual: true }));
  await store.createCanvas('cross', '跨尺');
  const editor = C.mountCanvasEditor(root, { store, ink, canvasId: 'cross' });
  const wet = get('.mkc-wet'), body = get('.mkc-ruler-body'), ruler = get('.mkc-ruler');
  let time = 0;
  function send(el, type, x, size = 12, kind = 'touch') {
    const e = new PointerEvent('pointer' + type, {
      pointerId: kind === 'pen' ? 3 : el === wet ? 1 : 2, pointerType: kind, clientX: x, clientY: el === wet ? 250 : 384,
      width: size, height: size, pressure: .5, buttons: type === 'up' ? 0 : 1, bubbles: true, cancelable: true,
    });
    Object.defineProperty(e, 'timeStamp', { value: time += 6 });
    el.dispatchEvent(e);
  }
  async function saved() {
    if (!(await editor.flush()).success) throw Error('笔迹保存失败');
    return store.queryViewport('cross', { minX: -768, minY: 0, maxX: 768, maxY: 1024 });
  }
  try {
    get('[data-act=ruler]').click();
    const pose = ruler.style.transform;
    const palms = [[100], [28], [100, true], [28, false, 6]];
    for (const [size, backtrack, jitter] of palms) {
      send(wet, 'down', 220);
      send(wet, 'move', 270);
      if (backtrack) send(wet, 'move', 220); // 写圈回到起点也属于已开始的笔画。
      send(body, 'down', 530, size);
      if (jitter) send(body, 'move', 530 + jitter, size); // 掌边刚接触时先滑动，再逐渐压实。
      send(body, 'move', 550, 118);
      send(wet, 'move', 320);
      await frame();
      if (root.classList.contains('mkc-gesturing')) throw Error('掌触误启平移 ' + size);
      send(body, 'up', 550);
      send(wet, 'up', 370);
      if (ruler.style.transform !== pose) throw Error('书写时掌触移动了直尺 ' + size);
    }
    const paths = await ink.recognitionStrokes((await saved()).map(row => row.payload), 10000);
    if (paths.length !== palms.length || paths.some(xy => xy[0] !== 220 || xy.at(-2) !== 370)) throw Error('掌触吞笔或截断首尾');
    // 首屏加载和新笔提交可能重置干墨变换，先等它们完成，再按移动量检查双指手势。
    const deadline = performance.now() + 2500;
    while (get('.mkc-ovl').width !== C.PAGE_W) {
      if (performance.now() > deadline) throw Error('预览未就绪');
      await frame();
    }
    for (const [paper, edge, jitter] of [[12, 94], [12, 94, 1], [94, 12], [12, 12]]) {
      if (paper === edge) {
        send(wet, 'down', 150, 1, 'pen');
        send(wet, 'up', 205, 1, 'pen');
        await saved();
        await frame();
        send(body, 'down', 460);
        send(body, 'move', 490);
        send(body, 'up', 510);
        if (ruler.style.transform !== pose) throw Error('刚抬笔时单指误拖直尺');
      }
      for (const first of [wet, body]) {
        const distancePx = jitter ? 14 : 56;
        const dx = first === wet ? distancePx : -distancePx;
        function pair(type, offset) {
          for (const el of first === wet ? [wet, body] : [body, wet]) {
            send(el, type, (el === wet ? 250 : 495) + offset, el === wet ? paper : edge);
          }
        }
        if (jitter && first === wet) {
          // 纸面第一指先抖动 1px，仍应允许拇指在尺身加入平移。
          send(wet, 'down', 250 - jitter, paper);
          send(wet, 'move', 250, paper);
          send(body, 'down', 495, edge);
        } else pair('down', 0);
        pair('move', dx / 2);
        await frame();
        pair('move', dx);
        await frame();
        const moving = root.classList.contains('mkc-gesturing');
        const distance = new DOMMatrix(get('.mkc-dry').style.transform).e;
        time += 100; // 停稳再抬起，不将惯性带到下一轮。
        pair('up', dx);
        if (!moving || distance !== dx || ruler.style.transform !== pose)
          throw Error('跨尺平移异常 ' + [paper, edge, first.className, distance].join(' '));
      }
    }
    if ((await saved()).length !== palms.length + 1) throw Error('跨尺平移产生额外笔迹或丢失原笔');
  } finally { editor.destroy(); }
}, { width: 768, height: 768 });
