/**
 * 整板缩略图：把笔迹、图片预先画成一张小图，垫在干墨层下面。
 * 缩放、拖动时用这张图补上露出的内容。横线和网格单独绘制，避免缩略图放大后纸纹错位、变粗。
 *
 * 内容只在打开时从存储整板读一次；之后编辑器每次增删改元素都通知这里（put / remove），
 * 只重画变化的那一块。渲染好的条目也供编辑器加载视口时复用，同一笔不渲染两次。
 */
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const MAX_SIDE = 2048, PAINT_DELAY = 120, DENSE_PAGE = 512;

  const union = (a, b) => (!a ? b : !b ? a : { minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) });
  const overlaps = (a, b) => a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;

  /**
   * @param {object} o
   * @param {HTMLCanvasElement} o.canvas  屏幕上垫在干墨层下面的画布
   * @param {SVGSVGElement} [o.guides]   位于缩略图下的纸面和辅助线
   * @param {object} o.store, o.canvasId
   * @param {object} o.pages             canvas-pages.js 的页面集合
   * @param {() => object} o.paper       当前纸张
   * @param {(elements) => Promise<object[]>} o.render  把存储元素渲染成条目（编辑器的 toEntries）
   * @param {() => boolean} o.busy       书写时推迟重画
   * @param {() => void} [o.onReady]    手势开始后整板才可用时，通知编辑器补齐当前视口
   */
  function createOverview(o) {
    const preview = o.canvas;
    const entries = new Map(); // elementId -> 条目（与编辑器共用同一个对象）
    // 当前可写层的文字和便签交给 DOM，其余层按遮挡顺序绘入预览。
    const notes = new Map();
    const visible = e => !o.layers || o.layers.isVisible(e.element);
    const staticNote = e => o.layers && !o.layers.canEdit(e.element);
    const compare = (a, b) => (o.layers?.compare || NS.byLayer)(a.element, b.element);
    let coverage = null;
    let frame = null, dirty = null, full = true, timer = 0, loadingChanges = null, disposed = false;
    const c = preview.getContext('2d');
    preview.style.transformOrigin = '0 0';
    const getAsset = id => (typeof o.store.getAsset === 'function' ? o.store.getAsset(id) : null);

    function schedule(delay = PAINT_DELAY) {
      if (!coverage || timer) return;
      timer = setTimeout(() => {
        timer = 0;
        if (o.busy()) return schedule();
        const refresh = full;
        repaint();
        if (refresh) o.onReady?.();
      }, delay);
    }
    function mark(bounds) { if (bounds) { dirty = union(dirty, bounds); schedule(); } }
    function markAll() { full = true; schedule(); }
    function hide() {
      preview.style.visibility = 'hidden'; preview.style.transform = '';
      if (o.guides) { o.guides.style.visibility = 'hidden'; o.guides.style.transform = ''; }
    }

    function repaint() {
      const paper = o.paper();
      // 扩页、换纸或像素比变化统一由 relayout 通知，普通笔画无需排序全部页号并序列化纸张。
      if (full) {
        const b = o.pages.bounds();
        const w = b.maxX - b.minX, h = b.maxY - b.minY;
        // 密集单页在原有预览上按屏幕精度绘制，仍受边长上限约束，不另存整屏截图。
        const denseInk = o.pages.size === 1 && entries.size >= DENSE_PAGE && ![...entries.values()].some(e => e.image);
        const ratio = denseInk ? o.dpr?.() || 1 : 1;
        const scale = Math.min(ratio, MAX_SIDE / Math.max(w, h));
        const pw = Math.max(1, Math.round(w * scale)), ph = Math.max(1, Math.round(h * scale));
        if (preview.width !== pw) preview.width = pw;
        if (preview.height !== ph) preview.height = ph;
        preview.style.width = preview.width + 'px';
        preview.style.height = preview.height + 'px';
        const movePaper = o.guides && NS.createPaperPreview(o.guides, paper, o.pages, b);
        frame = { bounds: b, scale, ratio: scale === ratio ? ratio : 1, movePaper };
        if (!movePaper && o.guides) o.guides.style.visibility = 'hidden';
      }
      const area = full ? frame.bounds : dirty;
      full = false; dirty = null;
      if (!area) return;
      const { scale, ratio } = frame;
      const toPx = { x: -frame.bounds.minX * scale, y: -frame.bounds.minY * scale };
      // 只在变化区域内重画（多留 2px 防止边缘残影）：纸张底纹、页面裁剪，再按层级画与之相交的内容。
      const px = {
        x: Math.floor(area.minX * scale + toPx.x) - 2, y: Math.floor(area.minY * scale + toPx.y) - 2,
        w: Math.ceil((area.maxX - area.minX) * scale) + 4, h: Math.ceil((area.maxY - area.minY) * scale) + 4,
      };
      const world = { minX: (px.x - toPx.x) / scale, minY: (px.y - toPx.y) / scale, maxX: (px.x + px.w - toPx.x) / scale, maxY: (px.y + px.h - toPx.y) / scale };
      c.save();
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.beginPath(); c.rect(px.x, px.y, px.w, px.h); c.clip();
      c.clearRect(px.x, px.y, px.w, px.h);
      c.setTransform(scale, 0, 0, scale, toPx.x, toPx.y);
      c.beginPath();
      for (const p of o.pages.values()) { const q = o.pages.rect(p); c.rect(q.x, q.y, q.w, q.h); }
      c.clip();
      if (!frame.movePaper) {
        c.setTransform(ratio, 0, 0, ratio, 0, 0);
        if (NS.drawPaper) NS.drawPaper(c, paper, { x: toPx.x / ratio, y: toPx.y / ratio, z: scale / ratio }, preview.width / ratio, preview.height / ratio);
        else { c.fillStyle = paper.background; c.fillRect(0, 0, preview.width, preview.height); }
      }
      c.setTransform(scale, 0, 0, scale, toPx.x, toPx.y);
      const list = [...entries.values()].filter(e => overlaps(e.element.bounds, world) && visible(e));
      if (o.layers) for (const e of notes.values()) {
        if (overlaps(e.element.bounds, world) && visible(e) && staticNote(e)) list.push(e);
      }
      for (const e of list.sort(compare)) {
        if (e.path) NS.paintStroke(c, e.path, e.tool, e.color);
        else if (e.image) NS.drawCanvasImage(c, e.element.bounds, e.image, NS.decodeImage(e.image, () => mark(e.element.bounds), getAsset));
        else if (e.note) NS.paintLayerNote(c, e, o.ink, markAll);
      }
      c.restore();
    }

    return {
      /** 从存储整板读一次（打开画布、存储拒绝后重新加载时）。 */
      async load() {
        if (disposed) return;
        // 读取失败时继续走视口查询。零散的本地修改不能让旧快照重新成为完整预览。
        clearTimeout(timer);
        timer = 0;
        if (frame) hide();
        frame = coverage = dirty = null;
        entries.clear();
        notes.clear();
        // 只记录读取/解码期间修改过的 ID。迟到的整板快照不得复活删除项或覆盖新笔迹。
        const changed = new Set();
        loadingChanges = changed;
        try {
          const bounds = o.pages.bounds();
          const elements = await o.store.queryViewport(o.canvasId, bounds);
          if (changed !== loadingChanges) return;
          const rendered = await o.render(elements);
          if (changed !== loadingChanges) return;
          for (const e of rendered) {
            if (!e || changed.has(e.element.elementId)) continue;
            if (e.note) notes.set(e.element.elementId, e);
            else if (e.path || e.image) entries.set(e.element.elementId, e);
          }
          coverage = bounds;
          // 首张预览一旦解码完成就准备好，只有后续连续编辑才合并重绘。
          full = true;
          schedule(0);
        } catch (error) {
          if (loadingChanges === changed) global.MemoKeepDiagnostics?.record('canvas', error);
        } finally {
          if (loadingChanges === changed) loadingChanges = null;
        }
      },
      /** 已渲染、版本一致的条目（编辑器加载视口时复用）。 */
      get(id, version) { const e = entries.get(id) || notes.get(id); return e && e.element.version === version ? e : null; },
      // 缩小或拖到页边时，预取区常超过纸面。只要整张纸已加载，就不必为了桌面空白重新读库。
      covers(bounds) {
        if (!coverage || !overlaps(coverage, bounds)) return false;
        const b = o.pages.bounds();
        return coverage.minX <= b.minX && coverage.minY <= b.minY && coverage.maxX >= b.maxX && coverage.maxY >= b.maxY;
      },
      get ready() { return !!frame && !full; },
      // 只在横跨预取边界时查文字，不扫描整板笔迹，也不在手势中读取存储。
      notesIn(bounds) {
        if (!coverage) return null;
        const list = [];
        for (const e of notes.values()) if (overlaps(e.element.bounds, bounds) && visible(e) && !staticNote(e)) list.push(e);
        return list.sort(compare);
      },
      /** 快速拖出预取区时只补缺失的条目；停下后不传 cache，重建预取区。 */
      entriesIn(bounds, cache) {
        const list = [];
        for (const map of [entries, notes]) for (const [id, entry] of map) {
          if (overlaps(entry.element.bounds, bounds) && !cache?.has(id)) list.push(entry);
        }
        return list;
      },
      put(list) {
        for (const e of list) {
          if (!e || !(e.note || e.path || e.image)) continue;
          loadingChanges?.add(e.element.elementId);
          if (e.note) {
            const old = notes.get(e.element.elementId);
            notes.set(e.element.elementId, e);
            if (staticNote(e) || (old && staticNote(old))) markAll();
            continue;
          }
          const old = entries.get(e.element.elementId);
          entries.set(e.element.elementId, e);
          mark(union(old?.element.bounds, e.element.bounds));
        }
      },
      remove(ids) {
        for (const id of ids) {
          loadingChanges?.add(id);
          if (notes.has(id) && staticNote(notes.get(id))) markAll();
          notes.delete(id);
          const old = entries.get(id);
          if (old) { entries.delete(id); mark(old.element.bounds); }
        }
      },
      /** 页面或纸张变了：整张重画（不用重新读存储）。 */
      relayout: markAll,
      // 只允许逐像素搬运。图片解码、临时移动、局部重画或缩放不匹配时由干墨层重新绘制。
      copyPage(ctx, view, dpr, visible) {
        if (!frame || full || dirty || o.pages.size !== 1 ||
            entries.size < DENSE_PAGE || view.z !== 1 || frame.scale !== dpr || frame.ratio !== dpr) return false;
        const x = (view.x + frame.bounds.minX) * dpr, y = (view.y + frame.bounds.minY) * dpr;
        // 纸张网格按 CSS 像素取整，即使半个 CSS 像素的偏移也不能直接搬运。
        if (!Number.isInteger(view.x) || !Number.isInteger(view.y) || !Number.isInteger(x) || !Number.isInteger(y)) return false;
        let count = 0;
        for (const entry of visible) {
          if (entry.note) continue;
          if (!entry.path || entries.get(entry.element.elementId) !== entry) return false;
          if (frame.movePaper && NS.APPEARANCE?.[entry.tool]?.blend) return false;
          count++;
        }
        if (count !== entries.size) return false;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(preview, x, y);
        return true;
      },
      /** 直接变换已有预览，双指移动时不再清空并复制整屏像素。 */
      paint(view, cover) {
        if (!frame) return false;
        // 擦除后立刻缩小，不能让延迟重绘的旧笔迹从干墨层边缘露出。
        if (full) { hide(); return false; }
        const { bounds, scale } = frame;
        const x = view.x + bounds.minX * view.z, y = view.y + bounds.minY * view.z;
        // 干墨已覆盖全部可见纸面时，避免在手势首帧合成第二张大图。
        // 露出新区域后保持预览到松手，避免来回跨边缘反复切换。
        if (cover && preview.style.visibility !== 'visible') {
          const { dx, dy, ds, width, height } = cover;
          const right = view.x + bounds.maxX * view.z, bottom = view.y + bounds.maxY * view.z;
          if (dx <= Math.max(0, x) && dy <= Math.max(0, y) &&
              dx + width * ds >= Math.min(width, right) && dy + height * ds >= Math.min(height, bottom)) return true;
        }
        if (dirty) {
          clearTimeout(timer);
          timer = 0;
          repaint();
        }
        frame.movePaper?.(cover);
        preview.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${view.z / scale})`;
        preview.style.visibility = 'visible';
        return true;
      },
      hide,
      dispose() {
        disposed = true; clearTimeout(timer); coverage = loadingChanges = frame = null;
        entries.clear(); notes.clear();
        preview.width = preview.height = 0;
      },
    };
  }

  NS.createOverview = createOverview;
})(typeof window !== 'undefined' ? window : globalThis);
