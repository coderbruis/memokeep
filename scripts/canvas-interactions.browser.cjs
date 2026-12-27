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
      if (url.protocol === 'blob:') return route.continue();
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
      const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore();
      const root = document.createElement('div');
      root.style.cssText = 'position:absolute;inset:0';
      document.body.append(root);
      const check = (ok, message) => { if (!ok) throw Error(message); };
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const rows = () => store.queryViewport('live', { minX: -1000, minY: -1000, maxX: 2000, maxY: 2000 });
      const pic = { elementId: 'pic', kind: 'image', z: '1', version: '1@desktop',
        bounds: { minX: 100, minY: 100, maxX: 180, maxY: 240 },
        payload: new TextEncoder().encode(JSON.stringify({ src: document.createElement('canvas').toDataURL(), nw: 80, nh: 140 })) };
      await store.createCanvas('live', '旧标题');
      await store.applyOps('live', [{ op: 'add', element: pic }]);
      let session;
      C.sessionObserver = {
        enter: () => store.renameCanvas('live', '打开时已改名'),
        ready() {}, opened: value => { session = value; }, committed() {}, closed() {},
      };
      const board = C.createCanvasBoard(root, { store });
      try {
        check(await board.openById('live') && board.current.title === '打开时已改名', '开图使用了过期列表');
        const wet = root.querySelector('.mkc-wet'), layer = root.querySelector('.mkc-imgedit');
        const send = (type, x, y) => wet.dispatchEvent(new PointerEvent('pointer' + type, {
          pointerId: 9, pointerType: 'pen', clientX: x, clientY: y + wet.getBoundingClientRect().top,
          buttons: type === 'up' ? 0 : 1, pressure: .5, bubbles: true, cancelable: true,
        }));
        await wait(150);
        send('down', 140, 160); send('up', 140, 160);
        check(layer.offsetWidth, '无法选中旧图');
        const next = { ...pic, bounds: { minX: 300, minY: 100, maxX: 420, maxY: 310 } };
        const update = await session.prepare({ items: [next] });
        check(await update(async () => true), '图片变更未能提交');
        await new Promise(requestAnimationFrame);
        const selection = root.querySelector('.mkc-imgsel');
        check(selection.offsetLeft === 300, '同版本号图片位置未更新 ' + selection.style.cssText);
        check(wet === root.querySelector('.mkc-wet'), '外部更新重建了编辑器');
        const remove = await session.prepare({ items: [{ elementId: 'pic', deleted: true }] });
        await remove(async () => false);
        check(layer.offsetWidth, '未提交的删除提前可见');
        await remove(async () => { await store.applyOps('live', [{ op: 'delete', elementId: 'pic', version: '2' }]); return true; });
        check(!layer.offsetWidth, '删除已选中图片后仍遮挡输入');
        const layout = { pages: [[0, 0], [1, 0]], anchors: [] };
        const apply = await session.prepare({ header: { title: '拼页', layout, paper: null }, items: [] });
        let release;
        const transaction = apply(() => new Promise(resolve => { release = resolve; }));
        send('down', 220, 250); send('move', 330, 270);
        check(!session.idle(), '提交中不应再接收第二次更新');
        send('up', 350, 280);
        await store.setLayout('live', layout);
        release(true);
        await transaction;
        check(await board.flush() && (await rows()).length === 1, '提交期间的笔画未保存');
        check(board.current.layout.pages.length === 2 && board.current.title === '拼页', '补页或标题丢失');
        wet.dispatchEvent(new WheelEvent('wheel', { deltaY: -20, ctrlKey: true, clientX: 300, clientY: 300, cancelable: true }));
        check(!session.idle(), '触控板缩放期间不应应用更新');
        await wait(220);
        const zoom = root.querySelector('.mkc-zoom-text');
        const before = zoom.textContent;
        check(before !== '100%', '缩放操作未生效');
        const other = { ...pic, elementId: 'other' };
        const add = await session.prepare({ items: [other] });
        await add(async () => { await store.applyOps('live', [{ op: 'add', element: other }]); return true; });
        await new Promise(requestAnimationFrame);
        check(zoom.textContent === before, '收到外部更新后缩放比例被重置');
        root.querySelector('[data-act=undo]').click();
        await board.flush();
        const remaining = await rows();
        check(remaining.length === 1 && remaining[0].elementId === 'other', '外部更新破坏了本地撤销记录');
      } finally {
        await board.close();
        delete C.sessionObserver;
        root.remove();
      }
    });
    await page.evaluate(async () => {
      const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore();
      const root = document.createElement('div');
      root.style.cssText = 'position:absolute;inset:0';
      document.body.append(root);
      const board = C.createCanvasBoard(root, { store });
      const check = (ok, message) => { if (!ok) throw Error(message); };
      try {
        for (const [w, h] of [[1426, 4096], [3840, 2160]]) {
          const id = 'png-' + w;
          await store.createCanvas(id, id);
          check(await board.openById(id), '无法打开高清图测试画布');
          const source = document.createElement('canvas');
          source.width = w; source.height = h;
          const ctx = source.getContext('2d');
          // 透明背景上画相隔一个像素的细线，先缩小再放大会破坏相邻像素的透明度。
          for (let x = 0; x < 32; x += 2) ctx.fillRect(x, 0, 1, h);
          const blob = await new Promise(resolve => source.toBlob(resolve, 'image/png'));
          const file = new File([blob], id + '.png', { type: 'image/png' });
          const paste = new Event('paste', { bubbles: true, cancelable: true });
          Object.defineProperty(paste, 'clipboardData', { value: { files: [file] } });
          root.dispatchEvent(paste);
          check(paste.defaultPrevented, '粘贴图片未被画布接收');
          // 不等图片出现就离开，关闭流程必须等待异步编码和保存。
          check(await board.close() && await board.openById(id), '粘贴后无法保存或重新打开');
          check(!root.querySelector('.mkc-imgedit').offsetWidth, '重开后遗留了图片选择层');
          const [element] = await store.queryViewport(id, { minX: -1e5, minY: -1e5, maxX: 1e5, maxY: 1e5 });
          const meta = element && C.readImage(element);
          check(meta?.asset && meta.nw === w && meta.nh === h, id + ' 原图尺寸丢失');
          const b = element.bounds;
          check(b.maxX - b.minX < w && b.maxY - b.minY < h, '画布初始显示尺寸应独立于原图尺寸');
          // 绕过编辑器缓存，直接从保存的资源解码。
          const image = new Image();
          image.src = await C.imageDataUrl(meta, key => store.getAsset(key));
          await image.decode();
          check(image.naturalWidth === w && image.naturalHeight === h, id + ' 资源被降采样');
          source.width = 32; source.height = 1;
          ctx.drawImage(image, 0, 0);
          const pixels = ctx.getImageData(0, 0, 32, 1).data;
          for (let x = 0; x < 32; x++) check(pixels[4 * x + 3] === (x % 2 ? 0 : 255), id + ' 细线或透明背景失真');
        }
      } finally {
        await board.close();
        root.remove();
      }
    });
    await page.evaluate(async () => {
      const C = window.MemoKeepCanvas, root = document.querySelector('#board');
      const store = C.createMemoryCanvasStore();
      await store.createCanvas('pages', '拼页');
      const host = document.createElement('style');
      host.textContent = 'button { min-height: 44px; }';
      document.head.append(host);
      const layout = { pages: [[0, 0], [1, 0]], anchors: [{ id: 'mid', name: '中间', wx: C.PAGE_W, wy: C.PAGE_H / 2, z: .55 }] };
      const editor = C.mountCanvasEditor(root, { ink: C.canvasInk(), store, canvasId: 'pages', layout });
      try {
        editor.locate({ anchorId: 'mid' });
        await new Promise(requestAnimationFrame);
        const x = root.clientWidth / 2, y = root.clientHeight / 2;
        function checkDot(key, cx, cy) {
          const hit = root.querySelector(`[data-k="${key}"]`);
          for (const part of [hit, hit.querySelector('.mkc-page-dot')]) {
            const r = part.getBoundingClientRect();
            if (Math.abs(r.left + r.width / 2 - cx) > 1 || Math.abs(r.top + r.height / 2 - cy) > 1)
              throw Error(`扩展点 ${key} 偏离页边中点，实际 (${r.left + r.width / 2}, ${r.top + r.height / 2})，预期 (${cx}, ${cy})`);
          }
          if (!hit.contains(document.elementFromPoint(cx, cy))) throw Error('扩展点无法命中 ' + key);
          return hit;
        }
        const bottom = y + C.PAGE_H * .55 / 2 + 16;
        checkDot('0,1', x - C.PAGE_W * .55 / 2, bottom);
        const right = checkDot('1,1', x + C.PAGE_W * .55 / 2, bottom);
        root.querySelector('.mkc-wet').dispatchEvent(new WheelEvent('wheel', { deltaX: 16, cancelable: true }));
        if (getComputedStyle(right).visibility !== 'hidden') throw Error('平移期间仍可误触旧扩展点');
        await new Promise(resolve => setTimeout(resolve, 200));
        checkDot('1,1', x + C.PAGE_W * .55 / 2 - 16, bottom).click();
        await editor.flush();
        const [saved] = await store.listCanvases();
        if (!saved.layout.pages.some(([c, r]) => c === 1 && r === 1)) throw Error('下方扩展点未在对应列加页');
      } finally {
        editor.destroy();
        host.remove();
      }
    });
    await page.evaluate(async () => {
      const C = window.MemoKeepCanvas, ink = C.canvasInk(), root = document.querySelector('#board');
      const store = C.createMemoryCanvasStore();
      await store.createCanvas('a', 'test');
      const query = store.queryViewport;
      const rows = () => query('a', { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 });
      const get = selector => root.querySelector(selector);
      const click = selector => {
        const el = get(selector);
        if (!el) throw Error('找不到画布控件 ' + selector);
        el.click();
      };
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

      // 第三页有一笔，初始视口只预取到第二页的一半。
      const [far] = await ink.commit({ tool: 0, color: 0x101010ff, width: 8, flags: 4 },
        new Float64Array([1736, 300, .7, 0, 0, 0, 1836, 300, .7, 0, 0, 20]), 1, .14);
      const [minX, minY, maxX, maxY] = far.bounds;
      await store.saveBatch('a', { ops: [{ op: 'add', element: {
        elementId: 'far', kind: 'stroke', z: 'z', version: '1@far', payload: far.bytes, bounds: { minX, minY, maxX, maxY },
      } }] });
      let count, loaded;
      const ready = new Promise(resolve => { loaded = resolve; });
      mount({ readOnly: true, layout: { pages: [[0, 0], [1, 0], [2, 0]] },
        onStats: stats => { count = stats.strokes; if (count) loaded(); } });
      await ready;
      const wet = get('.mkc-wet'), dry = get('.mkc-dry');
      const noteLayer = get('.mkc-notes-ink'), overviewLayer = get('.mkc-ovl');
      check(!noteLayer.width && !noteLayer.height, '没有便利贴笔迹时占用整屏缓冲区');
      const frame = () => new Promise(requestAnimationFrame);
      // WebKit 的触控板捏合与滚轮事件不同。同一帧多次改变倍率，只呈现最后的位置。
      const trackpad = (type, scale) => wet.dispatchEvent(Object.assign(new Event('gesture' + type, { cancelable: true }),
        { clientX: 350, clientY: 350, scale }));
      trackpad('start', 1);
      trackpad('change', 1.15); trackpad('change', 1.25);
      check(!dry.style.transform, '同帧的中间缩放写入了合成层');
      await frame();
      check(dry.style.transform.includes('scale(1.25)'), '未在首帧呈现最后一次触控板缩放');
      trackpad('change', 1); trackpad('end', 1);
      check(!dry.style.transform && !root.classList.contains('mkc-gesturing'), '触控板结束未同步收尾');
      const wheel = deltaX => wet.dispatchEvent(new WheelEvent('wheel', { deltaX, cancelable: true }));
      // A 已有缓存。B 的空结果迟到时，不能覆盖刚返回的 A。
      const slow = new Promise(start => {
        store.queryViewport = async (id, bounds) => {
          const result = await query(id, bounds);
          if (bounds.minX > 0) await new Promise(resolve => start(resolve));
          return result;
        };
      });
      wheel(3072);
      const finish = await slow;
      store.queryViewport = query;
      wheel(-3072);
      while (root.classList.contains('mkc-gesturing')) await frame();
      finish();
      await frame(); await frame();
      check(count > 0, '迟到的远处空视口覆盖了当前画面');

      const touch = (type, id, x, width = 10) => wet.dispatchEvent(new PointerEvent('pointer' + type, {
        pointerType: 'touch', pointerId: id, clientX: x, clientY: 300, width, bubbles: true, cancelable: true,
      }));
      const settled = () => !root.classList.contains('mkc-gesturing') && !dry.style.transform
        && !get('.mkc-notes').style.transform && get('.mkc-ovl').style.visibility === 'hidden';
      while (get('.mkc-ovl').width !== 2048) await frame();
      touch('down', 1, 200);
      const rect = root.getBoundingClientRect;
      let reads = 0;
      root.getBoundingClientRect = () => { reads++; return rect.call(root); };
      for (let i = 1; i <= 12; i++) touch('move', 1, 200 - 128 * i);
      delete root.getBoundingClientRect;
      check(reads === 0, '平移期间每次移动都不应重新读取画布布局');
      check(!dry.style.transform, '同帧平移未合并');
      await frame();
      check(dry.style.transform.includes('-1536px'), '平移未按本帧最后的位置呈现');
      touch('cancel', 1, 200 - 1536);
      const pixel = dry.getContext('2d').getImageData(500, 600, 1, 1).data;
      check(settled() && pixel[0] < 100 && pixel[3] === 255,
        '拖出两屏后，查询返回前远处笔迹闪空');
      touch('down', 1, 200); touch('move', 1, 200 + 1536); touch('cancel', 1, 200 + 1536);

      // 双指同向拖动时，两个 pointermove 可能跨帧到达。先到的一指也应带动画面，不能先缩放再弹回。
      const zoomLabel = () => get('.mkc-zoom-text').textContent;
      const panFrame = async dx => {
        await frame();
        const m = new DOMMatrix(dry.style.transform);
        check(zoomLabel() === '100%' && m.a === 1 && m.d === 1,
          '双指平移误触缩放 ' + zoomLabel() + ' ' + dry.style.transform);
        check(Math.abs(m.e - dx) < 1 && Math.abs(m.f) < 1, '画面未跟随双指中心 ' + dry.style.transform);
      };
      touch('down', 1, 200); touch('down', 2, 440);
      touch('move', 1, 240); await panFrame(20);
      touch('move', 2, 482); await panFrame(41);
      touch('move', 2, 507); await panFrame(53.5);
      touch('move', 1, 265); await panFrame(66);
      touch('move', 1, 305); touch('move', 2, 542); await panFrame(103.5);
      touch('cancel', 1, 305); touch('up', 2, 542);
      check(settled() && zoomLabel() === '100%', '取消平移后倍率发生变化');

      // 新一轮手势要立即识别明确的捏合、张开，不能沿用上次平移的判断。
      touch('down', 1, 200); touch('down', 2, 440);
      touch('move', 1, 230); touch('move', 2, 410); await frame();
      check(zoomLabel() === '75%', '平移取消后双指捏合失效 ' + zoomLabel());
      touch('up', 2, 410); touch('up', 1, 230);
      check(settled() && zoomLabel() === '75%', '松手后未保留捏合倍率');
      touch('down', 1, 230); touch('down', 2, 410);
      touch('move', 2, 440); touch('move', 1, 200); await frame();
      check(zoomLabel() === '100%', '松手后新一轮双指张开失效 ' + zoomLabel());
      touch('up', 1, 200); touch('up', 2, 440);
      check(settled() && zoomLabel() === '100%', '双指张开后未收尾');

      touch('down', 1, 200); touch('down', 2, 440);
      touch('move', 2, 560);
      await frame();
      check(root.classList.contains('mkc-gesturing') && dry.style.transform, '双指缩放未应用图层变换');
      touch('move', 2, 620);
      touch('up', 2, 620);
      check(settled() && get('.mkc-zoom-text').textContent === '175%', '快速缩放抬指后未立即按最终比例还原图层');
      touch('up', 1, 200);
      for (const reason of ['取消', '手掌', '落笔']) {
        touch('down', 1, 200); touch('move', 1, 320);
        check(root.classList.contains('mkc-gesturing'), '单指平移未开始');
        if (reason === '取消') touch('cancel', 1, 320);
        if (reason === '手掌') touch('move', 1, 330, 100);
        if (reason === '落笔') pen('down', 410, 300);
        check(settled(), reason + '打断平移后仍留在手势状态');
        if (reason !== '取消') touch('up', 1, 320);
        if (reason === '落笔') pen('up', 410, 300);
        await frame();
        check(settled(), reason + '打断平移后仍在惯性滑动');
      }
      pen('down', 410, 300);
      touch('down', 1, 200); touch('down', 2, 440); touch('move', 2, 520);
      check(settled(), '笔未抬起时触摸触发缩放');
      touch('up', 1, 200); touch('up', 2, 520); pen('up', 410, 300);
      touch('down', 1, 200); touch('move', 1, 320); touch('down', 2, 440, 110);
      check(settled(), '刚抬笔时单指或手掌触发手势');
      touch('up', 2, 440); touch('up', 1, 320);
      touch('down', 1, 200); touch('down', 2, 440); touch('move', 2, 520);
      check(root.classList.contains('mkc-gesturing'), '抬笔后立即双指缩放被防误触拦截');
      touch('up', 2, 520); touch('up', 1, 200);
      check(settled(), '抬笔后双指缩放未收尾');
      pen('down', 410, 300); pen('up', 410, 300);
      touch('down', 1, 200);
      await new Promise(resolve => setTimeout(resolve, 350));
      touch('down', 2, 440);
      check(settled(), '被忽略的旧触点与新手指意外组成双指手势');
      touch('up', 2, 440); touch('up', 1, 200);
      editor.destroy();
      await frame();
      check([wet, dry, noteLayer, overviewLayer].every(c => !c.width && !c.height), '关闭后画布仍保留像素缓冲区');

      // 只放一近一远两笔，手势补入远处内容后，预取应仅移除离屏条目。
      await store.createCanvas('prefetch', 'prefetch');
      await store.saveBatch('prefetch', { ops: [stroke, {
        elementId: 'far', kind: 'stroke', z: 'z', version: '1@far', payload: far.bytes,
        bounds: { minX, minY, maxX, maxY },
      }].map(element => ({ op: 'add', element })) });
      let seen = 0;
      mount({ canvasId: 'prefetch', readOnly: true, layout: { pages: [[0, 0], [1, 0], [2, 0]] },
        onStats: s => { seen = s.strokes; } });
      const waitCount = async n => {
        const until = performance.now() + 2000;
        while ((seen !== n || get('.mkc-ovl').width !== 2048) && performance.now() < until) await frame();
        check(seen === n, '预取笔数 ' + seen + '，预期 ' + n);
      };
      await waitCount(1);
      const swipe = (type, x, pointerId = 1) => get('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type, {
        pointerType: 'touch', pointerId, clientX: x, clientY: 300, width: 10, bubbles: true, cancelable: true,
      }));
      swipe('down', 200); swipe('move', -1336); swipe('cancel', -1336);
      check(seen === 2, '松手时未从整板补入远处笔迹');
      const context = get('.mkc-dry').getContext('2d'), clear = context.clearRect;
      let clears = 0;
      context.clearRect = function (...args) { clears++; return clear.apply(this, args); };
      await waitCount(1);
      await frame();
      context.clearRect = clear;
      check(!clears, '异步预取移除屏外笔迹时不应重复清屏');
      editor.destroy();

      // 独立画布：真实 Worker、存储重开、两笔一次套索、自动处理不吞掉逐笔撤销。
      await store.createCanvas('natural', 'natural');
      const strokes = () => query('natural', { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 });
      const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
      const strength = (selector, value) => {
        const input = get(selector);
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const write = y => {
        pen('down', 250, y);
        for (let x = 255; x < 450; x += 5) pen('move', x, y + (x % 10 ? 1 : -1));
        pen('up', 450, y);
      };
      const payloads = async () => (await strokes()).sort((a, b) => a.z.localeCompare(b.z)).map(s => [...s.payload]);
      const openWriting = () => {
        click('[data-act=writing]');
        click('[data-act=pen-natural]');
        check(get('[data-natural=auto]').offsetWidth && !get('[data-natural-mode]'), '实时字迹美化应只有一个开关');
      };
      mount({ canvasId: 'natural' });
      click('[data-type=fountain]');
      check(!get('.mkc-pen-pop [data-natural], .mkc-pen-pop [data-act=pen-natural]'), '画笔参数仍有美化入口');
      openWriting();
      check(!get('[data-natural=auto]').checked, '默认改动了书写设置');
      click('[data-act=writing]');
      write(446); write(454);
      await flush();
      const original = await payloads();
      check(original.length === 2 && original.every(p => p[0] === 1), '未开启自动美化却修改了原迹');
      click('[data-tool=lasso]');
      await box(350, 450);
      strength('.mkc-edit-bar input', 76);
      click('[data-edit=natural]');
      await flush();
      const styled = await payloads();
      check(styled.length === 2 && styled.every(p => p[0] === 2 && p[1] === 76), '批量美化或强度无效');
      click('[data-act=undo]'); await flush();
      check(JSON.stringify(await payloads()) === JSON.stringify(original), '批量美化未整批撤销');
      // 收到真实 Worker 的请求发出信号后立即离开选区，确保结果尚未返回。
      for (const leave of ['[data-edit=close]', '[data-type=fountain]']) {
        click('[data-tool=lasso]');
        await box(350, 450);
        const restyle = ink.restyle;
        const sent = new Promise(resolve => {
          ink.restyle = (...args) => { const request = restyle(...args); resolve(); return request; };
        });
        try {
          click('[data-edit=natural]');
          await sent;
          click(leave);
          await flush();
        } finally { ink.restyle = restyle; }
        check(JSON.stringify(await payloads()) === JSON.stringify(styled), '离开选区丢失套索美化 ' + leave);
        check(!get('.mkc-edit-preview polyline'), '美化回包重新打开已关闭的选区 ' + leave);
        click('[data-act=undo]'); await flush();
        check(JSON.stringify(await payloads()) === JSON.stringify(original), '离开选区后无法撤销美化');
      }
      click('[data-act=redo]'); await flush();
      check(JSON.stringify(await payloads()) === JSON.stringify(styled), '批量重做丢失强度');
      mount({ canvasId: 'natural', layout: { pages: [[0, 0], [1, 0], [2, 0]] },
        onStats: s => { seen = s.strokes; } });
      await waitCount(2);
      click('[data-tool=lasso]');
      await box(350, 450);
      click('[data-edit=original]'); await flush();
      check(JSON.stringify(await payloads()) === JSON.stringify(original), '重开后未恢复原始字节');
      click('[data-type=fountain]'); openWriting();
      check(get('[data-natural=strength]').value === '76', '强度未持久化');
      strength('[data-natural=strength]', 42);
      click('[data-natural=auto]');
      click('[data-act=writing]');
      write(550);
      await pause(200);
      check((await payloads())[2]?.[0] === 1, '停笔前已美化或原迹未先保存');
      pen('down', 250, 620); pen('move', 260, 621);
      await pause(480);
      check((await payloads())[2]?.[0] === 1, '仍在写字时不应美化');
      pen('move', 270, 619); pen('up', 280, 620);
      await pause(900);
      const auto = await payloads();
      check(auto.length === 4 && auto.slice(2).every(p => p[0] === 2 && p[1] === 42), '停笔未按指定强度美化');
      click('[data-act=undo]'); await flush();
      check((await payloads()).length === 3, '自动美化不应新增撤销步骤');
      click('[data-act=undo]'); await flush();
      check(JSON.stringify(await payloads()) === JSON.stringify(original), '逐笔撤销误伤之前的笔迹');
      write(550); await flush();
      const closed = await payloads();
      check(closed.length === 3 && closed[2][1] === 42, '退出画布前未提交美化或旧编辑器仍在响应撤销');
      write(620); click('[data-act=undo]'); await flush();
      check((await payloads()).length === 3, '延迟任务复活已撤销笔迹');
      // 在停笔计时结束前明确恢复，后续延迟任务不能覆盖本次选择。
      write(700);
      click('[data-tool=lasso]');
      pen('down', 330, 680); pen('move', 370, 680); pen('move', 370, 720);
      pen('move', 330, 720); pen('up', 330, 680);
      for (let i = 0; i < 40 && !get('[data-edit=original]'); i++) await pause(10);
      click('[data-edit=original]'); await flush();
      check((await payloads())[3]?.[0] === 1, '已手动恢复的笔迹被延迟任务覆盖');
      // 抬笔后立即双指平移，等视口实际淘汰旧笔迹再处理；折返时应只剩一份美化结果。
      click('[data-type=fountain]');
      const panBy = dx => {
        swipe('down', 200); swipe('down', 400, 2);
        swipe('move', 200 + dx); swipe('move', 400 + dx, 2);
        swipe('up', 200 + dx); swipe('up', 400 + dx, 2);
      };
      const beforePan = await payloads();
      write(780);
      panBy(-1536);
      await waitCount(0);
      await flush();
      panBy(1536);
      await waitCount(5);
      const afterPan = await payloads();
      check(afterPan.length === 5 && afterPan[4][0] === 2 && afterPan[4][1] === 42, '移出缓存的笔迹漏美化');
      click('[data-act=undo]'); await flush();
      check(JSON.stringify(await payloads()) === JSON.stringify(beforePan), '折返后未逐笔撤销美化结果');

      // 中键拖动和单指滑动共用惯性逻辑，且不会被抬笔后的单指防误触拦截。
      write(850);
      for (const [type, x] of [['down', 400], ['move', 280], ['up', 280]]) {
        get('.mkc-wet').dispatchEvent(new PointerEvent('pointer' + type, {
          pointerType: 'mouse', pointerId: 4, button: 1, clientX: x, clientY: 300, bubbles: true, cancelable: true,
        }));
      }
      check(root.classList.contains('mkc-gesturing'), '未进入惯性滑动');
      await flush();
      check(!root.classList.contains('mkc-gesturing') && (await payloads())[4]?.[1] === 42,
        '惯性滑动中退出画布时遗漏美化');
      openWriting(); click('[data-natural=auto]');
      editor.destroy();

      // 用实际笔迹 Worker、存储和页面，只替换平台识别器。
      const savedPens = localStorage.getItem('memokeep.canvas.pens');
      await store.createCanvas('word', 'word');
      const wordRows = () => query('word', { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 });
      const bytes = list => JSON.stringify(list.map(e => [...e.payload]).sort());
      let confidence = .98, calls = 0;
      store.recognizeHandwriting = async ({ png, language }) => {
        check(png.startsWith('iVBORw0KG') && language === 'en', '识别输入有误');
        calls++;
        return { text: 'Good', confidence };
      };
      const mobileButtons = document.createElement('style');
      mobileButtons.textContent = 'button { min-height: 44px; }';
      document.head.append(mobileButtons);
      mount({ canvasId: 'word' });
      openWriting(); click('[data-natural=auto]');
      click('[data-act=word-language]'); click('[data-word-language=en]');
      click('[data-act=word-fonts]'); click('[data-word-font=serif]'); click('[data-act=writing]');
      const penPair = y => {
        for (const x of [340, 352]) {
          pen('down', x, y - 10); pen('move', x + 6, y); pen('up', x, y + 10);
        }
      };
      penPair(500);
      for (let i = 0; i < 50 && (await wordRows()).length !== 2; i++) await pause(10);
      const originals = await wordRows();
      check(originals.length === 2 && !calls, '识别阻塞了原笔落盘');
      for (let i = 0; i < 100 && !get('[data-note=word]'); i++) await pause(20);
      await flush();
      const result = await wordRows(), note = C.readNote(result[0]);
      check(calls === 1 && result.length === 1 && note?.text === 'Good' &&
        note.handwriting?.font === 'serif' && note.handwriting.strokes.length === 2, '停笔未按选定字体合成整词');
      check(Math.abs(get('[data-note=word]').offsetHeight - note.h) < 1, '移动端最小按钮高度撑大了识别词');
      click('[data-act=undo]'); await flush();
      check(bytes(await wordRows()) === bytes(originals), '实时字迹美化未整词撤销');
      click('[data-act=redo]'); await flush();
      mount({ canvasId: 'word' });
      for (let i = 0; i < 50 && !get('[data-note=word]'); i++) await pause(10);
      click('[data-note=word]'); click('[data-format=restore]'); await flush(); await frame();
      check(bytes(await wordRows()) === bytes(originals) && calls === 1, '重开恢复原迹后字节变化或重复识别');
      confidence = .75;
      penPair(600); await flush();
      check(calls === 2 && (await wordRows()).length === 4 && !get('[data-note=word]'), '低置信度处理错误 ' + calls + '/' + (await wordRows()).length);
      confidence = 1;
      click('[data-tool=lasso]'); await box(350, 600);
      check(get('[data-edit=word]').textContent === '实时字迹美化' && !get('[data-edit=natural]'), '套索美化入口未统一');
      click('[data-edit=word]'); click('[data-edit=close]');
      await flush(); await frame();
      check(calls === 3 && (await wordRows()).length === 3 && get('[data-note=word]'), '套索识别失败');
      editor.destroy();
      mobileButtons.remove();
      delete store.recognizeHandwriting;
      localStorage.setItem('memokeep.canvas.pens', savedPens);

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
    await page.evaluate(async () => {
      const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore();
      const root = document.createElement('div');
      root.style.cssText = 'position:absolute;inset:0';
      document.body.append(root);
      const get = selector => root.querySelector(selector);
      const check = (ok, message) => { if (!ok) throw Error(message); };
      const tap = button => {
        button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
        button.click();
      };
      store.recognizeHandwriting = async () => null;
      await store.createCanvas('writing', '书写设置');
      const board = C.createCanvasBoard(root, { store });
      try {
        await board.openById('writing');
        const plus = get('.mk-canvas-bar [data-act=writing]'), pop = get('.mkc-writing-pop');
        const exportMenu = get('.mk-canvas-export-menu');
        tap(plus);
        check(plus.getAttribute('aria-expanded') === 'true' && get('[data-act=pen-natural]').offsetWidth, '加号未打开书写菜单');
        tap(get('.mk-canvas-export-btn'));
        check(!exportMenu.hidden && !pop.offsetWidth && plus.getAttribute('aria-expanded') === 'false', '导出未关闭书写菜单');
        tap(plus);
        tap(get('[data-act=pen-natural]'));
        check(exportMenu.hidden && get('[data-act=word-fonts]').offsetWidth, '书写设置未关闭导出或缺少字体选项');
        for (const width of [768, 375]) {
          root.style.width = width + 'px';
          root.style.height = '440px';
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const panel = pop.getBoundingClientRect(), area = root.getBoundingClientRect(), icon = plus.getBoundingClientRect();
          check(panel.top >= icon.bottom && panel.left >= area.left && panel.right <= area.right && panel.bottom <= area.bottom &&
            panel.left < icon.left && panel.right >= icon.left, '书写设置未对齐加号或超出画布 ' + width);
        }
        tap(get('[data-act=word-fonts]')); tap(get('[data-act=natural-back]'));
        check(get('[data-natural=auto]').offsetWidth, '字体页未返回美化设置');
        tap(get('[data-act=natural-back]'));
        check(get('[data-act=pen-natural]').offsetWidth, '美化设置未返回加号菜单');
        const wet = get('.mkc-wet');
        for (const type of ['pointerdown', 'pointerup']) wet.dispatchEvent(new PointerEvent(type, {
          bubbles: true, pointerId: 12, pointerType: 'touch', clientX: 120, clientY: 180, buttons: type === 'pointerdown' ? 1 : 0,
        }));
        await board.flush();
        check(!pop.offsetWidth && plus.getAttribute('aria-expanded') === 'false' &&
          !(await store.queryViewport('writing', { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 })).length,
          '点击画布关闭书写设置时误落笔');
        tap(plus);
        plus.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        check(!pop.offsetWidth && document.activeElement === plus, 'Esc 未收起菜单并返回加号');
        tap(plus);
        await board.close();
        await board.open({ ...(await store.listCanvases())[0], writable: false });
        check(root.querySelectorAll('[data-act=writing]').length === 1 && get('[data-act=writing]').disabled &&
          !get('.mkc-writing-pop.on'), '重开只读画布时书写按钮重复、未禁用或菜单未收起');
      } finally {
        await board.close();
        root.remove();
      }
    });
    await page.evaluate(async () => {
      const C = window.MemoKeepCanvas;
      const check = (ok, message) => { if (!ok) throw Error(message); };
      const root = document.createElement('div');
      document.body.append(root);
      const list = ['a', 'b', 'c', 'empty'].map((canvasId, i) =>
        ({ canvasId, title: canvasId, updatedAt: i + 1, writable: true }));
      const store = { listCanvases: async () => structuredClone(list) };
      const read = C.collectStrokes, draw = C.drawThumbnail;
      const reads = [], draws = [];
      let pending, fail = false;
      C.collectStrokes = async (_, __, id) => {
        reads.push(id);
        const { updatedAt, empty } = list.find(c => c.canvasId === id);
        if (fail) throw Error('temporary read failure');
        if (pending) await pending;
        return { bounds: id !== 'empty' && !empty, updatedAt };
      };
      C.drawThumbnail = (image, data) => {
        draws.push(data.updatedAt);
        image.dataset.version = data.updatedAt;
        return image;
      };
      const card = id => root.querySelector(`[data-library-card="${id}"]`);
      const image = id => card(id)?.querySelector('canvas');
      const settle = () => new Promise(done => setTimeout(done, 0));
      try {
        const grid = C.createCanvasPage(root, { store });
        const refresh = async () => { await grid.refresh(); await settle(); };
        await refresh();
        check(reads.length === 4 && draws.length === 3, '列表首屏加载不完整');
        reads.length = draws.length = 0;
        const oldA = image('a'), oldB = image('b'), oldCard = card('b');
        const input = root.querySelector('.mk-canvas-search');
        input.focus();
        const changes = [];
        const observer = new MutationObserver(records => changes.push(...records));
        observer.observe(oldB.parentNode, { childList: true });
        list[0].updatedAt += 6;
        await refresh();
        check(reads.join() === 'a' && draws.join() === '7', '重复读取或绘制未变化画布');
        check(card('b') === oldCard && image('b') === oldB && !changes.length, '未变化的缩略图重新挂载');
        check(image('a') !== oldA && root.querySelector('[data-library-card]') === card('a'), '新版本未按修改时间排到第一');
        check(input === document.activeElement && root.querySelectorAll('.mk-library-actions').length === 4, '搜索失焦或整理按钮重复');
        observer.disconnect();
        const last = image('a');
        let release;
        pending = new Promise(done => { release = done; });
        list[0].updatedAt = 8;
        await refresh();
        check(image('a') === last, '慢速加载时清空了旧图');
        pending = null;
        list[0].updatedAt = 9;
        await refresh();
        release();
        await settle();
        await refresh();
        check(draws.join() === '7,9' && image('a').dataset.version === '9', '过期结果覆盖了新图或污染缓存');
        fail = true;
        list[0].updatedAt = 10;
        await refresh();
        check(image('a').dataset.version === '9', '读取失败时未保留旧图');
        fail = false;
        list[0].empty = true;
        await refresh();
        check(!image('a') && card('a').querySelector('.mk-canvas-thumb svg'), '清空画布后仍显示历史笔迹');
        list[1].layout = { organization: { favorite: true } };
        list[1].title = '新名称';
        list.splice(2, 1);
        await refresh();
        check(!card('c') && image('b') === oldB && card('b').title === '新名称', '删除或更新卡片元数据异常');
        check(card('b').querySelector('[aria-label="取消收藏"]'), '收藏状态没有更新');
        check(input === document.activeElement, '同步目录或增删画布打断搜索输入');
        let finish;
        const current = store.listCanvases;
        store.listCanvases = () => new Promise(done => { finish = done; });
        const stale = grid.refresh();
        store.listCanvases = current;
        await refresh();
        finish([]);
        await stale;
        check(image('b') === oldB, '旧列表响应清除了新列表');
        await grid.refresh({ reset: true });
        await settle();
        check(image('b') && image('b') !== oldB, '恢复工作空间时复用了原库的缩略图');
      } finally {
        C.collectStrokes = read;
        C.drawThumbnail = draw;
        root.remove();
      }
    });
    if (errors.length) throw Error(errors.join('\n'));
  });
}
