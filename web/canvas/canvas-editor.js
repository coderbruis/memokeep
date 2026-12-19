// 无限画布编辑器（普通脚本，挂在 window.MemoKeepCanvas.mountCanvasEditor）。
//
// 分工：主线程只采集输入、画湿墨（正在写的这一笔）；轮廓、提交、渲染、擦除都交给笔迹 Worker（ink-client.js）；
// 数据经 store 读写（内存版 memory-store.js，之后换成 Tauri / iPad 的实现，接口相同）。
//
// - 干墨层：按视口向 store 取元素，Worker 算好轮廓后缓存为 Path2D，平移缩放只重画缓存。
// - 湿墨层：每个事件先画几段直线保证跟手，Worker 返回预览轮廓后换成准确形状；抬笔后等提交完成再换成干墨。
// - 所有修改（提交、擦除、撤销）排成一条队列依次执行，不会交错。
// - 笔画不可变：橡皮擦删除原笔、新增剩下的几段；撤销删除时用新 ID 复制原笔画（已删除的 ID 有墓碑，不能复活）。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});
  const { HIGHLIGHTER, TOOL, FLAG, rgba, paintStroke, polygonPath, byLayer } = NS;


  const MIN_ZOOM = 0.2, MAX_ZOOM = 6, PAN_SLOP = 10;
  // 存储明确拒绝、重试也不会成功的错误码；其余写入错误视为暂时的，稍后重试。
  const REJECTED = new Set(['CANVAS_READ_ONLY', 'NOT_FOUND', 'PERMISSION_DENIED', 'INVALID_DATA', 'CANVAS_QUOTA']);
  const RETRY_MIN = 2000, RETRY_MAX = 30000;
  const FINGER_KEY = 'memokeep.canvas.finger';

  // UUIDv7：时间有序，连续写入时数据库索引插入集中在末尾。
  function uuidv7() {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    let ms = Date.now();
    for (let i = 5; i >= 0; i--) { b[i] = ms % 256; ms = Math.floor(ms / 256); }
    b[6] = (b[6] & 0x0f) | 0x70;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  function readJson(key, fallback) {
    try { return JSON.parse(global.localStorage?.getItem(key) || 'null') ?? fallback; } catch { return fallback; }
  }
  function writeJson(key, value) {
    try { global.localStorage?.setItem(key, JSON.stringify(value)); } catch { /* 隐私模式等无法保存时忽略 */ }
  }

  function mountCanvasEditor(root, options) {
    const { store, ink, canvasId, deviceId = 'web', onStats = () => {}, onError = () => {} } = options;
    let readOnly = !!options.readOnly;
    root.classList.add('mkc');
    if (NS.isDarkPaper) root.classList.toggle('mkc-dark-paper', NS.isDarkPaper(NS.paperOf({ paper: options.paper }).background));
    root.innerHTML = `
      <canvas class="mkc-ovl"></canvas>
      <canvas class="mkc-dry"></canvas>
      <canvas class="mkc-wet"></canvas>
      <div class="mkc-notes"><div class="mkc-notes-world"></div><canvas class="mkc-notes-ink"></canvas></div>
      <div class="mkc-imgedit"><div class="mkc-imgsel"><i data-h="nw"></i><i data-h="ne"></i><i data-h="sw"></i><i data-h="se"></i></div></div>
      <div class="mkc-imgbar mkc-glass"></div>
      <input type="file" accept="image/*" class="mkc-image-input" hidden>
      ${NS.toolbarMarkup()}
      <div class="mkc-corner mkc-corner-right">
        <button class="mkc-round mkc-glass mkc-finger" data-act="finger">${NS.svg(NS.ICON.finger)}</button>
        <button class="mkc-round mkc-glass" data-act="undo" title="撤销">${NS.svg(NS.ICON.undo)}</button>
        <button class="mkc-round mkc-glass" data-act="redo" title="重做">${NS.svg(NS.ICON.redo)}</button>
      </div>
      <div class="mkc-toast mkc-glass"></div>
      <div class="mkc-readonly mkc-glass">${NS.svg(NS.ICON.lock, 'style="width:16px;height:16px"')}<span>只读：免费版可写 3 张画布，这张不在其中</span></div>
      ${NS.toolbarPopsMarkup()}
      <div class="mkc-anchors mkc-glass">
        <button class="mkc-anchor-icon" data-act="anchor-pop" title="管理定位点（快捷键 1–9）"><svg class="mkc-ico" viewBox="0 0 24 24"><path d="M12 21s-6-5.3-6-10a6 6 0 1 1 12 0c0 4.7-6 10-6 10z"/><circle cx="12" cy="11" r="2.2"/></svg></button>
        <span class="mkc-anchor-list"></span>
        <span class="mkc-anchor-sep"></span>
        <button class="mkc-anchor-icon" data-act="anchor-add" title="将当前视角设为新定位点"><svg class="mkc-ico" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>
      </div>
      <div class="mkc-pop mkc-anchor-pop">
        <div class="mkc-anchor-head"><strong>画布定位点</strong><button class="mkc-anchor-add-pill" data-anchor-act="add-here" title="记录当前视角为新定位点">＋ 添加位置</button></div>
        <div class="mkc-anchor-manage"></div>
        <div class="mkc-anchor-head mkc-anchor-head2"><span>图标风格</span></div>
        <div class="mkc-anchor-styles"></div>
      </div>
      <div class="mkc-page-adds"><div class="mkc-page-ghost"></div></div>
      <div class="mkc-zoom mkc-glass"><button data-act="zoom-out" title="缩小" aria-label="缩小"><svg class="mkc-ico" viewBox="0 0 24 24"><path d="M6 12h12"/></svg></button><span class="mkc-zoom-text">100%</span><button data-act="zoom-in" title="放大" aria-label="放大"><svg class="mkc-ico" viewBox="0 0 24 24"><path d="M12 6v12M6 12h12"/></svg></button></div>`;

    const $ = sel => root.querySelector(sel);
    const $$ = sel => Array.from(root.querySelectorAll(sel));
    // 宿主页面有自己的顶栏时（options.slots），撤销 / 重做和手指书写按钮放进顶栏，编辑器里不再有右上角按钮。
    const fingerBtn = $('[data-act="finger"]'), undoBtn = $('[data-act="undo"]'), redoBtn = $('[data-act="redo"]');
    const slotted = [];
    if (options.slots?.history && options.slots?.finger) {
      for (const [b, slot] of [[undoBtn, options.slots.history], [redoBtn, options.slots.history], [fingerBtn, options.slots.finger]]) {
        b.className = 'mk-canvas-icon' + (b === fingerBtn ? ' mkc-finger' : '');
        slot.appendChild(b);
        slotted.push(b);
      }
      root.classList.add('mkc-slotted');
    }
    const dry = $('.mkc-dry'), wet = $('.mkc-wet');
    const dctx = dry.getContext('2d'), wctx = wet.getContext('2d', { desynchronized: true });

    // ---------- 状态 ----------
    const view = { x: 0, y: 0, z: 1 };
    let dpr = 1, width = 0, height = 0;
    // 手指书写：开（默认）时手指和电容笔都能写；关时手指只平移缩放（防手掌误触）。
    // 检测到 Apple Pencil 时自动关闭，除非用户手动选过。
    const savedFinger = readJson(FINGER_KEY, null);
    let fingerDraws = savedFinger ? savedFinger.draws !== false : true;
    let fingerManual = !!savedFinger?.manual;

    const cache = new Map(); // elementId → { element, path, tool, color }
    let visible = [];        // 当前视口内的缓存条目，按层级排序
    let loaded = null;       // 已加载的世界坐标范围
    let queryTimer = 0, querySeq = 0;
    let clock = 0;
    const history = [], redoStack = [];
    let chain = Promise.resolve();
    let pendingWrites = 0;
    const stats = { strokes: 0, previewMs: 0, commitMs: 0, pointer: '', coalesced: null, predicted: null, error: '' };

    // ---------- 模块共用 ----------
    // 工具栏、便利贴、图片各在自己的文件里（canvas-toolbar.js、canvas-notes.js、canvas-image-edit.js），
    // 通过 shared 使用编辑器的视图、元素缓存、写入队列和撤销记录；模块之间不直接互相调用，需要时经这里转一下。
    // 一个指针上正在进行的操作（拖便利贴、拖图片、等长按）登记在 sessions 里，双指缩放开始时一起放弃。
    const sessions = NS.createSessions();
    const shared = {
      root, store, ink, cache, readJson, writeJson, sessions, newId: uuidv7, PAN_SLOP,
      get view() { return view; }, get width() { return width; }, get height() { return height; }, get dpr() { return dpr; },
      get readOnly() { return readOnly; }, get visible() { return visible; }, get active() { return active; },
      get tool() { return tools.tool; }, get eraser() { return tools.eraser; },
      get slotted() { return slotted.length > 0; }, topLeftInset: options.topLeftInset,
      local: e => local(e), toWorld: p => toWorld(p), viewRect: () => viewRect(),
      nextVersion: () => nextVersion(), nextZ: () => nextZ(),
      enqueue: task => enqueue(task), write: ops => write(ops), record: entry => record(entry),
      addEntries: entries => addEntries(entries), removeIds: ids => removeIds(ids), putEntry: (next, opts) => putEntry(next, opts),
      drawDry: () => drawDry(), toast: text => toast(text), closePops: () => tools.closePops(),
      beginGesture: () => beginGesture(), gestureFrame: () => gestureFrame(), endGesture: () => endGesture(),
      startInk: (e, noteId) => startInk(e, noteId), abandonPointer: id => abandonPointer(id),
      forwardPointer: e => (e.type === 'pointermove' ? onMove(e) : onUp(e)),
      // 在便利贴、图片操作层上滚动：交给书写层，照样平移、缩放画布。
      forwardWheel: e => {
        e.preventDefault();
        wet.dispatchEvent(new WheelEvent('wheel', { deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, clientX: e.clientX, clientY: e.clientY, ctrlKey: e.ctrlKey, metaKey: e.metaKey, cancelable: true }));
      },
      fail: error => { stats.error = String(error?.message || error); report(); notify(error); },
      // 换工具、选中便利贴时退出图片模式。
      onPick: () => images.exit(), onSelect: () => images.exit(),
      onToolChange: () => { hover = null; drawWet(); },
    };
    const tools = NS.mountToolbar(shared), notes = NS.mountNotes(shared), images = NS.mountImageEditor(shared);

    let busy = 0; // 排队中的修改数：有修改进行中时推迟视口查询，避免还没写入的本地修改被查询结果覆盖。
    const enqueue = task => {
      busy++;
      chain = chain.then(task).catch(error => {
        stats.error = String(error?.message || error);
        report();
        // 存储明确拒绝（画布变为只读、已删除等）：本地改动不可能再写入，丢掉并按存储里的内容重新加载。
        // 其他错误（如笔迹 Worker 出错）只影响这一步，保留已有内容和撤销记录。
        if (REJECTED.has(error?.code)) {
          unsaved = [];
          cache.clear(); visible = []; loaded = null; history.length = 0; redoStack.length = 0;
          scheduleQuery(); drawDry(); overview.load();
        }
        notify(error);
      }).finally(() => { busy--; });
      return chain;
    };
    // 同一段连续失败只提示一次，写入成功后重新计。
    let notified = false;
    const notify = error => { if (!notified) { notified = true; onError(error); } };
    const report = () => onStats({ ...stats, strokes: visible.length, zoom: view.z, saving: pendingWrites > 0 });
    const nextVersion = () => `${++clock}@${deviceId}`;
    const nextZ = () => `${Date.now().toString(36).padStart(9, '0')}${(++clock).toString(36).padStart(4, '0')}`;

    // ---------- 尺寸与坐标 ----------
    function resize() {
      const r = root.getBoundingClientRect();
      dpr = global.devicePixelRatio || 1;
      width = r.width; height = r.height;
      for (const c of [dry, wet, notes.canvas]) { c.width = Math.round(width * dpr); c.height = Math.round(height * dpr); }
      tools.layout();
      drawDry(); drawWet(); scheduleQuery();
    }
    const local = e => { const r = root.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const toWorld = p => ({ x: (p.x - view.x) / view.z, y: (p.y - view.y) / view.z });
    const viewRect = () => ({ minX: -view.x / view.z, minY: -view.y / view.z, maxX: (width - view.x) / view.z, maxY: (height - view.y) / view.z });
    const contains = (a, b) => a && a.minX <= b.minX && a.minY <= b.minY && a.maxX >= b.maxX && a.maxY >= b.maxY;
    const toBounds = b => ({ minX: b[0], minY: b[1], maxX: b[2], maxY: b[3] });

    // ---------- 拼页（canvas-pages.js） ----------
    // 页面与定位点随画布保存在存储里（options.layout），参与备份和同步。
    // 旧版本存在本机 localStorage 里的，第一次打开时搬进存储，成功后删掉本机副本。
    const LEGACY_PAGES_KEY = `mkc.pages.${canvasId || 'default'}`, LEGACY_ANCHORS_KEY = `memokeep.canvas.anchors.${canvasId}`;
    let initialLayout = options.layout || null, migrateLegacy = false;
    if (!initialLayout) {
      const oldPages = readJson(LEGACY_PAGES_KEY, null), oldAnchors = readJson(LEGACY_ANCHORS_KEY, null);
      if (Array.isArray(oldPages) || Array.isArray(oldAnchors)) {
        const seen = new Set();
        const list = (Array.isArray(oldPages) ? oldPages : [])
          .filter(q => Number.isInteger(q?.c) && Number.isInteger(q?.r) && !seen.has(`${q.c},${q.r}`) && seen.add(`${q.c},${q.r}`))
          .map(q => [q.c, q.r]);
        const marks = (Array.isArray(oldAnchors) ? oldAnchors : [])
          .filter(a => a && [a.wx, a.wy, a.z].every(Number.isFinite) && a.z > 0)
          .slice(0, 9).map(a => ({ id: String(a.id || uuidv7()), name: String(a.name || '').slice(0, 80), wx: a.wx, wy: a.wy, z: a.z }));
        try { initialLayout = NS.normalizeLayout({ pages: list.length ? list : [[0, 0]], anchors: marks }); migrateLegacy = true; } catch { /* 旧数据坏了就按新画布处理 */ }
      }
    }
    const pages = NS.createPages(initialLayout);
    const { pages: _p, anchors: _a, ...layoutExtra } = initialLayout || {};
    if (migrateLegacy) setTimeout(() => saveLayout(), 0);
    const pageRect = pages.rect, pageAt = pages.at;
    let layoutTimer = 0;
    // 页面、定位点改动后稍等合并成一次保存；和笔迹写入互不影响顺序。
    function saveLayout({ now = false } = {}) {
      clearTimeout(layoutTimer);
      layoutTimer = 0;
      if (readOnly || typeof store.setLayout !== 'function') return Promise.resolve();
      // layoutExtra：新版本加的布局字段，本版本不认识也要原样写回（定位点上的未知字段随 anchors 保留）。
      const layout = () => ({ ...layoutExtra, pages: pages.toPages(), anchors: anchors.map(a => ({ ...a })) });
      const run = () => store.setLayout(canvasId, layout())
        .then(saved => {
          options.onLayout?.(saved || layout());
          if (!migrateLegacy) return;
          migrateLegacy = false;
          try { global.localStorage?.removeItem(LEGACY_PAGES_KEY); global.localStorage?.removeItem(LEGACY_ANCHORS_KEY); } catch { /* 无法访问时留着，不影响 */ }
        })
        .catch(error => { stats.error = String(error?.message || error); report(); });
      if (now) return run();
      layoutTimer = setTimeout(run, 300);
      return Promise.resolve();
    }
    function coverEntries(entries) {
      let added = false;
      for (const entry of entries) added = pages.cover(entry?.element?.bounds) || added;
      if (added) { saveLayout(); overview.relayout(); }
    }
    const pageAddsEl = $('.mkc-page-adds');
    const pageGhostEl = $('.mkc-page-ghost');
    function placePageAdds() {
      if (!pageAddsEl) return;
      const keep = new Set();
      if (!readOnly) {
        for (const s of pages.slots()) {
          const fq = pageRect(s.from);
          const ex = (s.c > s.from.c ? fq.x + fq.w : s.c < s.from.c ? fq.x : fq.x + fq.w / 2) * view.z + view.x;
          const ey = (s.r > s.from.r ? fq.y + fq.h : s.r < s.from.r ? fq.y : fq.y + fq.h / 2) * view.z + view.y;
          const dx = Math.sign(s.c - s.from.c), dy = Math.sign(s.r - s.from.r);
          const bx = ex + dx * 16, by = ey + dy * 16;
          if (bx < -24 || by < -24 || bx > width + 24 || by > height + 24) continue;
          const k = pages.key(s.c, s.r); keep.add(k);
          let el = pageAddsEl.querySelector(`[data-k="${k}"]`);
          if (!el) {
            el = document.createElement('button');
            el.type = 'button';
            el.className = 'mkc-page-dot-hit';
            el.dataset.k = k;
            el.innerHTML = '<span class="mkc-page-dot">＋</span>';
            pageAddsEl.appendChild(el);
          }
          el.title = `在${s.dir}边加一页`;
          el.setAttribute('aria-label', `在${s.dir}边加一页`);
          el.style.left = `${bx}px`;
          el.style.top = `${by}px`;
          el._slot = s;
        }
      }
      for (const el of [...pageAddsEl.querySelectorAll('.mkc-page-dot-hit')]) if (!keep.has(el.dataset.k)) el.remove();
    }
    function addPageTile(slot) {
      if (!pages.add(slot.c, slot.r)) return;
      saveLayout();
      overview.relayout();
      if (pageGhostEl) pageGhostEl.style.display = 'none';
      toast(`已在${slot.dir}边加一页（共 ${pages.size} 页）`);
      drawDry();
    }
    pageAddsEl?.addEventListener('click', e => {
      const el = e.target.closest('.mkc-page-dot-hit');
      if (el?._slot) addPageTile(el._slot);
    });
    pageAddsEl?.addEventListener('pointerover', e => {
      const el = e.target.closest('.mkc-page-dot-hit');
      if (!el?._slot || !pageGhostEl) return;
      const q = pageRect(el._slot);
      Object.assign(pageGhostEl.style, {
        display: 'block',
        left: `${q.x * view.z + view.x}px`,
        top: `${q.y * view.z + view.y}px`,
        width: `${q.w * view.z}px`,
        height: `${q.h * view.z}px`,
      });
    });
    pageAddsEl?.addEventListener('pointerout', e => {
      if (e.target.closest('.mkc-page-dot-hit') && pageGhostEl) pageGhostEl.style.display = 'none';
    });

    // ---------- 干墨层 ----------
    // 纸张（options.paper，见 paper.js）；没有时用默认米白点状纸。
    let paper = NS.paperOf?.({ paper: options.paper }) || { kind: 'dots', background: '#FFFDF8', guide: '#D9D3C4', spacing: 24 };
    function drawPaper(ctx) {
      if (NS.drawPaper) return NS.drawPaper(ctx, paper, view, width, height);
      ctx.fillStyle = paper.background;
      ctx.fillRect(0, 0, width, height);
    }
    let dryQueued = false;
    // 完整的一帧：干墨层加上便利贴、定位点、图片选框等随视图摆放的部分。
    function renderDryFrame() {
      // 手势中：只重画干墨层并换基准；便利贴等 DOM 图层还在随手势变换，松手时（changedView）再按新视图摆。
      if (gesture.active) { gesture.repaint(); return; }
      paintDry(dpr);
      images.renderSel();
      drawAnchors(dctx);
      notes.render();
      notes.paintInk();
      zoomText.textContent = `${Math.round(view.z * 100)}%`;
      if (!gesture.active) placePageAdds();
      report();
    }
    // 只画干墨层（纸张、图片、笔迹）。k 是像素倍数：平时为 dpr，手势中途重画时更低（见 canvas-viewport.js）。
    function paintDry(k) {
      dctx.setTransform(1, 0, 0, 1, 0, 0);
      dctx.clearRect(0, 0, dry.width, dry.height);
      dctx.setTransform(k, 0, 0, k, 0, 0);
      const darkDesk = NS.isDarkPaper?.(paper.background);
      // 桌面底色由最外层容器 .mkc 承担，dry 保持透明，只绘制可写纸张区域，避免 GPU 缩放时外层桌面跟着缩进。
      // 纸张投影
      dctx.setTransform(k * view.z, 0, 0, k * view.z, k * view.x, k * view.y);
      dctx.fillStyle = darkDesk ? 'rgba(0,0,0,.35)' : 'rgba(30,50,90,.08)';
      for (const p of pages.values()) {
        const q = pageRect(p);
        dctx.fillRect(q.x + 2 / view.z, q.y + 4 / view.z, q.w, q.h);
      }
      // 在已拼好的纸面区域内裁剪并绘制纸张底纹、接缝细线，再绘制图片与笔迹（避免接缝线盖在图片上）
      dctx.save();
      dctx.beginPath();
      for (const p of pages.values()) { const q = pageRect(p); dctx.rect(q.x, q.y, q.w, q.h); }
      dctx.clip();
      dctx.setTransform(k, 0, 0, k, 0, 0);
      drawPaper(dctx);
      dctx.setTransform(k * view.z, 0, 0, k * view.z, k * view.x, k * view.y);
      // 相邻页接缝细线（画在纸面上、图片与笔迹下方）
      dctx.strokeStyle = darkDesk ? 'rgba(255,255,255,.12)' : 'rgba(120,135,160,.22)';
      dctx.lineWidth = 1 / view.z;
      dctx.beginPath();
      for (const p of pages.values()) {
        const q = pageRect(p);
        if (pages.has(p.c + 1, p.r)) { dctx.moveTo(q.x + q.w, q.y); dctx.lineTo(q.x + q.w, q.y + q.h); }
        if (pages.has(p.c, p.r + 1)) { dctx.moveTo(q.x, q.y + q.h); dctx.lineTo(q.x + q.w, q.y + q.h); }
      }
      dctx.stroke();
      for (const entry of visible) {
        if (entry.path) paintStroke(dctx, entry.path, entry.tool, entry.color);
        else if (entry.image) NS.drawCanvasImage(dctx, entry.element.bounds, entry.image, NS.decodeImage(entry.image, drawDry, images.getAsset));
      }
      dctx.restore();
    }
    function drawDry() {
      if (dryQueued) return;
      dryQueued = true;
      requestAnimationFrame(() => {
        dryQueued = false;
        renderDryFrame();
      });
    }
    async function toEntries(elements) {
      // 便利贴是 DOM，不经笔迹 Worker；不认识的元素类型先跳过（原样留在存储里）。
      const strokes = elements.filter(e => e.kind === 'stroke');
      const rendered = strokes.length ? await ink.render(strokes.map(e => e.payload)) : [];
      const byId = new Map(strokes.map((e, i) => [e.elementId, rendered[i]]));
      return elements.map(element => {
        if (element.kind === NS.NOTE_KIND) { const note = NS.readNote(element); return note ? { element, note } : null; }
        if (element.kind === NS.IMAGE_KIND && NS.readImage) { const image = NS.readImage(element); return image ? { element, image } : null; }
        const r = byId.get(element.elementId);
        return r ? { element, path: polygonPath(r.polygon), tool: r.tool, color: r.color } : null;
      }).filter(Boolean);
    }
    function addEntries(entries) {
      coverEntries(entries);
      for (const entry of entries) cache.set(entry.element.elementId, entry);
      visible = visible.concat(entries).sort((a, b) => byLayer(a.element, b.element));
      overview.put(entries);
    }
    function removeIds(ids) {
      const set = new Set(ids);
      for (const id of set) cache.delete(id);
      visible = visible.filter(e => !set.has(e.element.elementId));
      overview.remove(set);
    }
    // 换掉一个已加载的元素（移动、改样式等）；layout 时顺带扩页、更新整板缩略图。
    function putEntry(next, { layout = false } = {}) {
      const id = next.element.elementId;
      if (layout) coverEntries([next]);
      cache.set(id, next);
      visible = visible.map(e => e.element.elementId === id ? next : e).sort((a, b) => byLayer(a.element, b.element));
      if (layout) overview.put([next]);
    }
    function scheduleQuery() {
      clearTimeout(queryTimer);
      queryTimer = setTimeout(loadViewport, 60);
    }
    // 视口四周各多取半屏，小范围平移不用重新查询。
    async function loadViewport() {
      if (busy || active) { scheduleQuery(); return; }
      const r = viewRect();
      if (contains(loaded, r)) return;
      const w = r.maxX - r.minX, h = r.maxY - r.minY;
      const want = { minX: r.minX - w / 2, minY: r.minY - h / 2, maxX: r.maxX + w / 2, maxY: r.maxY + h / 2 };
      const seq = ++querySeq;
      const elements = await store.queryViewport(canvasId, want);
      // 整板缩略图里已经渲染过的直接复用，不重复渲染。
      const reuse = new Map();
      for (const e of elements) { const r = !cache.has(e.elementId) && overview.get(e.elementId, e.version); if (r) reuse.set(e.elementId, r); }
      const fresh = (await toEntries(elements.filter(e => !cache.has(e.elementId) && !reuse.has(e.elementId)))).concat([...reuse.values()]);
      if (seq !== querySeq || busy || active) { if (seq === querySeq) scheduleQuery(); return; }
      const byId = new Map(fresh.map(e => [e.element.elementId, e]));
      // 还没写进存储的改动（等待重试）以本地为准：新增的继续显示，删除的不要从查询结果里拿回来。
      const pendingAdd = new Set(), pendingDel = new Set();
      for (const op of unsaved) {
        if (op.op === 'add') { pendingAdd.add(op.element.elementId); pendingDel.delete(op.element.elementId); }
        else if (op.op === 'delete') { pendingDel.add(op.elementId); pendingAdd.delete(op.elementId); }
      }
      const next = [];
      for (const element of elements) {
        if (pendingDel.has(element.elementId) || pendingAdd.has(element.elementId)) continue;
        const entry = cache.get(element.elementId) || byId.get(element.elementId);
        if (entry) next.push(entry);
      }
      for (const id of pendingAdd) { const entry = cache.get(id); if (entry) next.push(entry); }
      next.sort((a, b) => byLayer(a.element, b.element));
      cache.clear();
      for (const entry of next) cache.set(entry.element.elementId, entry);
      visible = next;
      loaded = want;
      drawDry();
    }

    // ---------- 湿墨层 ----------
    let active = null;      // 正在写的一笔
    const committing = [];  // 已抬笔、等待提交完成的笔画（继续显示，避免闪烁）
    let hover = null;       // 橡皮擦光标（屏幕坐标）
    const erasing = new Set(); // 擦除中、还有轨迹没落到干墨层的手势
    let wetQueued = false;
    function drawWet() {
      // 便利贴上的笔画结束（含被取消、被防误触撤销）后，湿墨层回到便利贴下面，便利贴才能再点、再写。
      if (!active && !committing.some(c => c.noteId)) wet.classList.remove('mkc-wet-top');
      if (wetQueued) return;
      wetQueued = true;
      requestAnimationFrame(() => {
        wetQueued = false;
        wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        wctx.clearRect(0, 0, width, height);
        wctx.setTransform(dpr * view.z, 0, 0, dpr * view.z, dpr * view.x, dpr * view.y);
        for (const s of committing) paintLive(s);
        if (active && !active.eraser) paintLive(active);
        // 橡皮擦：Worker 还没算完的擦除轨迹先用纸色盖住，擦除立刻可见，算完后换成真实结果。
        // 用纸（底色加辅助线）盖，辅助线不会被抹掉；「只擦荧光笔」时普通笔画不能先被盖住，不做预览。
        for (const g of erasing) if (!g.noteId && g.trail.length && tools.eraser.mode === 'partial' && !tools.eraser.hlOnly) {
          const r = g.r;
          wctx.save();
          wctx.beginPath();
          for (let i = 0; i < g.trail.length; i += 2) { wctx.moveTo(g.trail[i] + r, g.trail[i + 1]); wctx.arc(g.trail[i], g.trail[i + 1], r, 0, Math.PI * 2); }
          wctx.clip();
          wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          drawPaper(wctx);
          wctx.restore();
        }
        wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if ((tools.tool === 'eraser' || active?.eraser) && hover && !readOnly) {
          wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          wctx.strokeStyle = 'rgba(47,107,222,.85)'; wctx.fillStyle = 'rgba(47,107,222,.06)'; wctx.lineWidth = 1.2;
          wctx.beginPath(); wctx.arc(hover.x, hover.y, tools.eraser.size / 2, 0, Math.PI * 2); wctx.fill(); wctx.stroke();
        }
      });
    }
    // 已有预览轮廓的部分画准确形状，之后新来的点先画成直线段，保证跟手。
    function paintLive(s) {
      if (s.path) paintStroke(wctx, s.path, s.style.tool, s.style.color);
      const pts = s.raw, from = Math.max(0, (s.shown || 0) - 1) * 6;
      wctx.save();
      wctx.strokeStyle = rgba(s.style.color);
      wctx.lineCap = wctx.lineJoin = 'round';
      wctx.lineWidth = s.style.width * 0.8;
      wctx.beginPath();
      if (pts.length >= 6) {
        wctx.moveTo(pts[from], pts[from + 1]);
        for (let i = from + 6; i + 1 < pts.length; i += 6) wctx.lineTo(pts[i], pts[i + 1]);
        for (const p of s.predicted || []) wctx.lineTo(p.x, p.y);
        if (pts.length === 6 && !s.path) wctx.lineTo(pts[0] + 0.01, pts[1]);
      }
      wctx.stroke();
      wctx.restore();
    }
    function requestPreview() {
      const s = active;
      if (!s || s.eraser || s.inflight) return;
      s.inflight = true;
      const count = s.raw.length / 6, t0 = performance.now();
      ink.preview(s.style, Float64Array.from(s.raw), s.gain, s.stabilization).then(polygon => {
        s.inflight = false;
        stats.previewMs = performance.now() - t0;
        if (s.done) return;
        s.path = polygonPath(polygon);
        s.shown = count;
        drawWet();
        if (s.raw.length / 6 > count) requestPreview();
      }, () => { s.inflight = false; });
    }

    function pointOf(e, start) {
      const w = toWorld(local(e));
      const pen = e.pointerType === 'pen';
      // altitudeAngle：0 为平躺，π/2 为垂直；格式里的倾角相反（0 为垂直）。
      const tilt = pen && Number.isFinite(e.altitudeAngle) ? Math.PI / 2 - e.altitudeAngle : 0;
      const azimuth = pen && Number.isFinite(e.azimuthAngle) ? e.azimuthAngle : 0;
      return [w.x, w.y, pen ? (e.pressure || 0.5) : 0.5, tilt, azimuth, Math.max(0, e.timeStamp - start)];
    }

    let tempEraseTimer = 0, tempEraseOrigin = null;
    function cancelTempErase() {
      if (tempEraseTimer) { clearTimeout(tempEraseTimer); tempEraseTimer = 0; }
      tempEraseOrigin = null;
    }
    function beginStroke(e) {
      cancelTempErase();
      const pen = e.pointerType === 'pen';
      const input = { tilt: pen && Number.isFinite(e.altitudeAngle), azimuth: pen && Number.isFinite(e.azimuthAngle) };
      const config = tools.tool === 'highlighter'
        ? { style: { ...HIGHLIGHTER, flags: HIGHLIGHTER.flags | (input.tilt ? FLAG.TILT : 0) | (input.azimuth ? FLAG.AZIMUTH : 0) }, gain: HIGHLIGHTER.gain, stabilization: HIGHLIGHTER.stabilization }
        : tools.strokeStyle(input);
      active = { id: e.pointerId, start: e.timeStamp, raw: pointOf(e, e.timeStamp), shown: 0, path: null, predicted: [], ...config };
      pageAddsEl?.classList.add('writing');
      // 选中笔时，空白处原地长按（380ms 且移动 ≤ 8px）临时切为橡皮擦，抬笔自动恢复为笔。
      const origin = local(e);
      const pid = e.pointerId;
      const evSnapshot = { pointerId: pid, clientX: e.clientX, clientY: e.clientY };
      tempEraseOrigin = origin;
      tempEraseTimer = setTimeout(() => {
        tempEraseTimer = 0;
        if (!active || active.eraser || active.id !== pid || anchorHold || images.holding) return;
        active = null;
        beginErase(evSnapshot);
        toast('临时橡皮擦（抬笔恢复）');
      }, 380);
      drawWet();
    }
    function extendStroke(e) {
      const events = e.getCoalescedEvents?.() || [];
      stats.coalesced = typeof e.getCoalescedEvents === 'function';
      stats.predicted = typeof e.getPredictedEvents === 'function';
      for (const ce of events.length ? events : [e]) active.raw.push(...pointOf(ce, active.start));
      active.predicted = (e.getPredictedEvents?.() || []).map(p => toWorld(local(p)));
      drawWet();
      requestPreview();
    }
    function endStroke() {
      const s = active;
      active = null;
      pageAddsEl?.classList.remove('writing');
      s.done = true;
      s.predicted = [];
      committing.push(s);
      drawWet();
      const t0 = performance.now();
      enqueue(async () => {
        try {
          const strokes = await ink.commit(s.style, Float64Array.from(s.raw), s.gain, s.stabilization, 0.5 / view.z);
          if (s.noteId) { notes.addInk(s.noteId, strokes); return; }
          const z = nextZ();
          const elements = strokes.map(st => ({ elementId: uuidv7(), kind: 'stroke', z, bounds: toBounds(st.bounds), payload: st.bytes, version: nextVersion() }));
          addEntries(await toEntries(elements));
          await write(elements.map(element => ({ op: 'add', element })));
          record({ added: elements, removed: [] });
          stats.commitMs = performance.now() - t0;
        } finally {
          committing.splice(committing.indexOf(s), 1);
          drawDry(); drawWet();
        }
      });
    }

    // ---------- 橡皮擦 ----------
    function beginErase(e) {
      const p = toWorld(local(e));
      active = { id: e.pointerId, eraser: true, last: p, circles: [p.x, p.y], trail: [p.x, p.y], r: tools.eraser.size / 2 / view.z, added: new Map(), removed: new Map(), flushing: null };
      erasing.add(active);
      hover = local(e);
      flushErase();
      drawWet();
    }
    function extendErase(e) {
      const events = e.getCoalescedEvents?.() || [];
      for (const ce of events.length ? events : [e]) {
        const p = toWorld(local(ce)), a = active.last;
        // 两次事件之间按四分之一橡皮的间隔补点，快速划过也不漏擦。
        const step = Math.max(0.5, tools.eraser.size / 4 / view.z), n = Math.max(1, Math.ceil(Math.hypot(p.x - a.x, p.y - a.y) / step));
        for (let i = 1; i <= n; i++) {
          const x = a.x + (p.x - a.x) * i / n, y = a.y + (p.y - a.y) * i / n;
          active.circles.push(x, y); active.trail.push(x, y);
        }
        active.last = p;
      }
      flushErase();
      drawWet();
    }
    // 每次把攒下的圆一次发给 Worker；上一批没回来时先攒着。
    function flushErase(g = active) {
      if (g?.noteId) { notes.flushErase(g); return; }
      if (!g?.eraser || g.flushing || !g.circles.length) return;
      const circles = Float64Array.from(g.circles);
      g.circles = [];
      const sent = circles.length;
      const settle = () => { g.trail.splice(0, sent); if (!g.trail.length && g !== active) erasing.delete(g); drawWet(); };
      const r = tools.eraser.size / 2 / view.z;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let i = 0; i < circles.length; i += 2) {
        minX = Math.min(minX, circles[i]); maxX = Math.max(maxX, circles[i]);
        minY = Math.min(minY, circles[i + 1]); maxY = Math.max(maxY, circles[i + 1]);
      }
      const area = { minX: minX - r, minY: minY - r, maxX: maxX + r, maxY: maxY + r };
      const candidates = visible.filter(en => en.element.kind === 'stroke' && (!tools.eraser.hlOnly || en.tool === TOOL.HIGHLIGHTER)
        && en.element.bounds.minX <= area.maxX && area.minX <= en.element.bounds.maxX && en.element.bounds.minY <= area.maxY && area.minY <= en.element.bounds.maxY);
      if (!candidates.length) { settle(); return; }
      const items = candidates.map(en => ({ id: en.element.elementId, bytes: en.element.payload }));
      const forget = id => {
        const entry = cache.get(id);
        if (g.added.has(id)) g.added.delete(id); else if (entry) g.removed.set(id, entry.element);
      };
      g.flushing = (async () => {
        if (tools.eraser.mode === 'stroke') {
          // 等 Worker 期间这些笔画可能已被撤销等操作删掉，只处理还在的。
          const ids = (await ink.hit(items, circles, r)).filter(id => cache.has(id));
          ids.forEach(forget);
          removeIds(ids);
        } else {
          const changes = (await ink.erase(items, circles, r)).filter(c => cache.has(c.id));
          const fresh = [];
          for (const change of changes) {
            const z = cache.get(change.id)?.element.z || nextZ();
            forget(change.id);
            for (const piece of change.pieces) fresh.push({ elementId: uuidv7(), kind: 'stroke', z, bounds: toBounds(piece.bounds), payload: piece.bytes, version: nextVersion() });
          }
          removeIds(changes.map(c => c.id));
          for (const el of fresh) g.added.set(el.elementId, el);
          addEntries(await toEntries(fresh));
        }
        drawDry();
      })().catch(error => {
        // 计算失败：这一批还没改动缓存，丢掉这批圆即可，已擦掉的部分照常保存。
        stats.error = String(error?.message || error); report(); notify(error);
      }).finally(() => { g.flushing = null; settle(); flushErase(g); });
    }
    function endErase() {
      const g = active;
      active = null;
      if (g.noteId) { erasing.delete(g); drawWet(); notes.endErase(g); return; }
      if (!g.trail.length) erasing.delete(g);
      drawWet();
      enqueue(async () => {
        while (g.flushing || g.circles.length) { flushErase(g); await g.flushing; }
        if (!g.added.size && !g.removed.size) return;
        const ops = [...g.removed.keys()].map(elementId => ({ op: 'delete', elementId, version: nextVersion() }))
          .concat([...g.added.values()].map(element => ({ op: 'add', element })));
        await write(ops);
        record({ added: [...g.added.values()], removed: [...g.removed.values()] });
      });
    }

    // ---------- 写入与撤销 ----------
    // 暂时写不进去（数据库忙、磁盘暂不可用等）的操作留在本地继续显示，稍后连同新操作一起重试。
    // 元素操作可以安全重放：重复新增被忽略，删除留墓碑。
    let unsaved = [], retryTimer = 0, retryDelay = RETRY_MIN;
    async function write(ops) {
      const batch = unsaved.concat(ops);
      if (!batch.length) return;
      pendingWrites++; report();
      try {
        await store.applyOps(canvasId, batch);
        unsaved = []; retryDelay = RETRY_MIN; notified = false; stats.error = '';
      } catch (error) {
        if (REJECTED.has(error?.code)) throw error;
        unsaved = batch;
        stats.error = String(error?.message || error);
        notify(error);
        clearTimeout(retryTimer);
        stopInertia(false);
        cancelTempErase();
        retryTimer = setTimeout(() => enqueue(() => write([])), retryDelay);
        retryDelay = Math.min(RETRY_MAX, retryDelay * 2);
      } finally { pendingWrites--; report(); }
    }
    function record(entry) {
      history.push(entry);
      if (history.length > 200) history.shift();
      redoStack.length = 0;
    }
    // 反做一步：删除 added；removed 用新 ID 复制回来（已删 ID 有墓碑）。返回可再次反做的记录。
    async function invert(entry) {
      // 图片的移动、缩放、翻转、旋转，和便利贴里的手写，由各自的模块换回。
      if (entry.imageEdit) return images.invertEdit(entry);
      if (entry.note) return notes.invertInk(entry);
      const copies = entry.removed.map(e => ({ ...e, elementId: uuidv7(), version: nextVersion() }));
      removeIds(entry.added.map(e => e.elementId));
      addEntries(await toEntries(copies));
      drawDry();
      await write(entry.added.map(e => ({ op: 'delete', elementId: e.elementId, version: nextVersion() })).concat(copies.map(element => ({ op: 'add', element }))));
      return { added: copies, removed: entry.added };
    }
    const undo = () => !readOnly && enqueue(async () => { const e = history.pop(); if (e) redoStack.push(await invert(e)); });
    const redo = () => !readOnly && enqueue(async () => { const e = redoStack.pop(); if (e) history.push(await invert(e)); });

    // ---------- 整板缩略图与手势画面（canvas-overview.js、canvas-viewport.js） ----------
    const zoomText = $('.mkc-zoom-text');
    const overview = NS.createOverview({
      canvas: $('.mkc-ovl'), store, canvasId, pages, paper: () => paper, render: toEntries,
      busy: () => gesture.active || !!active,
    });
    const gesture = NS.createGestureView({
      dry, view, overview,
      layers: () => [$('.mkc-notes'), $('.mkc-imgedit')].filter(Boolean),
      size: () => ({ width, height, dpr }),
      renderDry: k => paintDry(k),
      onRebase: () => scheduleQuery(),
    });
    overview.load();
    // 手势（拖动、双指、惯性）开始与结束只走这两处。
    function beginGesture() {
      if (gesture.begin()) { const ovl = $('.mkc-ovl'); if (ovl.width !== dry.width || ovl.height !== dry.height) { ovl.width = dry.width; ovl.height = dry.height; } }
      pageAddsEl?.classList.add('writing');
      root.classList.add('mkc-gesturing'); // 跟着元素的浮层（图片操作栏）手势中先藏起来，松手后按新位置摆
    }
    function gestureFrame() {
      gesture.frame();
      zoomText.textContent = `${Math.round(view.z * 100)}%`;
    }
    function endGesture() {
      if (!gesture.active) return;
      gesture.end();
      pageAddsEl?.classList.remove('writing');
      root.classList.remove('mkc-gesturing');
      changedView();
    }

    // ---------- 平移与缩放 ----------
    const touches = new Map();
    let pan = null, pinch = null;
    const newPan = (e, p) => ({ id: e.pointerId, x: p.x, y: p.y, slop: e.pointerType === 'touch', moving: false, vx: 0, vy: 0, lastAt: performance.now() });
    // 松手后的惯性滑动，和拖动在同一个手势会话里继续。
    let inertiaAnim = 0;
    function stopInertia() {
      if (!inertiaAnim) return;
      cancelAnimationFrame(inertiaAnim);
      inertiaAnim = 0;
    }
    function startInertia(vx, vy) {
      stopInertia();
      if (Math.hypot(vx, vy) < 1.2) { endGesture(); return; }
      let last = performance.now();
      const tick = now => {
        const dt = Math.min(32, Math.max(4, now - last)) / 16.667;
        last = now;
        const decay = Math.pow(0.92, dt);
        vx *= decay; vy *= decay;
        view.x += vx * dt; view.y += vy * dt;
        gestureFrame();
        if (Math.hypot(vx, vy) < 0.35) { inertiaAnim = 0; endGesture(); return; }
        inertiaAnim = requestAnimationFrame(tick);
      };
      inertiaAnim = requestAnimationFrame(tick);
    }
    function zoomAt(px, py, z) {
      z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
      view.x = px - (px - view.x) * z / view.z;
      view.y = py - (py - view.y) * z / view.z;
      view.z = z;
      changedView();
    }
    function changedView() { drawDry(); drawWet(); scheduleQuery(); }
    function pinchState() {
      const [a, b] = [...touches.values()];
      return { cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
    }
    // ---------- 双指缩放（外层捕获阶段统一处理） ----------
    // 不管手指落在纸上、便利贴、图片操作层还是空白桌面，第二根手指一落下就进入双指缩放：
    // 缩放和平移同时生效，没有起步阈值、不做平滑，手指在哪儿内容就在哪儿。
    function anchorPinch() {
      const ps = pinchState();
      Object.assign(pinch, { startCx: ps.cx, startCy: ps.cy, startD: ps.d, startX: view.x, startY: view.y, startZ: view.z });
    }
    // 第一根手指写着字（没抬起）时第二根手指落下：那一笔清除，改成双指缩放（不论隔了多久）。
    // 拇指接触面大，单看大小会被当成手掌：它后落下时同上；它先落下时，另一根手指要在 300ms 内跟上才配对，
    // 否则（手掌早就放着）仍按手掌忽略。笔在写时一律不缩放。
    const PINCH_PAIR_MS = 300;
    const downAt = new Map(), bigTouches = new Map();
    function pinchDown(e) {
      if (e.pointerType !== 'touch' || ignored.has(e.pointerId) && !bigTouches.has(e.pointerId)) return;
      if (!e.target.closest?.('.mkc-wet, .mkc-notes, .mkc-imgedit') || penBusy()) return;
      const now = performance.now(), p = local(e);
      downAt.set(e.pointerId, now);
      const big = Math.max(e.width || 0, e.height || 0) > PALM_SIZE;
      const recent = id => now - (downAt.get(id) || 0) < PINCH_PAIR_MS;
      if (big) {
        bigTouches.set(e.pointerId, p);
        // 拇指后落下：只要第一根手指还按在屏幕上（哪怕已经写了一段），就配对成双指缩放，那一笔作废。
        if (pinch || touches.size === 0) return;
      } else if (!pinch && touches.size === 0) {
        // 普通手指先拇指后落下：把刚落下的拇指拉进来配对。
        for (const [id, q] of bigTouches) if (recent(id)) { ignored.delete(id); touches.set(id, q); }
      }
      ignored.delete(e.pointerId);
      touches.set(e.pointerId, p);
      if (pinch) { anchorPinch(); e.stopPropagation(); e.preventDefault(); return; }
      if (touches.size < 2) return;
      // 第二根手指：放弃第一根手指开始的书写、拖动、长按、图片或便利贴操作；拖动中的手势会话继续用。
      stopInertia();
      cancelAnchorHold(); cancelTempErase();
      sessions.cancelAll();
      if (active && !active.eraser && touches.has(active.id)) { active = null; drawWet(); }
      pan = null;
      pinch = {};
      anchorPinch();
      beginGesture();
      tools.closePops();
      e.stopPropagation(); e.preventDefault();
    }
    function pinchMove(e) {
      if (bigTouches.has(e.pointerId)) bigTouches.set(e.pointerId, local(e));
      if (!touches.has(e.pointerId)) return;
      touches.set(e.pointerId, local(e));
      if (!pinch) return;
      e.stopPropagation(); e.preventDefault();
      if (touches.size < 2) return;
      lastTouchAt = performance.now();
      const { cx, cy, d } = pinchState();
      const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, pinch.startZ * d / pinch.startD)), k = z / pinch.startZ;
      view.x = cx - (pinch.startCx - pinch.startX) * k;
      view.y = cy - (pinch.startCy - pinch.startY) * k;
      view.z = z;
      gestureFrame();
    }
    function pinchUp(e) {
      bigTouches.delete(e.pointerId); downAt.delete(e.pointerId);
      if (!touches.has(e.pointerId)) return;
      touches.delete(e.pointerId);
      lastTouchAt = performance.now();
      if (!pinch) return;
      if (touches.size >= 2) { anchorPinch(); return; }
      pinch = null;
      endGesture();
      // 剩下的那根手指不再写字或拖动，抬起后才重新开始。
      for (const id of touches.keys()) ignored.add(id);
      touches.clear();
    }
    root.addEventListener('pointerdown', pinchDown, true);
    root.addEventListener('pointermove', pinchMove, true);
    root.addEventListener('pointerup', pinchUp, true);
    root.addEventListener('pointercancel', pinchUp, true);

    // ---------- 指针事件 ----------
    // 防误触：笔在写（以及刚抬笔的一小会儿）时，手掌、手指的触摸全部忽略；接触面积很大的触摸当作手掌；
    // 手掌先落下、笔随后落下时，撤销手掌已经开始的笔画或拖动。被忽略的触摸一直忽略到它抬起。
    // iPad Safari 报告的手指接触宽度常在 20–50px，电容笔的粗笔头也接近，手掌判定要明显大于这个范围。
    const PALM_AFTER_PEN = 600, PALM_SIZE = 80;
    const pensDown = new Set(), ignored = new Set();
    let penUpAt = -Infinity;
    const penBusy = () => pensDown.size > 0 || performance.now() - penUpAt < PALM_AFTER_PEN;
    const isPalm = e => e.pointerType === 'touch' && (Math.max(e.width || 0, e.height || 0) > PALM_SIZE || penBusy());
    function rejectTouches() {
      for (const id of touches.keys()) ignored.add(id);
      touches.clear();
      bigTouches.clear(); downAt.clear();
      if (pinch) { pinch = null; endGesture(); }
      if (pan && ignored.has(pan.id)) pan = null;
      if (active && ignored.has(active.id)) { if (active.eraser) endErase(); else { active = null; drawWet(); } }
    }
    // 上一笔的抬起事件丢了（Safari 偶尔会），active 会一直占着，之后所有落笔都被拒绝。
    // 笔、鼠标同时只有一个指针，新落笔时直接把旧的一笔收尾；手指只在旧指针已不在屏幕上时收尾。
    function settleStale(e) {
      if (!active || active.id === e.pointerId) return;
      if (e.pointerType === 'touch' && touches.has(active.id)) return;
      if (active.eraser) endErase(); else endStroke();
    }
    // 在便利贴正文里落笔（能不能写由 canvas-notes.js 判断）：和画布上落笔同样防误触，这一笔写进那张便利贴。
    // 湿墨层临时提到便利贴上面，显示正在写的这一笔。
    function startInk(e, noteId) {
      if (e.pointerType === 'touch' && isPalm(e)) return;
      settleStale(e);
      if (active) return;
      e.preventDefault();
      if (e.pointerType === 'pen') { pensDown.add(e.pointerId); rejectTouches(); if (fingerDraws && !fingerManual) setFingerDraws(false, false); }
      wet.classList.add('mkc-wet-top');
      try { wet.setPointerCapture(e.pointerId); } catch { /* 指针已失效 */ }
      if (tools.tool === 'eraser') beginErase(e); else beginStroke(e);
      active.noteId = noteId;
    }
    // 这个指针改做别的（例如轻点、长按选中了图片）：已经开始的一笔、拖动和临时橡皮擦都作废。
    function abandonPointer(id) {
      if (active && !active.eraser && active.id === id) { active = null; drawWet(); }
      cancelTempErase();
      if (pan && pan.id === id) pan = null;
      pageAddsEl?.classList.remove('writing');
    }
    function onDown(e) {
      if (inertiaAnim) { stopInertia(); endGesture(); }
      if (e.pointerType === 'pen') { pensDown.add(e.pointerId); rejectTouches(); }
      else if (isPalm(e)) { ignored.add(e.pointerId); return; }
      if (e.pointerType !== 'touch') settleStale(e);
      if (dismissTap) { dismissTap.session.close(); dismissTap = null; }
      const dismissing = tools.closePops();
      if (e.pointerType === 'pen' && fingerDraws && !fingerManual) setFingerDraws(false, false);
      stats.pointer = e.pointerType;
      try { wet.setPointerCapture(e.pointerId); } catch { /* 指针已失效时忽略，不影响书写 */ }
      const p = local(e);
      if (pinch) return; // 双指由外层统一处理（见 pinchDown）
      // 长按画布上的定位点图标（320ms）可拖动调整位置（iPad / 移动端 / 桌面通用）。
      const hitA = hitAnchor(p);
      if (hitA) startAnchorHold(hitA, e.pointerId, p);
      else images.pointerDown(e, p);
      const drawing = tools.tool === 'pen' || tools.tool === 'highlighter' || tools.tool === 'eraser';
      const fingerPans = e.pointerType === 'touch' && !fingerDraws;
      if (readOnly || !drawing || fingerPans || e.button === 1 || e.button === 2 || spaceDown) {
        // 手指拖动要先移动一小段才开始，手掌轻放、抖动不会挪动画布。
        pan = newPan(e, p);
        return;
      }
      const wp = toWorld(p);
      if (tools.tool !== 'eraser' && !pageAt(wp.x, wp.y)) {
        pan = newPan(e, p);
        return;
      }
      if (active) return;
      // 弹窗开着时点画布是为了关掉它：先不落笔，明显划开一段（DISMISS_SLOP）才从按下的位置开始写。
      if (dismissing) { holdDismiss(e, p); return; }
      if (tools.tool === 'eraser') beginErase(e); else beginStroke(e);
    }
    const DISMISS_SLOP = 14;
    let dismissTap = null;
    function holdDismiss(e, p) {
      const d = { id: e.pointerId, down: e, x: p.x, y: p.y };
      d.session = sessions.open('dismiss-tap', () => { if (dismissTap === d) dismissTap = null; });
      dismissTap = d;
    }
    // 返回 true 表示这个指针还在「关弹窗」的轻点里，事件已处理。
    function dismissMove(e, p) {
      const d = dismissTap;
      if (!d || e.pointerId !== d.id) return false;
      if (Math.hypot(p.x - d.x, p.y - d.y) < DISMISS_SLOP) return true;
      d.session.close(); dismissTap = null;
      if (active) return true;
      if (tools.tool === 'eraser') beginErase(d.down); else beginStroke(d.down);
      return false;
    }
    function dismissUp(e) {
      const d = dismissTap;
      if (!d || e.pointerId !== d.id) return false;
      d.session.close(); dismissTap = null;
      return true;
    }
    function onMove(e) {
      if (ignored.has(e.pointerId)) return;
      if (e.pointerType === 'touch' && !pinch && Math.max(e.width || 0, e.height || 0) > PALM_SIZE) { ignored.add(e.pointerId); touches.delete(e.pointerId); if (pan?.id === e.pointerId) pan = null; if (active?.id === e.pointerId && !active.eraser) { active = null; drawWet(); } return; }
      const p = local(e);
      if (anchorHold && e.pointerId === anchorHold.pointerId && Math.hypot(p.x - anchorHold.x, p.y - anchorHold.y) > 8) cancelAnchorHold();
      if (images.pointerMove(e, p)) return;
      if (dismissMove(e, p)) return;
      if (draggingAnchor && e.pointerId === draggingAnchor.pointerId) {
        const w = toWorld(p);
        draggingAnchor.anchor.wx = w.x;
        draggingAnchor.anchor.wy = w.y;
        drawDry();
        return;
      }
      if (tools.tool === 'eraser' || active?.eraser) { hover = p; drawWet(); }
      if (e.pointerType === 'touch' && touches.has(e.pointerId)) {
        lastTouchAt = performance.now();
        touches.set(e.pointerId, p);
        if (pinch) return;
      }
      if (pan && e.pointerId === pan.id) {
        if (pan.slop) { if (Math.hypot(p.x - pan.x, p.y - pan.y) < PAN_SLOP) return; pan.slop = false; }
        if (!pan.moving) { pan.moving = true; beginGesture(); }
        const dx = p.x - pan.x, dy = p.y - pan.y;
        const now = performance.now(), dt = Math.max(4, now - pan.lastAt);
        const ivx = (dx / dt) * 16.667, ivy = (dy / dt) * 16.667;
        pan.vx = pan.vx * 0.55 + ivx * 0.45;
        pan.vy = pan.vy * 0.55 + ivy * 0.45;
        pan.lastAt = now;
        view.x += dx; view.y += dy; pan.x = p.x; pan.y = p.y;
        gestureFrame();
        return;
      }
      if (!active || e.pointerId !== active.id) return;
      if (tempEraseTimer && tempEraseOrigin && !active.eraser && Math.hypot(p.x - tempEraseOrigin.x, p.y - tempEraseOrigin.y) > 8) cancelTempErase();
      if (active.eraser) extendErase(e); else extendStroke(e);
    }
    function onUp(e) {
      cancelTempErase();
      if (pensDown.delete(e.pointerId)) penUpAt = performance.now();
      if (anchorHold && e.pointerId === anchorHold.pointerId) cancelAnchorHold();
      const wasDismiss = dismissUp(e);
      if (images.pointerUp(e)) return;
      if (wasDismiss) { ignored.delete(e.pointerId); return; }
      if (draggingAnchor && e.pointerId === draggingAnchor.pointerId) {
        const moved = draggingAnchor.anchor;
        draggingAnchor = null;
        saveAnchors();
        renderAnchors();
        drawDry();
        toast(`已移动「${moved.name || '定位点'}」`);
        return;
      }
      if (ignored.delete(e.pointerId)) return;
      if (pan && e.pointerId === pan.id) {
        const curPan = pan;
        pan = null;
        if (curPan.moving) {
          const fresh = performance.now() - curPan.lastAt < 80;
          startInertia(fresh ? curPan.vx : 0, fresh ? curPan.vy : 0);
        }
        return;
      }
      if (!active || e.pointerId !== active.id) return;
      if (active && e.pointerId === active.id && active.eraser) pageAddsEl?.classList.remove('writing');
      if (e.type === 'pointercancel' && !active.eraser) { active = null; pageAddsEl?.classList.remove('writing'); drawWet(); }
      else if (active.eraser) { endErase(); if (e.pointerType !== 'mouse' || tools.tool !== 'eraser') { hover = null; drawWet(); } } else endStroke();
      if (!active) wet.classList.remove('mkc-wet-top');
    }
    wet.addEventListener('pointerdown', onDown);
    wet.addEventListener('pointermove', onMove);
    wet.addEventListener('pointerup', onUp);
    wet.addEventListener('pointercancel', onUp);
    const strayUp = e => { if (active && e.pointerId === active.id) onUp(e); };
    global.addEventListener('pointerup', strayUp);
    global.addEventListener('pointercancel', strayUp);
    wet.addEventListener('pointerleave', () => { hover = null; drawWet(); });
    wet.addEventListener('contextmenu', e => e.preventDefault());
    // iPad Safari：长按或连续点按会触发选中文字、放大镜和双击缩放。取消触摸的默认行为（不影响指针事件），
    // 并禁止画布内开始选中文字。
    wet.addEventListener('touchstart', e => e.preventDefault(), { passive: false });
    wet.addEventListener('touchmove', e => e.preventDefault(), { passive: false });
    root.addEventListener('selectstart', e => { if (!(e.target instanceof HTMLInputElement)) e.preventDefault(); });
    wet.addEventListener('dblclick', e => e.preventDefault());
    let wheelEnd = 0;
    wet.addEventListener('wheel', e => {
      e.preventDefault();
      const p = local(e);
      // 触控板、滚轮也走手势画面：连续滚动时只做整体变换，停下约 150ms 后重画。
      beginGesture();
      if (e.ctrlKey || e.metaKey) {
        const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.z * Math.exp(-e.deltaY * 0.01)));
        view.x = p.x - (p.x - view.x) * z / view.z; view.y = p.y - (p.y - view.y) * z / view.z; view.z = z;
      } else { view.x -= e.deltaX; view.y -= e.deltaY; }
      gestureFrame();
      clearTimeout(wheelEnd);
      wheelEnd = setTimeout(endGesture, 150);
    }, { passive: false });
    // Safari 的触控板捏合手势（触屏设备由 pointer 独占，最近 1 秒内有过触屏一律跳过，彻底避免双重缩放）。
    let gestureZoom = 1, lastTouchAt = 0;
    wet.addEventListener('gesturestart', e => { e.preventDefault(); if (touches.size > 0 || performance.now() - lastTouchAt < 1000) return; gestureZoom = view.z; });
    wet.addEventListener('gesturechange', e => { e.preventDefault(); if (touches.size > 0 || performance.now() - lastTouchAt < 1000) return; const p = local(e); zoomAt(p.x, p.y, gestureZoom * e.scale); });

    let spaceDown = false;
    // 快捷键只在画布上生效：焦点在画布里，或没有落在任何可编辑元素上（点画布后焦点在 body）。
    function onKey(e) {
      const target = e.target;
      const onCanvas = root.contains(target) || target === global.document?.body || target === global.document?.documentElement;
      if (!onCanvas || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target?.isContentEditable) return;
      if (e.code === 'Space') spaceDown = e.type === 'keydown';
      if (e.type !== 'keydown') return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      else if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key >= '1' && e.key <= '9') {
        const anchor = anchors[Number(e.key) - 1];
        if (anchor) { e.preventDefault(); jumpToAnchor(anchor); }
      }
    }
    global.addEventListener('keydown', onKey);
    global.addEventListener('keyup', onKey);

    // ---------- 按钮 ----------
    for (const b of slotted) b.addEventListener('click', () => {
      if (b === fingerBtn) setFingerDraws(!fingerDraws, true); else if (b === undoBtn) undo(); else redo();
    });
    root.addEventListener('click', e => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'finger') setFingerDraws(!fingerDraws, true);
      else if (act === 'note') { if (!readOnly) notes.create(); }
      // 直接导入；点画布上的图片即可选中调整。
      else if (act === 'image') { if (!readOnly) { if (images.mode) images.exit(); else images.openPicker(); } }
      else if (act === 'undo') undo();
      else if (act === 'redo') redo();
      else if (act === 'zoom-in') zoomAt(width / 2, height / 2, view.z * 1.25);
      else if (act === 'zoom-out') zoomAt(width / 2, height / 2, view.z / 1.25);
    });

    let toastTimer = 0;
    function toast(text) {
      const t = $('.mkc-toast');
      t.textContent = text;
      t.classList.add('on');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => t.classList.remove('on'), 1800);
    }
    function syncFinger() {
      const b = fingerBtn;
      b.classList.toggle('on', !fingerDraws);
      b.setAttribute('aria-pressed', String(!fingerDraws));
      b.title = fingerDraws ? '手指书写：开（点一下改为只用笔写，手指只拖动）' : '只用笔写：手指只拖动和缩放（点一下改为手指也能写）';
    }
    function setFingerDraws(value, manual) {
      fingerDraws = value;
      if (manual) fingerManual = true;
      writeJson(FINGER_KEY, { draws: fingerDraws, manual: fingerManual });
      syncFinger();
      toast(fingerDraws ? '手指书写：手指和电容笔都能写，两指拖动缩放' : (manual ? '只用笔写：手指只拖动和缩放' : '检测到笔，已改为只用笔写，手指只拖动'));
    }

    function setReadOnly(value) {
      readOnly = !!value;
      root.classList.toggle('mkc-is-readonly', readOnly);
      [...$$('.mkc-toolbar button'), undoBtn, redoBtn, fingerBtn].forEach(b => { b.disabled = readOnly || b.hasAttribute('data-soon'); });
      if (readOnly) { active = null; tools.closePops(); drawWet(); images.exit(); }
    }

    // ---------- 定位点（左下角胶囊，随画布布局保存） ----------
    // 定位点和页面一起保存在画布布局里（见上面「拼页」）。
    let anchors = (initialLayout?.anchors || []).map(a => ({ ...a }));
    let activeAnchorId = '';
    let anchorAnim = 0;
    let anchorHold = null;
    let draggingAnchor = null;
    function cancelAnchorHold() {
      if (anchorHold) { clearTimeout(anchorHold.timer); anchorHold = null; }
    }
    function hitAnchor(p) {
      for (let i = anchors.length - 1; i >= 0; i--) {
        const a = anchors[i];
        const sx = a.wx * view.z + view.x, sy = a.wy * view.z + view.y;
        if (Math.hypot(p.x - sx, p.y - (sy - 14)) <= 26 || Math.hypot(p.x - sx, p.y - sy) <= 22) return a;
      }
      return null;
    }
    function startAnchorHold(anchor, pointerId, p) {
      cancelAnchorHold();
      anchorHold = {
        pointerId, x: p.x, y: p.y,
        timer: setTimeout(() => {
          anchorHold = null;
          if (active && !active.eraser && active.id === pointerId) { active = null; drawWet(); }
          if (pan && pan.id === pointerId) pan = null;
          draggingAnchor = { anchor, pointerId };
          activeAnchorId = anchor.id;
          renderAnchors();
          drawDry();
          toast(`拖动调整「${anchor.name || '定位点'}」位置`);
        }, 320),
      };
    }
    const saveAnchors = () => saveLayout();
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    function currentCenter() {
      return { wx: (width / 2 - view.x) / view.z, wy: (height / 2 - view.y) / view.z, z: view.z };
    }
    // 定位点图标风格（全局偏好，默认风格 4 导航定位）
    const ANCHOR_STYLE_KEY = 'memokeep.canvas.anchorStyle';
    const ANCHOR_STYLES = [['badge', '徽章'], ['flag', '旗帜'], ['target', '靶心'], ['nav', '导航']];
    let anchorStyle = readJson(ANCHOR_STYLE_KEY, 'nav');
    if (!ANCHOR_STYLES.some(([k]) => k === anchorStyle)) anchorStyle = 'nav';
    const ANCHOR_COLOR = '#2F6BDE';
    function rrect(ctx, x, y, w, h, r) {
      ctx.beginPath();
      if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); return; }
      const [tl, tr, br, bl] = Array.isArray(r) ? r : [r, r, r, r];
      ctx.moveTo(x + tl, y); ctx.arcTo(x + w, y, x + w, y + h, tr); ctx.arcTo(x + w, y + h, x, y + h, br);
      ctx.arcTo(x, y + h, x, y, bl); ctx.arcTo(x, y, x + w, y, tl); ctx.closePath();
    }
    const UI_FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif';
    function drawAnchorIcon(ctx, sx, sy, idx, a, on) {
      const col = a.color || ANCHOR_COLOR;
      const rawName = (a.name || '').replace(/^位置\s+(\d+)$/, '位置$1');
      const label = on ? (rawName || `位置${idx + 1}`) : '';
      const num = String(idx + 1);
      ctx.save();
      if (anchorStyle === 'badge') {
        ctx.beginPath(); ctx.arc(sx, sy, on ? 10 : 7, 0, Math.PI * 2); ctx.fillStyle = col + '26'; ctx.fill();
        ctx.beginPath(); ctx.arc(sx, sy, 3.5, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
        ctx.lineWidth = 1.5; ctx.strokeStyle = '#fff'; ctx.stroke();
        const by = sy - 22, text = label || num;
        ctx.font = `600 12px ${UI_FONT}`;
        const pw = Math.max(26, ctx.measureText(text).width + 16), ph = 24;
        ctx.save(); ctx.shadowColor = 'rgba(15,23,42,0.16)'; ctx.shadowBlur = 10; ctx.shadowOffsetY = 3;
        rrect(ctx, sx - pw / 2, by - ph / 2, pw, ph, 12);
        ctx.fillStyle = on ? col : 'rgba(255,255,255,0.94)'; ctx.fill();
        ctx.lineWidth = 1.2; ctx.strokeStyle = on ? '#fff' : col + '66'; ctx.stroke(); ctx.restore();
        ctx.fillStyle = on ? '#fff' : col; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(text, sx, by + 0.5);
      } else if (anchorStyle === 'flag') {
        ctx.beginPath(); ctx.ellipse(sx, sy, 5, 2.2, 0, 0, Math.PI * 2); ctx.fillStyle = 'rgba(15,23,42,0.18)'; ctx.fill();
        ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx, sy - 34);
        ctx.strokeStyle = '#475569'; ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.stroke();
        const text = label || num;
        ctx.font = `600 11px ${UI_FONT}`;
        const fw = Math.max(28, ctx.measureText(text).width + 16);
        ctx.save(); ctx.shadowColor = 'rgba(15,23,42,0.16)'; ctx.shadowBlur = 8; ctx.shadowOffsetY = 2;
        rrect(ctx, sx + 1, sy - 35, fw, 20, [3, 9, 9, 3]); ctx.fillStyle = on ? col : col + 'CC'; ctx.fill(); ctx.restore();
        ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(text, sx + 8, sy - 24.5);
      } else if (anchorStyle === 'target') {
        ctx.beginPath(); ctx.arc(sx, sy, 12, 0, Math.PI * 2); ctx.strokeStyle = col + '55'; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(sx - 16, sy); ctx.lineTo(sx - 6, sy); ctx.moveTo(sx + 6, sy); ctx.lineTo(sx + 16, sy);
        ctx.moveTo(sx, sy - 16); ctx.lineTo(sx, sy - 6); ctx.moveTo(sx, sy + 6); ctx.lineTo(sx, sy + 16);
        ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.stroke();
        ctx.beginPath(); ctx.arc(sx, sy, 3.2, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
        const bx = sx + 14, by = sy - 14, text = label || num;
        ctx.font = `600 11px ${UI_FONT}`;
        const pw = Math.max(20, ctx.measureText(text).width + 12);
        rrect(ctx, bx, by - 10, pw, 20, 10); ctx.fillStyle = col; ctx.fill();
        ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(text, bx + pw / 2, by + 0.5);
      } else {
        // 风格 4：导航定位（地面光环 + 定位标 + 名称胶囊）
        ctx.beginPath(); ctx.ellipse(sx, sy, on ? 13 : 10, on ? 5.2 : 4, 0, 0, Math.PI * 2); ctx.fillStyle = col + '26'; ctx.fill();
        ctx.beginPath(); ctx.ellipse(sx, sy, 4.5, 2, 0, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
        ctx.save(); ctx.shadowColor = 'rgba(15,23,42,0.22)'; ctx.shadowBlur = 10; ctx.shadowOffsetY = 3;
        ctx.beginPath(); ctx.arc(sx, sy - 20, 12, Math.PI * 0.22, Math.PI * 0.78, true); ctx.lineTo(sx, sy - 2); ctx.closePath();
        ctx.fillStyle = col; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke(); ctx.restore();
        ctx.beginPath(); ctx.arc(sx, sy - 20, 7.5, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
        ctx.fillStyle = col; ctx.font = `700 11px ${UI_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(num, sx, sy - 19.5);
        if (label) {
          ctx.font = `500 11px ${UI_FONT}`;
          const pw = ctx.measureText(label).width + 12;
          ctx.save(); ctx.shadowColor = 'rgba(15,23,42,0.12)'; ctx.shadowBlur = 6; ctx.shadowOffsetY = 2;
          rrect(ctx, sx + 16, sy - 29, pw, 19, 9.5); ctx.fillStyle = 'rgba(255,255,255,0.94)'; ctx.fill();
          ctx.lineWidth = 1; ctx.strokeStyle = col + '44'; ctx.stroke(); ctx.restore();
          ctx.fillStyle = '#1b1f27'; ctx.textAlign = 'left'; ctx.fillText(label, sx + 22, sy - 19.5);
        }
      }
      ctx.restore();
    }
    function drawAnchors(ctx) {
      if (!anchors.length) return;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      for (let i = 0; i < anchors.length; i++) {
        const a = anchors[i];
        const sx = a.wx * view.z + view.x, sy = a.wy * view.z + view.y;
        if (sx < -60 || sx > width + 200 || sy < -60 || sy > height + 60) continue;
        drawAnchorIcon(ctx, sx, sy, i, a, a.id === activeAnchorId);
      }
      ctx.restore();
    }
    const ANCHOR_STYLE_SVG = {
      badge: '<svg viewBox="0 0 28 28"><circle cx="14" cy="10" r="7" fill="none" stroke="currentColor" stroke-width="1.5"/><text x="14" y="13" text-anchor="middle" font-size="9" font-weight="700" fill="currentColor">1</text><circle cx="14" cy="23" r="2.6" fill="currentColor"/></svg>',
      flag: '<svg viewBox="0 0 28 28"><line x1="9" y1="5" x2="9" y2="24" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><rect x="10" y="5" width="13" height="10" rx="3" fill="currentColor"/><text x="16.5" y="13" text-anchor="middle" font-size="8.5" font-weight="700" fill="#fff">1</text></svg>',
      target: '<svg viewBox="0 0 28 28"><circle cx="13" cy="15" r="7" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".6"/><path d="M13 5v4M13 21v4M3 15h4M19 15h4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><circle cx="13" cy="15" r="2.2" fill="currentColor"/><circle cx="21" cy="7" r="5" fill="currentColor"/><text x="21" y="10" text-anchor="middle" font-size="7.5" font-weight="700" fill="#fff">1</text></svg>',
      nav: '<svg viewBox="0 0 28 28"><path d="M14 24s-7.5-6.2-7.5-12a7.5 7.5 0 1 1 15 0c0 5.8-7.5 12-7.5 12z" fill="currentColor"/><circle cx="14" cy="12" r="4.8" fill="#fff"/><text x="14" y="14.8" text-anchor="middle" font-size="8.5" font-weight="700" fill="currentColor">1</text></svg>',
    };
    function renderAnchorStyles() {
      const box = $('.mkc-anchor-styles');
      box.innerHTML = ANCHOR_STYLES.map(([k, name]) =>
        `<button class="mkc-anchor-style${k === anchorStyle ? ' on' : ''}" data-anchor-style="${k}" title="${name}">${ANCHOR_STYLE_SVG[k] || ''}<span>${name}</span></button>`).join('');
    }
    function renderAnchors() {
      const listEl = $('.mkc-anchor-list');
      listEl.innerHTML = anchors.map((a, i) => {
        const label = a.name || `位置${i + 1}`;
        const on = a.id === activeAnchorId;
        return `<button class="mkc-anchor-btn${on ? ' on' : ''}" data-anchor-id="${esc(a.id)}" title="${esc(label)}（快捷键 ${i + 1}）"><span>${on ? esc(label) : i + 1}</span></button>`;
      }).join('');
      $('.mkc-anchor-sep').hidden = !anchors.length;
      const manage = $('.mkc-anchor-manage');
      manage.innerHTML = anchors.length ? anchors.map((a, i) => `
        <div class="mkc-anchor-row" data-anchor-id="${esc(a.id)}">
          <button class="mkc-anchor-badge" data-anchor-act="jump" title="跳转到此定位点">${i + 1}</button>
          <input class="mkc-anchor-name" value="${esc(a.name || '')}" maxlength="24" placeholder="定位点 ${i + 1}" aria-label="定位点名称" />
          <button class="mkc-anchor-op" data-anchor-act="update" title="更新为当前视角">更新</button>
          <button class="mkc-anchor-op del" data-anchor-act="delete" title="删除">✕</button>
        </div>`).join('') : '<p class="mkc-anchor-empty">还没有定位点，轻点上方「＋ 添加位置」记录当前视角</p>';
    }
    function jumpToAnchor(anchor) {
      if (!anchor) return;
      cancelAnimationFrame(anchorAnim);
      activeAnchorId = anchor.id;
      renderAnchors();
      const from = { x: view.x, y: view.y, z: view.z };
      const tz = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, anchor.z));
      const to = { x: width / 2 - anchor.wx * tz, y: height / 2 - anchor.wy * tz, z: tz };
      const t0 = performance.now(), dur = 280;
      const step = now => {
        const t = Math.min(1, (now - t0) / dur);
        const k = 1 - Math.pow(1 - t, 3);
        view.x = from.x + (to.x - from.x) * k;
        view.y = from.y + (to.y - from.y) * k;
        view.z = from.z + (to.z - from.z) * k;
        changedView();
        if (t < 1) anchorAnim = requestAnimationFrame(step); else anchorAnim = 0;
      };
      anchorAnim = requestAnimationFrame(step);
    }
    $('.mkc-anchors').addEventListener('click', e => {
      const btn = e.target.closest('[data-anchor-id]');
      if (btn) { const a = anchors.find(x => x.id === btn.dataset.anchorId); if (a) jumpToAnchor(a); return; }
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'anchor-add') {
        if (anchors.length >= 9) { toast('最多支持 9 个定位点（快捷键 1–9）'); return; }
        const c = currentCenter(), n = anchors.length + 1;
        const a = { id: uuidv7(), name: `位置${n}`, wx: c.wx, wy: c.wy, z: c.z };
        anchors.push(a); activeAnchorId = a.id; saveAnchors(); renderAnchors(); drawDry();
        toast(`已保存定位点 ${n}（按 ${n} 快速返回）`);
      } else if (act === 'anchor-pop') {
        const pop = $('.mkc-anchor-pop');
        const wasOpen = pop.classList.contains('on');
        tools.closePops();
        if (!wasOpen) { renderAnchors(); renderAnchorStyles(); pop.classList.add('on'); }
      }
    });
    $('.mkc-anchor-pop').addEventListener('click', e => {
      if (e.target.closest('[data-anchor-act="add-here"]')) {
        if (anchors.length >= 9) { toast('最多支持 9 个定位点'); return; }
        const c = currentCenter(), n = anchors.length + 1;
        const a = { id: uuidv7(), name: `位置${n}`, wx: c.wx, wy: c.wy, z: view.z };
        anchors.push(a); activeAnchorId = a.id; saveAnchors(); renderAnchors(); drawDry();
        toast(`已保存定位点 ${n}`);
        return;
      }
      const st = e.target.closest('[data-anchor-style]');
      if (st) { anchorStyle = st.dataset.anchorStyle; writeJson(ANCHOR_STYLE_KEY, anchorStyle); renderAnchorStyles(); drawDry(); return; }
      const row = e.target.closest('.mkc-anchor-row');
      if (!row) return;
      const a = anchors.find(x => x.id === row.dataset.anchorId);
      if (!a) return;
      const act = e.target.closest('[data-anchor-act]')?.dataset.anchorAct;
      if (act === 'jump') { jumpToAnchor(a); tools.closePops(); }
      else if (act === 'update') { Object.assign(a, currentCenter()); saveAnchors(); renderAnchors(); drawDry(); toast(`已更新「${a.name || '定位点'}」为当前视角`); }
      else if (act === 'delete') { anchors = anchors.filter(x => x.id !== a.id); if (activeAnchorId === a.id) activeAnchorId = ''; saveAnchors(); renderAnchors(); drawDry(); }
    });
    $('.mkc-anchor-pop').addEventListener('input', e => {
      const input = e.target.closest('.mkc-anchor-name');
      if (!input) return;
      const row = input.closest('.mkc-anchor-row');
      const a = anchors.find(x => x.id === row?.dataset.anchorId);
      if (a) { a.name = input.value.trim(); saveAnchors(); renderAnchors(); }
    });

    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
    observer?.observe(root);
    global.addEventListener('resize', resize);
    tools.render();
    renderAnchors();
    syncFinger();
    setReadOnly(readOnly);
    resize();

    return {
      setReadOnly,
      /** 更换纸张后重画背景。 */
      setPaper(next) { paper = NS.paperOf({ paper: next }); root.classList.toggle('mkc-dark-paper', NS.isDarkPaper(paper.background)); overview.relayout(); drawDry(); drawWet(); },
      /** 宿主页面左上角的按钮宽度变了（例如改名）时调用，重新摆放顶部工具栏。 */
      relayout: () => tools.layout(),
      /** 等待所有排队中的写入完成（切换画布、关闭前调用）；有暂未写入的操作时再试一次。 */
      flush: () => {
        notes.flush();
        if (unsaved.length) { clearTimeout(retryTimer); enqueue(() => write([])); }
        const layoutSaved = layoutTimer ? saveLayout({ now: true }) : Promise.resolve();
        return Promise.all([chain, layoutSaved]).then(() => undefined); },
      /** 还没写进存储的操作数。 */
      get unsavedCount() { return unsaved.length; },
      destroy() {
        overview.dispose(); gesture.end();
        if (layoutTimer) saveLayout({ now: true });
        notes.destroy(); images.destroy(); sessions.cancelAll();
        observer?.disconnect();
        global.removeEventListener('resize', resize);
        global.removeEventListener('pointerup', strayUp);
        global.removeEventListener('pointercancel', strayUp);
        global.removeEventListener('keydown', onKey);
        global.removeEventListener('keyup', onKey);
        clearTimeout(queryTimer);
        clearTimeout(toastTimer);
        clearTimeout(retryTimer);
        stopInertia(false);
        cancelTempErase();
        cancelAnimationFrame(anchorAnim);
        cancelAnchorHold();
        for (const b of slotted) b.remove();
        root.innerHTML = '';
        root.classList.remove('mkc', 'mkc-is-readonly', 'mkc-dark-paper');
      },
    };
  }

  NS.mountCanvasEditor = mountCanvasEditor;
})(typeof window !== 'undefined' ? window : globalThis);
