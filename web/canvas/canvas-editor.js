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
  const { PEN_TYPES, COLORS, HIGHLIGHTER, TOOL, FLAG, penStyle, rgba, paintStroke, polygonPath, byLayer } = NS;

  const ICON = {
    pen: '<path d="M4 20l4-1 10-10-3-3L5 16l-1 4z"/><path d="M13 7l3 3"/>',
    highlighter: '<path d="M9 15l-3 3v2h4l3-3"/><path d="M9 15l7-10 3 3-7 9z"/><path d="M4 21h16" opacity=".4"/>',
    eraser: '<path d="M16 4l5 5-10 10H6l-3-3z"/><path d="M9 11l5 5M11 19h9"/>',
    lasso: '<ellipse cx="12" cy="9" rx="8" ry="5" stroke-dasharray="3 2.4"/><path d="M8 13.5c-1 2 0 4 2 5"/>',
    text: '<path d="M5 6V5h14v1M12 5v14M9 19h6"/>',
    image: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M20 16l-5-5-8 8"/>',
    shape: '<rect x="3.5" y="12" width="8" height="8" rx="1.5"/><circle cx="16.5" cy="7.5" r="4"/>',
    card: '<rect x="4" y="6" width="13" height="14" rx="2"/><path d="M8 3h10a2 2 0 0 1 2 2v12"/>',
    undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
    redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>',
    finger: '<path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V11"/><path d="M12 10.5V9a1.5 1.5 0 0 1 3 0v2"/><path d="M15 10.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-.5a6 6 0 0 1-5-2.7L4 15a1.5 1.5 0 0 1 2.4-1.8L9 15.5"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  };
  const svg = (d, extra = '') => `<svg class="mkc-ico" viewBox="0 0 24 24" ${extra}>${d}</svg>`;
  const GRIP = '<svg viewBox="0 0 10 16" width="10" height="16" fill="currentColor"><circle cx="2.5" cy="3" r="1.4"/><circle cx="7.5" cy="3" r="1.4"/><circle cx="2.5" cy="8" r="1.4"/><circle cx="7.5" cy="8" r="1.4"/><circle cx="2.5" cy="13" r="1.4"/><circle cx="7.5" cy="13" r="1.4"/></svg>';
  const SIZE_STEPS = [0.6, 1, 1.6];
  const MIN_ZOOM = 0.2, MAX_ZOOM = 6;
  // 存储明确拒绝、重试也不会成功的错误码；其余写入错误视为暂时的，稍后重试。
  const REJECTED = new Set(['CANVAS_READ_ONLY', 'NOT_FOUND', 'PERMISSION_DENIED', 'INVALID_DATA', 'CANVAS_QUOTA']);
  const RETRY_MIN = 2000, RETRY_MAX = 30000;
  const DOCK_KEY = 'memokeep.canvas.dock', PENS_KEY = 'memokeep.canvas.pens', FINGER_KEY = 'memokeep.canvas.finger';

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
    root.innerHTML = `
      <canvas class="mkc-dry"></canvas>
      <canvas class="mkc-wet"></canvas>
      <div class="mkc-zone" data-zone="top"></div><div class="mkc-zone" data-zone="bottom"></div>
      <div class="mkc-zone" data-zone="left"></div><div class="mkc-zone" data-zone="right"></div>
      <div class="mkc-toolbar mkc-glass">
        <span class="mkc-grip" title="拖动工具栏，吸附到四边">${GRIP}</span>
        <button class="mkc-tool on" data-tool="pen" title="笔（再点一次打开设置）">${svg(ICON.pen)}<span class="mkc-caret"></span></button>
        <button class="mkc-tool" data-tool="highlighter" title="荧光笔">${svg(ICON.highlighter)}</button>
        <button class="mkc-tool" data-tool="eraser" title="橡皮擦（再点一次打开设置）">${svg(ICON.eraser)}<span class="mkc-caret"></span></button>
        <button class="mkc-tool" data-soon title="套索（后续版本）">${svg(ICON.lasso)}</button>
        <span class="mkc-sep"></span>
        <button class="mkc-tool" data-soon title="文字（后续版本）">${svg(ICON.text)}</button>
        <button class="mkc-tool" data-soon title="图片（后续版本）">${svg(ICON.image)}</button>
        <button class="mkc-tool" data-soon title="图形与连线（后续版本）">${svg(ICON.shape)}</button>
        <button class="mkc-tool" data-soon title="插入卡片（后续版本）">${svg(ICON.card)}</button>
        <span class="mkc-sep"></span>
        <span class="mkc-group mkc-colors"></span>
        <span class="mkc-sep"></span>
        <span class="mkc-group mkc-sizes"></span>
      </div>
      <div class="mkc-corner mkc-corner-right">
        <button class="mkc-round mkc-glass mkc-finger" data-act="finger">${svg(ICON.finger)}</button>
        <button class="mkc-round mkc-glass" data-act="undo" title="撤销">${svg(ICON.undo)}</button>
        <button class="mkc-round mkc-glass" data-act="redo" title="重做">${svg(ICON.redo)}</button>
      </div>
      <div class="mkc-toast mkc-glass"></div>
      <div class="mkc-readonly mkc-glass">${svg(ICON.lock, 'style="width:16px;height:16px"')}<span>只读：免费版可写 3 张画布，这张不在其中</span></div>
      <div class="mkc-pop mkc-pen-pop">
        <h3 class="mkc-pop-title">钢笔</h3>
        <canvas class="mkc-preview"></canvas>
        <div class="mkc-types">${PEN_TYPES.map(t => `<button data-type="${t.key}">${svg(t.icon)}${t.name}</button>`).join('')}</div>
        <div class="mkc-sliders">
          <label class="mkc-row"><span>笔尖粗细<em data-v="size"></em></span><input type="range" data-s="size" min="0.6" max="16" step="0.1"></label>
          <label class="mkc-row" data-row="sens"><span>压力灵敏度<em data-v="sens"></em></span><input type="range" data-s="sens" min="0" max="1" step="0.01"></label>
          <label class="mkc-row"><span>笔尖扁平度<em data-v="flat"></em></span><input type="range" data-s="flat" min="0" max="1" step="0.01"></label>
          <label class="mkc-row" data-row="angle"><span>笔尖角度<em data-v="angle"></em></span><input type="range" data-s="angle" min="0" max="180" step="1"></label>
          <label class="mkc-row"><span>防抖<em data-v="stab"></em></span><input type="range" data-s="stab" min="0" max="1" step="0.01"></label>
        </div>
        <div class="mkc-menu"><div>手写转文字<span class="mkc-tag">规划中</span></div><div>公式识别与计算<span class="mkc-tag">规划中</span></div></div>
      </div>
      <div class="mkc-pop mkc-eraser-pop">
        <h3 class="mkc-pop-title">橡皮擦</h3>
        <div class="mkc-seg"><button data-mode="partial">局部擦除</button><button data-mode="stroke">整笔擦除</button></div>
        <div class="mkc-sliders"><label class="mkc-row"><span>大小<em data-v="esize"></em></span><input type="range" data-s="esize" min="4" max="60" step="1"></label></div>
        <label class="mkc-check">只擦荧光笔<input type="checkbox" data-s="hlOnly"></label>
        <p class="mkc-hint"></p>
      </div>
      <div class="mkc-zoom mkc-glass"><button data-act="zoom-out" title="缩小">−</button><span class="mkc-zoom-text">100%</span><button data-act="zoom-in" title="放大">＋</button></div>`;

    const $ = sel => root.querySelector(sel);
    const $$ = sel => Array.from(root.querySelectorAll(sel));
    const dry = $('.mkc-dry'), wet = $('.mkc-wet'), toolbar = $('.mkc-toolbar');
    const dctx = dry.getContext('2d'), wctx = wet.getContext('2d', { desynchronized: true });

    // ---------- 状态 ----------
    const view = { x: 0, y: 0, z: 1 };
    let dpr = 1, width = 0, height = 0;
    let tool = 'pen';
    const savedPens = readJson(PENS_KEY, {});
    const pens = Object.fromEntries(PEN_TYPES.map(t => [t.key, { ...t.def, ...(savedPens[t.key] || {}) }]));
    let penKey = PEN_TYPES.some(t => t.key === savedPens.current) ? savedPens.current : 'fountain';
    let color = COLORS.includes(savedPens.color) ? savedPens.color : COLORS[0];
    const eraser = { mode: 'partial', size: 16, hlOnly: false };
    let dock = readJson(DOCK_KEY, 'top');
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

    const type = () => PEN_TYPES.find(t => t.key === penKey);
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
          scheduleQuery(); drawDry();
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
    const savePens = () => writeJson(PENS_KEY, { ...pens, current: penKey, color });

    // ---------- 尺寸与坐标 ----------
    function resize() {
      const r = root.getBoundingClientRect();
      dpr = global.devicePixelRatio || 1;
      width = r.width; height = r.height;
      for (const c of [dry, wet]) { c.width = Math.round(width * dpr); c.height = Math.round(height * dpr); }
      layoutToolbar();
      drawDry(); drawWet(); scheduleQuery();
    }
    const local = e => { const r = root.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const toWorld = p => ({ x: (p.x - view.x) / view.z, y: (p.y - view.y) / view.z });
    const viewRect = () => ({ minX: -view.x / view.z, minY: -view.y / view.z, maxX: (width - view.x) / view.z, maxY: (height - view.y) / view.z });
    const contains = (a, b) => a && a.minX <= b.minX && a.minY <= b.minY && a.maxX >= b.maxX && a.maxY >= b.maxY;
    const toBounds = b => ({ minX: b[0], minY: b[1], maxX: b[2], maxY: b[3] });

    // ---------- 干墨层 ----------
    function drawPaper(ctx) {
      ctx.fillStyle = '#FFFDF8';
      ctx.fillRect(0, 0, width, height);
      const gap = 24 * view.z;
      if (gap < 9) return;
      ctx.fillStyle = '#D9D3C4';
      const ox = ((view.x % gap) + gap) % gap, oy = ((view.y % gap) + gap) % gap;
      for (let x = ox; x < width; x += gap) for (let y = oy; y < height; y += gap) ctx.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
    }
    let dryQueued = false;
    function drawDry() {
      if (dryQueued) return;
      dryQueued = true;
      requestAnimationFrame(() => {
        dryQueued = false;
        dctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawPaper(dctx);
        dctx.setTransform(dpr * view.z, 0, 0, dpr * view.z, dpr * view.x, dpr * view.y);
        for (const entry of visible) paintStroke(dctx, entry.path, entry.tool, entry.color);
        $('.mkc-zoom-text').textContent = `${Math.round(view.z * 100)}%`;
        report();
      });
    }
    async function toEntries(elements) {
      const rendered = await ink.render(elements.map(e => e.payload));
      return elements.map((element, i) => {
        const r = rendered[i];
        return r ? { element, path: polygonPath(r.polygon), tool: r.tool, color: r.color } : null;
      }).filter(Boolean);
    }
    function addEntries(entries) {
      for (const entry of entries) cache.set(entry.element.elementId, entry);
      visible = visible.concat(entries).sort((a, b) => byLayer(a.element, b.element));
    }
    function removeIds(ids) {
      const set = new Set(ids);
      for (const id of set) cache.delete(id);
      visible = visible.filter(e => !set.has(e.element.elementId));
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
      const fresh = await toEntries(elements.filter(e => !cache.has(e.elementId)));
      if (seq !== querySeq || busy || active) { if (seq === querySeq) scheduleQuery(); return; }
      const byId = new Map(fresh.map(e => [e.element.elementId, e]));
      const next = [];
      for (const element of elements) {
        const entry = cache.get(element.elementId) || byId.get(element.elementId);
        if (entry) next.push(entry);
      }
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
    let wetQueued = false;
    function drawWet() {
      if (wetQueued) return;
      wetQueued = true;
      requestAnimationFrame(() => {
        wetQueued = false;
        wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        wctx.clearRect(0, 0, width, height);
        wctx.setTransform(dpr * view.z, 0, 0, dpr * view.z, dpr * view.x, dpr * view.y);
        for (const s of committing) paintLive(s);
        if (active && !active.eraser) paintLive(active);
        if (tool === 'eraser' && hover && !readOnly) {
          wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          wctx.strokeStyle = 'rgba(47,107,222,.85)'; wctx.fillStyle = 'rgba(47,107,222,.06)'; wctx.lineWidth = 1.2;
          wctx.beginPath(); wctx.arc(hover.x, hover.y, eraser.size / 2, 0, Math.PI * 2); wctx.fill(); wctx.stroke();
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

    function beginStroke(e) {
      const pen = e.pointerType === 'pen';
      const input = { tilt: pen && Number.isFinite(e.altitudeAngle), azimuth: pen && Number.isFinite(e.azimuthAngle) };
      const config = tool === 'highlighter'
        ? { style: { ...HIGHLIGHTER, flags: HIGHLIGHTER.flags | (input.tilt ? FLAG.TILT : 0) | (input.azimuth ? FLAG.AZIMUTH : 0) }, gain: HIGHLIGHTER.gain, stabilization: HIGHLIGHTER.stabilization }
        : penStyle(type(), pens[penKey], color, input);
      active = { id: e.pointerId, start: e.timeStamp, raw: pointOf(e, e.timeStamp), shown: 0, path: null, predicted: [], ...config };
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
      s.done = true;
      s.predicted = [];
      committing.push(s);
      drawWet();
      const t0 = performance.now();
      enqueue(async () => {
        try {
          const strokes = await ink.commit(s.style, Float64Array.from(s.raw), s.gain, s.stabilization, 0.5 / view.z);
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
      active = { id: e.pointerId, eraser: true, last: p, circles: [p.x, p.y], added: new Map(), removed: new Map(), flushing: null };
      flushErase();
    }
    function extendErase(e) {
      const events = e.getCoalescedEvents?.() || [];
      for (const ce of events.length ? events : [e]) {
        const p = toWorld(local(ce)), a = active.last;
        // 两次事件之间按四分之一橡皮的间隔补点，快速划过也不漏擦。
        const step = Math.max(0.5, eraser.size / 4 / view.z), n = Math.max(1, Math.ceil(Math.hypot(p.x - a.x, p.y - a.y) / step));
        for (let i = 1; i <= n; i++) active.circles.push(a.x + (p.x - a.x) * i / n, a.y + (p.y - a.y) * i / n);
        active.last = p;
      }
      flushErase();
    }
    // 每次把攒下的圆一次发给 Worker；上一批没回来时先攒着。
    function flushErase(g = active) {
      if (!g?.eraser || g.flushing || !g.circles.length) return;
      const circles = Float64Array.from(g.circles);
      g.circles = [];
      const r = eraser.size / 2 / view.z;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let i = 0; i < circles.length; i += 2) {
        minX = Math.min(minX, circles[i]); maxX = Math.max(maxX, circles[i]);
        minY = Math.min(minY, circles[i + 1]); maxY = Math.max(maxY, circles[i + 1]);
      }
      const area = { minX: minX - r, minY: minY - r, maxX: maxX + r, maxY: maxY + r };
      const candidates = visible.filter(en => en.element.kind === 'stroke' && (!eraser.hlOnly || en.tool === TOOL.HIGHLIGHTER)
        && en.element.bounds.minX <= area.maxX && area.minX <= en.element.bounds.maxX && en.element.bounds.minY <= area.maxY && area.minY <= en.element.bounds.maxY);
      if (!candidates.length) return;
      const items = candidates.map(en => ({ id: en.element.elementId, bytes: en.element.payload }));
      const forget = id => {
        const entry = cache.get(id);
        if (g.added.has(id)) g.added.delete(id); else if (entry) g.removed.set(id, entry.element);
      };
      g.flushing = (async () => {
        if (eraser.mode === 'stroke') {
          const ids = await ink.hit(items, circles, r);
          ids.forEach(forget);
          removeIds(ids);
        } else {
          const changes = await ink.erase(items, circles, r);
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
      })().finally(() => { g.flushing = null; flushErase(g); });
    }
    function endErase() {
      const g = active;
      active = null;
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
      const copies = entry.removed.map(e => ({ ...e, elementId: uuidv7(), version: nextVersion() }));
      removeIds(entry.added.map(e => e.elementId));
      addEntries(await toEntries(copies));
      drawDry();
      await write(entry.added.map(e => ({ op: 'delete', elementId: e.elementId, version: nextVersion() })).concat(copies.map(element => ({ op: 'add', element }))));
      return { added: copies, removed: entry.added };
    }
    const undo = () => !readOnly && enqueue(async () => { const e = history.pop(); if (e) redoStack.push(await invert(e)); });
    const redo = () => !readOnly && enqueue(async () => { const e = redoStack.pop(); if (e) history.push(await invert(e)); });

    // ---------- 平移与缩放 ----------
    const touches = new Map();
    let pan = null, pinch = null;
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

    // ---------- 指针事件 ----------
    function onDown(e) {
      closePops();
      if (e.pointerType === 'pen' && fingerDraws && !fingerManual) setFingerDraws(false, false);
      stats.pointer = e.pointerType;
      try { wet.setPointerCapture(e.pointerId); } catch { /* 指针已失效时忽略，不影响书写 */ }
      const p = local(e);
      if (e.pointerType === 'touch') {
        touches.set(e.pointerId, p);
        if (touches.size === 2) {
          // 第二根手指落下：放弃用手指写的这一笔，改成双指缩放。
          if (active && !active.eraser && touches.has(active.id)) { active = null; drawWet(); }
          pan = null; pinch = pinchState();
          return;
        }
      }
      const drawing = tool === 'pen' || tool === 'highlighter' || tool === 'eraser';
      const fingerPans = e.pointerType === 'touch' && !fingerDraws;
      if (readOnly || !drawing || fingerPans || e.button === 1 || e.button === 2 || spaceDown) {
        pan = { id: e.pointerId, x: p.x, y: p.y };
        return;
      }
      if (active) return;
      if (tool === 'eraser') beginErase(e); else beginStroke(e);
    }
    function onMove(e) {
      const p = local(e);
      if (tool === 'eraser') { hover = p; if (!active) drawWet(); }
      if (e.pointerType === 'touch' && touches.has(e.pointerId)) {
        touches.set(e.pointerId, p);
        if (pinch && touches.size >= 2) {
          const now = pinchState();
          view.x += now.cx - pinch.cx; view.y += now.cy - pinch.cy;
          zoomAt(now.cx, now.cy, view.z * now.d / pinch.d);
          pinch = now;
          return;
        }
      }
      if (pan && e.pointerId === pan.id) {
        view.x += p.x - pan.x; view.y += p.y - pan.y; pan.x = p.x; pan.y = p.y;
        changedView();
        return;
      }
      if (!active || e.pointerId !== active.id) return;
      if (active.eraser) extendErase(e); else extendStroke(e);
    }
    function onUp(e) {
      touches.delete(e.pointerId);
      if (touches.size < 2) pinch = null;
      if (pan && e.pointerId === pan.id) { pan = null; return; }
      if (!active || e.pointerId !== active.id) return;
      if (e.type === 'pointercancel' && !active.eraser) { active = null; drawWet(); return; }
      if (active.eraser) endErase(); else endStroke();
    }
    wet.addEventListener('pointerdown', onDown);
    wet.addEventListener('pointermove', onMove);
    wet.addEventListener('pointerup', onUp);
    wet.addEventListener('pointercancel', onUp);
    wet.addEventListener('pointerleave', () => { hover = null; drawWet(); });
    wet.addEventListener('contextmenu', e => e.preventDefault());
    // iPad Safari：长按或连续点按会触发选中文字、放大镜和双击缩放。取消触摸的默认行为（不影响指针事件），
    // 并禁止画布内开始选中文字。
    wet.addEventListener('touchstart', e => e.preventDefault(), { passive: false });
    wet.addEventListener('touchmove', e => e.preventDefault(), { passive: false });
    root.addEventListener('selectstart', e => { if (!(e.target instanceof HTMLInputElement)) e.preventDefault(); });
    wet.addEventListener('dblclick', e => e.preventDefault());
    wet.addEventListener('wheel', e => {
      e.preventDefault();
      const p = local(e);
      if (e.ctrlKey || e.metaKey) zoomAt(p.x, p.y, view.z * Math.exp(-e.deltaY * 0.01));
      else { view.x -= e.deltaX; view.y -= e.deltaY; changedView(); }
    }, { passive: false });
    // Safari 的触控板捏合手势。
    let gestureZoom = 1;
    wet.addEventListener('gesturestart', e => { e.preventDefault(); gestureZoom = view.z; });
    wet.addEventListener('gesturechange', e => { e.preventDefault(); const p = local(e); zoomAt(p.x, p.y, gestureZoom * e.scale); });

    let spaceDown = false;
    // 快捷键只在画布上生效：焦点在画布里，或没有落在任何可编辑元素上（点画布后焦点在 body）。
    function onKey(e) {
      const target = e.target;
      const onCanvas = root.contains(target) || target === global.document?.body || target === global.document?.documentElement;
      if (!onCanvas || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target?.isContentEditable) return;
      if (e.code === 'Space') spaceDown = e.type === 'keydown';
      if (e.type !== 'keydown') return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
    }
    global.addEventListener('keydown', onKey);
    global.addEventListener('keyup', onKey);

    // ---------- 工具栏 ----------
    function renderSwatches() {
      $('.mkc-colors').innerHTML = COLORS.map(c => `<button class="mkc-swatch${c === color ? ' on' : ''}" data-color="${c}"><i style="background:${rgba(c)}"></i></button>`).join('');
      const base = type().def.size;
      $('.mkc-sizes').innerHTML = SIZE_STEPS.map((m, i) => {
        const v = +(base * m).toFixed(1);
        return `<button class="mkc-size${Math.abs(pens[penKey].size - v) < 0.05 ? ' on' : ''}" data-size="${v}"><i style="height:${2 + i * 2}px"></i></button>`;
      }).join('');
    }
    function selectTool(name) {
      tool = name;
      $$('[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === name));
      hover = null;
      drawWet();
    }
    function closePops() { $$('.mkc-pop').forEach(p => p.classList.remove('on')); }
    function openPop(pop, button) {
      closePops();
      pop.classList.add('on');
      const r = root.getBoundingClientRect(), b = button.getBoundingClientRect();
      const bx = b.left - r.left, by = b.top - r.top, pw = pop.offsetWidth, ph = pop.offsetHeight;
      let x, y;
      if (dock === 'top') { x = bx + b.width / 2 - 44; y = by + b.height + 14; }
      else if (dock === 'bottom') { x = bx + b.width / 2 - 44; y = by - 14 - ph; }
      else if (dock === 'left') { x = bx + b.width + 14; y = by - 40; }
      else { x = bx - 14 - pw; y = by - 40; }
      pop.style.left = `${Math.min(width - pw - 12, Math.max(12, x))}px`;
      pop.style.top = `${Math.min(height - ph - 12, Math.max(12, y))}px`;
    }
    function syncPenPop() {
      const t = type(), s = pens[penKey], pop = $('.mkc-pen-pop');
      pop.querySelector('.mkc-pop-title').textContent = t.name;
      pop.querySelectorAll('[data-type]').forEach(b => b.classList.toggle('on', b.dataset.type === penKey));
      for (const key of ['size', 'sens', 'flat', 'angle', 'stab']) pop.querySelector(`[data-s="${key}"]`).value = s[key];
      pop.querySelector('[data-v="size"]').textContent = s.size.toFixed(1);
      pop.querySelector('[data-v="sens"]').textContent = `${Math.round(s.sens * 100)}%`;
      pop.querySelector('[data-v="flat"]').textContent = s.flat < 0.02 ? '圆头' : `${Math.round(s.flat * 100)}%`;
      pop.querySelector('[data-v="angle"]').textContent = `${s.angle}°`;
      pop.querySelector('[data-v="stab"]').textContent = `${Math.round(s.stab * 100)}%`;
      pop.querySelector('[data-row="sens"]').hidden = !!t.fixed;
      pop.querySelector('[data-row="angle"]').hidden = s.flat < 0.02;
      drawPreview();
    }
    // 预览曲线用真实的笔迹核心计算，与写出来的完全一样。
    let previewSeq = 0;
    function drawPreview() {
      const c = $('.mkc-preview'), w = c.clientWidth, h = c.clientHeight;
      if (!w) return;
      const seq = ++previewSeq, pts = [];
      for (let i = 0; i <= 80; i++) {
        const t = i / 80;
        pts.push(30 + t * (w - 60), h / 2 - Math.sin(t * Math.PI * 2) * 20, 0.25 + 0.7 * Math.sin(t * Math.PI), 0, 0, i * 8);
      }
      const { style, gain, stabilization } = penStyle(type(), { ...pens[penKey], size: Math.min(pens[penKey].size * 1.6, 18) }, color);
      ink.preview(style, Float64Array.from(pts), gain, stabilization).then(polygon => {
        if (seq !== previewSeq) return;
        c.width = w * dpr; c.height = h * dpr;
        const ctx = c.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        paintStroke(ctx, polygonPath(polygon), style.tool, style.color);
      }, () => {});
    }
    function syncEraserPop() {
      const pop = $('.mkc-eraser-pop');
      pop.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === eraser.mode));
      pop.querySelector('[data-s="esize"]').value = eraser.size;
      pop.querySelector('[data-v="esize"]').textContent = `${eraser.size} pt`;
      pop.querySelector('[data-s="hlOnly"]').checked = eraser.hlOnly;
      pop.querySelector('.mkc-hint').textContent = eraser.mode === 'partial'
        ? '只擦掉橡皮经过的部分，笔画其余部分保持原样。'
        : '碰到哪一笔就删掉整笔，适合快速清掉写错的字。';
    }

    let suppressClick = false;
    toolbar.addEventListener('click', e => {
      if (suppressClick) { suppressClick = false; return; }
      const b = e.target.closest('button');
      if (!b || readOnly) return;
      if (b.dataset.color) { color = Number(b.dataset.color) >>> 0; savePens(); renderSwatches(); return; }
      if (b.dataset.size) { pens[penKey].size = Number(b.dataset.size); savePens(); renderSwatches(); return; }
      const name = b.dataset.tool;
      if (!name) return;
      const pops = { pen: ['.mkc-pen-pop', syncPenPop], eraser: ['.mkc-eraser-pop', syncEraserPop] };
      if (tool === name && pops[name]) {
        const pop = $(pops[name][0]);
        if (pop.classList.contains('on')) { pop.classList.remove('on'); return; }
        openPop(pop, b); pops[name][1]();
        return;
      }
      closePops();
      selectTool(name);
    });
    $('.mkc-pen-pop').addEventListener('click', e => {
      const b = e.target.closest('[data-type]');
      if (!b) return;
      penKey = b.dataset.type; savePens(); renderSwatches(); syncPenPop();
    });
    $('.mkc-pen-pop').addEventListener('input', e => {
      const key = e.target.dataset.s;
      if (!key) return;
      pens[penKey][key] = Number(e.target.value);
      savePens(); renderSwatches(); syncPenPop();
    });
    $('.mkc-eraser-pop').addEventListener('click', e => {
      const b = e.target.closest('[data-mode]');
      if (b) { eraser.mode = b.dataset.mode; syncEraserPop(); }
    });
    $('.mkc-eraser-pop').addEventListener('input', e => {
      if (e.target.dataset.s === 'esize') eraser.size = Number(e.target.value);
      if (e.target.dataset.s === 'hlOnly') eraser.hlOnly = e.target.checked;
      syncEraserPop();
    });
    root.addEventListener('click', e => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'finger') setFingerDraws(!fingerDraws, true);
      else if (act === 'undo') undo();
      else if (act === 'redo') redo();
      else if (act === 'zoom-in') zoomAt(width / 2, height / 2, view.z * 1.25);
      else if (act === 'zoom-out') zoomAt(width / 2, height / 2, view.z / 1.25);
    });

    // ---------- 工具栏拖动与吸附 ----------
    let drag = null;
    function nearestEdge(p) {
      const d = { top: p.y / height, bottom: (height - p.y) / height, left: (p.x / width) * 1.4, right: ((width - p.x) / width) * 1.4 };
      return Object.entries(d).sort((a, b) => a[1] - b[1])[0][0];
    }
    function layoutToolbar() {
      if (!width) return;
      toolbar.classList.toggle('vertical', dock === 'left' || dock === 'right');
      const w = toolbar.offsetWidth, h = toolbar.offsetHeight;
      let x, y;
      if (dock === 'top' || dock === 'bottom') {
        x = (width - w) / 2;
        y = dock === 'top' ? 18 : height - 18 - h;
        if (dock === 'top') {
          // 右上角留给撤销/重做，左上角留给宿主页面的按钮（返回、标题等，options.topLeftInset 给出宽度）。
          const left = Math.max(0, Number(options.topLeftInset?.()) || 0) + 12, right = width - w - 120;
          if (left <= right) x = Math.min(Math.max(x, left), right);
          else { x = Math.max(12, Math.min(x, right)); y = 18 + 44 + 12; }
        }
      } else {
        x = dock === 'left' ? 18 : width - 18 - w;
        y = Math.max(76, (height - h) / 2);
      }
      toolbar.style.left = `${Math.max(12, x)}px`;
      toolbar.style.top = `${Math.max(12, y)}px`;
    }
    const grip = $('.mkc-grip');
    grip.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation();
      grip.setPointerCapture(e.pointerId);
      closePops();
      const p = local(e);
      drag = { id: e.pointerId, ox: p.x - toolbar.offsetLeft, oy: p.y - toolbar.offsetTop, moved: false, hot: dock };
      toolbar.classList.add('dragging');
    });
    grip.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.id) return;
      const p = local(e);
      drag.moved = true;
      root.classList.add('mkc-docking');
      const hot = nearestEdge(p);
      if (hot !== drag.hot) {
        drag.hot = hot;
        // 靠近左右两侧时就切成竖排，松手前就能看到吸附后的样子。
        toolbar.classList.toggle('vertical', hot === 'left' || hot === 'right');
        drag.ox = grip.offsetLeft + grip.offsetWidth / 2;
        drag.oy = grip.offsetTop + grip.offsetHeight / 2;
      }
      $$('.mkc-zone').forEach(z => z.classList.toggle('hot', z.dataset.zone === hot));
      toolbar.style.left = `${p.x - drag.ox}px`;
      toolbar.style.top = `${p.y - drag.oy}px`;
    });
    function endDrag(e) {
      if (!drag || e.pointerId !== drag.id) return;
      if (drag.moved) { dock = drag.hot; writeJson(DOCK_KEY, dock); suppressClick = true; setTimeout(() => { suppressClick = false; }, 0); }
      drag = null;
      toolbar.classList.remove('dragging');
      root.classList.remove('mkc-docking');
      layoutToolbar();
    }
    grip.addEventListener('pointerup', endDrag);
    grip.addEventListener('pointercancel', endDrag);

    let toastTimer = 0;
    function toast(text) {
      const t = $('.mkc-toast');
      t.textContent = text;
      t.classList.add('on');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => t.classList.remove('on'), 1800);
    }
    function syncFinger() {
      const b = $('[data-act="finger"]');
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
      $$('.mkc-toolbar button, [data-act="undo"], [data-act="redo"], [data-act="finger"]').forEach(b => { b.disabled = readOnly || b.hasAttribute('data-soon'); });
      if (readOnly) { active = null; closePops(); drawWet(); }
    }

    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
    observer?.observe(root);
    global.addEventListener('resize', resize);
    renderSwatches();
    syncFinger();
    setReadOnly(readOnly);
    resize();

    return {
      setReadOnly,
      /** 宿主页面左上角的按钮宽度变了（例如改名）时调用，重新摆放顶部工具栏。 */
      relayout: () => layoutToolbar(),
      /** 等待所有排队中的写入完成（切换画布、关闭前调用）；有暂未写入的操作时再试一次。 */
      flush: () => { if (unsaved.length) { clearTimeout(retryTimer); enqueue(() => write([])); } return chain; },
      /** 还没写进存储的操作数。 */
      get unsavedCount() { return unsaved.length; },
      destroy() {
        observer?.disconnect();
        global.removeEventListener('resize', resize);
        global.removeEventListener('keydown', onKey);
        global.removeEventListener('keyup', onKey);
        clearTimeout(queryTimer);
        clearTimeout(toastTimer);
        clearTimeout(retryTimer);
        root.innerHTML = '';
        root.classList.remove('mkc', 'mkc-is-readonly');
      },
    };
  }

  NS.mountCanvasEditor = mountCanvasEditor;
})(typeof window !== 'undefined' ? window : globalThis);
