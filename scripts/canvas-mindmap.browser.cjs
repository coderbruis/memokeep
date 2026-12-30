// node --test scripts/canvas-mindmap.browser.cjs，使用本机 Playwright、真实画布和笔迹 Worker。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const root = path.resolve(__dirname, '../web');
const scripts = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  .split('\n').filter(line => line.includes('src="canvas/')).join('\n');

for (const engine of [webkit, chromium]) {
  test(engine.name() + ' 手写脑图的分支编辑、批注、磁吸、撤销与重开', { timeout: 45000 }, async t => {
    const browser = await engine.launch({ executablePath: process.env[engine.name().toUpperCase() + '_BIN'] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 850 }, deviceScaleFactor: 2, hasTouch: true });
    page.setDefaultTimeout(4200);
    const errors = [];
    page.on('pageerror', error => errors.push(error.stack || error.message));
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
      await store.createCanvas('map', '课堂笔记');
      const cards = [];
      const board = C.createCanvasBoard(document.querySelector('#board'), { store, cards: {
        topics: () => [], list: () => cards,
        saveBatch: async inputs => {
          const saved = inputs.map((row, i) => ({ ...row, id: 'card-' + i }));
          cards.push(...saved);
          return saved;
        },
      } });
      if (!await board.openById('map')) throw Error('画布打开失败');
      return { board, store, cards };
    });
    const saved = () => app.evaluate(async ({ board, store }) => {
      if (!await board.flush()) throw Error('画布写入未完成');
      const C = window.MemoKeepCanvas;
      const rows = await store.queryViewport('map', { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 });
      const maps = rows.filter(e => e.kind === 'mindmap');
      const trees = maps.map(C.mindMapModel.read);
      if (!trees.length || trees.includes(null)) throw Error('脑图未写入或无法读取');
      const strokes = rows.filter(e => e.kind === 'stroke');
      const bytes = e => C.noteInkBase64(e.payload);
      return { count: trees.length, nodes: trees.flatMap(tree => tree.nodes), version: maps[0].version, layout: trees[0].layout,
        annotations: strokes.filter(C.isMindAnnotation).map(bytes),
        raw: strokes.filter(e => !C.isMindAnnotation(e)).map(bytes) };
    });
    const node = id => page.locator('.mkc-mm-node[data-node="' + id + '"]');
    const selected = page.locator('.mkc-mm-node.selected');
    const action = async name => {
      await page.locator('[data-mm="' + name + '"]').click();
      // 排版后画布会居中并重绘世界坐标层，等待本帧完成再取拖拽位置。
      if (name === 'tidy' || name === 'layout') await page.evaluate(() => new Promise(requestAnimationFrame));
    };
    const history = async name => {
      await page.locator('[data-act="' + name + '"]').click();
      return saved();
    };
    const center = async locator => {
      await locator.waitFor();
      return locator.evaluate(el => {
        const r = el.getBoundingClientRect();
        return [r.x + r.width / 2, r.y + r.height / 2];
      });
    };
    const drag = async (start, end, target) => {
      await page.mouse.move(...start);
      await page.mouse.down();
      await page.mouse.move(...end, { steps: 12 });
      if (target) {
        await page.locator('.mkc-mm-node.target[data-node="' + target + '"]').waitFor();
        await page.locator('.mkc-mm-world path[stroke-dasharray]').waitFor({ state: 'attached' });
      }
      await page.mouse.up();
    };
    const enter = () => page.locator('[data-tool=mindmap]').click();
    const get = (state, id) => state.nodes.find(n => n.id === id);
    const rename = async (id, title) => {
      await node(id).locator('.mkc-mm-title').dblclick();
      const field = page.getByRole('textbox', { name: '节点标题' });
      await field.fill(title);
      await field.press('Enter');
      assert.equal(get(await saved(), id).title, title);
    };

    await enter();
    await action('root');
    const first = await saved();
    assert.equal(first.nodes.length, 1);
    const topic = first.nodes[0].id;
    // 不按回车直接滚到远处，输入内容必须赶在视口缓存被替换之前保存。
    await node(topic).locator('.mkc-mm-title').dblclick();
    await page.getByRole('textbox', { name: '节点标题' }).fill('滚动前的标题');
    const scroll = deltaY => page.locator('.mkc-wet').evaluate((wet, deltaY) => {
      wet.dispatchEvent(new WheelEvent('wheel', { deltaY, cancelable: true }));
    }, deltaY);
    await scroll(3200);
    await node(topic).waitFor({ state: 'detached' });
    assert.equal(get(await saved(), topic).title, '滚动前的标题');
    await scroll(-3200);
    await node(topic).waitFor();
    await rename(topic, '知识结构');

    // 阻塞下一次写入，撤销换色后立即加子节点。后续编辑不能拿旧图覆盖已新增的节点。
    await app.evaluate(app => {
      const save = app.store.saveBatch.bind(app.store);
      const pending = new Promise(resolve => { app.release = resolve; });
      app.store.saveBatch = async (...args) => {
        app.store.saveBatch = save;
        await pending;
        return save(...args);
      };
    });
    await action('#7c3aed');
    await page.locator('[data-act=undo]').click();
    await selected.locator('[data-mm=add]').click();
    await app.evaluate(app => app.release());
    const afterUndo = await saved();
    assert.equal(afterUndo.nodes.length, 2);
    assert.equal(get(afterUndo, topic).color, first.nodes[0].color);
    const a = afterUndo.nodes[1].id;
    await node(a).waitFor();
    await action('#0f766e');
    assert.equal(get(await saved(), a).color, '#0f766e');
    await action('sibling');
    const b = (await saved()).nodes[2].id;
    await action('#2563eb');
    await action('style');
    const styled = await saved();
    assert.equal(get(styled, b).color, '#2563eb');
    assert.notEqual(get(styled, b).style, get(styled, a).style);
    assert.equal(get(styled, b).parent, topic);
    assert.equal(get(styled, a).parent, topic);
    await action('tidy');
    await drag(await center(node(a)), await center(node(b)), b);
    assert.equal(get(await saved(), a).parent, b);
    // 反向拖到自己的后代位置，仍须是同一棵树，不能成环。
    await drag(await center(node(b)), await center(node(a)));
    const intact = await saved();
    assert.equal(get(intact, b).parent, topic);
    assert.equal(get(intact, a).parent, b);
    await action('tidy');
    await node(b).locator('[data-mm=fold]').click();
    await node(a).waitFor({ state: 'detached' });
    assert.ok(get(await saved(), b).folded);
    await node(b).locator('[data-mm=fold]').click();
    await node(a).waitFor();
    await action('layout');
    assert.equal((await saved()).layout, 'both');

    // 笔在落下时掌根点到画布和工具按钮，仍只应留下这一笔批注。
    await action('annotation');
    await page.evaluate(() => {
      const wet = document.querySelector('.mkc-wet'), btn = document.querySelector('[data-mm=write]');
      const send = (el, type, pointerId, pointerType, width, clientX, clientY) =>
        el.dispatchEvent(new PointerEvent('pointer' + type, { pointerType, pointerId, width, height: width,
          clientX, clientY, pressure: .5, bubbles: true, cancelable: true }));
      send(wet, 'down', 51, 'pen', 1, 200, 190);
      send(wet, 'down', 52, 'touch', 110, 320, 285);
      send(btn, 'down', 53, 'touch', 115, 665, 740);
      send(btn, 'up', 53, 'touch', 115, 665, 740);
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      send(wet, 'up', 52, 'touch', 110, 320, 285);
      send(wet, 'move', 51, 'pen', 1, 285, 190);
      send(wet, 'up', 51, 'pen', 1, 350, 190);
    });
    const annotated = await saved();
    assert.equal(annotated.annotations.length, 1);
    assert.equal(annotated.raw.length, 0);
    assert.equal(await page.locator('[data-mm=finish]').isVisible(), false);
    await action('clear');
    assert.equal((await saved()).annotations.length, 0);
    assert.deepEqual((await history('undo')).annotations, annotated.annotations);
    await action('edit');
    const expectAnnotation = on => page.waitForFunction(shown => {
      const canvas = document.querySelector('.mkc-above-notes');
      if (!canvas.width) return !shown;
      const box = canvas.getBoundingClientRect(), k = canvas.width / box.width;
      const data = canvas.getContext('2d').getImageData((250 - box.x) * k, (185 - box.y) * k, 20 * k, 10 * k).data;
      return data.some((v, i) => i % 4 === 3 && v > 120) === shown;
    }, on);
    await expectAnnotation(true);
    await action('toggle');
    await expectAnnotation(false);
    await action('toggle');
    await expectAnnotation(true);

    await node(topic).click();
    await drag(await center(selected.locator('[data-mm=add]')), [560, 600]);
    const [x, y] = await center(page.locator('.mkc-mm-guide'));
    await drag([x - 45, y - 8], [x + 40, y + 11]);
    const childInk = (await saved()).raw;
    assert.equal(childInk.length, 1);
    await action('finish');
    const child = (await saved()).nodes.find(n => n.ink?.length);
    assert.equal(child.parent, topic);
    assert.deepEqual(child.ink.map(s => s.b), childInk);

    await action('write');
    await drag([200, 600], [270, 610]);
    await drag([215, 625], [285, 635]);
    const original = (await saved()).raw;
    assert.equal(original.length, 2);
    await action('finish');
    const converted = await saved();
    assert.equal(converted.count, 2);
    const loose = converted.nodes.find(n => n.loose);
    assert.equal(loose.parent, null);
    assert.deepEqual(loose.ink.map(s => s.b), original);
    assert.deepEqual(converted.raw, []);
    await drag(await center(node(loose.id)), await center(node(topic)), topic);
    assert.equal(get(await saved(), loose.id).parent, topic);
    assert.ok(get(await history('undo'), loose.id).loose);
    const restored = await history('undo');
    assert.equal(get(restored, loose.id), undefined);
    assert.deepEqual(restored.raw, original);
    assert.deepEqual(get(await history('redo'), loose.id).ink, loose.ink);
    const attached = await history('redo');
    assert.equal(attached.count, 1);
    assert.equal(get(attached, loose.id).parent, topic);
    assert.deepEqual(attached.raw, []);

    await action('detach');
    assert.equal(get(await saved(), loose.id).parent, null);
    assert.equal(get(await history('undo'), loose.id).parent, topic);
    await node(topic).click();
    await page.locator('.mkc-mm-bottom [data-mm=cards]').click();
    const count = attached.nodes.filter(n => n.parent === topic).length + 1;
    assert.equal(await page.locator('.mkc-mm-card-item').count(), count);
    await page.locator('[data-mm-card=confirm]').click();
    await page.locator('.mkc-mm-cards').waitFor({ state: 'hidden' });
    assert.equal(await app.evaluate(({ cards }) => cards.length), count);
    assert.ok(await app.evaluate(({ cards }) => cards.some(c => c.dataUrl?.startsWith('data:image/png'))));
    assert.equal(await page.locator('[data-mm=cards] i').textContent(), String(count));

    // 两次会话的第一次修改都落在同一元素，复用版本号会被存储静默忽略。
    let version = attached.version;
    for (const title of ['重开后修改', '再次重开后修改']) {
      assert.ok(await app.evaluate(async ({ board }) => await board.close() && await board.openById('map')));
      await enter();
      await rename(topic, title);
      const state = await saved();
      assert.notEqual(state.version, version);
      version = state.version;
      assert.deepEqual(state.annotations, annotated.annotations);
      assert.deepEqual(get(state, child.id).ink, child.ink);
      assert.deepEqual(get(state, loose.id).ink, loose.ink);
      assert.equal(get(state, loose.id).parent, topic);
      await page.waitForFunction(() => {
        const canvases = document.querySelectorAll('.mkc-mm-node.has-ink canvas');
        return canvases.length === 2 && [...canvases].every(c =>
          c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 3 && v > 120));
      });
    }
    // 套索只转换命中的原笔，圈外的笔迹和单独的批注保持不变。
    await action('exit');
    await drag([175, 660], [255, 645]);
    await drag([440, 660], [520, 680]);
    const free = (await saved()).raw;
    assert.equal(free.length, 2);
    await enter();
    await action('convert');
    await page.locator('[data-edit=rect]').click();
    await drag([128, 598], [298, 723]);
    await page.locator('[data-edit=mindmap]').click();
    const lasso = await saved();
    assert.deepEqual(lasso.raw, [free[1]]);
    assert.deepEqual(lasso.nodes.find(n => n.loose).ink.map(s => s.b), [free[0]]);
    assert.deepEqual(lasso.annotations, annotated.annotations);
    assert.deepEqual((await history('undo')).raw, free);
    // 窄分屏下，操作栏不能挡住触摸命中区。只有套索命中的手写节点会进入脑图。
    await page.setViewportSize({ width: 320, height: 710 });
    await page.locator('.mkc-mm-controls.compact').waitFor();
    await page.locator('[data-mm=toggle]').tap();
    await page.locator('[data-mm=edit]').tap();
    await page.locator('[data-mm=tidy]').tap();
    await node(topic).tap();
    await selected.locator('[data-mm=add]').tap();
    assert.equal((await saved()).nodes.length, attached.nodes.length + 1);
    await page.locator('[data-mm=delete]').tap();
    assert.equal((await saved()).nodes.length, attached.nodes.length);
    await page.locator('[data-mm=exit]').tap();
    assert.ok(await app.evaluate(({ board }) => board.close()));
    assert.deepEqual(errors, []);
  });
}
