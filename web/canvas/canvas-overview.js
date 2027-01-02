/**
 * 整板缩略图：把笔迹、图片预先画成一张小图，垫在干墨层下面。
 * 缩放、拖动时用这张图补上露出的内容。横线和网格单独绘制，避免缩略图放大后纸纹错位、变粗。
 *
 * 打开时复用首屏，后台补齐其他区域；之后编辑器每次增删改元素都通知这里（put / remove），
 * 只重画变化的那一块。渲染好的条目也供编辑器加载视口时复用，同一笔不渲染两次。
 */
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const MAX_SIDE = 2048, PAINT_DELAY = 120, DENSE_PAGE = 512;

  const union = (a, b) => (!a ? b : !b ? a : { minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) });
  const overlaps = (a, b) => a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;

  // 从纸面矩形扣除首屏预取区。跨过边界的笔迹可能出现在多个结果中，解码前按 ID 去重。
  function remainingAreas(b, loaded) {
    if (!loaded || !overlaps(b, loaded)) return [b];
    const areas = [];
    if (b.minY < loaded.minY) areas.push({ ...b, maxY: loaded.minY });
    if (b.maxY > loaded.maxY) areas.push({ ...b, minY: loaded.maxY });
    const middle = { minY: Math.max(b.minY, loaded.minY), maxY: Math.min(b.maxY, loaded.maxY) };
    if (b.minX < loaded.minX) areas.push({ ...middle, minX: b.minX, maxX: loaded.minX });
    if (b.maxX > loaded.maxX) areas.push({ ...middle, minX: loaded.maxX, maxX: b.maxX });
    return areas;
  }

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
    // 当前层的美化字也绘入预览；DOM 只保留它的点击区以及可编辑便签。
    const notes = new Map(), mindMaps = new Map();
    const visible = e => (!o.layers || o.layers.isVisible(e.element)) &&
      !(e.path && o.isMindAnnotationHidden?.(e)) && !(e.map && o.editingMindMap?.(e));
    const staticNote = e => o.layers && !o.layers.canEdit(e.element);
    const paintedNote = e => e.note.handwriting || staticNote(e);
    const noteBounds = e => e.note.handwriting ? NS.wordBounds(e) : e.element.bounds;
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
        // 连续纸面的点阵和底色可以直接铺在预览背后。复制墨层时不带走旧倍率的点阵。
        const backdrop = !paper.template && (paper.kind === 'dots' || paper.kind === 'blank') &&
          entries.size + notes.size >= DENSE_PAGE && w * h === o.pages.size * NS.PAGE_W * NS.PAGE_H;
        preview.style.background = '';
        if (backdrop) {
          preview.style.backgroundColor = paper.background;
          if (paper.kind === 'dots' && paper.spacing * scale >= 3) {
            const css = NS.paperCss(paper, scale), gap = paper.spacing * scale;
            css.backgroundPosition = `${gap / 2 - b.minX * scale}px ${gap / 2 - b.minY * scale}px`;
            Object.assign(preview.style, css);
          }
        }
        frame = { bounds: b, scale, ratio: scale === ratio ? ratio : 1, movePaper, transparent: !!movePaper || backdrop };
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
      if (!frame.transparent) {
        c.setTransform(ratio, 0, 0, ratio, 0, 0);
        if (NS.drawPaper) NS.drawPaper(c, paper, { x: toPx.x / ratio, y: toPx.y / ratio, z: scale / ratio }, preview.width / ratio, preview.height / ratio);
        else { c.fillStyle = paper.background; c.fillRect(0, 0, preview.width, preview.height); }
      }
      c.setTransform(scale, 0, 0, scale, toPx.x, toPx.y);
      const list = [...entries.values()].filter(e => overlaps(e.element.bounds, world) && visible(e));
      for (const e of notes.values()) {
        if (paintedNote(e) && visible(e) && overlaps(noteBounds(e), world)) list.push(e);
      }
      for (const e of list.sort(compare)) {
        if (e.path) NS.paintStroke(c, e.path, e.tool, e.color);
        else if (e.image) NS.drawCanvasImage(c, e.element.bounds, e.image, NS.decodeImage(e.image, () => mark(e.element.bounds), getAsset));
        else if (e.note) NS.paintLayerNote(c, e, o.ink, markAll);
        else if (e.map) NS.paintLayerMindMap(c, e, o.ink, markAll, world);
      }
      c.restore();
    }

    return {
      /** 首屏已按本地待保存记录合并。完全覆盖纸面时无需再读取存储。 */
      async load(seed) {
        if (disposed) return;
        // 读取失败时继续走视口查询。零散的本地修改不能让旧快照重新成为完整预览。
        clearTimeout(timer);
        timer = 0;
        if (frame) hide();
        frame = coverage = dirty = null;
        entries.clear();
        notes.clear();
        mindMaps.clear();
        // 只记录读取/解码期间修改过的 ID。迟到的整板快照不得复活删除项或覆盖新笔迹。
        const changed = new Set(seed?.deleted);
        loadingChanges = changed;
        async function waitForInput() {
          while (changed === loadingChanges && o.busy()) await new Promise(r => setTimeout(r, 32));
        }
        function install(rendered) {
          for (const e of rendered) {
            if (!e || changed.has(e.element.elementId)) continue;
            if (e.note) notes.set(e.element.elementId, e);
            else if (e.path || e.image || e.map) entries.set(e.element.elementId, e);
            if (e.map) mindMaps.set(e.element.elementId, e);
          }
        }
        try {
          const bounds = o.pages.bounds();
          if (seed) install(seed.entries);
          for (const area of remainingAreas(bounds, seed?.bounds)) {
            if (seed) {
              await new Promise(requestAnimationFrame);
              await waitForInput();
            }
            if (changed !== loadingChanges) return;
            const elements = await o.store.queryViewport(o.canvasId, area);
            if (changed !== loadingChanges) return;
            let started = seed && performance.now();
            for (let i = 0; i < elements.length; i += 128) {
              // 便签、图片和缓存命中可能不经过 Worker。连续的微任务也要给输入和绘制留出时间。
              if (seed && performance.now() - started >= 6) {
                await new Promise(requestAnimationFrame);
                started = performance.now();
              }
              if (seed && o.busy()) await waitForInput();
              if (changed !== loadingChanges) return;
              const batch = elements.slice(i, i + 128).filter(({ elementId: id }) =>
                !changed.has(id) && !entries.has(id) && !notes.has(id));
              if (!batch.length) continue;
              const rendered = await o.render(batch);
              if (changed !== loadingChanges) return;
              install(rendered);
            }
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
      get hasNotes() { return notes.size > 0; },
      // 只在横跨预取边界时查文字，不扫描整板笔迹，也不在手势中读取存储。
      notesIn(bounds, skipWords = false) {
        if (!coverage) return null;
        const list = [];
        for (const e of notes.values()) {
          if (skipWords && e.note.handwriting) continue;
          if (overlaps(e.element.bounds, bounds) && visible(e) && !staticNote(e)) list.push(e);
        }
        return list.sort(compare);
      },
      // 编辑中的脑图不在缩略图里。快速平移时只查脑图，避免重扫整板笔迹。
      mindMapsIn(bounds) {
        if (!coverage) return null;
        const list = [];
        for (const e of mindMaps.values()) if (overlaps(e.element.bounds, bounds) && o.editingMindMap?.(e)) list.push(e);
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
          if (!e || !(e.note || e.path || e.image || e.map)) continue;
          loadingChanges?.add(e.element.elementId);
          if (e.note) {
            const old = notes.get(e.element.elementId);
            notes.set(e.element.elementId, e);
            if (staticNote(e) || (old && staticNote(old))) markAll();
            else if (e.note.handwriting || old?.note.handwriting) mark(union(old && noteBounds(old), noteBounds(e)));
            continue;
          }
          const old = entries.get(e.element.elementId);
          entries.set(e.element.elementId, e);
          // 编辑中的脑图由浮层接管，退出工具时统一重画。静态节点的阴影可能超出包围盒。
          if (e.map) {
            mindMaps.set(e.element.elementId, e);
            if (visible(e) || (old && visible(old))) markAll();
          } else mark(union(old?.element.bounds, e.element.bounds));
        }
      },
      remove(ids) {
        for (const id of ids) {
          loadingChanges?.add(id);
          const note = notes.get(id);
          if (note && staticNote(note)) markAll();
          else if (note?.note.handwriting) mark(noteBounds(note));
          notes.delete(id);
          const old = entries.get(id);
          if (old) {
            entries.delete(id);
            if (!old.map) mark(old.element.bounds);
            else {
              mindMaps.delete(id);
              if (visible(old)) markAll();
            }
          }
        }
      },
      /** 页面或纸张变了：整张重画（不用重新读存储）。 */
      relayout: markAll,
      // 缩小看整板时只复用透明墨层，纸纹和接缝仍由干墨层按当前倍率绘制。
      copyPage(ctx, view, dpr, visible) {
        if (!frame || full || dirty) return false;
        if (view.z <= NS.OVERVIEW_ZOOM) {
          if (!frame.transparent || frame.scale < view.z * dpr || visible.length < DENSE_PAGE ||
              visible.length !== entries.size + notes.size || !this.covers(frame.bounds)) return false;
          for (const e of visible) {
            const id = e.element.elementId;
            if (e.note) {
              if (!e.note.handwriting || notes.get(id) !== e) return false;
            } else if (!e.path || entries.get(id) !== e || NS.APPEARANCE?.[e.tool]?.blend) return false;
          }
          const { bounds, scale } = frame;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(preview, bounds.minX, bounds.minY, preview.width / scale, preview.height / scale);
          return true;
        }
        // 原倍率只允许逐像素搬运。
        if (o.pages.size !== 1 ||
            entries.size < DENSE_PAGE || view.z !== 1 || frame.scale !== dpr || frame.ratio !== dpr) return false;
        const x = (view.x + frame.bounds.minX) * dpr, y = (view.y + frame.bounds.minY) * dpr;
        // 分离纸纹时，笔迹对齐物理像素即可。预览中带纸纹时还需对齐 CSS 像素。
        if (!frame.movePaper && (!Number.isInteger(view.x) || !Number.isInteger(view.y))) return false;
        if (!Number.isInteger(x) || !Number.isInteger(y)) return false;
        let count = 0;
        for (const entry of visible) {
          if (entry.note) continue;
          if (!entry.path || entries.get(entry.element.elementId) !== entry) return false;
          if (frame.transparent && NS.APPEARANCE?.[entry.tool]?.blend) return false;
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
        entries.clear(); notes.clear(); mindMaps.clear();
        preview.width = preview.height = 0;
      },
    };
  }

  NS.createOverview = createOverview;
})(typeof window !== 'undefined' ? window : globalThis);
