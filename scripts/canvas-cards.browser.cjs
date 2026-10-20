// 使用社区版真实画布编辑器、笔迹 Worker 与内存存储，卡片宿主只代替设备附件写入。
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { webkit, chromium } = require('playwright');
const root = path.resolve(__dirname, '../web');
const scripts = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  .split('\n').filter(line => line.includes('src="canvas/')).join('\n');

for (const engine of [webkit, chromium]) {
  test(engine.name() + ' 圈选制卡、聚合、原图回跳、书写和手掌防误触', { timeout: 45000 }, async t => {
    const browser = await engine.launch({ executablePath: process.env[engine.name().toUpperCase() + '_BIN'] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(4200);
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
      await store.createCanvas('c', '数学错题本');
      const rows = [], state = { store, rows };
      const board = state.board = C.createCanvasBoard(document.querySelector('#board'), {
        store, toast: s => { state.message = s; }, cards: {
          list: () => rows, topics: () => [{ value: 'folder:f', label: '几何' }],
          open: card => { state.opened = card.id; }, snapshot: card => card.dataUrl,
          async save(input) {
            if (state.fail) throw Error('测试存储失败');
            const card = rows.find(c => c.id === input.cardId) || { id: 'id' + (rows.length + 1) };
            if (!input.cardId) rows.push(card);
            Object.assign(card, input);
            return card;
          },
        },
      });
      if (!await board.openById('c')) throw Error('打开画布失败');
      return state;
    });
    const click = s => page.locator(s).first().click();
    const panel = page.locator('.mkc-cards-panel');
    const action = name => click('.mkc-cards-panel [data-card-action=' + name + ']');
    const save = async text => {
      await panel.locator('textarea').fill(text);
      await click('.mkc-card-form button[type=submit]');
    };
    const strokes = () => app.evaluate(async ({ board, store }) => {
      if (!await board.flush()) throw Error('笔迹未保存');
      return (await store.queryViewport('c', { minX: -1e5, minY: -1e5, maxX: 1e5, maxY: 1e5 })).length;
    });
    await page.mouse.move(225, 315);
    await page.mouse.down();
    await page.mouse.move(449, 325, { steps: 12 });
    await page.mouse.up();
    assert.equal(await strokes(), 1);
    const selectCard = async () => {
      await click('[data-tool=lasso]');
      await click('[data-edit=rect]');
      await page.mouse.move(186, 230);
      await page.mouse.down();
      await page.mouse.move(505, 371, { steps: 12 });
      await page.mouse.up();
      await click('[data-edit=card]');
    };
    await selectCard();
    await panel.locator('.mkc-card-topics button').first().click();
    await action('cancel');
    assert.equal(await panel.isVisible(), false);
    assert.equal(await page.locator('.mkc-card-region,.mkc-sel-box,.mkc-edit-bar:visible').count(), 0, '取消应退出圈选');
    assert.equal(await page.locator('[data-tool=pen].on').count(), 1);
    assert.equal(await app.evaluate(s => s.rows.length), 0);
    assert.equal(await strokes(), 1);
    await selectCard();
    await app.evaluate(s => { s.fail = true; });
    await save('如何求斜边？');
    await panel.getByText('测试存储失败').waitFor();
    assert.equal(await panel.locator('textarea').inputValue(), '如何求斜边？');
    await app.evaluate(s => { s.fail = false; });
    await save('如何求斜边？');
    await panel.getByText('卡片已保存').waitFor();
    assert.ok(await page.evaluate(() => {
      const panel = document.querySelector('.mkc-cards-panel').getBoundingClientRect();
      const tools = document.querySelector('.mkc-toolbar').getBoundingClientRect();
      return tools.right < panel.left || tools.bottom < panel.top;
    }), '制卡面板避开工具栏');
    const first = await app.evaluate(s => s.rows[0]);
    assert.ok(first.dataUrl.startsWith('data:image/png;base64,'));
    assert.equal(first.canvasSource.canvasId, 'c');
    assert.equal(first.canvasSource.elementIds.length, 1);
    assert.equal(first.topic, 'folder:f');
    await action('another');
    await save('如何求斜边？');
    await panel.getByText(/已有同名/).waitFor();
    await save('如何验算？');
    await panel.getByText('卡片已保存').waitFor();
    assert.equal(await page.locator('.mkc-card-frame').count(), 1);
    assert.match(await page.locator('.mkc-card-pill[aria-pressed=true]').innerText(), /2张/);
    await action('open');
    assert.equal(await app.evaluate(s => s.opened), 'id2');
    const box = await page.locator('.mkc-card-frame.on').boundingBox();
    await action('toggle-frames');
    await action('close');
    assert.equal(await page.locator('.mkc-card-frame:visible,.mkc-card-pill:visible').count(), 0);
    assert.equal(await strokes(), 1);
    // 写字时掌根同时碰到画布和顶栏，不能吞点笔、弹面板或误入选区。
    await page.evaluate(({ x, y, width, height }) => {
      const wet = document.querySelector('.mkc-wet'), btn = document.querySelector('[data-act=cards]');
      const px = x + width / 2, py = y + height / 3;
      const send = (el, type, pointerId, pointerType, width, clientX, clientY) =>
        el.dispatchEvent(new PointerEvent('pointer' + type, { pointerType, pointerId, width, height: width,
          clientX, clientY, pressure: .5, bubbles: true, cancelable: true }));
      send(wet, 'down', 51, 'pen', 1, px, py);
      send(wet, 'down', 52, 'touch', 115, 418, 360);
      send(btn, 'down', 53, 'touch', 117, 500, 40);
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      send(wet, 'up', 52, 'touch', 115, 418, 360);
      send(wet, 'up', 51, 'pen', 1, px, py);
      send(wet, 'down', 54, 'pen', 1, px, py);
      send(wet, 'move', 54, 'pen', 1, px + 64, py + 29);
      send(wet, 'up', 54, 'pen', 1, px + 64, py + 29);
    }, box);
    assert.equal(await strokes(), 3);
    assert.equal(await panel.isVisible(), false);
    assert.equal(await page.locator('.mkc-sel-box').count(), 0);
    await app.evaluate(async ({ board, store }) => {
      await board.close();
      await store.renameCanvas('c', '改名后的画布');
      await board.openById('c', { cardId: 'id1' });
    });
    await panel.locator('.mkc-card-question[aria-pressed=true]').waitFor();
    await action('compare');
    await panel.locator('.mkc-card-preview').nth(1).waitFor();
    await click('.mkc-card-form button[type=submit]');
    await panel.getByText(/已更新快照/).waitFor();
    assert.equal(await app.evaluate(s => s.rows.length), 2);
    assert.ok(await app.evaluate(s => s.rows[0].dataUrl !== s.rows[1].dataUrl));
    for (const width of [736, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForFunction(w => document.querySelector('.mkc-wet').clientWidth === w, width);
      await page.waitForFunction(() => {
        const box = document.querySelector('.mkc-card-frame.on').getBoundingClientRect();
        const panel = document.querySelector('.mkc-cards-panel').getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth && (box.bottom <= panel.top || box.right <= panel.left);
      });
      assert.ok(await page.evaluate(() => ['.mkc-cards-panel', '[data-act=cards]', '.mk-canvas-export-btn', '.mk-canvas-back'].every(s => {
        const r = document.querySelector(s).getBoundingClientRect();
        return r.left >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight && r.width > 0;
      })), '顶栏与卡片面板不越界 ' + width);
    }
    await page.setViewportSize({ width: 1024, height: 768 });
    await app.evaluate(async s => {
      await s.board.close();
      const info = (await s.store.listCanvases())[0];
      await s.board.open({ ...info, writable: false });
    });
    await click('[data-tool=lasso]');
    await page.mouse.move(175, 205);
    await page.mouse.down();
    for (const [x, y] of [[490, 198], [530, 385], [170, 400], [175, 205]]) await page.mouse.move(x, y, { steps: 7 });
    await page.mouse.up();
    assert.equal(await page.locator('[data-edit=remove]').count(), 0);
    await click('[data-edit=card]');
    await panel.locator('img.mkc-card-preview').waitFor();
    assert.equal(await strokes(), 3);
    const result = await app.evaluate(async s => {
      await s.board.close();
      await s.store.deleteCanvas('c');
      return [await s.board.openById('c', { cardId: 'id1' }), s.message, s.rows[1].dataUrl];
    });
    assert.equal(result[0], false);
    assert.match(result[1], /快照仍可复习/);
    assert.equal(result[2], first.dataUrl);
    assert.deepEqual(errors, []);
  });
}
