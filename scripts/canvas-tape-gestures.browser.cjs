const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('胶带失去捕获后在画布外抬起，下一次单指和双指操作不受残留触点影响', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board'), store = C.createMemoryCanvasStore();
  const get = s => root.querySelector(s), check = (ok, message) => { if (!ok) throw Error(message); };
  await store.createCanvas('lost', '失捕');
  const editor = C.mountCanvasEditor(root, { store, canvasId: 'lost', ink: C.canvasInk() });
  const wet = get('.mkc-wet'), dry = get('.mkc-dry');
  function send(type, id, x, target = wet) {
    const e = new PointerEvent(type === 'lostpointercapture' ? type : 'pointer' + type, {
      pointerId: id, pointerType: id === 1 ? 'pen' : 'touch', clientX: x, clientY: 280,
      width: 12, height: 12, pressure: .5, bubbles: true, cancelable: true, buttons: type === 'up' ? 0 : 1,
    });
    target.dispatchEvent(e);
  }
  try {
    get('[data-tool=tape]').click();
    for (const id of [4, 5, 1]) {
      send('down', id, 240); send('move', id, 330);
      check(get('.mkc-tape') && !root.classList.contains('mkc-gesturing'), '单指被误判为双指，或未生成预览');
      send('lostpointercapture', id, 330);
      send('up', id, 330, document.body);
      check(!get('.mkc-tape'), '失捕后残留预览');
    }
    get('[data-tool=pen]').click();
    // 抬笔后单指仍受保护，两根新落下的手指应能立即接管。
    send('down', 6, 240); send('move', 6, 300); send('up', 6, 300);
    check(!root.classList.contains('mkc-gesturing'), '抬笔后的单指防误触失效');
    send('down', 7, 240); send('down', 8, 420);
    send('move', 7, 320); send('move', 8, 500);
    await Promise.resolve();
    check(new DOMMatrix(dry.style.transform).e === 80, '笔状态残留，双指无法平移 80px');
    send('cancel', 7, 320); send('cancel', 8, 500);
    check((await editor.flush()).success && !(await store.listCanvases())[0].layout?.tapeLayer?.items.length,
      '取消的预览写入了布局');
  } finally { editor.destroy(); }
});

canvasBrowserTest('贴胶带与自测模式双指接续惯性不清屏，第二指只撤回当前预览', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board'), store = C.createMemoryCanvasStore();
  const get = s => root.querySelector(s), check = (ok, message) => { if (!ok) throw Error(message); };
  const frame = () => new Promise(requestAnimationFrame);
  const items = Array.from({ length: 80 }, (_, i) => ({
    id: 't' + i, x: 100 + i % 10 * 60, y: 100 + Math.floor(i / 10) * 26, w: 50, h: 20, color: i % 4,
  }));
  const layout = { pages: [[0, 0]], anchors: [], tapeLayer: { items } };
  await store.createCanvas('glide', '续滑');
  const editor = C.mountCanvasEditor(root, { store, canvasId: 'glide', ink: C.canvasInk(), layout });
  const wet = get('.mkc-wet'), dry = get('.mkc-dry').getContext('2d'), clear = dry.clearRect;
  const world = get('.mkc-tape-world'), panel = get('.mkc-tape-panel');
  let time = 0, clears = 0;
  function send(type, id, x, y = 410) {
    const e = new PointerEvent('pointer' + type, { pointerId: id, pointerType: 'touch', clientX: x,
      clientY: y, width: 20, height: 20, bubbles: true, cancelable: true });
    Object.defineProperty(e, 'timeStamp', { value: time });
    wet.dispatchEvent(e);
  }
  function pair(type, delta) {
    time += 16;
    send(type, 1, 300 + delta); send(type, 2, 480 + delta);
  }
  async function glide() {
    pair('down', 0);
    for (const dx of [16, 32, 48]) { pair('move', dx); await frame(); }
    pair('up', 48);
    await frame();
    check(root.classList.contains('mkc-gesturing'), '未进入惯性');
  }
  const observer = new MutationObserver(() => {});
  try {
    while (get('.mkc-ovl').width !== C.PAGE_W) await frame();
    get('[data-tool=tape]').click();
    dry.clearRect = function (...args) { clears++; return clear.apply(this, args); };
    for (const el of [world, panel]) observer.observe(el, { attributes: true, subtree: true, childList: true });
    for (const mode of ['test', 'tape']) {
      get('[data-tape-action=mode][data-value=' + mode + ']').click();
      await glide();
      check(getComputedStyle(world).willChange === 'transform', '惯性期间未沿用胶带整层变换');
      clears = 0;
      observer.takeRecords();
      pair('down', 0);
      check(!clears && root.classList.contains('mkc-gesturing'), mode + ' 续滑时重画干墨');
      check(!observer.takeRecords().length, mode + ' 双指接管时改写胶带或面板');
      const start = new DOMMatrix(world.style.transform).e;
      pair('move', -20);
      await frame();
      check(!clears && Math.abs(new DOMMatrix(world.style.transform).e - start + 20) < .1, mode + ' 续滑首帧跳动');
      pair('cancel', -20);
      check(getComputedStyle(world).willChange === 'auto', '结束后仍保留手势合成提示');
    }
    const tape = world.firstElementChild, rect = tape.getBoundingClientRect();
    send('down', 1, rect.x + 20, rect.y + 10);
    send('move', 1, rect.x + 40, rect.y + 10);
    check(tape.offsetLeft === 120, '未拖动已有胶带');
    get('[data-act=zoom-in]').click();
    check(get('.mkc-zoom-text').textContent === '100%', '拖动预览时误触了缩放');
    observer.takeRecords();
    send('down', 2, 530);
    check(tape.offsetLeft === 100 && observer.takeRecords().every(r => r.target === tape), '第二指未单独还原被拖动的胶带');
    pair('cancel', 0);
    await glide();
    send('down', 1, 430); send('move', 1, 510); send('up', 1, 510);
    check(!root.classList.contains('mkc-gesturing') && world.childElementCount === items.length + 1 &&
      Math.abs(world.lastElementChild.getBoundingClientRect().left - 430) < 1, '中断惯性后单指贴胶带错位或未结束手势');
  } finally { observer.disconnect(); delete dry.clearRect; editor.destroy(); }
});

canvasBrowserTest('跨页惯性中全部揭晓只操作当前页，不误用上一页的面板', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board'), store = C.createMemoryCanvasStore();
  const get = s => root.querySelector(s), frame = () => new Promise(requestAnimationFrame);
  const items = ['left', 'right'].map((id, i) => ({ id, x: i * C.PAGE_W + 120, y: 300, w: 90, h: 45, color: 0 }));
  const layout = { pages: [[0, 0], [1, 0]], anchors: [], tapeLayer: { items } };
  await store.createCanvas('pages', '跨页');
  const editor = C.mountCanvasEditor(root, { store, canvasId: 'pages', ink: C.canvasInk(), layout });
  const wet = get('.mkc-wet'), world = get('.mkc-tape-world');
  function pair(type, dx, time) {
    for (const id of [1, 2]) {
      const e = new PointerEvent('pointer' + type, { pointerType: 'touch', pointerId: id,
        clientX: 260 + id * 180 + dx, clientY: 340, width: 15, height: 15, bubbles: true, cancelable: true });
      Object.defineProperty(e, 'timeStamp', { value: time });
      wet.dispatchEvent(e);
    }
  }
  try {
    get('[data-tool=tape]').click();
    await frame();
    pair('down', 0, 0);
    for (let i = 1; i <= 6; i++) { pair('move', -42 * i, 16 * i); await frame(); }
    pair('up', -252, 105);
    await frame();
    if (!root.classList.contains('mkc-gesturing') || root.clientWidth / 2 - new DOMMatrix(world.style.transform).e < C.PAGE_W) {
      throw Error('未跨页进入惯性');
    }
    get('[data-tape-action=all]').click();
    if (root.classList.contains('mkc-gesturing') || world.firstElementChild.classList.contains('revealed') ||
        !world.lastElementChild.classList.contains('revealed') || get('[data-tape-action=toggle]').dataset.value !== 'right') {
      throw Error('未停在当前页揭晓，或错误修改了前一页');
    }
  } finally { editor.destroy(); }
});
