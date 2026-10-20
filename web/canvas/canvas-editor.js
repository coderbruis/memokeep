// 无限画布编辑器（普通脚本，挂在 window.MemoKeepCanvas.mountCanvasEditor）。
//
// 分工：主线程采集输入并用 WASM 画湿墨，长笔整笔预览、提交、回放和擦除交给笔迹 Worker（ink-client.js）；
// 数据经 store 读写（内存版 memory-store.js，之后换成 Tauri / iPad 的实现，接口相同）。
//
// - 干墨层：按视口向 store 取元素，Worker 算好轮廓后缓存为 Path2D，平移缩放只重画缓存。
// - 湿墨层：首次移动立即绘制，后续按帧合并。长笔复用 Worker 返回的前缀并补画笔尖；抬笔后等提交完成再换成干墨。
// - 所有修改（提交、擦除、撤销）排成一条队列依次执行，不会交错。
// - 笔画不可变：橡皮擦删除原笔、新增剩下的几段；撤销删除时用新 ID 复制原笔画（已删除的 ID 有墓碑，不能复活）。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});
  const { HIGHLIGHTER, TOOL, FLAG, polygonPath } = NS;


  // 同一批合并和预测点共用一次布局读取。预测点永远不进入草稿或提交。
  function samplePoint(e, start, w, fallback = 0.5) {
    const pen = e.pointerType === 'pen';
    const pressure = pen && Number.isFinite(e.pressure) && e.pressure > 0 ? Math.min(1, e.pressure) : fallback;
    const tilt = pen && Number.isFinite(e.altitudeAngle) ? Math.PI / 2 - e.altitudeAngle : 0;
    const azimuth = pen && Number.isFinite(e.azimuthAngle) ? e.azimuthAngle : 0;
    return [w.x, w.y, pressure, tilt, azimuth, Math.max(0, e.timeStamp - start) || 0];
  }
  // 线段与图片包围盒的首次相交位置。快速移动时两次采样可能跨过整张图片。
  function imageLimit(images, x, y, point) {
    const dx = point.x - x, dy = point.y - y;
    let limit = Infinity;
    for (const { element: { bounds: b } } of images) {
      if (Math.max(x, point.x) < b.minX || Math.min(x, point.x) > b.maxX ||
          Math.max(y, point.y) < b.minY || Math.min(y, point.y) > b.maxY) continue;
      const enter = Math.max(0, dx ? ((dx > 0 ? b.minX : b.maxX) - x) / dx : 0,
        dy ? ((dy > 0 ? b.minY : b.maxY) - y) / dy : 0);
      const exit = Math.min(1, dx ? ((dx > 0 ? b.maxX : b.minX) - x) / dx : 1,
        dy ? ((dy > 0 ? b.maxY : b.minY) - y) / dy : 1);
      if (enter <= exit) limit = Math.min(limit, enter);
    }
    return limit;
  }
  NS.appendInkSamples = function appendInkSamples(s, e, localPoint, toWorld) {
    if (s.stoppedAtImage) return;
    const raw = s.raw;
    const world = p => toWorld({ x: localPoint.x + (p.clientX - e.clientX), y: localPoint.y + (p.clientY - e.clientY) });
    const up = e.type === 'pointerup';
    const batch = up ? [] : e.getCoalescedEvents?.() || [];
    for (const p of batch.length ? batch : [e]) {
      const w = world(p);
      if (!Number.isFinite(w.x) || !Number.isFinite(w.y)) continue;
      if (up && w.x === raw.at(-6) && w.y === raw.at(-5)) continue;
      // 抬笔报告的零压力不应把细尾突然加粗到中压。
      const pt = samplePoint(p, s.start, w, raw.at(-4));
      if (s.images?.length) {
        const x = raw.at(-6), y = raw.at(-5), limit = imageLimit(s.images, x, y, w);
        if (limit <= 1) {
          s.stoppedAtImage = true;
          s.predicted = [];
          const distance = Math.hypot(w.x - x, w.y - y);
          const length = distance * limit - s.style.width / 2;
          if (length > 0) {
            pt[0] = x + (w.x - x) * length / distance;
            pt[1] = y + (w.y - y) * length / distance;
            pt[5] = Math.max(raw.at(-1), pt[5]);
            raw.push(...pt);
          }
          return;
        }
      }
      pt[5] = Math.max(raw.at(-1), pt[5]);
      raw.push(...pt);
    }
    s.predicted = [];
    if (up) return;
    for (const p of e.getPredictedEvents?.() || []) {
      const dt = p.timeStamp - e.timeStamp;
      if (!(dt > 0 && dt <= 12 && Math.hypot(p.clientX - e.clientX, p.clientY - e.clientY) <= 6)) break;
      const next = world(p);
      if (s.images?.length && imageLimit(s.images, raw.at(-6), raw.at(-5), next) <= 1) break;
      s.predicted.push(next);
      if (s.predicted.length === 2) break;
    }
  };

  const MIN_ZOOM = 0.2, MAX_ZOOM = 6, PAN_SLOP = 10, FINGER_PAN_SLOP = 4;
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
      <svg class="mkc-paper-preview" aria-hidden="true"><path/><path fill="none"/></svg>
      <canvas class="mkc-ovl"></canvas>
      <canvas class="mkc-dry"></canvas>
      <canvas class="mkc-wet"></canvas>
      <div class="mkc-notes"><div class="mkc-notes-world"></div><canvas class="mkc-notes-ink"></canvas></div>
      <canvas class="mkc-above-notes" width="0" height="0" aria-hidden="true"></canvas>
      <div class="mkc-imgedit"><div class="mkc-imgsel"><i data-h="nw"></i><i data-h="ne"></i><i data-h="sw"></i><i data-h="se"></i></div></div>
      <div class="mkc-imgbar mkc-glass"></div>
      <input type="file" accept="image/*" class="mkc-image-input" hidden>
      ${NS.toolbarMarkup()}
      <div class="mkc-corner mkc-corner-right">
        <button class="mkc-round mkc-glass mkc-finger" data-act="finger">${NS.svg(NS.ICON.finger)}<span class="mk-tb-lbl">手写</span></button>
        <button type="button" class="mkc-round mkc-glass" data-act="layers" title="图层" aria-label="图层" aria-expanded="false"></button>
        <button class="mkc-round mkc-glass" data-act="undo" title="撤销">${NS.svg(NS.ICON.undo)}</button>
        <button class="mkc-round mkc-glass" data-act="redo" title="重做">${NS.svg(NS.ICON.redo)}</button>
        <button type="button" class="mkc-round mkc-glass" data-act="writing" title="书写设置" aria-label="书写设置" aria-expanded="false">${NS.svg('<circle cx="12" cy="12" r="9.5"/><path d="M7.5 12h9M12 7.5v9"/>')}<span class="mk-tb-lbl">美化</span></button>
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
    // 宿主页面有自己的顶栏时，将右上角按钮放进对应插槽。
    const fingerBtn = $('[data-act="finger"]'), undoBtn = $('[data-act="undo"]'), redoBtn = $('[data-act="redo"]');
    const writingBtn = $('[data-act="writing"]'), layerBtn = $('[data-act="layers"]');
    const slotted = [];
    if (options.slots?.history && options.slots?.finger) {
      const { history, finger, writing = finger } = options.slots;
      for (const [b, slot] of [[undoBtn, history], [redoBtn, history], [fingerBtn, finger], [layerBtn, finger], [writingBtn, writing]]) {
        b.className = 'mk-canvas-icon' + (b === fingerBtn ? ' mkc-finger' : '');
        slot.appendChild(b);
        slotted.push(b);
      }
      root.classList.add('mkc-slotted');
    }
    const dry = $('.mkc-dry'), wet = $('.mkc-wet'), aboveNotes = $('.mkc-above-notes');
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
    let queryTimer = 0, querySeq = 0, mutationRevision = 0;
    let clock = 0;
    const history = [], redoStack = [];
    const layers = NS.createCanvasLayers(options.layout);
    const byLayer = layers.compare;
    const orderEntries = (a, b) => byLayer(a.element, b.element);
    const layerKey = 'memokeep.canvas.activeLayer.' + canvasId;
    layers.select(readJson(layerKey, 'answer'));
    const stats = { strokes: 0, previewMs: 0, commitMs: 0, pointer: '', coalesced: null, predicted: null, error: '' };

    // ---------- 模块共用 ----------
    // 工具栏、便利贴、图片各在自己的文件里（canvas-toolbar.js、canvas-notes.js、canvas-image-edit.js），
    // 通过 shared 使用编辑器的视图、元素缓存、写入队列和撤销记录；模块之间不直接互相调用，需要时经这里转一下。
    // 一个指针上正在进行的操作（拖便利贴、拖图片、等长按）登记在 sessions 里，双指缩放开始时一起放弃。
    const sessions = NS.createSessions();
    const shared = {
      root, store, ink, cache, layers, readJson, writeJson, sessions, writingBtn, idle, newId: uuidv7, PAN_SLOP,
      recognizeHandwriting: store.recognizeHandwriting, recognizeInk: store.recognizeInk,
      chineseInk: !!store.inkModel?.chinese,
      restoreWord: entry => edits.restoreWord(entry),
      get overview() { return overview; }, get disposed() { return disposed; },
      get view() { return view; }, get width() { return width; }, get height() { return height; }, get dpr() { return dpr; },
      get readOnly() { return readOnly; }, get visible() { return visible; }, get active() { return active; },
      get inkBusy() { return !!active || gesture.active || committing.length > 0 || erasing.size > 0 || edits.dragging; },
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
      onToolChange: () => {
        $('.mkc-notes').classList.toggle('mkc-eraser-active', tools.tool === 'eraser');
        shared.cards?.toolChanged();
        edits.reset(); hover = null; drawWet();
      },
      onClearPage: clearCurrentPage,
    };
    const tools = NS.mountToolbar(shared), notes = NS.mountNotes(shared), images = NS.mountImageEditor(shared);

    const edits = NS.mountEditTools(shared, tools, notes, toEntries);
    const layerPanel = NS.mountLayerPanel(shared, layerBtn, changeLayer);
    const persistence = NS.createCanvasPersistence({
      store, canvasId, stats, onError, report: () => report(),
      active: () => active, readOnly: () => readOnly, flushNotes: () => notes.flush(),
      onBlocked() { if (inertiaAnim) { stopInertia(); endGesture(); } cancelTempErase(); },
      layout: () => ({ ...layoutExtra, pages: pages.toPages(), anchors: anchors.map(a => ({ ...a })) }),
      onLayout(saved) {
        options.onLayout?.(saved);
        if (!migrateLegacy) return;
        migrateLegacy = false;
        try { global.localStorage?.removeItem(LEGACY_PAGES_KEY); global.localStorage?.removeItem(LEGACY_ANCHORS_KEY); } catch { /* 下次再清理 */ }
      },
    });
    const { enqueue, write, notify, saveLayout } = persistence;
    const report = () => onStats({ ...stats, strokes: visible.length, zoom: view.z, saving: persistence.saving });
    const nextVersion = () => `${++clock}@${deviceId}`;
    const nextZ = () => layers.stamp(`${Date.now().toString(36).padStart(9, '0')}${(++clock).toString(36).padStart(4, '0')}`);

    // ---------- 尺寸与坐标 ----------
    function resize() {
      const r = root.getBoundingClientRect();
      if (pan) pan.rect = r;
      const ratio = global.devicePixelRatio || 1;
      if (width && width === r.width && height === r.height && dpr === ratio) return;
      edits.reset();
      if (width && dpr !== ratio) overview.relayout();
      dpr = ratio;
      width = r.width; height = r.height;
      const w = Math.round(width * dpr), h = Math.round(height * dpr);
      for (const c of [dry, wet]) {
        if (c.width !== w) c.width = w;
        if (c.height !== h) c.height = h;
      }
      tools.layout();
      shared.cards?.resize();
      drawDry(); drawWet(); scheduleQuery();
    }
    const local = e => {
      const r = pan && pan.id === e.pointerId ? pan.rect : root.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const toWorld = p => ({ x: (p.x - view.x) / view.z, y: (p.y - view.y) / view.z });
    const viewRect = () => ({ minX: -view.x / view.z, minY: -view.y / view.z, maxX: (width - view.x) / view.z, maxY: (height - view.y) / view.z });
    const contains = (a, b) => a && a.minX <= b.minX && a.minY <= b.minY && a.maxX >= b.maxX && a.maxY >= b.maxY;
    const toBounds = b => ({ minX: b[0], minY: b[1], maxX: b[2], maxY: b[3] });

    // ---------- 拼页（canvas-pages.js） ----------
    // 页面与定位点随画布保存在存储里（options.layout），参与备份和同步。
    // 旧版本存在本机 localStorage 里的，第一次打开时搬进存储，成功后删掉本机副本。
    const LEGACY_PAGES_KEY = `mkc.pages.${canvasId || 'default'}`, LEGACY_ANCHORS_KEY = `memokeep.canvas.anchors.${canvasId}`;
    let initialLayout = options.layout || null, migrateLegacy = false;
    // 老画布可能在第一次打开前就被收藏。仅整理过的空布局仍需要读取本机旧页与定位点。
    const organizedBlank = initialLayout?.organization && !initialLayout.anchors?.length
      && initialLayout.pages?.length === 1 && initialLayout.pages[0].every(n => n === 0);
    if (!initialLayout || organizedBlank) {
      const oldPages = readJson(LEGACY_PAGES_KEY, null), oldAnchors = readJson(LEGACY_ANCHORS_KEY, null);
      if (Array.isArray(oldPages) || Array.isArray(oldAnchors)) {
        const seen = new Set();
        const list = (Array.isArray(oldPages) ? oldPages : [])
          .filter(q => Number.isInteger(q?.c) && Number.isInteger(q?.r) && !seen.has(`${q.c},${q.r}`) && seen.add(`${q.c},${q.r}`))
          .map(q => [q.c, q.r]);
        const marks = (Array.isArray(oldAnchors) ? oldAnchors : [])
          .filter(a => a && [a.wx, a.wy, a.z].every(Number.isFinite) && a.z > 0)
          .slice(0, 9).map(a => ({ id: String(a.id || uuidv7()), name: String(a.name || '').slice(0, 80), wx: a.wx, wy: a.wy, z: a.z }));
        try { initialLayout = NS.normalizeLayout({ ...initialLayout, pages: list.length ? list : [[0, 0]], anchors: marks }); migrateLegacy = true; } catch { /* 旧数据坏了就按新画布处理 */ }
      }
    }
    const pages = NS.createPages(initialLayout);
    let { pages: _p, anchors: _a, ...layoutExtra } = initialLayout || {};

    function showLayerBlock() {
      const layer = layers.list.find(item => item.id === layers.active);
      toast(`「${layer.name}」${layer.visible ? '已锁定，请先解锁' : '已隐藏，请先显示'}`);
    }
    function refreshLayers() {
      tools.closePops();
      images.exit();
      edits.reset();
      visible = [...cache.values()].filter(e => layers.isVisible(e.element)).sort(orderEntries);
      layerPanel.render();
      overview.relayout();
      drawDry();
      drawWet();
    }
    let deletingLayer = false;
    async function deleteLayer(id) {
      const layer = layers.list.find(l => l.id === id);
      if (deletingLayer || !layer || layer.locked || layers.list.length === 1 || id !== layers.active) return false;
      deletingLayer = true;
      try {
        // 先收齐正在保存的便签和美化笔迹。整板查询包含屏外、隐藏及当前版本无法渲染的元素。
        if (!(await flushEditor()).success) {
          toast('画布尚未保存，请稍后再删除');
          return false;
        }
        const revision = mutationRevision;
        const current = () => !disposed && !readOnly && layerPanel.isDeleting(id) &&
          revision === mutationRevision && !shared.inkBusy && !sessions.active && !images.importing &&
          !persistence.unsavedCount && !notes.pendingCount && !edits.natural.pending && !applyingExternal;
        if (!current()) return false;
        const rows = await store.queryViewport(canvasId, { minX: -1e15, minY: -1e15, maxX: 1e15, maxY: 1e15 });
        if (!current()) return false;
        const ids = rows.filter(e => layers.idOf(e) === id).map(e => e.elementId);
        if (ids.length && !store.saveBatch) {
          toast('当前存储不支持安全删除有内容的图层');
          return false;
        }
        if (ids.length && !await layerPanel.confirmDelete(id, ids.length)) return false;
        if (!current() || !layers.remove(id)) return false;
        edits.natural.cancelPending();
        removeIds(ids);
        for (const stack of [history, redoStack]) {
          for (let i = stack.length - 1; i >= 0; i--) {
            if (stack[i].layerId === id) stack.splice(i, 1);
          }
        }
        writeJson(layerKey, layers.active);
        Object.assign(layoutExtra, layers.layoutFields);
        // 布局和元素墓碑同批提交，写入失败也由同一队列保留并重试。
        const ops = ids.map(elementId => ({ op: 'delete', elementId, version: nextVersion() }));
        saveLayout();
        const saved = enqueue(() => write(ops));
        refreshLayers();
        await saved;
        return true;
      } catch (error) {
        if (!disposed) toast('无法删除图层：' + error.message);
        return false;
      } finally { deletingLayer = false; }
    }
    function changeLayer(action, ...args) {
      if (readOnly || disposed) return false;
      // 不在一笔写入、圈选变换或图片导入的途中改变归属。
      if (shared.inkBusy || sessions.active || pan || pinch || images.importing || persistence.busy || applyingExternal) {
        toast('请等当前操作完成再调整图层');
        return false;
      }
      if (inertiaAnim || wheelEnd) { stopInertia(); endGesture(); }
      if (action === 'delete') return deleteLayer(args[0]);
      const previous = layers.active;
      if (!layers[action](...args)) return false;
      if (previous !== layers.active) writeJson(layerKey, layers.active);
      if (previous !== layers.active || !layers.writable) edits.natural.cancelPending();
      mutationRevision++;
      if (action !== 'select') {
        Object.assign(layoutExtra, layers.layoutFields);
        saveLayout();
      }
      refreshLayers();
      return true;
    }

    const pageRect = pages.rect, pageAt = pages.at;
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
    function cachedEntry(element) {
      const entry = cache.get(element.elementId);
      return entry?.element.version === element.version ? entry : null;
    }
    async function toEntries(elements, lookup) {
      // 仅未命中缓存的笔画需要 Worker。记录原下标，按返回顺序填回，不再按 ID 建第二份索引。
      const positions = [], payloads = [];
      const entries = elements.map((element, i) => {
        const cached = lookup?.(element);
        if (cached) return cached;
        if (element.kind === 'stroke') { positions.push(i); payloads.push(element.payload); return null; }
        if (element.kind === NS.NOTE_KIND) { const note = NS.readNote(element); return note ? { element, note } : null; }
        if (element.kind === NS.IMAGE_KIND && NS.readImage) { const image = NS.readImage(element); return image ? { element, image } : null; }
        return null;
      });
      if (payloads.length) {
        const rendered = await ink.render(payloads);
        // 整板和视口并行解码时，复用另一侧刚生成的轮廓。编辑操作不传 lookup。
        positions.forEach((i, j) => {
          const element = elements[i], r = rendered[j];
          entries[i] = lookup?.(element) || (r && { element, path: polygonPath(r.polygon), tool: r.tool, color: r.color });
        });
      }
      return entries.filter(Boolean);
    }
    function cacheEntries(entries) {
      for (const entry of entries) cache.set(entry.element.elementId, entry);
      layerPanel.refreshPreviews();
      entries = entries.filter(e => layers.isVisible(e.element));
      // 普通新笔已经在最上层，追加时复用图片命中缓存。图片变化或乱序写入仍重建列表。
      if (entries.length === 1 && entries[0].path &&
          (!visible.length || byLayer(visible.at(-1).element, entries[0].element) <= 0)) {
        visible.push(entries[0]);
      } else visible = visible.concat(entries).sort(orderEntries);
    }
    function addEntries(entries) {
      mutationRevision++;
      coverEntries(entries);
      cacheEntries(entries);
      overview.put(entries);
    }
    function removeIds(ids) {
      mutationRevision++;
      const set = new Set(ids);
      for (const id of set) { notes.forget(id); cache.delete(id); }
      visible = visible.filter(e => !set.has(e.element.elementId));
      layerPanel.refreshPreviews();
      overview.remove(set);
    }
    // 换掉一个已加载的元素（移动、改样式等）；layout 时顺带扩页、更新整板缩略图。
    function putEntry(next, { layout = false } = {}) {
      mutationRevision++;
      const id = next.element.elementId;
      if (layout) coverEntries([next]);
      cache.set(id, next);
      visible = visible.map(e => e.element.elementId === id ? next : e).sort(orderEntries);
      layerPanel.refreshPreviews();
      if (layout || next.note) overview.put([next]);
    }
    function scheduleQuery() {
      clearTimeout(queryTimer);
      queryTimer = setTimeout(loadViewport, 60);
    }
    // 存储和手势预取使用相同的半屏余量。
    function padded(r) {
      const x = (r.maxX - r.minX) / 2, y = (r.maxY - r.minY) / 2;
      return { minX: r.minX - x, minY: r.minY - y, maxX: r.maxX + x, maxY: r.maxY + y };
    }
    let locateId = null;
    async function loadViewport() {
      // 预览已就绪时，手势结束会按最终位置重新预取。上次松手的查询不抢本次拖动。
      if (disposed || (gesture.active && overview.ready)) return;
      if (persistence.busy || active) { scheduleQuery(); return; }
      const r = viewRect();
      if (contains(loaded, r)) return;
      const want = padded(r);
      const seq = ++querySeq, revision = mutationRevision;
      // 读取或解码期间，整次写入可能已经结束，不能只检查 busy。
      const stale = () => {
        if (seq !== querySeq || (gesture.active && overview.ready)) return true;
        // 拖出已加载区域又折返时，折返可直接命中缓存，旧请求并不会被新的 seq 淘汰。
        const current = viewRect();
        if (!contains(want, current)) {
          if (!contains(loaded, current)) scheduleQuery();
          return true;
        }
        if (revision === mutationRevision && !persistence.busy && !active) return false;
        scheduleQuery();
        return true;
      };
      // 整板条目随本地编辑和远端变更一起更新。已覆盖的视口不再跨原生桥读回并解码笔迹。
      let entries;
      if (overview.covers(r)) {
        entries = overview.entriesIn(want);
      } else {
        const elements = await store.queryViewport(canvasId, want);
        if (stale()) return;
        entries = await toEntries(elements, e => cachedEntry(e) || overview.get(e.elementId, e.version));
        if (stale()) return;
      }
      // 还没写进存储的改动（等待重试）以本地为准：新增的继续显示，删除的不要从查询结果里拿回来。
      const pendingAdd = new Set(notes.pendingIds()), pendingDel = new Set();
      for (const stroke of committing) if (stroke.noteId) pendingAdd.add(stroke.noteId);
      for (const op of persistence.unsaved) {
        if (op.op === 'add' || op.op === 'update') { pendingAdd.add(op.element.elementId); pendingDel.delete(op.element.elementId); }
        else if (op.op === 'delete') { pendingDel.add(op.elementId); pendingAdd.delete(op.elementId); }
      }
      const loadedEntries = entries.filter(({ element }) => !pendingDel.has(element.elementId) && !pendingAdd.has(element.elementId));
      for (const id of pendingAdd) { const entry = cache.get(id); if (entry) loadedEntries.push(entry); }
      // 隐藏项仍留在视口缓存，切换显隐无需重新解码或重读存储。
      cache.clear();
      for (const entry of loadedEntries) cache.set(entry.element.elementId, entry);
      const next = loadedEntries.filter(e => layers.isVisible(e.element)).sort(orderEntries);
      layerPanel.refreshPreviews();
      loaded = want;
      if (next.length !== visible.length || next.some((entry, i) => entry !== visible[i])) {
        // 松手时已经从整板补过视口。预取只增减屏外笔迹时，避免异步查询再清屏一次。
        const margin = 2 / view.z, rect = viewRect();
        const affectsFrame = entry => {
          const b = entry.element.bounds;
          return !entry.path || !b || (b.maxX >= rect.minX - margin && b.minX <= rect.maxX + margin &&
            b.maxY >= rect.minY - margin && b.minY <= rect.maxY + margin);
        };
        const before = visible.filter(affectsFrame), after = next.filter(affectsFrame);
        const repaint = before.length !== after.length || before.some((e, i) => e !== after[i]);
        visible = next;
        if (gesture.active && repaint) refreshGesture();
        if (repaint) drawDry(); else report();
      }
      if (locateId) {
        const note = [...root.querySelectorAll('.mkc-note')].find(el => el.dataset.id === locateId);
        note?.animate?.([{ outline: '3px solid #2875ff' }, { outline: '3px solid transparent' }], 2200);
        locateId = null;
      }
    }

    // ---------- 湿墨层 ----------
    let active = null;      // 正在写的一笔
    const committing = [];  // 已抬笔、等待提交完成的笔画（继续显示，避免闪烁）
    let hover = null;       // 橡皮擦光标（屏幕坐标）
    const erasing = new Set(); // 擦除中、还有轨迹没落到干墨层的手势
    const { hitAnchor, drawWet, drawDry, flushDry, drawDryIncremental, paintDry, moveTip, previewReady, disposeWet } = NS.createCanvasRenderer(shared, {
      dctx, wctx, dry, wet, aboveNotes, pages, images, notes, tools, committing, erasing, report, placePageAdds, requestPreview, ink,
      get paper() { return paper; }, get hover() { return hover; }, get gesture() { return gesture; },
      get overview() { return overview; },
      get zoomText() { return zoomText; }, get anchors() { return anchorDrag.display(anchors); },
      get anchorStyle() { return anchorStyle; }, get activeAnchorId() { return activeAnchorId; },
    });
    function requestPreview() {
      const s = active;
      if (!s || s.eraser || s.inflight || s.raw.length <= 6 || s.shown * 6 === s.raw.length) return;
      s.inflight = true;
      const count = s.raw.length / 6, t0 = performance.now();
      ink.preview(s.style, Float64Array.from(s.raw), s.gain, s.stabilization, s.tolerance).then(polygon => {
        s.inflight = false;
        stats.previewMs = performance.now() - t0;
        if (s !== active || count <= s.shown) return;
        s.polygon = polygon;
        s.path = polygonPath(polygon);
        s.shown = count;
        if (count * 6 === s.raw.length) s.predicted = [];
        previewReady(s);
      }, () => { s.inflight = false; });
    }

    let tempEraseTimer = 0, tempEraseOrigin = null, tempEraseStickyUntil = 0;
    function cancelTempErase() {
      if (tempEraseTimer) { clearTimeout(tempEraseTimer); tempEraseTimer = 0; }
      tempEraseOrigin = null;
    }
    function beginStroke(e, noteId = null) {
      cancelTempErase();
      const pen = e.pointerType === 'pen';
      const input = { tilt: pen && Number.isFinite(e.altitudeAngle), azimuth: pen && Number.isFinite(e.azimuthAngle) };
      const config = tools.tool === 'highlighter'
        ? { style: { ...HIGHLIGHTER, flags: HIGHLIGHTER.flags | (input.tilt ? FLAG.TILT : 0) | (input.azimuth ? FLAG.AZIMUTH : 0) }, gain: HIGHLIGHTER.gain, stabilization: HIGHLIGHTER.stabilization }
        : tools.strokeStyle(input);
      const origin = local(e);
      config.style.zoom = view.z;
      active = { id: e.pointerId, noteId, images: noteId ? null : images.visibleImages(), start: e.timeStamp, tolerance: 0.5 / view.z,
        raw: samplePoint(e, e.timeStamp, toWorld(origin)), shown: 0, path: null, predicted: [], ...config };
      pageAddsEl?.classList.add('writing');
      // 选中笔时，空白处原地长按（380ms 且移动 ≤ 8px）临时切为橡皮擦，抬笔自动恢复为笔（画布与便利贴内均生效）。
      const pid = e.pointerId;
      const evSnapshot = { pointerId: pid, clientX: e.clientX, clientY: e.clientY };
      tempEraseOrigin = origin;
      tempEraseTimer = setTimeout(() => {
        tempEraseTimer = 0;
        if (!active || active.eraser || active.id !== pid || images.holding || applyingExternal) return;
        const targetNoteId = active.noteId || null;
        active = null;
        beginErase(evSnapshot, targetNoteId, true);
      }, 380);
      drawWet(true);
    }
    function extendStroke(e, point) {
      if (active.stoppedAtImage) return;
      stats.coalesced = typeof e.getCoalescedEvents === 'function';
      stats.predicted = typeof e.getPredictedEvents === 'function';
      NS.appendInkSamples(active, e, point, toWorld);
      moveTip();
    }
    function endStroke(e) {
      const liftedAt = performance.now();
      const s = active;
      if (e) NS.appendInkSamples(s, e, local(e), toWorld);
      active = null;
      pageAddsEl?.classList.remove('writing');
      s.predicted = [];
      committing.push(s);
      drawWet(true);
      // 图形和字迹都是 stroke。进入书写流程后，原地点笔、短笔也要直接保存。
      const t0 = performance.now();
      const autoShapePath = tools.natural?.autoShape && !s.noteId && s.style.tool !== TOOL.HIGHLIGHTER
        ? NS.recognizeAutoShape?.(s.raw, 1 / view.z)
        : null;
      const input = {
        elementId: uuidv7(), z: nextZ(), version: nextVersion(), style: s.style,
        raw: s.raw, gain: s.gain, stabilization: s.stabilization, tolerance: s.tolerance,
        ...(s.noteId ? { noteId: s.noteId, noteBounds: cache.get(s.noteId)?.element.bounds } : {}),
      };
      persistence.enqueueStroke(input, async () => {
        const elements = await NS.strokeElements(ink, input);
        if (!elements.length) await store.clearStroke?.(input.elementId);
        if (s.noteId) {
          if (!cache.get(s.noteId)?.note) throw new Error('便利贴暂不可用，手写草稿已保留');
          return { strokes: elements.map(element => ({ bytes: element.payload })) };
        }
        return { elements, addedEntries: await toEntries(elements) };
      }, async ({ strokes, elements, addedEntries }) => {
        if (s.noteId) notes.addInk(s.noteId, strokes, input.elementId);
        else {
          addEntries(addedEntries);
          await write(elements.map(element => ({ op: 'add', element })));
          const step = { added: elements, removed: [] };
          record(step);
          if (autoShapePath && elements.length) edits.scheduleShapeSnap(elements, [autoShapePath], s.style);
          else if (s.style.tool !== TOOL.HIGHLIGHTER) edits.natural.add(step, s.raw, s.start, liftedAt);
          stats.commitMs = performance.now() - t0;
        }
        committing.splice(committing.indexOf(s), 1);
        if (addedEntries?.length && addedEntries.every((entry, i) => visible[visible.length - addedEntries.length + i] === entry)) {
          drawDryIncremental(addedEntries);
        } else drawDry();
        drawWet(true);
      });
    }

    // ---------- 橡皮擦 ----------
    // 换字后的原迹只用于恢复。按吸附后的字形范围整词擦除，不擦原笔框四周的留白。
    function wordBounds({ element, note }) {
      const { width, height } = NS.wordLayout(note);
      const minX = element.bounds.minX + (note.w - width) / 2;
      const minY = element.bounds.minY + (note.h - height) / 2;
      return { minX, minY, maxX: minX + width, maxY: minY + height };
    }
    function hitsWord(entry, circles, r) {
      const b = wordBounds(entry);
      for (let i = 0; i < circles.length; i += 2) {
        const x = circles[i], y = circles[i + 1];
        const dx = Math.max(b.minX - x, 0, x - b.maxX), dy = Math.max(b.minY - y, 0, y - b.maxY);
        if (dx * dx + dy * dy <= r * r) return true;
      }
      return false;
    }
    // 调用方已经进入写队列。删除和撤销必须使用同一批元素。
    async function deleteStrokes(removed) {
      if (!removed.length || readOnly) return;
      const ids = removed.map(e => e.elementId);
      removeIds(ids);
      drawDry();
      await write(ids.map(elementId => ({ op: 'delete', elementId, version: nextVersion() })));
      record({ added: [], removed });
    }
    function clearCurrentPage() {
      if (readOnly) return;
      if (!layers.writable) return showLayerBlock();
      const { wx, wy } = currentCenter();
      const page = pageAt(wx, wy);
      if (!page) return toast('请将要清除的纸页移到屏幕中央');
      const { x, y, w, h } = pageRect(page);
      const area = { minX: x, minY: y, maxX: x + w, maxY: y + h };
      const hlOnly = tools.eraser.hlOnly;
      enqueue(async () => {
        // visible 包含邻页预取，也可能缺少当前页的屏外部分。跨页整笔保留。
        const rows = await store.queryViewport(canvasId, area);
        const current = new Map(rows.map(e => [e.elementId, e]));
        for (const op of persistence.unsaved) {
          if (op.op === 'delete') current.delete(op.elementId);
          else if (op.element) current.set(op.element.elementId, op.element);
        }
        const targets = [...current.values()].filter(e => layers.canEdit(e) && contains(area, e.bounds) &&
          (e.kind === 'stroke' || (!hlOnly && e.kind === NS.NOTE_KIND && NS.readNote(e)?.handwriting)));
        const removed = hlOnly ? [] : targets;
        if (hlOnly) {
          for (let i = 0; i < targets.length; i += 128) {
            const batch = targets.slice(i, i + 128);
            const paths = await ink.render(batch.map(e => e.payload));
            paths.forEach((path, j) => { if (path?.tool === TOOL.HIGHLIGHTER) removed.push(batch[j]); });
          }
        }
        if (readOnly) return;
        if (!removed.length) return toast('当前页面没有可清除的笔迹');
        await deleteStrokes(removed);
        toast(`已清除 ${removed.length} 条笔迹（跨页笔迹保留，可撤销）`);
      });
    }
    function cancelLassoErase() {
      if (!active?.lasso) return;
      active = null;
      hover = null;
      wet.classList.remove('mkc-wet-top');
      pageAddsEl?.classList.remove('writing');
      drawWet();
    }
    function beginErase(e, noteId = null, tempEraser = false) {
      tempEraseStickyUntil = 0;
      const p = toWorld(local(e));
      if (tools.eraser.mode === 'lasso') {
        active = { id: e.pointerId, noteId, eraser: true, tempEraser, hlOnly: tools.eraser.hlOnly, lasso: [p], last: p, circles: [], trail: [], r: 0, added: new Map(), removed: new Map(), flushing: null };
        wet.classList.add('mkc-wet-top');
        hover = local(e);
        drawWet();
        return;
      }
      active = { id: e.pointerId, noteId, eraser: true, tempEraser, last: p, circles: [p.x, p.y], trail: [p.x, p.y], r: tools.eraser.size / 2 / view.z, added: new Map(), removed: new Map(), flushing: null };
      erasing.add(active);
      hover = local(e);
      flushErase();
      drawWet();
    }
    function extendErase(e) {
      if (active.lasso) {
        const p = toWorld(local(e));
        if (Math.hypot(p.x - active.last.x, p.y - active.last.y) * view.z > 3) {
          active.lasso.push(p);
          active.last = p;
          drawWet();
        }
        return;
      }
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
      const items = [], words = [];
      for (const en of visible) {
        if (!layers.canEdit(en.element)) continue;
        if (tools.eraser.hlOnly && en.tool !== TOOL.HIGHLIGHTER) continue;
        const { element: e } = en, b = e.bounds;
        if (b.minX > area.maxX || b.maxX < area.minX || b.minY > area.maxY || b.maxY < area.minY) continue;
        if (e.kind === 'stroke') items.push({ id: e.elementId, bytes: e.payload });
        else if (en.note?.handwriting && hitsWord(en, circles, r)) words.push(e.elementId);
      }
      const forget = id => {
        const entry = cache.get(id);
        if (g.added.has(id)) g.added.delete(id); else if (entry) g.removed.set(id, entry.element);
      };
      if (words.length) {
        words.forEach(forget);
        removeIds(words);
        drawDry();
      }
      if (!items.length) { settle(); return; }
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
      if (g.noteId) {
        erasing.delete(g);
        drawWet();
        enqueue(() => notes.endErase(g));
        if (tools.tool === 'eraser' && tools.eraser.autoDeselect) tools.restorePrevTool();
        return;
      }
      if (g.lasso) {
        drawWet();
        if (g.lasso.length >= 3) {
          enqueue(async () => {
            const candidates = visible.filter(en => layers.canEdit(en.element) && (!g.hlOnly || en.tool === TOOL.HIGHLIGHTER));
            const hits = await NS.strokesInSelection(ink, candidates, g.lasso);
            for (const entry of candidates) {
              if (!entry.note?.handwriting) continue;
              const { minX: x, minY: y, maxX: u, maxY: v } = wordBounds(entry);
              if (NS.intersectsSelection([x, y, u, y, u, v, x, v], g.lasso)) hits.push(entry.element);
            }
            await deleteStrokes(hits.filter(e => cache.get(e.elementId)?.element === e));
          });
        }
        if (tools.tool === 'eraser' && tools.eraser.autoDeselect) tools.restorePrevTool();
        return;
      }
      if (!g.trail.length) erasing.delete(g);
      drawWet();
      if (tools.tool === 'eraser' && tools.eraser.autoDeselect) tools.restorePrevTool();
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
    function record(entry) {
      entry.layerId = layers.active;
      history.push(entry);
      if (history.length > 200) history.shift();
      for (let i = redoStack.length - 1; i >= 0; i--) {
        if (redoStack[i].layerId === entry.layerId) redoStack.splice(i, 1);
      }
    }
    // 反做一步：删除 added；removed 用新 ID 复制回来（已删 ID 有墓碑）。返回可再次反做的记录。
    async function invert(entry) {
      edits.reset();
      // 图片的移动、缩放、翻转、旋转，和便利贴里的手写，由各自的模块换回。
      if (entry.imageEdit) return images.invertEdit(entry);
      if (entry.note) return notes.invertInk(entry);
      // 连续变换后撤销会恢复为新 ID。旧历史中对这些元素的引用也要随之更新。
      const restored = new Map();
      const copies = entry.removed.map(e => {
        const copy = { ...e, elementId: uuidv7(), version: nextVersion() };
        restored.set(e.elementId, copy);
        return copy;
      });
      const entries = await toEntries(copies);
      for (const step of [...history, ...redoStack]) {
        if (step === entry || !step.added) continue;
        step.added = step.added.map(e => restored.get(e.elementId) || e);
      }
      const current = entry.added.map(e => cache.get(e.elementId)?.element || e);
      removeIds(entry.added.map(e => e.elementId));
      addEntries(entries);
      drawDry();
      await write(entry.added.map(e => ({ op: 'delete', elementId: e.elementId, version: nextVersion() })).concat(copies.map(element => ({ op: 'add', element }))));
      return { added: copies, removed: current };
    }
    // 撤销与重做只作用于当前可写层，不穿透到锁定的底图或隐藏的答案。
    function applyHistory(from, to) {
      if (readOnly) return;
      if (!layers.writable) return showLayerBlock();
      return enqueue(async () => {
        let i = from.length - 1;
        while (i >= 0 && from[i].layerId !== layers.active) i--;
        if (i < 0) return;
        const inverse = await invert(from[i]);
        to.push({ ...inverse, layerId: layers.active });
        from.splice(i, 1);
      });
    }
    const undo = () => applyHistory(history, redoStack);
    const redo = () => applyHistory(redoStack, history);

    // ---------- 整板缩略图与手势画面（canvas-overview.js、canvas-viewport.js） ----------
    const zoomText = $('.mkc-zoom-text');
    const overview = NS.createOverview({
      canvas: $('.mkc-ovl'), guides: $('.mkc-paper-preview'), store, canvasId, pages, layers, ink, paper: () => paper, dpr: () => dpr,
      render: elements => toEntries(elements, cachedEntry),
      busy: () => !!active,
      onReady() {
        if (!gesture.active) return;
        refreshGesture();
        // 预览就绪前已重画过的空白纸面会盖住底图，补一次当前区域即可。
        if (!contains(loaded, viewRect())) drawDry();
      },
    });
    const gesture = NS.createGestureView({
      dry, aboveNotes, view, overview,
      layers: () => images.mode ? [$('.mkc-imgedit')] : [],
      size: () => ({ width, height, dpr }),
      renderDry(k) { fillGestureViewport(); paintDry(k); },
      onRebase: () => scheduleQuery(),
    });
    overview.load();
    // 大幅平移或缩小时，预览换回干墨层不能等下一次异步查询，否则新区域会闪空。
    function fillGestureViewport() {
      const rect = viewRect();
      if (contains(loaded, rect)) return;
      const missing = overview.entriesIn(rect, cache);
      if (missing.length) {
        cacheEntries(missing);
        loaded = null; // 临时补齐的条目在下次读视口时重新核对，折返也不永久留在缓存中。
      }
    }
    // 手势（拖动、双指、惯性）开始与结束只走这两处。
    let gestureRaf = null, wheelEnd = 0, noteRegion = null;
    function refreshGesture() {
      if (!gesture.active) return;
      noteRegion = null;
      if (!inertiaAnim) gestureFrame();
    }
    function beginGesture() {
      if (gesture.active) return;
      edits.reset();
      gesture.begin();
      pageAddsEl?.classList.add('writing');
      root.classList.add('mkc-gesturing'); // 跟着元素的浮层（图片操作栏）手势中先藏起来，松手后按新位置摆
    }
    function gestureFrame() {
      // 同一帧只向合成层提交最后一组坐标。
      if (gestureRaf === null) gestureRaf = requestAnimationFrame(paintGesture);
    }
    function cancelGestureFrame() {
      if (gestureRaf !== null) cancelAnimationFrame(gestureRaf);
      gestureRaf = null;
    }
    function paintGesture(now) {
      gestureRaf = null;
      if (pinch) updatePinch(false);
      if (pan?.start && NS.advancePanStart(view, pan, now)) gestureFrame();
      gesture.frame();
      // 文字与便签独立于干墨，跨出预取区时同步取已解码的条目。预览不改编辑缓存或写入队列。
      const rect = viewRect();
      if (!contains(noteRegion, rect)) {
        noteRegion = padded(rect);
        notes.moveGesture(overview.notesIn(noteRegion) ?? visible.filter(e => e.note));
      } else notes.moveGesture();
      const label = `${Math.round(view.z * 100)}%`;
      if (zoomText.textContent !== label) zoomText.textContent = label;
    }
    function endGesture() {
      clearTimeout(wheelEnd);
      wheelEnd = 0;
      cancelGestureFrame();
      if (!gesture.active) return;
      gesture.end();
      noteRegion = null;
      pageAddsEl?.classList.remove('writing');
      root.classList.remove('mkc-gesturing');
      fillGestureViewport();
      // CSS 变换已移除，同步更新干墨和 DOM，避免下一帧前露出旧视口。
      changedView(flushDry);
    }

    // ---------- 平移与缩放 ----------
    const touches = new Map();
    const touchSize = e => Math.max(e.width || 0, e.height || 0);
    let pan = null, pinch = null;
    const newPan = (e, p, slop = PAN_SLOP) => ({
      id: e.pointerId, origin: p, x: p.x, y: p.y, rect: { left: e.clientX - p.x, top: e.clientY - p.y },
      slop: e.pointerType === 'touch' ? slop : 0, size: touchSize(e), moving: false, vx: 0, vy: 0, lastAt: e.timeStamp,
    });
    function cancelPan() {
      pan = null;
      // 接住惯性后即使没有再移动，轻点、取消或转为宽触点时也要收尾。
      if (gesture.active) endGesture();
    }
    // 松手后的惯性滑动，和拖动在同一个手势会话里继续。
    let inertiaAnim = 0;
    function stopInertia() {
      if (!inertiaAnim) return;
      cancelAnimationFrame(inertiaAnim);
      inertiaAnim = 0;
    }
    function startInertia(velocity, coast) {
      stopInertia();
      const glide = coast && Math.hypot(velocity.vx, velocity.vy) >= 1.2;
      if (!glide && !velocity.start?.pending) { endGesture(); return; }
      cancelGestureFrame(); // 松手与最后一次移动同帧时，由惯性首帧一起呈现。
      let last = performance.now();
      const tick = now => {
        // 手已抬起时先走完实际拖动，再开始惯性，避免把两段位移叠到一帧。
        if (velocity.start?.pending) NS.advancePanStart(view, velocity, now);
        else NS.advanceInertia(view, velocity, now - last);
        last = Math.max(last, now);
        paintGesture();
        if (!velocity.start?.pending && (!glide || Math.hypot(velocity.vx, velocity.vy) < 0.35)) {
          inertiaAnim = 0; endGesture(); return;
        }
        inertiaAnim = requestAnimationFrame(tick);
      };
      inertiaAnim = requestAnimationFrame(tick);
    }
    function zoomAt(px, py, z, update = changedView) {
      z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
      view.x = px - (px - view.x) * z / view.z;
      view.y = py - (py - view.y) * z / view.z;
      view.z = z;
      update();
    }
    function changedView(render = drawDry) { edits.reset(); shared.cards?.layout(); render(); drawWet(); scheduleQuery(); }
    // ---------- 双指平移与缩放（外层捕获阶段统一处理） ----------
    function anchorPinch() {
      const [a, b] = touches.values();
      pinch = { rect: root.getBoundingClientRect(), scale: NS.createPinchScale(a, b), startZ: view.z,
        offsetX: (a.x + b.x) / 2 - view.x, offsetY: (a.y + b.y) / 2 - view.y };
    }
    function updatePinch(ending) {
      const [a, b] = touches.values();
      const scale = pinch.scale(a, b, performance.now(), ending);
      if (scale === null) gestureFrame();
      const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, pinch.startZ * (scale ?? 1)));
      view.x = (a.x + b.x) / 2 - pinch.offsetX * (z / pinch.startZ);
      view.y = (a.y + b.y) / 2 - pinch.offsetY * (z / pinch.startZ);
      view.z = z;
    }
    // 第一根手指写着字（没抬起）时第二根手指落下：那一笔清除，改成双指缩放（不论隔了多久）。
    // 宽触点先落下时，只在 300ms 内允许另一指配对，或在确认拇指平移后参与双指手势。
    const TOUCH_START_MS = 300;
    const downAt = new Map(), bigTouches = new Map();
    function pinchDown(e) {
      if (e.pointerType !== 'touch' || ignored.has(e.pointerId) && !bigTouches.has(e.pointerId)) return;
      if (!e.target.closest?.('.mkc-wet, .mkc-notes, .mkc-imgedit') || pensDown.size) return;
      // 抬笔后的防误触窗口仍拦截单指操作和大面积接触，但允许两根新落下的手指直接缩放。
      const big = touchSize(e) > PALM_SIZE;
      if (big && penBusy()) return;
      const now = performance.now(), p = local(e);
      downAt.set(e.pointerId, now);
      const recent = id => now - (downAt.get(id) || 0) < TOUCH_START_MS;
      if (!pinch) {
        for (const id of touches.keys()) if (ignored.has(id) && !recent(id)) touches.delete(id);
        for (const id of bigTouches.keys()) if (!recent(id)) bigTouches.delete(id);
      }
      if (big) {
        // 已确认的拇指也不能和掌根等另一处宽触点组成双指。
        if (pinch || pan?.size > PALM_SIZE) return;
        if (!touches.size) { bigTouches.set(e.pointerId, { p, travel: 0 }); return; }
      } else if (!pinch && touches.size === 0) {
        for (const [id, contact] of bigTouches) { ignored.delete(id); touches.set(id, contact.p); }
      }
      ignored.delete(e.pointerId);
      touches.set(e.pointerId, p);
      if (pinch) { e.stopPropagation(); e.preventDefault(); return; }
      if (touches.size < 2) return;
      // 第二根手指：放弃第一根手指开始的书写、拖动、长按、图片或便利贴操作；拖动中的手势会话继续用。
      bigTouches.clear();
      stopInertia();
      cancelTempErase();
      sessions.cancelAll();
      if (active && touches.has(active.id)) cancelLassoErase();
      if (active && !active.eraser && touches.has(active.id)) { active = null; drawWet(); }
      pan = null;
      anchorPinch();
      beginGesture();
      tools.closePops();
      e.stopPropagation(); e.preventDefault();
    }
    function pinchMove(e) {
      let contact = bigTouches.get(e.pointerId);
      if (!contact && !touches.has(e.pointerId)) return;
      // 同一轮双指手势使用同一个坐标原点，避免写入图层变换后立即强制布局。
      const p = pinch ? { x: e.clientX - pinch.rect.left, y: e.clientY - pinch.rect.top } : local(e);
      // 触点在起步前变宽，同样从最初按下的时间和位置判断，不能让久放的掌根绕过防误触。
      if (pan?.id === e.pointerId && !pan.moving && touchSize(e) > PALM_SIZE) {
        contact = { p: touches.get(e.pointerId), travel: 0, pan };
        bigTouches.set(e.pointerId, contact);
        touches.delete(e.pointerId);
        ignored.add(e.pointerId);
        cancelPan();
      }
      if (contact) {
        if (contact.pan) tryThumbPan(e, contact, p);
        contact.p = p;
        return;
      }
      if (!pinch && ignored.has(e.pointerId) && touchSize(e) > PALM_SIZE) {
        touches.delete(e.pointerId);
        return;
      }
      touches.set(e.pointerId, p);
      if (!pinch) return;
      e.stopPropagation(); e.preventDefault();
      if (touches.size < 2) return;
      lastTouchAt = performance.now();
      // 同一帧内的两指坐标到齐后再判定，避免先到的事件误开缩放。
      gestureFrame();
    }
    function pinchUp(e) {
      bigTouches.delete(e.pointerId); downAt.delete(e.pointerId);
      if (!touches.has(e.pointerId)) return;
      // 快速松手可能早于下一帧，仍要应用最后一次移动，取消时不采纳未确认的缩放。
      if (pinch && e.type === 'pointerup' && gestureRaf !== null) updatePinch(true);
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
    // 防误触：笔在写时忽略所有触摸，刚抬笔时仍忽略单指和手掌；
    // 手掌先落下、笔随后落下时，撤销手掌已经开始的笔画或拖动，直到它抬起都不再响应。
    // iPad Safari 报告的手指接触宽度常在 20–50px，电容笔的粗笔头也接近，手掌判定要明显大于这个范围。
    const PALM_AFTER_PEN = 600, PALM_SIZE = 80, THUMB_MAX = 120, THUMB_MAX_GROWTH = 60;
    const pensDown = new Set(), ignored = new Set();
    let penUpAt = -Infinity;
    const penBusy = () => pensDown.size > 0 || performance.now() - penUpAt < PALM_AFTER_PEN;
    // 抬笔后可立即操作已打开的制卡面板。笔还在落下或接触面过大时，面板同样防误触。
    const isPalm = (e, inCardPanel = false) => e.pointerType === 'touch' &&
      (touchSize(e) > PALM_SIZE || (inCardPanel ? pensDown.size > 0 : penBusy()));
    // 拇指按实后可能跨过 80px。按相对之前最大接触宽度的增量拦截突变，避免轻触起步时被小基数放大。
    const fitsThumb = (start, size) => size <= THUMB_MAX && size - start.size <= THUMB_MAX_GROWTH;
    // 宽触点只能启动平移，不补发按下事件，以免误写、误擦或选中元素。
    // 在短时间内明显移开，且净位移接近走过的路程，排除掌根轻放、抖动和久放后的滑动。
    function tryThumbPan(e, contact, p) {
      const start = contact.pan;
      if (!fitsThumb(start, touchSize(e)) || e.timeStamp - start.lastAt > TOUCH_START_MS ||
          penBusy() || touches.size || bigTouches.size > 1 || pan || active || sessions.active) {
        contact.pan = null;
        return;
      }
      contact.travel += Math.hypot(p.x - contact.p.x, p.y - contact.p.y);
      const distance = Math.hypot(p.x - start.x, p.y - start.y);
      if (distance < PAN_SLOP * 2 || distance < contact.travel * .8) return;
      bigTouches.delete(e.pointerId);
      ignored.delete(e.pointerId);
      touches.set(e.pointerId, p);
      pan = start;
      tools.closePops();
    }
    function rejectTouches() {
      for (const id of touches.keys()) {
        if (anchorDrag.owns(id)) anchorDrag.cancel();
        ignored.add(id);
      }
      touches.clear();
      bigTouches.clear(); downAt.clear();
      if (pinch) { pinch = null; endGesture(); }
      if (pan && ignored.has(pan.id)) cancelPan();
      if (active && ignored.has(active.id)) cancelLassoErase();
      if (active && ignored.has(active.id)) { if (active.eraser) endErase(); else { active = null; drawWet(); } }
    }
    // 上一笔的抬起事件丢了（Safari 偶尔会），active 会一直占着，之后所有落笔都被拒绝。
    // 笔、鼠标同时只有一个指针，新落笔时直接把旧的一笔收尾；手指只在旧指针已不在屏幕上时收尾。
    function settleStale(e) {
      if (!active || active.id === e.pointerId) return;
      if (e.pointerType === 'touch' && touches.has(active.id)) return;
      if (active.lasso) return cancelLassoErase();
      if (active.eraser) {
        if (active.tempEraser) tempEraseStickyUntil = performance.now() + 1800;
        endErase();
      } else endStroke();
    }
    // 在便利贴正文里落笔（能不能写由 canvas-notes.js 判断）：和画布上落笔同样防误触，这一笔写进那张便利贴。
    // 湿墨层临时提到便利贴上面，显示正在写的这一笔。
    function startInk(e, noteId) {
      if (readOnly || !layers.canEdit(cache.get(noteId)?.element)) return;
      if (e.pointerType === 'touch' && isPalm(e)) return;
      settleStale(e);
      if (active) return;
      e.preventDefault();
      if (e.pointerType === 'pen') { pensDown.add(e.pointerId); rejectTouches(); if (fingerDraws && !fingerManual) setFingerDraws(false, false); }
      wet.classList.add('mkc-wet-top');
      try { wet.setPointerCapture(e.pointerId); } catch { /* 指针已失效 */ }
      if (tools.tool === 'eraser') beginErase(e, noteId);
      else if (performance.now() < tempEraseStickyUntil) beginErase(e, noteId, true);
      else beginStroke(e, noteId);
    }
    // 这个指针改做别的（例如轻点、长按选中了图片）：已经开始的一笔、拖动和临时橡皮擦都作废。
    function abandonPointer(id) {
      if (active && !active.eraser && active.id === id) { active = null; drawWet(); }
      cancelTempErase();
      if (pan && pan.id === id) cancelPan();
      pageAddsEl?.classList.remove('writing');
    }
    function onDown(e) {
      // 捕获阶段已算过本次触点。复用它，避免关闭浮层后再强制布局。
      const touch = e.pointerType === 'touch' && touches.get(e.pointerId);
      const drawing = tools.tool === 'pen' || tools.tool === 'highlighter' || tools.tool === 'eraser';
      if (inertiaAnim || wheelEnd) {
        // 在纸上接着拖时冻结当前画面，沿用干墨和预览的变换基准。
        // 书写和对象操作仍先回到完整分辨率，以免拿错命中区域。
        const resumePan = inertiaAnim && !wheelEnd && touch && !isPalm(e) &&
          (readOnly || !layers.writable || (drawing && !fingerDraws)) && !hitAnchor(touch) && !images.entryAt(touch);
        stopInertia();
        if (!resumePan) endGesture();
      }
      if (e.pointerType === 'pen') { pensDown.add(e.pointerId); rejectTouches(); }
      else if (isPalm(e)) {
        ignored.add(e.pointerId);
        const contact = bigTouches.get(e.pointerId);
        if (contact && touchSize(e) <= THUMB_MAX && (readOnly || !layers.writable || !fingerDraws || spaceDown)) {
          contact.pan = newPan(e, contact.p);
        }
        return;
      }
      if (e.pointerType !== 'touch') settleStale(e);
      if (dismissTap) { dismissTap.session.close(); dismissTap = null; }
      const dismissing = tools.closePops();
      if (e.pointerType === 'pen' && fingerDraws && !fingerManual) setFingerDraws(false, false);
      stats.pointer = e.pointerType;
      try { wet.setPointerCapture(e.pointerId); } catch { /* 指针已失效时忽略，不影响书写 */ }
      const p = touch || local(e);
      if (pinch) return; // 双指由外层统一处理（见 pinchDown）
      // 优先命中画布上的图标和名称。轻点只选中，拖动不同时落笔或平移。
      if (!active && !spaceDown && !e.button) {
        const anchor = hitAnchor(p);
        if (anchor) {
          cancelAnimationFrame(anchorAnim);
          edits.reset();
          activeAnchorId = anchor.id;
          renderAnchors();
          drawDry();
          if (readOnly) pan = newPan(e, p);
          else anchorDrag.start(anchor, e.pointerId, p, view.z);
          return;
        }
        if (((!readOnly && layers.writable) || (tools.tool === 'lasso' && shared.cards)) && edits.down(e, p)) return;
      }
      const onImage = images.pointerDown(e, p);
      const fingerPans = e.pointerType === 'touch' && !fingerDraws;
      if (!readOnly && !layers.writable && !fingerPans && !e.button && !spaceDown) showLayerBlock();
      if (readOnly || !layers.writable || !drawing || fingerPans || e.button === 1 || e.button === 2 || spaceDown) {
        // 普通手指越过轻微抖动就跟随，保留图片轻点、长按及宽触点的原有门槛。
        pan = newPan(e, p, onImage ? PAN_SLOP : FINGER_PAN_SLOP);
        return;
      }
      // 图片起笔只交给图片会话，不能先画湿墨再等抬笔撤销。
      if (onImage && tools.tool !== 'eraser') return;
      const wp = toWorld(p);
      if (tools.tool !== 'eraser' && !pageAt(wp.x, wp.y)) {
        pan = newPan(e, p);
        return;
      }
      if (active) return;
      // 弹窗开着时点画布是为了关掉它：先不落笔，明显划开一段（DISMISS_SLOP）才从按下的位置开始写。
      if (dismissing) { holdDismiss(e, p); return; }
      if (tools.tool === 'eraser') beginErase(e);
      else if (performance.now() < tempEraseStickyUntil) beginErase(e, null, true);
      else beginStroke(e);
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
      if (edits.dragging && edits.move(e)) return;
      if (e.pointerType === 'touch' && !pinch && touchSize(e) > PALM_SIZE &&
          (pan?.id !== e.pointerId || !fitsThumb(pan, touchSize(e)))) {
        if (anchorDrag.owns(e.pointerId)) anchorDrag.cancel();
        ignored.add(e.pointerId);
        touches.delete(e.pointerId);
        if (pan?.id === e.pointerId) cancelPan();
        if (active?.id === e.pointerId && !active.eraser) { active = null; drawWet(); }
        return;
      }
      const p = local(e);
      if (anchorDrag.owns(e.pointerId)) { anchorDrag.move(p); return; }
      if (images.pointerMove(e, p)) return;
      if (dismissMove(e, p)) return;
      if (tools.tool === 'eraser' || active?.eraser) {
        if (pan?.id !== e.pointerId) { hover = p; drawWet(); }
        else if (hover) { hover = null; drawWet(); }
      }
      if (e.pointerType === 'touch' && touches.has(e.pointerId)) {
        lastTouchAt = performance.now();
        touches.set(e.pointerId, p);
        if (pinch) return;
      }
      if (pan && e.pointerId === pan.id) {
        if (e.pointerType === 'touch') pan.size = Math.max(pan.size, touchSize(e));
        const dx = p.x - pan.x, dy = p.y - pan.y;
        const first = !pan.moving;
        if (first) {
          if (pan.slop && Math.hypot(dx, dy) < pan.slop) return;
          pan.moving = true;
          beginGesture();
        }
        const firstTouch = first && e.pointerType === 'touch';
        NS.movePan(view, pan, dx, dy, e.timeStamp, firstTouch);
        pan.x = p.x; pan.y = p.y;
        if (firstTouch) {
          // 分屏切回时动画帧回调可能还没恢复。首批位移在当前任务结束时提交，
          // 后续仍每帧合并；切换双指、取消或松手后不再提交旧坐标。
          const start = pan;
          queueMicrotask(() => {
            if (pan !== start || !gesture.active) return;
            cancelGestureFrame();
            paintGesture();
          });
        } else gestureFrame();
        return;
      }
      if (!active || e.pointerId !== active.id) return;
      if (tempEraseTimer && tempEraseOrigin && !active.eraser && Math.hypot(p.x - tempEraseOrigin.x, p.y - tempEraseOrigin.y) > 8) cancelTempErase();
      if (active.eraser) extendErase(e); else extendStroke(e, p);
    }
    function onUp(e) {
      cancelTempErase();
      if (pensDown.delete(e.pointerId)) penUpAt = performance.now();
      if (edits.dragging && edits.move(e, true)) return;
      if (anchorDrag.owns(e.pointerId)) {
        anchorDrag.finish(e.type === 'pointerup' && !readOnly ? local(e) : null);
        return;
      }
      const wasDismiss = dismissUp(e);
      if (images.pointerUp(e)) return;
      if (wasDismiss) { ignored.delete(e.pointerId); return; }
      if (ignored.delete(e.pointerId)) return;
      if (pan && e.pointerId === pan.id) {
        if (e.type !== 'pointerup' || !pan.moving) {
          cancelPan();
          return;
        }
        const curPan = pan;
        pan = null;
        // 低门槛只用于起步。轻触滑开几像素后抬手，不额外放大成惯性滑动。
        const short = curPan.slop && Math.hypot(curPan.x - curPan.origin.x, curPan.y - curPan.origin.y) < PAN_SLOP;
        startInertia(curPan, !short && e.timeStamp - curPan.lastAt < 80);
        return;
      }
      if (!active || e.pointerId !== active.id) return;
      if (active.lasso && e.type !== 'pointerup') return cancelLassoErase();
      if (active.eraser) pageAddsEl?.classList.remove('writing');
      if (e.type === 'pointercancel' && !active.eraser) { active = null; pageAddsEl?.classList.remove('writing'); drawWet(); }
      else if (active.eraser) {
        // 临时橡皮擦若因滑出屏幕边缘触发 pointercancel，短时间内滑回画布继续保持临时橡皮擦状态，直到真正抬笔。
        if (e.type === 'pointercancel' && active.tempEraser) tempEraseStickyUntil = performance.now() + 1800;
        else tempEraseStickyUntil = 0;
        endErase();
        if (e.pointerType !== 'mouse' || tools.tool !== 'eraser') { hover = null; drawWet(); }
      } else endStroke(e);
      if (!active) wet.classList.remove('mkc-wet-top');
    }
    wet.addEventListener('pointerdown', onDown);
    wet.addEventListener('pointermove', onMove);
    wet.addEventListener('pointerup', onUp);
    wet.addEventListener('pointercancel', onUp);
    wet.addEventListener('lostpointercapture', e => {
      if (anchorDrag.owns(e.pointerId)) anchorDrag.cancel();
      if (active?.lasso && active.id === e.pointerId) onUp(e);
    });
    const strayUp = e => { if (anchorDrag.owns(e.pointerId) || (active && e.pointerId === active.id) || edits.owns(e.pointerId)) onUp(e); };
    global.addEventListener('pointerup', strayUp);
    global.addEventListener('pointercancel', strayUp);
    wet.addEventListener('pointerleave', () => { if (hover) { hover = null; drawWet(); } });
    wet.addEventListener('contextmenu', e => e.preventDefault());
    // iPad Safari：长按或连续点按会触发选中文字、放大镜和双击缩放。取消触摸的默认行为（不影响指针事件），
    // 并禁止画布内开始选中文字。
    wet.addEventListener('touchstart', e => e.preventDefault(), { passive: false });
    wet.addEventListener('touchmove', e => e.preventDefault(), { passive: false });
    root.addEventListener('selectstart', e => {
      // Chromium 的 selectstart 也可能从文字节点发出。
      const target = e.target.nodeType === 3 ? e.target.parentElement : e.target;
      if (!target?.closest('input,textarea')) e.preventDefault();
    });
    wet.addEventListener('dblclick', e => e.preventDefault());
    // 触控板、滚轮也走手势画面，缺少结束事件时用 150ms 停顿收尾。
    function wheelFrame() {
      gestureFrame();
      clearTimeout(wheelEnd);
      wheelEnd = setTimeout(endGesture, 150);
    }
    wet.addEventListener('wheel', e => {
      e.preventDefault();
      if (pinch || active || pan) return;
      stopInertia();
      beginGesture();
      if (e.ctrlKey || e.metaKey) {
        const p = local(e);
        zoomAt(p.x, p.y, view.z * Math.exp(-e.deltaY * 0.01), wheelFrame);
      } else {
        view.x -= e.deltaX; view.y -= e.deltaY;
        wheelFrame();
      }
    }, { passive: false });
    // Safari 的触控板捏合手势（触屏设备由 pointer 独占，最近 1 秒内有过触屏一律跳过，彻底避免双重缩放）。
    let gestureZoom = 0, lastTouchAt = -Infinity;
    const canPinchTrackpad = () => !active && !pan && !touches.size && performance.now() - lastTouchAt >= 1000;
    wet.addEventListener('gesturestart', e => { e.preventDefault(); gestureZoom = canPinchTrackpad() ? view.z : 0; });
    wet.addEventListener('gesturechange', e => {
      e.preventDefault();
      if (!gestureZoom || !canPinchTrackpad()) return;
      const p = local(e);
      stopInertia();
      beginGesture();
      zoomAt(p.x, p.y, gestureZoom * e.scale, wheelFrame);
    });
    wet.addEventListener('gestureend', e => {
      e.preventDefault();
      if (gestureZoom && wheelEnd) endGesture();
      gestureZoom = 0;
    });

    let spaceDown = false;
    // 快捷键只在画布上生效：焦点在画布里，或没有落在任何可编辑元素上（点画布后焦点在 body）。
    function onKey(e) {
      const target = e.target;
      if (shared.cards?.onKey(e)) return;
      if (e.key === 'Escape' && e.type === 'keydown' && layerBtn.getAttribute('aria-expanded') === 'true' &&
          (target === layerBtn || root.contains(target) || target === global.document?.body)) {
        layerPanel.close();
        layerBtn.focus({ preventScroll: true });
        return;
      }
      if (e.key === 'Escape' && e.type === 'keydown' && writingBtn.getAttribute('aria-expanded') === 'true' &&
          (target === writingBtn || root.contains(target) || target === global.document?.body)) {
        tools.closePops();
        writingBtn.focus({ preventScroll: true });
        return;
      }
      const onCanvas = root.contains(target) || target === global.document?.body || target === global.document?.documentElement;
      if (!onCanvas || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target?.isContentEditable) return;
      if (e.key === 'Escape') anchorDrag.cancel();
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
    for (const b of slotted) b.addEventListener('click', onRootClick);
    function onRootClick(e) {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'cards') return shared.cards?.toggle();
      if (['layers', 'writing', 'note', 'image'].includes(act)) shared.cards?.close();
      if (act === 'layers') return layerPanel.toggle();
      if (act === 'writing') { layerPanel.close(); return tools.toggleWriting(); }
      if ((act === 'image' || act === 'note') && !layers.writable) return showLayerBlock();
      if (writingBtn.getAttribute('aria-expanded') === 'true' && !e.target.closest('.mkc-writing-pop')) tools.closePops();
      if (act === 'finger') setFingerDraws(!fingerDraws, true);
      else if (act === 'note') { if (!readOnly) notes.create(); }
      // 直接导入；点画布上的图片即可选中调整。
      else if (act === 'image') { if (!readOnly) { if (images.mode) images.exit(); else images.openPicker(); } }
      else if (act === 'undo') undo();
      else if (act === 'redo') redo();
      else if (act === 'zoom-in') zoomAt(width / 2, height / 2, view.z * 1.25);
      else if (act === 'zoom-out') zoomAt(width / 2, height / 2, view.z / 1.25);
    }
    root.addEventListener('click', onRootClick);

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
      layerPanel.render();
      if (readOnly) {
        anchorDrag.cancel();
        cancelLassoErase();
      }
      syncAnchorPermissions();
      edits.reset();
      root.classList.toggle('mkc-is-readonly', readOnly);
      [...$$('.mkc-toolbar button'), undoBtn, redoBtn, fingerBtn, writingBtn].forEach(b => {
        b.disabled = (readOnly && !(shared.cards && b.dataset.tool === 'lasso')) || b.hasAttribute('data-soon');
      });
      if (readOnly) { active = null; tools.closePops(); drawWet(); images.exit(); }
    }

    // ---------- 定位点（左下角胶囊，随画布布局保存） ----------
    // 定位点和页面一起保存在画布布局里（见上面「拼页」）。
    let anchors = (initialLayout?.anchors || []).map(a => ({ ...a }));
    let activeAnchorId = '';
    let anchorAnim = 0;
    const saveAnchors = () => saveLayout();
    const anchorDrag = NS.createAnchorDrag({ sessions, draw: drawDry, save: saveAnchors });
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    function currentCenter() {
      return { wx: (width / 2 - view.x) / view.z, wy: (height / 2 - view.y) / view.z, z: view.z };
    }
    // 定位点图标风格（全局偏好，默认风格 4 导航定位）
    const ANCHOR_STYLE_KEY = 'memokeep.canvas.anchorStyle';
    const ANCHOR_STYLES = [['badge', '徽章'], ['flag', '旗帜'], ['target', '靶心'], ['nav', '导航']];
    let anchorStyle = readJson(ANCHOR_STYLE_KEY, 'nav');
    if (!ANCHOR_STYLES.some(([k]) => k === anchorStyle)) anchorStyle = 'nav';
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
    function syncAnchorPermissions() {
      for (const control of $$('[data-act="anchor-add"], .mkc-anchor-name, [data-anchor-act]:not([data-anchor-act="jump"])')) {
        control.disabled = readOnly;
      }
    }
    function addAnchor() {
      if (readOnly) return;
      if (anchors.length >= 9) return toast('最多支持 9 个定位点（快捷键 1–9）');
      const n = anchors.length + 1;
      const a = { id: uuidv7(), name: `位置${n}`, ...currentCenter() };
      anchors.push(a);
      activeAnchorId = a.id;
      saveAnchors();
      renderAnchors();
      drawDry();
      toast(`已保存定位点 ${n}（按 ${n} 快速返回）`);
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
      syncAnchorPermissions();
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
      if (act === 'anchor-add') return addAnchor();
      if (act === 'anchor-pop') {
        const pop = $('.mkc-anchor-pop');
        const wasOpen = pop.classList.contains('on');
        tools.closePops();
        if (!wasOpen) { renderAnchors(); renderAnchorStyles(); pop.classList.add('on'); }
      }
    });
    $('.mkc-anchor-pop').addEventListener('click', e => {
      if (e.target.closest('[data-anchor-act="add-here"]')) return addAnchor();
      const st = e.target.closest('[data-anchor-style]');
      if (st) { anchorStyle = st.dataset.anchorStyle; writeJson(ANCHOR_STYLE_KEY, anchorStyle); renderAnchorStyles(); drawDry(); return; }
      const row = e.target.closest('.mkc-anchor-row');
      if (!row) return;
      const a = anchors.find(x => x.id === row.dataset.anchorId);
      if (!a) return;
      const act = e.target.closest('[data-anchor-act]')?.dataset.anchorAct;
      if (act === 'jump') { jumpToAnchor(a); tools.closePops(); return; }
      if (readOnly) return;
      if (act === 'update') { Object.assign(a, currentCenter()); saveAnchors(); renderAnchors(); drawDry(); toast(`已更新「${a.name || '定位点'}」为当前视角`); }
      else if (act === 'delete') { anchors = anchors.filter(x => x.id !== a.id); if (activeAnchorId === a.id) activeAnchorId = ''; saveAnchors(); renderAnchors(); drawDry(); }
    });
    $('.mkc-anchor-pop').addEventListener('input', e => {
      const input = e.target.closest('.mkc-anchor-name');
      if (!input || readOnly) return;
      const row = input.closest('.mkc-anchor-row');
      const index = anchors.findIndex(x => x.id === row?.dataset.anchorId);
      if (index < 0) return;
      const a = anchors[index];
      a.name = input.value.trim();
      saveAnchors();
      // 不替换正在输入的节点，保留光标和中文输入法组合态。
      const label = a.name || `位置${index + 1}`;
      const button = $('.mkc-anchor-list').children[index];
      button.title = `${label}（快捷键 ${index + 1}）`;
      if (a.id === activeAnchorId) button.firstElementChild.textContent = label;
      drawDry();
    });

    // 外部变更只替换涉及的元素，不重建编辑器，不触发布局回写或本地撤销记录。
    let disposed = false, applyingExternal = false, refreshTimer = 0;
    function idle(forChange = true) {
      return !disposed && !deletingLayer && !shared.inkBusy && !pan && !pinch && !sessions.active && !images.importing &&
        !edits.natural.pending && !persistence.unsavedCount && !notes.pendingCount &&
        (!forChange || (!edits.selecting && !root.querySelector('textarea:focus, input:focus, [contenteditable]:focus')));
    }
    function repaintExternal() {
      clearTimeout(refreshTimer);
      if (disposed) return;
      if (shared.inkBusy) { refreshTimer = setTimeout(repaintExternal, 100); return; }
      drawDry();
    }
    async function prepareExternal({ items, header }) {
      if (!idle()) return null;
      const revision = mutationRevision;
      const layout = header?.layout && NS.normalizeLayout(header.layout);
      const ids = new Set(items.map(item => item.elementId));
      const rows = items.filter(item => !item.deleted);
      const entries = [];
      // 大批量笔画分段交给 Worker，输入恢复时不再占用后续队列。
      for (let i = 0; i < rows.length; i += 32) {
        entries.push(...await toEntries(rows.slice(i, i + 32)));
        if (!idle() || revision !== mutationRevision) return null;
      }
      if (entries.length !== rows.length) return false;
      return () => {
        if (disposed) return;
        querySeq++;
        if (ids.size) {
          // 撤销旧版本的图片移动、笔迹变换等会覆盖其他端的后续修改。
          const touched = e => ids.has(e.elementId);
          for (const stack of [history, redoStack]) {
            for (let i = stack.length - 1; i >= 0; i--) {
              const step = stack[i];
              if (ids.has(step.imageEdit) || ids.has(step.note) || step.added?.some(touched) ||
                  step.removed?.some(touched)) stack.splice(i, 1);
            }
          }
          removeIds(ids);
          overview.put(entries);
          const rect = loaded || viewRect();
          const nearby = entries.filter(({ element: { bounds: b, version } }) => {
            const counter = Number(version.split('@')[0]);
            if (Number.isSafeInteger(counter)) clock = Math.max(clock, counter);
            return b.maxX >= rect.minX && b.minX <= rect.maxX && b.maxY >= rect.minY && b.minY <= rect.maxY;
          });
          if (nearby.length) cacheEntries(nearby);
          if (ids.has(images.selected) && !cache.get(images.selected)?.image) images.exit();
        }
        if (header) {
          pages.replace(layout);
          ({ pages: _p, anchors: _a, ...layoutExtra } = layout || {});
          layers.replace(layout);
          anchors = (layout?.anchors || []).map(a => ({ ...a }));
          if (!anchors.some(a => a.id === activeAnchorId)) activeAnchorId = '';
          renderAnchors();
          paper = NS.paperOf(header);
          root.classList.toggle('mkc-dark-paper', NS.isDarkPaper(paper.background));
          refreshLayers();
        }
        if (!contains(loaded, viewRect())) scheduleQuery();
        repaintExternal();
      };
    }

    async function flushEditor() {
      if (images.importing) await images.importing;
      const saved = await persistence.flush();
      if (!saved.success || !edits.natural.pending) return saved;
      // 松手后惯性和滚轮收尾仍占用手势。退出时先结束它们，让屏外的待美化笔迹写完。
      if (inertiaAnim || wheelEnd) { stopInertia(); endGesture(); }
      await edits.natural.flush();
      const result = await persistence.flush();
      return edits.natural.pending ? { ...result, success: false, pendingOperations: result.pendingOperations + 1 } : result;
    }

    function locate(target) {
      resize();
      if (target.cardId) shared.cards?.reveal(target.cardId, target.compare);
      const { w, h, top } = shared.cards?.available() || { w: width, h: height, top: 0 };
      const next = NS.searchView(target, anchors, w, h, MIN_ZOOM, MAX_ZOOM);
      if (!next) return;
      stopInertia();
      endGesture();
      cancelAnimationFrame(anchorAnim);
      activeAnchorId = target.anchorId || null;
      renderAnchors();
      Object.assign(view, next);
      view.y += top;
      locateId = target.elementId;
      loaded = null;
      changedView();
    }
    if (options.cards && NS.mountCanvasCards) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.act = 'cards';
      button.className = options.slots?.finger ? 'mk-canvas-icon' : 'mkc-round mkc-glass';
      layerBtn.after(button);
      if (options.slots?.finger) slotted.push(button);
      shared.cards = NS.mountCanvasCards(shared, {
        button, tools, info: options.info, cards: options.cards, flush: flushEditor, locate, isPalm,
        prepare() { layerPanel.close(); tools.closePops(); images.exit(); },
        layout: () => ({ ...layoutExtra, pages: pages.toPages() }),
      });
      if (options.slots?.finger) button.addEventListener('click', onRootClick);
    }
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
    observer?.observe(root);
    global.addEventListener('resize', resize);
    tools.render();
    renderAnchors();
    if (migrateLegacy) saveLayout();
    syncFinger();
    setReadOnly(readOnly);
    resize();

    return {
      setReadOnly,
      closePops() { layerPanel.close(); return tools.closePops(); },
      idle, prepareExternal,
      // 新笔仍可采集和暂存，抬笔后的补页和保存排在本地事务之后。
      orderWritesAfter(transaction) {
        applyingExternal = true;
        return enqueue(async () => {
          try { await transaction; } catch { /* 由调用方处理失败 */ }
          finally { applyingExternal = false; }
        });
      },
      canStartInk(e) {
        if (!layers.writable || e.target !== wet || (tools.tool !== 'pen' && tools.tool !== 'highlighter') ||
            performance.now() < tempEraseStickyUntil) return false;
        const p = local(e);
        return !hitAnchor(p) && !images.entryAt(p);
      },
      locate,
      /** 更换纸张后重画背景。 */
      setPaper(next) { paper = NS.paperOf({ paper: next }); root.classList.toggle('mkc-dark-paper', NS.isDarkPaper(paper.background)); overview.relayout(); drawDry(); drawWet(); },
      /** 宿主页面左上角的按钮宽度变了（例如改名）时调用，重新摆放顶部工具栏。 */
      relayout: () => tools.layout(),
      /** 等待所有排队中的写入完成（切换画布、关闭前调用）；有暂未写入的操作时再试一次。 */
      flush: flushEditor,
      canLeaveDraft: persistence.canLeaveDraft,
      get unsavedCount() { return persistence.unsavedCount + notes.pendingCount + Number(!!active) + Number(!!images.importing) + Number(edits.natural.pending); },
      destroy() {
        disposed = true;
        clearTimeout(refreshTimer);
        querySeq++;
        root.removeEventListener('click', onRootClick);
        root.removeEventListener('pointerdown', pinchDown, true);
        root.removeEventListener('pointermove', pinchMove, true);
        root.removeEventListener('pointerup', pinchUp, true);
        root.removeEventListener('pointercancel', pinchUp, true);
        edits.natural.dispose(); edits.reset(); overview.dispose(); gesture.end();
        clearTimeout(wheelEnd);
        cancelGestureFrame();
        disposeWet();
        persistence.dispose();
        shared.cards?.destroy();
        layerPanel.destroy();
        notes.destroy(); images.destroy(); sessions.cancelAll();
        observer?.disconnect();
        global.removeEventListener('resize', resize);
        global.removeEventListener('pointerup', strayUp);
        global.removeEventListener('pointercancel', strayUp);
        global.removeEventListener('keydown', onKey);
        global.removeEventListener('keyup', onKey);
        clearTimeout(queryTimer);
        clearTimeout(toastTimer);

        stopInertia();
        cancelTempErase();
        cancelAnimationFrame(anchorAnim);
        for (const b of slotted) b.remove();
        for (const c of [dry, wet, aboveNotes, notes.canvas]) c.width = c.height = 0;
        root.innerHTML = '';
        root.classList.remove('mkc', 'mkc-is-readonly', 'mkc-dark-paper', 'mkc-gesturing');
      },
    };
  }

  NS.mountCanvasEditor = mountCanvasEditor;
})(typeof window !== 'undefined' ? window : globalThis);
