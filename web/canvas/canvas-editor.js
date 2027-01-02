// 无限画布编辑器（普通脚本，挂在 window.MemoKeepCanvas.mountCanvasEditor）。
//
// 分工：主线程采集输入并用 WASM 画湿墨，长笔整笔预览、提交、回放和擦除交给笔迹 Worker（ink-client.js）；
// 数据经 store 读写（内存版 memory-store.js，之后换成 Tauri / iPad 的实现，接口相同）。
//
// - 干墨层：按视口向 store 取元素，Worker 算好轮廓后缓存为 Path2D，平移缩放只重画缓存。
// - 湿墨层：首次移动立即绘制，后续按帧合并。长笔复用 Worker 返回的前缀并补画笔尖，抬笔后轮廓就绪即交给干墨。
// - 所有修改（提交、擦除、撤销）排成一条队列依次执行，不会交错。
// - 笔画不可变：橡皮擦删除原笔、新增剩下的几段；撤销删除时用新 ID 复制原笔画（已删除的 ID 有墓碑，不能复活）。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});
  const { TOOL, polygonPath } = NS;
  const viewports = new WeakMap();
  NS.canvasViewport = root => viewports.get(root) || null;


  const hasPressure = e => e.pointerType === 'pen' && Number.isFinite(e.pressure) && e.pressure > 0;
  function samplePoint(e, start, w, fallback = 0.5) {
    const pen = e.pointerType === 'pen';
    const pressure = hasPressure(e) ? Math.min(1, e.pressure) : fallback;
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
  // 两段走向相差不超过 60°，原地停笔、折返均不再向前补点。
  function sameHeading(ax, ay, bx, by) {
    const dot = ax * bx + ay * by;
    return dot > 0 && 4 * dot * dot >= (ax * ax + ay * ay) * (bx * bx + by * by);
  }
  // 同一批合并和预测点共用一次布局读取。预测点永远不进入草稿或提交。
  NS.appendInkSamples = function appendInkSamples(s, e, localPoint, toWorld) {
    if (s.stoppedAtImage) return;
    const raw = s.raw, before = raw.length;
    const world = p => toWorld({ x: localPoint.x + (p.clientX - e.clientX), y: localPoint.y + (p.clientY - e.clientY) });
    const up = e.type === 'pointerup';
    const batch = up ? [] : e.getCoalescedEvents?.() || [];
    for (const p of batch.length ? batch : [e]) {
      const w = world(p);
      if (s.style?.horizontal && !s.guide) w.y = raw[1];
      if (!Number.isFinite(w.x) || !Number.isFinite(w.y)) continue;
      if (up && w.x === raw.at(-6) && w.y === raw.at(-5)) {
        // 原地顿笔没有新坐标，保留停顿时间，避免把最后一次移动当成甩笔。
        if (s.style?.tool === TOOL.ART_PEN && p.timeStamp - s.start - raw.at(-1) >= 32) raw[raw.length - 1] = p.timeStamp - s.start;
        continue;
      }
      // 抬笔报告的零压力不应把细尾突然加粗到中压。
      const pt = samplePoint(p, s.start, w, raw.at(-4));
      // 直线模式始终以落笔位置为起点，沿尺时仍采用尺边投影。
      if (s.style?.straight) {
        raw.length = 6;
        s.shown = 0;
        s.path = s.polygon = null;
      }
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
      // 首点缺压时已按中压显墨。只允许起笔附近的首次真实轻压修正这些占位值。
      if (s.waitingPressure) {
        if (up || raw.length > 4 * 6 || pt[5] > 16 || Math.hypot(w.x - raw[0], w.y - raw[1]) * s.style.zoom > 3) {
          s.waitingPressure = false;
        } else if (hasPressure(p)) {
          if (pt[2] < .5) for (let i = 2; i < raw.length; i += 6) raw[i] = pt[2];
          s.waitingPressure = false;
        }
      }
      pt[5] = Math.max(raw.at(-1), pt[5]);
      raw.push(...pt);
    }
    s.predicted = [];
    if (up || s.style?.straight || s.style?.pattern || raw.length === before || (e.pointerType === 'pen' && e.pressure === 0)) return;
    const predictions = e.getPredictedEvents?.();
    if (!predictions?.length) return;
    // 只看末三次真实采样，停顿、明显提笔或速度骤降至三分之一时撤掉预测。
    const c = raw.length - 6, b = c - 6, a = b - 6;
    const dx = raw[c] - raw[b], dy = raw[c + 1] - raw[b + 1], dt = raw[c + 5] - raw[b + 5];
    if (dt <= 0 || dt >= 32 || raw[b + 2] - raw[c + 2] >= .2) return;
    if (a >= 0) {
      const ax = raw[b] - raw[a], ay = raw[b + 1] - raw[a + 1], elapsed = raw[b + 5] - raw[a + 5];
      if (!sameHeading(ax, ay, dx, dy) || 3 * Math.hypot(dx, dy) * elapsed < Math.hypot(ax, ay) * dt) return;
    }
    const last = s.start + raw[c + 5], deadline = Math.min(last, e.timeStamp) + 12;
    let x = raw[c], y = raw[c + 1], time = Math.max(last, e.timeStamp);
    for (const p of predictions) {
      if (!(p.timeStamp > time && p.timeStamp <= deadline && Math.hypot(p.clientX - e.clientX, p.clientY - e.clientY) <= 6)) break;
      const next = world(p);
      if (!sameHeading(dx, dy, next.x - x, next.y - y)) break;
      if (s.predicted.length && !sameHeading(x - raw[c], y - raw[c + 1], next.x - x, next.y - y)) break;
      if (s.images?.length && imageLimit(s.images, x, y, next) <= 1) break;
      s.predicted.push(s.style?.tool === TOOL.ART_PEN ? { ...next, t: p.timeStamp - s.start } : next);
      if (s.predicted.length === 2) break;
      x = next.x; y = next.y; time = p.timeStamp;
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
      <div class="mkc-paper-input"><canvas class="mkc-wet"></canvas></div>
      <svg class="mkc-laser" aria-hidden="true" hidden><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"/><circle fill="currentColor"/></svg>
      <div class="mkc-notes"><div class="mkc-words-world"></div><div class="mkc-notes-world"></div><canvas class="mkc-notes-ink"></canvas></div>
      <canvas class="mkc-above-notes" width="0" height="0" aria-hidden="true"></canvas>
      <div class="mkc-imgedit"><div class="mkc-imgsel"><i data-h="nw"></i><i data-h="ne"></i><i data-h="sw"></i><i data-h="se"></i></div></div>
      <div class="mkc-imgbar mkc-glass"></div>
      <input type="file" accept="image/*" class="mkc-image-input" hidden>
      ${NS.toolbarMarkup()}
      <div class="mkc-corner mkc-corner-right">
        <button class="mkc-round mkc-glass mkc-finger" data-act="finger">${NS.svg(NS.ICON.finger)}<span class="mk-tb-lbl">手写</span></button>
        <button type="button" class="mkc-round mkc-glass" data-act="layers" title="图层" aria-label="图层" aria-expanded="false"></button>
        <button type="button" class="mkc-round mkc-glass" data-act="outline" title="大纲" aria-label="大纲" aria-expanded="false">${NS.svg('<path d="M8 5h13M8 12h13M8 19h13M3 5h.2M3 12h.2M3 19h.2"/>')}<span class="mk-tb-lbl">大纲</span></button>
        <button class="mkc-round mkc-glass" data-act="undo" title="撤销" disabled>${NS.svg(NS.ICON.undo)}</button>
        <button class="mkc-round mkc-glass" data-act="redo" title="重做" disabled>${NS.svg(NS.ICON.redo)}</button>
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
    const outlineBtn = $('[data-act="outline"]');
    const slotted = [];
    if (options.slots?.history && options.slots?.finger) {
      const { history, finger, writing = finger } = options.slots;
      for (const [b, slot] of [[undoBtn, history], [redoBtn, history], [fingerBtn, finger], [layerBtn, finger], [outlineBtn, finger], [writingBtn, writing]]) {
        b.className = 'mk-canvas-icon' + (b === fingerBtn ? ' mkc-finger' : '');
        slot.appendChild(b);
        slotted.push(b);
      }
      root.classList.add('mkc-slotted');
    }
    outlineBtn.classList.add('mkc-outline-btn');
    const dry = $('.mkc-dry'), wet = $('.mkc-wet'), aboveNotes = $('.mkc-above-notes');
    const paperInput = $('.mkc-paper-input');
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
    let historyTask = null, pendingStrokes = 0;
    const layers = NS.createCanvasLayers(options.layout, currentLayout);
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
    let screenshotTool = null, capturing = false;
    function leaveScreenshot() {
      if (screenshotTool) tools.selectTool(screenshotTool);
    }
    const shared = {
      root, store, ink, cache, layers, canvasId, readJson, writeJson, sessions, writingBtn, idle, newId: uuidv7, PAN_SLOP,
      recognizeHandwriting: store.recognizeHandwriting, recognizeInk: store.recognizeInk,
      chineseInk: !!store.inkModel?.chinese, inkContext: !!store.inkModel?.context,
      get paper() { return paper; },
      onHandwritingChange: () => edits.changeHandwriting(),
      restoreWord: entry => edits.restoreWord(entry),
      wordBounds: entry => notes.wordBounds(entry),
      selectWord: id => notes.select(id),
      correctWord: (entry, text) => edits.correctWord(entry, text),
      mergeWordHistory(strokes) {
        // 覆盖手势的原笔已先保存。合并其独立落笔记录，撤销时只还原被覆盖的字。
        const ids = new Set(strokes.map(s => s.elementId));
        for (let i = history.length - 1; i >= 0; i--) {
          const step = history[i];
          if (!step.removed?.length && step.added?.length && step.added.every(e => ids.has(e.elementId))) history.splice(i, 1);
        }
      },
      editingMindMap: entry => shared.mindMap?.editing(entry),
      renderMindMap: () => shared.mindMap?.render(),
      isMindAnnotationHidden: entry => shared.mindMap?.hidden(entry),
      get historyTask() { return historyTask; },
      get overview() { return overview; }, get disposed() { return disposed; },
      get view() { return view; }, get width() { return width; }, get height() { return height; }, get dpr() { return dpr; },
      get readOnly() { return readOnly; }, get visible() { return visible; }, get active() { return active; },
      get inkBusy() { return !!active || gesture.active || committing.length > 0 || erasing.size > 0 || edits.dragging; },
      get tool() { return tools.tool; }, get eraser() { return tools.eraser; },
      get slotted() { return slotted.length > 0; }, topLeftInset: options.topLeftInset,
      local: e => local(e), toWorld: p => toWorld(p), viewRect: () => viewRect(),
      canCover: bounds => pages.canCover(bounds),
      nextVersion: previous => nextVersion(previous), nextZ: () => nextZ(),
      enqueue: task => enqueue(task), write: ops => write(ops), record: entry => record(entry),
      addEntries: entries => addEntries(entries), removeIds: ids => removeIds(ids), putEntry: (next, opts) => putEntry(next, opts),
      drawDry: () => drawDry(), toast: text => toast(text), closePops: () => tools.closePops(),
      screenshot: options.onRegionScreenshot || (() => screenshot(true)),
      get screenshotOnly() { return !!screenshotTool; }, leaveScreenshot,
      get selectionMove() { return edits.moving; },
      drawDryArea: (from, to) => drawDryArea(from, to),
      drawImageMove(from, to) {
        if (coverEntries([{ element: { bounds: to } }])) drawDry();
        else drawDryArea(from, to);
      },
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
        screenshotTool = null;
        stopLaser();
        root.classList.toggle('mkc-pointing', tools.tool === 'laser');
        root.classList.toggle('mkc-card-lasso', tools.tool === 'lasso');
        shared.cards?.toolChanged();
        shared.mindMap?.toolChanged();
        shared.tapes?.toolChanged();
        shared.ruler?.toolChanged();
        shared.outline?.position();
        edits.reset(); hover = null; drawWet();
      },
      zoomWriting(z) {
        if (active || pan || pinch || shared.tapes?.busy || shared.ruler?.busy) return false;
        if (viewAnim || wheelEnd) endGesture();
        zoomAt(width / 2, height / 2, z);
        return true;
      },
      onClearPage: clearCurrentPage,
    };
    const tools = NS.mountToolbar(shared), notes = NS.mountNotes(shared), images = NS.mountImageEditor(shared);

    const edits = NS.mountEditTools(shared, tools, notes, toEntries);
    const layerPanel = NS.mountLayerPanel(shared, layerBtn, changeLayer);
    const persistence = NS.createCanvasPersistence({
      store, canvasId, stats, onError, report: () => report(),
      active: () => active, readOnly: () => readOnly, flushNotes: () => notes.flush(),
      onBlocked() { if (viewAnim) endGesture(); cancelTempErase(); },
      layout: currentLayout,
      onLayout(saved) {
        options.onLayout?.(saved);
        if (!migrateLegacy) return;
        migrateLegacy = false;
        try { global.localStorage?.removeItem(LEGACY_PAGES_KEY); global.localStorage?.removeItem(LEGACY_ANCHORS_KEY); } catch { /* 下次再清理 */ }
      },
    });
    const { enqueue, write, notify, saveLayout } = persistence;
    const report = () => onStats({ ...stats, strokes: visible.length, zoom: view.z, saving: persistence.saving });
    // 重开或从卡片跳到屏外元素时也要推进版本时钟。相同版本会被存储当作重复写入。
    function observeVersion(version) {
      const counter = Number(version?.split('@')[0]);
      if (Number.isSafeInteger(counter)) clock = Math.max(clock, counter);
    }
    function nextVersion(previous) {
      if (previous) observeVersion(previous);
      return `${++clock}@${deviceId}`;
    }
    const nextZ = annotation => layers.stamp(`${Date.now().toString(36).padStart(9, '0')}${(++clock).toString(36).padStart(4, '0')}`, annotation);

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
      shared.ruler?.resize();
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
    function currentLayout() {
      return { ...layoutExtra, pages: pages.toPages(), anchors: anchors.map(a => ({ ...a })) };
    }
    function canUpdateLayout(changes) {
      if (readOnly || disposed || applyingExternal || deletingLayer || active) return false;
      const current = currentLayout();
      if (NS.canExtendLayout(current, { ...current, ...changes })) return true;
      toast('画布布局已达容量上限，请减少胶带或缩短大纲标题');
      return false;
    }
    function updateNavigation(navigation) {
      if (!canUpdateLayout({ navigation })) return false;
      layoutExtra.navigation = navigation;
      mutationRevision++;
      saveLayout();
      return true;
    }

    function showLayerBlock() {
      const layer = layers.list.find(item => item.id === layers.active);
      toast(`「${layer.name}」${layer.visible ? '已锁定，请先解锁' : '已隐藏，请先显示'}`);
    }
    function refreshLayers(previous = null) {
      syncHistoryButtons();
      shared.mindMap?.reset();
      tools.closePops();
      images.exit();
      edits.reset();
      if (previous === null) visible = [...cache.values()].filter(e => layers.isVisible(e.element)).sort(orderEntries);
      layerPanel.render({ previous });
      // 单纯切换书写层不改变笔迹和图片顺序。便签与脑图可能在干墨与编辑浮层之间切换。
      if (previous === null || tools.tool === 'mindmap' || overview.hasNotes || visible.some(e => e.note)) {
        overview.relayout();
        drawDry();
      }
      drawWet();
    }
    // 回到原题时临时按制卡时的显隐绘制。正本布局不变，进入图层面板或退出自测先恢复。
    let previewingLayers = false;
    function previewCardLayers(ids) {
      const wanted = Array.isArray(ids) && ids.length ? new Set(ids) : null;
      if (!wanted && !previewingLayers) return;
      const previous = layers.list;
      if (previewingLayers) layers.replace(layoutExtra);
      previewingLayers = false;
      const list = layers.list;
      if (wanted && list.some(l => wanted.has(l.id)) && list.some(l => wanted.has(l.id) !== l.visible)) {
        layers.replace({ ...layers.layoutFields, layers: list.map(l => ({ ...l, visible: wanted.has(l.id) })) });
        previewingLayers = true;
      }
      if (previous !== layers.list) refreshLayers();
    }
    function toggleLayerPanel() {
      previewCardLayers();
      layerPanel.toggle();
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
      shared.mindMap?.finishText();
      // 不在一笔写入、圈选变换或图片导入的途中改变归属。
      if (shared.inkBusy || sessions.active || pan || pinch || images.importing || persistence.busy || applyingExternal) {
        toast('请等当前操作完成再调整图层');
        return false;
      }
      if (viewAnim || wheelEnd) endGesture();
      previewCardLayers();
      if (action === 'delete') return deleteLayer(args[0]);
      if (action === 'select' && shared.tapes?.enabled) shared.tapes.switchMode('write');
      const previous = layers.active;
      if (!layers[action](...args)) return false;
      if (previous !== layers.active) writeJson(layerKey, layers.active);
      if (previous !== layers.active || !layers.writable) edits.natural.cancelPending();
      mutationRevision++;
      if (action !== 'select') {
        Object.assign(layoutExtra, layers.layoutFields);
        saveLayout();
      }
      if (action === 'rename') layerPanel.render({ renamed: true });
      else refreshLayers(action === 'select' ? previous : null);
      return true;
    }

    const pageRect = pages.rect, pageAt = pages.at;
    function coverEntries(entries) {
      let added = false;
      for (const entry of entries) added = pages.cover(entry?.element?.bounds) || added;
      if (added) { saveLayout(); overview.relayout(); }
      return added;
    }
    const pageAddsEl = $('.mkc-page-adds');
    const pageGhostEl = $('.mkc-page-ghost');
    function placePageAdds() {
      shared.outline.syncView();
      shared.tapes?.syncView();
      shared.ruler?.syncScale();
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
      const next = pages.toPages();
      next.push([slot.c, slot.r]);
      if (!canUpdateLayout({ pages: next }) || !pages.add(slot.c, slot.r)) return false;
      mutationRevision++;
      saveLayout();
      overview.relayout();
      if (pageGhostEl) pageGhostEl.style.display = 'none';
      toast(`已在${slot.dir}边加一页（共 ${pages.size} 页）`);
      drawDry();
      return true;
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
        observeVersion(element.version);
        const cached = lookup?.(element);
        if (cached) return cached;
        if (element.kind === 'stroke') { positions.push(i); payloads.push(element.payload); return null; }
        if (element.kind === 'mindmap') {
          const map = NS.mindMapModel?.read(element);
          return map ? { element, map } : null;
        }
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
    // 上层已有内容时，新笔通常落在列表中间。查找插入位置，保留原有的图层、批注和 z 顺序。
    function inkSlot(entry) {
      let lo = 0, hi = visible.length;
      if (!hi || orderEntries(visible[hi - 1], entry) < 0) return hi;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (orderEntries(visible[mid], entry) < 0) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    }
    function canAppendInk(entries) {
      const first = entries[0];
      const start = visible.at(-1) === first ? visible.length - 1 : inkSlot(first);
      if (!entries.every((entry, i) => visible[start + i] === entry)) return false;
      // 已绘制的更高层只有在与新笔相交时才需要按原顺序重放。当前层便签由 DOM 独立绘制。
      const margin = 2 / view.z;
      for (let i = start + entries.length; i < visible.length; i++) {
        const upper = visible[i];
        if (upper.note && !upper.note.handwriting && layers.canEdit(upper.element)) continue;
        if (!upper.path && !upper.image && !upper.note?.handwriting) return false;
        const b = upper.note?.handwriting ? notes.wordBounds(upper) : upper.image ? images.boundsOf(upper) : upper.element.bounds;
        for (const { element: { bounds: a } } of entries) {
          if (a.maxX + margin >= b.minX && a.minX - margin <= b.maxX &&
              a.maxY + margin >= b.minY && a.minY - margin <= b.maxY) return false;
        }
      }
      return true;
    }
    function cacheEntries(entries) {
      for (const entry of entries) cache.set(entry.element.elementId, entry);
      layerPanel.refreshPreviews(entries);
      entries = entries.filter(e => layers.isVisible(e.element));
      if (entries.length === 1 && entries[0].path) visible.splice(inkSlot(entries[0]), 0, entries[0]);
      else if (entries.length) visible = visible.concat(entries).sort(orderEntries);
    }
    function addEntries(entries) {
      mutationRevision++;
      const expanded = coverEntries(entries);
      cacheEntries(entries);
      overview.put(entries);
      return expanded;
    }
    function removeIds(ids) {
      mutationRevision++;
      const set = new Set(ids);
      layerPanel.refreshPreviews(set);
      for (const id of set) { notes.forget(id); cache.delete(id); }
      visible = visible.filter(e => !set.has(e.element.elementId));
      overview.remove(set);
    }
    // 换掉一个已加载的元素（移动、改样式等）；layout 时顺带扩页、更新整板缩略图。
    function putEntry(next, { layout = false } = {}) {
      mutationRevision++;
      const id = next.element.elementId;
      const old = cache.get(id);
      if (layout) coverEntries([next]);
      cache.set(id, next);
      visible = visible.map(e => e.element.elementId === id ? next : e);
      if (!old || byLayer(old.element, next.element)) visible.sort(orderEntries);
      layerPanel.refreshPreviews([old, next]);
      if (layout || next.note) overview.put([next]);
    }
    let overviewStarted = false, retriedInitialRead = false;
    function scheduleQuery(delay = 60) {
      clearTimeout(queryTimer);
      queryTimer = setTimeout(loadViewport, delay);
    }
    // 存储和手势预取使用相同的半屏余量。
    function padded(r) {
      const x = (r.maxX - r.minX) / 2, y = (r.maxY - r.minY) / 2;
      return { minX: r.minX - x, minY: r.minY - y, maxX: r.maxX + x, maxY: r.maxY + y };
    }
    let locateId = null;
    async function loadViewport() {
      // 预览已就绪时，手势结束会按最终位置重新预取。上次松手的查询不抢本次拖动。
      if (disposed || !width || !height || (gesture.active && overview.ready)) return;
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
      try {
        if (overview.covers(r)) entries = overview.entriesIn(want);
        else {
          const elements = await store.queryViewport(canvasId, want);
          if (stale()) return;
          entries = [];
          const lookup = e => cachedEntry(e) || overview.get(e.elementId, e.version);
          // 限制单次 Worker 消息及主线程 Path2D 构造量，视口变化后不再排队解码旧区域。
          for (let i = 0; i < elements.length; i += 256) {
            entries.push(...await toEntries(elements.slice(i, i + 256), lookup));
            if (stale()) return;
          }
        }
      } catch (error) {
        if (stale()) return;
        global.MemoKeepDiagnostics?.record('canvas', error);
        // 重试仍走视口的版本检查和本地写入合并，不能用迟到的整板快照覆盖新笔。
        if (!overviewStarted && !retriedInitialRead) {
          retriedInitialRead = true;
          scheduleQuery();
        } else notify(error);
        return;
      }
      // 还没写进存储的改动（等待重试）以本地为准：新增的继续显示，删除的不要从查询结果里拿回来。
      const pendingAdd = new Set(notes.pendingIds()), pendingDel = new Set();
      // 触控板滚过预取边界时，存储里仍是图片原位置，保留拖动中的条目到松手或取消。
      if (images.draggingId) pendingAdd.add(images.draggingId);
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
        // 与干墨绘制采用相同的屏幕边界。编辑中的脑图还影响批注分层，保留完整刷新。
        const margin = 2 / view.z, rect = viewRect();
        const changed = filter => {
          const before = visible.filter(filter), after = next.filter(filter);
          return before.length !== after.length || before.some((e, i) => e !== after[i]);
        };
        const repaint = changed(entry => {
          const b = entry.element.bounds;
          return !b || (entry.map && shared.editingMindMap(entry)) ||
            (b.maxX >= rect.minX - margin && b.minX <= rect.maxX + margin &&
              b.maxY >= rect.minY - margin && b.minY <= rect.maxY + margin);
        });
        const notesChanged = !repaint && changed(e => e.note && layers.canEdit(e.element));
        visible = next;
        if (gesture.active && (repaint || notesChanged)) refreshGesture();
        if (repaint) drawDry();
        else {
          // 预取移除屏外便签、图片时只同步浮层，避免再次清屏。
          if (!gesture.active && notesChanged) notes.render();
          if (!gesture.active && images.selected) images.renderSel();
          report();
        }
      }
      if (!overviewStarted) {
        overviewStarted = true;
        overview.load({ bounds: want, entries: loadedEntries, deleted: pendingDel });
      }
      if (locateId) {
        const note = notes.noteElement(locateId);
        note?.animate?.([{ outline: '3px solid #2875ff' }, { outline: '3px solid transparent' }], 2200);
        locateId = null;
      }
    }

    // ---------- 湿墨层 ----------
    let active = null;      // 正在写的一笔
    const committing = [];  // 已抬笔、等待轮廓就绪的笔画
    let hover = null;       // 橡皮擦光标（屏幕坐标）
    const erasing = new Set(); // 擦除中、还有轨迹没落到干墨层的手势
    const { hitAnchor, drawWet, drawDry, drawDryArea, flushDry, drawDryIncremental, paintDry, moveWet, moveTip, previewReady, disposeWet } = NS.createCanvasRenderer(shared, {
      dctx, wctx, dry, wet, aboveNotes, pages, images, notes, tools, committing, erasing, report, placePageAdds, requestPreview, ink,
      get paper() { return paper; }, get hover() { return hover; }, get gesture() { return gesture; },
      get overview() { return overview; },
      get zoomText() { return zoomText; }, get anchors() { return anchorDrag.display(anchors); },
      get anchorStyle() { return anchorStyle; }, get activeAnchorId() { return activeAnchorId; },
    });
    function clearActiveStroke() {
      active?.previewStream?.close();
      active = null;
    }
    function requestPreview() {
      const s = active;
      if (!s || s.eraser || s.inflight || s.raw.length <= 6 || s.shown * 6 === s.raw.length) return;
      s.inflight = true;
      const count = s.raw.length / 6, t0 = performance.now(), revision = s.lastMove;
      // 常规长笔真实点只追加。直线会改写端点，流线和图案沿用原预览路径。
      if (count > NS.LIVE_INK_LIMIT && ink.createPreviewStream && !s.style.straight && !s.style.streamline && !s.style.pattern) {
        s.previewStream ??= ink.createPreviewStream(s.style, s.gain, s.stabilization, s.tolerance);
      }
      const preview = s.previewStream ? s.previewStream.append(s.raw)
        : ink.preview(s.style, Float64Array.from(s.raw), s.gain, s.stabilization, s.tolerance);
      preview.then(polygon => {
        s.inflight = false;
        stats.previewMs = performance.now() - t0;
        if (s !== active || count <= s.shown || revision !== s.lastMove) return;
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
    function rulerGuide(origin) {
      const edge = shared.ruler?.guide(origin);
      if (!edge) return null;
      // 命中测试使用实际落笔位置，吸附后也必须从可写纸面起步。后续跨页仍按普通笔迹处理。
      const start = edge(origin), world = toWorld(start);
      if (!pageAt(world.x, world.y) || images.entryAt(start)) return null;
      return p => toWorld(edge(p));
    }
    function beginStroke(e, noteId = null) {
      edits.natural.interrupt();
      cancelTempErase();
      const pen = e.pointerType === 'pen';
      const input = { tilt: pen && Number.isFinite(e.altitudeAngle), azimuth: pen && Number.isFinite(e.azimuthAngle) };
      const config = tools.strokeStyle(input);
      const origin = local(e);
      config.style.zoom = view.z;
      const mind = shared.mindMap?.strokeTarget();
      // 仅在落笔时选择尺边。合并点、预测点和抬笔点都用同一个投影，普通书写不增加逐点命中检测。
      const guide = noteId || mind ? null : rulerGuide(origin);
      active = { id: e.pointerId, noteId, mind, guide, images: noteId || mind ? null : images.visibleImages(), start: e.timeStamp, tolerance: 0.5 / view.z,
        waitingPressure: pen && config.style.penInput?.pressure && !hasPressure(e),
        raw: samplePoint(e, e.timeStamp, (guide || toWorld)(origin)), shown: 0, path: null, predicted: [], ...config };
      pageAddsEl?.classList.add('writing');
      if (mind) { wet.classList.add('mkc-wet-top'); drawWet(true); return; }
      if (guide || config.style.underline) { drawWet(true); return; }
      // 选中笔时，空白处原地长按（380ms 且移动 ≤ 8px）临时切为橡皮擦，抬笔自动恢复为笔（画布与便利贴内均生效）。
      const pid = e.pointerId;
      const evSnapshot = { pointerId: pid, pointerType: e.pointerType, pressure: e.pressure, clientX: e.clientX, clientY: e.clientY };
      tempEraseOrigin = origin;
      tempEraseTimer = setTimeout(() => {
        tempEraseTimer = 0;
        if (!active || active.eraser || active.id !== pid || images.holding || applyingExternal) return;
        const targetNoteId = active.noteId || null;
        clearActiveStroke();
        beginErase(evSnapshot, targetNoteId, true);
      }, 380);
      drawWet(true);
    }
    function extendStroke(e, point) {
      if (active.stoppedAtImage) return;
      stats.coalesced = typeof e.getCoalescedEvents === 'function';
      stats.predicted = typeof e.getPredictedEvents === 'function';
      if (active.style.straight) active.lastMove = (active.lastMove || 0) + 1;
      NS.appendInkSamples(active, e, point, active.guide || toWorld);
      moveTip();
    }
    function endStroke(e) {
      const liftedAt = performance.now();
      const s = active;
      if (e) NS.appendInkSamples(s, e, local(e), s.guide || toWorld);
      clearActiveStroke();
      pageAddsEl?.classList.remove('writing');
      s.predicted = [];
      s.finishTip = s.style.tool === TOOL.ART_PEN;
      committing.push(s);
      drawWet(true);
      // 图形和字迹都是 stroke。进入书写流程后，原地点笔、短笔也要直接保存。
      const t0 = performance.now();
      const freehand = !s.style.underline && !s.style.pattern && !s.mind && !s.noteId && !s.guide && s.style.tool !== TOOL.HIGHLIGHTER;
      const word = freehand && tools.natural?.auto && edits.natural.convert ? notes.rewriteTarget(s.raw) : null;
      const autoShapePath = freehand && !word && tools.natural?.autoShape
        ? NS.recognizeAutoShape?.(s.raw, 1 / view.z)
        : null;
      const input = {
        elementId: uuidv7(), z: nextZ(s.mind === 'annotation'), version: nextVersion(), style: s.style,
        raw: s.raw, gain: s.gain, stabilization: s.stabilization, tolerance: s.tolerance,
        ...(s.noteId ? { noteId: s.noteId, noteBounds: cache.get(s.noteId)?.element.bounds } : {}),
      };
      const saved = persistence.enqueueStroke(input, async () => {
        const elements = await NS.strokeElements(ink, input);
        if (!elements.length) await store.clearStroke?.(input.elementId);
        const addedEntries = await toEntries(elements);
        if (addedEntries.length !== elements.length) throw new Error('无法读取笔迹轮廓，草稿已保留');
        if (s.noteId && !cache.get(s.noteId)?.note) throw new Error('便利贴暂不可用，手写草稿已保留');
        return { elements, addedEntries };
      }, async ({ elements, addedEntries }) => {
        // 缓存、干墨和湿墨在同一轮交接。等待写入期间即使缩放触发全量绘制，
        // 回执也不会再把已显示的半透明笔迹叠画一次。
        if (s.noteId) notes.addInk(input, addedEntries);
        else if (addedEntries.length) {
          const expanded = addEntries(addedEntries);
          if (expanded) drawDry();
          else if (canAppendInk(addedEntries)) drawDryIncremental(addedEntries);
          else for (const entry of addedEntries) drawDryArea(entry.element.bounds);
        }
        committing.splice(committing.indexOf(s), 1);
        drawWet(true);
        if (s.noteId || !elements.length) return;
        await write(elements.map(element => ({ op: 'add', element })));
        const step = { added: elements, removed: [] };
        record(step);
        if (s.mind) s.mind.elements?.push(...elements);
        else if (autoShapePath) edits.scheduleShapeSnap(elements, [autoShapePath], s.style);
        else if (freehand) edits.natural.add(step, s.raw, s.start, liftedAt, word);
        stats.commitMs = performance.now() - t0;
      });
      // 抬笔即可排队撤销，慢写入时也不必等首笔保存完。
      pendingStrokes++;
      syncHistoryButtons();
      saved.finally(() => {
        pendingStrokes--;
        syncHistoryButtons();
      });
    }

    // ---------- 橡皮擦 ----------
    function hitsRect(b, circles, r) {
      for (let i = 0; i < circles.length; i += 2) {
        const x = circles[i], y = circles[i + 1];
        const dx = Math.max(b.minX - x, 0, x - b.maxX), dy = Math.max(b.minY - y, 0, y - b.maxY);
        if (dx * dx + dy * dy <= r * r) return true;
      }
      return false;
    }
    // 三种橡皮共用逐字命中与分段。只在确定命中后给剩余片段分配新 ID。
    function cutWords(words, hit) {
      const removed = [], pieces = [];
      for (const entry of words) {
        if (!entry.note?.handwriting || cache.get(entry.element.elementId)?.element !== entry.element) continue;
        const kept = NS.eraseWord(entry, hit);
        if (!kept) continue;
        removed.push(entry.element);
        for (const piece of kept) {
          piece.element.elementId = uuidv7();
          piece.element.version = nextVersion();
          pieces.push(piece);
        }
      }
      return { removed, pieces };
    }
    // 调用方已经进入写队列。删除和撤销必须使用同一批元素。
    async function deleteStrokes(removed, tapes = null, pieces = []) {
      if (readOnly) return;
      if (!removed.length) {
        if (tapes) record({ added: [], removed, tapes });
        return;
      }
      const ids = removed.map(e => e.elementId);
      removeIds(ids);
      if (pieces.length) addEntries(pieces);
      drawDry();
      const added = pieces.map(p => p.element);
      await write(ids.map(elementId => ({ op: 'delete', elementId, version: nextVersion() }))
        .concat(added.map(element => ({ op: 'add', element }))));
      record({ added, removed, tapes });
    }
    function clearCurrentPage(annotationsOnly = false) {
      if (readOnly) return;
      if (!layers.writable) return showLayerBlock();
      const { wx, wy } = currentCenter();
      const page = pageAt(wx, wy);
      if (!page && !annotationsOnly) return toast('请将要清除的纸页移到屏幕中央');
      let area = pages.bounds();
      if (!annotationsOnly) {
        const { x, y, w, h } = pageRect(page);
        area = { minX: x, minY: y, maxX: x + w, maxY: y + h };
      }
      const hlOnly = !annotationsOnly && tools.eraser.hlOnly;
      enqueue(async () => {
        // visible 包含邻页预取，也可能缺少当前页的屏外部分。跨页整笔保留。
        const rows = await store.queryViewport(canvasId, area);
        const current = new Map(rows.map(e => [e.elementId, e]));
        for (const op of persistence.unsaved) {
          if (op.op === 'delete') current.delete(op.elementId);
          else if (op.element) current.set(op.element.elementId, op.element);
        }
        const targets = [...current.values()].filter(e => layers.canEdit(e) && contains(area, e.bounds) &&
          (!annotationsOnly || NS.isMindAnnotation(e)) &&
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
        if (!removed.length) return toast(annotationsOnly ? '当前图层没有批注' : '当前页面没有可清除的笔迹');
        await deleteStrokes(removed);
        toast(annotationsOnly ? '已清除当前图层批注，可撤销' : `已清除 ${removed.length} 条笔迹（跨页笔迹保留，可撤销）`);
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
    // 压力 0.5 对应所选尺寸，非压感输入保持原宽。按相同半径组批，复用现有 Worker 命中和切分。
    function eraseRadius(e, settings) {
      const k = settings.pressure && e.pointerType === 'pen' && e.pressure > 0
        ? 0.5 + Math.round(Math.min(e.pressure, 1) * 8) / 8 : 1;
      return settings.size * k / 2 / view.z;
    }
    function takeEraseBatch() {
      const r = this.radii[0];
      let n = 1;
      while (n < this.radii.length && this.radii[n] === r) n++;
      this.radii.splice(0, n);
      return { r, circles: this.circles.splice(0, n * 2) };
    }
    function hitTapes(g, circles, r) {
      if (!g.tapeHits) return;
      const layer = shared.tapes?.layer;
      if (!layer?.visible || layer.locked) return;
      for (const t of layer.items) {
        if (g.tapeHits.has(t)) continue;
        const { x, y, w, h } = t;
        if (g.lasso ? NS.intersectsSelection([x,y,x+w,y,x+w,y+h,x,y+h], g.lasso)
          : hitsRect(NS.tapeModel.bounds(t), circles, r)) g.tapeHits.add(t);
      }
    }
    function beginErase(e, noteId = null, tempEraser = false) {
      edits.natural.interrupt();
      tempEraseStickyUntil = 0;
      const p = toWorld(local(e));
      const settings = { ...tools.eraser }, r = eraseRadius(e, settings);
      active = { id: e.pointerId, noteId, eraser: true, tempEraser, settings, hlOnly: settings.hlOnly,
        last: p, circles: [], trail: [], radii: [], trailRadii: [], r, takeEraseBatch,
        tapeHits: !noteId && settings.eraseTape && !settings.hlOnly ? new Set() : null,
        added: new Map(), removed: new Map(), flushing: null };
      if (settings.mode === 'lasso') {
        active.lasso = [p];
        wet.classList.add('mkc-wet-top');
        hover = local(e);
        drawWet();
        return;
      }
      active.circles.push(p.x, p.y);
      active.trail.push(p.x, p.y);
      active.radii.push(r);
      active.trailRadii.push(r);
      hitTapes(active, active.circles, r);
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
        const from = active.circles.length;
        if (ce.type !== 'pointerup') active.r = eraseRadius(ce, active.settings);
        const step = Math.max(0.5, active.r / 2), n = Math.max(1, Math.ceil(Math.hypot(p.x - a.x, p.y - a.y) / step));
        for (let i = 1; i <= n; i++) {
          const x = a.x + (p.x - a.x) * i / n, y = a.y + (p.y - a.y) * i / n;
          active.circles.push(x, y); active.trail.push(x, y);
          active.radii.push(active.r); active.trailRadii.push(active.r);
        }
        if (active.tapeHits) hitTapes(active, active.circles.slice(from), active.r);
        active.last = p;
      }
      flushErase();
      drawWet();
    }
    // 每次把攒下的圆一次发给 Worker；上一批没回来时先攒着。
    function flushErase(g = active) {
      if (g?.noteId) { notes.flushErase(g); return; }
      if (!g?.eraser || g.flushing || !g.circles.length) return;
      const batch = g.takeEraseBatch(), r = batch.r, circles = Float64Array.from(batch.circles);
      const sent = circles.length;
      const settle = () => {
        g.trail.splice(0, sent); g.trailRadii.splice(0, sent / 2);
        if (!g.trail.length && g !== active) erasing.delete(g);
        drawWet();
      };
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let i = 0; i < circles.length; i += 2) {
        minX = Math.min(minX, circles[i]); maxX = Math.max(maxX, circles[i]);
        minY = Math.min(minY, circles[i + 1]); maxY = Math.max(maxY, circles[i + 1]);
      }
      const area = { minX: minX - r, minY: minY - r, maxX: maxX + r, maxY: maxY + r };
      const items = [], words = [];
      for (const en of visible) {
        if (!layers.canEdit(en.element)) continue;
        if (g.hlOnly && en.tool !== TOOL.HIGHLIGHTER) continue;
        const { element: e } = en;
        // 固定字号或自定义间距可能令文字超出原笔框，粗筛也要用显示范围。
        const b = en.note?.handwriting ? notes.wordBounds(en) : e.bounds;
        if (b.minX > area.maxX || b.maxX < area.minX || b.minY > area.maxY || b.maxY < area.minY) continue;
        if (e.kind === 'stroke') items.push({ id: e.elementId, bytes: e.payload });
        else if (en.note?.handwriting) words.push(en);
      }
      const forget = id => {
        const entry = cache.get(id);
        if (g.added.has(id)) g.added.delete(id); else if (entry) g.removed.set(id, entry.element);
      };
      if (words.length) {
        const { removed, pieces } = cutWords(words, b => hitsRect(b, circles, r));
        if (removed.length) {
          const ids = removed.map(e => e.elementId);
          ids.forEach(forget);
          removeIds(ids);
          if (pieces.length) {
            for (const { element } of pieces) g.added.set(element.elementId, element);
            addEntries(pieces);
          }
          drawDry();
        }
      }
      if (!items.length) { settle(); if (g.circles.length) queueMicrotask(() => flushErase(g)); return; }
      g.flushing = (async () => {
        if (g.settings.mode === 'stroke') {
          // 等 Worker 期间这些笔画可能已被撤销等操作删掉，只处理还在的。
          const ids = (await ink.hit(items, circles, r)).filter(id => cache.has(id));
          if (!ids.length) return;
          for (const id of ids) {
            drawDryArea(cache.get(id).element.bounds);
            forget(id);
          }
          removeIds(ids);
        } else {
          const changes = (await ink.erase(items, circles, r)).filter(c => cache.has(c.id));
          if (!changes.length) return;
          const fresh = [];
          for (const change of changes) {
            const z = cache.get(change.id)?.element.z || nextZ();
            for (const piece of change.pieces) fresh.push({ elementId: uuidv7(), kind: 'stroke', z, bounds: toBounds(piece.bounds), payload: piece.bytes, version: nextVersion() });
          }
          const pieces = await toEntries(fresh);
          if (pieces.length !== fresh.length) throw new Error('无法读取擦除后的笔迹轮廓');
          if (changes.some(c => !cache.has(c.id))) return;
          // 等所有分段解码成功再替换。修补整条原笔和新分段，避免留下端点或透明笔的重影。
          for (const { id } of changes) {
            drawDryArea(cache.get(id).element.bounds);
            forget(id);
          }
          removeIds(changes.map(c => c.id));
          for (const el of fresh) {
            g.added.set(el.elementId, el);
            drawDryArea(el.bounds);
          }
          if (addEntries(pieces)) drawDry();
        }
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
          hitTapes(g);
          const tapes = g.tapeHits?.size ? shared.tapes.eraseHits(g.tapeHits) : null;
          enqueue(async () => {
            const candidates = visible.filter(en => layers.canEdit(en.element) && (!g.hlOnly || en.tool === TOOL.HIGHLIGHTER));
            const hits = await NS.strokesInSelection(ink, candidates, g.lasso);
            const { removed, pieces } = cutWords(candidates, ({ minX: x, minY: y, maxX: u, maxY: v }) =>
              NS.intersectsSelection([x, y, u, y, u, v, x, v], g.lasso));
            await deleteStrokes(hits.filter(e => cache.get(e.elementId)?.element === e).concat(removed), tapes, pieces);
          });
        }
        if (tools.tool === 'eraser' && tools.eraser.autoDeselect) tools.restorePrevTool();
        return;
      }
      if (!g.trail.length) erasing.delete(g);
      const tapes = g.tapeHits?.size ? shared.tapes.eraseHits(g.tapeHits) : null;
      drawWet();
      if (tools.tool === 'eraser' && tools.eraser.autoDeselect) tools.restorePrevTool();
      enqueue(async () => {
        while (g.flushing || g.circles.length) { flushErase(g); await g.flushing; }
        if (!g.added.size && !g.removed.size && !tapes) return;
        const ops = [...g.removed.keys()].map(elementId => ({ op: 'delete', elementId, version: nextVersion() }))
          .concat([...g.added.values()].map(element => ({ op: 'add', element })));
        if (ops.length) await write(ops);
        record({ added: [...g.added.values()], removed: [...g.removed.values()], tapes });
      });
    }

    // ---------- 写入与撤销 ----------
    function historyIndex(stack) {
      let i = stack.length - 1;
      while (i >= 0 && stack[i].layerId !== layers.active) i--;
      return i;
    }
    function syncHistoryButtons() {
      const tapes = shared.tapes;
      const canApply = stack => {
        if (readOnly) return false;
        if (tapes?.enabled) return tapes.canApplyHistory(stack === redoStack);
        if (!layers.writable) return false;
        if (pendingStrokes) return stack === history;
        return historyIndex(stack) >= 0;
      };
      const undoDisabled = !canApply(history), redoDisabled = !canApply(redoStack);
      if (undoBtn.disabled !== undoDisabled) undoBtn.disabled = undoDisabled;
      if (redoBtn.disabled !== redoDisabled) redoBtn.disabled = redoDisabled;
    }
    function record(entry) {
      entry.layerId = layers.active;
      history.push(entry);
      if (history.length > 200) history.shift();
      // 含墨迹的脑图每次修改都有整份快照。按实际共享的字节数组限额，至少保留最近一次操作。
      if (entry.updated?.length || entry.added?.some(e => e.kind === 'mindmap')) {
        const payloads = new Set();
        let bytes = 0;
        const count = e => {
          if (e.kind !== 'mindmap' || payloads.has(e.payload)) return;
          payloads.add(e.payload);
          bytes += e.payload.byteLength;
        };
        for (let i = history.length - 1; i >= 0; i--) {
          const step = history[i];
          step.added?.forEach(count);
          step.removed?.forEach(count);
          for (const pair of step.updated || []) { count(pair.before); count(pair.after); }
          if (bytes > 32 * 1024 * 1024) {
            history.splice(0, Math.min(i + 1, history.length - 1));
            break;
          }
        }
      }
      for (let i = redoStack.length - 1; i >= 0; i--) {
        if (redoStack[i].layerId === entry.layerId) redoStack.splice(i, 1);
      }
      syncHistoryButtons();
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
      // 脑图修改可能同时更新两棵树和移除原笔画，整步一起反做。屏外元素也能用历史快照恢复。
      const updated = (entry.updated || []).map(({ before, after }) =>
        ({ before: after, after: { ...before, version: nextVersion() } }));
      const entries = await toEntries(copies);
      const changes = updated.length ? await toEntries(updated.map(pair => pair.after)) : [];
      if (entry.tapes && !shared.tapes.changeErased(entry.tapes, !entry.restoreDone)) {
        toast('胶带层已隐藏、锁定或内容有变化，暂时无法撤销或重做');
        return null;
      }
      shared.mindMap?.restoreIds(restored);
      for (const step of [...history, ...redoStack]) {
        if (step === entry || !step.added) continue;
        step.added = step.added.map(e => restored.get(e.elementId) || e);
        for (const pair of step.updated || []) {
          const copy = restored.get(pair.before.elementId);
          if (!copy) continue;
          pair.before = { ...pair.before, elementId: copy.elementId };
          pair.after = { ...pair.after, elementId: copy.elementId };
        }
      }
      const current = entry.added.map(e => cache.get(e.elementId)?.element || e);
      removeIds(entry.added.map(e => e.elementId));
      addEntries(entries);
      for (const change of changes) {
        if (cache.has(change.element.elementId)) putEntry(change, { layout: true });
        else addEntries([change]);
      }
      drawDry();
      await write([
        ...entry.added.map(e => ({ op: 'delete', elementId: e.elementId, version: nextVersion() })),
        ...copies.map(element => ({ op: 'add', element })),
        ...updated.map(({ after }) => ({ op: 'update', element: after })),
      ]);
      return { added: copies, removed: current, updated,
        ...(entry.tapes ? { tapes: entry.tapes, restoreDone: !entry.restoreDone } : {}) };
    }
    // 撤销与重做只作用于当前可写层，不穿透到锁定的底图或隐藏的答案。
    function applyHistory(from, to) {
      if (readOnly || shared.tapes?.applyHistory(from === redoStack)) return;
      if (!layers.writable) return showLayerBlock();
      shared.mindMap?.finishText();
      const task = enqueue(async () => {
        const i = historyIndex(from);
        if (i < 0) return;
        const inverse = await invert(from[i]);
        if (!inverse) return;
        to.push({ ...inverse, layerId: layers.active });
        from.splice(i, 1);
        syncHistoryButtons();
      });
      historyTask = task;
      return task.finally(() => { if (historyTask === task) historyTask = null; });
    }
    const undo = () => applyHistory(history, redoStack);
    const redo = () => applyHistory(redoStack, history);

    // ---------- 整板缩略图与手势画面（canvas-overview.js、canvas-viewport.js） ----------
    const zoomText = $('.mkc-zoom-text');
    const overview = NS.createOverview({
      canvas: $('.mkc-ovl'), guides: $('.mkc-paper-preview'), store, canvasId, pages, layers, ink, paper: () => paper, dpr: () => dpr,
      editingMindMap: shared.editingMindMap, isMindAnnotationHidden: shared.isMindAnnotationHidden,
      render: elements => toEntries(elements, cachedEntry),
      busy: () => !!active || committing.length > 0 || erasing.size > 0,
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
      renderDry(k) { fillViewportFromOverview(); paintDry(k); },
      onRebase: () => scheduleQuery(),
    });
    // 跳转或手势结束时先补齐目标区域，不能等下一次异步查询，否则新区域会闪空。
    function fillViewportFromOverview() {
      const rect = viewRect();
      if (contains(loaded, rect)) return;
      const missing = overview.entriesIn(rect, cache);
      if (missing.length) {
        cacheEntries(missing);
        loaded = null; // 临时补齐的条目在下次读视口时重新核对，折返也不永久留在缓存中。
      }
    }
    // 惯性和定位动画共用一条视口动画，新的手势可以从当前显示的位置接管。
    let gestureRaf = null, wheelEnd = 0, noteRegion = null, viewAnim = 0, waitingLift = null;
    function stopViewAnimation() {
      waitingLift = null;
      if (!viewAnim) return;
      cancelAnimationFrame(viewAnim);
      viewAnim = 0;
    }
    function refreshGesture() {
      if (!gesture.active) return;
      noteRegion = null;
      if (!viewAnim) gestureFrame();
    }
    function beginGesture() {
      stopViewAnimation();
      if (gesture.active) return;
      // 视口查询可能淘汰当前节点，必须在改坐标和替换缓存之前提交输入框。
      shared.mindMap?.finishText();
      edits.reset();
      gesture.begin();
      pageAddsEl?.classList.add('writing');
      root.classList.add('mkc-gesturing'); // 跟着元素的浮层（图片操作栏）手势中先藏起来，松手后按新位置摆
    }
    function gestureFrame() {
      // 同一帧只向合成层提交最后一组坐标。
      if (gestureRaf === null) gestureRaf = requestAnimationFrame(paintGesture);
    }
    function firstPanFrame(start) {
      // 分屏切回时动画帧可能还没恢复。首批位移在当前任务结束时提交，切换手势则丢弃。
      queueMicrotask(() => {
        if ((pan !== start && pinch !== start) || !gesture.active) return;
        cancelGestureFrame();
        paintGesture();
      });
    }
    function cancelGestureFrame() {
      if (gestureRaf !== null) cancelAnimationFrame(gestureRaf);
      gestureRaf = null;
    }
    function paintGesture(now) {
      gestureRaf = null;
      if (pinch) updatePinch(false);
      const moving = pinch || pan;
      if (moving?.start && NS.advancePanStart(view, moving, now)) gestureFrame();
      gesture.frame();
      moveWet();
      shared.outline.syncView();
      shared.mindMap?.moveView();
      shared.tapes?.moveView();
      shared.ruler?.syncScale();
      // 预取点击区和可编辑便签。美化字本身随干墨和整板预览缩放。
      const rect = viewRect();
      if (!contains(noteRegion, rect)) {
        noteRegion = padded(rect);
        notes.moveGesture(overview.notesIn(noteRegion, true) ?? visible.filter(e => e.note && !e.note.handwriting));
      } else notes.moveGesture();
      const label = `${Math.round(view.z * 100)}%`;
      if (zoomText.textContent !== label) zoomText.textContent = label;
    }
    function endGesture() {
      stopViewAnimation();
      clearTimeout(wheelEnd);
      wheelEnd = 0;
      cancelGestureFrame();
      if (!gesture.active) return;
      fillViewportFromOverview();
      // 单层密集画布保留最后一帧。分层、编辑控件及整板快速复制仍同步收尾。
      gesture.end(view.z > NS.OVERVIEW_ZOOM && visible.length >= 128 &&
        !aboveNotes.width && !anchors.length && !images.mode && !shared.selectionMove &&
        visible.every(e => e.path || e.image || e.note?.handwriting));
      noteRegion = null;
      pageAddsEl?.classList.remove('writing');
      root.classList.remove('mkc-gesturing');
      // 点击区和落笔坐标立即生效，高清干墨可在后续帧完成。
      changedView(flushDry);
      viewport.dispatchEvent(new Event('change'));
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
    const COAST_MS = 80;
    function startInertia(velocity, coast, heldId) {
      stopViewAnimation();
      const glide = coast && Math.hypot(velocity.vx, velocity.vy) >= 1.2;
      if (!glide && !velocity.start?.pending) { endGesture(); return; }
      const unpainted = gestureRaf !== null;
      cancelGestureFrame();
      const start = performance.now();
      let last = start;
      // 两指可能先后抬起。另一指仍按住时只提交最后的真实位移，不提前滑走或重画整屏。
      if (glide && heldId !== undefined) waitingLift = { id: heldId, lastAt: velocity.lastAt };
      const tick = now => {
        if (waitingLift && now - start >= COAST_MS) { endGesture(); return; }
        // 手已抬起时先走完实际拖动，再开始惯性，避免把两段位移叠到一帧。
        const pending = velocity.start?.pending;
        if (pending) NS.advancePanStart(view, velocity, now);
        else if (!waitingLift) NS.advanceInertia(view, velocity, now - last);
        if (!waitingLift || pending || (unpainted && last === start)) paintGesture();
        last = Math.max(last, now);
        if (!velocity.start?.pending && (!glide || Math.hypot(velocity.vx, velocity.vy) < 0.35)) {
          endGesture(); return;
        }
        viewAnim = requestAnimationFrame(tick);
      };
      viewAnim = requestAnimationFrame(tick);
    }
    function zoomAt(px, py, z, update = changedView) {
      z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
      if (z === view.z) return;
      if (update === wheelFrame) beginGesture();
      view.x = px - (px - view.x) * z / view.z;
      view.y = py - (py - view.y) * z / view.z;
      view.z = z;
      update();
      if (update === changedView) viewport.dispatchEvent(new Event('change'));
    }
    function changedView(render = drawDry) { edits.reset(); shared.cards?.layout(); render(); drawWet(); scheduleQuery(); }
    // ---------- 双指平移与缩放（外层捕获阶段统一处理） ----------
    function anchorPinch(time, allowCoast) {
      const [a, b] = touches.values();
      const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
      pinch = { rect: root.getBoundingClientRect(), scale: NS.createPinchScale(a, b), startZ: view.z,
        offsetX: x - view.x, offsetY: y - view.y, origin: { x, y }, x, y, a, b, pairs: 0, allowCoast,
        vx: 0, vy: 0, lastAt: time, time, moving: false, zoomed: false, lastSample: time, lastStep: 0 };
    }
    function updatePinch(ending) {
      const [a, b] = touches.values();
      const scale = pinch.scale(a, b, performance.now(), ending);
      if (scale === null) gestureFrame();
      const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
      // 平移只采样真实的中心位移，等待另一指和补帧都不重复计速。
      if (!pinch.zoomed && (scale === null || scale === 1)) {
        const dx = x - pinch.x, dy = y - pinch.y;
        if (!dx && !dy) return;
        if (!pinch.moving && Math.hypot(dx, dy) < FINGER_PAN_SLOP) return;
        NS.movePan(view, pinch, dx, dy, pinch.time, !pinch.moving);
        pinch.x = x; pinch.y = y; pinch.moving = true;
        return;
      }
      // 一旦捏合就按原始锚点缩放。即使捏回原倍率，也不继承平移的起步补偿和惯性。
      pinch.start = null;
      let z = scale === null ? view.z : Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, pinch.startZ * scale));
      // 连续捏合中合并派发的大跳变只补一个中间倍率。新输入、反向和抬手均直接取最新目标。
      const gap = pinch.time - pinch.lastSample;
      const step = Math.abs(z - view.z);
      if (!ending && pinch.zoomed && gap >= 25 && gap <= 100 && step > 2 * pinch.lastStep &&
          (z > view.z * 1.25 || z < view.z * .8)) {
        z = Math.sqrt(view.z * z);
        gestureFrame();
      }
      pinch.lastSample = pinch.time;
      pinch.lastStep = step;
      pinch.zoomed = true;
      view.x = x - pinch.offsetX * (z / pinch.startZ);
      view.y = y - pinch.offsetY * (z / pinch.startZ);
      view.z = z;
    }
    // 第一根手指写着字（没抬起）时第二根手指落下：那一笔清除，改成双指缩放（不论隔了多久）。
    // 宽触点先落下时，只在 300ms 内允许另一指配对，或在确认拇指平移后参与双指手势。
    const TOUCH_START_MS = 300;
    const downAt = new Map(), bigTouches = new Map();
    // 手指写字时，尺身上的第二个触点可能是刚压下的掌边。确认移动前继续显示并采集第一笔。
    let rulerPair = null;
    function hasWritten(raw) {
      // 仅尺身尝试与在写的一笔配对时检查。折返到起点也算已写，轻微抖动仍可转为平移。
      for (let i = 6; i < raw.length; i += 6) {
        if (Math.hypot(raw[i] - raw[0], raw[i + 1] - raw[1]) * view.z >= FINGER_PAN_SLOP) return true;
      }
      return false;
    }
    function startPinch(time) {
      stopLaser();
      rulerPair = null;
      bigTouches.clear();
      cancelTempErase();
      shared.ruler?.handoff();
      sessions.cancelAll();
      if (active && touches.has(active.id)) cancelLassoErase();
      if (active && !active.eraser && touches.has(active.id)) {
        clearActiveStroke();
        wet.classList.remove('mkc-wet-top');
        pageAddsEl?.classList.remove('writing');
        drawWet();
      }
      pan = null;
      anchorPinch(time, true);
      beginGesture();
      tools.closePops();
      shared.ruler?.closeMenu();
    }
    function captureDown(e) {
      // 手势预览里的便签可能尚未进入编辑缓存。在子控件读取它之前先接管当前视口。
      if ((viewAnim || wheelEnd) && !isPalm(e) && e.target.closest?.('.mkc-notes, .mkc-imgedit')) endGesture();
      const rulerBody = shared.ruler?.visible && e.target.closest?.('.mkc-ruler-body');
      if (rulerBody && e.pointerType === 'pen' && e.button === 0) beginPen(e);
      if (e.pointerType !== 'touch' || ignored.has(e.pointerId) && !bigTouches.has(e.pointerId)) return;
      if (rulerBody) lastTouchAt = performance.now();
      if (pensDown.size || (!rulerBody && !e.target.closest?.('.mkc-paper-input, .mkc-notes, .mkc-imgedit, .mkc-mm-node'))) return;
      // 抬笔后的防误触窗口仍拦截单指操作和大面积接触，但允许两根新落下的手指直接缩放。
      const size = touchSize(e), big = size > PALM_SIZE;
      if (big && penBusy()) return;
      const now = performance.now();
      const recent = id => now - downAt.get(id) < TOUCH_START_MS;
      if (!pinch) {
        for (const id of touches.keys()) if (ignored.has(id) && !recent(id)) touches.delete(id);
        for (const id of bigTouches.keys()) if (!recent(id)) bigTouches.delete(id);
      }
      if (rulerBody) {
        // 两指都在尺身时由直尺旋转。宽拇指和刚抬笔时的触点只能参与跨尺双指，不能单独拖尺。
        if (shared.ruler.busy || size > THUMB_MAX || rulerPair) return;
        if (!touches.size && !bigTouches.size && !big && !penBusy()) return;
        if (!touches.size && [...bigTouches.values()].some(c => c.ruler || c.size > THUMB_MAX)) return;
      } else if (shared.ruler?.busy) {
        const contact = shared.ruler.contact;
        if (!contact || size > THUMB_MAX) { e.stopPropagation(); e.preventDefault(); return; }
        touches.set(contact.id, contact.point);
      }
      const p = local(e);
      downAt.set(e.pointerId, now);
      if (rulerBody && active && !active.eraser && touches.has(active.id)) {
        e.stopPropagation(); e.preventDefault();
        const writing = !recent(active.id) || hasWritten(active.raw);
        if (big && writing) return;
        cancelTempErase();
        rulerPair = { id: e.pointerId, paper: active.id, first: touches.get(active.id), p, size, writing, time: e.timeStamp };
        return;
      }
      if (rulerBody && !touches.size && !bigTouches.size) {
        bigTouches.set(e.pointerId, { p, ruler: true, size });
        return;
      }
      if (big) {
        // 已确认的拇指也不能和掌根等另一处宽触点组成双指。
        if (pinch || pan?.size > PALM_SIZE) return;
        if (!touches.size) { bigTouches.set(e.pointerId, { p, size, travel: 0 }); return; }
      } else if (!pinch && touches.size === 0) {
        for (const [id, contact] of bigTouches) { ignored.delete(id); touches.set(id, contact.p); }
      }
      ignored.delete(e.pointerId);
      touches.set(e.pointerId, p);
      if (pinch) { pinch.allowCoast = false; e.stopPropagation(); e.preventDefault(); return; }
      if (touches.size < 2) return;
      startPinch(e.timeStamp);
      e.stopPropagation(); e.preventDefault();
    }
    function confirmRulerPair(e) {
      const pair = rulerPair, size = touchSize(e);
      const thumb = pair.size > PALM_SIZE;
      if (active?.id !== pair.paper || !touches.has(pair.paper) ||
          (thumb ? !fitsThumb(pair, size) || e.timeStamp - pair.time > TOUCH_START_MS : size > PALM_SIZE)) {
        rulerPair = null;
        return false;
      }
      const current = touches.get(pair.paper), p = local(e);
      const dx = p.x - pair.p.x, dy = p.y - pair.p.y, distance = Math.hypot(dx, dy);
      // 已在写字时给刚压下的掌边留出抖动余量。两指同向滑动时，拇指不必等到单指起步距离。
      if (distance < (pair.writing ? PAN_SLOP : FINGER_PAN_SLOP)) return false;
      if (thumb && distance < PAN_SLOP * 2 &&
          dx * (current.x - pair.first.x) + dy * (current.y - pair.first.y) <= 0) return false;
      // 以第二指落下时的两点建立锚点，再恢复先到的移动，不能丢掉第一帧的位移。
      touches.set(pair.paper, pair.first);
      touches.set(pair.id, pair.p);
      startPinch(pair.time);
      touches.set(pair.paper, current);
      return true;
    }
    function pinchMove(e) {
      if (rulerPair?.id === e.pointerId && !confirmRulerPair(e)) return;
      let contact = bigTouches.get(e.pointerId);
      if (!contact && !touches.has(e.pointerId)) return;
      // 同一轮双指手势使用同一个坐标原点，避免写入图层变换后立即强制布局。
      const p = pinch ? { x: e.clientX - pinch.rect.left, y: e.clientY - pinch.rect.top } : local(e);
      // 触点在起步前变宽，同样从最初按下的时间和位置判断，不能让久放的掌根绕过防误触。
      if (pan?.id === e.pointerId && !pan.moving && touchSize(e) > PALM_SIZE) {
        contact = { p: touches.get(e.pointerId), size: touchSize(e), travel: 0, pan };
        bigTouches.set(e.pointerId, contact);
        touches.delete(e.pointerId);
        ignored.add(e.pointerId);
        cancelPan();
      }
      if (contact) {
        if (contact.ruler && (contact.size <= PALM_SIZE ? touchSize(e) > PALM_SIZE : !fitsThumb(contact, touchSize(e)))) {
          bigTouches.delete(e.pointerId);
          return;
        }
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
      pinch.time = e.timeStamp;
      // 两指都更新才算一组。单指先到仍在下一帧移动中心，但不单独触发惯性。
      const [a, b] = touches.values();
      if (a !== pinch.a && b !== pinch.b) {
        const dot = (a.x - pinch.a.x) * (b.x - pinch.b.x) + (a.y - pinch.a.y) * (b.y - pinch.b.y);
        pinch.a = a; pinch.b = b;
        if (dot > 0) {
          pinch.pairs++;
          if (!pinch.moving && !pinch.firstQueued &&
              Math.hypot((a.x + b.x) / 2 - pinch.x, (a.y + b.y) / 2 - pinch.y) >= FINGER_PAN_SLOP) {
            pinch.firstQueued = true;
            firstPanFrame(pinch);
          }
        }
      }
      gestureFrame();
    }
    function pinchUp(e) {
      if (e.pointerType === 'pen') releasePen(e);
      if (rulerPair && (e.pointerId === rulerPair.id || e.pointerId === rulerPair.paper)) rulerPair = null;
      bigTouches.delete(e.pointerId); downAt.delete(e.pointerId);
      if (e.pointerType === 'touch' && shared.ruler?.visible && e.target.closest?.('.mkc-ruler-body')) {
        lastTouchAt = performance.now();
        ignored.delete(e.pointerId);
      }
      if (waitingLift?.id === e.pointerId) {
        if (e.type !== 'pointerup' || e.timeStamp - waitingLift.lastAt >= COAST_MS) endGesture();
        else waitingLift = null;
        return;
      }
      if (!touches.has(e.pointerId)) return;
      // 快速松手可能早于下一帧，仍要应用最后一次移动，取消时不采纳未确认的缩放。
      if (pinch && e.type === 'pointerup' && gestureRaf !== null) updatePinch(true);
      touches.delete(e.pointerId);
      lastTouchAt = performance.now();
      if (!pinch) return;
      if (touches.size >= 2) { anchorPinch(e.timeStamp, false); return; }
      const released = pinch;
      pinch = null;
      // 剩下的那根手指不再写字或拖动，抬起后才重新开始。
      const [heldId] = touches.keys();
      ignored.add(heldId);
      touches.clear();
      if (e.type === 'pointerup' && released.allowCoast && !released.zoomed) {
        const distance = Math.hypot(released.x - released.origin.x, released.y - released.origin.y);
        const coast = released.pairs >= 2 && distance >= PAN_SLOP && e.timeStamp - released.lastAt < COAST_MS;
        startInertia(released, coast, heldId);
      } else endGesture();
    }
    root.addEventListener('pointerdown', captureDown, true);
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
    // 制卡面板和已选中内容可在抬笔后立即拖动，仍拒绝掌根和笔未抬起时的触摸。
    const isPalm = (e, allowAfterPen = false) => e.pointerType === 'touch' &&
      (touchSize(e) > PALM_SIZE || (allowAfterPen ? pensDown.size > 0 : penBusy()));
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
    // 纸面、便利贴与尺身共用同一个笔优先窗口，笔接管时清除触摸的长按计时。
    function beginPen(e) {
      pensDown.add(e.pointerId);
      rejectTouches();
      if (fingerDraws && !fingerManual) setFingerDraws(false, false);
    }
    function releasePen(e) {
      if (pensDown.delete(e.pointerId)) penUpAt = performance.now();
    }
    function rejectTouches() {
      rulerPair = null;
      shared.ruler?.finish();
      for (const id of touches.keys()) {
        edits.cancel(id);
        shared.mindMap?.cancel(id);
        shared.tapes?.cancel(id);
        if (anchorDrag.owns(id)) anchorDrag.cancel();
        ignored.add(id);
      }
      touches.clear();
      bigTouches.clear(); downAt.clear();
      if (pinch) { pinch = null; endGesture(); }
      if (pan && ignored.has(pan.id)) cancelPan();
      if (dismissTap && ignored.has(dismissTap.id)) dismissTap.session.cancel();
      if (active && ignored.has(active.id)) {
        cancelTempErase();
        pageAddsEl?.classList.remove('writing');
        if (active.lasso) cancelLassoErase();
        else if (active.eraser) endErase();
        else { clearActiveStroke(); wet.classList.remove('mkc-wet-top'); drawWet(); }
      }
    }
    // 上一笔的抬起事件丢了（Safari 偶尔会），active 会一直占着，之后所有落笔都被拒绝。
    // 笔、鼠标同时只有一个指针，新落笔时直接把旧的一笔收尾；手指只在旧指针已不在屏幕上时收尾。
    function settleStale(e) {
      // Pencil 和鼠标的下一次按下可能复用同一 ID，不能把两笔接成一条长线。
      if (pan?.id === e.pointerId && e.pointerType !== 'touch') cancelPan();
      if (!active || (e.pointerType === 'touch' && touches.has(active.id))) return;
      cancelTempErase();
      if (active.id !== e.pointerId) pensDown.delete(active.id);
      pageAddsEl?.classList.remove('writing');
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
      if (e.pointerType === 'pen') beginPen(e);
      wet.classList.add('mkc-wet-top');
      try { wet.setPointerCapture(e.pointerId); } catch { /* 指针已失效 */ }
      if (tools.tool === 'eraser') beginErase(e, noteId);
      else if (performance.now() < tempEraseStickyUntil) beginErase(e, noteId, true);
      else beginStroke(e, noteId);
    }
    // 这个指针改做别的（例如轻点、长按选中了图片）：已经开始的一笔、拖动和临时橡皮擦都作废。
    function abandonPointer(id) {
      if (active && !active.eraser && active.id === id) { clearActiveStroke(); drawWet(); }
      cancelTempErase();
      if (pan && pan.id === id) cancelPan();
      pageAddsEl?.classList.remove('writing');
    }
    // 演示层只使用屏幕坐标。无拖尾时不启用动画，拖尾只保留最近 480ms 的点。
    const beam = $('.mkc-laser'), spot = beam.querySelector('circle'), tail = beam.querySelector('path');
    let laserId = null, laserFrame = 0, laserPoints = [];
    function stopLaser() {
      if (laserFrame) cancelAnimationFrame(laserFrame);
      laserFrame = 0;
      laserId = null;
      laserPoints.length = 0;
      beam.setAttribute('hidden', '');
      tail.removeAttribute('d');
    }
    function fadeLaser() {
      laserFrame = 0;
      const now = performance.now();
      while (laserPoints.length && now - laserPoints[0].time > 480) laserPoints.shift();
      if (!laserPoints.length) {
        if (laserId === null) stopLaser();
        else tail.removeAttribute('d');
        return;
      }
      tail.setAttribute('d', 'M' + laserPoints.map(p => p.x + ',' + p.y).join('L'));
      beam.style.opacity = laserId === null ? String(1 - (now - laserPoints.at(-1).time) / 480) : '1';
      laserFrame = requestAnimationFrame(fadeLaser);
    }
    function pointLaser(p) {
      spot.setAttribute('cx', p.x);
      spot.setAttribute('cy', p.y);
      if (!tools.laser?.trail) return;
      laserPoints.push({ x: p.x, y: p.y, time: performance.now() });
      if (!laserFrame) laserFrame = requestAnimationFrame(fadeLaser);
    }
    function onDown(e) {
      // 捕获阶段已算过本次触点。复用它，避免关闭浮层后再强制布局。
      const touch = e.pointerType === 'touch' && touches.get(e.pointerId);
      const drawing = shared.mindMap?.writing || tools.tool === 'pen' || tools.tool === 'highlighter' || tools.tool === 'eraser';
      if ((viewAnim || wheelEnd) && !isPalm(e)) {
        // 在纸上接着拖时冻结当前画面，沿用干墨和预览的变换基准。
        // 胶带直接按世界坐标命中。等第一指确定为单指操作再收尾，双指可以沿用惯性画面。
        const resumePan = viewAnim && !wheelEnd && touch && (shared.tapes?.enabled ||
          ((readOnly || !layers.writable || ((drawing || tools.tool === 'lasso') && !fingerDraws)) && !hitAnchor(touch) && !images.entryAt(touch)));
        if (resumePan) stopViewAnimation();
        else endGesture();
      }
      if (e.pointerType === 'pen') beginPen(e);
      else if (isPalm(e, touch && touches.size === 1 && edits.canMoveAt(touch))) {
        ignored.add(e.pointerId);
        const contact = bigTouches.get(e.pointerId);
        if (contact && touchSize(e) <= THUMB_MAX && (shared.tapes?.enabled || readOnly || !layers.writable || !fingerDraws || spaceDown)) {
          contact.pan = newPan(e, contact.p);
        }
        return;
      }
      if (e.pointerType !== 'touch') settleStale(e);
      if (dismissTap) { dismissTap.session.close(); dismissTap = null; }
      const dismissedRuler = shared.ruler?.closeMenu();
      const dismissing = tools.closePops() || dismissedRuler;
      stats.pointer = e.pointerType;
      try { wet.setPointerCapture(e.pointerId); } catch { /* 指针已失效时忽略，不影响书写 */ }
      const p = touch || local(e);
      if (pinch) return; // 双指由外层统一处理（见 captureDown）
      if (tools.tool === 'laser' && !spaceDown && !e.button && !active && !(touch && !fingerDraws)) {
        stopLaser();
        const style = tools.laser;
        laserId = e.pointerId;
        beam.removeAttribute('hidden');
        beam.style.color = style.color;
        beam.style.opacity = '1';
        spot.setAttribute('r', Math.max(2, style.size));
        tail.setAttribute('stroke-width', style.size);
        pointLaser(p);
        return;
      }
      // 胶带模式复用现有防误触与平移通道。自测只在无拖动的抬起事件中揭晓。
      if (shared.tapes?.enabled && !active) {
        const hit = !spaceDown && !e.button && shared.tapes.down(e, p);
        if (hit !== true) {
          pan = newPan(e, p, hit ? PAN_SLOP : FINGER_PAN_SLOP);
          if (hit) { pan.tape = hit; pan.slop = PAN_SLOP; }
        }
        return;
      }
      const fingerPans = e.pointerType === 'touch' && !fingerDraws;
      const fingerLassoPan = fingerPans && tools.tool === 'lasso';
      // 优先命中画布上的图标和名称。轻点只选中，拖动不同时落笔或平移。
      if (!active && !spaceDown && !e.button && !fingerLassoPan) {
        const anchor = hitAnchor(p);
        if (anchor) {
          edits.reset();
          activeAnchorId = anchor.id;
          renderAnchors();
          drawDry();
          if (readOnly) pan = newPan(e, p);
          else anchorDrag.start(anchor, e.pointerId, p, view.z);
          return;
        }
        if (edits.down(e, p)) return;
        if (!readOnly && layers.writable && shared.mindMap?.down(e, p)) return;
      }
      const onImage = !fingerLassoPan && tools.tool !== 'mindmap' && images.pointerDown(e, p);
      if (!readOnly && !layers.writable && !fingerPans && !e.button && !spaceDown) showLayerBlock();
      if (readOnly || !layers.writable || !drawing || fingerPans || e.button === 1 || e.button === 2 || spaceDown) {
        // 普通手指越过轻微抖动就跟随，保留图片轻点、长按及宽触点的原有门槛。
        pan = newPan(e, p, onImage ? PAN_SLOP : FINGER_PAN_SLOP);
        return;
      }
      // 图片起笔只交给图片会话，不能先画湿墨再等抬笔撤销。
      if (onImage && tools.tool !== 'eraser') return;
      const wp = toWorld(p);
      if (tools.tool !== 'eraser' && !pageAt(wp.x, wp.y) && !shared.mindMap?.canWriteAt(wp)) {
        pan = newPan(e, p);
        return;
      }
      if (active) return;
      // 弹窗开着时点画布是为了关掉它：先不落笔，明显划开一段（DISMISS_SLOP）才从按下的位置开始写。
      if (dismissing) { holdDismiss(e, p); return; }
      if (tools.tool === 'eraser') beginErase(e);
      else if (tools.tool !== 'mindmap' && performance.now() < tempEraseStickyUntil) beginErase(e, null, true);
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
      if (tools.tool === 'eraser') beginErase(d.down);
      else beginStroke(d.down);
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
      if (e.pointerType === 'touch' && !pinch && touchSize(e) > PALM_SIZE &&
          (pan?.id !== e.pointerId || !fitsThumb(pan, touchSize(e)))) {
        if (laserId === e.pointerId) stopLaser();
        edits.cancel(e.pointerId);
        if (anchorDrag.owns(e.pointerId)) anchorDrag.cancel();
        shared.mindMap?.cancel(e.pointerId);
        shared.tapes?.cancel(e.pointerId);
        ignored.add(e.pointerId);
        touches.delete(e.pointerId);
        if (pan?.id === e.pointerId) cancelPan();
        if (active?.id === e.pointerId && !active.eraser) { clearActiveStroke(); drawWet(); }
        return;
      }
      if (edits.dragging && edits.move(e)) return;
      const p = local(e);
      if (laserId === e.pointerId) { pointLaser(p); return; }
      if (anchorDrag.owns(e.pointerId)) { anchorDrag.move(p); return; }
      if ((shared.tapes?.enabled && shared.tapes.move(e, p)) || shared.mindMap?.move(e, p)) return;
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
        if (firstTouch) firstPanFrame(pan);
        else gestureFrame();
        return;
      }
      if (!active || e.pointerId !== active.id) return;
      if (tempEraseTimer && tempEraseOrigin && !active.eraser && Math.hypot(p.x - tempEraseOrigin.x, p.y - tempEraseOrigin.y) > 8) cancelTempErase();
      if (active.eraser) extendErase(e); else extendStroke(e, p);
    }
    function onUp(e) {
      if (laserId === e.pointerId) {
        releasePen(e);
        if (e.type === 'pointerup' && tools.laser?.trail) {
          pointLaser(local(e));
          laserId = null;
        } else stopLaser();
        return;
      }
      cancelTempErase();
      releasePen(e);
      if ((shared.tapes?.enabled && shared.tapes.up(e)) || shared.mindMap?.up(e)) return;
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
          if (pan.tape && e.type === 'pointerup' && e.timeStamp - pan.lastAt < 500 && !isPalm(e)) {
            const p = local(e);
            if (Math.hypot(p.x - pan.x, p.y - pan.y) < PAN_SLOP) shared.tapes.toggle(pan.tape);
          }
          cancelPan();
          return;
        }
        const curPan = pan;
        pan = null;
        // 低门槛只用于起步。轻触滑开几像素后抬手，不额外放大成惯性滑动。
        const short = curPan.slop && Math.hypot(curPan.x - curPan.origin.x, curPan.y - curPan.origin.y) < PAN_SLOP;
        startInertia(curPan, !short && e.timeStamp - curPan.lastAt < COAST_MS);
        return;
      }
      if (!active || e.pointerId !== active.id) return;
      if (active.lasso && e.type !== 'pointerup') return cancelLassoErase();
      if (active.eraser) pageAddsEl?.classList.remove('writing');
      if (e.type === 'pointercancel' && !active.eraser) { clearActiveStroke(); pageAddsEl?.classList.remove('writing'); drawWet(); }
      else if (active.eraser) {
        // 临时橡皮擦若因滑出屏幕边缘触发 pointercancel，短时间内滑回画布继续保持临时橡皮擦状态，直到真正抬笔。
        if (e.type === 'pointercancel' && active.tempEraser) tempEraseStickyUntil = performance.now() + 1800;
        else tempEraseStickyUntil = 0;
        if (e.type === 'pointerup') {
          const p = toWorld(local(e));
          if (Math.hypot(p.x - active.last.x, p.y - active.last.y) > 0.01) extendErase(e);
        }
        endErase();
        if (e.pointerType !== 'mouse' || tools.tool !== 'eraser') { hover = null; drawWet(); }
      } else endStroke(e.type === 'pointerup' ? e : undefined);
    }
    // 待解码的便签笔迹仍在便签之上，但不拦截下一次落笔。空白处由下方的输入面接收。
    // 在同一处捕获，兼容便签转发的不冒泡滚轮事件。
    function onPaper(type, listener, options) {
      paperInput.addEventListener(type, listener, { capture: true, ...options });
    }
    onPaper('pointerdown', onDown);
    onPaper('pointermove', onMove);
    onPaper('pointerup', onUp);
    onPaper('pointercancel', onUp);
    wet.addEventListener('lostpointercapture', e => {
      // 取消胶带后无法再匹配画布外的抬起事件，按取消顺序一并清理触点和笔状态。
      if (shared.tapes?.owns(e.pointerId) || (pan?.id === e.pointerId && (pan.tape || shared.tapes?.enabled))) {
        pinchUp(e);
        onUp(e);
        return;
      }
      shared.mindMap?.cancel(e.pointerId);
      if (anchorDrag.owns(e.pointerId)) anchorDrag.cancel();
      // WebKit 有时只报告已抬笔的失捕事件。解除防掌触并用最后一个真实采样收笔，
      // 不把失捕事件的默认坐标 (0, 0) 接到笔迹上。仍按着笔时允许捕获转交。
      if (!e.buttons && edits.owns(e.pointerId)) {
        pinchUp(e);
        onUp(e);
        return;
      }
      if (laserId === e.pointerId || (active?.lasso && active.id === e.pointerId) ||
          (!e.buttons && pensDown.has(e.pointerId))) onUp(e);
    });
    const strayUp = e => { if (laserId === e.pointerId || shared.tapes?.owns(e.pointerId) || shared.mindMap?.owns(e.pointerId) || anchorDrag.owns(e.pointerId) || (active && e.pointerId === active.id) || edits.owns(e.pointerId)) onUp(e); };
    global.addEventListener('pointerup', strayUp);
    global.addEventListener('pointercancel', strayUp);
    paperInput.addEventListener('pointerleave', () => { if (hover) { hover = null; drawWet(); } });
    onPaper('contextmenu', e => e.preventDefault());
    // iPad Safari：长按或连续点按会触发选中文字、放大镜和双击缩放。取消触摸的默认行为（不影响指针事件），
    // 并禁止画布内开始选中文字。
    onPaper('touchstart', e => e.preventDefault(), { passive: false });
    onPaper('touchmove', e => e.preventDefault(), { passive: false });
    root.addEventListener('selectstart', e => {
      // Chromium 的 selectstart 也可能从文字节点发出。
      const target = e.target.nodeType === 3 ? e.target.parentElement : e.target;
      if (!target?.closest('input,textarea')) e.preventDefault();
    });
    onPaper('dblclick', e => e.preventDefault());
    // 触控板、滚轮也走手势画面，缺少结束事件时用 150ms 停顿收尾。
    function wheelFrame() {
      gestureFrame();
      clearTimeout(wheelEnd);
      wheelEnd = setTimeout(endGesture, 150);
    }
    onPaper('wheel', e => {
      e.preventDefault();
      if (pinch || active || pan || shared.tapes?.busy || shared.ruler?.busy) return;
      if (e.ctrlKey || e.metaKey) {
        const p = local(e);
        zoomAt(p.x, p.y, view.z * Math.exp(-e.deltaY * 0.01), wheelFrame);
      } else {
        beginGesture();
        view.x -= e.deltaX; view.y -= e.deltaY;
        wheelFrame();
      }
    }, { passive: false });
    // Safari 的触控板捏合手势（触屏设备由 pointer 独占，最近 1 秒内有过触屏一律跳过，彻底避免双重缩放）。
    let gestureZoom = 0, lastTouchAt = -Infinity;
    const canPinchTrackpad = () => !active && !pan && !shared.tapes?.busy && !shared.ruler?.busy && !touches.size && performance.now() - lastTouchAt >= 1000;
    function trackpad(e) {
      e.preventDefault();
      if (e.type === 'gesturestart') {
        gestureZoom = canPinchTrackpad() ? view.z : 0;
        return;
      }
      if (e.type === 'gestureend') {
        if (gestureZoom && wheelEnd) endGesture();
        gestureZoom = 0;
        return;
      }
      if (!gestureZoom || !canPinchTrackpad()) return;
      const p = local(e);
      zoomAt(p.x, p.y, gestureZoom * e.scale, wheelFrame);
    }
    function bindTrackpad(element) {
      for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
        element.addEventListener(type, trackpad, { capture: true, passive: false });
      }
    }
    bindTrackpad(paperInput);

    let spaceDown = false;
    // 快捷键只在画布上生效：焦点在画布里，或没有落在任何可编辑元素上（点画布后焦点在 body）。
    function onKey(e) {
      const target = e.target;
      if (shared.outline.onKey(e) || shared.mindMap?.onKey(e) || shared.cards?.onKey(e)) return;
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
      if (onCanvas && e.key === 'Escape' && e.type === 'keydown' && shared.ruler?.visible && !active &&
          (target.closest?.('.mkc-ruler-menu') || !target.matches?.('input, textarea, [contenteditable]'))) {
        shared.ruler.escape();
        return;
      }
      if (!onCanvas || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target?.isContentEditable) return;
      if (e.key === 'Escape') {
        if (screenshotTool) return leaveScreenshot();
        if (tools.tool === 'laser') tools.selectTool('pen');
        stopLaser();
        anchorDrag.cancel();
        if (shared.tapes?.enabled) shared.tapes.switchMode('write');
      }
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
      const btn = e.target.closest('[data-act]');
      if (btn?.disabled) return;
      const act = btn?.dataset.act;
      if (['layers', 'cards', 'outline', 'writing'].includes(act)) shared.tapes?.collapse();
      if (shared.tapes?.enabled && ['note', 'image'].includes(act)) shared.tapes.switchMode('write');
      if (act === 'outline') return shared.outline.toggle();
      if (['layers', 'writing', 'note', 'image', 'anchor-pop'].includes(act)) shared.outline.close();
      if (act === 'cards') return shared.cards?.toggle();
      if (['layers', 'writing', 'note', 'image'].includes(act)) shared.cards?.close();
      if (act === 'layers') return toggleLayerPanel();
      if (act === 'writing') { layerPanel.close(); return tools.toggleWriting(); }
      if ((act === 'image' || act === 'note') && !layers.writable) return showLayerBlock();
      if (writingBtn.getAttribute('aria-expanded') === 'true' && !e.target.closest('.mkc-writing-pop')) tools.closePops();
      if (act === 'finger') setFingerDraws(!fingerDraws, true);
      else if (act === 'note') { if (!readOnly) notes.openCreatePicker(btn); }
      // 直接导入；点画布上的图片即可选中调整。
      else if (act === 'image') { if (!readOnly) { if (images.mode) images.exit(); else images.openPicker(); } }
      else if (act === 'undo') undo();
      else if (act === 'redo') redo();
      else if (act === 'zoom-in' || act === 'zoom-out') {
        if (active || pan || pinch || shared.tapes?.busy || shared.ruler?.busy) return;
        if (viewAnim || wheelEnd) endGesture();
        zoomAt(width / 2, height / 2, act === 'zoom-in' ? view.z * 1.25 : view.z / 1.25);
      }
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
      shared.tapes?.readOnlyChanged();
      layerPanel.render();
      shared.outline.render();
      if (readOnly) {
        shared.ruler?.hide();
        if (tools.tool === 'mindmap') tools.selectTool('pen');
        anchorDrag.cancel();
        cancelLassoErase();
      }
      syncAnchorPermissions();
      edits.reset();
      root.classList.toggle('mkc-is-readonly', readOnly);
      [...$$('.mkc-toolbar button'), fingerBtn, writingBtn].forEach(b => {
        b.disabled = (readOnly && !['tape', 'laser', 'lasso'].includes(b.dataset.tool)) || b.hasAttribute('data-soon');
      });
      syncHistoryButtons();
      if (readOnly) { clearActiveStroke(); wet.classList.remove('mkc-wet-top'); tools.closePops(); drawWet(); images.exit(); }
    }

    // ---------- 定位点（左下角胶囊，随画布布局保存） ----------
    // 定位点和页面一起保存在画布布局里（见上面「拼页」）。
    let anchors = (initialLayout?.anchors || []).map(a => ({ ...a }));
    let activeAnchorId = '';
    function saveAnchors() {
      mutationRevision++;
      saveLayout();
      if (!shared.outline.editing) shared.outline.render();
    }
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
      if (!anchor || active || pan || pinch || sessions.active) return;
      const changed = activeAnchorId !== anchor.id;
      if (changed) {
        activeAnchorId = anchor.id;
        renderAnchors();
      }
      const from = { x: view.x, y: view.y, z: view.z };
      const tz = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, anchor.z));
      const to = { x: width / 2 - anchor.wx * tz, y: height / 2 - anchor.wy * tz, z: tz };
      if (from.x === to.x && from.y === to.y && from.z === to.z) {
        if (gesture.active) endGesture();
        else if (changed) drawDry();
        return;
      }
      // 逐帧使用手势合成。落笔时同步结束动画，让首点和后续采样使用同一视口。
      clearTimeout(wheelEnd);
      wheelEnd = 0;
      cancelGestureFrame();
      beginGesture();
      const t0 = performance.now(), dur = 280;
      const step = now => {
        const t = Math.max(0, (now - t0) / dur);
        if (t >= 1) {
          Object.assign(view, to);
          endGesture();
          return;
        }
        const k = 1 - Math.pow(1 - t, 3);
        view.x = from.x + (to.x - from.x) * k;
        view.y = from.y + (to.y - from.y) * k;
        view.z = from.z + (to.z - from.z) * k;
        paintGesture();
        viewAnim = requestAnimationFrame(step);
      };
      viewAnim = requestAnimationFrame(step);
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
      return !disposed && !capturing && !deletingLayer && !shared.inkBusy && !pan && !pinch && !sessions.active && !images.importing &&
        !edits.natural.pending && !persistence.unsavedCount && !notes.pendingCount &&
        (!forChange || (!shared.outline.editing && !shared.tapes?.busy && !shared.mindMap?.busy && !edits.selecting && !root.querySelector('textarea:focus, input:focus, [contenteditable]:focus')));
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
                  step.removed?.some(touched) || step.updated?.some(pair => touched(pair.before))) stack.splice(i, 1);
            }
          }
          removeIds(ids);
          overview.put(entries);
          const rect = loaded || viewRect();
          const nearby = entries.filter(({ element: { bounds: b } }) =>
            b.maxX >= rect.minX && b.minX <= rect.maxX && b.maxY >= rect.minY && b.minY <= rect.maxY);
          if (nearby.length) cacheEntries(nearby);
          if (ids.has(images.selected) && !cache.get(images.selected)?.image) images.exit();
        }
        if (header) {
          pages.replace(layout);
          ({ pages: _p, anchors: _a, ...layoutExtra } = layout || {});
          previewingLayers = false;
          layers.replace(layout);
          shared.tapes?.replace(layout?.tapeLayer);
          anchors = (layout?.anchors || []).map(a => ({ ...a }));
          if (!anchors.some(a => a.id === activeAnchorId)) activeAnchorId = '';
          renderAnchors();
          paper = NS.paperOf(header);
          root.classList.toggle('mkc-dark-paper', NS.isDarkPaper(paper.background));
          shared.outline.render();
          refreshLayers();
        } else if (ids.size) syncHistoryButtons();
        if (!contains(loaded, viewRect())) scheduleQuery();
        repaintExternal();
      };
    }

    async function flushEditor() {
      shared.mindMap?.finishText();
      if (images.importing) await images.importing;
      const saved = await persistence.flush();
      if (!saved.success || !edits.natural.pending) return saved;
      // 松手后惯性和滚轮收尾仍占用手势。退出时先结束它们，让屏外的待美化笔迹写完。
      if (viewAnim || wheelEnd) endGesture();
      await edits.natural.flush();
      const result = await persistence.flush();
      return edits.natural.pending ? { ...result, success: false, pendingOperations: result.pendingOperations + 1 } : result;
    }

    async function screenshot(selection, isCurrent = () => true) {
      if (disposed || capturing) return;
      if (active || pinch || pan || edits.dragging || shared.tapes?.busy) return toast('请先结束当前操作');
      const region = selection && edits.screenshotRegion;
      if (selection && !region) {
        const previous = screenshotTool || tools.tool;
        shared.outline.close(); layerPanel.close(); tools.closePops(); images.exit();
        tools.selectTool('lasso');
        screenshotTool = ['pen', 'highlighter', 'eraser', 'lasso', 'shape', 'text'].includes(previous) ? previous : 'pen';
        edits.reset();
        return toast('在画布上圈出要保存的范围');
      }
      const shot = {
        store, ink, canvasId, paper, zoom: view.z, dpr, desk: getComputedStyle(root).backgroundColor,
        bounds: region?.bounds || viewRect(), polygon: region?.polygon, tapes: shared.tapes?.screenshot,
        hideAnnotations: shared.mindMap?.annotationsHidden,
        layout: { ...currentLayout(), ...layers.layoutFields },
      };
      const title = (options.info?.title || '画布') + (selection ? ' · 套索截图' : ' · 全屏截图');
      capturing = true;
      root.classList.add('mkc-capturing');
      try {
        const result = await flushEditor();
        if (disposed || !isCurrent()) return;
        if (!result.success || persistence.unsavedCount || active) return toast('画布尚未保存，请稍后重试截图');
        // 最后一笔可能补页。视口、图层显隐和胶带揭晓仍沿用点击时的状态。
        shot.layout.pages = pages.toPages();
        const blob = await NS.captureScreenshot(shot);
        if (disposed || !isCurrent()) return;
        NS.pushRecentScreenshot?.(blob, title);
        if (selection && edits.screenshotRegion === region) leaveScreenshot();
        let path = '';
        try { path = await NS.saveCanvasExport(store, { title, format: 'png', blob }); }
        catch { /* 取消系统保存时仍保留在刚截取队列，方便直接导入 */ }
        if (!disposed && isCurrent()) {
          toast(path ? '截图已保存，点「图片」可优先导入' : '已截取选区，点「图片」可优先导入');
        }
      } catch (error) {
        if (!disposed && isCurrent()) toast('截图失败：' + error.message);
      } finally {
        capturing = false;
        root.classList.remove('mkc-capturing');
      }
    }

    function locate(target, left = 0) {
      if (active) return;
      shared.mindMap?.finishText();
      if (target.cardId && shared.cards?.locateTape?.(target.cardId)) return;
      if (target.cardId && shared.cards?.locateNode?.(target.cardId)) return;
      resize();
      if (target.cardId) shared.cards?.reveal(target.cardId, target.compare);
      const { w, h, top } = shared.cards?.available() || { w: width, h: height, top: 0 };
      const next = NS.searchView(target, anchors, w - left, h, MIN_ZOOM, MAX_ZOOM);
      if (!next) return;
      activeAnchorId = target.anchorId || null;
      renderAnchors();
      Object.assign(view, next);
      // 尽量居中于抽屉右侧，窄横屏下仍让视口中心落在目标页，收起抽屉后不跳页。
      if (left) view.x += left / 2 + Math.min(left / 2, NS.PAGE_W * view.z * .45);
      view.y += top;
      locateId = target.elementId;
      loaded = null;
      if (gesture.active) endGesture();
      else {
        fillViewportFromOverview();
        changedView();
      }
    }
    shared.outline = NS.mountCanvasOutline(shared, {
      button: outlineBtn, pages, navigation: () => layoutExtra.navigation, anchors: () => anchors,
      update: updateNavigation, addPage: addPageTile, locate, isPalm,
      prepare() {
        if (pan || pinch || sessions.active || shared.mindMap?.busy) return false;
        layerPanel.close(); tools.closePops(); shared.cards?.close();
        return true;
      },
    });
    if (options.cards && NS.mountCanvasCards) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.act = 'cards';
      button.className = options.slots?.finger ? 'mk-canvas-icon' : 'mkc-round mkc-glass';
      outlineBtn.after(button);
      if (options.slots?.finger) slotted.push(button);
      shared.cards = NS.mountCanvasCards(shared, {
        locateMindMapNode: (entry, node) => shared.mindMap?.locate(entry, node),
        button, tools, info: options.info, cards: options.cards, flush: flushEditor, locate, isPalm,
        prepare() { shared.outline.close(); layerPanel.close(); tools.closePops(); images.exit(); },
        layout: () => ({ ...layoutExtra, pages: pages.toPages() }),
      });
      if (options.slots?.finger) button.addEventListener('click', onRootClick);
    }
    shared.mindMap = NS.mountMindMap?.(shared, {
      tools, info: options.info, cards: options.cards, flush: flushEditor, locate, isPalm, changeLayer, onDown,
    });
    shared.tapes = NS.mountTapes?.(shared, {
      tools, pages, layer: layoutExtra.tapeLayer, locate, isPalm, info: options.info, cards: options.cards, flush: flushEditor,
      onHistoryChange: syncHistoryButtons,
      settleView() {
        // 第二指按下时先取消胶带预览、再开始双指手势，中间不能重置画面。
        if (pan || pinch || touches.size > 1) return false;
        if (gesture.active) endGesture();
        return true;
      },
      prepare() {
        shared.outline.close(); shared.cards?.close(); layerPanel.close(); tools.closePops(); images.exit();
      },
      openLayers: toggleLayerPanel, previewLayers: previewCardLayers,
      update(tapeLayer) {
        if (!canUpdateLayout({ tapeLayer })) return false;
        layoutExtra.tapeLayer = tapeLayer;
        mutationRevision++;
        saveLayout();
        return true;
      },
    });
    shared.ruler = NS.mountRuler?.(shared, {
      tools, isPalm, pinchUp, bindTrackpad,
      settleView() {
        if (gesture.active && !viewAnim && !wheelEnd && !pan && !pinch) endGesture();
      },
      prepare(e) {
        if (pan || pinch || active || sessions.active || images.importing) return false;
        // 落在尺身上的第一指也可能是接续惯性的第一指，先冻结，确认拖尺时再重画。
        if (viewAnim && !wheelEnd && e?.pointerType === 'touch') stopViewAnimation();
        else if (viewAnim || wheelEnd) endGesture();
        tools.closePops(); layerPanel.close(); shared.outline.close(); shared.cards?.close(); images.exit();
        return true;
      },
    });
    // 临时视口不属于画布布局。只在手势结束或手动缩放后通知，恢复视口不触发回写。
    const viewport = Object.assign(new EventTarget(), {
      canvasId,
      read() {
        if (disposed || !width || !height) return null;
        const { x: wx, y: wy } = toWorld({ x: width / 2, y: height / 2 });
        const page = pages.at(wx, wy);
        return { wx, wy, z: view.z, w: width / view.z, h: height / view.z, page: page ? [page.c, page.r] : null };
      },
      restore(position) {
        if (!idle() || gesture.active || applyingExternal || active || !width || !height) return false;
        const { wx, wy, z, w, h } = position || {};
        if (![wx, wy, z, w, h].every(Number.isFinite) || z < MIN_ZOOM || z > MAX_ZOOM || w <= 0 || h <= 0) return false;
        const scale = Math.max(MIN_ZOOM, Math.min(z, width / w, height / h));
        // 宽屏上视口中心可能落在纸外。仅当原中心就在纸外且仍能看到纸张时恢复。
        if (!pages.at(wx, wy) && (position.page !== null || !Array.from(pages.values()).some(page => {
          const box = pages.rect(page);
          return Math.abs(wx - box.x - box.w / 2) < (width / scale + box.w) / 2 &&
            Math.abs(wy - box.y - box.h / 2) < (height / scale + box.h) / 2;
        }))) return false;
        view.z = scale;
        view.x = width / 2 - wx * view.z;
        view.y = height / 2 - wy * view.z;
        activeAnchorId = '';
        locateId = loaded = null;
        renderAnchors();
        fillViewportFromOverview();
        changedView();
        return true;
      },
    });
    viewports.set(root, viewport);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
    observer?.observe(root);
    global.addEventListener('resize', resize);
    tools.render();
    renderAnchors();
    if (migrateLegacy) saveLayout();
    syncFinger();
    setReadOnly(readOnly);
    resize();
    scheduleQuery(0);

    return {
      setReadOnly, screenshot,
      get hasTapes() { return !!shared.tapes?.layer.items.length; },
      // 回到原题时按当前可见层导出自测图，临时显隐不写回布局。
      get exportLayout() { return { ...currentLayout(), ...layers.layoutFields }; },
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
        if (!layers.writable || !paperInput.contains(e.target) || (tools.tool !== 'pen' && tools.tool !== 'highlighter' && !shared.mindMap?.writing) ||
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
        viewports.delete(root);
        clearTimeout(refreshTimer);
        querySeq++;
        root.removeEventListener('click', onRootClick);
        root.removeEventListener('pointerdown', captureDown, true);
        root.removeEventListener('pointermove', pinchMove, true);
        root.removeEventListener('pointerup', pinchUp, true);
        root.removeEventListener('pointercancel', pinchUp, true);
        edits.dispose(); overview.dispose(); gesture.end();
        clearTimeout(wheelEnd);
        cancelGestureFrame();
        clearActiveStroke();
        disposeWet();
        persistence.dispose();
        shared.ruler?.destroy();
        stopLaser();
        shared.tapes?.destroy();
        shared.mindMap?.destroy();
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

        stopViewAnimation();
        cancelTempErase();
        for (const b of slotted) b.remove();
        for (const c of [dry, wet, aboveNotes, notes.canvas]) c.width = c.height = 0;
        root.innerHTML = '';
        root.classList.remove('mkc', 'mkc-is-readonly', 'mkc-dark-paper', 'mkc-gesturing');
      },
    };
  }

  NS.mountCanvasEditor = mountCanvasEditor;
})(typeof window !== 'undefined' ? window : globalThis);
