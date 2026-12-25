// 安装 Playwright 及 WebKit、Chromium 后运行 node --test scripts/canvas-interactions.browser.cjs。
// 只加载社区版静态资源，使用内存存储和真实笔迹 Worker。
const test = require('node:test');
const path = require('node:path');
const fs = require('node:fs');
const { webkit, chromium } = require('playwright');
const root = path.resolve(__dirname, '../web');
const scripts = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  .split('\n').filter(line => line.includes('src="canvas/')).join('\n');

for (const engine of [webkit, chromium]) {
  test(engine.name() + ' 画布编辑回归', { timeout: 30000 }, async t => {
    const browser = await engine.launch({ executablePath: process.env[engine.name().toUpperCase() + '_BIN'] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 768, height: 1004 }, deviceScaleFactor: 2 });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://canvas.test') return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html;charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><style>body{margin:0}#board{position:relative;width:768px;height:1004px}</style>
          <link rel="stylesheet" href="canvas/canvas.css"><div id="board"></div>
          <script>window.MemoKeepCanvasNoAutoAttach=true</script>${scripts}` });
      const file = path.resolve(root, '.' + url.pathname);
      if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return route.abort();
      const contentType = file.endsWith('.js') ? 'application/javascript;charset=utf-8' : undefined;
      return route.fulfill({ path: file, contentType });
    });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('https://canvas.test/');
    await page.evaluate(async () => {
      const C = window.MemoKeepCanvas, ink = C.canvasInk(), root = document.querySelector('#board');
      const store = C.createMemoryCanvasStore();
      await store.createCanvas('a', 'test');
      const query = store.queryViewport;
      const rows = () => query('a', { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 });
      const get = selector => root.querySelector(selector);
      const click = selector => get(selector).click();
      const check = (ok, message) => { if (!ok) throw Error(message); };
      let editor;
      const mount = options => {
        editor?.destroy();
        editor = C.mountCanvasEditor(root, { ink, store, canvasId: 'a', ...options });
      };
      const flush = async () => check((await editor.flush()).success, '保存未完成');
      const pen = (type, x, y) => get('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type, {
        pointerId: 3, pointerType: 'pen', clientX: x, clientY: y, pressure: .5,
        buttons: type === 'up' ? 0 : 1, bubbles: true, cancelable: true,
      }));
      const box = async (x, y, end = 'up') => {
        pen('down', x - 16, y - 16); pen('move', x + 16, y - 16);
        pen('move', x + 16, y + 16); pen('move', x - 16, y + 16);
        pen(end, x - 16, y - 16);
        await flush();
      };
      // 第一次读取持有空快照，一直等到用户的新笔迹提交后才返回。
      let release, started;
      const gate = new Promise(resolve => { release = resolve; });
      const reading = new Promise(resolve => { started = resolve; });
      store.queryViewport = async (id, bounds) => {
        const result = await query(id, bounds);
        if (bounds.maxX - bounds.minX === root.clientWidth * 2) { started(); await gate; }
        return result;
      };
      mount();
      await reading;
      pen('down', 250, 550); pen('move', 350, 450); pen('up', 450, 350);
      await flush();
      const [stroke] = await rows();
      check(stroke, '未保存原笔迹');
      release();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      click('[data-tool=lasso]');
      await box(350, 450);
      check(get('[data-edit=copy]'), '旧查询覆盖了已保存的笔迹');
      click('[data-edit=close]');
      click('[data-tool=eraser]');
      click('[data-mode=lasso]');
      await box(250, 350);
      check((await rows()).length === 1, '空角误删');
      await box(350, 450, 'cancel');
      check((await rows()).length === 1, '取消误删');
      pen('down', 320, 420); pen('move', 380, 420); pen('move', 380, 480); pen('move', 320, 480);
      get('.mkc-wet').dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: 3 }));
      pen('up', 320, 420);
      await flush();
      check((await rows()).length === 1, '失去捕获后误删');
      click('[data-s=hlOnly]');
      await box(350, 450);
      check((await rows()).length === 1, '仅荧光笔圈擦误删普通笔');
      click('[data-s=hlOnly]');
      await box(350, 450);
      check((await rows()).length === 0, '正常圈擦未生效');
      click('[data-act=undo]');
      await flush();
      check((await rows()).length === 1, '撤销未恢复笔迹');

      // 新增跨页、邻页、远页三笔，清页只能清除第一笔。
      for (const dx of [400, 600, 1400]) {
        const [{ bytes, bounds: [minX, minY, maxX, maxY] }] = await ink.transform([stroke.payload], { dx, dy: 0 });
        await store.applyOps('a', [{ op: 'add', element: { ...stroke, elementId: crypto.randomUUID(),
          bounds: { minX, minY, maxX, maxY }, payload: bytes } }]);
      }
      store.queryViewport = query;
      mount({ layout: { pages: [[0, 0], [1, 0], [2, 0]], anchors: [] } });
      await new Promise(resolve => setTimeout(resolve, 250));
      click('[data-tool=highlighter]');
      pen('down', 215, 265); pen('move', 275, 265); pen('up', 310, 265);
      await flush();
      check((await rows()).length === 5, '未写入荧光笔');
      click('[data-s=hlOnly]');
      click('[data-act=eraser-clear]');
      await flush();
      check((await rows()).length === 4, '清页未遵守荧光笔过滤');
      click('[data-s=hlOnly]');
      click('[data-act=eraser-clear]');
      await flush();
      const kept = await rows();
      check(kept.length === 3 && kept.every(e => e.bounds.maxX > 768), '清页越界或漏删');
      click('[data-act=undo]');
      await flush();
      check((await rows()).length === 4, '清页撤销失败');

      click('[data-act=anchor-add]');
      click('[data-act=anchor-pop]');
      const field = get('.mkc-anchor-name');
      field.focus();
      for (const value of ['永', '永口', '永口心']) {
        field.value = value;
        field.dispatchEvent(new InputEvent('input', { bubbles: true, data: value }));
        check(document.activeElement === field && field.isConnected, '重命名丢失焦点');
      }
      await flush();
      const anchors = async () => (await store.listCanvases())[0].layout.anchors;
      const saved = await anchors();
      check(saved[0].name === '永口心', '连续输入未保存');
      editor.setReadOnly(true);
      click('[data-act=anchor-pop]');
      for (const selector of ['[data-act=anchor-add]', '[data-anchor-act=add-here]',
        '[data-anchor-act=update]', '[data-anchor-act=delete]', '.mkc-anchor-name']) {
        const el = get(selector);
        check(el.disabled, '只读控件可用 ' + selector);
        if (el.matches('input')) el.value = '只读状态不能保存';
        el.dispatchEvent(new Event(el.matches('input') ? 'input' : 'click', { bubbles: true }));
      }
      check(!get('[data-anchor-act=jump]').disabled, '只读模式禁止跳转');
      check(root.querySelectorAll('.mkc-anchor-btn').length === 1, '只读画布修改了定位点');
      editor.setReadOnly(false);
      click('[data-act=anchor-add]');
      await flush();
      const updated = await anchors();
      check(updated.length === 2 && updated[0].name === '永口心', '只读状态泄漏或恢复写权限失败');
      editor.destroy();

      // 滚动笔盒的裁切边界必须容得下选中笔尖，尤其是竖排的圆珠笔。
      const style = document.createElement('style');
      style.textContent = '.mkc-toolbar, .mkc-pen-art { transition: none !important; }';
      document.head.append(style);
      for (const dock of ['left', 'right', 'bottom', 'top']) {
        localStorage.setItem('memokeep.canvas.dock', JSON.stringify(dock));
        const vertical = dock === 'left' || dock === 'right';
        root.style.width = vertical ? '768px' : '390px';
        root.style.height = vertical ? '600px' : '844px';
        const board = C.mountCanvasEditor(root, { ink, store, canvasId: 'a' });
        const tray = get('.mkc-tray');
        check(get('.mkc-toolbar').classList.contains('vertical') === vertical, dock + ' 停靠错误');
        for (const button of tray.querySelectorAll('.mkc-pen')) {
          button.click();
          const art = button.querySelector('.mkc-pen-art').getBoundingClientRect();
          const clip = tray.getBoundingClientRect();
          check(button.classList.contains('on'), '未选中 ' + button.title);
          check(vertical ? art.right <= clip.right && art.right <= root.getBoundingClientRect().right
            : art.top >= clip.top && art.top >= root.getBoundingClientRect().top, dock + ' 笔尖裁切 ' + button.title);
        }
        if (vertical) tray.scrollTop = tray.scrollHeight;
        else tray.scrollLeft = tray.scrollWidth;
        check(vertical ? tray.scrollTop > 0 : tray.scrollLeft > 0, dock + ' 笔盒无法滚动');
        board.destroy();
      }
    });
    await page.evaluate(async () => {
      const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore();
      const root = document.querySelector('#board');
      root.style.cssText = 'width:768px;height:1004px';
      await store.createCanvas('photo', '图片');
      const src = document.createElement('canvas').toDataURL();
      await store.applyOps('photo', [{ op: 'add', element: {
        elementId: 'pic', kind: 'image', z: '1', version: '1',
        bounds: { minX: 324, minY: 442, maxX: 444, maxY: 562 },
        payload: new TextEncoder().encode(JSON.stringify({ src, nw: 120, nh: 120 })),
      } }]);
      let loaded;
      const ready = new Promise(resolve => { loaded = resolve; });
      const editor = C.mountCanvasEditor(root, { ink: C.canvasInk(), store, canvasId: 'photo',
        onStats: stats => { if (stats.strokes === 1) loaded(); } });
      const layer = root.querySelector('.mkc-imgedit'), wet = root.querySelector('.mkc-wet');
      const send = (target, type, x, y, pointerType = 'touch') => target.dispatchEvent(new PointerEvent(type, {
        pointerId: 8, pointerType, clientX: x, clientY: y, bubbles: true, cancelable: true, pressure: .5,
        buttons: type === 'pointerup' ? 0 : 1,
      }));
      const tap = (target, x, y) => {
        send(target, 'pointerdown', x, y);
        send(target, 'pointerup', x, y);
      };
      const check = (ok, message) => { if (!ok) throw Error(message); };
      await ready;
      tap(wet, 384, 502);
      check(layer.offsetWidth, '点击已有图片未选中');
      tap(layer, 600, 600);
      check(!layer.offsetWidth && document.elementFromPoint(600, 600) === wet, '空白处轻点后图片层仍拦截书写');
      tap(wet, 384, 502);
      check(layer.offsetWidth, '手指未重新选中图片');
      send(layer, 'pointerdown', 384, 502);
      send(layer, 'pointermove', 444, 502);
      send(layer, 'lostpointercapture', 444, 502);
      const box = root.querySelector('.mkc-imgsel').getBoundingClientRect();
      check(Math.abs(box.x + box.width / 2 - 384) < 1, '捕获丢失未还原图片位置');
      const handle = layer.querySelector('[data-h=se]');
      send(handle, 'pointerdown', 444, 562);
      send(layer, 'pointermove', 484, 602);
      check(root.querySelector('.mkc-imgsel').offsetWidth === 160, '缩放图片无响应');
      send(layer, 'pointercancel', 484, 602);
      check(root.querySelector('.mkc-imgsel').offsetWidth === 120, '取消缩放后图片未还原');
      tap(layer, 600, 600);
      check(!layer.offsetWidth && !root.querySelector('.mkc-image-btn.on'), '图片交互中断后不能取消选择');
      send(wet, 'pointerdown', 384, 502, 'pen');
      send(wet, 'pointermove', 385, 503, 'pen');
      send(wet, 'pointerup', 385, 503, 'pen');
      check(layer.offsetWidth, 'Apple Pencil 轻点未选中图片');
      send(layer, 'pointerdown', 600, 600, 'pen');
      send(layer, 'pointerup', 600, 600, 'pen');
      check(!layer.offsetWidth, 'Apple Pencil 点空白未取消选图');
      send(wet, 'pointerdown', 384, 502, 'pen');
      send(wet, 'pointercancel', 384, 502, 'pen');
      check(!layer.offsetWidth, '取消落笔不应选图');
      send(wet, 'pointerdown', 384, 502, 'pen');
      send(wet, 'pointermove', 390, 502, 'pen');
      send(wet, 'pointerup', 384, 502, 'pen');
      check(layer.offsetWidth, '轻点图片稍有抖动时未选图');
      tap(layer, 600, 600);
      send(wet, 'pointerdown', 384, 502, 'pen');
      send(wet, 'pointermove', 420, 516, 'pen');
      send(wet, 'pointerup', 550, 516, 'pen');
      await editor.flush();
      const all = () => store.queryViewport('photo', {minX:-1e6,minY:-1e6,maxX:1e6,maxY:1e6});
      check((await all()).length === 1, '从图片起笔不应留下笔迹');
      send(wet, 'pointerdown', 220, 500, 'pen');
      send(wet, 'pointermove', 280, 500, 'pen');
      send(wet, 'pointermove', 480, 500, 'pen');
      send(wet, 'pointerup', 520, 500, 'pen');
      await editor.flush();
      const edge = (await all()).find(e => e.kind === 'stroke');
      check(edge && edge.bounds.maxX <= 325 && edge.bounds.maxX > 300, '快速划过图片未在边缘收笔');
      send(wet, 'pointerdown', 600, 600, 'pen');
      send(wet, 'pointermove', 650, 650, 'pen');
      send(wet, 'pointerup', 680, 680, 'pen');
      await editor.flush();
      const rows = await store.queryViewport('photo', {minX:-1e6,minY:-1e6,maxX:1e6,maxY:1e6});
      check(rows.length === 3 && rows.filter(e => e.kind === 'stroke').length === 2, '取消选图后未恢复书写或生成了多余笔迹');
      editor.destroy();
      const board = C.createCanvasBoard(root, { store });
      await board.openById('photo');
      const title = root.querySelector('.mk-canvas-title');
      const selection = el => getComputedStyle(el).getPropertyValue('-webkit-user-select') || getComputedStyle(el).userSelect;
      check(selection(title) === 'none', '标题触发系统选词');
      title.click();
      const rename = root.querySelector('.mk-canvas-rename');
      check(rename && selection(rename) === 'text' && rename.selectionEnd === rename.value.length, '标题无法正常重命名');
      rename.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await board.close();
    });
    if (errors.length) throw Error(errors.join('\n'));
  });
}
