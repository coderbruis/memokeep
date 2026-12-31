// 安装 Playwright 及 WebKit、Chromium 后运行 node --test scripts/canvas-interactions.browser.cjs。
// 只加载社区版静态资源，使用内存存储和真实笔迹 Worker。
const test = require('node:test');
const path = require('node:path');
const fs = require('node:fs');
const { webkit, chromium } = require('playwright');
const root = path.resolve(__dirname, '../web');
const scripts = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  .split('\n').filter(line => line.includes('src="canvas/')).join('\n');

// 真实切换视口，覆盖分屏时标题、笔盒和安全区共同改变可用空间的情况。
async function checkToolbarDock(page) {
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 507, height: 768 });
  const board = await page.evaluateHandle(async () => {
    const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore();
    const root = document.createElement('div');
    root.style.cssText = 'position:fixed;inset:20px 0 0';
    document.body.append(root);
    await store.createCanvas('dock', '分屏下的画布标题');
    const board = C.createCanvasBoard(root, { store });
    root.querySelector('.mk-canvas-bar').style.top = '20px';
    await board.openById('dock');
    return { board, root };
  });
  try {
    for (const width of [507, 320, 428, 490, 1536, 2048, 507]) {
      await page.setViewportSize({ width, height: 768 });
      await board.evaluate(async ({ root }) => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const rect = selector => root.querySelector(selector).getBoundingClientRect();
        const area = root.getBoundingClientRect(), bar = rect('.mk-canvas-bar'), pen = rect('.mkc-toolbar');
        if (bar.left - area.left >= pen.width + 24) {
          if (pen.right > bar.left - 11 || pen.top >= bar.bottom) throw Error('宽屏笔栏未与顶栏并排');
        } else {
          if (pen.top < bar.bottom + 11) throw Error('横向笔栏与顶栏重叠 ' + innerWidth);
          const checkCenter = () => {
            const r = rect('.mkc-toolbar');
            if (Math.abs(r.left + r.right - area.left - area.right) > 1) throw Error('分屏笔栏未居中 ' + innerWidth);
          };
          checkCenter();
          if (innerWidth === 1536) {
            const toggle = root.querySelector('.mk-canvas-labels-toggle');
            for (let i = 0; i < 2; i++) {
              toggle.click();
              await new Promise(requestAnimationFrame);
              checkCenter();
            }
          }
        }
        if (pen.left < area.left || pen.right > area.right || rect('.mkc-tray').width < rect('.mkc-tray .mkc-pen').width)
          throw Error('分屏笔栏超出画布或无法选笔 ' + innerWidth);
        for (const selector of ['[data-act=ruler]', '.mkc-image-btn', '.mkc-eraser-btn', '.mkc-cur']) {
          const r = rect(selector);
          if (r.width && (r.left < pen.left || r.right > pen.right || r.top < pen.top || r.bottom > pen.bottom))
            throw Error('工具超出笔栏 ' + selector + ' ' + innerWidth);
        }
      });
    }
  } finally {
    await board.evaluate(async ({ board, root }) => { await board.close(); root.remove(); });
    await board.dispose();
    await page.setViewportSize(viewport);
  }
}

// 只读单层 Canvas 的像素无法检出合成后才出现的接缝。斜拖同时露出右、下两边，在松手前比较截图。
async function checkPaperSeam(page) {
  const editor = await page.evaluateHandle(async () => {
    const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore(), root = document.querySelector('#board');
    await store.createCanvas('grid', '网格纸');
    const ed = C.mountCanvasEditor(root, { store, ink: C.canvasInk(), canvasId: 'grid', readOnly: true,
      paper: { kind: 'grid', spacing: 24, background: '#FFFDF8', guide: '#D9D3C4' } });
    const wet = root.querySelector('.mkc-wet');
    wet.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -Math.log(1.64) / .01,
      clientX: 74, clientY: 193.375, cancelable: true }));
    const until = performance.now() + 3000;
    while (root.classList.contains('mkc-gesturing') || root.querySelector('.mkc-ovl').width !== C.PAGE_W) {
      if (performance.now() >= until) throw Error('网格纸预览未就绪或缩放手势未结束');
      await new Promise(requestAnimationFrame);
    }
    for (const [event, x, y] of [['pointerdown', 420, 350], ['pointermove', 230, 200]]) {
      wet.dispatchEvent(new PointerEvent(event, { pointerType: 'touch', pointerId: 1, clientX: x, clientY: y,
        width: 14, height: 14, bubbles: true, cancelable: true }));
    }
    await new Promise(requestAnimationFrame);
    return ed;
  });
  try {
    const png = await page.screenshot();
    await page.evaluate(async data => {
      const root = document.querySelector('#board'), dry = root.querySelector('.mkc-dry').getBoundingClientRect();
      if (dry.right !== 578 || dry.bottom !== 854 || root.querySelector('.mkc-ovl').style.visibility !== 'visible')
        throw Error('未在干墨和预览同时可见时采样');
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.width; canvas.height = img.height;
      const c = canvas.getContext('2d');
      c.drawImage(img, 0, 0);
      const pixels = c.getImageData(0, 0, img.width, img.height).data;
      const green = (x, y) => pixels[(y * img.width + x) * 4 + 1];
      function compare(start, end, before, after) {
        let ink = 0;
        for (let i = start * 2; i < end * 2; i++) {
          const a = before(i), b = after(i);
          if (Math.abs(a - b) > 2) throw Error('纸纹错位或深浅不一致，像素 ' + i + '，' + a + ' / ' + b);
          if (a < 230) ink++;
        }
        if (ink < 10 || ink > 40) throw Error('未采到有效网格线');
      }
      compare(300, 740, y => green(520 * 2, y), y => green(640 * 2, y));
      compare(200, 500, x => green(x, 810 * 2), x => green(x, 895 * 2));
    }, png.toString('base64'));
  } finally {
    await editor.evaluate(ed => ed.destroy());
    await editor.dispose();
  }
}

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
    await checkToolbarDock(page);
    await checkPaperSeam(page);
    // 短笔和点画常落在上一笔的命中范围内。书写时每次抬笔都要落库，图形工具仍可主动点选。
    await page.evaluate(async () => {
      const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore(), root = document.querySelector('#board');
      await store.createCanvas('dots', '折笔和点画');
      const editor = C.mountCanvasEditor(root, { store, ink: C.canvasInk(), canvasId: 'dots' });
      const get = selector => root.querySelector(selector);
      const rows = async () => {
        if (!(await editor.flush()).success) throw Error('点画测试未完成保存');
        return store.queryViewport('dots', { minX: -1000, minY: -1000, maxX: 2000, maxY: 2000 });
      };
      const stroke = (pointerType, points) => {
        points.forEach(([clientX, clientY], i) => {
          const end = i === points.length - 1;
          get('.mkc-wet').dispatchEvent(new PointerEvent(end ? 'pointerup' : i ? 'pointermove' : 'pointerdown', {
            pointerType, pointerId: 1, clientX, clientY, pressure: .5, buttons: end ? 0 : 1, bubbles: true, cancelable: true,
          }));
        });
        return rows();
      };
      // 等待延迟规整确实替换了原笔，再检查它是否错误地打开选框。
      const waitForSnap = async before => {
        const id = before.at(-1).elementId;
        const until = performance.now() + 3500;
        while (performance.now() < until) {
          await new Promise(resolve => setTimeout(resolve, 50));
          const after = await rows();
          if (after.length === before.length && !after.some(e => e.elementId === id)) return;
        }
        throw Error('手绘规整没有完成');
      };
      const selected = () => !!get('.mkc-edit-bar:not([hidden]) [data-edit=flipV]');
      try {
        // 先模拟手指，避免手写笔抬起后的防误触时间窗。
        let count = 0;
        for (const type of ['touch', 'mouse', 'pen']) {
          for (const points of [
            [[300, 300], [340, 297], [360, 296], [359, 309], [335, 340]],
            [[343, 310], [345, 311], [346, 312]],
            [[360, 305], [360, 305]],
          ]) {
            const saved = await stroke(type, points);
            if (saved.length !== ++count || selected())
              throw Error(type + ' 书写时误选已有笔迹或丢失第 ' + count + ' 笔');
          }
        }
        get('[data-tool=shape]').click();
        get('[data-edit=rect]').click();
        await stroke('pen', [[400, 480], [500, 510], [600, 560]]);
        get('[data-edit=close]').click();
        await stroke('pen', [[500, 480], [500, 480]]);
        if (!selected()) throw Error('图形工具无法重新选中矩形');
        get('[data-edit=rot90]').click();
        const saved = await rows(), b = saved.at(-1).bounds;
        if (saved.length !== count + 1 || b.maxX - b.minX >= b.maxY - b.minY)
          throw Error('选中矩形后旋转未生效或改动了手写笔迹数量');
        get('[data-edit=close]').click();
        get('[data-edit=auto]').click();
        const line = Array.from({ length: 12 }, (_, i) => [300 + i * 15, 400 + i % 2]);
        await waitForSnap(await stroke('pen', line));
        if (!selected()) throw Error('主动使用图形工具规整后未选中图形');
        get('[data-tool=pen][data-type=fountain]').click();
        get('[data-writing-shape]').click();
        await waitForSnap(await stroke('pen', line));
        if (selected()) throw Error('普通笔自动规整后不应弹出图形选框');
        const panned = await stroke('touch', [[355, 400], [355, 400]]);
        if (selected() || panned.length !== count + 3) throw Error('手指平移模式下轻点误触选框或落笔');
        const dotted = await stroke('pen', [[355, 400], [355, 400]]);
        if (selected() || dotted.length !== count + 4) throw Error('规整后的图形附近吞掉点画');
        get('[data-writing-shape]').click();
      } finally { editor.destroy(); }
    });
    // 整板读取失败后，重新定位应按版本复用条目，不能按同一个 ID 把旧文字盖回去。
    await page.evaluate(async () => {
      const C = window.MemoKeepCanvas, root = document.querySelector('#board'), store = C.createMemoryCanvasStore();
      const bounds = { minX: 100, minY: 100, maxX: 270, maxY: 220 };
      let revision = 1, failed = false;
      store.queryViewport = async (id, area) => {
        if (area.minX > 0) { failed = true; throw Error('snapshot unavailable'); }
        const note = { v: 1, style: 'textbox', text: 'v' + revision, w: 170, h: 120 };
        return [{ elementId: 'label', version: revision + '@remote', z: '1', kind: C.NOTE_KIND,
          bounds, payload: new TextEncoder().encode(JSON.stringify(note)) }];
      };
      // 单页已被首屏覆盖，不再单独读整板。让第二页的后台补读失败，核对回退路径。
      const editor = C.mountCanvasEditor(root, { store, ink: C.canvasInk(), canvasId: 'fallback', readOnly: true,
        layout: { pages: [[0, 0], [1, 0], [2, 0]] } });
      async function expectText(value) {
        const until = performance.now() + 1500;
        while (root.querySelector('.mkc-note textarea')?.value !== value) {
          if (performance.now() >= until) throw Error('视口未显示最新文字 ' + value);
          await new Promise(requestAnimationFrame);
        }
      }
      try {
        await expectText('v1');
        await new Promise(requestAnimationFrame);
        if (!failed) throw Error('没有模拟到后台补读失败');
        revision++;
        editor.locate({ bounds });
        await expectText('v2');
      } finally { editor.destroy(); }
    });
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
      // 整板和视口查询都持有空快照，一直等到用户的新笔迹提交后才返回。
      let release, started;
      const gate = new Promise(resolve => { release = resolve; });
      const reading = new Promise(resolve => { started = resolve; });
      store.queryViewport = async (id, bounds) => {
        const result = await query(id, bounds);
        if (bounds.maxX - bounds.minX === root.clientWidth * 2) started();
        await gate;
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

      const touch = (type, id, x, width = 10, height = 10, time) => {
        const event = new PointerEvent('pointer' + type, {
          pointerType: 'touch', pointerId: id, clientX: x, clientY: 300, width, height, bubbles: true, cancelable: true,
        });
        if (time !== undefined) Object.defineProperty(event, 'timeStamp', { value: time });
        wet.dispatchEvent(event);
      };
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

      // 模拟切回分屏时首个动画帧尚未到达。轻触不动，第一批明确位移无需等帧，
      // 后续输入仍一帧只提交一次。轻移松手不会被放大为惯性。
      const panX = () => new DOMMatrix(dry.style.transform).e;
      touch('down', 1, 200); touch('move', 1, 202);
      await Promise.resolve();
      check(settled(), '轻触抖动触发了平移');
      touch('move', 1, 204); touch('move', 1, 205);
      await Promise.resolve();
      check(panX() === 5, '首批单指位移仍在等待动画帧');
      touch('move', 1, 206); touch('move', 1, 208);
      await Promise.resolve();
      check(panX() === 5, '平移起步后没有按帧合并');
      await frame();
      check(panX() === 8, '平移合并丢失最后一个位置');
      touch('up', 1, 208);
      check(settled(), '短距离轻移产生了惯性');
      touch('down', 1, 208); touch('move', 1, 200); touch('cancel', 1, 200);
      await Promise.resolve();
      check(settled(), '取消后的首批位移重新激活了手势');

      // 回到分屏时第一批坐标晚了 50ms，不能一帧跳完 90px。松手、打断或
      // 另一根手指接管时，上一段动画不能继续改写新手势的坐标。
      const lateStart = () => {
        touch('down', 1, 200, 10, 10, 0);
        touch('move', 1, 290, 10, 10, 50);
      };
      const nextPan = async () => {
        const x = panX();
        for (let i = 0; i < 4 && panX() === x; i++) await frame();
        return panX();
      };
      lateStart();
      await Promise.resolve();
      check(panX() === 45, '迟到的首批位移一帧跳到了终点');
      for (let i = 0; i < 5 && panX() < 90; i++) await frame();
      check(panX() === 90, '迟到的首批位移没有追到手指');
      touch('move', 1, 200); await frame();
      check(panX() === 0, '起步后平移仍有延迟');
      touch('cancel', 1, 200);
      lateStart();
      touch('up', 1, 290, 10, 10, 55);
      check(await nextPan() === 45, '快速抬手把起步和惯性叠到同一帧');
      touch('down', 2, 290);
      await frame(); await frame();
      check(panX() === 45, '重新落指后上一轮仍在移动');
      touch('move', 2, 245); touch('cancel', 2, 245);
      lateStart();
      await Promise.resolve();
      touch('down', 2, 440);
      touch('move', 1, 245); touch('move', 2, 395);
      await frame(); await frame();
      check(panX() === 0 && get('.mkc-zoom-text').textContent === '100%', '转双指后沿用了迟到的单指位移');
      touch('cancel', 1, 245); touch('up', 2, 395);
      check(settled(), '取消手势残留起步动画');

      // 在惯性结束前重新落指，不应先清空整屏。接着拖、轻点叫停和系统取消都要收尾。
      const ctx = dry.getContext('2d'), clearDry = ctx.clearRect;
      let panClears = 0;
      ctx.clearRect = function (...args) { panClears++; return clearDry.apply(this, args); };
      for (const finish of ['drag', 'up', 'cancel']) {
        touch('down', 1, 200); touch('move', 1, 240);
        await Promise.resolve();
        touch('up', 1, 240);
        const before = panClears;
        touch('down', 2, 240);
        check(panClears === before && panX() === 40, '接住惯性时重画了干墨或跳回旧位置');
        if (finish === 'drag') {
          touch('move', 2, 200); await Promise.resolve();
          check(panX() === 0 && panClears === before, '反向拖动丢失原有变换基准');
          touch('cancel', 2, 200);
        } else touch(finish, 2, 240);
        await frame();
        check(settled() && panClears === before + 1, '惯性接管没有正确收尾 ' + finish);
      }
      delete ctx.clearRect;
      touch('down', 1, 280); touch('move', 1, 200); touch('cancel', 1, 200);

      // 双指同向拖动时，两个 pointermove 可能跨帧到达。先到的一指也应带动画面，不能先缩放再弹回。
      const zoomLabel = () => get('.mkc-zoom-text').textContent;
      const panFrame = async dx => {
        await frame();
        const m = new DOMMatrix(dry.style.transform);
        check(zoomLabel() === '100%' && m.a === 1 && m.d === 1,
          '平移误触缩放 ' + zoomLabel() + ' ' + dry.style.transform);
        check(Math.abs(m.e - dx) < 1 && Math.abs(m.f) < 1, '画面未跟随手势平移 ' + dx + 'px ' + dry.style.transform);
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

      // 只用笔写时，大拇指的明确拖动应保留起点，途中接触面变化也能继续平移。
      editor.setReadOnly(false);
      check(get('[data-act=finger]').getAttribute('aria-pressed') === 'true', '检测到笔后未关闭手指书写');
      touch('down', 1, 200, 96, 86, 0); touch('move', 1, 207, 94, 82, 4);
      check(settled(), '手掌轻微抖动就开始平移');
      touch('move', 1, 230, 100, 90, 8); await panFrame(30);
      touch('down', 2, 460, 160); touch('move', 2, 550, 160);
      touch('move', 1, 265, 70, 98, 41); await panFrame(65);
      touch('up', 2, 550, 160);
      touch('cancel', 1, 265);
      check(settled(), '取消拇指平移后未收尾');
      for (const x of [206, 220]) {
        touch('down', 1, 200, 32); touch('move', 1, x, 72); touch('move', 1, 250, 92);
        await panFrame(50);
        touch('cancel', 1, 250);
      }
      touch('down', 1, 200, 40); touch('move', 1, 300, 40);
      touch('move', 1, 360, 81); await panFrame(160);
      touch('move', 1, 385, 40); await panFrame(185);
      touch('cancel', 1, 385);
      touch('down', 1, 200, 96);
      for (const x of [208, 192, 206, 194, 224]) touch('move', 1, x, 96);
      check(settled(), '掌根来回抖动触发平移');
      touch('up', 1, 224);
      touch('down', 1, 200, 160); touch('move', 1, 240, 160); touch('move', 1, 360, 160);
      check(settled(), '大面积手掌移动触发平移');
      touch('down', 2, 440, 96); touch('move', 2, 460, 96); touch('move', 2, 500, 96);
      check(settled(), '手掌多个接触点触发单指平移');
      touch('up', 2, 500); touch('up', 1, 360);
      for (const width of [70, 96]) {
        touch('down', 1, 200, width);
        await new Promise(resolve => setTimeout(resolve, 350));
        touch('move', 1, 212, 96); touch('move', 1, 285, 96);
        check(settled(), '放置已久的手掌被重新认作拇指');
        touch('up', 1, 285);
      }
      const beforeThumb = (await rows()).length;
      click('[data-act=finger]');
      touch('down', 1, 200, 95); touch('move', 1, 215, 95); touch('move', 1, 245, 95);
      check(settled(), '手指书写时大触点误触平移');
      touch('up', 1, 245);
      await flush();
      check((await rows()).length === beforeThumb, '手指书写时大触点误写');
      click('[data-act=finger]');
      editor.setReadOnly(true);

      // 尚未确认和已经开始平移的拇指都可以切入双指，松开另一指后不能自行恢复。
      for (const dx of [6, 40]) {
        touch('down', 1, 200, 94); touch('move', 1, 205, 94); touch('move', 1, 200 + dx, 94);
        touch('down', 2, 440); touch('move', 1, 220 + dx, 94); touch('move', 2, 460);
        await panFrame(dx === 6 ? 20 : dx + 20);
        touch('up', 2, 460); touch('move', 1, 350, 94);
        check(settled(), '双指结束后残留的拇指重新拖动');
        touch('up', 1, 350);
      }

      touch('down', 1, 200); touch('down', 2, 440);
      touch('move', 2, 560);
      await frame();
      check(root.classList.contains('mkc-gesturing') && dry.style.transform, '双指缩放未应用图层变换');
      touch('move', 2, 620);
      touch('up', 2, 620);
      check(settled() && get('.mkc-zoom-text').textContent === '175%', '快速缩放抬指后未立即按最终比例还原图层');
      touch('up', 1, 200);
      for (const [reason, size] of [['取消', 10], ['手掌', 10], ['落笔', 10], ['落笔', 96]]) {
        if (size === 96) await new Promise(resolve => setTimeout(resolve, 650));
        touch('down', 1, 200, size); touch('move', 1, 210, size); touch('move', 1, 320, size);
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
      touch('down', 1, 200, 96); touch('move', 1, 230, 96); touch('move', 1, 300, 96);
      check(settled(), '抬笔保护期内拇指触发平移');
      touch('up', 1, 300);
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
      let extraQueries = 0;
      store.queryViewport = (...args) => { extraQueries++; return query(...args); };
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
      check(!clears, '异步预取移除屏外笔迹时不应重复清屏');
      check(!extraQueries, '已解码的另一页又从存储读取');

      // 松手后的预取窗口里立刻反向再拖，旧任务不得抢占新手势。
      swipe('down', 200); swipe('move', 1736); swipe('cancel', 1736);
      swipe('down', 200); swipe('move', 180);
      await frame();
      clears = 0;
      window.dispatchEvent(new Event('resize'));
      await new Promise(resolve => setTimeout(resolve, 90));
      await frame();
      check(!clears && !extraQueries, '拖动被预取或相同尺寸的 resize 打断');
      swipe('cancel', 180);
      await waitCount(1);
      check(!extraQueries, '快速折返后重复调用了存储');
      context.clearRect = clear;
      store.queryViewport = query;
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
      check(get('[data-edit=natural]').disabled && get('.mkc-edit-bar input').disabled &&
        get('.mkc-beautify-tag text')?.textContent === '正在美化', '保留手写美化没有即时反馈');
      await flush();
      check(!get('[data-edit=natural]').disabled && get('[data-edit=natural]').textContent.endsWith('76%') &&
        !get('.mkc-edit-bar input').disabled && !get('.mkc-beautify-tag'), '保留手写美化结束后未恢复强度设置');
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
        check(!get('.mkc-edit-preview polyline, .mkc-beautify-tag'), '美化回包重新打开已关闭的选区 ' + leave);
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
      click('[data-act=word-fonts]');
      const samples = [...root.querySelectorAll('[data-word-font] img')];
      const englishFonts = ['dancing-script', 'courgette', 'patrick-hand', 'allura', 'pacifico'];
      check(samples.length === 13 + englishFonts.length, '中英文书写字体预览不完整');
      await Promise.all(samples.map(img => img.decode()));
      check(!document.fonts.check('32px "MaokenYingBiKaiShuJ"', '春风入画'), '预览解码了完整字库');
      for (const id of englishFonts) {
        check(!document.fonts.check('32px ' + C.wordFont(id), 'Good news'), '预览加载了整套字体 ' + id);
      }
      click('[data-word-font=serif]'); click('[data-word-font=maoken]');
      check(get('[data-word-font=maoken]').getAttribute('aria-pressed') === 'true' &&
        get('[data-word-font=serif]').getAttribute('aria-pressed') === 'false', '选择字体后勾选状态错误');
      click('[data-act=writing]');
      const sampleFont = '32px ' + C.wordFont('maoken');
      // 选定后应已开始加载，不再依赖第一笔转换调用 loadWordFont。
      await document.fonts.ready;
      check(document.fonts.check(sampleFont, '春风入画'), '选定的中文字体没有提前加载');
      check(!document.fonts.check('32px "Long Cang"', '春风入画'), '预热额外加载了未选的中文字体');
      const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      probe.font = sampleFont;
      for (const ch of '究空突窑窒') {
        probe.clearRect(0, 0, 48, 48);
        probe.fillText(ch, 6, 36);
        check(probe.getImageData(0, 0, 48, 48).data.some(v => v), '缺字没有回退到系统字体 ' + ch);
      }
      const penPair = (y, start = 340) => {
        for (const x of [start, start + 12]) {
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
        note.handwriting?.font === 'maoken' && note.handwriting.strokes.length === 2, '停笔未按选定字体合成整词');
      check(Math.abs(get('[data-note=word]').offsetHeight - note.h) < 1, '移动端最小按钮高度撑大了识别词');
      click('[data-act=undo]'); await flush();
      check(bytes(await wordRows()) === bytes(originals), '实时字迹美化未整词撤销');
      click('[data-act=redo]'); await flush();
      mount({ canvasId: 'word' });
      openWriting();
      check(get('[data-act=word-fonts] span').textContent === '猫啃硬笔楷书', '重新打开丢失了字体偏好');
      click('[data-act=writing]');
      for (let i = 0; i < 50 && !get('[data-note=word]'); i++) await pause(10);
      // 直接派发到 wet 的模拟笔不会暴露文字按钮拦截起笔的问题，先验证浏览器的实际命中。
      const wordRect = get('[data-note=word]').getBoundingClientRect();
      const wx = wordRect.left + wordRect.width / 2, wy = wordRect.top + wordRect.height / 2;
      const targetAtWord = () => document.elementFromPoint(wx, wy);
      check(targetAtWord() === get('.mkc-wet'), '文字挡住了笔尖起笔');
      click('[data-tool=eraser]');
      check(targetAtWord() === get('.mkc-wet'), '美化后的文字挡住了橡皮起笔');
      // 橡皮模式会跨画布保留，前面的圈擦用例结束后显式切回笔画擦。
      click('[data-mode=stroke]');
      const eraseWord = async () => {
        pen('down', wx, wy); pen('up', wx, wy);
        await flush(); await frame();
      };
      click('[data-s=hlOnly]'); await eraseWord();
      check(bytes(await wordRows()) === bytes(result), '仅擦荧光笔误删了识别词');
      click('[data-s=hlOnly]');
      pen('down', wx - 60, wy - 10); pen('move', wx + 10, wy + 60); pen('up', wx + 10, wy + 60);
      await flush();
      check(bytes(await wordRows()) === bytes(result), '斜划橡皮擦误删路径外的词');
      await eraseWord();
      const afterTap = await wordRows();
      check(afterTap.map(e => C.readNote(e).text).join('').length < note.text.length, '笔画擦没有擦掉碰到的字符');
      click('[data-act=undo]'); await flush(); await frame();
      check(bytes(await wordRows()) === bytes(result), '撤销擦除丢失识别词或原迹');
      click('[data-act=redo]'); await flush();
      check(bytes(await wordRows()) === bytes(afterTap), '重做擦除与首次结果不一致');
      click('[data-act=undo]'); await flush(); await frame();
      click('[data-mode=partial]');
      pen('down', wx - 50, wy); pen('move', wx + 50, wy); pen('up', wx + 50, wy);
      await flush();
      check(!(await wordRows()).length, '精确擦划过识别词未整词擦除');
      click('[data-act=undo]'); await flush(); await frame();
      click('[data-mode=lasso]'); await box(wx, wy);
      check(!(await wordRows()).length, '圈擦未擦掉识别词');
      click('[data-act=undo]'); await flush(); await frame();
      click('[data-tool=pen]');
      check(targetAtWord() === get('.mkc-wet'), '切回笔后文字占位框不应拦截书写');
      click('[data-note=word]');
      check(!get('.mkc-word-pop.on'), '切回笔后轻触不应弹出候选菜单');
      click('[data-tool=lasso]');
      click('[data-note=word]'); click('[data-format=restore]'); await flush(); await frame();
      click('[data-tool=pen]');
      check(bytes(await wordRows()) === bytes(originals) && calls === 1, '重开恢复原迹后字节变化或重复识别');
      confidence = .71;
      penPair(600); await flush();
      check(calls === 2 && (await wordRows()).length === 4 && !get('[data-note=word]'), '低置信度处理错误 ' + calls + '/' + (await wordRows()).length);
      click('[data-tool=lasso]'); await box(350, 600);
      check(get('[data-edit=word]').textContent === '实时字迹美化' && !get('[data-edit=natural]'), '套索美化入口未统一');
      const action = () => get('[data-edit=word]');
      const width = action().offsetWidth, before = bytes(await wordRows());
      action().click();
      check(action().disabled && action().getAttribute('aria-busy') === 'true' && action().textContent === '实时字迹美化' &&
        get('.mkc-beautify-tag text')?.textContent === '正在美化' && !get('.mkc-sel-rot').getClientRects().length &&
        action().offsetWidth === width && !get('[data-edit=close]').disabled, '美化未即时反馈、挤动工具栏或阻塞完成按钮');
      action().click();
      await flush(); await frame();
      check(calls === 3 && bytes(await wordRows()) === before && !action().disabled && !get('.mkc-beautify-tag') &&
        get('.mkc-sel-rot').getClientRects().length &&
        action().textContent === '实时字迹美化' && get('.mkc-toast.on')?.textContent.includes('已保留原迹'),
        '美化重复发起或未识别后未恢复原迹和重试入口');
      confidence = 1;
      click('[data-edit=word]'); click('[data-edit=close]');
      await flush(); await frame();
      check(calls === 4 && (await wordRows()).length === 3 && get('[data-note=word]') &&
        !get('.mkc-edit-bar [aria-busy=true], .mkc-beautify-tag'), '套索识别失败或关闭后仍显示美化中');

      // 同一手势经过普通笔迹和已识别的词，保留键入的文本框和便利贴。
      const typedNotes = ['textbox', 'plain'].map((style, i) => ({
        kind: 'note', elementId: crypto.randomUUID(), z: 'n' + i, version: '1',
        bounds: { minX: 420, minY: 420 + i * 110, maxX: 560, maxY: 520 + i * 110 },
        payload: new TextEncoder().encode(JSON.stringify({ v: 1, style, text: 'Good', w: 140, h: 100 })),
      }));
      await store.applyOps('word', typedNotes.map(element => ({ op: 'add', element })));
      mount({ canvasId: 'word' });
      for (let i = 0; i < 50 && !get('[data-note=word]'); i++) await pause(10);
      const mixed = bytes(await wordRows());
      click('[data-tool=eraser]');
      click('[data-mode=stroke]');
      pen('down', 346, 460); pen('move', 346, 640); pen('up', 346, 640);
      await flush();
      check(bytes(await wordRows()) === bytes(typedNotes), '一次划擦未同时清除普通笔迹和识别词');
      click('[data-act=undo]'); await flush();
      check(bytes(await wordRows()) === mixed, '混合擦除没有一步撤销');
      click('[data-s=hlOnly]'); click('[data-act=eraser-clear]'); await flush();
      check(bytes(await wordRows()) === mixed, '仅清荧光笔误删页面识别词');
      click('[data-s=hlOnly]'); click('[data-act=eraser-clear]'); await flush();
      check(bytes(await wordRows()) === bytes(typedNotes), '清页漏删识别词或误删普通文本框和便利贴');
      click('[data-act=undo]'); await flush();
      check(bytes(await wordRows()) === mixed, '清页撤销丢失识别词');

      // 把已美化的词放在左侧相邻页，一份在初始半屏预取内，一份在预取外。
      // 旧裁剪会让屏外按钮的布局坐标正确却不可见，所以还要验证浏览器实际命中。
      await store.createCanvas('word-pan', '美化字平移');
      const panWords = [-160, -440].map((minX, i) => ({
        ...result[0], elementId: 'pan-' + i, z: 'w' + i,
        bounds: { minX, minY: 490, maxX: minX + note.w, maxY: 490 + note.h },
      }));
      const panNotes = typedNotes.map((e, i) => ({
        ...e, bounds: { minX: -550, minY: 170 + i * 120, maxX: -410, maxY: 270 + i * 120 },
      }));
      const sticky = JSON.parse(new TextDecoder().decode(panNotes[1].payload));
      sticky.ink = note.handwriting.strokes.map(s => ({
        b: s.b, ox: s.bounds.minX - 24, oy: s.bounds.minY - 42,
      }));
      panNotes[1].payload = new TextEncoder().encode(JSON.stringify(sticky));
      await store.applyOps('word-pan', [...panWords, ...panNotes].map(element => ({ op: 'add', element })));
      mount({ canvasId: 'word-pan', layout: { pages: [[-1, 0], [0, 0]] } });
      const panWord = id => root.querySelectorAll('[data-note=word][data-id="' + id + '"]');
      for (let i = 0; i < 100 && !panWord('pan-0').length; i++) await frame();
      check(panWord('pan-0').length === 1, '左侧半屏未预取美化字');
      function checkWordAt(index, dx) {
        const { elementId, bounds } = panWords[index], items = panWord(elementId);
        check(items.length === 1 && items[0].getAttribute('aria-label') === note.text, '平移时美化字丢失或重复 ' + elementId);
        const x = bounds.minX + dx, r = items[0].getBoundingClientRect();
        check(Math.abs(r.left - x) < 1 && Math.abs(r.top - bounds.minY) < 1, '平移时美化字偏移 ' + elementId);
        const px = x + note.w / 2, py = r.top + note.h / 2;
        check(!document.elementsFromPoint(px, py).includes(items[0]), '平移时美化字不应拦截书写');
        // 仅在检查祖先裁剪时临时打开命中，否则浏览器会跳过已穿透的占位框。
        items[0].style.pointerEvents = 'auto';
        check(document.elementsFromPoint(px, py).includes(items[0]), '平移时美化字被旧视口裁掉 ' + elementId);
        items[0].style.pointerEvents = '';
      }
      swipe('down', 90); swipe('down', 190, 2);
      for (const dx of [270, 360, 420, 480, 540, 570]) {
        swipe('move', 90 + dx); swipe('move', 190 + dx, 2);
        await frame();
        check(root.classList.contains('mkc-gesturing'), '检查屏外美化字前手势已结束');
        checkWordAt(0, dx);
        if (dx >= 540) checkWordAt(1, dx);
      }
      const noteInk = get('.mkc-notes-ink');
      for (let i = 0; i < 30 && !noteInk.width; i++) await frame();
      check(noteInk.width === get('.mkc-wet').width && noteInk.height === get('.mkc-wet').height,
        '预取便签笔迹没有复用单屏缓冲区');
      function checkSticky() {
        for (const item of panNotes) {
          const el = get('[data-id="' + item.elementId + '"]');
          check(el?.querySelector('textarea').value === 'Good' &&
            Math.abs(el.getBoundingClientRect().left - 20) < 1, '平移时文本框或便签未跟随纸面');
        }
        const r = noteInk.getBoundingClientRect(), k = noteInk.width / r.width;
        const pixels = noteInk.getContext('2d').getImageData((32 - r.left) * k, (320 - r.top) * k, 110 * k, 66 * k);
        check(pixels.data.some((v, i) => i % 4 === 3 && v > 0), '便签笔迹未跟随预取区域');
      }
      checkSticky();
      // 停稳再放开，检查最终视口。快速抬指会沿当前速度继续平移。
      await pause(100);
      swipe('up', 660); swipe('up', 760, 2);
      checkWordAt(0, 570); checkWordAt(1, 570);
      checkSticky();
      check(!noteInk.style.transform, '松手后便签笔迹仍被缩放');
      await pause(100);
      checkWordAt(0, 570); checkWordAt(1, 570);

      const requests = [];
      store.recognizeInk = async request => {
        requests.push(request);
        return { accepted: true, text: request.timed ? 'Ink' : 'Word' };
      };
      await store.createCanvas('trajectories', 'trajectories');
      mount({ canvasId: 'trajectories' });
      penPair(500); await flush(); await frame();
      const [live] = requests;
      check(live?.timed && live.language === 'en' && live.png.startsWith('iVBORw0KG') &&
        live.strokes.length === 2 && live.strokes.every(s => s.length === 9) &&
        live.strokes[0][2] === 0 && live.strokes[1][2] >= live.strokes[0][8], '自动识别遗漏原始时间或采样点');
      check(get('[data-note=word]')?.getAttribute('aria-label') === 'Ink', '轨迹未转为文字');
      click('[data-act=undo]'); await flush();
      click('[data-tool=lasso]'); await box(350, 500);
      click('[data-edit=word]'); await flush(); await frame();
      const selected = requests[1];
      check(selected?.timed === false && selected.strokes.length === 2 &&
        selected.strokes[0][0] < selected.strokes[1][0] && calls === 4 &&
        get('[data-note=word]')?.getAttribute('aria-label') === 'Word', '撤销后未按笔顺识别套索原迹或重复识图');

      // 不调用 flush 触发识别，让实际的停笔计时器完成连续英文分词。
      await store.createCanvas('phrase', 'phrase');
      const phraseRows = () => query('phrase', { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 });
      const wordCalls = [];
      store.recognizeInk = async request => {
        wordCalls.push(request);
        return { accepted: true, text: wordCalls.length === 1 ? 'good' : 'news' };
      };
      mount({ canvasId: 'phrase' });
      click('[data-type=fountain]');
      for (const x of [310, 322, 334, 346, 366, 378, 390, 402]) {
        pen('down', x, 490); pen('move', x + 10, 500); pen('up', x, 510);
      }
      for (let i = 0; i < 50 && (await phraseRows()).length < 8; i++) await pause(10);
      const rawPhrase = await phraseRows();
      check(rawPhrase.length === 8 && !wordCalls.length, '停笔前提前识别或原笔未及时落盘');
      for (let i = 0; i < 100 && root.querySelectorAll('[data-note=word]').length !== 2; i++) await pause(20);
      check(wordCalls.length === 2 && wordCalls.every(r => r.timed && r.strokes.length === 4 && r.strokes[0][2] === 0),
        '未按词发送两组四笔轨迹');
      const phraseText = () => [...root.querySelectorAll('[data-note=word]')].map(el => el.getAttribute('aria-label')).join(' ');
      check(phraseText() === 'good news', '未渲染两个独立的美化词');
      click('[data-act=undo]'); await flush();
      check(bytes(await phraseRows()) === bytes(rawPhrase), '多词转写没有一次撤销为原笔');
      click('[data-act=redo]'); await flush(); await frame();
      const firstWord = get('[data-note=word]').getBoundingClientRect();
      const secondWord = (await phraseRows()).find(e => C.readNote(e).text === 'news');
      click('[data-tool=eraser]');
      click('[data-mode=stroke]');
      // 默认橡皮的半径比两词间距大。只沿首词内部划过，让橡皮的边缘停在词尾。
      const radius = Number(get('[data-s=esize]').value) / 2;
      pen('down', firstWord.left + radius, firstWord.y + firstWord.height / 2);
      pen('move', firstWord.right - radius, firstWord.y + firstWord.height / 2);
      pen('up', firstWord.right - radius, firstWord.y + firstWord.height / 2);
      await flush(); await frame();
      const leftWords = await phraseRows();
      check(phraseText() === 'news' && leftWords.length === 1 && leftWords[0].elementId === secondWord.elementId,
        '擦除第一个词时影响了第二个词 ' + phraseText() + '/' + radius);

      // 只模拟识别结果，走实际字体选择、预热、整词转换和重新打开流程。
      store.recognizeInk = async () => ({ accepted: true, text: 'Good' });
      const trackFont = () => {
        const dry = get('.mkc-dry').getContext('2d'), fillText = dry.fillText;
        let font = '';
        dry.fillText = function (text, x, y) {
          if (text === 'Good') font = this.font;
          return fillText.call(this, text, x, y);
        };
        return family => font.includes(family.split(',')[0].replaceAll('"', ''));
      };
      for (const id of englishFonts) {
        const canvasId = 'font-' + id;
        await store.createCanvas(canvasId, canvasId);
        mount({ canvasId });
        const rendered = trackFont();
        openWriting(); click('[data-act=word-fonts]');
        click('[data-word-font=' + id + ']');
        click('[data-act=writing]');
        await document.fonts.ready;
        const family = C.wordFont(id);
        check(document.fonts.check('32px ' + family, 'Good news'), '英文字体未提前加载 ' + id);
        penPair(500); await flush(); await frame();
        check(phraseText() === 'Good' && rendered(family), '美化时未使用选定字体 ' + id);
        mount({ canvasId });
        const reopenedFont = trackFont();
        for (let i = 0; i < 50 && !get('[data-note=word]'); i++) await pause(10);
        check(reopenedFont(family) && JSON.parse(localStorage.getItem('memokeep.canvas.pens')).natural.font === id,
          '重开后丢失识别词字体或偏好 ' + id);
        const fontRows = () => query(canvasId, { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 });
        const source = C.readNote((await fontRows())[0]).handwriting.strokes;
        click('[data-tool=lasso]');
        click('[data-note=word]'); click('[data-format=restore]'); await flush(); await frame();
        click('[data-tool=pen]');
        const restored = await fontRows();
        check(!get('[data-note=word]'), '恢复原迹后仍显示美化词 ' + id);
        check(restored.length === 2 && bytes(restored) === bytes(source.map(s => ({ payload: C.noteInkBytes(s.b) }))),
          '英文美化词未能恢复原迹 ' + id + ' ' + restored.map(e => e.kind));
      }

      // 单字走自动语言，连续中文切换到中文模式，验证整组笔迹只转换一次且可完整恢复。
      store.inkModel = { status: async () => true, chinese: { status: async () => true } };
      for (const [language, text] of [['auto', '字'], ['zh', '测试字迹']]) {
        const canvasId = 'han-' + language;
        await store.createCanvas(canvasId, canvasId);
        const hanRows = () => query(canvasId, { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 });
        const hanCalls = [];
        store.recognizeInk = async request => {
          hanCalls.push(request);
          return { accepted: true, text };
        };
        mount({ canvasId });
        openWriting(); click('[data-act=word-language]'); click('[data-word-language=' + language + ']');
        click('[data-act=writing]');
        for (let i = 0; i < text.length; i++) penPair(500, 340 + i * 24);
        const count = text.length * 2;
        for (let i = 0; i < 50 && (await hanRows()).length < count; i++) await pause(10);
        const raw = await hanRows();
        check(raw.length === count && !hanCalls.length, '中文识别阻塞了原笔落盘');
        for (let i = 0; i < 100 && !get('[data-note=word]'); i++) await pause(20);
        check(hanCalls.length === 1 && hanCalls[0].timed && hanCalls[0].language === language &&
          hanCalls[0].strokes.length === count && phraseText() === text, '中文停笔识别未正确处理' + text);
        click('[data-tool=lasso]');
        click('[data-note=word]'); click('[data-format=restore]'); await flush(); await frame();
        click('[data-tool=pen]');
        check(bytes(await hanRows()) === bytes(raw) && hanCalls.length === 1, '恢复中文原迹时丢笔或重复识别');
      }
      editor.destroy();
      mobileButtons.remove();
      delete store.inkModel;
      delete store.recognizeInk;
      delete store.recognizeHandwriting;
      localStorage.setItem('memokeep.canvas.pens', savedPens);

      // 滚动笔盒的裁切边界必须容得下选中笔尖，尤其是竖排的圆珠笔。
      const style = document.createElement('style');
      style.textContent = '.mkc-toolbar, .mkc-pen-art { transition: none !important; }';
      document.head.append(style);
      for (const [dock, width, height] of [['left', 768, 600], ['right', 768, 600],
        ['left', 568, 320], ['right', 568, 320], ['bottom', 320, 568], ['top', 390, 844]]) {
        localStorage.setItem('memokeep.canvas.dock', JSON.stringify(dock));
        const vertical = dock === 'left' || dock === 'right';
        root.style.width = width + 'px';
        root.style.height = height + 'px';
        const board = C.mountCanvasEditor(root, { ink, store, canvasId: 'a' });
        const tray = get('.mkc-tray');
        check(get('.mkc-toolbar').classList.contains('vertical') === vertical, dock + ' 停靠错误');
        const bar = get('.mkc-toolbar').getBoundingClientRect(), area = root.getBoundingClientRect();
        check(bar.right <= area.right && bar.bottom <= area.bottom, dock + ' 笔栏超出画布');
        check(tray.offsetWidth >= 34 && tray.offsetHeight >= 32, dock + ' 选笔空间不足');
        for (const selector of ['[data-act=ruler]', '.mkc-image-btn', '.mkc-eraser-btn', '.mkc-cur']) {
          const btn = get(selector), box = btn.getBoundingClientRect();
          check(btn.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
            dock + ' 工具无法触达 ' + selector);
        }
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
      // 遍历所有笔位后最后选中的是激光笔，恢复原工具再验证触控笔选图。
      localStorage.setItem('memokeep.canvas.pens', savedPens);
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
      store.inkModel = { status: async () => true, chinese: { status: async () => true } };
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
        tap(get('[data-act=word-language]')); tap(get('[data-word-language=auto]'));
        check(get('[data-act=ink-model-zh]').offsetWidth && get('[data-act=ink-model]').offsetWidth &&
          get('[data-natural=snap]').offsetWidth && !get('[data-pen-page="实时字迹美化"] p'), '美化面板应保留模型和吸附设置，移除两段说明');
        const checkWritingBounds = () => {
          const panel = pop.getBoundingClientRect(), area = root.getBoundingClientRect(), icon = plus.getBoundingClientRect();
          check(panel.top >= icon.bottom && panel.bottom <= area.bottom - 12 && panel.left >= area.left + 12 &&
            panel.right <= area.right - 12 && panel.left < icon.left && panel.right >= icon.left,
            '书写设置未对齐加号或超出画布 ' + area.width);
          check(Math.abs(panel.width - Math.min(360, area.width - 24)) < 1, '书写设置宽度异常 ' + area.width);
          if (area.width >= 508) check(Math.abs(panel.right - icon.right - 6) < 1, '宽屏未恢复加号对齐');
        };
        for (const [width, height] of [[508, 768], [768, 440], [414, 440], [390, 440], [320, 480], [768, 440], [375, 440]]) {
          root.style.width = width + 'px';
          root.style.height = height + 'px';
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          checkWritingBounds();
        }
        tap(get('[data-act=word-fonts]'));
        checkWritingBounds();
        tap(get('[data-act=natural-back]'));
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
        checkWritingBounds();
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
