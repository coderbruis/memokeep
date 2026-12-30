const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('胶带制卡按实际快照坐标遮挡，按同一组稳定 ID 去重，保留主题和原题定位', async () => {
  const C = window.MemoKeepCanvas, root = document.getElementById('board');
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const wait = async predicate => {
    for (let i = 0; i < 150; i++) {
      if (predicate()) return;
      await new Promise(requestAnimationFrame);
    }
    throw Error('等待制卡操作超时 ' + root.querySelector('.mkc-tape-cards [role=status]').textContent);
  };
  root.className = 'mkc';
  const items = [
    { id: 'first', x: -710, y: -830, w: 106, h: 50, color: 0, starred: true },
    { id: 'second', x: -425, y: -830, w: 110, h: 50, color: 1 },
  ];
  const info = { canvasId: 'paper', title: '测验', generation: 2 };
  const rows = [{ id: 'old', canvasSource: { canvasId: 'paper', generation: 1, tapes: [items[0]] } }];
  let fail = true, calls = 0, located;
  const cards = {
    list: () => rows, topics: () => [{ label: '物理', value: 'folder:physics' }],
    async saveBatch(inputs) {
      calls++;
      if (fail) throw Error('保存失败');
      const saved = inputs.map((row, i) => ({ ...row, id: calls + '-' + i }));
      rows.push(...saved);
      return saved;
    },
  };
  const ctx = {
    root, layers: C.createCanvasLayers({}), view: { x: 0, y: 0, z: 1 }, width: 390, height: 844,
    tapes: { locate(source) { located = source; return true; } }, toast() {},
    store: { queryViewport: async () => [{ kind: 'stroke', elementId: 'answers', z: '1',
      bounds: { minX: -725, minY: -818, maxX: -226, maxY: -800 } }] },
    ink: { render: async () => [{ polygon: [-725, -818, -226, -818, -226, -800, -725, -800], color: 255, tool: 'pen' }] },
  };
  const ui = C.mountTapeCards(ctx, { cards, info, flush: async () => ({ success: true }) });
  const modal = root.querySelector('dialog'), control = name => modal.querySelector('[data-tape-card="' + name + '"]');
  const status = () => modal.querySelector('[role=status]').textContent;
  const ready = () => wait(() => !control('save').disabled);
  const click = key => control(key).click();
  const canvas = control('zoom');
  ui.open(items, ['first', 'second']);
  await ready();
  check(ui.active && modal.getBoundingClientRect().width <= 390, '手机宽度应容纳弹窗');
  check(control('save').textContent.includes('1 张'), '合并制卡');
  click('whole');
  await ready();
  click('split');
  await ready();
  check(control('save').textContent.includes('2 张'), '拆分制卡');
  click('zoom');
  check(canvas.parentElement.classList.contains('expanded'), '可放大遮挡图');
  const sample = (el, t) => el.getContext('2d').getImageData(
    (t.x + .2 * t.w) * el.width, (t.y + .4 * t.h) * el.height, 1, 1).data[0];
  const copy = document.createElement('canvas');
  copy.width = canvas.width; copy.height = canvas.height;
  copy.getContext('2d').drawImage(canvas, 0, 0);
  click('side');
  click('save'); click('save');
  await wait(() => status().includes('保存失败'));
  check(ui.active && calls === 1, '存储失败应保留表单，连点不得重复提交');
  fail = false; click('save');
  await wait(() => !ui.active);
  check(rows.length === 3 && calls === 2, '两张卡片同批保存');
  const [a, b] = rows.slice(1), one = a.canvasSource.tapes[0], two = b.canvasSource.tapes[0];
  check(a.topic === 'folder:physics' && a.canvasSource.generation === 2 && one.id === 'first' && two.id === 'second', '元数据和主题');
  check(a.canvasSource.bounds.minX === -768 && a.canvasSource.bounds.maxY === 0, '负坐标的整页范围');
  check(sample(copy, one) === 152 && sample(copy, two) === 215, '正面遮住两处，灰色标记非目标空');
  for (const [card, target, other] of [[a, one, two], [b, two, one]]) {
    const image = new Image(); image.src = card.dataUrl; await image.decode();
    copy.getContext('2d').drawImage(image, 0, 0);
    check(sample(copy, target) === 0 && sample(copy, other) === 215, '答案快照只揭晓本卡目标');
  }
  ui.open(items, ['first', 'second']);
  await ready();
  click('split');
  await wait(() => status().includes('已跳过 2 张'));
  check(control('save').disabled, '重复制卡不写入');
  click('merge');
  await ready();
  click('save');
  await wait(() => !ui.active);
  const merged = rows[3].canvasSource;
  check(merged.bounds.minY > -1024 && merged.bounds.maxY < 0 && merged.tapes.length === 2, '局部截取保留全部目标');
  const toolbar = document.createElement('div');
  toolbar.className = 'mkc-toolbar';
  root.append(toolbar);
  const list = C.mountCanvasCards(ctx, { cards, info, button: document.createElement('button'),
    tools: { tool: 'pen', selectTool(name) { this.tool = name; list.toolChanged(); } },
    locate: ({ cardId }) => list.locateTape(cardId), prepare() {}, layout: () => ({ pages: [[-1, -1]] }) });
  check(list.hasTape('first') && list.hasTape('second'), '反查本画布已制卡胶带');
  list.toggle();
  check(root.querySelectorAll('.mkc-card-group').length === 1, '同一区域的胶带卡片归为一组');
  check(!root.querySelector('[data-card-action="compare"],[data-card-action="another"]'), '不允许用普通快照覆盖胶带卡片');
  root.querySelector('[data-card-action="jump"][data-id="' + b.id + '"]').click();
  check(located === b.canvasSource, '卡片列表同区域第二张回跳对应胶带');
  check(list.locateTape(a.id) && located === a.canvasSource, '按目标胶带定位，不能沿用另一张同范围卡片');
  check(!list.locateTape('old'), '不回跳失效代次');
  check(!root.querySelector('.mkc-card-frame'), '不叠加会拦截原胶带的卡框');
  rows.splice(1);
  list.refresh();
  check(!list.hasTape('first') && !list.hasTape('second'), '删卡后清除关联');
  list.destroy(); ui.destroy();
}, { width: 390, height: 844 });

canvasBrowserTest('原页难点制卡，移动后按编号回跳，删除后回到快照范围', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore();
  const get = selector => document.querySelector(selector);
  const click = selector => get(selector).click();
  const frame = () => new Promise(requestAnimationFrame);
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const first = { id: 'a', x: 100, y: 331, w: 110, h: 52, color: 0 };
  const second = { ...first, id: 'b', x: 238, color: 2 };
  const layout = (other, hidden = false) => store.setLayout('c', {
    layers: [{ id: 'answer', name: '作答', visible: !hidden }],
    pages: [[0, 0], [1, 0]], anchors: [], tapeLayer: { visible: true, locked: false, items: [first, other] },
  });
  await store.createCanvas('c', '测验');
  await layout(second);
  await store.applyOps('c', [{ op: 'add', element: {
    elementId: 'text', version: '1', z: '1', kind: 'note',
    bounds: { minX: 100, minY: 330, maxX: 640, maxY: 430 },
    payload: new TextEncoder().encode(JSON.stringify({ text: '落体速度与高度的关系', style: 'textbox', w: 540, h: 100 })),
  } }]);
  const rows = [];
  const board = C.createCanvasBoard(get('#board'), { store, cards: {
    list: () => rows, topics: () => [{ label: '未分类', value: '' }],
    async saveBatch(inputs) {
      rows.push(...inputs.map((input, i) => ({ ...input, id: 'card' + i })));
      return rows;
    },
  } });
  check(await board.openById('c'), '打开画布');
  await frame();
  click('[data-tool=tape]');
  click('[data-tape-action=star][data-value=b]');
  click('.mkc-tp-foot [data-tape-action=make]');
  const save = get('[data-tape-card=save]');
  for (let i = 0; i < 180 && save.disabled; i++) await frame();
  check(!save.disabled, '真实画布生成快照失败 ' + get('.mkc-tape-cards [role=status]').textContent);
  save.click();
  await frame();
  const card = rows[0], masks = card?.canvasSource.tapes;
  check(rows.length === 1 && masks.length === 1 && masks[0].id === 'b' && masks[0].index === 2, '仅默认选中当前页的星标难点');
  check(get('[data-tape-action=toggle][data-value=b]').textContent.includes('已制卡'), '保存后难点关联卡片');
  check(await board.close(), '关闭画布');

  const moved = { ...second, x: C.PAGE_W + 180, y: 80 };
  await layout(moved);
  check(await board.openById('c'), '重开画布');
  await frame();
  click('[data-act=cards]');
  click('.mkc-card-question + [data-card-action=jump]');
  await frame();
  const focused = get('.mkc-tape.located');
  check(focused && parseFloat(focused.style.left) === moved.x && !focused.classList.contains('revealed'), '跨页移动后按原编号高亮，保持遮挡');
  const center = () => {
    const view = get('.mkc-wet').getBoundingClientRect();
    const matrix = new DOMMatrix(getComputedStyle(get('.mkc-tape-world')).transform);
    return { x: (view.width / 2 - matrix.e) / matrix.a, y: (view.height / 2 - matrix.f) / matrix.d };
  };
  check(Math.abs(center().x - moved.x - moved.w / 2) < 2, '卡片面板应定位到移动后的胶带');
  check(await board.close(), '关闭画布');

  await layout({ ...second, id: 'replacement' }, true);
  check(await board.openById('c', { cardId: card.id }), '胶带删除后从记忆页面回到原题');
  await frame();
  const p = center();
  check(!get('.mkc-tape.located') && get('.mkc-tape-original') && Math.abs(p.x - second.x - second.w / 2) < 2 &&
    Math.abs(p.y - second.y - second.h / 2) < 2, '删除后虚线标注原遮挡位置，不选中新贴的同位置胶带');
  for (let i = 0; i < 120 && !get('.mkc-notes').textContent.includes('落体速度'); i++) await frame();
  check(get('.mkc-notes').textContent.includes('落体速度'), '回跳临时恢复快照可见层');
  click('[data-tape-action=mode][data-value=write]');
  await frame();
  check(!get('.mkc-tape-original') && !get('.mkc-notes').textContent.includes('落体速度'), '退出自测恢复用户的图层显隐');
  await board.flush();
  check((await store.listCanvases())[0].layout.layers.find(l => l.id === 'answer').visible === false, '回跳不可改写图层');
  await board.close();
});

canvasBrowserTest('从卡片回跳后自测 PNG 沿用临时显隐，答案 PNG 仍按原图层导出', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore();
  const get = s => document.querySelector(s);
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const tape = { id: 't', x: 200, y: 270, w: 100, h: 50, color: 0 };
  const bounds = { minX: 200, minY: 270, maxX: 640, maxY: 410 };
  const card = { id: 'q', question: '问题', canvasSource: {
    canvasId: 'a', bounds, visibleLayerIds: ['base', 'fix'], tapes: [tape],
  } };
  await store.createCanvas('a', '试题');
  await store.setLayout('a', { pages: [[0, 0]], anchors: [], tapeLayer: { items: [tape] } });
  await store.applyOps('a', [{ op: 'add', element: {
    elementId: 'answer', kind: 'note', z: '1', version: '1', bounds,
    payload: new TextEncoder().encode(JSON.stringify({ text: '不能露出的答案', style: 'textbox', w: 440, h: 140 })),
  } }]);
  const board = C.createCanvasBoard(get('#board'), { store, cards: { list: () => [card], topics: () => [] } });
  async function png(format) {
    let bytes;
    store.saveExport = packet => { bytes = packet.bytes; return 'image.png'; };
    get('.mk-canvas-export-btn').click();
    get('[data-format="' + format + '"]').click();
    for (let i = 0; i < 120 && !bytes; i++) await new Promise(requestAnimationFrame);
    check(bytes, '未导出 ' + format);
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
    canvas.width = image.width; canvas.height = image.height;
    ctx.drawImage(image, 0, 0);
    image.close();
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] < 80 && pixels[i + 1] < 80 && pixels[i + 2] < 80) return true;
    }
    return false;
  }
  try {
    check(await board.openById('a', { cardId: card.id }), '卡片回跳失败');
    check(!await png('quiz'), '自测图片露出临时隐藏的答案');
    check(await png('png'), '答案版误用临时显隐');
    get('[data-tape-action=mode][data-value=write]').click();
    check(await png('quiz'), '退出临时预览后未恢复原图层');
  } finally { await board.close(); }
});

canvasBrowserTest('从卡片回跳后新增胶带，侧栏切换再锁层不会覆盖已保存的胶带', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore();
  const get = s => document.querySelector(s);
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const tape = { id: 'first', x: 210, y: 300, w: 120, h: 50, color: 0 };
  const card = { id: 'q', question: '问题', canvasSource: {
    canvasId: 'a', bounds: C.tapeModel.bounds(tape), tapes: [tape],
  } };
  await store.createCanvas('a', '试题');
  await store.createCanvas('b', '草稿');
  await store.setLayout('a', { pages: [[0, 0]], anchors: [], tapeLayer: { items: [tape] } });
  const page = C.createCanvasPage(get('#board'), { store, cards: { list: () => [card], topics: () => [] } });
  const saved = async () => (await store.listCanvases()).find(c => c.canvasId === 'a').layout.tapeLayer;
  try {
    await page.show();
    check(await page.openById('a', { cardId: card.id }), '卡片回跳失败');
    await new Promise(requestAnimationFrame);
    get('[data-tape-action=mode][data-value=tape]').click();
    const rect = get('.mkc-tape').getBoundingClientRect();
    const send = (type, dx) => get('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type, {
      pointerId: 1, pointerType: 'mouse', clientX: rect.left + dx, clientY: rect.bottom + 60,
      buttons: type === 'up' ? 0 : 1, bubbles: true, cancelable: true,
    }));
    send('down', 0); send('move', 140); send('up', 140);
    check(await page.flush(), '新增胶带未保存');
    const before = await saved();
    check(before.items.length === 2, '未新增第二条胶带');
    for (const id of ['b', 'a']) {
      await page.openById(id);
      for (let i = 0; i < 120 && page.current?.canvasId !== id; i++) await new Promise(requestAnimationFrame);
      check(page.current?.canvasId === id, '侧栏切换失败');
    }
    check(document.querySelectorAll('.mkc-tape').length === 2, '侧栏使用了回跳前的旧布局');
    get('[data-act=layers]').click();
    get('[data-layer-action=tape-locked]').click();
    check(await page.flush(), '锁层未保存');
    const after = await saved();
    check(after.locked && JSON.stringify(after.items) === JSON.stringify(before.items), '锁层覆盖了已保存的胶带');
  } finally { await page.hide(); }
});
