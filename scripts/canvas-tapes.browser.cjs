const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('贴胶带与编辑可撤回，重开后立即遮挡，揭晓不会改写布局或笔迹', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk(), canvasId = 'tapes';
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const get = s => root.querySelector(s);
  const click = s => { check(get(s), '缺少 ' + s); get(s).click(); };
  const action = (name, value) => click('[data-tape-action="' + name + '"]' + (value == null ? '' : '[data-value="' + value + '"]'));
  const send = (type, x, y, id = 1, pointerType = 'mouse', width = 12) => get('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type, {
    pointerId: id, clientX: x, clientY: y, pointerType, width, height: width, pressure: .5,
    bubbles: true, cancelable: true, buttons: type === 'up' ? 0 : 1,
  }));
  function drag(x, y, u, v) {
    send('down', x, y); send('move', u, v); send('up', u, v);
  }
  const tape = () => get('.mkc-tape');
  const layout = async () => {
    check((await editor.flush()).success, '保存失败');
    return (await store.listCanvases())[0].layout;
  };
  await store.createCanvas(canvasId, '自测');
  const mount = layout => C.mountCanvasEditor(root, { store, ink, canvasId, layout });
  let editor = mount();
  try {
    click('[data-tool="tape"]');
    check(get('[data-act=undo]').disabled && get('[data-act=redo]').disabled, '空胶带历史应禁用撤销和重做');
    drag(300, 250, 450, 250);
    check(!get('[data-act=undo]').disabled && get('[data-act=redo]').disabled, '首条胶带应只能撤销');
    check(tape()?.classList.contains('picked') && tape().offsetWidth === 150, '直条未生成');
    action('color', 2);
    drag(330, 250, 375, 275);
    check(tape().offsetLeft === 345, '拖动胶带');
    drag(495, 296, 525, 320);
    check(tape().offsetWidth === 180 && tape().offsetHeight === 66, '右下角缩放');
    action('shape', 'box');
    drag(450, 470, 310, 400);
    check(root.querySelectorAll('.mkc-tape').length === 2, '框选第二条胶带');
    action('remove');
    click('[data-act="undo"]');
    check(root.querySelectorAll('.mkc-tape').length === 2, '撤销删除');
    click('[data-act="redo"]');
    check(root.querySelectorAll('.mkc-tape').length === 1, '重做删除');
    action('mode', 'test');
    check(get('[data-act=undo]').disabled && get('[data-act=redo]').disabled, '胶带自测不应允许撤销和重做');
    action('star');
    const saved = await layout(), [first] = saved.tapeLayer.items;
    check(first.starred && first.color === 2 && first.x === 345 && first.h === 66, '位置、颜色与星标未保存');
    action('all');
    check(tape().classList.contains('revealed'), '全部揭晓');
    check(JSON.stringify(await layout()) === JSON.stringify(saved), '揭晓状态误写回布局');
    editor.destroy();
    editor = mount(saved);
    check(tape() && !tape().classList.contains('revealed'), '重新打开时未盖回');
    click('[data-act="layers"]');
    click('[data-layer-action="tape-visible"]');
    check(get('.mkc-tape-world').hidden, '隐藏胶带层');
    click('[data-layer-action="tape-locked"]');
    click('[data-tool="tape"]');
    check(!get('.mkc-tape-world').hidden, '进入自测应显示胶带');
    drag(360, 280, 360, 280);
    check(tape().classList.contains('revealed'), '锁定后仍可揭晓');
    action('mode', 'tape');
    drag(380, 280, 460, 280);
    check(tape().offsetLeft === 345 && (await layout()).tapeLayer.locked, '锁定层不应移动');
    editor.setReadOnly(true);
    check(!tape().classList.contains('revealed'), '切到只读应盖回');
  } finally { editor.destroy(); }
});

canvasBrowserTest('重叠胶带删除底条再撤销，显示顺序和揭晓命中保持一致', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board'), store = C.createMemoryCanvasStore();
  const get = s => root.querySelector(s);
  await store.createCanvas('stack', '叠放');
  const items = ['under', 'over'].map((id, i) => ({ id, x: 300 + 50 * i, y: 300, w: 120, h: 50, color: i }));
  const editor = C.mountCanvasEditor(root, { store, ink: C.canvasInk(), canvasId: 'stack',
    layout: { pages: [[0, 0]], anchors: [], tapeLayer: { items } } });
  function tap(x) {
    for (const type of ['pointerdown', 'pointerup']) get('.mkc-wet').dispatchEvent(new PointerEvent(type, {
      pointerType: 'mouse', pointerId: 1, clientX: x, clientY: 325, bubbles: true,
    }));
  }
  try {
    get('[data-tool=tape]').click();
    get('[data-tape-action=mode][data-value=tape]').click();
    tap(315);
    get('[data-tape-action=remove]').click();
    const world = get('.mkc-tape-world'), top = world.lastElementChild;
    if (world.childElementCount !== 1 || top.offsetLeft !== 350) throw Error('未删除底条');
    for (const action of ['undo', 'redo', 'undo']) get('[data-act=' + action + ']').click();
    get('[data-tape-action=mode][data-value=test]').click();
    if (world.lastElementChild !== top || top.dataset.number !== '02') throw Error('撤销后叠放顺序错误');
    tap(380);
    if (!top.classList.contains('revealed') || world.firstElementChild.classList.contains('revealed')) {
      throw Error('点击重叠区域时揭错胶带');
    }
  } finally { editor.destroy(); }
});

canvasBrowserTest('双指、掌根、取消、触控笔不误揭，切回书写可跨过胶带完整落笔，试题版 PNG 已压平', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk(), canvasId = 'touch';
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const get = s => root.querySelector(s);
  const send = (type, id, x, pointerType = 'touch', width = 12) => get('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type, {
    pointerId: id, clientX: x, clientY: 224, pointerType, width, height: width, pressure: .5,
    bubbles: true, cancelable: true, buttons: type === 'up' ? 0 : 1,
  }));
  await store.createCanvas(canvasId, '触控');
  const editor = C.mountCanvasEditor(root, { store, ink, canvasId });
  const covered = () => get('.mkc-tape') && !get('.mkc-tape').classList.contains('revealed');
  try {
    get('[data-tool="tape"]').click();
    send('down', 1, 90); send('move', 1, 145);
    check(get('.mkc-tape'), '拖动预览');
    send('down', 2, 270); send('up', 2, 270); send('up', 1, 145);
    check(!get('.mkc-tape'), '双指接管后残留胶带');
    send('down', 3, 100); send('move', 3, 180); send('cancel', 3, 180);
    check(!get('.mkc-tape'), '取消后残留胶带');
    send('down', 4, 95); send('move', 4, 253); send('up', 4, 253);
    get('[data-tape-action="mode"][data-value="test"]').click();
    send('down', 5, 110, 'touch', 110); send('up', 5, 110, 'touch', 110);
    check(covered(), '掌根误揭');
    send('down', 6, 140); send('down', 7, 310); send('up', 7, 310); send('up', 6, 140);
    check(covered(), '双指误揭');
    send('down', 8, 140); send('up', 8, 140);
    check(!covered(), '轻点未揭晓');
    send('down', 9, 140); send('up', 9, 140);
    check(covered(), '轻点未盖回');
    send('down', 10, 140); send('move', 10, 190); send('up', 10, 190);
    send('down', 11, 210, 'pen'); send('up', 11, 210, 'pen');
    check(covered(), '平移或触控笔误揭');
    get('[data-tape-action="mode"][data-value="write"]').click();
    send('down', 12, 120, 'pen');
    const button = get('[data-tool="tape"]');
    button.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 15, pointerType: 'touch', width: 108, height: 108, bubbles: true }));
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    check(get('[data-tool="pen"].on'), '写字时手掌碰到胶带工具切走了书写模式');
    send('down', 13, 200, 'touch', 105); send('move', 13, 245, 'touch', 105);
    send('move', 12, 230, 'pen'); send('up', 12, 330, 'pen'); send('up', 13, 245, 'touch', 105);
    check(covered() && (await editor.flush()).success, '跨胶带书写或保存失败');
    const rows = await store.queryViewport(canvasId, { minX: 0, minY: 0, maxX: C.PAGE_W, maxY: C.PAGE_H });
    check(rows.length === 1 && rows[0].kind === 'stroke', '吞笔或多笔');
    const [xy] = await ink.recognitionStrokes([rows[0].payload], 10000);
    check(Math.abs(xy.at(-2) - xy[0] - 210) < 1, '胶带截断笔迹');
    const [{ layout }] = await store.listCanvases();
    const exported = async withTapes => {
      const { path: img } = await C.exportCanvas({ ...store, saveExport: result => result }, ink,
        { canvasId, title: '试题', format: 'png', layout, withTapes });
      const image = new Image();
      image.src = URL.createObjectURL(new Blob([img.bytes], { type: 'image/png' }));
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      URL.revokeObjectURL(image.src);
      const rgba = ctx.getImageData(0, 0, image.width, image.height).data;
      return rgba.some((v, i) => i % 4 === 0 && v === 152 && rgba[i + 1] === 227 && rgba[i + 2] === 205);
    };
    check(await exported(true) && !await exported(false), '试题版和答案版导出遮挡有误');
  } finally { editor.destroy(); }
}, { width: 390, height: 844 });

canvasBrowserTest('平移缩放后第一条胶带的拖动预览与落点一致，取消和失去指针捕获不留下记录', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk(), canvasId = 'zoom';
  await store.createCanvas(canvasId, '首条预览');
  const editor = C.mountCanvasEditor(root, { store, ink, canvasId });
  const wet = root.querySelector('.mkc-wet'), tape = () => root.querySelector('.mkc-tape');
  const send = (type, x) => wet.dispatchEvent(new PointerEvent(type, {
    pointerType: 'mouse', pointerId: 6, clientX: x, clientY: 330, bubbles: true, buttons: 1,
  }));
  try {
    editor.locate({ bounds: { minX: 100, minY: 80, maxX: 440, maxY: 300 } });
    root.querySelector('[data-tool=tape]').click();
    send('pointerdown', 310);
    send('pointermove', 430);
    const box = tape().getBoundingClientRect();
    if (Math.abs(box.left - 310) > 1 || Math.abs(box.right - 430) > 1) throw Error('缩放后的首条预览错位');
    send('lostpointercapture', 430);
    if (tape()) throw Error('失去捕获后仍有预览');
    send('pointerdown', 310);
    send('pointermove', 430);
    send('pointerup', 430);
    if (Math.abs(tape().getBoundingClientRect().left - box.left) > 1) throw Error('松手后胶带跳动');
    await editor.flush();
    const [{ layout }] = await store.listCanvases();
    if (layout.tapeLayer.items.length !== 1) throw Error('取消的胶带被保存');
  } finally { editor.destroy(); }
});
