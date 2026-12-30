const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('胶带入口沿用抬笔保护，掌根变宽不切工具、不误删或制卡', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk(), canvasId = 'touch';
  const get = s => root.querySelector(s);
  const check = (ok, message) => { if (!ok) throw Error(message); };
  function send(el, type, pointerType, x, y, width) {
    el.dispatchEvent(new PointerEvent('pointer' + type, {
      pointerId: pointerType === 'pen' ? 1 : 2, pointerType, clientX: x, clientY: y,
      width, height: width, pressure: .5, buttons: type === 'up' ? 0 : 1, bubbles: true, cancelable: true,
    }));
  }
  function stroke(y) {
    const wet = get('.mkc-wet');
    send(wet, 'down', 'pen', 300, y, 1);
    send(wet, 'move', 'pen', 360, y, 1);
    send(wet, 'up', 'pen', 420, y, 1);
  }
  function tap(selector, grows = false) {
    const el = get(selector);
    check(el && !el.disabled, '按钮不可用 ' + selector);
    send(el, 'down', 'touch', 300, 200, 36);
    if (grows) send(el, 'move', 'touch', 301, 200, 110);
    send(el, 'up', 'touch', 301, 200, 1);
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
  }
  let saves = 0;
  await store.createCanvas(canvasId, '自测');
  const editor = C.mountCanvasEditor(root, {
    store, ink, canvasId, info: { canvasId, title: '自测' },
    cards: { list: () => [], topics: () => [], async saveBatch(rows) { saves++; return rows; } },
  });
  try {
    stroke(340);
    tap('[data-tool=tape]');
    check(get('[data-tool=pen].on'), '抬笔后手掌触碰胶带按钮切走了书写工具');
    stroke(390);
    check((await editor.flush()).success, '书写保存失败');
    const rows = await store.queryViewport(canvasId, { minX: 0, minY: 0, maxX: C.PAGE_W, maxY: C.PAGE_H });
    check(rows.length === 2 && !get('.mkc-tape'), '第二笔误画成胶带');
    await new Promise(resolve => setTimeout(resolve, 650));
    tap('[data-tool=tape]', true);
    check(get('[data-tool=pen].on'), '变宽的触点切走了书写工具');
    tap('[data-tool=tape]');
    stroke(340);
    tap('[data-tape-action=remove]', true);
    check(get('.mkc-tape.picked'), '触点变宽后误删胶带');
    tap('[data-tape-action=mode][data-value=test]');
    tap('[data-tape-action=all]', true);
    check(!get('.mkc-tape.revealed'), '触点变宽后误揭晓');
    tap('[data-tape-action=all]');
    check(get('.mkc-tape.revealed'), '抬笔后已打开的面板应可立即轻点');
    tap('[data-tape-action=make]');
    const submit = get('[data-tape-card=save]');
    for (let i = 0; i < 120 && submit.disabled; i++) await new Promise(requestAnimationFrame);
    tap('[data-tape-card=save]', true);
    tap('[data-tape-card=cancel]', true);
    const dialog = get('.mkc-tape-cards');
    check(saves === 0 && dialog.open, '触点变宽后误提交或关闭制卡弹窗');
    tap('[data-tape-card=cancel]');
    check(!dialog.open, '正常点按无法关闭制卡弹窗');
    get('[data-tape-action=mode][data-value=write]').click();
    get('[data-act=layers]').click();
    await new Promise(resolve => setTimeout(resolve, 650));
    tap('[data-layer-action=tape-visible]', true);
    check(!get('.mkc-tape-world').hidden, '图层面板误隐藏胶带');
    tap('[data-layer-action=tape-visible]');
    check(get('.mkc-tape-world').hidden, '图层面板正常点按未隐藏胶带');
  } finally { editor.destroy(); }
});
