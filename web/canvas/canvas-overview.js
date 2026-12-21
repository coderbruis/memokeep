/**
 * 整板缩略图：把全部页面和内容（笔迹、图片）预先画成一张小图，垫在干墨层下面。
 * 缩放、拖动时干墨层只做整体变换，露出来的区域由这张图补上：先略糊，松手重画后变清晰。
 *
 * 内容只在打开时从存储整板读一次；之后编辑器每次增删改元素都通知这里（put / remove），
 * 只重画变化的那一块。渲染好的条目也供编辑器加载视口时复用，同一笔不渲染两次。
 */
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const MAX_SIDE = 2048, PAINT_DELAY = 120;

  const union = (a, b) => (!a ? b : !b ? a : { minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) });
  const overlaps = (a, b) => a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;

  /**
   * @param {object} o
   * @param {HTMLCanvasElement} o.canvas  屏幕上垫在干墨层下面的画布
   * @param {object} o.store, o.canvasId
   * @param {object} o.pages             canvas-pages.js 的页面集合
   * @param {() => object} o.paper       当前纸张
   * @param {(elements) => Promise<object[]>} o.render  把存储元素渲染成条目（编辑器的 toEntries）
   * @param {() => boolean} o.busy       正在手势或书写时返回 true，推迟重画
   */
  function createOverview(o) {
    const preview = o.canvas;
    const entries = new Map(); // elementId -> 条目（与编辑器共用同一个对象）
    let frame = null, layoutSig = '', dirty = null, full = true, timer = 0, loadingChanges = null, disposed = false;
    const c = preview.getContext('2d');
    preview.style.transformOrigin = '0 0';
    const getAsset = id => (typeof o.store.getAsset === 'function' ? o.store.getAsset(id) : null);

    function schedule() {
      if (disposed || timer) return;
      timer = setTimeout(() => { timer = 0; if (o.busy()) schedule(); else repaint(); }, PAINT_DELAY);
    }
    function mark(bounds) { if (bounds) { dirty = union(dirty, bounds); schedule(); } }
    function markAll() { full = true; schedule(); }

    function repaint() {
      const paper = o.paper();
      const sig = `${o.pages.signature()}|${JSON.stringify(paper)}`;
      if (sig !== layoutSig || !frame) full = true;
      const b = o.pages.bounds();
      if (full) {
        const w = b.maxX - b.minX, h = b.maxY - b.minY, scale = Math.min(1, MAX_SIDE / Math.max(w, h));
        preview.width = Math.max(1, Math.round(w * scale));
        preview.height = Math.max(1, Math.round(h * scale));
        preview.style.width = preview.width + 'px';
        preview.style.height = preview.height + 'px';
        frame = { bounds: b, scale };
        layoutSig = sig;
      }
      const area = full ? b : dirty;
      full = false; dirty = null;
      if (!area) return;
      const { scale } = frame;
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
      c.setTransform(1, 0, 0, 1, 0, 0);
      if (NS.drawPaper) NS.drawPaper(c, paper, { x: toPx.x, y: toPx.y, z: scale }, preview.width, preview.height);
      else { c.fillStyle = paper.background; c.fillRect(0, 0, preview.width, preview.height); }
      c.setTransform(scale, 0, 0, scale, toPx.x, toPx.y);
      const list = [...entries.values()].filter(e => overlaps(e.element.bounds, world)).sort((x, y) => NS.byLayer(x.element, y.element));
      for (const e of list) {
        if (e.path) NS.paintStroke(c, e.path, e.tool, e.color);
        else if (e.image) NS.drawCanvasImage(c, e.element.bounds, e.image, NS.decodeImage(e.image, () => mark(e.element.bounds), getAsset));
      }
      c.restore();
    }

    return {
      /** 从存储整板读一次（打开画布、存储拒绝后重新加载时）。 */
      async load() {
        // 只记录读取/解码期间修改过的 ID。迟到的整板快照不得复活删除项或覆盖新笔迹。
        const changed = new Set();
        loadingChanges = changed;
        try {
          let elements;
          try { elements = await o.store.queryViewport(o.canvasId, o.pages.bounds()); } catch { return; }
          if (changed !== loadingChanges) return;
          const rendered = await o.render(elements);
          if (changed !== loadingChanges || disposed) return;
          for (const id of entries.keys()) if (!changed.has(id)) entries.delete(id);
          for (const e of rendered) {
            if (e && (e.path || e.image) && !changed.has(e.element.elementId)) entries.set(e.element.elementId, e);
          }
          markAll();
        } finally {
          if (loadingChanges === changed) loadingChanges = null;
        }
      },
      /** 已渲染、版本一致的条目（编辑器加载视口时复用）。 */
      get(id, version) { const e = entries.get(id); return e && e.element.version === version ? e : null; },
      put(list) {
        for (const e of list) {
          if (!e || !(e.path || e.image)) continue;
          loadingChanges?.add(e.element.elementId);
          const old = entries.get(e.element.elementId);
          entries.set(e.element.elementId, e);
          mark(union(old?.element.bounds, e.element.bounds));
        }
      },
      remove(ids) {
        for (const id of ids) {
          loadingChanges?.add(id);
          const old = entries.get(id);
          if (old) { entries.delete(id); mark(old.element.bounds); }
        }
      },
      /** 页面或纸张变了：整张重画（不用重新读存储）。 */
      relayout: markAll,
      /** 直接变换已有预览，双指移动时不再清空并复制整屏像素。 */
      paint(view) {
        if (!frame) return false;
        const { bounds, scale } = frame;
        const x = view.x + bounds.minX * view.z, y = view.y + bounds.minY * view.z;
        preview.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${view.z / scale})`;
        preview.style.visibility = 'visible';
        return true;
      },
      hide() { preview.style.visibility = 'hidden'; preview.style.transform = ''; },
      dispose() { disposed = true; clearTimeout(timer); loadingChanges = null; },
    };
  }

  NS.createOverview = createOverview;
})(typeof window !== 'undefined' ? window : globalThis);
