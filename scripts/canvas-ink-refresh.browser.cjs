const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('顶栏撤销和重做随本次编辑、当前图层和重开画布分别置灰', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore();
  const root = document.querySelector('#board'), get = s => root.querySelector(s);
  const board = C.createCanvasBoard(root, { store });
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const button = act => get('[data-slot=history] [data-act=' + act + ']');
  const expect = (undo, redo) => {
    for (const [act, enabled] of [['undo', undo], ['redo', redo]]) {
      const b = button(act);
      check(b.disabled === !enabled && (Number(getComputedStyle(b).opacity) < .5) === !enabled,
        act + ' 应' + (enabled ? '可用' : '置灰且禁用'));
    }
  };
  const write = y => {
    for (const [type, x] of [['down', 300], ['move', 360], ['up', 420]]) {
      get('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type, { pointerType: 'pen', pointerId: 2,
        clientX: x, clientY: y, pressure: .5, buttons: type === 'up' ? 0 : 1, bubbles: true }));
    }
  };
  const layer = (id, action) => get('[data-layer-id=' + id + '] [data-layer-action=' + action + ']').click();
  await store.createCanvas('history', '撤销和重做');
  try {
    await board.openById('history');
    expect(false, false);
    write(310);
    expect(true, false);
    button('undo').click(); await board.flush();
    expect(false, true);
    button('redo').click(); await board.flush();
    expect(true, false);
    write(360); await board.flush();
    button('undo').click(); await board.flush();
    expect(true, true);
    get('[data-act=layers]').click();
    layer('fix', 'select'); expect(false, false);
    layer('answer', 'select'); expect(true, true);
    layer('answer', 'toggleLock'); expect(false, false);
    layer('answer', 'toggleLock'); expect(true, true);
    get('[data-layer-action=close]').click();
    write(410); await board.flush();
    expect(true, false);
    await board.close();
    await board.openById('history');
    expect(false, false);
    button('undo').click(); button('redo').click(); await board.flush();
    const rows = await store.queryViewport('history', { minX: 0, minY: 0, maxX: 1024, maxY: 768 });
    check(rows.length === 2, '重开后旧笔迹被修改');
  } finally { await board.close(); }
}, { width: 1024, height: 768 });

canvasBrowserTest('混合内容只追加新笔，便利贴独立绘制，橡皮空擦不清屏', async () => {
  const C = window.MemoKeepCanvas, ink = C.canvasInk(), store = C.createMemoryCanvasStore();
  const root = document.querySelector('#board'), get = selector => root.querySelector(selector);
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const frame = () => new Promise(requestAnimationFrame);
  await store.createCanvas('mixed', '混合书写');
  const [diagonal] = await ink.commit({ tool: 0, color: 0x101010ff, width: 2, flags: 4 },
    new Float64Array([140, 220, .5, 0, 0, 0, 560, 700, .5, 0, 0, 100]), 1, .14);
  const [minX, minY, maxX, maxY] = diagonal.bounds;
  const note = (id, x, y, style) => ({ elementId: id, kind: C.NOTE_KIND, z: '1', version: '1@test',
    bounds: { minX: x, minY: y, maxX: x + 170, maxY: y + 120 },
    payload: new TextEncoder().encode(JSON.stringify({ v: 1, style, mode: 'ink', text: '', w: 170, h: 120 })) });
  const elements = [{ elementId: 'diag', z: '0', kind: 'stroke', version: '1@test',
    bounds: { minX, minY, maxX, maxY }, payload: diagonal.bytes }, note('sticky', 100, 500, 'plain'), note('text', 400, 100, 'textbox')];
  await store.applyOps('mixed', elements.map(element => ({ op: 'add', element })));
  const ed = C.mountCanvasEditor(root, { ink, store, canvasId: 'mixed' });
  const wet = get('.mkc-wet'), dry = get('.mkc-dry').getContext('2d'), sticky = get('.mkc-notes-ink').getContext('2d');
  const event = (type, x, y, el = wet) => el.dispatchEvent(new PointerEvent('pointer' + type, {
    pointerType: 'pen', pointerId: 11, clientX: x, clientY: y, pressure: .5, bubbles: true, cancelable: true,
    buttons: type === 'up' ? 0 : 1,
  }));
  const settle = async () => {
    check((await ed.flush()).success, '写入尚未完成');
    await frame(); await frame();
  };
  const rows = () => store.queryViewport('mixed', { minX: 0, minY: 0, maxX: 768, maxY: 1024 });
  try {
    const deadline = performance.now() + 3000;
    while (!get('.mkc-note')) { check(performance.now() < deadline, '便利贴未加载'); await frame(); }
    await settle();
    let clears = 0, paths = 0, notePaths = 0;
    const clear = dry.clearRect.bind(dry), fill = dry.fill.bind(dry), noteFill = sticky.fill.bind(sticky);
    dry.clearRect = (...args) => { clears++; clear(...args); };
    dry.fill = (...args) => { if (args[0] instanceof Path2D) paths++; fill(...args); };
    sticky.fill = (...args) => { if (args[0] instanceof Path2D) notePaths++; noteFill(...args); };
    for (const y of [300, 320, 340, 360]) {
      event('down', 300, y); event('move', 360, y); event('up', 420, y);
      await settle();
    }
    check(!clears && paths === 4 && (await rows()).length === 7, '文字或便签阻断了增量落笔');
    for (const y of [556, 576, 596]) {
      event('down', 130, y, get('.mkc-note-plain')); event('move', 160, y); event('up', 190, y);
      await settle();
    }
    const saved = (await rows()).find(e => e.elementId === 'sticky');
    check(C.readNote(saved).ink.length === 3 && notePaths === 3, '贴内笔画漏画或重复绘制');
    for (const y of [556, 576, 596]) check(sticky.getImageData(320, 2 * y, 1, 1).data[3], '新增贴内笔画覆盖旧笔迹');
    check(!clears && paths === 4, '贴内落笔重画了主画布');

    // 第四笔尚未解码就拖动便签，保存时要保留原来的局部坐标。
    const render = ink.render;
    let release, decoding;
    const gate = new Promise(resolve => { release = resolve; });
    const ready = new Promise(resolve => { decoding = resolve; });
    ink.render = async (...args) => { decoding(); await gate; return render(...args); };
    const noteEl = get('.mkc-note-plain');
    event('down', 130, 584, noteEl); event('move', 160, 584); event('up', 190, 584);
    await ready;
    const head = document.elementFromPoint(160, 512);
    check(head.closest('.mkc-note-head') && getComputedStyle(wet).zIndex === '2', '等待解码时预览消失或挡住便签');
    const blank = document.elementFromPoint(360, 400);
    check(ed.canStartInk({ target: blank, clientX: 360, clientY: 400 }), '等待解码时空白区无法落笔');
    event('down', 160, 512, head);
    event('move', 360, 512, noteEl); event('up', 360, 512, noteEl);
    event('down', 360, 400, blank); event('move', 380, 400, blank); event('up', 400, 400, blank);
    ink.render = render;
    release();
    await settle();
    const moved = (await rows()).find(e => e.elementId === 'sticky');
    const lines = C.readNote(moved).ink;
    check(moved.bounds.minX === 300 && lines.length === 4 && lines[3].ox === 100, '拖动后新笔迹被裁到贴外');
    check(sticky.getImageData(720, 1168, 1, 1).data[3], '移动后的便签缺少最后一笔');
    check((await rows()).length === 8, '便签等待解码吞掉了下一笔');

    // 在斜线包围框内移动，实际未命中，检查 Worker 确实处理了候选。
    get('[data-tool=eraser]').click();
    await settle();
    clears = paths = 0;
    for (const op of ['hit', 'erase']) {
      if (op === 'erase') get('[data-mode=partial]').click();
      await settle();
      let calls = 0;
      const run = ink[op];
      ink[op] = (...args) => { calls++; return run(...args); };
      event('down', 465, 270); event('move', 475, 270); event('up', 480, 270);
      await settle();
      check(calls && !clears && !paths && (await rows()).length === 8, '空擦重复清屏或误删 ' + op);
      ink[op] = run;
    }
    event('down', 350, 320); event('up', 350, 320);
    await settle();
    check(clears && (await rows()).length > 8, '空擦后没有切开实际命中的笔画');
  } finally { ed.destroy(); }
});

canvasBrowserTest('保存中缩放不叠色，连续书写不反复清空湿墨，撤销重做保留顺序', async () => {
  const C = window.MemoKeepCanvas, ink = C.canvasInk(), store = C.createMemoryCanvasStore();
  const root = document.querySelector('#board'), get = selector => root.querySelector(selector);
  const frame = () => new Promise(requestAnimationFrame);
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const paper = { kind: 'plain', background: '#fffdf8' };
  await store.createCanvas('slow', '慢保存');
  const ed = C.mountCanvasEditor(root, { ink, store, canvasId: 'slow', paper });
  const wet = get('.mkc-wet'), dry = get('.mkc-dry').getContext('2d'), ctx = wet.getContext('2d');
  const pen = y => {
    for (const [type, x] of [['down', 300], ['move', 360], ['up', 420]]) {
      wet.dispatchEvent(new PointerEvent('pointer' + type, { pointerType: 'pen', pointerId: 2,
        clientX: x, clientY: y, pressure: .5, buttons: type === 'up' ? 0 : 1, bubbles: true, cancelable: true }));
    }
  };
  const rows = async () => {
    check((await ed.flush()).success, '保存失败');
    await frame(); await frame();
    return store.queryViewport('slow', { minX: 0, minY: 0, maxX: 768, maxY: 1024 });
  };
  let release, started;
  const ready = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const save = store.saveBatch.bind(store);
  store.saveBatch = async (...args) => { started(); await gate; return save(...args); };
  try {
    get('[data-tool=highlighter]').click();
    await frame(); await frame();
    pen(310);
    await ready;
    get('[data-act=zoom-in]').click();
    await frame(); await frame();
    const sample = () => [...dry.getImageData(708, 524, 1, 1).data].join(',');
    const before = sample();
    check(before !== [...dry.getImageData(708, 380, 1, 1).data].join(','), '未采到荧光笔');
    let fullClears = 0;
    const clear = ctx.clearRect.bind(ctx);
    ctx.clearRect = (x, y, w, h) => {
      if (!x && !y && w >= wet.clientWidth && h >= wet.clientHeight) fullClears++;
      clear(x, y, w, h);
    };
    for (const y of [380, 410, 440, 470]) pen(y);
    release();
    const saved = await rows();
    check(saved.length === 5 && !fullClears, '慢写入吞笔或重复清屏');
    check(sample() === before, '保存回执重复叠色');
    ed.setPaper(paper);
    await frame();
    check(sample() === before, '增量绘制与完整画面颜色不同');
    const last = saved.at(-1);
    get('[data-act=undo]').click();
    const undone = await rows();
    check(undone.length === 4 && !undone.some(e => e.elementId === last.elementId), '慢写入撤销顺序错误');
    get('[data-act=redo]').click();
    const restored = await rows();
    check(restored.length === 5 && C.noteInkBase64(restored.at(-1).payload) === C.noteInkBase64(last.payload),
      '重做改变了笔迹');
  } finally { release(); ed.destroy(); }
}, { width: 768, height: 1004 });

canvasBrowserTest('长艺术钢笔抬笔即斜移捏合，识别和保存交错返回仍同步，松手立即续写', async () => {
  const C = window.MemoKeepCanvas, ink = C.canvasInk(), root = document.querySelector('#board');
  const frame = () => new Promise(requestAnimationFrame), get = selector => root.querySelector(selector);
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const wait = async (ready, message) => {
    const deadline = performance.now() + 3500;
    while (!ready()) { check(performance.now() < deadline, message); await frame(); }
  };
  for (const recognitionFirst of [true, false]) {
    const store = C.createMemoryCanvasStore(), canvasId = 'pinch-' + recognitionFirst;
    await store.createCanvas(canvasId, canvasId);
    localStorage.setItem('memokeep.canvas.pens', JSON.stringify({ current: 'calligraphy',
      natural: { auto: true, language: 'zh', font: 'serif' } }));
    let recognize, calls = 0;
    store.recognizeHandwriting = () => {
      if (++calls === 1) return { text: '工', confidence: 1 };
      if (calls === 2) return new Promise(resolve => { recognize = () => resolve({ text: '工', confidence: 1 }); });
      return null;
    };
    const ed = C.mountCanvasEditor(root, { store, ink, canvasId, paper: { kind: 'plain', background: '#ffffff' } });
    const wet = get('.mkc-wet'), dry = get('.mkc-dry'), ctx = dry.getContext('2d'), wctx = wet.getContext('2d');
    let time = 0, release;
    const send = (type, id, x, y) => {
      const event = new PointerEvent('pointer' + type, { pointerId: id, pointerType: id === 3 ? 'pen' : 'touch',
        clientX: x, clientY: y, width: 12, height: 12, pressure: .5, buttons: type === 'up' ? 0 : 1,
        bubbles: true, cancelable: true });
      Object.defineProperty(event, 'timeStamp', { value: time += 4 });
      wet.dispatchEvent(event);
    };
    const pair = (type, x, y, z) => {
      send(type, 1, x - 120 * z, y);
      send(type, 2, x + 120 * z, y);
    };
    const write = y => {
      for (const [a,b,x,t] of [[305,y,337,y],[320,y,320,y+29],[300,y+29,341,y+29]]) {
        send('down', 3, a, b); send('move', 3, (a+x)/2, (b+t)/2); send('up', 3, x, t);
      }
    };
    try {
      await wait(() => get('.mkc-ovl').width === C.PAGE_W, '未生成整板预览');
      write(180);
      check((await ed.flush()).success, '首字美化失败');
      await wait(() => get('[data-note=word]'), '首字未显示');
      write(270);
      await wait(() => recognize, '第二字未开始识别');
      const original = get('[data-note=word]').getBoundingClientRect();
      // 在真实笔画交给 Worker 前阻塞草稿，保证一笔湿墨和三笔原迹同时在场。
      const gate = new Promise(resolve => { release = resolve; });
      let staged, saved = false, clears = 0, tipFills = 0;
      store.stageStroke = input => { staged = input; return gate; };
      const save = store.saveBatch.bind(store);
      store.saveBatch = async (id, batch) => {
        const result = await save(id, batch);
        if (batch.ops.some(op => op.element?.elementId === staged.elementId)) saved = true;
        return result;
      };
      send('down', 3, 240, 390);
      for (let x = 241; x < 460; x++) {
        send('move', 3, x, 390);
        if (x === 365 || x === 425) await frame(); // 跨过实时笔尖的 144 点边界
      }
      send('up', 3, 460, 390);
      check(staged?.style.tool === C.TOOL.ART_PEN && staged.raw.length > 144 * 6, '未触发长艺术钢笔路径');
      const longId = staged.elementId;
      const clear = ctx.clearRect.bind(ctx), fill = wctx.fill.bind(wctx);
      ctx.clearRect = (...args) => { clears++; clear(...args); };
      wctx.fill = (...args) => { tipFills++; fill(...args); };
      // 直接检查显示位置的墨迹，交接后干墨层可能已换成半分辨率基准。
      const inkAt = (x, y) => {
        const rect = dry.getBoundingClientRect();
        const px = (x - rect.left) * dry.width / rect.width, py = (y - rect.top) * dry.height / rect.height;
        return ctx.getImageData(px - 1, py - 1, 3, 3).data.some((v, i, pixels) =>
          i % 4 === 0 && v < 180 && pixels[i + 3] > 100);
      };
      const move = async (x, y, z) => {
        pair('move', x, y, z);
        await frame();
        const word = get('[data-note=word]').getBoundingClientRect();
        check(Math.abs(word.x - x - (original.x - 320) * z) < .5 &&
          Math.abs(word.y - y - (original.y - 340) * z) < .5, '美化字点击区错位');
        check(get('.mkc-zoom-text').textContent === Math.round(100 * z) + '%', '捏合倍率回跳');
        check(inkAt(x, y - 70 * z), '待识别原笔未随手势移动');
        if (saved) {
          check(inkAt(x, y + 50 * z), '交接后的艺术钢笔未随手势移动');
          return;
        }
        for (const layer of [wet, dry]) {
          const m = new DOMMatrix(layer.style.transform);
          check(Math.abs(m.a - z) < .001 && Math.abs(320 * m.a + m.e - x) < .1 &&
            Math.abs(340 * m.d + m.f - y) < .1, '墨迹脱离双指锚点 ' + layer.className);
        }
      };
      pair('down', 320, 340, 1);
      await move(335, 325, 1.3);
      if (recognitionFirst) recognize();
      await move(350, 310, 1.4);
      await move(355, 330, 1.2);
      check(!clears && !tipFills && wctx.getImageData(640, 780, 1, 1).data[3], '手势重画或丢失待提交笔迹');
      release();
      await wait(() => saved && clears, '未在手势中交接干墨');
      if (!recognitionFirst) recognize();
      await move(360, 355, .9);
      await move(360, 380, .8);
      check(clears === 1 && !tipFills && !wctx.getImageData(640, 780, 1, 1).data[3], '重复绘制或残留湿墨');
      pair('up', 360, 380, .8);
      check(!dry.style.transform && !wet.style.transform && dry.width === root.clientWidth * 2, '松手未恢复高清画面');
      send('down', 3, 424, 500); send('move', 3, 440, 500); send('up', 3, 456, 500);
      check((await ed.flush()).success, '续写未保存');
      const rows = await store.queryViewport(canvasId, { minX: 0, minY: 0, maxX: C.PAGE_W, maxY: C.PAGE_H });
      check(rows.length === 6 && rows.filter(e => e.kind === 'note').length === 1 &&
        rows.some(e => e.elementId === longId), '迟到识别覆盖原迹、重复落笔或漏笔');
      const [xy] = await ink.recognitionStrokes([rows.find(e => e.elementId === staged.elementId).payload], 100);
      check(Math.abs(xy[0] - 400) < .1 && Math.abs(xy[1] - 490) < .1 && Math.abs(xy.at(-2) - 440) < .1,
        '松手后的续笔坐标不正确');
      check(inkAt(360, 420) && !inkAt(320, 390), '长笔丢失或原位残影');
    } finally { recognize?.(); release?.(); ed.destroy(); }
  }
}, { width: 768, height: 1004 });

canvasBrowserTest('待解码笔迹跟随滚动，穿过定位标记的荧光笔保持遮挡顺序', async () => {
  const C = window.MemoKeepCanvas, ink = C.canvasInk(), store = C.createMemoryCanvasStore();
  const root = document.querySelector('#board'), get = selector => root.querySelector(selector);
  const frame = () => new Promise(requestAnimationFrame);
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const layout = { pages: [[0, 0]], anchors: [{ id: 'a', wx: 390, wy: 300, z: 1 }] };
  const paper = { kind: 'plain', background: '#fffdf8' };
  await store.createCanvas('projection', '定位点');
  await store.saveBatch('projection', { layout, ops: [] });
  const ed = C.mountCanvasEditor(root, { canvasId: 'projection', ink, store, layout, paper });
  const wet = get('.mkc-wet'), dry = get('.mkc-dry').getContext('2d');
  let release, decoding;
  const gate = new Promise(resolve => { release = resolve; });
  const ready = new Promise(resolve => { decoding = resolve; });
  const render = ink.render;
  ink.render = async (...args) => { decoding(); await gate; return render(...args); };
  try {
    get('[data-tool=highlighter]').click();
    await frame(); await frame();
    for (const [type, x] of [['down', 300], ['move', 360], ['up', 470]]) {
      wet.dispatchEvent(new PointerEvent('pointer' + type, {
        pointerType: 'pen', pointerId: 1, clientX: x, clientY: 300, pressure: .5, bubbles: true, cancelable: true,
      }));
    }
    await ready;
    const scroll = deltaY => wet.dispatchEvent(new WheelEvent('wheel', { deltaY, cancelable: true }));
    scroll(100);
    await frame(); await frame();
    check(wet.getBoundingClientRect().top === -100, '滚动中未交接的笔画留在原地');
    scroll(-100);
    const deadline = performance.now() + 2000;
    while (root.classList.contains('mkc-gesturing')) {
      check(performance.now() < deadline, '滚动未结束');
      await frame();
    }
    release();
    check((await ed.flush()).success, '滚动后保存失败');
    await frame(); await frame();
    check(!wet.style.transform, '交接后预览仍有偏移');
    const pixels = () => dry.getImageData(750, 570, 60, 60).data;
    const before = pixels();
    ed.setPaper(paper);
    await frame(); await frame();
    const after = pixels();
    check(before.every((v, i) => Math.abs(v - after[i]) < 4), '增量笔迹覆盖了定位标记');
  } finally { release(); ed.destroy(); }
}, { width: 768, height: 1004 });
