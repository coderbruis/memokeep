(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});
  const liveLimit = NS.LIVE_INK_LIMIT = 144;
  // 湿墨中未被整笔轮廓覆盖的点单独补画。控制点、预测点和
  // 圆笔帽都落在这块区域内。保留上一帧的区域，预测点撤回时也要擦干净。
  function tailBounds(s) {
    const a = s.raw;
    const pad = Math.max(0.31, s.style.width);
    const b = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    for (let i = Math.max(0, (s.shown || 0) - 1) * 6; i < a.length; i += 6) include(b, a[i], a[i + 1]);
    for (const p of s.predicted || []) include(b, p.x, p.y);
    b.left -= pad; b.top -= pad; b.right += pad; b.bottom += pad;
    return b;
  }
  function include(b, x, y) {
    b.left = Math.min(b.left, x); b.top = Math.min(b.top, y);
    b.right = Math.max(b.right, x); b.bottom = Math.max(b.bottom, y);
  }
  // 闭合轮廓沿一侧到笔尖再折回。只跳过完全相同的边，不能假设
  // 防抖、去重或收尖总是只改变最后固定数量的点。
  function includeChanges(b, old, next) {
    if (old === next) return;
    const a = old || [], c = next || [];
    const n = Math.min(a.length, c.length);
    let head = 0, end = 0;
    while (head < n && a[head] === c[head] && a[head + 1] === c[head + 1]) head += 2;
    if (head === a.length && head === c.length) return;
    while (head + end < n && a[a.length - end - 2] === c[c.length - end - 2]
      && a[a.length - end - 1] === c[c.length - end - 1]) end += 2;
    for (const points of [a, c]) {
      if (!points.length) continue;
      for (let i = Math.max(0, head - 2); i < Math.min(points.length, points.length - end + 2); i += 2) {
        include(b, points[i], points[i + 1]);
      }
      if (!head || !end) {
        include(b, points[0], points[1]);
        include(b, points[points.length - 2], points[points.length - 1]);
      }
    }
  }

  function drawPaper(ctx, paper, view, width, height) {
    if (NS.drawPaper) return NS.drawPaper(ctx, paper, view, width, height);
    ctx.fillStyle = paper.background;
    ctx.fillRect(0, 0, width, height);
  }

  // 干墨和截图共用纸张、接缝和页面裁剪。返回时为世界坐标，后续内容仍受纸面裁剪。
  function paintPageSurface(ctx, paper, pages, view, width, height, k) {
    const darkDesk = NS.isDarkPaper?.(paper.background);
    // 桌面底色由最外层容器 .mkc 承担，dry 保持透明，只绘制可写纸张区域，避免 GPU 缩放时外层桌面跟着缩进。
    // 纸张投影
    ctx.setTransform(k * view.z, 0, 0, k * view.z, k * view.x, k * view.y);
    ctx.fillStyle = darkDesk ? 'rgba(0,0,0,.35)' : 'rgba(30,50,90,.08)';
    for (const p of pages.values()) {
      const q = pages.rect(p);
      ctx.fillRect(q.x + 2 / view.z, q.y + 4 / view.z, q.w, q.h);
    }
    // 在已拼好的纸面区域内裁剪并绘制纸张底纹、接缝细线，再绘制图片与笔迹（避免接缝线盖在图片上）
    ctx.beginPath();
    for (const p of pages.values()) { const q = pages.rect(p); ctx.rect(q.x, q.y, q.w, q.h); }
    ctx.clip();
    ctx.setTransform(k, 0, 0, k, 0, 0);
    drawPaper(ctx, paper, view, width, height);
    ctx.setTransform(k * view.z, 0, 0, k * view.z, k * view.x, k * view.y);
    // 相邻页接缝细线（画在纸面上、图片与笔迹下方）
    ctx.strokeStyle = darkDesk ? 'rgba(255,255,255,.12)' : 'rgba(120,135,160,.22)';
    ctx.lineWidth = 1 / view.z;
    ctx.beginPath();
    for (const p of pages.values()) {
      const q = pages.rect(p);
      if (pages.has(p.c + 1, p.r)) { ctx.moveTo(q.x + q.w, q.y); ctx.lineTo(q.x + q.w, q.y + q.h); }
      if (pages.has(p.c, p.r + 1)) { ctx.moveTo(q.x, q.y + q.h); ctx.lineTo(q.x + q.w, q.y + q.h); }
    }
    ctx.stroke();
  }
  NS.paintPageSurface = paintPageSurface;

  // 每一帧从编辑器读取最新视口、指针与图层，渲染器只维护帧调度。
  NS.createCanvasRenderer = function createCanvasRenderer(shared, scene) {
    const { paintStroke, rgba } = NS;
    const { dctx, wctx, dry, wet, pages, images, notes, tools, committing, erasing, report, placePageAdds } = scene;
    const pageRect = pages.rect;
    let dryFrame = null, dirtyArea = null;
    function canPatchDry() {
      if (scene.anchors.length || scene.aboveNotes?.width) return false;
      const { visible, layers } = shared;
      // 屏外便签可能刚进入预取区，前景画布还没分配。首次分层必须完整绘制两层。
      return !visible.some(e => e.map || (e.note && (!layers.canEdit(e.element) || layers.aboveActive(visible.at(-1).element))));
    }
    // 完整的一帧：干墨层加上便利贴、定位点、图片选框等随视图摆放的部分。
    function renderDryFrame(released = false, area = null) {
      const { gesture, zoomText } = scene;
      const { view, dpr } = shared;
      // 手势中：只重画干墨层并换基准；便利贴等 DOM 图层还在随手势变换，松手时（changedView）再按新视图摆。
      if (gesture.active) { gesture.repaint(); return; }
      // 笔迹增删和图片移动共用物理像素裁剪。定位点、静态便签阴影及双画布合成仍完整刷新。
      if (area && canPatchDry()) {
        paintDry(dpr, false, area);
        if (images.selected) images.renderSel();
        report();
        return;
      }
      if (released && gesture.holding) {
        refineDry();
      } else {
        if (gesture.holding) gesture.clearPreview();
        paintDry(dpr, released);
      }
      images.renderSel();
      drawAnchors(dctx);
      notes.render();
      notes.paintInk();
      shared.renderMindMap?.();
      zoomText.textContent = `${Math.round(view.z * 100)}%`;
      if (!gesture.active) placePageAdds();
      report();
    }
    function aboveContext() {
      const upper = scene.aboveNotes;
      if (upper.width !== dry.width) upper.width = dry.width;
      if (upper.height !== dry.height) upper.height = dry.height;
      return upper.getContext('2d');
    }
    // 只画干墨层（纸张、图片、笔迹）。k 是像素倍数：平时为 dpr，手势中途重画时更低（见 canvas-viewport.js）。
    function paintDry(k, released = false, area = null) {
      paintSteps(dctx, k, released, area).next();
    }
    // 同一条绘制路径保持笔序、混色和裁剪一致。只有松手后的离屏任务可以让出帧。
    function* paintSteps(dctx, k, released, area) {
      const { paper } = scene;
      const { view, visible } = shared;
      dctx.setTransform(1, 0, 0, 1, 0, 0);
      dctx.save();
      let x = 0, y = 0, rightPx = shared.width * k, bottomPx = shared.height * k;
      if (area) {
        // 先按物理像素取整再清除和裁剪，避免缩放后半透明图片边缘重复叠色。
        x = Math.max(0, Math.floor((area.minX * view.z + view.x) * k) - 2);
        y = Math.max(0, Math.floor((area.minY * view.z + view.y) * k) - 2);
        rightPx = Math.min(dry.width, Math.ceil((area.maxX * view.z + view.x) * k) + 2);
        bottomPx = Math.min(dry.height, Math.ceil((area.maxY * view.z + view.y) * k) + 2);
        if (rightPx <= x || bottomPx <= y) { dctx.restore(); return; }
        dctx.clearRect(x, y, rightPx - x, bottomPx - y);
        dctx.beginPath();
        dctx.rect(x, y, rightPx - x, bottomPx - y);
        dctx.clip();
      } else dctx.clearRect(0, 0, dry.width, dry.height);
      // 手势重画只使用缓冲区左上角，剩余区域会在继续缩小时进入视口。
      // 投影、笔迹和纸张必须使用相同的裁剪范围，范围外留给整板预览。
      if (k < shared.dpr) {
        dctx.beginPath();
        dctx.rect(0, 0, Math.round(shared.width * k), Math.round(shared.height * k));
        dctx.clip();
      }
      paintPageSurface(dctx, paper, pages, view, shared.width, shared.height, k);
      // 横线和方格预览只存内容。松手复用像素时也要先铺好当前倍率的纸张。
      // 美化字随普通笔迹缩放。当前层文本框、便利贴和编辑中的脑图仍由 DOM 显示。
      const upper = scene.aboveNotes;
      const editingMap = upper && visible.some(e => e.map && shared.editingMindMap?.(e));
      const annotation = e => editingMap && NS.isMindAnnotation(e.element) &&
        shared.layers.canEdit(e.element) && !shared.isMindAnnotationHidden?.(e);
      const split = upper && visible.length && (
        (shared.layers.aboveActive(visible.at(-1).element) && (editingMap || visible.some(e =>
          e.note && !e.note.handwriting && shared.layers.canEdit(e.element)))) ||
        (editingMap && visible.some(annotation)));
      if (!split && upper?.width) upper.width = upper.height = 0;
      const moving = shared.selectionMove;
      if (!moving && !split && !area && (released || view.z <= NS.OVERVIEW_ZOOM) &&
          scene.overview?.copyPage?.(dctx, view, k, visible)) {
        dctx.restore();
        return;
      }
      // visible 还包含四周预取的半屏，放大后可能保留整板。留出抗锯齿边缘再剔除屏外项。
      const left = (x / k - view.x - 2) / view.z, top = (y / k - view.y - 2) / view.z;
      const right = (rightPx / k - view.x + 2) / view.z, bottom = (bottomPx / k - view.y + 2) / view.z;
      let plainColor = null;
      let ctx = dctx, foreground;
      if (split) {
        foreground = aboveContext();
        foreground.clearRect(0, 0, upper.width, upper.height);
        foreground.save();
        foreground.beginPath();
        foreground.rect(0, 0, Math.round(shared.width * k), Math.round(shared.height * k));
        foreground.clip();
        foreground.setTransform(k * view.z, 0, 0, k * view.z, k * view.x, k * view.y);
        foreground.beginPath();
        for (const p of pages.values()) { const q = pageRect(p); foreground.rect(q.x, q.y, q.w, q.h); }
        foreground.clip();
      }
      const sliced = dctx !== scene.dctx;
      let count = 0, deadline = sliced ? performance.now() + 4 : 0;
      for (const entry of visible) {
        if (sliced && (++count & 31) === 0 && performance.now() >= deadline) {
          yield;
          deadline = performance.now() + 4;
        }
        const b = entry.note?.handwriting ? NS.wordBounds(entry) : (entry.image && images.boundsOf?.(entry) || entry.element.bounds);
        const moved = moving?.ids.has(entry.element.elementId);
        const parts = moved && moving.wordParts?.get(entry.element.elementId);
        const dx = moved ? moving.dx : 0, dy = moved ? moving.dy : 0;
        if (!parts && b && (b.maxX + dx < left || b.minX + dx > right || b.maxY + dy < top || b.minY + dy > bottom)) continue;
        if (entry.path && shared.isMindAnnotationHidden?.(entry)) continue;
        if (foreground && ctx === dctx && (shared.layers.aboveActive(entry.element) || annotation(entry))) {
          ctx = foreground;
          plainColor = null;
        }
        // 分片仍共用原件 ID。原位字和移动字可能分别在视口两侧，不能按平移后的整词剔除。
        if (parts) {
          for (const part of parts.kept) NS.paintLayerNote(ctx, part, shared.ink, drawDry);
          ctx.save();
          ctx.translate(dx, dy);
          for (const part of parts.picked) NS.paintLayerNote(ctx, part, shared.ink, drawDry);
          ctx.restore();
          continue;
        }
        if (moved) ctx.translate(dx, dy);
        // 普通笔只需切换颜色。逐笔填充，保留交叉处的透明度；特殊笔与图片自行保存、恢复状态。
        if (entry.path && !NS.APPEARANCE[entry.tool]) {
          if (plainColor !== entry.color) {
            plainColor = entry.color;
            ctx.fillStyle = rgba(plainColor);
          }
          ctx.fill(entry.path);
        } else if (entry.path) paintStroke(ctx, entry.path, entry.tool, entry.color);
        else if (entry.image) NS.drawCanvasImage(ctx, b, entry.image, NS.decodeImage(entry.image, drawDry, images.getAsset));
        else if (entry.note && (entry.note.handwriting || (shared.layers && !shared.layers.canEdit(entry.element)))) {
          NS.paintLayerNote(ctx, entry, shared.ink, drawDry);
        } else if (entry.map && !shared.editingMindMap?.(entry)) {
          NS.paintLayerMindMap(ctx, entry, shared.ink, drawDry, { minX: left, minY: top, maxX: right, maxY: bottom });
        }
        if (moved) ctx.translate(-dx, -dy);
      }
      foreground?.restore();
      dctx.restore();
    }
    // 松手后保留变换中的末帧，只分配一个视口的临时缓冲。新的手势直接接手末帧。
    let refineFrame = null, buffer = null;
    function cancelRefine() {
      if (refineFrame !== null) cancelAnimationFrame(refineFrame);
      refineFrame = null;
      if (buffer) buffer.width = buffer.height = 0;
      buffer = null;
    }
    function refineDry() {
      let steps;
      function next() {
        refineFrame = null;
        if (!scene.gesture.holding || disposed) { cancelRefine(); return; }
        if (!steps) {
          buffer = document.createElement('canvas');
          buffer.width = dry.width;
          buffer.height = dry.height;
          const ctx = buffer.getContext('2d');
          if (!ctx) { cancelRefine(); renderDryFrame(); return; }
          steps = paintSteps(ctx, shared.dpr, true, null);
        }
        if (!steps.next().done) {
          refineFrame = requestAnimationFrame(next);
          return;
        }
        dctx.setTransform(1, 0, 0, 1, 0, 0);
        dctx.clearRect(0, 0, dry.width, dry.height);
        dctx.drawImage(buffer, 0, 0);
        scene.gesture.clearPreview();
        cancelRefine();
      }
      refineFrame = requestAnimationFrame(next);
    }
    function drawDryIncremental(entries) {
      const { view, dpr } = shared;
      // 轮廓就绪时滚轮或触控板也可能正在变换图层，此时由手势统一更新绘制基准。
      if (!entries?.length || scene.gesture.active || scene.gesture.holding || crossesAnchor(entries)) { drawDry(); return; }
      if (dryFrame !== null) {
        if (dirtyArea) for (const entry of entries) drawDryArea(entry.element.bounds);
        return;
      }
      // 同一笔的所有分段共用 z。编辑时直接追加批注到上层，避免每次抬笔重绘整张脑图。
      const above = scene.aboveNotes && NS.isMindAnnotation?.(entries[0].element) &&
        shared.visible.some(e => e.map && shared.editingMindMap?.(e));
      const ctx = above ? aboveContext() : dctx;
      ctx.save();
      ctx.setTransform(dpr * view.z, 0, 0, dpr * view.z, dpr * view.x, dpr * view.y);
      ctx.beginPath();
      for (const p of pages.values()) { const q = pageRect(p); ctx.rect(q.x, q.y, q.w, q.h); }
      ctx.clip();
      for (const entry of entries) {
        if (entry.path && !shared.isMindAnnotationHidden?.(entry)) paintStroke(ctx, entry.path, entry.tool, entry.color);
      }
      ctx.restore();
      report();
    }
    function drawDry() {
      dirtyArea = null;
      queueDry();
    }
    function drawDryArea(from, to = from) {
      if (scene.gesture.holding) { drawDry(); return; }
      // 此帧若已安排完整重绘，局部刷新不能将它降级。
      if (dryFrame !== null && !dirtyArea) return;
      const b = dirtyArea || from;
      dirtyArea = {
        minX: Math.min(b.minX, from.minX, to.minX), minY: Math.min(b.minY, from.minY, to.minY),
        maxX: Math.max(b.maxX, from.maxX, to.maxX), maxY: Math.max(b.maxY, from.maxY, to.maxY),
      };
      queueDry();
    }
    function queueDry() {
      cancelRefine();
      if (disposed || dryFrame !== null) return;
      dryFrame = requestAnimationFrame(() => {
        const area = dirtyArea;
        dirtyArea = null;
        dryFrame = null;
        renderDryFrame(false, area);
      });
    }
    function flushDry() {
      cancelRefine();
      if (dryFrame !== null) cancelAnimationFrame(dryFrame);
      dryFrame = null;
      dirtyArea = null;
      if (!disposed) renderDryFrame(true);
    }
    let wetFrame = null, previous = null, batch = null, polish = null, disposed = false;
    let wetEmpty = false, wetMoved = false;
    // 仅长笔需要定期重算前缀。有同步笔尖时减少整笔传输，停笔仍在下一次空闲帧补齐。
    const prefixInterval = 80;
    const previewInterval = 24;
    let nextPreviewAt = 0;

    function cancelTip() {
      if (batch) cancelAnimationFrame(batch.frame);
      if (polish !== null) cancelAnimationFrame(polish);
      batch = null;
      polish = null;
    }

    // 首次移动不等 Worker 或下一帧。同一任务的后续点在微任务中合并，
    // 帧边界前其他任务追加的点统一在帧回调中补齐，不丢弃真实输入。
    function moveTip() {
      const s = shared.active;
      if (!s || s.eraser || disposed) return;
      if (polish !== null) { cancelAnimationFrame(polish); polish = null; }
      const first = !s.moved;
      if (first) {
        s.moved = true;
        nextPreviewAt = 0;
        renderTip(s);
      }
      if (batch?.stroke === s) return;
      cancelTip();
      // 直线移动只替换终点，不能用采样数量判断本帧是否需要刷新。
      const revision = () => s.style.straight ? s.lastMove : s.raw.length;
      const pending = batch = { stroke: s, painted: first ? revision() : 0 };
      const flush = () => {
        if (batch !== pending || shared.active !== s) return;
        if (pending.painted !== revision()) renderTip(s);
        pending.painted = revision();
        if (s.inflight || s.shown * 6 === s.raw.length || s.tip?.full) return;
        const now = performance.now();
        if (now >= nextPreviewAt || (s.tip && s.raw.length / 6 - s.shown >= liveLimit / 2)) {
          nextPreviewAt = now + (s.tip ? prefixInterval : previewInterval);
          scene.requestPreview();
        }
      };
      pending.frame = requestAnimationFrame(() => {
        if (batch !== pending) return;
        if (pending.painted !== revision()) flush();
        batch = null;
        if (!s.inflight && (s.shown * 6 < s.raw.length || previous?.polygon !== s.polygon)) previewReady(s);
      });
      queueMicrotask(flush);
    }

    // 连写时由下次局部绘制带上准确轮廓。停笔时补画最后一次回包。
    function previewReady(s) {
      // 帧内回包由当前批次接管。等一个没有新输入的帧再单独补画，
      // 避免先画上一批的轮廓、紧接着又为新点清掉它。
      if (disposed || s !== shared.active || batch || polish !== null) return;
      polish = requestAnimationFrame(() => {
        polish = null;
        if (s !== shared.active || disposed) return;
        if (s.shown * 6 < s.raw.length) {
          scene.requestPreview();
        } else if (previous?.polygon !== s.polygon) renderTip(s);
      });
    }

    // 小笔画可以一次清掉其完整旧范围，直接画新笔画，省掉裁剪状态和轮廓逐边比较。
    // 长笔画仍按笔尖更新，避免为这条捷径再扫描一遍大轮廓。
    function compactBounds(tail, polygon) {
      if (!polygon) return tail;
      if (polygon.length > 1024) return null;
      let { left, right, top, bottom } = tail;
      for (let i = 0; i < polygon.length; i += 2) {
        const x = polygon[i], y = polygon[i + 1];
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
      return { left, right, top, bottom };
    }

    function snapshot(s, underlay) {
      const { view, width, height, dpr } = shared;
      const tail = tailBounds(s);
      if (s.tip) {
        const points = s.tip.polygon;
        for (let i = 0; i < points.length; i += 2) include(tail, points[i], points[i + 1]);
      }
      return { stroke: s, x: view.x, y: view.y, z: view.z, dpr, width, height,
        polygon: s.polygon, samples: s.raw.length, tail, bounds: compactBounds(tail, s.polygon), underlay };
    }

    // 同步工作有上限。短笔直接生成与提交相同的轮廓，长笔复用 Worker 前缀，
    // 只对未显示的点和预测点计算末段。预测点与断头标记均不写入原始采样。
    const scratch = new Float64Array((liveLimit + 2) * 6);
    function prepareLive(s) {
      const preview = scene.ink?.livePreview;
      if (!preview) return;
      const raw = s.raw, count = raw.length / 6;
      const predicted = s.predicted || [];
      // 已经全部交给后台的长笔由正式轮廓接管收锋，不在抬笔时同步重算整笔。
      const finish = s.finishTip && (count <= liveLimit || s.shown < count);
      if (!finish && s.shown === count && !predicted.length) { s.tip = null; return; }
      const start = count <= liveLimit ? 0 : Math.max(0, s.shown - 1);
      const length = count - start;
      s.tip = null;
      // 点线、虚线需要从起点累计间距，不能从临时笔尖重新起算。
      if ((start && s.style.pattern) || length > liveLimit || predicted.length > 2) return;
      // 续写只带少量真实历史来延续压感、速度，WASM 不会将历史重复画入尾段。
      const history = start && s.style.penInput && !s.style.streamline ? Math.min(start, 6, liveLimit - length) : 0;
      const samples = length + history;
      if (start === 0) scratch.set(raw);
      else for (let i = 0; i < samples * 6; i++) scratch[i] = raw[(start - history) * 6 + i];
      for (let i = 0; i < predicted.length; i++) {
        const offset = (samples + i) * 6;
        scratch.copyWithin(offset, offset - 6, offset);
        scratch[offset] = predicted[i].x;
        scratch[offset + 1] = predicted[i].y;
        if (predicted[i].t != null) scratch[offset + 5] = predicted[i].t;
      }
      // 格式中的 cut_start 让连接处不再收尖。
      const style = start || finish || (predicted.length && s.style.penInput) ? {
        ...s.style, flags: start ? s.style.flags | NS.FLAG.CUT_START : s.style.flags,
        finished: !!finish, history, predicted: predicted.length,
      } : s.style;
      const polygon = preview({ op: 'preview', style, gain: s.gain, stabilization: s.stabilization,
        minDistance: s.tolerance, points: scratch.subarray(0, (samples + predicted.length) * 6) });
      if (!polygon?.length) return;
      const path = NS.polygonPath(polygon);
      if (!start && !predicted.length) {
        s.finishTip = false;
        s.polygon = polygon;
        s.path = path;
        s.shown = count;
      } else {
        s.tip = { polygon, path, full: !start };
      }
    }

    function sameViewport(prev) {
      const { view, width, height, dpr } = shared;
      return prev && prev.dpr === dpr && prev.width === width && prev.height === height &&
        prev.x === view.x && prev.y === view.y && prev.z === view.z;
    }

    function renderTip(s) {
      const prev = previous;
      const underlay = prev?.underlay;
      if (wetFrame !== null || prev?.stroke !== s || !sameViewport(prev) ||
          erasing.size || scene.hover || committing.length !== (underlay?.length || 0) ||
          underlay?.some((entry, i) => entry.stroke !== committing[i])) {
        if (wetFrame !== null) cancelAnimationFrame(wetFrame);
        renderWetFrame(false);
        return;
      }
      updateTip(s, prev);
    }
    function updateTip(s, prev) {
      const { view, width, height } = shared;
      const { underlay } = prev;
      prepareLive(s);
      const next = snapshot(s, underlay);
      const old = prev.bounds;
      const compact = !underlay && old && (old.right - old.left) * (old.bottom - old.top) * view.z ** 2 <= width * height / 16;
      const b = compact ? old : { ...prev.tail };
      if (!compact) {
        include(b, next.tail.left, next.tail.top);
        include(b, next.tail.right, next.tail.bottom);
        includeChanges(b, prev.polygon, next.polygon);
      }
      previous = next;
      repaintWetArea(b, underlay, s, compact);
    }
    function repaintWetArea(b, underlay, tip, compact = false) {
      const { view, dpr } = shared;
      // 按物理像素对齐裁剪，外扩两像素保留抗锯齿边缘。先清再画，
      // 自交线、半透明笔和纹理笔的重叠区域不会被重复叠色。
      const k = dpr * view.z, tx = dpr * view.x, ty = dpr * view.y;
      const x = Math.max(0, Math.floor(b.left * k + tx) - 2);
      const y = Math.max(0, Math.floor(b.top * k + ty) - 2);
      const w = Math.min(wet.width, Math.ceil(b.right * k + tx) + 2) - x;
      const h = Math.min(wet.height, Math.ceil(b.bottom * k + ty) + 2) - y;
      // 旧笔画可能完全在屏外，新笔尖仍可能进入视口。
      const visible = w > 0 && h > 0;
      if (!compact && !visible) return;
      if (!compact) wctx.save();
      try {
        wctx.setTransform(1, 0, 0, 1, 0, 0);
        if (!compact) {
          wctx.beginPath();
          wctx.rect(x, y, w, h);
          wctx.clip();
        }
        if (visible) wctx.clearRect(x, y, w, h);
        wctx.setTransform(k, 0, 0, k, tx, ty);
        // 待提交的笔画已定型。只在裁剪区内按原顺序补回底层，避免半透明笔反复叠色。
        if (underlay) for (const { stroke, bounds } of underlay) {
          if (bounds && (bounds.right * k + tx < x - 2 || bounds.left * k + tx > x + w + 2 ||
              bounds.bottom * k + ty < y - 2 || bounds.top * k + ty > y + h + 2)) continue;
          paintLive(stroke);
        }
        if (tip) paintLive(tip);
      } finally { if (!compact) wctx.restore(); }
    }

    // 保存落后于连写时，已抬笔的轮廓固定不动。只处理新落笔、最后一个采样点
    // 和队首交接，预览变化、取消或顺序不符时仍由完整湿墨帧接管。
    function updateQueue(last, active) {
      const base = last.underlay || [];
      const top = active || committing.at(-1);
      const count = committing.length - (active ? 0 : 1);
      if (active && last.stroke === committing.at(-1) && base.length === count - 1 &&
          base.every((entry, i) => entry.stroke === committing[i])) {
        const { view, dpr } = shared;
        wctx.setTransform(dpr * view.z, 0, 0, dpr * view.z, dpr * view.x, dpr * view.y);
        prepareLive(active);
        paintLive(active);
        previous = snapshot(active, [...base, { ...last, underlay: null }]);
        return true;
      }
      if (last.stroke !== top) return false;
      if (!active && base.length === count && base.every((entry, i) => entry.stroke === committing[i])) {
        updateTip(top, last);
        return true;
      }
      if (base.length !== count + 1 || !base[0].bounds || last.samples !== top.raw.length ||
          last.polygon !== top.polygon || base.some((entry, i) => i && entry.stroke !== committing[i - 1])) return false;
      const remaining = base.slice(1);
      repaintWetArea(base[0].bounds, [...remaining, last]);
      previous = { ...last, underlay: remaining.length ? remaining : null };
      return true;
    }

    function disposeWet() {
      disposed = true;
      cancelRefine();
      cancelTip();
      if (dryFrame !== null) cancelAnimationFrame(dryFrame);
      dryFrame = null;
      if (wetFrame !== null) cancelAnimationFrame(wetFrame);
      wetFrame = previous = null;
    }
    // 手势期间待提交的笔画跟随纸张移动，沿用上次绘制的像素，不逐帧重放队列。
    function moveWet() {
      if (!committing.length || !previous) return;
      const { x, y, z } = shared.view;
      const scale = z / previous.z;
      wet.style.transform = `translate3d(${x - previous.x * scale}px,${y - previous.y * scale}px,0) scale(${scale})`;
      wetMoved = true;
    }
    function renderWetFrame(preview = true) {
      if (wetMoved) { wet.style.transform = ''; wetMoved = false; }
      const last = previous;
      previous = null;
      const { hover } = scene;
      const { active, width, height, view, dpr, readOnly } = shared;
      wetFrame = null;
      // 抬笔及落库常常在同一帧内相继到达。单笔且视口未变时，仅清掉上一笔的占用区域。
      const writing = !hover && !erasing.size && !active?.eraser;
      const single = writing && (active ? !committing.length : committing.length <= 1);
      if (writing && (!single || last?.underlay) && sameViewport(last) && updateQueue(last, active)) return;
      if (single && last?.bounds && !last.underlay && sameViewport(last)) {
        // 最后一批已经是同一条精确路径，抬笔没有新坐标时保留原像素，直到干墨接管。
        const pending = committing[0];
        if (pending && last.stroke === pending && last.polygon && pending.polygon === last.polygon &&
            pending.shown * 6 === pending.raw.length && !pending.tip && !pending.finishTip) {
          previous = last;
          return;
        }
        const b = last.bounds, k = dpr * view.z;
        const x = Math.floor(k * b.left + dpr * view.x) - 2, y = Math.floor(k * b.top + dpr * view.y) - 2;
        wctx.setTransform(1, 0, 0, 1, 0, 0);
        wctx.clearRect(x, y, Math.ceil(k * b.right + dpr * view.x) + 2 - x, Math.ceil(k * b.bottom + dpr * view.y) + 2 - y);
      } else if (!wetEmpty) {
        wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        wctx.clearRect(0, 0, width, height);
      }
      // 上笔落库或取消后湿墨已清空，平移和下一次落笔无需再清整屏。
      wetEmpty = !active && !committing.length && !erasing.size && !hover;
      if (wetEmpty) return;
      wctx.setTransform(dpr * view.z, 0, 0, dpr * view.z, dpr * view.x, dpr * view.y);
      for (const s of committing) { prepareLive(s); paintLive(s); }
      if (writing && !active && committing.length) previous = snapshot(committing.at(-1),
        single ? null : committing.slice(0, -1).map(s => snapshot(s)));
      if (active && !active.eraser) {
        prepareLive(active);
        paintLive(active);
        if (!erasing.size && !hover) previous = snapshot(active, committing.length ? committing.map(s => snapshot(s)) : null);
        if (preview && !active.tip?.full && (!scene.ink?.livePreview || active.shown * 6 !== active.raw.length)) scene.requestPreview();
      }
      // 橡皮擦：Worker 还没算完的擦除轨迹先用纸色盖住，擦除立刻可见，算完后换成真实结果。
      // 用纸（底色加辅助线）盖，辅助线不会被抹掉；「只擦荧光笔」时普通笔画不能先被盖住，不做预览。
      for (const g of erasing) if (!g.noteId && g.trail.length && g.settings.mode === 'partial' && !g.hlOnly) {
        wctx.save();
        wctx.beginPath();
        for (let i = 0; i < g.trail.length; i += 2) { const r = g.trailRadii[i / 2]; wctx.moveTo(g.trail[i] + r, g.trail[i + 1]); wctx.arc(g.trail[i], g.trail[i + 1], r, 0, Math.PI * 2); }
        wctx.clip();
        wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawPaper(wctx, scene.paper, view, shared.width, shared.height);
        wctx.restore();
      }
      wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (active?.lasso?.length > 1) {
        wctx.save();
        wctx.setTransform(dpr * view.z, 0, 0, dpr * view.z, dpr * view.x, dpr * view.y);
        wctx.beginPath();
        active.lasso.forEach((pt, i) => (i ? wctx.lineTo(pt.x, pt.y) : wctx.moveTo(pt.x, pt.y)));
        const style = NS.LASSO_STYLE;
        wctx.strokeStyle = style.color;
        wctx.lineWidth = style.width / view.z;
        wctx.lineCap = style.cap;
        wctx.lineJoin = style.join;
        wctx.setLineDash(style.dash.map(n => n / view.z));
        wctx.stroke();
        wctx.restore();
      }
      if ((tools.tool === 'eraser' || active?.eraser) && !active?.lasso && tools.eraser.mode !== 'lasso' && hover && !readOnly) {
        wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        wctx.strokeStyle = 'rgba(47,107,222,.85)'; wctx.fillStyle = 'rgba(47,107,222,.06)'; wctx.lineWidth = 1.2;
        wctx.beginPath(); wctx.arc(hover.x, hover.y, active?.eraser ? active.r * view.z : tools.eraser.size / 2, 0, Math.PI * 2); wctx.fill(); wctx.stroke();
      }
    }
    function drawWet(sync = false) {
      if (disposed) return;
      cancelTip();
      const { active } = shared;
      // 抬笔后保留贴上的预览，直到它交给贴内画布。等待中的预览不参与命中测试。
      if (committing.some(c => c.noteId)) wet.classList.add('mkc-wet-pending');
      else wet.classList.remove('mkc-wet-pending');
      if (!active && !committing.some(c => c.mind)) wet.classList.remove('mkc-wet-top');
      if (sync) {
        if (wetFrame !== null) cancelAnimationFrame(wetFrame);
        renderWetFrame();
      } else if (wetFrame === null) wetFrame = requestAnimationFrame(() => renderWetFrame());
    }
    // 精确轮廓最多绘制一次。WASM 尚未就绪或 Worker 严重积压时保留即时反馈。
    function paintLive(s) {
      if (s.path && !s.tip?.full) paintStroke(wctx, s.path, s.style.tool, s.style.color);
      if (s.tip) return paintStroke(wctx, s.tip.path, s.style.tool, s.style.color);
      const pts = s.raw, from = Math.max(0, (s.shown || 0) - 1) * 6;
      // 完整轮廓已含末端笔帽，重复描一个圆点会盖住笔锋。
      if (pts.length < 6 || (s.path && s.shown * 6 === pts.length && !s.predicted.length)) return;
      wctx.save();
      wctx.strokeStyle = rgba(s.style.color);
      wctx.lineCap = wctx.lineJoin = 'round';
      const baseW = s.style.width;
      if (s.style.pattern === 1 || s.style.pattern === 2) {
        if (s.path) { wctx.restore(); return; }
        wctx.setLineDash(s.style.pattern === 1 ? [0, baseW * 1.8] : [baseW * 2, baseW * 1.8]);
      }
      wctx.lineWidth = baseW;
      wctx.beginPath();
      wctx.moveTo(pts[from], pts[from + 1]);
      let prevX = pts[from], prevY = pts[from + 1];
      for (let i = from + 6; i + 1 < pts.length; i += 6) {
        const x = pts[i], y = pts[i + 1];
        const mx = (prevX + x) * 0.5, my = (prevY + y) * 0.5;
        wctx.quadraticCurveTo(prevX, prevY, mx, my);
        prevX = x; prevY = y;
      }
      wctx.lineTo(prevX, prevY);
      for (const p of s.predicted || []) wctx.lineTo(p.x, p.y);
      if (pts.length === 6 && !s.path) wctx.lineTo(pts[0] + 0.01, pts[1]);
      wctx.stroke();
      wctx.restore();
    }
    const ANCHOR_COLOR = '#2F6BDE';
    // 命中使用实际画出的标签范围，避免重复计算各风格、名称和字号的宽度。
    const anchorLabels = new Map();
    // 定位图标和名称在干墨上方，仅与它们（包括阴影）相交的笔画需要恢复遮挡顺序。
    function crossesAnchor(entries) {
      const { view } = shared;
      for (const a of scene.anchors || []) {
        const label = anchorLabels.get(a.id);
        const left = Math.min(-18, label?.x ?? 0) - 16;
        const right = Math.max(18, label ? label.x + label.w : 0) + 16;
        for (const { element: { bounds: b } } of entries) {
          if ((b.maxX - a.wx) * view.z >= left && (b.minX - a.wx) * view.z <= right &&
              (b.maxY - a.wy) * view.z >= -52 && (b.minY - a.wy) * view.z <= 34) return true;
        }
      }
      return false;
    }
    function hitAnchor(p) {
      const { anchors, anchorStyle } = scene;
      const { view } = shared;
      for (let i = anchors.length - 1; i >= 0; i--) {
        const a = anchors[i], box = anchorLabels.get(a.id);
        const dx = p.x - (a.wx * view.z + view.x), dy = p.y - (a.wy * view.z + view.y);
        if (Math.hypot(dx, dy) <= 18 ||
            (anchorStyle === 'nav' && Math.hypot(dx, dy + 20) <= 16) ||
            (box && dx >= box.x && dx <= box.x + box.w && dy >= box.y && dy <= box.y + box.h)) return a;
      }
      return null;
    }
    function rrect(ctx, x, y, w, h, r) {
      ctx.beginPath();
      if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); return; }
      const [tl, tr, br, bl] = Array.isArray(r) ? r : [r, r, r, r];
      ctx.moveTo(x + tl, y); ctx.arcTo(x + w, y, x + w, y + h, tr); ctx.arcTo(x + w, y + h, x, y + h, br);
      ctx.arcTo(x, y + h, x, y, bl); ctx.arcTo(x, y, x + w, y, tl); ctx.closePath();
    }
    const UI_FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif';
    function drawAnchorIcon(ctx, sx, sy, idx, a, on) {
      const { anchorStyle } = scene;
      function anchorLabel(x, y, w, h, r) {
        anchorLabels.set(a.id, { x: x - sx, y: y - sy, w, h });
        rrect(ctx, x, y, w, h, r);
      }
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
        anchorLabel(sx - pw / 2, by - ph / 2, pw, ph, 12);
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
        anchorLabel(sx + 1, sy - 35, fw, 20, [3, 9, 9, 3]); ctx.fillStyle = on ? col : col + 'CC'; ctx.fill(); ctx.restore();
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
        anchorLabel(bx, by - 10, pw, 20, 10); ctx.fillStyle = col; ctx.fill();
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
          anchorLabel(sx + 16, sy - 29, pw, 19, 9.5); ctx.fillStyle = 'rgba(255,255,255,0.94)'; ctx.fill();
          ctx.lineWidth = 1; ctx.strokeStyle = col + '44'; ctx.stroke(); ctx.restore();
          ctx.fillStyle = '#1b1f27'; ctx.textAlign = 'left'; ctx.fillText(label, sx + 22, sy - 19.5);
        }
      }
      ctx.restore();
    }
    function drawAnchors(ctx) {
      const { anchors, activeAnchorId } = scene;
      const { width, height, dpr, view } = shared;
      anchorLabels.clear();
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
    return { hitAnchor, drawDry, drawDryArea, flushDry, drawWet, moveWet, moveTip, previewReady, disposeWet, drawDryIncremental, paintDry };
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
