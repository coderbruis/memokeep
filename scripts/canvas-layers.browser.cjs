// node --test scripts/canvas-layers.browser.cjs（同 canvas-interactions.browser.cjs，使用本机 Playwright）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const root = path.resolve(__dirname, '../web');
const scripts = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  .split('\n').filter(line => line.includes('src="canvas/')).join('\n');

for (const engine of [webkit, chromium]) {
  test(engine.name() + ' 分层书写、锁定、显隐、换序、改名和删除，重开不丢其他层笔迹', { timeout: 30000 }, async t => {
    const browser = await engine.launch({ executablePath: process.env[engine.name().toUpperCase() + '_BIN'] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: 2 });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.stack || error.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://canvas.test') return route.abort();
      if (url.protocol === 'blob:') return route.continue();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html;charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><style>body{margin:0}#board{width:100vw;height:100vh}</style>
          <link rel="stylesheet" href="canvas/canvas.css"><div id="board"></div>
          <script>window.MemoKeepCanvasNoAutoAttach=true</script>${scripts}` });
      const file = path.resolve(root, '.' + url.pathname);
      if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({ path: file, contentType: file.endsWith('.js') ? 'application/javascript;charset=utf-8' : undefined });
    });
    await page.goto('https://canvas.test/');
    const app = await page.evaluateHandle(async () => {
      const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore();
      await store.createCanvas('layers', '数学错题本');
      const paper = document.createElement('canvas'), c = paper.getContext('2d');
      c.fillStyle = '#e0f0ff';
      c.fillRect(0, 0, paper.width, paper.height);
      const model = C.createCanvasLayers();
      model.select('base');
      await store.applyOps('layers', [{ op: 'add', element: {
        elementId: 'problem', kind: 'image', z: model.stamp('1'), version: '1@desktop',
        bounds: { minX: 0, minY: 0, maxX: 768, maxY: 1024 },
        payload: new TextEncoder().encode(JSON.stringify({ src: paper.toDataURL(), nw: 768, nh: 1024 })),
      } }]);
      const board = C.createCanvasBoard(document.querySelector('#board'), { store });
      if (!await board.openById('layers')) throw Error('打开画布失败');
      return { board, store };
    });
    const menu = page.locator('[data-act="layers"]'), panel = page.locator('.mkc-layer-panel');
    const row = id => panel.locator('.mkc-layer-row[data-layer-id="' + id + '"]');
    const order = () => panel.locator('.mkc-layer-row').evaluateAll(rows => rows.map(r => r.dataset.layerId));
    const action = async (name, id) => {
      if (!await panel.isVisible()) await menu.click();
      await (id ? row(id) : panel).locator('[data-layer-action="' + name + '"]').click();
    };
    const saved = () => app.evaluate(async ({ board, store }) => {
      if (!await board.flush()) throw Error('画布写入未完成');
      const [{ layout }] = await store.listCanvases();
      const model = window.MemoKeepCanvas.createCanvasLayers(layout);
      const items = await store.queryViewport('layers', { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 });
      const problem = items.find(e => e.elementId === 'problem');
      if (problem?.version !== '1@desktop' || model.idOf(problem) !== 'base') throw Error('底图被误改');
      return items.filter(e => e !== problem).map(model.idOf).sort();
    });
    const write = async y => {
      if (await panel.isVisible()) await action('close');
      await page.mouse.move(250, y);
      await page.mouse.down();
      await page.mouse.move(430, y, { steps: 10 });
      await page.mouse.up();
    };
    // 检查干墨像素，避免只验证面板和存储而漏掉画布没有重画的情况。
    const expectInk = fix => page.waitForFunction(expected => {
      const canvas = document.querySelector('.mkc-dry'), ctx = canvas.getContext('2d');
      const k = canvas.width / canvas.clientWidth;
      const ink = y => {
        const data = ctx.getImageData(330 * k, (y - 5) * k, 20 * k, 10 * k).data;
        for (let i = 0; i < data.length; i += 4) if (data[i] < 140 && data[i + 3] > 150) return true;
        return false;
      };
      return ink(250) && ink(370) === expected;
    }, fix);

    const expectBase = shown => page.waitForFunction(expected => {
      const canvas = document.querySelector('.mkc-dry'), ctx = canvas.getContext('2d');
      const k = canvas.width / canvas.clientWidth;
      const [r, g, b, a] = ctx.getImageData(330 * k, 200 * k, 1, 1).data;
      return a === 255 && (r === 224 && g === 240 && b === 255) === expected;
    }, shown);
    await expectBase(true);
    await action('toggleVisible', 'base');
    await expectBase(false);
    await action('toggleVisible', 'base');
    await expectBase(true);
    const grip = id => row(id).locator('[data-layer-action="drag"]');
    await grip('base').dragTo(grip('fix'), { targetPosition: { x: 8, y: 4 } });
    assert.deepEqual(await order(), ['base', 'fix', 'answer']);
    await grip('base').press('ArrowDown');
    await grip('base').press('ArrowDown');
    assert.deepEqual(await order(), ['fix', 'answer', 'base']);
    await action('solo');
    await expectBase(false);
    await action('solo');
    await expectBase(true);
    await write(250);
    assert.deepEqual(await saved(), ['answer']);
    await action('select', 'fix');
    await write(370);
    assert.deepEqual(await saved(), ['answer', 'fix']);
    await expectInk(true);
    // 撤销作答时，最新的订正笔迹仍须保留。跨过两层的擦除同样只作用于当前层。
    await action('select', 'answer');
    await page.locator('[data-act="undo"]').click();
    assert.deepEqual(await saved(), ['fix']);
    await page.locator('[data-act="redo"]').click();
    assert.deepEqual(await saved(), ['answer', 'fix']);
    await action('close');
    await page.locator('[data-tool="eraser"]').click();
    await page.mouse.move(320, 230);
    await page.mouse.down();
    await page.mouse.move(320, 395, { steps: 18 });
    await page.mouse.up();
    assert.deepEqual(await saved(), ['fix']);
    await page.locator('[data-act="undo"]').click();
    assert.deepEqual(await saved(), ['answer', 'fix']);
    await page.locator('[data-tool="pen"][data-type="fountain"]').click();
    await action('select', 'fix');
    await action('down');
    await action('toggleLock', 'fix');
    await action('close');
    await page.mouse.click(310, 460);
    assert.deepEqual(await saved(), ['answer', 'fix'], '锁定后不能写入或改写到其他层');
    await expectInk(true);
    await action('toggleVisible', 'fix');
    await expectInk(false);
    assert.ok(await app.evaluate(async ({ board }) => await board.close() && await board.openById('layers')));
    await expectInk(false);
    assert.deepEqual(await saved(), ['answer', 'fix']);
    await menu.click();
    assert.deepEqual(await order(), ['answer', 'fix', 'base']);
    assert.equal(await row('fix').locator('[data-layer-action="select"]').getAttribute('aria-pressed'), 'true');
    assert.match(await row('fix').innerText(), /隐藏.*锁定/);
    await action('toggleVisible', 'fix');
    await expectInk(true);
    // 活动层的文字由 DOM 编辑，较高层的笔迹必须仍能覆盖文字。
    await action('select', 'answer');
    await action('close');
    await page.locator('[data-tool="text"]').click();
    await page.mouse.click(280, 345);
    await page.locator('.mkc-note textarea').fill('计算过程');
    assert.deepEqual(await saved(), ['answer', 'answer', 'fix']);
    await action('down');
    await page.waitForFunction(() => {
      const overlay = document.querySelector('.mkc-above-notes');
      if (!overlay.width) return false;
      const k = overlay.width / overlay.clientWidth;
      const pixels = overlay.getContext('2d').getImageData(330 * k, 365 * k, 20 * k, 10 * k).data;
      return pixels.some((v, i) => i % 4 === 3 && v > 150);
    });
    await action('toggleVisible', 'fix');
    await page.waitForFunction(() => !document.querySelector('.mkc-above-notes').width);
    await action('toggleLock', 'answer');
    await page.waitForFunction(() => !document.querySelector('.mkc-note textarea'));
    await action('toggleLock', 'answer');
    assert.equal(await page.locator('.mkc-note textarea').inputValue(), '计算过程');
    await page.setViewportSize({ width: 320, height: 568 });
    await page.addStyleTag({ content: 'button{min-width:44px;min-height:44px}' });
    await action('add');
    const name = '数学错题复习'.repeat(3);
    await panel.locator('input').fill(name);
    await panel.locator('button[type="submit"]').click();
    assert.equal(await panel.locator('.mkc-layer-row.on b').textContent(), name);
    assert.deepEqual(await page.evaluate(() => {
      const controls = document.querySelectorAll('.mk-canvas-bar button, .mkc-layer-panel, .mkc-layer-row button');
      return Array.from(controls).filter(el => {
        const box = el.getBoundingClientRect();
        return box.width && (box.left < 0 || box.right > innerWidth || box.bottom > innerHeight);
      }).map(el => el.className || el.dataset.layerAction);
    }), [], '窄屏下顶栏、图层面板或操作按钮超出画布');
    // 空层直接删除。重命名沿用原图层 ID，拒绝重名，保留原笔迹和文字。
    const remove = panel.locator('[data-layer-action="delete"]');
    const confirm = page.locator('[data-layer-action="confirmDelete"]');
    const empty = await panel.locator('.mkc-layer-row.on').getAttribute('data-layer-id');
    await action('delete');
    await row(empty).waitFor({ state: 'detached' });
    assert.equal(await confirm.isVisible(), false);
    await action('select', 'answer');
    await action('rename');
    const input = panel.locator('input'), submit = panel.locator('button[type="submit"]');
    assert.equal(await input.inputValue(), '作答');
    await input.fill('底图');
    await submit.click();
    assert.equal(await row('answer').locator('b').textContent(), '作答');
    await input.fill('解题过程');
    await submit.click();
    assert.equal(await row('answer').locator('b').textContent(), '解题过程');
    assert.deepEqual(await saved(), ['answer', 'answer', 'fix']);

    // 隐藏层只有远处页面上的一张便签，当前视口没有任何该层内容，也必须二次确认。
    await page.setViewportSize({ width: 1024, height: 768 });
    const far = await app.evaluate(async ({ board, store }) => {
      if (!await board.close()) throw Error('关闭画布失败');
      const [{ layout }] = await store.listCanvases();
      const layers = window.MemoKeepCanvas.createCanvasLayers(layout);
      if (!layers.add('远处批注')) throw Error('新建图层失败');
      layers.toggleVisible(layers.active);
      await store.saveBatch('layers', {
        layout: { ...layout, pages: [...layout.pages, [10, 0]], layers: layers.list },
        ops: [{ op: 'add', element: {
          elementId: 'offscreen', kind: 'note', z: layers.stamp('2'), version: '1@tablet',
          bounds: { minX: 7700, minY: 50, maxX: 7920, maxY: 250 },
          payload: new TextEncoder().encode(JSON.stringify({ text: '不要漏掉' })),
        } }],
      });
      if (!await board.openById('layers')) throw Error('重开画布失败');
      return layers.active;
    });
    await action('select', far);
    assert.equal(await row('answer').locator('b').textContent(), '解题过程');
    await action('delete');
    const dialog = page.getByRole('alertdialog');
    assert.match(await dialog.innerText(), /远处批注[\s\S]*1 项内容[\s\S]*不可撤销/);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.layerAction), 'cancelDelete');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(await saved(), ['answer', 'answer', 'fix', far].sort());
    await action('delete');
    await page.locator('[data-layer-action="cancelDelete"]').click();
    assert.deepEqual(await saved(), ['answer', 'answer', 'fix', far].sort());
    const deleteWithContent = async id => {
      await action('delete');
      await confirm.click();
      await row(id).waitFor({ state: 'detached' });
    };
    await deleteWithContent(far);
    assert.deepEqual(await saved(), ['answer', 'answer', 'fix']);
    await action('select', 'fix');
    assert.ok(await remove.isDisabled(), '锁定层不可删除');
    await action('toggleLock', 'fix');
    await deleteWithContent('fix');
    assert.deepEqual(await saved(), ['answer', 'answer']);
    await action('select', 'answer');
    await deleteWithContent('answer');
    assert.deepEqual(await saved(), []);
    assert.ok(await app.evaluate(async ({ board }) => await board.close() && await board.openById('layers')));
    await menu.click();
    assert.deepEqual(await order(), ['base'], '重开时不能重建已删内置层');
    await action('toggleLock', 'base');
    assert.ok(await remove.isDisabled(), '即使解锁也不能删除最后一层');
    assert.deepEqual(await saved(), []);
    assert.ok(await app.evaluate(({ board }) => board.close()));
    assert.deepEqual(errors, []);
  });
}
