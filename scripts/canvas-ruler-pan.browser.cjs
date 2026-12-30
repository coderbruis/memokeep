const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('双指滑动接续惯性，先按纸面或尺身都复用当前画面', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore();
  const root = document.querySelector('#board'), get = s => root.querySelector(s);
  const frame = () => new Promise(requestAnimationFrame);
  localStorage.setItem('memokeep.canvas.finger', JSON.stringify({ draws: false, manual: true }));
  await store.createCanvas('glide', '连续平移');
  const editor = C.mountCanvasEditor(root, { store, ink: C.canvasInk(), canvasId: 'glide' });
  const wet = get('.mkc-wet'), body = get('.mkc-ruler-body'), dry = get('.mkc-dry');
  const ctx = dry.getContext('2d'), clear = ctx.clearRect, shift = () => new DOMMatrix(dry.style.transform).e;
  let clears = 0;
  function pair(first, type, dx, time) {
    for (const [el, id, x] of [[first, 1, 210], [wet, 2, 460]]) {
      const event = new PointerEvent('pointer' + type, { pointerType: 'touch', pointerId: id,
        clientX: x + dx, clientY: el === body ? 384 : 260, width: 12, height: 12, bubbles: true, cancelable: true });
      Object.defineProperty(event, 'timeStamp', { value: time + id });
      el.dispatchEvent(event);
    }
  }
  try {
    const deadline = performance.now() + 2500;
    while (get('.mkc-ovl').width !== C.PAGE_W) {
      if (performance.now() > deadline) throw Error('预览未就绪');
      await frame();
    }
    get('[data-act=ruler]').click();
    ctx.clearRect = function (...args) { clears++; return clear.apply(this, args); };
    for (const first of [wet, body]) {
      pair(wet, 'down', 0, 0);
      for (let i = 1; i <= 3; i++) { pair(wet, 'move', i * 24, i * 16); await frame(); }
      pair(wet, 'up', 72, 55);
      await frame(); await frame();
      const before = shift();
      if (before <= 72) throw Error('惯性未启动');
      clears = 0;
      pair(first, 'down', 0, 90);
      pair(first, 'move', 18, 106);
      await frame();
      if (clears || Math.abs(shift() - before - 18) > 1) throw Error(first.className + ' 接续惯性时清屏或丢位移');
      pair(first, 'cancel', 18, 110);
    }
  } finally { editor.destroy(); }
}, { width: 768, height: 768 });

canvasBrowserTest('拖动尺身后第二指落纸保留尺位，取消平移后可继续拖尺', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore(), root = document.querySelector('#board');
  await store.createCanvas('switch', '手势交接');
  const editor = C.mountCanvasEditor(root, { store, ink: C.canvasInk(), canvasId: 'switch' });
  const body = root.querySelector('.mkc-ruler-body'), wet = root.querySelector('.mkc-wet');
  const left = () => body.getBoundingClientRect().left, moving = () => root.classList.contains('mkc-gesturing');
  function send(el, type, x) {
    el.dispatchEvent(new PointerEvent('pointer' + type, { pointerType: 'touch', pointerId: el === body ? 1 : 2,
      clientX: x, clientY: el === body ? 384 : 260, width: 12, height: 12, bubbles: true, cancelable: true }));
  }
  try {
    root.querySelector('[data-act=ruler]').click();
    const start = left();
    send(body, 'down', 220); send(body, 'move', 270);
    await new Promise(requestAnimationFrame);
    if (left() !== start + 50) throw Error('拖尺未跟手');
    send(wet, 'down', 540);
    send(body, 'move', 290); send(wet, 'move', 560);
    await new Promise(requestAnimationFrame);
    if (!moving() || left() !== start + 50) throw Error('交接时尺子回跳或继续跟随手指');
    send(wet, 'cancel', 560); send(body, 'up', 290);
    send(body, 'down', 290); send(body, 'move', 320); send(body, 'up', 320);
    if (moving() || left() !== start + 80) throw Error('平移结束后残留触点');
  } finally { editor.destroy(); }
}, { width: 768, height: 768 });

canvasBrowserTest('双指拖尺每帧合并更新，第一指抬起后仍采纳第二指尾点', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore(), root = document.querySelector('#board');
  await store.createCanvas('pair', '双指拖尺');
  const editor = C.mountCanvasEditor(root, { store, ink: C.canvasInk(), canvasId: 'pair' });
  const ruler = root.querySelector('.mkc-ruler'), body = ruler.querySelector('.mkc-ruler-body');
  let writes = 0;
  const observer = new MutationObserver(changes => { writes += changes.length; });
  function send(type, id, dy) {
    body.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: id, clientX: id === 1 ? 284 : 484,
      clientY: 384 + dy, width: 12, height: 12, bubbles: true, cancelable: true }));
  }
  try {
    root.querySelector('[data-act=ruler]').click();
    const top = ruler.getBoundingClientRect().top;
    send('pointerdown', 1, 0); send('pointerdown', 2, 0);
    observer.observe(ruler, { attributeFilter: ['style'] });
    for (const dy of [10, 20, 30]) { send('pointermove', 1, dy); send('pointermove', 2, dy); }
    await new Promise(requestAnimationFrame);
    observer.disconnect();
    if (writes > 1 || ruler.getBoundingClientRect().top !== top + 30) throw Error('同帧重复更新或未跟手 ' + writes);
    // 首指抬起后浏览器隐式释放捕获，第二指的最后一个位置只由 pointerup 送达。
    send('pointermove', 1, 40); send('pointerup', 1, 40); send('lostpointercapture', 1, 40);
    await new Promise(requestAnimationFrame); // 第二指尾点也可能跨过帧边界。
    send('pointerup', 2, 40);
    await new Promise(requestAnimationFrame);
    if (ruler.getBoundingClientRect().top !== top + 40 || ruler.querySelector('b').textContent !== '0°')
      throw Error('纯平移丢失尾点或残留角度 ' + ruler.style.transform);
  } finally { observer.disconnect(); editor.destroy(); }
}, { width: 768, height: 768 });

canvasBrowserTest('尺身接收 Safari 触控板缩放，触屏后的重复手势在纸面和尺身都被忽略', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore(), root = document.querySelector('#board');
  await store.createCanvas('pinch', '触控板');
  const editor = C.mountCanvasEditor(root, { store, ink: C.canvasInk(), canvasId: 'pinch' });
  const body = root.querySelector('.mkc-ruler-body'), zoom = root.querySelector('.mkc-zoom-text');
  async function pinch(target) {
    const send = (type, scale) => target.dispatchEvent(Object.assign(new Event('gesture' + type,
      { bubbles: true, cancelable: true }), { clientX: 240, clientY: 384, scale }));
    send('start', 1); send('change', 1.5);
    await new Promise(requestAnimationFrame);
    send('end', 1.5);
    if (zoom.textContent !== '150%' || root.classList.contains('mkc-gesturing')) throw Error('缩放失效、重复或未结束 ' + zoom.textContent);
  }
  try {
    root.querySelector('[data-act=ruler]').click();
    await pinch(body);
    for (const type of ['pointerdown', 'pointerup']) body.dispatchEvent(new PointerEvent(type, {
      pointerType: 'touch', pointerId: 1, clientX: 240, clientY: 384, width: 12, height: 12, bubbles: true, cancelable: true }));
    await pinch(body);
    await pinch(root.querySelector('.mkc-wet'));
  } finally { editor.destroy(); }
}, { width: 768, height: 768 });
