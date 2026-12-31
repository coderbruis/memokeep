const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('放大画布后同一条自由套索圈空白、两行美化字和手写编号，抬笔后逐点保留原轮廓', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk(), canvasId = 'free-lines';
  const get = s => root.querySelector(s), click = s => get(s).click();
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  const frame = () => new Promise(requestAnimationFrame);
  await store.createCanvas(canvasId, '跨行圈选', { kind:'lines', background:'#fffdf8', guide:'#d9d3c4', spacing:32 });
  const elements = [];
  for (const [y,text] of [[298,'学习工具的使用'],[385,'当前画布的标题位置']]) {
    const [s] = await ink.commit({ tool:0, color:0x202534ff, width:3, flags:0 },
      new Float64Array([308,y,.5,0,0,0,302,y+16,.5,0,0,40,320,y+27,.5,0,0,80]),1,0);
    const [minX,minY,maxX,maxY] = s.bounds;
    const stroke = { kind:'stroke', z:String(elements.length+1), payload:s.bytes, bounds:{minX,minY,maxX,maxY} };
    const word = C.makeWordEntry([{ ...stroke, z:String(elements.length+2) }], { x:350,y,w:300,h:34 },
      { text, font:'wenkai-lite', size:34, color:0x202534ff }).element;
    elements.push(stroke,word);
  }
  await store.applyOps(canvasId, elements.map((e,i) => ({ op:'add', element:{ ...e, elementId:'s'+i, version:'1@test' } })));
  const board = C.createCanvasBoard(root, { store, cards:{ list:()=>[] } });
  const points = [[250,293],[265,263],[344,251],[478,257],[610,248],[660,265],[653,301],[602,338],
    [644,363],[707,375],[719,406],[702,438],[584,453],[428,449],[317,456],[254,433],[243,397],[267,357],[240,321]];
  const trace = async dy => {
    for (const [i,[x,y]] of points.entries()) {
      const type = !i ? 'down' : i === points.length-1 ? 'up' : 'move';
      get('.mkc-wet').dispatchEvent(new PointerEvent('pointer'+type, { pointerType:'pen', pointerId:3,
        clientX:x, clientY:y+dy, pressure:.5, buttons:type === 'up' ? 0 : 1, bubbles:true }));
    }
    await board.flush(); await frame();
    const line = get('.mkc-edit-preview polyline, .mkc-edit-preview polygon');
    check(line && !get('rect.mkc-sel-box'), '选中文字后，自由套索被换成了矩形');
    const matrix = line.getScreenCTM();
    points.forEach(([x,y],i) => {
      const p = line.points.getItem(i).matrixTransform(matrix);
      check(Math.hypot(p.x-x,p.y-y-dy) < 1, '套索第 '+i+' 个点偏离落笔位置');
    });
    const style = getComputedStyle(line);
    return [style.stroke,style.strokeWidth,style.strokeDasharray].join('/');
  };
  try {
    await board.openById(canvasId);
    for (let i=0; i<90 && root.querySelectorAll('[data-note=word]').length < 2; i++) await frame();
    click('[data-act=zoom-in]');
    await new Promise(resolve => setTimeout(resolve,220));
    click('[data-tool=lasso]'); click('[data-edit=free]');
    const empty = await trace(245);
    check(!get('[data-edit=cut]'), '空白处误选文字');
    click('[data-edit=close]');
    const mixed = await trace(0);
    check(get('[data-edit=cut]') && !get('[data-edit=rot90]'), '没有圈中美化文字');
    check(mixed === empty, '选中文字后虚线样式改变');
  } finally { await board.close(); }
}, { width:1024, height:768 });

canvasBrowserTest('矩形圈选后立即换手指拖动，笔迹跟手，取消与掌根不提交', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk(), canvasId = 'move-ink';
  const get = s => root.querySelector(s), click = s => get(s).click();
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const frame = () => new Promise(requestAnimationFrame);
  await store.createCanvas(canvasId, '拖动');
  const [stroke] = await ink.commit({ tool:0, color:0xe00000ff, width:6, flags:0 },
    new Float64Array([310,315,.5,0,0,0,390,315,.5,0,0,70]), 1, 0);
  const [minX,minY,maxX,maxY] = stroke.bounds;
  await store.applyOps(canvasId, [{ op:'add', element:{ kind:'stroke', elementId:'pen', version:'1@test',
    z:'1', bounds:{minX,minY,maxX,maxY}, payload:stroke.bytes } }]);
  const editor = C.mountCanvasEditor(root, { store, ink, canvasId });
  const send = (type,x,y,pt='pen',size=10) => get('.mkc-wet').dispatchEvent(new PointerEvent('pointer'+type, {
    pointerType:pt, pointerId:pt === 'pen' ? 3 : 4, clientX:x, clientY:y, width:size, height:size,
    pressure:.5, buttons:type === 'up' ? 0 : 1, bubbles:true, cancelable:true,
  }));
  const dry = get('.mkc-dry');
  const red = (x,y) => {
    const k = dry.width / root.clientWidth;
    const [r,g] = dry.getContext('2d').getImageData(x*k, y*k, 1, 1).data;
    return r > g + 90;
  };
  const position = async () => {
    check((await editor.flush()).success, '拖动保存失败');
    await frame(); await frame();
    const rows = await store.queryViewport(canvasId, {minX:0,minY:0,maxX:1000,maxY:800});
    check(rows.length === 1, '移动产生了多余副本');
    return Math.round(rows[0].bounds.minX - minX);
  };
  try {
    for (let i=0; i<90 && !red(350,315); i++) await frame();
    check(red(350,315), '原笔迹未绘制');
    click('[data-tool=lasso]'); click('[data-edit=rect]');
    send('down',290,290); send('move',410,345); send('up',410,345);
    await editor.flush();
    check(get('rect.mkc-sel-box'), '矩形框选没有保留矩形选框');
    send('down',350,315,'touch'); send('move',450,395,'touch');
    await frame(); await frame();
    const preview = red(450,395) && !red(350,315);
    send('up',450,395,'touch');
    check(await position() === 100, '抬笔后首次单指没有移动选区');
    check(preview, '拖动时只有选框移动');
    send('down',450,395); send('move',550,475);
    await frame(); await frame();
    check(red(550,475) && !red(450,395), 'Pencil 拖动预览失败');
    send('cancel',550,475);
    check(await position() === 100 && red(450,395) && !red(550,475), '取消没有还原预览');
    send('down',450,395,'touch',100); send('move',550,475,'touch',100); send('up',550,475,'touch',100);
    check(await position() === 100, '掌根移动了选区');
    send('down',450,395); send('move',550,475);
    get('.mkc-wet').dispatchEvent(new PointerEvent('lostpointercapture', {pointerType:'pen',pointerId:3}));
    check(await position() === 200 && red(550,475), '只有失捕事件时应保留最后的拖动位置');
    send('down',550,475,'touch'); send('move',650,555,'touch',100); send('up',650,555,'touch',100);
    check(await position() === 200, '触点扩大为掌根后没有取消拖动');
    click('[data-act=undo]');
    check(await position() === 100, '失捕导致重复提交');
    click('[data-act=undo]');
    check(await position() === 0, '移动未一次撤销');
  } finally { editor.destroy(); }
});

canvasBrowserTest('自由圈选美化文字及混合笔迹，移动、撤销、重做、重开和恢复原迹', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const store = C.createMemoryCanvasStore(), ink = C.canvasInk(), canvasId = 'move-word';
  const get = s => root.querySelector(s), click = s => get(s).click();
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const frame = () => new Promise(requestAnimationFrame);
  const line = async (x,z) => {
    const [s] = await ink.commit({ tool:0, color:0x123456ff, width:4, flags:0 },
      new Float64Array([x,320,.5,0,0,0,x+60,320,.5,0,0,70]),1,0);
    const [minX,minY,maxX,maxY] = s.bounds;
    return { kind:'stroke', z, bounds:{minX,minY,maxX,maxY}, payload:s.bytes };
  };
  const original = await line(300,'1'), plain = await line(510,'2'), outside = await line(720,'3');
  const word = C.makeWordEntry([original], {x:300,y:300,w:95,h:40},
    {text:'美化',font:'wenkai-lite',size:40,color:0x123456ff,spacing:2,style:{slant:.04}}).element;
  await store.createCanvas(canvasId, '移动美化文字');
  await store.applyOps(canvasId, [word,plain,outside].map((e,i) => ({
    op:'add', element:{...e, elementId:'s'+i, version:'1@test'},
  })));
  const mount = () => C.mountCanvasEditor(root, { store, ink, canvasId, cards:{list:()=>[]} });
  let editor = mount();
  const send = (type,x,y) => get('.mkc-wet').dispatchEvent(new PointerEvent('pointer'+type, {
    pointerType:'pen', pointerId:3, clientX:x, clientY:y, pressure:.5, buttons:type === 'up' ? 0 : 1, bubbles:true,
  }));
  const rows = async () => {
    check((await editor.flush()).success, '保存失败');
    await frame(); await frame();
    const all = await store.queryViewport(canvasId, {minX:0,minY:0,maxX:1000,maxY:800});
    check(all.length === 3 && all.some(e => e.elementId === 's2'), '选区外的笔迹发生变化');
    return all.sort((a,b) => a.bounds.minX - b.bounds.minX);
  };
  const waitWord = async () => { for (let i=0; i<90 && !get('[data-note=word]'); i++) await frame(); };
  const wordAt = (x,y) => {
    const dry = get('.mkc-dry'), k = dry.width / root.clientWidth;
    const pixels = dry.getContext('2d').getImageData(x*k, y*k, 95*k, 40*k).data;
    for (let i=0; i<pixels.length; i+=4) {
      if (pixels[i] < 80 && pixels[i+2] > pixels[i]+40 && pixels[i+3] > 150) return true;
    }
    return false;
  };
  const checkCircle = (cx,cy) => {
    const outline = get('polygon.mkc-sel-box');
    check(outline && !get('rect.mkc-sel-box'), '自由圈选抬笔后变成矩形');
    const local = outline.getScreenCTM().inverse();
    const inside = (x,y) => outline.isPointInFill(new DOMPoint(x,y).matrixTransform(local));
    check(inside(cx-64,cy) && inside(cx,cy+64) && !inside(cx-55,cy-55), '选区没有保留手画圆形');
  };
  const select = async right => {
    const rx = (right-270)/2;
    for (let i=0; i<32; i++) {
      const angle = i*Math.PI/16;
      send(!i ? 'down' : i===31 ? 'up' : 'move',270+rx+rx*Math.cos(angle),320+75*Math.sin(angle));
    }
    await rows();
    check(get('.mkc-sel-box') && !get('.mkc-word-pop.on'), '圈选未获得可拖动的选区');
  };
  const move = async x => {
    send('down',x,320); send('move',x+50,410);
    await frame(); await frame();
    check(wordAt(350,390) && !wordAt(300,300), '美化字没有跟随选框预览');
    send('up',x+50,410);
    return rows();
  };
  try {
    await waitWord(); click('[data-tool=lasso]'); click('[data-edit=free]');
    await select(420);
    checkCircle(345,320);
    send('down',290,265); send('move',310,280);
    check(get('.mkc-edit-preview polyline'), '圆外的空角误拖了选区');
    send('cancel',310,280);
    await select(420);
    const [one,other] = await move(281);
    checkCircle(395,410);
    check(one.bounds.minX === 350 && one.bounds.minY === 390 && other.elementId === 's1', '美化文字未独立移动');
    click('[data-act=undo]');
    check(String((await rows())[0].payload) === String(word.payload), '撤销丢失原迹');
    await select(600);
    const [moved,stroke] = await move(430);
    check(moved.bounds.minY === 390 && Math.round(stroke.bounds.minX - plain.bounds.minX) === 50, '混选没有整体移动');
    click('[data-edit=copy]'); click('[data-edit=paste]'); await editor.flush();
    const copies = await store.queryViewport(canvasId, {minX:0,minY:0,maxX:1000,maxY:800});
    check(copies.length === 5 && copies.filter(e => e.kind === 'note').length === 2, '混选复制丢失内容');
    click('[data-act=undo]'); await rows();
    click('[data-act=undo]');
    check((await rows()).every((e,i) => {
      const before = [word,plain,outside][i];
      return e.bounds.minX === before.bounds.minX && e.bounds.minY === before.bounds.minY &&
        String(e.payload) === String(before.payload);
    }), '混选未一次撤销');
    click('[data-act=redo]'); await rows();
    editor.destroy(); editor = mount(); await waitWord();
    const [saved] = await rows(), note = C.readNote(saved);
    check(saved.bounds.minX === 350 && note.text === '美化' && note.spacing === 2, '重开丢失位置或样式');
    click('[data-tool=lasso]'); send('down',380,410); send('up',380,410); await rows();
    click('[data-format=restore]');
    const [restored] = await rows();
    check(restored.kind === 'stroke' && Math.round(restored.bounds.minY - original.bounds.minY) === 90 &&
      (await ink.hit([{id:'src',bytes:restored.payload}], [380,410], 2)).length === 1, '恢复原迹回到了移动前的位置');
  } finally { editor.destroy(); }
});
