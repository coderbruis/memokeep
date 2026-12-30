const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('大脑图只挂载视口附近节点，保留跨屏曲线，手势和分支拖动中补齐新进入的手写节点', async () => {
  const C = window.MemoKeepCanvas, ink = C.canvasInk(), store = C.createMemoryCanvasStore();
  const root = document.querySelector('#board'), get = s => root.querySelector(s);
  const node = id => get('.mkc-mm-node[data-node="' + id + '"]');
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const frame = () => new Promise(requestAnimationFrame);
  const until = async (ready, message) => {
    const deadline = performance.now() + 3000;
    while (!ready()) { check(performance.now() < deadline, message); await frame(); }
  };
  const [s] = await ink.commit({ tool: 0, color: 0x101010ff, width: 3, flags: 4 },
    new Float64Array([40, 20, .5, 0, 0, 0, 90, 50, .5, 0, 0, 20]), 1, .14);
  const item = (id, parent, x, y, folded = false) => ({
    id, parent, x, y, folded, w: 180, h: 80, title: '', sub: '', color: '#a63a2b', style: 'hand',
    ink: [{ b: C.noteInkBase64(s.bytes), ox: 0, oy: 0 }],
  });
  const far = C.PAGE_W * 6, left = item('left', null, -500, 640), right = item('right', 'left', 2200, 640);
  const element = (elementId, nodes) => {
    const map = { v: 1, layout: 'right', nodes };
    return { elementId, kind: 'mindmap', z: '1', version: '1@test',
      bounds: C.mindMapModel.bounds(map), payload: C.mindMapModel.payload(map) };
  };
  const layout = { pages: Array.from({ length: 8 }, (_, i) => [i - 1, 0]), anchors: [] };
  const elements = [
    element('tree', [item('root', null, 160, 180), item('near', 'root', 550, 280, true),
      item('hidden', 'near', 770, 280), item('next', 'root', 1450, 360), left, right]),
    element('farTree', [item('far', null, far + 200, 320)]),
  ];
  await store.createCanvas('map', '跨页脑图');
  await store.saveBatch('map', { layout, ops: elements.map(element => ({ op: 'add', element })) });
  const paints = [], paint = C.paintMindMapInk;
  C.paintMindMapInk = (canvas, n, ...args) => { paints.push(n.id); return paint(canvas, n, ...args); };
  const editor = C.mountCanvasEditor(root, { canvasId: 'map', store, ink, layout });
  const wet = get('.mkc-wet'), moving = () => root.classList.contains('mkc-gesturing');
  const wheel = (deltaX, deltaY = 0) => wet.dispatchEvent(new WheelEvent('wheel', {
    deltaX, deltaY, ctrlKey: !!deltaY, cancelable: true,
  }));
  const pointer = (target, type, clientX) => target.dispatchEvent(new PointerEvent('pointer' + type, {
    pointerType: 'mouse', pointerId: 1, clientX, clientY: 220, bubbles: true, cancelable: true,
    buttons: type === 'down' || type === 'move' ? 1 : 0,
  }));
  const painted = id => {
    const canvas = node(id)?.querySelector('canvas');
    return canvas && canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
      .data.some((v, i) => i % 4 === 3 && v > 120);
  };
  try {
    await until(() => get('.mkc-ovl').width === 2048, '整板预览未就绪');
    get('[data-tool=mindmap]').click();
    await until(() => painted('root') && painted('near'), '手写节点未画出');
    check(paints.sort().join() === 'near,root' && root.querySelectorAll('.mkc-mm-node').length === 2,
      '不应挂载屏外或折叠节点');
    check([...root.querySelectorAll('.mkc-mm-world path')].some(p => p.getAttribute('d') === C.mindMapEdge(left, right)),
      '两端在屏外的连线被裁掉');
    const original = node('root').querySelector('canvas');
    paints.length = 0;
    pointer(node('root'), 'down', 230);
    pointer(wet, 'move', -380);
    await frame();
    check(node('root') && painted('next') && paints.join() === 'next', '拖出视口的父节点丢失或首次进入的子节点空白');
    pointer(wet, 'cancel', -380);
    await frame();
    check(!node('next') && original.isConnected, '取消拖动未恢复原视图或重建了根节点');

    paints.length = 0;
    pointer(node('root'), 'down', 230);
    pointer(wet, 'up', 230);
    get('[data-mm=style]').click();
    await frame();
    check(node('root').classList.contains('selected') && original.isConnected && !paints.length,
      '更改节点样式不应重绘相同原迹或丢失选择');
    wheel(0, -Math.log(1.25) / .01);
    await frame();
    check(moving() && !paints.length, '缩放中重复绘制已有位图');
    await until(() => !moving(), '缩放未结束');
    check(paints.sort().join() === 'near,root' && original.isConnected && original.width === 450,
      '缩放结束应只更新屏内位图分辨率');
    wheel(1400);
    await frame();
    check(moving() && painted('next') && !node('hidden') && original.isConnected, '同一棵树内平移时节点空白或丢失折叠、选择');
    wheel(far * 1.25 - 1400);
    await frame();
    check(moving() && painted('far') && !node('next'), '跨过预取区后没有在手势内补齐独立脑图');
    await until(() => !moving(), '跨页未结束');
    check(painted('far') && paints.filter(id => id === 'far').length === 1, '松手后远页节点消失或重复绘制');
  } finally { C.paintMindMapInk = paint; editor.destroy(); }
});
