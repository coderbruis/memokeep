const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('重开后字间距与导出一致，笔画擦、精确擦和圈擦按左下对齐的可见文字命中', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk(), canvasId = 'word-layout';
  const get = s => root.querySelector(s), click = s => get(s).click();
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  const frame = () => new Promise(requestAnimationFrame);
  const [stroke] = await ink.commit({ tool: 0, color: 0x123456ff, width: 2, flags: 0 },
    new Float64Array([300, 300, .5, 0, 0, 0, 355, 350, .5, 0, 0, 100]), 1, 0);
  const source = { payload: stroke.bytes, z: '0', bounds: { minX: 299, minY: 299, maxX: 356, maxY: 351 } };
  const make = (x, w, spacing) => C.makeWordEntry([source], { x, y: 300, w, h: 100 },
    { text: 'HH', font: 'serif', color: 0x123456ff, bold: true, size: 28, spacing }).element;
  await store.createCanvas(canvasId, '识别词命中');
  const first = make(300, 300, 6), wide = make(700, 44, 8);
  await store.applyOps(canvasId, [first, wide].map((e, i) => ({
    op: 'add', element: { ...e, elementId: 'word' + i, version: '1@test' },
  })));
  const editor = C.mountCanvasEditor(root, { store, ink, canvasId });
  const rows = async () => {
    check((await editor.flush()).success, '保存失败');
    await frame(); await frame();
    return store.queryViewport(canvasId, { minX: 0, minY: 0, maxX: 1000, maxY: 800 });
  };
  const send = (type, x, y) => get('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type, {
    pointerType: 'pen', pointerId: 7, clientX: x, clientY: y, pressure: .5, bubbles: true, buttons: type === 'up' ? 0 : 1,
  }));
  const tap = async (x, y) => { send('down', x, y); send('up', x, y); return rows(); };
  try {
    const deadline = performance.now() + 3500;
    while (!get('[data-id=word1] text')) { check(performance.now() < deadline, '识别词未挂载'); await frame(); }
    const data = await C.collectStrokes(store, ink, canvasId);
    await frame();
    const layout = data.notes.find(n => n.x === 300).layout;
    const text = get('[data-id=word0] text');
    const positions = text.getAttribute('x').split(' ').map(Number);
    check(positions.length === 2 && Math.abs(positions[1] - positions[0] - layout.offsets[1]) < .01, '重开后丢失字距');
    check(C.toSvg(data).includes(' x="0 ' + layout.offsets[1] + '"'), 'SVG 字距不一致');
    const last = get('[data-id=word1]').getBoundingClientRect();
    check(last.width > 48 && Math.abs(data.bounds.maxX - last.right) < 1, '超宽字被裁切');
    click('[data-tool=eraser]'); click('[data-tool=eraser]');
    const size = get('[data-s=esize]');
    size.value = 4; size.dispatchEvent(new Event('input', { bubbles: true }));
    editor.closePops();
    check((await tap(450, 350)).length === 2, '原框中心留白误删');
    check((await tap(305, 392)).length === 1, '左下角实际文字未命中');
    click('[data-act=undo]'); check((await rows()).length === 2, '撤销后未恢复');
    click('[data-mode=partial]');
    check((await tap(last.right - 3, 392)).length === 1, '原框外的末字未命中');
    click('[data-mode=lasso]');
    send('down', 298, 380); send('move', 316, 380); send('move', 316, 401); send('up', 298, 401);
    check(!(await rows()).length, '圈擦没有使用左下角字形范围');
  } finally { editor.destroy(); }
});
