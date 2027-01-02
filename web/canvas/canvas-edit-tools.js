// 编辑只在显式选中工具时接收事件。预览用 SVG，保存仍使用共享矢量笔迹。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const shapes = { auto: '手绘规整', line: '直线', arrow: '箭头', rect: '矩形', round: '圆角', oval: '椭圆', triangle: '三角', brace: '大括号', dash: '虚线' };
  const shapeIcons = {
    auto: '<path d="M12 3l1.8 4.2L18 9l-4.2 1.8L12 15l-1.8-4.2L6 9l4.2-1.8z"/><path d="M19 15l.8 1.8L21.5 17.5l-1.7.7L19 20l-.8-1.8-1.7-.7 1.7-.7z"/>',
    line: '<line x1="4" y1="20" x2="20" y2="4"/>',
    arrow: '<line x1="5" y1="19" x2="19" y2="5"/><polyline points="10 5 19 5 19 14"/>',
    rect: '<rect x="4" y="5" width="16" height="14" rx="1"/>',
    round: '<rect x="4" y="5" width="16" height="14" rx="5"/>',
    oval: '<ellipse cx="12" cy="12" rx="8.5" ry="6.5"/>',
    triangle: '<polygon points="12 4.5 20 19 4 19"/>',
    brace: '<path d="M15 3.5c-2.5 0-3.5 1.2-3.5 3.5v2.8c0 1.4-1 2.2-2.5 2.2 1.5 0 2.5.8 2.5 2.2V17c0 2.3 1 3.5 3.5 3.5"/>',
    dash: '<line x1="3" y1="12" x2="7" y2="12"/><line x1="10" y1="12" x2="14" y2="12"/><line x1="17" y1="12" x2="21" y2="12"/>',
  };
  function cubic(p0, p1, p2, p3, steps = 10) {
    const out = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, u = 1 - t;
      out.push({
        x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
        y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
      });
    }
    return out;
  }
  // 大括号：{ 尖端朝左（tipDir = -1），} 尖端朝右（tipDir = 1）。
  function bracePath(box, tipDir = -1, tipRatio = 0.5) {
    const { minX, minY, maxX, maxY } = box;
    const h = maxY - minY;
    const w = Math.max(maxX - minX, Math.min(h * 0.16, 28));
    const leftTip = tipDir < 0;
    const edgeX = leftTip ? minX + w : maxX - w;
    const midX = leftTip ? minX + w * 0.52 : maxX - w * 0.52;
    const tipX = leftTip ? minX : maxX;
    const ty = minY + h * Math.max(0.15, Math.min(0.85, tipRatio));
    const r = Math.min(w * 0.72, (ty - minY) * 0.42, (maxY - ty) * 0.42);
    return [
      ...cubic({ x: edgeX, y: minY }, { x: midX, y: minY }, { x: midX, y: minY + r * 0.35 }, { x: midX, y: minY + r }, 8),
      { x: midX, y: ty - r },
      ...cubic({ x: midX, y: ty - r }, { x: midX, y: ty - r * 0.35 }, { x: midX, y: ty - r * 0.08 }, { x: tipX, y: ty }, 8).slice(1),
      ...cubic({ x: tipX, y: ty }, { x: midX, y: ty + r * 0.08 }, { x: midX, y: ty + r * 0.35 }, { x: midX, y: ty + r }, 8).slice(1),
      { x: midX, y: maxY - r },
      ...cubic({ x: midX, y: maxY - r }, { x: midX, y: maxY - r * 0.35 }, { x: midX, y: maxY }, { x: edgeX, y: maxY }, 8).slice(1),
    ];
  }
  function detectBrace(points, box, unit) {
    const w = box.maxX - box.minX, h = box.maxY - box.minY;
    if (points.length < 8 || h < unit * 24 || h < w * 1.35 || w < unit * 5) return null;
    const a = points[0], b = points.at(-1);
    if (Math.abs(a.y - b.y) < h * 0.65) return null;
    const endAvgX = (a.x + b.x) / 2;
    if (Math.abs(a.x - b.x) > w * 0.58) return null;
    const midPts = points.filter(p => p.y > box.minY + h * 0.15 && p.y < box.maxY - h * 0.15);
    if (midPts.length < 3) return null;
    const minMid = midPts.reduce((best, p) => (p.x < best.x ? p : best), midPts[0]);
    const maxMid = midPts.reduce((best, p) => (p.x > best.x ? p : best), midPts[0]);
    const leftDepth = endAvgX - minMid.x;
    const rightDepth = maxMid.x - endAvgX;
    if (leftDepth > w * 0.42 && leftDepth > rightDepth * 1.4) {
      return { dir: -1, ratio: (minMid.y - box.minY) / h };
    }
    if (rightDepth > w * 0.42 && rightDepth > leftDepth * 1.4) {
      return { dir: 1, ratio: (maxMid.y - box.minY) / h };
    }
    return null;
  }
  function bounds(points) {
    const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const p of points) {
      b.minX = Math.min(b.minX, p.x); b.maxX = Math.max(b.maxX, p.x);
      b.minY = Math.min(b.minY, p.y); b.maxY = Math.max(b.maxY, p.y);
    }
    return b;
  }
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  function corners({ minX: x, minY: y, maxX: u, maxY: v }) {
    return [{ x, y }, { x: u, y }, { x: u, y: v }, { x, y: v }];
  }
  function shifted(b, dx, dy) {
    return { minX: b.minX + dx, minY: b.minY + dy, maxX: b.maxX + dx, maxY: b.maxY + dy };
  }
  function geometry(type, points, unit = 1) {
    const a = points[0], b = points.at(-1);
    const box = bounds(type === 'auto' ? points : [a, b]);
    const [tl, tr, br, bl] = corners(box);
    const w = tr.x - tl.x, h = bl.y - tl.y, size = Math.hypot(w, h);
    if (size < unit * 3) return [];
    let braceHit = null;
    if (type === 'auto') {
      braceHit = detectBrace(points, box, unit);
      if (braceHit) type = 'brace';
      else if (distance(a, b) > size * 0.35 || Math.min(w, h) < unit * 3) type = 'line';
      else {
        const near = p => points.some(q => Math.hypot((p.x - q.x) / w, (p.y - q.y) / h) < 0.12);
        type = [tl, tr, br, bl].every(near) ? 'rect' : near(bl) && near(br) && !near(tl) && !near(tr) ? 'triangle' : 'oval';
      }
    }
    const len = distance(a, b);
    if (type === 'brace') {
      const dir = braceHit ? braceHit.dir : -1;
      const ratio = braceHit ? braceHit.ratio : 0.5;
      return [bracePath(box, dir, ratio)];
    }
    if (type === 'line') return [[a, b]];
    if (type === 'arrow') {
      const t = Math.atan2(b.y - a.y, b.x - a.x), r = Math.min(len / 3, 16 * unit);
      const wing = d => ({ x: b.x - r * Math.cos(t + d), y: b.y - r * Math.sin(t + d) });
      return [[a, b, wing(.48), b, wing(-.48)]];
    }
    if (type === 'dash') {
      const step = Math.max(unit * 14, len / 128);
      const at = t => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      return Array.from({ length: Math.ceil(len / step) }, (_, i) => [at(i * step / len), at(Math.min(1, (i + .6) * step / len))]);
    }
    if (!w || !h) return [[a, b]];
    if (type === 'rect') return [[tl, tr, br, bl, tl]];
    if (type === 'triangle') return [[bl, { x: tl.x + w / 2, y: tl.y }, br, bl]];
    const r = Math.min(18 * unit, w / 4, h / 4);
    const rx = type === 'oval' ? w / 2 : r, ry = type === 'oval' ? h / 2 : r;
    const path = [];
    for (const [i, p] of [br, bl, tl, tr].entries()) {
      for (let j = 0; j <= 16; j++) {
        const t = (i + j / 16) * Math.PI / 2;
        path.push({ x: p.x + (p.x === tl.x ? rx : -rx) + rx * Math.cos(t),
          y: p.y + (p.y === tl.y ? ry : -ry) + ry * Math.sin(t) });
      }
    }
    return [[...path, path[0]]];
  }
  function inside(p, poly) {
    let hit = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if ((a.y > p.y) !== (b.y > p.y) && p.x < a.x + (b.x - a.x) * (p.y - a.y) / (b.y - a.y)) hit = !hit;
    }
    return hit;
  }
  // 长直线可能仅有两个端点，选区交叉时不能只检查顶点。
  function intersectsSelection(outline, poly, dx = 0, dy = 0) {
    if (outline.length < 4 || poly.length < 3) return false;
    const side = (a, b, p) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    let a = { x: outline.at(-2) + dx, y: outline.at(-1) + dy };
    if (inside(a, poly)) return true;
    let contains = false;
    const point = poly[0];
    for (let k = 0; k < outline.length; k += 2) {
      const b = { x: outline[k] + dx, y: outline[k + 1] + dy };
      if ((a.y > point.y) !== (b.y > point.y) && point.x < a.x + (b.x - a.x) * (point.y - a.y) / (b.y - a.y)) contains = !contains;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const c = poly[j], d = poly[i];
        if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.min(a.x, b.x) > Math.max(c.x, d.x) ||
            Math.max(a.y, b.y) < Math.min(c.y, d.y) || Math.min(a.y, b.y) > Math.max(c.y, d.y)) continue;
        if (side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0) return true;
      }
      a = b;
    }
    return contains;
  }
  // 套索和圈擦共用粗筛与轮廓相交规则，分批解码，避免保留全画布的轮廓。
  async function strokesInSelection(ink, entries, poly, cancelled = () => false) {
    const b = bounds(poly);
    const candidates = entries.filter(({ element: e }) => e.kind === 'stroke' &&
      e.bounds.maxX >= b.minX && e.bounds.minX <= b.maxX && e.bounds.maxY >= b.minY && e.bounds.minY <= b.maxY);
    const hits = [];
    for (let i = 0; i < candidates.length; i += 128) {
      const batch = candidates.slice(i, i + 128);
      const paths = await ink.render(batch.map(en => en.element.payload));
      if (cancelled()) return [];
      paths.forEach((path, j) => {
        if (path && intersectsSelection(path.polygon, poly)) hits.push(batch[j].element);
      });
    }
    return hits;
  }
  // 快速平移会淘汰视口缓存。整板仍跟踪屏外笔迹，删除、撤销和换版也会同步更新。
  function currentStroke(ctx, e) {
    if (ctx.layers && !ctx.layers.canEdit(e)) return false;
    const entry = ctx.cache.get(e.elementId);
    return entry ? entry.element.version === e.version : !!ctx.overview?.get(e.elementId, e.version);
  }
  // 停笔后才进写队列。只持有刚写的历史项，保留逐笔撤销；手动美化则整批撤销。
  function naturalQueue(ctx, tools, apply) {
    const waiting = [];
    const pauseMs = 600;
    let timer, interrupt, disposed = false;
    function schedule(delay) {
      clearTimeout(timer);
      // 上个计时器可能已进入写队列。若后续笔画重置了计时，旧任务不能提前处理新笔画。
      const scheduled = setTimeout(() => ctx.enqueue(() => {
        if (timer === scheduled) return run(false);
      }), delay);
      timer = scheduled;
    }
    async function run(flush) {
      clearTimeout(timer);
      while (waiting.length && !disposed) {
        if (!tools.natural.auto || ctx.readOnly) { waiting.length = 0; return; }
        const strength = tools.natural.strength;
        if (ctx.inkBusy) { schedule(pauseMs); return; }
        let cancel;
        const stop = new Promise(resolve => { cancel = resolve; });
        interrupt = cancel;
        const idle = () => interrupt === cancel && !disposed && !ctx.readOnly && tools.natural.auto &&
          !ctx.inkBusy && tools.natural.strength === strength;
        const batch = waiting.slice(0, 32);
        const source = batch.flatMap(job => job.elements).filter(e => currentStroke(ctx, e));
        // 预览期间再次落笔，丢弃计算结果，等下一个空隙再应用。
        let done;
        try {
          done = !source.length || await apply(source, strength, idle, replacements => {
            for (const { step } of batch) step.added = step.added.map(e => replacements.get(e.elementId) || e);
          }, stop);
        } catch (error) {
          // 失败批次保留原笔，由写队列报告错误，后续批次继续独立处理。
          waiting.splice(0, batch.length);
          if (waiting.length && !disposed) schedule(pauseMs);
          throw error;
        } finally { interrupt = null; }
        if (!done) { if (waiting.length && !disposed) schedule(pauseMs); return; }
        waiting.splice(0, batch.length);
        if (!flush && waiting.length) { schedule(0); return; }
      }
    }
    function pause() {
      interrupt?.();
      interrupt = null;
    }
    return {
      interrupt: pause,
      add(step) {
        if (disposed || !tools.natural?.auto || !step.added.length) return;
        // 历史项在撤销时可能指向新 ID。已撤销或重新编辑的笔画不能再次被自动处理。
        waiting.push({ step, elements: step.added });
        schedule(pauseMs);
      },
      exclude(source) {
        if (!waiting.length) return;
        const ids = new Set(source.map(e => e.elementId));
        for (const job of waiting) job.elements = job.elements.filter(e => !ids.has(e.elementId));
      },
      flush() { return ctx.enqueue(() => run(true)); },
      cancelPending() { pause(); clearTimeout(timer); waiting.length = 0; },
      get pending() { return waiting.length > 0; },
      dispose() { disposed = true; pause(); clearTimeout(timer); waiting.length = 0; },
    };
  }

  function mountEditTools(ctx, tools, notes, toEntries) {
    const { root, ink } = ctx;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'mkc-edit-preview');
    const bar = document.createElement('div');
    bar.className = 'mkc-edit-bar mkc-glass';
    root.append(svg, bar);
    let drag, box, selected = [], clip = [], shape = 'line', mode = 'free', epoch = 0;
    // 截图和制卡保留套索轮廓，与当前可编辑图层的笔画选集分开。
    let region = null, moving = null, hasWords = false;
    // selected 保留整件用于版本校验和撤销。只有部分命中的美化文字需要临时分段。
    let wordParts = null;
    let beautifying = null;
    const canSelect = () => tools.tool === 'shape' || tools.tool === 'lasso';
    const regionLasso = () => tools.tool === 'lasso' && !!(ctx.screenshot || ctx.cards);
    const freeRegion = () => tools.tool === 'lasso' && mode === 'free' ? region : null;
    const active = () => regionLasso() || (!ctx.readOnly && ctx.layers?.writable !== false && (canSelect() || tools.tool === 'text'));
    const editable = e => !ctx.layers || ctx.layers.canEdit(e);
    function selectedContent(elements) {
      if (!wordParts) return elements;
      return elements.flatMap(e => wordParts.get(e.elementId)?.picked.map(p => p.element) ?? e);
    }
    function unselectedContent(removed) {
      // 只有替换原件时才写回未圈中的字。复制和粘贴不拆画布上的原件。
      if (!wordParts) return [];
      return removed.flatMap(e => wordParts.get(e.elementId)?.kept.map(p => p.element) ?? []);
    }
    function selectedNote(element) {
      const cached = ctx.cache.get(element.elementId);
      return cached?.element === element ? cached.note : NS.readNote(element);
    }
    function selectionBounds(elements) {
      return bounds(elements.flatMap(element => {
        if (element.kind !== NS.NOTE_KIND) return corners(element.bounds);
        return corners(ctx.wordBounds({ element, note: selectedNote(element) }));
      }));
    }
    const screen = p => ({ x: p.x * ctx.view.z + ctx.view.x, y: p.y * ctx.view.z + ctx.view.y });
    function previewLine(style) {
      const line = document.createElementNS(svg.namespaceURI, 'polyline');
      line.setAttribute('fill', 'none');
      if (style) {
        line.setAttribute('stroke', NS.rgba(style.color));
        line.setAttribute('stroke-width', style.width * ctx.view.z);
        return line;
      }
      styleLasso(line);
      return line;
    }
    function styleLasso(line) {
      const lasso = NS.LASSO_STYLE;
      line.setAttribute('stroke', lasso.color);
      line.setAttribute('stroke-width', lasso.width);
      line.setAttribute('stroke-dasharray', lasso.dash.join(' '));
      line.setAttribute('stroke-linecap', lasso.cap);
      line.setAttribute('stroke-linejoin', lasso.join);
    }
    function preview(paths, dashed = true) {
      const style = dashed ? null : tools.strokeStyle({}).style;
      svg.replaceChildren();
      for (const path of paths) {
        const line = previewLine(style);
        line.setAttribute('points', path.map(screen).map(p => p.x + ',' + p.y).join(' '));
        svg.append(line);
      }
    }
    // 自由圈选只追加经过的点，不画笔尖到起点的连线。命中判断仍按闭合多边形计算。
    function appendPoint(line, world) {
      const p = screen(world), point = svg.createSVGPoint();
      point.x = p.x;
      point.y = p.y;
      line.points.appendItem(point);
    }
    const svgEl = (tag, attrs = {}) => {
      const el = document.createElementNS(svg.namespaceURI, tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
      return el;
    };
    function screenBox(b) {
      const a = screen({ x: b.minX, y: b.minY }), c = screen({ x: b.maxX, y: b.maxY });
      const cx = (a.x + c.x) / 2, cy = (a.y + c.y) / 2;
      const rawW = Math.abs(c.x - a.x), rawH = Math.abs(c.y - a.y);
      // 手柄保留最小间距，手画轮廓用实际尺寸。
      const w = Math.max(28, rawW), h = Math.max(28, rawH);
      return { x1: cx - w / 2, x2: cx + w / 2, y1: cy - h / 2, y2: cy + h / 2, cx, cy, w, h, rawW, rawH };
    }
    function isCompactBox(sb) { return sb.w < 56 || sb.h < 56; }
    function handlePositions(sb) {
      const { x1, y1, x2, y2, cx, cy } = sb;
      const pad = isCompactBox(sb) ? 6 : 0;
      return {
        nw: { x: x1 - pad, y: y1 - pad }, n: { x: cx, y: y1 - pad }, ne: { x: x2 + pad, y: y1 - pad },
        w: { x: x1 - pad, y: cy }, e: { x: x2 + pad, y: cy },
        sw: { x: x1 - pad, y: y2 + pad }, s: { x: cx, y: y2 + pad }, se: { x: x2 + pad, y: y2 + pad },
        rot: { x: cx, y: y1 - pad - 28 },
      };
    }
    const handleIds = ['nw', 'ne', 'sw', 'se', 'n', 's', 'w', 'e'];
    let frame;
    function createSelectionFrame(contour) {
      const center = svgEl('g'), body = svgEl('g');
      const outline = contour ? svgEl('polygon', { class: 'mkc-sel-box', 'fill-rule': 'evenodd',
        'vector-effect': 'non-scaling-stroke' }) : svgEl('rect', { class: 'mkc-sel-box', rx: 4 });
      if (contour) {
        styleLasso(outline);
        const { minX, minY, maxX, maxY } = contour.bounds;
        const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
        // 只在选区改变时生成一次轮廓，拖动时复用同一组点。
        outline.setAttribute('points', contour.polygon.map(p => (p.x - cx) + ',' + (p.y - cy)).join(' '));
      }
      const stem = svgEl('line', { class: 'mkc-sel-rot-stem' });
      const label = svgEl('text', { class: 'mkc-sel-deg', 'text-anchor': 'middle' });
      const rot = svgEl('g');
      rot.append(svgEl('circle', { class: 'mkc-sel-rot', r: 9 }),
        svgEl('path', { class: 'mkc-sel-rot-ico', d: 'M-3.5 -1.5a4 4 0 1 1 1 3.8M-4.2 -4.2v3h3' }));
      const dots = {};
      for (const id of handleIds) {
        const edge = id.length === 1;
        dots[id] = svgEl('circle', { class: edge ? 'mkc-sel-handle edge' : 'mkc-sel-handle', r: edge ? 5.5 : 6.5 });
      }
      body.append(outline, stem, ...Object.values(dots), rot);
      center.append(body, label);
      return { center, body, outline, contour, stem, label, rot, dots };
    }
    function createBeautifyTag() {
      const tag = svgEl('g', { class: 'mkc-beautify-tag', role: 'status', 'aria-live': 'polite' });
      tag.innerHTML = `<rect width="109" height="28" rx="9"/>
        <path transform="translate(10 6) scale(.667)" d="M4 20l1-4L16 5l3 3L8 19zM14 7l3 3M6 2v6M3 5h6m10 9v6m-3-3h6"/>
        <text x="32" y="18">正在美化</text>
        <circle cx="87.5" cy="14" r="1.5"/><circle cx="92.5" cy="14" r="1.5"/><circle cx="97.5" cy="14" r="1.5"/>`;
      frame.center.append(tag);
      return tag;
    }
    // 每次发起美化只读取一次工具栏位置，拖动时直接复用屏幕坐标。
    function tagObstacles() {
      const area = root.getBoundingClientRect();
      const controls = [...root.querySelectorAll('.mkc-toolbar, .mkc-corner, .mkc-edit-bar, .mkc-zoom, .mkc-anchors')];
      const header = ctx.slotted && ctx.writingBtn.closest('.mk-canvas-bar');
      if (header) controls.push(header);
      return controls.map(el => el.getBoundingClientRect()).filter(r => r.width && r.height).map(r => ({
        left: r.left - area.left - 6, top: r.top - area.top - 6,
        right: r.right - area.left + 6, bottom: r.bottom - area.top + 6,
      }));
    }
    function placeBeautifyTag(sb) {
      const w = 109, h = 28, pad = isCompactBox(sb) ? 16 : 11;
      const clampX = x => Math.max(8, Math.min(x, ctx.width - w - 8));
      const clampY = y => Math.max(8, Math.min(y, ctx.height - h - 8));
      const left = clampX(sb.x1), above = sb.y1 - pad - h, below = sb.y2 + pad;
      const obstacles = beautifying.obstacles ??= tagObstacles();
      const place = (x, y) => frame.tag.setAttribute('transform', `translate(${x - sb.cx} ${y - sb.cy})`);
      // 优先贴在选框左上角。贴边时换到下方或侧边，避开工具栏和选中的字。
      const rows = [above, below, clampY(sb.y1)];
      for (const y of rows) {
        if (y !== clampY(y)) continue;
        const blocked = obstacles.filter(r => y < r.bottom && y + h > r.top);
        const beside = y > above && y < below;
        const xs = [left, sb.x2 + pad, sb.x1 - pad - w, ...blocked.flatMap(r => [r.right, r.left - w])];
        for (const x of xs) {
          if (x !== clampX(x) || (beside && x < sb.x2 + pad && x + w > sb.x1 - pad)) continue;
          if (blocked.every(r => x >= r.right || x + w <= r.left)) return place(x, y);
        }
        // 窄屏顶栏与笔盒可能连续占满整行，沿遮挡边缘寻找下一处空位。
        for (const r of blocked) {
          for (const edge of [r.bottom, r.top - h]) if (!rows.includes(edge)) rows.push(edge);
        }
      }
      place(left, clampY(above >= 8 ? above : below));
    }
    function renderSelection(b, angle = 0) {
      const contour = freeRegion();
      if (!frame || frame.contour !== contour) frame = createSelectionFrame(contour);
      const sb = screenBox(b), prev = frame.box;
      const busy = beautifying?.source === selected;
      // 手柄相对选框中心定位，移动、旋转仅更新组变换。角度文字保持水平。
      if (!prev || prev.cx !== sb.cx || prev.cy !== sb.cy) frame.center.setAttribute('transform', `translate(${sb.cx} ${sb.cy})`);
      if (frame.angle !== angle) {
        const degrees = angle * 180 / Math.PI;
        frame.body.setAttribute('transform', `rotate(${degrees.toFixed(2)})`);
        const deg = Math.round((degrees % 360 + 360) % 360);
        frame.label.textContent = angle ? (deg > 180 ? deg - 360 : deg) + '°' : '';
        frame.angle = angle;
      }
      if (frame.busy !== busy || frame.hasWords !== hasWords) {
        frame.busy = busy;
        frame.stem.style.display = frame.rot.style.display = hasWords || busy ? 'none' : '';
        if (!busy && frame.tag) { frame.tag.remove(); frame.tag = null; }
      }
      if (busy && ctx.width && ctx.height) {
        frame.tag ??= createBeautifyTag();
        placeBeautifyTag(sb);
      }
      if (!prev || prev.rawW !== sb.rawW || prev.rawH !== sb.rawH || frame.hasWords !== hasWords) {
        frame.hasWords = hasWords;
        if (contour) {
          const { minX, minY, maxX, maxY } = contour.bounds;
          const sx = maxX > minX ? sb.rawW / (maxX - minX) : ctx.view.z;
          const sy = maxY > minY ? sb.rawH / (maxY - minY) : ctx.view.z;
          frame.outline.setAttribute('transform', `scale(${sx} ${sy})`);
        } else {
          frame.outline.setAttribute('x', -sb.w / 2);
          frame.outline.setAttribute('y', -sb.h / 2);
          frame.outline.setAttribute('width', sb.w);
          frame.outline.setAttribute('height', sb.h);
        }
        const handles = handlePositions(sb);
        const compact = isCompactBox(sb);
        for (const id of handleIds) {
          frame.dots[id].style.display = hasWords || (compact && id.length === 1) ? 'none' : '';
          frame.dots[id].setAttribute('cx', handles[id].x - sb.cx);
          frame.dots[id].setAttribute('cy', handles[id].y - sb.cy);
        }
        frame.stem.setAttribute('y1', -sb.h / 2);
        frame.stem.setAttribute('y2', handles.rot.y - sb.cy);
        frame.rot.setAttribute('transform', `translate(0 ${handles.rot.y - sb.cy})`);
        frame.label.setAttribute('y', -sb.h / 2 - 44);
      }
      frame.box = sb;
      if (svg.firstChild !== frame.center) svg.replaceChildren(frame.center);
    }
    function hitHandle(screenPt) {
      if (!box) return null;
      const sb = screenBox(box);
      const contour = freeRegion();
      const within = contour ? inside(ctx.toWorld(screenPt), contour.polygon)
        : screenPt.x >= sb.x1 && screenPt.x <= sb.x2 && screenPt.y >= sb.y1 && screenPt.y <= sb.y2;
      if (hasWords) return within ? 'move' : null;
      const handles = handlePositions(sb);
      const compact = isCompactBox(sb);
      if (!frame.busy && distance(screenPt, handles.rot) <= 18) return 'rot';
      if (compact && within) return 'move';
      const ids = compact ? ['nw', 'ne', 'sw', 'se'] : handleIds;
      const radius = compact ? 13 : 15;
      for (const id of ids) {
        if (distance(screenPt, handles[id]) <= radius) return id;
      }
      return within ? 'move' : null;
    }
    function show(items, chosen, withIcons = false) {
      bar.classList.toggle('mkc-shape-bar', withIcons);
      bar.innerHTML = Object.entries(items).map(([id, name]) => {
        const ico = withIcons && shapeIcons[id]
          ? `<svg viewBox="0 0 24 24" aria-hidden="true">${shapeIcons[id]}</svg><span>${name}</span>`
          : name;
        return '<button type="button" data-edit="' + id + '" class="' + (id === chosen ? 'on' : '') + '">' + ico + '</button>';
      }).join('');
    }
    function render() {
      hasWords = selected.some(e => e.kind === NS.NOTE_KIND);
      bar.hidden = !active();
      if (bar.hidden || !selected.length || !canSelect()) {
        svg.replaceChildren();
        if (frame?.contour) frame = null;
      }
      if (bar.hidden) return;
      if (tools.tool === 'shape') {
        if (selected.length) {
          box = bounds(selected.flatMap(e => corners(e.bounds)));
          renderSelection(box);
          return show({ flipH: '水平翻转', flipV: '垂直翻转', rot90: '旋转90°', copy: '复制', color: '应用笔色', remove: '删除', close: '完成' });
        }
        box = null;
        return show(shapes, shape, true);
      }
      bar.classList.remove('mkc-shape-bar');
      if (tools.tool === 'text') { bar.textContent = '轻点画布插入文本框'; return; }
      if (ctx.screenshotOnly) {
        if (!region) return show({ free: '自由圈选', rect: '矩形框选', close: '取消' }, mode);
        preview([[...region.polygon, region.polygon[0]]]);
        return show({ png: '保存截图', redraw: '重新圈选', close: '取消' }, 'png');
      }
      const make = {
        ...(ctx.cards && region ? { card: '制卡' } : {}),
        ...(ctx.screenshot && (region || selected.length) ? { png: '套索截图' } : {}),
      };
      if (!selected.length) {
        box = null;
        if (region) preview([[...region.polygon, region.polygon[0]]]);
        return show({ ...make, free: '自由圈选', rect: '矩形框选',
          ...(clip.length && !ctx.readOnly && ctx.layers?.writable !== false ? { paste: '粘贴' } : {}),
          ...(region ? { close: '完成' } : {}) }, mode);
      }
      box = freeRegion()?.bounds || selectionBounds(selectedContent(selected));
      renderSelection(box);
      // 美化字保留可编辑文字和原迹，不对文字载荷执行笔画专用的变形操作。
      if (hasWords) {
        show({ ...make, original: '恢复原迹', copy: '复制', cut: '剪切', paste: '粘贴', remove: '删除', close: '完成' });
        bar.querySelector('[data-edit="paste"]').disabled = !clip.length;
        return;
      }
      show({ ...make, ...(ctx.mindMap ? { mindmap: '转节点' } : {}), [natural.convert ? 'word' : 'natural']: beautifyLabel(), original: '恢复原迹',
        flipH: '水平翻转', rot90: '旋转90°', copy: '复制', cut: '剪切', paste: '粘贴', smaller: '缩小', larger: '放大',
        color: '应用笔色', remove: '删除', close: '完成' });
      if (!natural.convert) bar.querySelector('[data-edit="natural"]').insertAdjacentHTML('afterend',
        '<input type="range" aria-label="美化强度" min="1" max="100" value="' + tools.natural.strength + '">');
      bar.querySelector('[data-edit="paste"]').disabled = !clip.length;
      if (beautifying?.source === selected) updateBeautifyButton();
    }
    function reset() {
      epoch++;
      beautifying = null;
      region = null;
      wordParts = null;
      drag?.session.cancel();
      selected = []; box = null;
      render();
    }
    function tapSelect(worldPt) {
      const ticket = ++epoch;
      const tol = 24 / ctx.view.z;
      ctx.enqueue(async () => {
        if (ticket !== epoch || !active()) return;
        // 套索拖动直接画选区。仅在确认是轻点后打开改字菜单。
        if (tools.tool === 'lasso' && !ctx.readOnly && ctx.selectWord) {
          const word = ctx.visible.findLast(entry => {
            if (!entry.note?.handwriting || !editable(entry.element)) return false;
            const b = ctx.wordBounds(entry);
            return worldPt.x >= b.minX && worldPt.x <= b.maxX && worldPt.y >= b.minY && worldPt.y <= b.maxY;
          });
          if (word) { reset(); ctx.selectWord(word.element.elementId); return; }
        }
        const candidates = ctx.visible
          .filter(({ element: e }) => e.kind === 'stroke' && editable(e)
            && worldPt.x >= e.bounds.minX - tol && worldPt.x <= e.bounds.maxX + tol
            && worldPt.y >= e.bounds.minY - tol && worldPt.y <= e.bounds.maxY + tol)
          .reverse();
        if (!candidates.length) { selected = []; render(); return; }
        const ids = await ink.hit(candidates.map(en => ({ id: en.element.elementId, bytes: en.element.payload })), [worldPt.x, worldPt.y], tol);
        if (ticket !== epoch || !active()) return;
        const hitSet = new Set(ids);
        let found = candidates.find(en => hitSet.has(en.element.elementId));
        if (!found) {
          const insideBox = candidates.filter(({ element: e }) =>
            worldPt.x >= e.bounds.minX && worldPt.x <= e.bounds.maxX
            && worldPt.y >= e.bounds.minY && worldPt.y <= e.bounds.maxY);
          insideBox.sort((a, b) => {
            const areaA = (a.element.bounds.maxX - a.element.bounds.minX) * (a.element.bounds.maxY - a.element.bounds.minY);
            const areaB = (b.element.bounds.maxX - b.element.bounds.minX) * (b.element.bounds.maxY - b.element.bounds.minY);
            return areaA - areaB;
          });
          found = insideBox[0];
        }
        selected = found ? [found.element] : [];
        render();
      });
    }
    function selectElements(list) {
      if (!active() || !canSelect() || !list?.length || !list.every(editable)) return;
      epoch++;
      region = null;
      wordParts = null;
      selected = list.slice();
      render();
    }
    function select(poly) {
      const ticket = ++epoch;
      // 截图模式只选择空间范围，不选中、移动或干预待美化的笔迹。
      if (ctx.screenshotOnly) {
        region = { bounds: bounds(poly), polygon: poly };
        return render();
      }
      ctx.enqueue(async () => {
        if (ticket !== epoch) return;
        const entries = ctx.readOnly ? [] : ctx.visible.filter(en => editable(en.element));
        const hits = new Set(await strokesInSelection(ink, entries, poly, () => ticket !== epoch));
        if (ticket !== epoch) return;
        const area = bounds(poly);
        // 按实际字形中心判断，套索擦过相邻字的边缘时不把它一并带走。
        const includesGlyph = b => inside({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 }, poly);
        wordParts = null;
        selected = [];
        for (const entry of entries) {
          if (entry.note?.handwriting) {
            const { minX: x, minY: y, maxX: u, maxY: v } = ctx.wordBounds(entry);
            if (u < area.minX || x > area.maxX || v < area.minY || y > area.maxY) continue;
            const parts = NS.partitionWord(entry, includesGlyph);
            if (!parts) continue;
            if (parts.kept.length) (wordParts ??= new Map()).set(entry.element.elementId, parts);
          } else if (!hits.has(entry.element)) continue;
          selected.push(entry.element);
        }
        if (regionLasso() || (mode === 'free' && selected.length)) region = { bounds: area, polygon: poly };
        if (selected.length) natural.exclude(selected);
        render();
      });
    }
    async function commitEdit(removed, added, entries, onApply) {
      if (entries.length !== added.length) throw new Error('无法读取编辑后的笔迹');
      ctx.removeIds(removed.map(e => e.elementId));
      ctx.addEntries(entries);
      ctx.drawDry();
      onApply();
      await ctx.write([...removed.map(e => ({ op: 'delete', elementId: e.elementId, version: ctx.nextVersion() })),
        ...added.map(element => ({ op: 'add', element }))]);
    }
    function replace(removed, prepare, nextRegion = null) {
      const ticket = ++epoch;
      const kept = unselectedContent(removed);
      wordParts = null;
      region = null;
      selected = []; box = null;
      render();
      return ctx.enqueue(async () => {
        const current = () => !ctx.disposed && !ctx.readOnly && ctx.layers?.writable !== false && removed.every(e => currentStroke(ctx, e));
        if (!current()) return;
        const edited = await prepare();
        if (!edited) return;
        const added = edited.concat(kept.map(element => ({ ...element, elementId: ctx.newId(), version: ctx.nextVersion() })));
        const entries = await toEntries(added);
        if (!current()) return;
        await commitEdit(removed, added, entries, () => {
          ctx.record({ added, removed });
          if (ticket === epoch && canSelect()) { region = nextRegion; selected = edited; render(); }
        });
      });
    }
    function strokeElement({ bytes, bounds: [minX, minY, maxX, maxY] }, z) {
      return { elementId: ctx.newId(), z, version: ctx.nextVersion(),
        kind: 'stroke', payload: bytes, bounds: { minX, minY, maxX, maxY } };
    }
    async function restyle(source, strength, valid, onApply, stop) {
      // 续写只打断自动美化的 Worker 等待，已提交的存储事务必须按顺序完成。
      function prepare(work) {
        if (!work?.then) return work;
        let timer;
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('美化超时，已保留原迹')), 4000);
        });
        return Promise.race(stop ? [work, stop, timeout] : [work, timeout]).finally(() => clearTimeout(timer));
      }
      const replacements = new Map(), removed = [], added = [], entries = [];
      for (let start = 0; start < source.length; start += 64) {
        if (!valid()) return false;
        const batch = source.slice(start, start + 64);
        const result = await prepare(ink.restyle(batch.map(e => e.payload), strength));
        if (!valid()) return false;
        if (result.length !== batch.length) throw new Error('美化结果不完整，已保留原迹');
        const fresh = [];
        result.forEach((item, i) => {
          if (!item) return;
          const before = batch[i], after = strokeElement(item, before.z);
          replacements.set(before.elementId, after);
          removed.push(before);
          fresh.push(after);
        });
        added.push(...fresh);
        if (fresh.length) {
          const prepared = await prepare(toEntries(fresh));
          if (!valid()) return false;
          entries.push(...prepared);
        }
      }
      if (!valid() || !source.every(e => currentStroke(ctx, e))) return false;
      if (added.length) await commitEdit(removed, added, entries, () => onApply(replacements, added, removed));
      return true;
    }
    // 切换方式时原笔已经保存，旧队列的异步结果不能再替换它。
    let natural = createQueue();
    function createQueue() {
      if (ctx.recognizeHandwriting && !tools.natural.preserveInk) {
        return NS.handwritingQueue(ctx, tools.natural,
          (source, words, valid, original) => replaceWord(source, () => words, valid, original));
      }
      return naturalQueue(ctx, tools, applyNatural);
    }
    function changeHandwriting() {
      beautifying = null;
      natural.dispose();
      natural = createQueue();
      render();
    }
    function applyNatural(source, strength, valid, updateHistory, stop) {
      const ticket = epoch;
      return restyle(source, strength, () => ticket === epoch && valid(), replacements => {
        updateHistory(replacements);
        if (selected.some(e => replacements.has(e.elementId))) {
          selected = selected.map(e => replacements.get(e.elementId) || e);
          render();
        }
      }, stop);
    }
    // 一次替换或恢复是一笔编辑。提交前再次检查所有原始 ID 和版本，防止识别覆盖撤销或擦除。
    function replaceWord(source, makeElements, valid, original) {
      const current = () => !ctx.disposed && !ctx.readOnly && valid() && source.every(e => currentStroke(ctx, e));
      return ctx.enqueue(async () => {
        if (!current()) return;
        const added = makeElements().map(e => ({ ...e, elementId: ctx.newId(), version: ctx.nextVersion() }));
        const entries = await toEntries(added);
        if (!current()) return;
        await commitEdit(source, added, entries, () => {
          if (original) ctx.mergeWordHistory?.(source.filter(e => e !== original));
          ctx.record({ added, removed: original ? [original] : source });
          if (selected.some(e => source.includes(e))) reset();
        });
        return true;
      });
    }
    async function correctWord(entry, text) {
      const { element, note } = entry;
      if (!note.handwriting || !NS.isWordText(text) || text === note.text) return;
      const others = Array.isArray(note.handwriting.candidates) ? note.handwriting.candidates : [];
      const candidates = [note.text, ...others.filter(v => v !== text && NS.isWordText(v))].slice(0, 5);
      const next = { ...note, text, handwriting: { ...note.handwriting, candidates } };
      delete next.handwriting.layout;
      const payload = new TextEncoder().encode(JSON.stringify(next));
      if (await replaceWord([element], () => [{ ...element, payload }], () => true)) NS.rememberChoice(ctx, entry, text);
    }
    function originalStrokes(note) {
      return note.handwriting.strokes.map(({ b, bounds, z }) => ({ kind: 'stroke', z, bounds, payload: NS.noteInkBytes(b) }));
    }
    function restoreWord({ element, note }) {
      if (note.handwriting?.strokes.length) return replaceWord([element], () => originalStrokes(note), () => true);
    }
    function restoreSelectedWords() {
      // 混选的普通笔迹保持原样。缺少独立原笔时不能删除选中的美化字或借用整词原笔。
      const words = selected.filter(e => e.kind === NS.NOTE_KIND);
      const notes = selectedContent(words).map(selectedNote);
      if (notes.some(n => !n?.handwriting?.strokes.length)) return ctx.toast('选区中有字没有独立原迹，已保留美化字');
      const kept = unselectedContent(words);
      return replaceWord(words, () => notes.flatMap(originalStrokes).concat(kept), () => true);
    }
    function restyleSelection(strength) {
      const ticket = ++epoch, source = selected;
      natural.exclude(source);
      // 已确认的美化独立于选框生命周期。完成、换笔或旋转屏幕只关闭选框。
      return ctx.enqueue(() => restyle(source, strength, () => !ctx.disposed && !ctx.readOnly, (replacements, added, removed) => {
        ctx.record({ added, removed });
        // 同一选区连续点美化、恢复时，排队中的下一条命令也要拿到新 ID。
        source.forEach((e, i) => { source[i] = replacements.get(e.elementId) || e; });
        if (ticket === epoch && active()) render();
      }));
    }
    function pasteOffset(source) {
      const b = selectionBounds(source), p = ctx.toWorld({ x: ctx.width / 2, y: ctx.height / 2 });
      const dx = p.x - (b.minX + b.maxX) / 2, dy = p.y - (b.minY + b.maxY) / 2;
      if (source.length !== 1 || source[0].kind !== NS.NOTE_KIND) return { dx, dy };
      // 在写队列内检查落点，快速连点粘贴时也能看到刚落下的副本。
      const occupied = ctx.visible.filter(e => e.note?.handwriting && editable(e.element)).map(e => ctx.wordBounds(e));
      const w = b.maxX - b.minX, h = b.maxY - b.minY, gap = 6 / ctx.view.z;
      const offsets = [0, 1, -1, 2, -2];
      for (const row of offsets) for (const col of offsets) {
        const x = col * (w + gap), y = row * (h + gap);
        if ((col && (2 * Math.abs(x) + w) * ctx.view.z > ctx.width) ||
            (row && (2 * Math.abs(y) + h) * ctx.view.z > ctx.height)) continue;
        const at = shifted(b, dx + x, dy + y);
        if (occupied.some(o => o.maxX > at.minX && o.minX < at.maxX && o.maxY > at.minY && o.minY < at.maxY)) continue;
        if (ctx.canCover && !ctx.canCover(at)) continue;
        return { dx: dx + x, dy: dy + y };
      }
      ctx.toast('附近没有空位，请移动画布后再粘贴');
    }
    function transform(source, change, copy = false) {
      const content = copy ? source : selectedContent(source);
      // 跨过边界的笔画会整笔移动，截图仍沿原套索裁剪。
      let nextRegion = null;
      if (region && !copy) {
        const { x = 0, y = 0, dx = 0, dy = 0, scale = 1, sx = scale, sy = scale, angle = 0 } = change;
        const matrix = new DOMMatrix().translate(x + dx, y + dy).rotate(angle * 180 / Math.PI).scale(sx, sy).translate(-x, -y);
        const polygon = region.polygon.map(p => ({ x: matrix.a * p.x + matrix.c * p.y + matrix.e, y: matrix.b * p.x + matrix.d * p.y + matrix.f }));
        nextRegion = { bounds: bounds(polygon), polygon };
      }
      return replace(copy ? [] : source, async () => {
        if (copy) {
          change = pasteOffset(content);
          if (!change) return;
        }
        if (!copy && content.length === 1 && content[0].kind === NS.NOTE_KIND &&
            ctx.canCover && !ctx.canCover(shifted(selectionBounds(content), change.dx, change.dy))) {
          ctx.toast('移动超出画布范围，已保留原位');
          return;
        }
        // 原迹按世界坐标保存，和普通笔迹一起平移，恢复时才能落在新位置。
        const payloads = [], words = new Map();
        for (const e of content) {
          if (e.kind === 'stroke') { payloads.push(e.payload); continue; }
          if (e.kind !== NS.NOTE_KIND || !Number.isFinite(change.dx) || !Number.isFinite(change.dy)) {
            throw new Error('美化字仅支持平移');
          }
          const note = JSON.parse(new TextDecoder().decode(e.payload));
          words.set(e, note);
          for (const s of note.handwriting.strokes) payloads.push(NS.noteInkBytes(s.b));
        }
        const result = payloads.length ? await ink.transform(payloads, change) : [];
        if (result.length !== payloads.length) throw new Error('变换失败，请缩小选区');
        const copiedZ = new Map();
        const copyZ = z => {
          if (!copiedZ.has(z)) copiedZ.set(z, ctx.nextZ());
          return copiedZ.get(z);
        };
        let i = 0;
        return content.map(e => {
          const z = copy ? copyZ(e.z) : e.z, note = words.get(e);
          if (!note) return strokeElement(result[i++], z);
          for (const s of note.handwriting.strokes) {
            const { bytes, bounds: [minX, minY, maxX, maxY] } = result[i++];
            s.b = NS.noteInkBase64(bytes);
            s.bounds = { minX, minY, maxX, maxY };
            if (copy) s.z = copyZ(s.z);
          }
          return { ...e, elementId: ctx.newId(), version: ctx.nextVersion(), z,
            bounds: shifted(e.bounds, change.dx, change.dy), payload: new TextEncoder().encode(JSON.stringify(note)) };
        });
      }, nextRegion);
    }
    const shapeTimers = new Set();
    function scheduleShapeSnap(source, shapePaths, baseStyle, selectionTicket) {
      if (!source?.length || !shapePaths?.length) return;
      const run = () => {
        if (ctx.disposed || ctx.readOnly) return;
        if (ctx.inkBusy) {
          const retry = setTimeout(() => { shapeTimers.delete(retry); run(); }, 300);
          shapeTimers.add(retry);
          return;
        }
        const style = { ...baseStyle, tool: NS.TOOL.FINELINER, flags: 0, speed: 0 };
        ctx.enqueue(async () => {
          if (ctx.disposed || ctx.readOnly || !source.every(e => currentStroke(ctx, e))) return;
          const added = [];
          for (const path of shapePaths) {
            const raw = path.flatMap(({ x, y }) => [x, y, 0.5, 0, 0, 0]);
            added.push(...await NS.strokeElements(ink, {
              raw, style, gain: 0, stabilization: 0, tolerance: 0,
              elementId: ctx.newId(), z: source[0].z, version: ctx.nextVersion(),
            }));
          }
          if (!added.length || ctx.disposed || ctx.readOnly || !source.every(e => currentStroke(ctx, e))) return;
          const entries = await toEntries(added);
          if (ctx.disposed || ctx.readOnly || !source.every(e => currentStroke(ctx, e))) return;
          await commitEdit(source, added, entries, () => {
            ctx.record({ added, removed: source });
            // 只有主动使用图形工具且期间没有切换工具或选区，规整后才显示控制点。
            if (tools.tool === 'shape' && selectionTicket === epoch && !drag && !ctx.inkBusy && !selected.length) {
              selected = added.slice();
              render();
            }
          });
        });
      };
      const timer = setTimeout(() => { shapeTimers.delete(timer); run(); }, 1000);
      shapeTimers.add(timer);
    }
    function draw(paths, snapPaths) {
      if (!paths.length) return;
      const style = { ...tools.strokeStyle({}).style, tool: NS.TOOL.FINELINER, flags: 0, speed: 0 };
      const ticket = ++epoch;
      selected = []; box = null;
      render();
      ctx.enqueue(async () => {
        const added = [];
        for (const path of paths) {
          const raw = path.flatMap(({ x, y }) => [x, y, .5, 0, 0, 0]);
          added.push(...await NS.strokeElements(ink, { raw, style, gain: 0, stabilization: 0, tolerance: 0,
            elementId: ctx.newId(), z: ctx.nextZ(), version: ctx.nextVersion() }));
        }
        if (!added.length) return;
        await commitEdit([], added, await toEntries(added), () => {
          ctx.record({ added, removed: [] });
          if (snapPaths) scheduleShapeSnap(added, snapPaths, style, ticket);
          else if (ticket === epoch && tools.tool === 'shape') { selected = added.slice(); render(); }
        });
      });
    }
    function beautifyLabel() {
      return natural.convert ? '实时字迹美化' : '实时字迹美化 ' + tools.natural.strength + '%';
    }
    function updateBeautifyButton() {
      const button = bar.querySelector('[data-edit="word"], [data-edit="natural"]');
      if (!button) return;
      const busy = beautifying?.source === selected;
      button.disabled = busy;
      button.setAttribute('aria-busy', String(busy));
      if (frame.busy !== busy) renderSelection(moving?.box || box);
      const strength = bar.querySelector('input[type=range]');
      if (strength) strength.disabled = busy;
    }
    async function beautifySelection() {
      if (beautifying?.source === selected) return;
      const job = beautifying = { source: selected };
      updateBeautifyButton();
      try {
        if (natural.convert) {
          natural.exclude(selected);
          await natural.convert(selected.slice());
        } else await restyleSelection(tools.natural.strength);
      } finally {
        // 换笔或重新圈选后，旧任务只能完成自身，不能改动新选区的按钮。
        if (beautifying === job) {
          beautifying = null;
          if (job.source === selected) updateBeautifyButton();
        }
      }
    }
    bar.addEventListener('input', e => {
      if (e.target.type !== 'range' || !selected.length) return;
      tools.setStrength(Number(e.target.value));
      bar.querySelector('[data-edit="natural"]').textContent = beautifyLabel();
    });
    bar.addEventListener('click', e => {
      const id = e.target.closest('button')?.dataset.edit;
      if (!active() || !id) return;
      if (tools.tool === 'shape' && !selected.length) { shape = id; render(); return; }
      if (id === 'free' || id === 'rect') { mode = id; reset(); return; }
      if (id === 'close') return ctx.screenshotOnly ? ctx.leaveScreenshot() : reset();
      if (id === 'redraw') return reset();
      if (id === 'card' && region && ctx.cards) return ctx.cards.create(region);
      if (id === 'png') return ctx.screenshot();
      if (ctx.readOnly || ctx.layers?.writable === false) return;
      if (id === 'paste' && clip.length) return transform(clip, null, true);
      if (!selected.length) return;
      if (id === 'mindmap') {
        natural.exclude(selected);
        return ctx.mindMap.convert(selected.slice());
      }
      if (id === 'flipH') return transform(selected, { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2, sx: -1, sy: 1, keepWidth: true });
      if (id === 'flipV') return transform(selected, { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2, sx: 1, sy: -1, keepWidth: true });
      if (id === 'rot90') return transform(selected, { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2, angle: Math.PI / 2, keepWidth: true });
      if (id === 'word' || id === 'natural') return beautifySelection();
      if (id === 'original') return hasWords ? restoreSelectedWords() : restyleSelection(0);
      if (id === 'copy' || id === 'cut') { clip = selectedContent(selected).slice(); ctx.toast('已复制，可在画布中粘贴'); }
      if (id === 'copy') return render();
      if (id === 'cut' || id === 'remove') return replace(selected, async () => []);
      if (id === 'color') return transform(selected, { color: tools.strokeStyle({}).style.color });
      transform(selected, { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2, scale: id === 'larger' ? 1.2 : 1 / 1.2 });
    });
    function clearMove(preview) {
      if (!preview || preview !== moving) return;
      moving = null;
      ctx.drawDryArea?.(preview.bounds, preview.origin);
    }
    function down(e, p) {
      if (!active()) return false;
      if (drag && e.pointerType === 'touch') return true;
      drag?.session.cancel();
      const start = ctx.toWorld(p);
      if (tools.tool === 'text') { notes.createText(start); tools.selectTool('pen'); return true; }
      const handle = hitHandle(p);
      if (!handle) reset();
      drag = { id: e.pointerId, start, handle, originBox: box ? { ...box } : null, points: [start],
        session: ctx.sessions.open('edit', () => { clearTimeout(drag.timer); clearMove(drag.translation); drag = null; render(); }) };
      if (handle === 'move') {
        // 跨出套索的笔迹仍要整笔重绘，避免在轮廓外留下残影。
        const origin = freeRegion() ? selectionBounds(selectedContent(selected)) : box;
        drag.translation = { ids: new Set(selected.map(e => e.elementId)), wordParts, origin, bounds: origin, box };
      }
      return true;
    }
    function move(e, end = false) {
      if (!drag || e.pointerId !== drag.id) return false;
      const { points, start, handle, originBox, snapped, translation } = drag;
      const p = e.type === 'lostpointercapture' ? (drag.last || start) : ctx.toWorld(ctx.local(e));
      drag.last = p;
      const dx = p.x - start.x, dy = p.y - start.y;
      clearTimeout(drag.timer);
      if (end) { drag.session.close(); drag = null; }
      if (e.type === 'pointercancel' || !active()) { clearMove(translation); render(); return true; }
      if (translation) {
        if (end && Math.hypot(dx, dy) * ctx.view.z < 2) { clearMove(translation); render(); return true; }
        // 拖动期间只重绘新旧位置，等 Worker 生成最终笔画后再撤下预览。
        const previous = translation.bounds;
        moving = translation;
        moving.dx = dx;
        moving.dy = dy;
        moving.bounds = shifted(translation.origin, dx, dy);
        moving.box = shifted(originBox, dx, dy);
        ctx.drawDryArea?.(previous, moving.bounds);
        if (end) transform(selected, { dx, dy }).finally(() => clearMove(translation));
        else renderSelection(moving.box);
        return true;
      }
      if (handle === 'rot' && originBox) {
        const cx = (originBox.minX + originBox.maxX) / 2, cy = (originBox.minY + originBox.maxY) / 2;
        const raw = Math.atan2(p.y - cy, p.x - cx) + Math.PI / 2;
        const deg = raw * 180 / Math.PI;
        const snapped = Math.round(deg / 90) * 90;
        const angle = Math.abs(deg - snapped) <= 4 ? snapped * Math.PI / 180 : raw;
        if (end) {
          if (Math.abs(angle) > 0.01) transform(selected, { x: cx, y: cy, angle, keepWidth: true });
          else render();
        } else renderSelection(originBox, angle);
        return true;
      }
      if (handle && originBox) {
        const minWorld = 8 / ctx.view.z;
        const oldW = originBox.maxX - originBox.minX, oldH = originBox.maxY - originBox.minY;
        let { minX, minY, maxX, maxY } = originBox;
        if (handle.includes('w')) minX = Math.min(p.x, maxX - minWorld);
        if (handle.includes('e')) maxX = Math.max(p.x, minX + minWorld);
        if (handle.includes('n')) minY = Math.min(p.y, maxY - minWorld);
        if (handle.includes('s')) maxY = Math.max(p.y, minY + minWorld);
        if (end) {
          const ax = handle.includes('w') ? originBox.maxX : handle.includes('e') ? originBox.minX : (originBox.minX + originBox.maxX) / 2;
          const ay = handle.includes('n') ? originBox.maxY : handle.includes('s') ? originBox.minY : (originBox.minY + originBox.maxY) / 2;
          const sx = oldW > 1e-3 ? (maxX - minX) / oldW : 1;
          const sy = oldH > 1e-3 ? (maxY - minY) / oldH : 1;
          if (Math.abs(sx - 1) > 0.005 || Math.abs(sy - 1) > 0.005) {
            transform(selected, { x: ax, y: ay, sx, sy, keepWidth: true });
          } else render();
        } else renderSelection({ minX, minY, maxX, maxY });
        return true;
      }
      const sampled = end || distance(points.at(-1), p) * ctx.view.z >= 2;
      if (sampled) points.push(p);
      const movedPx = points.reduce((m, q) => Math.max(m, distance(start, q) * ctx.view.z), 0);
      if (tools.tool === 'shape') {
        if (end && movedPx < 14) { tapSelect(start); return true; }
        const paths = geometry(shape, points, 1 / ctx.view.z);
        if (end) {
          render();
          if (shape === 'auto' && !snapped && paths.length) {
            draw([points], paths);
          } else draw(paths);
        } else if (shape === 'auto') {
          drag.snapped = false;
          preview([points], false);
          const curDrag = drag;
          drag.timer = setTimeout(() => { if (drag === curDrag) { curDrag.snapped = true; preview(paths, false); } }, 1000);
        } else preview(paths, false);
      } else if (end) {
        svg.replaceChildren();
        const poly = mode === 'rect' ? corners(bounds([start, p])) : points;
        if (movedPx < 14) {
          // 缩小时圈一个字也可能不到 14px。按屏幕面积区分小选区和轻点时的抖动。
          let twiceArea = 0;
          const origin = poly[0];
          for (let i = 2; i < poly.length; i++) {
            const a = poly[i - 1], b = poly[i];
            twiceArea += (a.x - origin.x) * (b.y - origin.y) - (a.y - origin.y) * (b.x - origin.x);
          }
          if (Math.abs(twiceArea) * ctx.view.z ** 2 < 2 * 24) {
            if (!ctx.readOnly && !ctx.screenshotOnly) tapSelect(start); else reset();
            return true;
          }
        }
        if (poly.length >= 3) select(poly);
        else reset();
      } else if (mode === 'rect') {
        preview([[...corners(bounds([start, p])), start]]);
      } else if (sampled) {
        if (!drag.line) {
          drag.line = previewLine();
          svg.append(drag.line);
          appendPoint(drag.line, start);
        }
        appendPoint(drag.line, p);
      }
      return true;
    }
    function dispose() {
      for (const t of shapeTimers) clearTimeout(t);
      shapeTimers.clear();
      natural.dispose();
      reset();
    }
    return { get natural() { return natural; }, changeHandwriting, dispose, restoreWord, correctWord, selectElements, scheduleShapeSnap, reset, down, move, owns: id => drag?.id === id, get dragging() { return !!drag; },
      get moving() { return moving; },
      get screenshotRegion() { return tools.tool === 'lasso' ? region || (box && { bounds: box }) : null; },
      canMoveAt: p => tools.tool === 'lasso' && !drag && active() && hitHandle(p) === 'move',
      cancel: id => { if (drag?.id === id) drag.session.cancel(); },
      get selecting() { return selected.length > 0; } };
  }
  // 实时图形美化：仅对明显的大尺寸几何图形（大括号、圆/椭圆、矩形、三角、长直线）自动规整，避免误触普通手写字迹。
  function recognizeAutoShape(raw, unit = 1) {
    if (!raw || raw.length < 48) return null;
    const points = [];
    for (let i = 0; i + 1 < raw.length; i += 6) points.push({ x: raw[i], y: raw[i + 1] });
    if (points.length < 8) return null;
    const box = bounds(points);
    const [tl, tr, br, bl] = corners(box);
    const w = tr.x - tl.x, h = bl.y - tl.y, size = Math.hypot(w, h);
    const a = points[0], b = points.at(-1);
    let pathLen = 0;
    for (let i = 1; i < points.length; i++) pathLen += distance(points[i - 1], points[i]);
    if (pathLen < unit * 40) return null;
    if (h >= Math.max(unit * 48, 48)) {
      const braceHit = detectBrace(points, box, unit);
      if (braceHit) return bracePath(box, braceHit.dir, braceHit.ratio);
    }
    const endDist = distance(a, b);
    if (endDist >= Math.max(unit * 85, 85) && pathLen <= endDist * 1.08) {
      const ux = (b.x - a.x) / endDist, uy = (b.y - a.y) / endDist;
      let maxDev = 0;
      for (const p of points) {
        const dev = Math.abs((p.x - a.x) * uy - (p.y - a.y) * ux);
        if (dev > maxDev) maxDev = dev;
      }
      if (maxDev <= Math.max(unit * 8, endDist * 0.045)) {
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        const deg = ang * 180 / Math.PI;
        if (Math.abs(deg) <= 5 || Math.abs(Math.abs(deg) - 180) <= 5) return [a, { x: b.x, y: a.y }];
        if (Math.abs(Math.abs(deg) - 90) <= 5) return [a, { x: a.x, y: b.y }];
        return [a, b];
      }
    }
    if (Math.min(w, h) >= Math.max(unit * 34, 34) && size >= Math.max(unit * 56, 56)
        && endDist <= size * 0.28 && pathLen >= (w + h) * 1.25 && pathLen <= (w + h) * 2.55) {
      const near = p => points.some(q => Math.hypot((p.x - q.x) / w, (p.y - q.y) / h) < 0.16);
      if ([tl, tr, br, bl].every(near)) return [tl, tr, br, bl, tl];
      const topMid = { x: tl.x + w / 2, y: tl.y };
      if (near(bl) && near(br) && near(topMid) && !near(tl) && !near(tr)) return [bl, topMid, br, bl];
      const cx = (box.minX + box.maxX) / 2, cy = (box.minY + box.maxY) / 2;
      let rx = w / 2, ry = h / 2;
      let err = 0;
      for (const p of points) err += Math.abs(Math.hypot((p.x - cx) / rx, (p.y - cy) / ry) - 1);
      if (err / points.length < 0.22) {
        if (Math.abs(w - h) / Math.max(w, h) < 0.14) { rx = ry = (w + h) / 4; }
        const path = [];
        for (let i = 0; i <= 64; i++) {
          const t = (i / 64) * Math.PI * 2;
          path.push({ x: cx + rx * Math.cos(t), y: cy + ry * Math.sin(t) });
        }
        return path;
      }
    }
    return null;
  }
  Object.assign(NS, { mountEditTools, shapePaths: geometry, recognizeAutoShape, insideSelection: inside, intersectsSelection, strokesInSelection });
})(typeof window !== 'undefined' ? window : globalThis);
