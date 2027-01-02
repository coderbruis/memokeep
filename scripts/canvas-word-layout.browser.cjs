const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('数字和键盘符号按真实墨迹排版，局部擦除、重开和导出的字形一致', async () => {
  const C = window.MemoKeepCanvas;
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  const source = [0, 1].map(i => ({ payload: new Uint8Array(32), z: String(i),
    bounds: { minX: 10 + i * 36, minY: 10, maxX: 40 + i * 36, maxY: 90 } }));
  const make = (text, w, h = 80, size = 80) => {
    const { element } = C.makeWordEntry(source, { x: 10, y: 10, w, h }, {
      text, font: 'zhimangxing', size, bold: true, color: 0x111111ff, style: { weight: 680, outline: 2 },
    });
    return { element, note: C.readNote(element) };
  };
  const digits = make('12', 72);
  await C.loadWordFont(digits.note);
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  function painted(entry) {
    ctx.clearRect(0, 0, 150, 110);
    C.paintLayerNote(ctx, entry);
    const data = ctx.getImageData(0, 0, 150, 110).data;
    let l = 150, r = 0, t = 110, b = 0;
    for (let i = 0; i < data.length / 4; i++) {
      if (data[4 * i + 3] < 32) continue;
      l = Math.min(l, i % 150); r = Math.max(r, i % 150 + 1);
      t = Math.min(t, Math.floor(i / 150)); b = Math.floor(i / 150) + 1;
    }
    const box = C.wordBounds(entry);
    check(r > l && Math.abs(box.minX - l) < 3 && Math.abs(box.maxX - r) < 3 &&
      Math.abs(box.minY - t) < 3 && Math.abs(box.maxY - b) < 3, '显示与擦除范围不符 ' + entry.note.text);
    return { l, r, t, b, w: r - l, h: b - t };
  }
  for (const entry of [make('1', 28), make('2', 43), make('11', 58), digits, make('13', 72)]) {
    const layout = C.wordLayout(entry.note), ink = painted(entry);
    check(layout.weight === 400 && layout.outline > 0 && layout.outline < 1, '合成粗体或描边过重');
    check(ink.h > 74 && ink.b <= 92, '窄数字被压矮或偏离基线 ' + entry.note.text);
  }
  for (let i = 33; i <= 126; i++) {
    const ch = String.fromCharCode(i);
    if (/[a-z0-9]/i.test(ch)) continue;
    const ink = painted(make(ch, 60, 54));
    check(Math.abs(ink.l + ink.r - 80) < 5 && Math.abs(ink.t + ink.b - 74) < 5, ch + ' 没按墨迹居中');
  }
  check(painted(make('-', 44, 8, 8)).w > 24, '无行高参考时横线缩成点');
  check(painted(make('.', 34, 36)).h < 20, '句点被放大到整行');
  const formula = make('1+2', 124);
  const before = C.wordLayout(formula.note);
  const parts = C.eraseWord(formula, b => b.minX < 20 && b.maxX > 20);
  const entry = { element: parts[0].element, note: C.readNote(parts[0].element) };
  const after = C.wordLayout(entry.note);
  check(entry.note.text === '+2' && after.family === C.wordFont('wenkai-lite') &&
    after.scale === before.scale && after.weight === before.weight, '数字分段重开后变形');
  const data = await C.collectStrokes({ queryViewport: async () => [entry.element] });
  const svg = C.toSvg(data);
  check(svg.includes('LXGW WenKai Lite') && svg.includes('font-weight="400"') &&
    svg.includes(' x="' + after.offsets.join(' ') + '"'), 'SVG 字体或字距不一致');
  const n = digits.note;
  check(C.wordLayout({ ...n, handwriting: { font: 'zhimangxing' } }).weight === 600, '旧版粗体被改写');
  check(C.wordLayout({ ...n, handwriting: { ...n.handwriting, font: 'serif' } }).family === C.wordFont('serif'),
    '用户选定的衬线体被覆盖');
});

canvasBrowserTest('窄屏美化标签跟随选框并避让边缘，迟到的结果不清理新标签', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk(), canvasId = 'word-tag';
  const get = s => root.querySelector(s), click = s => get(s).click();
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  const frame = () => new Promise(requestAnimationFrame);
  const jobs = [];
  store.recognizeHandwriting = () => new Promise(resolve => jobs.push(resolve));
  localStorage.setItem('memokeep.canvas.pens', JSON.stringify({ natural:{auto:false,language:'en',font:'serif'} }));
  await store.createCanvas(canvasId, '美化标签');
  const editor = C.mountCanvasEditor(root, { store, ink, canvasId });
  const pen = (type,x,y) => get('.mkc-wet').dispatchEvent(new PointerEvent('pointer'+type, {
    pointerType:'pen', pointerId:2, clientX:x, clientY:y, pressure:.5, bubbles:true, buttons:type === 'up' ? 0 : 1,
  }));
  const tag = () => get('.mkc-beautify-tag');
  const box = () => get('.mkc-sel-box').getBoundingClientRect();
  const select = async y => {
    pen('down',145,y-20); pen('move',205,y+20); pen('up',205,y+20);
    for (let i=0; i<60 && !get('[data-edit=word]'); i++) await frame();
    click('[data-edit=word]');
    check(tag() && getComputedStyle(tag()).pointerEvents === 'none', '标签未出现或挡住了书写');
  };
  try {
    await frame(); await frame();
    for (const y of [285,430]) for (const x of [165,177]) {
      pen('down',x,y-10); pen('move',x+6,y); pen('up',x,y+10);
    }
    await editor.flush();
    click('[data-tool=lasso]'); click('[data-edit=rect]');
    await select(285);
    const start = tag().getBoundingClientRect();
    check(start.bottom < box().top && Math.abs(start.left-box().left) < 2, '标签未贴合选框左上角');
    pen('down',174,285); pen('move',214,325);
    const next = tag().getBoundingClientRect();
    check(Math.abs(next.x-start.x-40) < 1 && Math.abs(next.y-start.y-40) < 1, '标签没有跟随拖动');
    pen('move',345,15);
    const edge = tag().getBoundingClientRect();
    check(edge.left >= 0 && edge.right <= root.clientWidth && edge.top > box().bottom &&
      edge.bottom <= root.clientHeight, '贴边标签被裁切或挡住选区');
    for (const el of root.querySelectorAll('.mkc-corner, .mkc-toolbar, .mkc-edit-bar')) {
      const r = el.getBoundingClientRect();
      check(edge.top >= r.bottom || edge.bottom <= r.top || edge.left >= r.right || edge.right <= r.left,
        '标签被工具栏遮挡 ' + el.className);
    }
    pen('cancel',345,15);
    click('[data-edit=close]');
    check(!tag(), '关闭选框后标签残留');
    await select(430);
    check(jobs.length === 2, '未提交两次独立识别');
    jobs[0]({ text:'Good', confidence:1 });
    for (let i=0; i<60 && !get('[data-note=word]'); i++) await frame();
    check(get('[data-note=word]') && tag() && get('[data-edit=word]').disabled, '前一任务结束时误清新选区反馈');
    jobs[1]({ text:'Good', confidence:1 });
    check((await editor.flush()).success && !tag(), '成功后标签未清理');
  } finally { editor.destroy(); }
}, {width:375,height:720});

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
  const dry = get('.mkc-dry').getContext('2d'), fillText = dry.fillText, positions = [];
  dry.fillText = function (ch, x, y) {
    if (ch === 'H' && this.getTransform().e < 500 * this.canvas.width / root.clientWidth) positions.push(x);
    return fillText.call(this, ch, x, y);
  };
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
    while (!get('[data-id=word1]')) { check(performance.now() < deadline, '识别词未挂载'); await frame(); }
    const data = await C.collectStrokes(store, ink, canvasId);
    await frame();
    const layout = data.notes.find(n => n.x === 300).layout;
    check(positions.length >= 2 && Math.abs(positions[1] - positions[0] - layout.offsets[1]) < .01, '重开后丢失字距');
    check(C.toSvg(data).includes(' x="0 ' + layout.offsets[1] + '"'), 'SVG 字距不一致');
    const last = get('[data-id=word1]').getBoundingClientRect();
    check(last.width > 48 && Math.abs(data.bounds.maxX - last.right) < 1, '超宽字被裁切');
    click('[data-tool=eraser]'); click('[data-tool=eraser]');
    const size = get('[data-s=esize]');
    size.value = 4; size.dispatchEvent(new Event('input', { bubbles: true }));
    editor.closePops();
    check((await tap(450, 350)).length === 2, '原框中心留白误删');
    const left = await tap(305, 392);
    check(left.length === 2 && left.some(e => C.readNote(e).text === 'H' && e.bounds.minX > 320), '笔画擦应只擦左边的 H');
    click('[data-act=undo]'); check((await rows()).length === 2, '撤销后未恢复');
    click('[data-mode=partial]');
    const right = await tap(last.right - 3, 392);
    check(right.length === 2 && right.some(e => C.readNote(e).text === 'H' && e.bounds.minX === 700), '精确擦应只擦原框外的末字');
    click('[data-mode=lasso]');
    send('down', 298, 380); send('move', 316, 380); send('move', 316, 401); send('up', 298, 401);
    const kept = await rows();
    check(kept.length === 2 && kept.every(e => C.readNote(e)?.text === 'H'), '圈擦没有使用左下角字形范围');
  } finally { editor.destroy(); }
});

canvasBrowserTest('连笔整段逐字擦除，保留原位、撤销原笔、重开后继续擦除和导出', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk(), canvasId = 'word-fragments';
  const get = selector => root.querySelector(selector), click = s => get(s).click();
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const frame = () => new Promise(requestAnimationFrame);
  const text = '字迹美化橡皮擦', x = 310, y = 305, h = 38;
  await document.fonts.load('400 100px "LXGW WenKai Lite"', text);
  const [stroke] = await ink.commit({ tool:0, color:0x123456ff, width:2, flags:0 },
    new Float64Array([310,310,.5,0,0,0,568,340,.5,0,0,80]), 1, 0);
  const source = { payload: stroke.bytes, z: '1', bounds: { minX:309, minY:309, maxX:569, maxY:341 } };
  const word = C.makeWordEntry([source], { x, y, w:265, h },
    { text, font:'wenkai-lite', color:0x123456ff, size:h, spacing:2, style:{outline:1, slant:.04} }).element;
  await store.createCanvas(canvasId, '整段连笔');
  await store.applyOps(canvasId, [{ op:'add', element:{...word, elementId:'original', version:'1@test'} }]);
  const mount = () => C.mountCanvasEditor(root, { store, ink, canvasId, cards: { list: () => [] } });
  let editor = mount();
  const rows = async () => {
    check((await editor.flush()).success, '保存失败');
    await frame(); await frame();
    const all = await store.queryViewport(canvasId, {minX:0,minY:0,maxX:1000,maxY:800});
    return all.sort((a,b) => a.bounds.minX - b.bounds.minX);
  };
  const glyphs = elements => elements.flatMap(e => {
    const note = C.readNote(e), t = C.wordLayout(note);
    return Array.from(note.text, (ch, i) => ({ ch,
      x: e.bounds.minX + t.x + t.offsets[i] * t.scale * t.matrix[0],
      y: e.bounds.minY + t.y, scale: t.scale, matrix:t.matrix.join(',') }));
  });
  const original = glyphs([word]);
  const verify = (elements, indices) => {
    const now = glyphs(elements);
    check(now.length === indices.length, '剩余字数错误 ' + now.map(p => p.ch).join(''));
    indices.forEach((k,i) => {
      const a = original[k], b = now[i];
      check(a.ch === b.ch && Math.abs(a.x-b.x) < .01 && Math.abs(a.y-b.y) < .01 &&
        a.scale === b.scale && a.matrix === b.matrix, '擦除影响相邻字 ' + a.ch);
    });
  };
  const send = (type, i, dx = 0, dy = 0) => get('.mkc-wet').dispatchEvent(new PointerEvent('pointer'+type, {
    pointerType:'pen', pointerId:7, clientX:original[i].x + 50 * original[i].scale + dx,
    clientY:y + h / 2 + dy, pressure:.5, buttons:type === 'up' ? 0 : 1, bubbles:true,
  }));
  const eraser = mode => {
    click('[data-tool=eraser]'); click('[data-mode='+mode+']');
    const size = get('[data-s=esize]');
    size.value = 4; size.dispatchEvent(new Event('input', {bubbles:true}));
    editor.closePops();
  };
  try {
    for (let i=0; i<80 && !get('[data-note=word]'); i++) await frame();
    eraser('stroke');
    send('down',2); send('move',3); send('up',3);
    const parts = await rows();
    verify(parts, [0,1,4,5,6]);
    check(parts.length === 2 && parts.every(e => !C.readNote(e).handwriting.strokes.length), '跨字连笔不应复制到残段');
    click('[data-act=undo]');
    const undo = await rows();
    check(undo.length === 1 && String(undo[0].payload) === String(word.payload), '未一步恢复完整原迹');
    click('[data-act=redo]');
    verify(await rows(), [0,1,4,5,6]);
    editor.destroy(); editor = mount();
    for (let i=0; i<80 && !get('[data-note=word]'); i++) await frame();
    verify(await rows(), [0,1,4,5,6]);
    eraser('partial');
    send('down',3); send('up',3);
    verify(await rows(), [0,1,4,5,6]);
    send('down',5); send('up',5);
    verify(await rows(), [0,1,4,6]);
    click('[data-mode=lasso]');
    send('down',0,-7,-7); send('move',0,7,-7); send('move',0,7,7); send('move',0,-7,7); send('up',0,-7,-7);
    verify(await rows(), [1,4,6]);
    const data = await C.collectStrokes(store, ink, canvasId), svg = C.toSvg(data);
    check(!/[字美化皮]/.test(svg) && ['迹','橡','擦'].every(ch => svg.includes(ch)), 'SVG 导出残留已擦文字');
    check((await C.toPng(data)).blob.size > 200, '残段位图导出失败');
    click('[data-act=undo]');
    verify(await rows(), [0,1,4,6]);
    click('[data-tool=lasso]');
    send('down',1); send('up',1);
    await rows();
    check(get('.mkc-word-pop.on [data-format=correct]') && !get('.mkc-word-pop.on [data-format=restore]'),
      '启用制卡时套索轻点应能改字，跨字连笔不应提供整段还原');
  } finally { editor.destroy(); }
});

canvasBrowserTest('识别宿主首字吸附方格，切换保留手写后逐笔美化并可撤销', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk(), canvasId = 'word-mode';
  const paper = { kind: 'grid', spacing: 24, background: '#FFFDF8', guide: '#D9D3C4' };
  const get = selector => root.querySelector(selector), click = selector => get(selector).click();
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  let calls = 0;
  store.recognizeHandwriting = async () => { calls++; return { text: '工', confidence: 1 }; };
  localStorage.setItem('memokeep.canvas.pens', JSON.stringify({ natural: { auto: true, snap: 100, language: 'zh', font: 'serif' } }));
  await store.createCanvas(canvasId, '美化方式', paper);
  const editor = C.mountCanvasEditor(root, { store, ink, canvasId, paper });
  const pen = (type, x, y) => get('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type, {
    pointerType: 'pen', pointerId: 2, clientX: x, clientY: y, pressure: .5, bubbles: true, buttons: type === 'up' ? 0 : 1,
  }));
  const rows = async () => {
    check((await editor.flush()).success, '保存失败');
    return store.queryViewport(canvasId, { minX: -1000, minY: -1000, maxX: 2000, maxY: 2000 });
  };
  try {
    await rows();
    for (const [a, b, x, y] of [[305, 300, 337, 300], [320, 300, 320, 329], [300, 329, 341, 329]]) {
      pen('down', a, b); pen('move', (a + x) / 2, (b + y) / 2); pen('up', x, y);
    }
    const [word] = await rows();
    check(word?.kind === 'note' && calls === 1, '未识别整字');
    const bottom = Math.max(...C.readNote(word).handwriting.strokes.map(s => s.bounds.maxY));
    check(word.bounds.maxY === Math.round(bottom / 24) * 24 && bottom !== word.bounds.maxY, '首字未吸附纸张');
    click('[data-act=writing]'); click('[data-act=pen-natural]'); click('[data-beautify=ink]');
    const strength = get('[data-natural=strength]');
    check(strength.offsetWidth && !get('[data-natural=snap]').offsetWidth, '未切换手写设置');
    strength.value = 68; strength.dispatchEvent(new Event('input', { bubbles: true }));
    editor.closePops();
    pen('down', 250, 450);
    for (let x = 255; x < 450; x += 5) pen('move', x, 450 + (x % 10 ? 1 : -1));
    pen('up', 450, 450);
    const stroke = (await rows()).find(e => e.kind === 'stroke');
    check(stroke?.payload[0] === 2 && stroke.payload[1] === 68 && calls === 1, '未按指定强度保留手写');
    click('[data-act=undo]');
    const remaining = await rows();
    check(remaining.length === 1 && remaining[0].elementId === word.elementId, '撤销影响了先前的转字结果');
  } finally { editor.destroy(); }
});

canvasBrowserTest('单字候选、覆盖重写、涂抹删除均独立撤销，重开和导出复用自然字形', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk(), canvasId = 'word-correction';
  const get = selector => root.querySelector(selector), click = selector => get(selector).click();
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  const frame = () => new Promise(requestAnimationFrame);
  const opts = { store, ink, canvasId };
  let calls = 0;
  store.recognizeHandwriting = async () => ++calls === 1
    ? { text: '人人', candidates: ['入人', '大人', '从人'], confidence: 1 }
    : { text: '木', candidates: ['本', '术'], confidence: 1 };
  localStorage.setItem('memokeep.canvas.pens', JSON.stringify({ natural: { auto: true, language: 'zh', font: 'serif' } }));
  await store.createCanvas(canvasId, '纠错');
  let editor = C.mountCanvasEditor(root, opts);
  const send = (target, type, x, y) => target.dispatchEvent(new PointerEvent('pointer' + type, {
    pointerType: 'pen', pointerId: 3, clientX: x, clientY: y, pressure: .5, bubbles: true, buttons: type === 'up' ? 0 : 1,
  }));
  const stroke = (target, points) => points.forEach(([x,y], i) =>
    send(i ? get('.mkc-wet') : target, i === 0 ? 'down' : i === points.length - 1 ? 'up' : 'move', x, y));
  const rows = async () => {
    check((await editor.flush()).success, '写入失败');
    await frame(); await frame();
    const all = await store.queryViewport(canvasId, { minX: -1000, minY: -1000, maxX: 2000, maxY: 2000 });
    return all.sort((a, b) => a.bounds.minX - b.bounds.minX);
  };
  const button = row => get('[data-id="' + row.elementId + '"][data-note=word]');
  const texts = rows => rows.map(row => C.readNote(row)?.text || row.kind).join('');
  try {
    await rows();
    for (const x of [310, 366]) {
      stroke(get('.mkc-wet'), [[x+18,300],[x+15,319],[x,338]]);
      stroke(get('.mkc-wet'), [[x+17,308],[x+24,322],[x+37,338]]);
    }
    const original = await rows(), [first, other] = original;
    check(texts(original) === '人人' && original.length === 2, '未按字分开 ' + texts(original));
    const shape = row => C.wordLayout(C.readNote(row)).matrix.join(' ');
    const transform = shape(first);
    check(transform !== shape(other), '重字缺少变化');
    const data = await C.collectStrokes(store, ink, canvasId);
    check(data.notes.every(n => C.toSvg(data).includes('matrix(' + n.layout.matrix.join(' ') + ')')), '矢量导出缺少字形变换');
    const png = await C.toPng(data);
    check(png.blob.size > 200 && png.blob.type === 'image/png', '自然字形 PNG 导出失败');
    editor.destroy(); editor = C.mountCanvasEditor(root, opts);
    const reopened = await rows();
    for (let i = 0; i < 60 && !button(first); i++) await frame();
    check(button(first) && shape(reopened[0]) === transform, '重开后字形变化');
    const bounds = button(first).getBoundingClientRect();
    const px = bounds.left + bounds.width / 2, py = bounds.top + bounds.height / 2;
    const start = document.elementFromPoint(px, py);
    check(start === get('.mkc-wet'), '字内落笔应直接到画布');
    send(start, 'down', px, py);
    send(get('.mkc-wet'), 'up', px, py);
    button(first).click();
    const dotted = await rows();
    check(!get('.mkc-word-pop.on'), '书写轻点被候选框拦截');
    check(dotted.some(e => e.kind === 'stroke'), '书写轻点未保留原笔 ' + texts(dotted));
    click('[data-act=undo]');
    check(texts(await rows()) === '人人', '轻点撤销影响原文');
    click('[data-tool=lasso]');
    stroke(get('.mkc-wet'), [[px,py],[px,py]]);
    await rows();
    check(root.querySelectorAll('[data-candidate]').length === 3, '套索点选未显示候选');
    click('[data-candidate="入"]');
    const corrected = await rows();
    check(texts(corrected) === '入人' && corrected[1].elementId === other.elementId, '候选改错字');
    click('[data-act=undo]');
    const undo = await rows();
    check(texts(undo) === '人人', '撤销候选失败');
    click('[data-tool=pen]');
    const over = (row, points) => {
      const node = button(row), b = node.getBoundingClientRect();
      const path = points.map(([x,y]) => [b.left + x * b.width, b.top + y * b.height]);
      stroke(document.elementFromPoint(...path[0]), path);
    };
    over(undo[0], [[.1,.2],[.5,.3],[.85,.85]]);
    const rewritten = await rows();
    check(texts(rewritten) === '木人' && rewritten[1].elementId === other.elementId, '覆盖重写失败 ' + texts(rewritten));
    click('[data-act=undo]');
    const before = await rows();
    check(texts(before) === '人人', '重写撤销残留笔画');
    over(before[0], [[.05,.25],[.95,.35],[.05,.48],[.95,.6],[.05,.75]]);
    const after = await rows();
    check(after.length === 1 && after[0].elementId === other.elementId && calls === 2, '涂抹误删或送识别 ' + texts(after) + calls);
    click('[data-act=undo]');
    const restored = await rows();
    check(texts(restored) === '人人', '涂抹撤销失败');
    click('[data-tool=lasso]');
    button(restored[0]).click(); click('[data-format=correct]');
    get('[data-choices] input').value = '入'; click('[data-format=confirm]');
    const manual = await rows();
    check(texts(manual) === '入人', '手工修正未保存');
    button(manual[0]).click(); click('[data-format=restore]');
    const inkRows = await rows();
    check(inkRows.length === 3 && inkRows[2].elementId === other.elementId, '局部还原影响邻字');
    click('[data-tool=pen]');
    const last = button(other), r = last.getBoundingClientRect();
    const path = [[r.right-1, r.top+3], [r.right+1, r.top+r.height/2], [r.right+3, r.bottom-3]];
    const edge = document.elementFromPoint(...path[0]);
    check(edge === get('.mkc-wet'), '紧贴末字边缘的起笔被占位框挡住');
    stroke(edge, path);
    last.click();
    const continued = await rows();
    check(!get('.mkc-word-pop.on') && continued.length > inkRows.length &&
      continued.some(e => e.elementId === other.elementId && String(e.payload) === String(other.payload)), '贴边续写误改了上一个字或出现弹窗');
  } finally { editor.destroy(); }
});

canvasBrowserTest('分两次美化的单字与紧写词重开后仍同高同底，导出保持行高', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), canvasId = 'continue-writing';
  const paper = { ...C.DEFAULT_PAPER, kind: 'lines', spacing: 40 };
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const text = ['字', '大小'];
  store.recognizeHandwriting = async () => ({ text: text.shift(), confidence: 1 });
  localStorage.setItem('memokeep.canvas.pens', JSON.stringify({ natural: {
    auto: true, uniform: true, language: 'zh', font: 'wenkai-lite', snap: 80,
  } }));
  await store.createCanvas(canvasId, '续写字号', paper);
  const opts = { store, ink: C.canvasInk(), canvasId, paper };
  let editor = C.mountCanvasEditor(root, opts);
  const rows = async () => {
    check((await editor.flush()).success, '保存失败');
    const all = await store.queryViewport(canvasId, { minX:-1000, minY:-1000, maxX:2000, maxY:2000 });
    return all.sort((a,b) => a.bounds.minX - b.bounds.minX);
  };
  const draw = (x, y, w, h) => {
    for (const [type, dx, dy] of [['down',0,0], ['move',w,h/2], ['up',0,h]]) {
      root.querySelector('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type, {
        pointerType:'pen', pointerId:2, clientX:x+dx, clientY:y+dy, pressure:.5, bubbles:true, buttons:type === 'up' ? 0 : 1,
      }));
    }
  };
  try {
    await rows();
    draw(310, 300, 27, 28);
    const [first] = await rows();
    check(C.readNote(first)?.text === '字', '第一批未独立保存');
    editor.destroy();
    editor = C.mountCanvasEditor(root, opts);
    for (let i = 0; i < 90 && !root.querySelector('.mkc-note-word'); i++) await new Promise(requestAnimationFrame);
    check(root.querySelector('.mkc-note-word'), '重开后未加载前段文字');
    draw(346, 291, 34, 47);
    const all = await rows();
    check(all.length === 2 && all[0].elementId === first.elementId && C.readNote(all[1])?.text === '大小', '续写误改了前文');
    const entries = all.map(element => ({ element, note: C.readNote(element) }));
    await Promise.all(entries.map(e => C.loadWordFont(e.note)));
    const [a,b] = entries.map(C.wordBounds);
    check(a.maxX < b.minX && Math.abs(a.minY-b.minY) < .01 && Math.abs(a.maxY-b.maxY) < .01, '前后两批墨迹未对齐');
    const data = await C.collectStrokes({ queryViewport: async () => all });
    check(data.notes.every(n => Math.abs(n.layout.height - entries[0].note.size) < .01), '导出时连笔被压矮');
  } finally { editor.destroy(); }
});

canvasBrowserTest('横线纸上四个紧写汉字同高同底且不碰字，四倍放大结束后点击范围保持对齐', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  root.classList.add('mkc');
  root.innerHTML = '<div class="mkc-notes"><div class="mkc-words-world"></div><div class="mkc-notes-world"></div><canvas class="mkc-notes-ink"></canvas></div>';
  const ctx = { root, view: { x:0, y:0, z:1 }, cache:new Map(), visible:[], width:740, height:350,
    paper: { kind:'lines', spacing:30 }, readJson: () => ({}) };
  const notes = C.mountNotes(ctx);
  ctx.wordBounds = notes.wordBounds;
  const line = C.writingLine(ctx, { uniform:true, snap:80 });
  for (const [i, text] of Array.from('字迹美化').entries()) {
    const b = { x:9 + 17*i, y:[10,13,9,12][i], w:[17,13,16,18][i], h:[20,17,22,21][i] };
    const { box } = line.place(b, text), { style } = C.penTraits(b, null, [{}], 0, false, false);
    const entry = C.makeWordEntry([{ payload:new Uint8Array(30), z:'s'+i,
      bounds:{ minX:b.x, minY:b.y, maxX:b.x+b.w, maxY:b.y+b.h } }], box, { style, font:'serif', text, color:255, size:box.h });
    line.append(entry);
    entry.element.elementId = 'id'+i; entry.element.version = 1;
    ctx.cache.set(entry.element.elementId, entry); ctx.visible.push(entry);
  }
  notes.render();
  await document.fonts.ready;
  const world = root.querySelector('.mkc-words-world');
  const observer = new MutationObserver(() => {});
  observer.observe(world, { attributes:true, subtree:true, childList:true });
  for (const [x, y, z] of [[56, -12, 1.371], [-8, 27, 4]]) {
    Object.assign(ctx.view, { x, y, z });
    notes.moveGesture(ctx.visible);
    const first = world.querySelector('.mkc-note-word'), before = first.getBoundingClientRect();
    notes.render();
    const after = first.getBoundingClientRect();
    check(Math.abs(before.left - after.left) < .5 && Math.abs(before.top - after.top) < .5, '松手后美化字跳动');
    check(Math.abs(after.left - (x + ctx.visible[0].element.bounds.minX * z)) < .5, '文字和画布缩放不同步');
    check(observer.takeRecords().every(r => r.target === world), '仅改变倍率时逐字改写了点击范围');
  }
  observer.disconnect();
  check(new DOMMatrix(world.style.transform).a === 4, '停稳后点击范围倍率错误');
  let right = -Infinity;
  for (const entry of ctx.visible) {
    const b = notes.wordBounds(entry);
    check(Math.abs(b.maxY - 30) < .01 && Math.abs(b.minY - 10) < .01, '同一行出现字号或基线漂移');
    check(b.minX > right, '相邻墨迹重叠');
    right = b.maxX;
    const button = world.querySelector('[data-id="' + entry.element.elementId + '"]');
    check(Math.abs(button.getBoundingClientRect().height - 80) < .5, '点击范围仍是原始大小');
  }
  notes.destroy();
});

canvasBrowserTest('默认文楷重字按笔势错切，轻重笔在编辑器、SVG 和实际导出的 PNG 中有区别', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  await document.fonts.load('400 100px "LXGW WenKai Lite"', '人');
  root.classList.add('mkc');
  root.innerHTML = '<div class="mkc-notes"><div class="mkc-words-world"></div><div class="mkc-notes-world"></div><canvas class="mkc-notes-ink"></canvas></div>';
  const ctx = { root, view:{ x:0, y:0, z:1 }, cache:new Map(), visible:[], width:740, height:350, readJson: () => ({}) };
  const notes = C.mountNotes(ctx), line = C.writingLine(ctx, { uniform:true });
  try {
    const ink = [];
    for (const [i, pressure] of [.1, .95].entries()) {
      const x = 10 + 115 * i, b = { x, y:10, w:100, h:100 };
      const source = [{ payload:new Uint8Array(30), z:String(i), bounds:{ minX:x, minY:10, maxX:x+100, maxY:110 } }];
      const { box, previousSlant } = line.place(b, '人');
      const raw = [x+48,10,pressure,0,0,0, x+35,105,pressure,0,0,200];
      const { style } = C.penTraits(b, [{ raw }], source, 0, false, true, previousSlant);
      const entry = C.makeWordEntry(source, box, { text:'人', font:'wenkai-lite', size:100, color:255, style });
      Object.assign(entry.element, { elementId:'word'+i, version:1 });
      ctx.cache.set(entry.element.elementId, entry);
      ctx.visible.push(entry);
      line.append(entry);
      const data = await C.collectStrokes({ queryViewport:async () => [entry.element] });
      const t = data.notes[0].layout;
      check(t.width <= box.w && Math.abs(t.height - box.h) < .001 && Math.abs(t.matrix[2]) < .07, '超出原字框');
      const svg = C.toSvg(data);
      if (i) check(svg.includes('stroke-width="' + style.outline + '"'), 'SVG 缺少压感描边');
      const png = await C.toPng(data, { scale:2, background:'#ffffff', margin:4 });
      const image = await createImageBitmap(png.blob);
      const canvas = document.createElement('canvas');
      canvas.width = image.width; canvas.height = image.height;
      const g = canvas.getContext('2d');
      g.drawImage(image, 0, 0);
      image.close();
      const pixels = g.getImageData(0, 0, canvas.width, canvas.height).data;
      let sum = 0;
      for (let k = 0; k < pixels.length; k += 4) sum += 255 - pixels[k];
      ink.push(sum);
    }
    check(ink[0] > 0 && ink[1] > ink[0] * 1.1, '重笔墨量没有增加 ' + ink);
    notes.render();
    check(root.querySelectorAll('.mkc-note-word').length === 2, '未显示两个字');
    const paint = document.createElement('canvas').getContext('2d');
    for (const entry of ctx.visible) {
      const t = C.wordLayout(C.readNote(entry.element));
      let outline = 0, matrix;
      paint.fillText = () => { matrix = paint.getTransform(); };
      paint.strokeText = () => { outline = paint.lineWidth; };
      C.paintLayerNote(paint, entry);
      check(Math.abs(outline - t.outline) < .001, '显示与导出笔宽不一致');
      check(Math.abs(matrix.a / matrix.d - t.matrix[0]) < .001 && Math.abs(matrix.c / matrix.d - t.matrix[2]) < .001,
        '重开后笔势不一致');
    }
    const shear = entry => C.wordLayout(entry.note).matrix[2];
    check(Math.abs(shear(ctx.visible[0]) - shear(ctx.visible[1])) > .015, '重字只有宽度不同');
  } finally { notes.destroy(); }
});

canvasBrowserTest('已美化单字补点复用原笔，邻字不变，撤销、重做和重开后仍可完整恢复', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk(), canvasId = 'word-local-repair';
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  const get = s => root.querySelector(s);
  const frame = () => new Promise(requestAnimationFrame);
  const calls = [];
  store.inkModel = { context:true, chinese:{} };
  store.recognizeInk = async ({strokes, timed}) => {
    calls.push([strokes.length,timed]);
    const text = timed ? '大人' : '犬';
    return {rankings:{original:[text],review:[text]}};
  };
  store.recognizeHandwriting = async () => ({ accepted:false });
  localStorage.setItem('memokeep.canvas.pens', JSON.stringify({natural:{auto:true,language:'zh',font:'serif'}}));
  await store.createCanvas(canvasId, '局部补笔');
  const opts = {store, ink, canvasId};
  let editor = C.mountCanvasEditor(root, opts);
  const rows = async () => {
    check((await editor.flush()).success, '保存失败');
    await frame(); await frame();
    const all = await store.queryViewport(canvasId, {minX:-1000,minY:-1000,maxX:2000,maxY:2000});
    return all.sort((a,b) => a.bounds.minX - b.bounds.minX);
  };
  const draw = (target, points) => points.forEach(([x,y], i) => {
    const type = i === 0 ? 'down' : i === points.length - 1 ? 'up' : 'move';
    (i ? get('.mkc-wet') : target).dispatchEvent(new PointerEvent('pointer'+type, {
      pointerType:'pen',pointerId:3,clientX:x,clientY:y,pressure:.5,bubbles:true,buttons:type === 'up' ? 0 : 1,
    }));
  });
  const button = e => get('[data-note=word][data-id="' + e.elementId + '"]');
  try {
    await rows();
    draw(get('.mkc-wet'), [[310,315],[330,315],[349,315]]);
    for (const x of [310,366]) {
      draw(get('.mkc-wet'), [[x+18,300],[x+15,319],[x,338]]);
      draw(get('.mkc-wet'), [[x+17,308],[x+24,322],[x+37,338]]);
    }
    const [first, neighbor] = await rows();
    check(C.readNote(first)?.text === '大' && C.readNote(neighbor)?.text === '人', '原文未分成两字');
    const target = button(first), b = target.getBoundingClientRect();
    const extra = [[.64,.12],[.72,.19],[.80,.26]].map(([x,y])=>[b.left+x*b.width,b.top+y*b.height]);
    draw(document.elementFromPoint(...extra[0]), extra);
    const changed = await rows();
    check(changed.length === 2 && C.readNote(changed[0])?.text === '犬', '未重识别 ' + JSON.stringify(calls));
    check(changed[1].elementId === neighbor.elementId, '意外改写邻字');
    check(calls.length === 2 && calls[1][0] === 4 && !calls[1][1], '补笔没有复用原始 3 笔');
    get('[data-act=undo]').click();
    const undo = await rows();
    check(undo.length === 2 && C.readNote(undo[0])?.text === '大', '撤销时残留补笔');
    get('[data-act=redo]').click();
    await rows();
    editor.destroy(); editor = C.mountCanvasEditor(root, opts);
    const reopened = await rows();
    check(C.readNote(reopened[0])?.text === '犬', '重开后未保留补笔结果');
    for (let i=0; i<60 && !button(reopened[0]); i++) await frame();
    get('[data-tool=lasso]').click();
    button(reopened[0]).click();
    get('[data-format=restore]').click();
    const restored = await rows();
    check(restored.filter(e => e.kind === 'stroke').length === 4 && restored.length === 5, '未还原全部原笔');
  } finally { editor.destroy(); }
});

canvasBrowserTest('双指缩放时美化长词与普通笔迹共用同一帧，松手前后字宽、位置和点击范围一致', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk(), canvasId = 'zoom-word';
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  const frame = () => new Promise(requestAnimationFrame);
  const text = '左侧工具栏的橡皮擦';
  await document.fonts.load('400 100px "LXGW WenKai Lite"', text);
  const [stroke] = await ink.commit({ tool:0, color:0x2040ffff, width:4, flags:0 },
    new Float64Array([350,358,.5,0,0,0,620,358,.5,0,0,75]), 1, 0);
  const source = { kind:'stroke', payload:stroke.bytes, z:'0', bounds:{minX:346,minY:354,maxX:624,maxY:362} };
  const word = C.makeWordEntry([source], {x:350,y:310,w:270,h:30},
    {text, font:'wenkai-lite', color:0xe00000ff, size:30, style:{outline:1, slant:.02}}).element;
  const layout = C.wordLayout(C.readNote(word));
  await store.createCanvas(canvasId, '缩放回归');
  await store.applyOps(canvasId, [source,word].map((e,i) => ({op:'add',element:{...e,elementId:'z'+i,version:'1@test'}})));
  const editor = C.mountCanvasEditor(root,{store,ink,canvasId});
  const wet = root.querySelector('.mkc-wet'), dry = root.querySelector('.mkc-dry');
  const button = () => root.querySelector('[data-note=word][data-id="z1"]');
  const pair = (type, span, cx = 500) => {
    for (const id of [1,2]) wet.dispatchEvent(new PointerEvent('pointer'+type, {
      pointerType:'touch', pointerId:id, clientX:cx+(id===1 ? -span : span)/2, clientY:340,
      width:12, height:12, bubbles:true, cancelable:true, buttons:type==='up'?0:1
    }));
  };
  function pixels() {
    const dpr = dry.width / root.clientWidth;
    const {data,width} = dry.getContext('2d').getImageData(0,0,dry.width,dry.height);
    const m = new DOMMatrix(dry.style.transform || undefined);
    const red = [Infinity,-Infinity], blue = [Infinity,-Infinity];
    for (let i=0;i<data.length;i+=4) {
      const bounds = data[i] > data[i+2]+100 ? red : data[i+2] > data[i]+100 ? blue : null;
      if (!bounds) continue;
      const x = (i/4 % width) / dpr * m.a + m.e;
      bounds[0] = Math.min(bounds[0],x); bounds[1] = Math.max(bounds[1],x);
    }
    check(red[1]>red[0] && blue[1]>blue[0], '普通笔迹和美化字没有一起绘制');
    const box = button().getBoundingClientRect();
    const right = box.left + layout.width * box.width / 270;
    check(Math.abs(red[0]-box.left)<5 && Math.abs(red[1]-right)<5, '字形偏离点击范围 '+[...red,box.left,right]);
    return [...red,...blue];
  }
  try {
    const until = performance.now()+3500;
    while (!button() || root.querySelector('.mkc-ovl').width !== C.PAGE_W) {
      check(performance.now()<until,'测试画布尚未就绪'); await frame();
    }
    const initial = pixels();
    for (const [from,to,cx] of [[400,188,500],[188,596,524],[596,400,500]]) {
      pair('down',from);
      pair('move',(from+to)/2,(500+cx)/2); await frame();
      pair('move',to,cx); await frame();
      const moving = pixels();
      check(root.classList.contains('mkc-gesturing'), '未进入捏合');
      if (to === 596) {
        // 大幅放大后保持双指按住，覆盖中途按半分辨率重画，再松手恢复全分辨率的过程。
        const deadline = performance.now() + 1500;
        while (new DOMMatrix(dry.style.transform).a !== 2) {
          check(performance.now() < deadline, '停顿后未重绘手势预览'); await frame();
        }
        const held = pixels();
        check(held.every((edge,i)=>Math.abs(edge-moving[i])<5), '按住时文字或原笔跳动 '+[moving,held]);
      }
      pair('up',to,cx); await frame(); await frame();
      const final = pixels();
      check(final.every((edge,i)=>Math.abs(edge-moving[i])<5),'松手时文字或原笔跳动 '+[moving,final]);
      check(Math.abs((final[1]-final[0])/(final[3]-final[2]) - (initial[1]-initial[0])/(initial[3]-initial[2])) < .04,
        '美化字与普通笔迹比例变化');
      const r = button().getBoundingClientRect();
      check(Math.abs(r.width-270*to/400)<1, '缩放未到目标倍率 '+[r.width,to/400]);
      check(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===wet,'缩放后文字挡住了起笔');
    }
    root.querySelector('[data-tool=lasso]').click();
    button().click();
    root.querySelector('.mkc-word-pop [data-note-delete]').click();
    check((await editor.flush()).success, '删除后保存失败');
    await frame(); await frame();
    check(!button(), '删除后仍能点选美化字');
    const pixelsAfter = dry.getContext('2d').getImageData(0,0,dry.width,dry.height).data;
    for (let i=0;i<pixelsAfter.length;i+=4) {
      if (pixelsAfter[i]>pixelsAfter[i+2]+100) throw Error('删除后画布残留美化字');
    }
  } finally { editor.destroy(); }
});

canvasBrowserTest('美化未回包时同一支笔连续书写，漏抬笔能恢复，原笔先落盘且旧结果不覆盖', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function until(test, msg) {
    for (let i = 0; i < 80; i++) { if (await test()) return; await sleep(20); }
    throw Error(msg);
  }
  for (const preserveInk of [false, true]) {
    const store = C.createMemoryCanvasStore(), canvasId = 'resume-' + preserveInk;
    const ink = C.canvasInk(), restyle = ink.restyle;
    let release, calls = 0;
    const slow = new Promise(resolve => { release = resolve; });
    store.recognizeHandwriting = () => ++calls === 1 ? slow : { text: 'Good', confidence: 1 };
    if (preserveInk) ink.restyle = (...args) => ++calls === 1 ? slow : restyle(...args);
    localStorage.setItem('memokeep.canvas.pens', JSON.stringify({ natural: { auto: true, preserveInk, language: 'en', font: 'serif' } }));
    await store.createCanvas(canvasId, '续写');
    const editor = C.mountCanvasEditor(root, { store, ink, canvasId });
    const pen = (type, x, y) => root.querySelector('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type, {
      pointerType: 'pen', pointerId: 2, clientX: x, clientY: y, pressure: .5, bubbles: true, buttons: type === 'up' ? 0 : 1,
    }));
    const rows = () => store.queryViewport(canvasId, { minX: -1000, minY: -1000, maxX: 3000, maxY: 3000 });
    try {
      await sleep(100);
      pen('down', 340, 390); pen('move', 347, 400); pen('up', 340, 410);
      await until(() => calls === 1, '首笔未启动美化');
      pen('down', 352, 390); pen('move', 359, 410);
      // 模拟系统丢失 pointerup，下一笔复用 Pencil 的 pointerId。
      pen('down', 364, 390); pen('move', 371, 400); pen('up', 364, 410);
      await until(async () => (await rows()).length === 3, '识别未回包时，续写未独立落盘 ' + preserveInk);
      await until(() => calls >= 2 && editor.unsavedCount === 0, '新一轮仍在等待旧任务 ' + preserveInk);
      release(preserveInk ? [] : { text: 'Late', confidence: 1 });
      check((await editor.flush()).success, '续写后不能保存');
      const result = await rows();
      if (preserveInk) check(result.length === 3 && result.every(e => e.payload[0] === 2), '原迹美化丢笔');
      else {
        const note = C.readNote(result[0]);
        check(result.length === 1 && note?.text === 'Good' && note.handwriting.strokes.length === 3, '旧识别覆盖新笔');
      }
    } finally { release(null); ink.restyle = restyle; editor.destroy(); }
  }
});
