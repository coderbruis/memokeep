// 本机 Playwright，使用真实的画布编辑器、笔迹 Worker 和内存存储。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const root = path.resolve(__dirname, '../web');
const scripts = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  .split('\n').filter(line => line.includes('src="canvas/')).join('\n');

for (const engine of [webkit, chromium]) {
  test(engine.name() + ' 画布四向扩页、二维导航、分级大纲与收藏，重开后保留笔迹', { timeout: 40000 }, async t => {
    const browser = await engine.launch({ executablePath: process.env[engine.name().toUpperCase() + '_BIN'] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, hasTouch: true });
    const errors = [];
    page.on('pageerror', error => errors.push(error.stack || error.message));
    page.setDefaultTimeout(4500);
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://canvas.test') return route.abort();
      if (url.protocol === 'blob:') return route.continue();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html;charset=utf-8',
        body: '<!doctype html><meta charset="utf-8"><style>body{margin:0}#board{width:100vw;height:100vh}</style>' +
          '<link rel="stylesheet" href="canvas/canvas.css"><div id="board"></div>' +
          '<script>window.MemoKeepCanvasNoAutoAttach=true</script>' + scripts });
      const file = path.resolve(root, '.' + url.pathname);
      if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({ path: file, contentType: file.endsWith('.js') ? 'application/javascript;charset=utf-8' : undefined });
    });
    await page.goto('https://canvas.test/');
    const app = await page.evaluateHandle(async () => {
      const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore();
      await store.createCanvas('outline', '课堂笔记');
      const board = C.createCanvasBoard(document.querySelector('#board'), { store, cards: { list: () => [], topics: () => [] } });
      if (!await board.openById('outline')) throw Error('打开画布失败');
      return { board, store };
    });
    const saved = () => app.evaluate(async ({ board, store }) => {
      if (!await board.flush()) throw Error('画布写入未完成');
      const [{ layout }] = await store.listCanvases();
      const rows = await store.queryViewport('outline', { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 });
      return { layout, ink: rows.map(e => window.MemoKeepCanvas.noteInkBase64(e.payload)) };
    });
    const menu = page.locator('.mk-canvas-bar [data-act="outline"]'), drawer = page.locator('.mkc-outline');
    const item = (type, key) => drawer.locator('[data-outline-' + type + '="' + key + '"]');
    const tab = name => item('tab', name).click();
    const expand = dir => item('expand', dir).click();
    const active = key => drawer.locator('[data-outline-tile="' + key + '"].on').waitFor();
    // 既检查按钮状态，也检查画布世界坐标确实移动到了目标页。
    const expectView = key => page.waitForFunction(key => {
      const C = window.MemoKeepCanvas, wet = document.querySelector('.mkc-wet');
      const m = new DOMMatrix(getComputedStyle(document.querySelector('.mkc-notes-world')).transform);
      const col = Math.floor((wet.clientWidth / 2 - m.e) / m.a / C.PAGE_W);
      const row = Math.floor((wet.clientHeight / 2 - m.f) / m.d / C.PAGE_H);
      return col + ',' + row === key;
    }, key);
    const addEntry = async (key, title, parent) => {
      await tab('outline');
      await item('action', 'add').click();
      await drawer.locator('input[name=title]').fill(title);
      if (parent) await drawer.locator('select[name=parent]').selectOption(parent);
      await item('action', 'save').click();
      assert.ok((await item('jump', key).innerText()).includes(title));
      await tab('pages');
    };

    // 笔仍在纸上时，掌根触碰顶栏不能打开抽屉或打断本笔。
    await menu.evaluate(button => {
      const wet = document.querySelector('.mkc-wet');
      const send = (el, type, pointerType, pointerId, width, clientX) =>
        el.dispatchEvent(new PointerEvent('pointer' + type, { pointerType, pointerId, width, height: width,
          clientX, clientY: 300, pressure: .5, bubbles: true, cancelable: true }));
      send(wet, 'down', 'pen', 61, 1, 420);
      send(button, 'down', 'touch', 62, 105, 750);
      send(button, 'up', 'touch', 62, 105, 750);
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      send(wet, 'move', 'pen', 61, 1, 500);
      send(wet, 'up', 'pen', 61, 1, 570);
    });
    assert.equal((await saved()).ink.length, 1);
    assert.equal(await drawer.isVisible(), false);
    await menu.click();
    await active('0,0');
    // 系统只送达已抬笔的失捕事件时，保留已有笔迹，不能一直把菜单上的手指当作掌根。
    await page.locator('.mkc-wet').evaluate(wet => {
      for (const [type, x] of [['pointerdown', 430], ['pointermove', 480], ['lostpointercapture', 0]]) {
        wet.dispatchEvent(new PointerEvent(type, { pointerType: 'pen', pointerId: 63, clientX: x, clientY: x ? 350 : 0,
          buttons: x ? 1 : 0, bubbles: true, cancelable: true, pressure: .5 }));
      }
    });
    await item('tab', 'fav').tap();
    assert.equal(await item('tab', 'fav').getAttribute('aria-pressed'), 'true');
    const before = await saved();
    assert.equal(before.ink.length, 2);
    assert.ok(await app.evaluate(async ({ store }) => {
      const rows = await store.queryViewport('outline', { minX: 0, minY: 0, maxX: 700, maxY: 500 });
      return rows.every(e => e.bounds.minX > 400 && e.bounds.minY > 280);
    }), '失捕坐标被写入了笔迹');
    await addEntry('0,0', '一、计算 <A&B>');
    const dirs = ['-1,0', '1,0', '0,-1', '0,1'];
    for (const dir of dirs) {
      await expand(dir);
      await active(dir);
      await item('tile', '0,0').click();
      await active('0,0');
    }
    const box = key => item('tile', key).boundingBox();
    const [mid, left, right, up, down] = await Promise.all(['0,0', ...dirs].map(box));
    assert.ok(left.x < mid.x && mid.x < right.x && up.y < mid.y && mid.y < down.y);
    assert.ok([left, right].every(b => Math.abs(b.y - mid.y) < 1));
    assert.ok([up, down].every(b => Math.abs(b.x - mid.x) < 1));
    await expand('1,0');
    await active('2,0');
    await expectView('2,0');
    // 在纸上平移一页，导航应跟随视图。点其他页的星标不能把视口一起带走。
    await page.locator('.mkc-wet').evaluate(wet => {
      const m = new DOMMatrix(getComputedStyle(document.querySelector('.mkc-notes-world')).transform);
      wet.dispatchEvent(new WheelEvent('wheel', { deltaX: -window.MemoKeepCanvas.PAGE_W * m.a, cancelable: true }));
    });
    await active('1,0');
    await expectView('1,0');
    await item('star', '-1,0').click();
    await active('1,0');
    assert.equal(await item('star', '-1,0').getAttribute('aria-pressed'), 'true');
    await tab('fav');
    assert.equal(await drawer.locator('[data-outline-page]').count(), 1);
    await item('page', '-1,0').click();
    await expectView('-1,0');
    await addEntry('-1,0', '1.1 前置问题', '0,0');
    await item('page', '0,1').click();
    await active('0,1');
    await expectView('0,1');
    await tab('outline');
    await item('jump', '-1,0').click();
    await expectView('-1,0');
    await item('action', 'close').click();
    await drawer.waitFor({ state: 'hidden' });
    const { layout, ink } = await saved();
    assert.deepEqual(layout.pages, [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1], [2, 0]]);
    assert.deepEqual(layout.navigation.favorites, ['-1,0']);
    assert.equal(layout.navigation.outline.find(row => row.page === '-1,0').parent, '0,0');
    assert.deepEqual(ink, before.ink);

    assert.ok(await app.evaluate(async ({ board }) => await board.close() && await board.openById('outline')));
    await page.setViewportSize({ width: 320, height: 640 });
    await page.addStyleTag({ content: 'button{min-width:44px;min-height:44px}' });
    await menu.tap();
    await drawer.waitFor();
    const rect = await drawer.boundingBox();
    assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 320 && rect.y + rect.height <= 640);
    assert.deepEqual(await page.locator('.mk-canvas-bar button:visible').evaluateAll(buttons => buttons.filter(button => {
      const bounds = button.getBoundingClientRect();
      return bounds.left < 0 || bounds.right > innerWidth;
    }).map(button => button.title)), [], '添加大纲入口后窄屏顶栏溢出');
    await item('tab', 'fav').tap();
    await item('page', '-1,0').tap();
    await drawer.waitFor({ state: 'hidden' });
    await expectView('-1,0');
    await menu.tap();
    await item('tab', 'outline').tap();
    assert.match(await item('jump', '-1,0').innerText(), /1\.1 前置问题/);
    await item('jump', '0,0').tap();
    await drawer.waitFor({ state: 'hidden' });
    await expectView('0,0');
    await menu.tap();
    await item('tab', 'outline').tap();
    const edit = drawer.locator('[data-outline-action="edit"][data-page="0,0"]');
    await edit.tap();
    const title = drawer.locator('input[name=title]');
    assert.equal(await title.inputValue(), '一、计算 <A&B>');
    await title.fill('新标题');
    await item('action', 'save').tap();
    assert.match(await item('jump', '0,0').innerText(), /新标题/);
    // 移除父标题后子项提升为一级，页面和纸上的笔迹不受影响。
    await edit.tap();
    await item('action', 'remove').tap();
    await item('jump', '0,0').waitFor({ state: 'hidden' });
    await item('tab', 'fav').tap();
    await item('star', '-1,0').tap();
    await item('page', '-1,0').waitFor({ state: 'hidden' });
    const final = await saved();
    assert.deepEqual(final.layout.navigation.favorites || [], []);
    assert.deepEqual(final.layout.navigation.outline, [{ page: '-1,0', title: '1.1 前置问题' }]);
    assert.deepEqual(final.layout.pages, layout.pages);
    assert.deepEqual(final.ink, before.ink);
    // 脑图复用左侧工具栏。全屏切分屏时导航不能挡住按钮，弹出的设置也应真正收到触摸。
    await page.setViewportSize({ width: 1024, height: 768 });
    assert.ok(await app.evaluate(async ({ board }) => {
      localStorage.setItem('memokeep.canvas.dock', '"left"');
      return await board.close() && await board.openById('outline');
    }));
    const tool = name => page.locator('.mkc-toolbar [data-tool="' + name + '"]').first();
    await menu.tap();
    await tool('mindmap').tap();
    await page.locator('.mkc-mm-on').waitFor();
    for (const width of [1024, 507, 320, 768]) {
      await page.setViewportSize({ width, height: 768 });
      await item('tab', 'pages').tap();
      const nav = await drawer.boundingBox(), bar = await page.locator('.mkc-toolbar').boundingBox();
      assert.ok(nav.x >= bar.x + bar.width && nav.x + nav.width <= width, '导航遮挡左栏或超出屏幕 ' + width);
      await item('tab', 'fav').tap();
    }
    await tool('lasso').tap();
    await tool('pen').tap();
    await tool('pen').tap();
    await drawer.waitFor({ state: 'hidden' });
    await page.locator('.mkc-pen-pop.on [data-pmode=line]').tap();
    await page.locator('.mkc-pen-pop.on [data-pmode=line].on').waitFor();
    await menu.tap();
    await page.locator('.mkc-toolbar [data-act=note]').tap();
    await page.locator('[data-pick-confirm]').waitFor();
    assert.deepEqual(await saved(), final);
    // 同一份已有内容以只读模式重开，保留导航，不能从抽屉修改布局。
    await page.setViewportSize({ width: 820, height: 600 });
    assert.ok(await app.evaluate(async ({ board, store }) => {
      const [info] = await store.listCanvases();
      return board.open({ ...info, writable: false });
    }));
    await menu.click();
    await active('0,0');
    assert.equal(await drawer.locator('[data-outline-expand]:visible').count(), 0);
    assert.ok(await item('star', '-1,0').isDisabled());
    await item('tile', '1,0').click();
    await active('1,0');
    await expectView('1,0');
    await tab('outline');
    assert.equal(await item('action', 'add').isVisible(), false);
    await item('jump', '-1,0').click();
    await expectView('-1,0');
    assert.deepEqual(await saved(), final);
    assert.ok(await app.evaluate(({ board }) => board.close()));
    assert.deepEqual(errors, []);
  });
}
