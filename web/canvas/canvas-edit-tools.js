// 编辑只在显式选中工具时接收事件。预览用 SVG，保存仍使用共享矢量笔迹。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const shapes = { auto: '手绘规整', line: '直线', arrow: '箭头', rect: '矩形', round: '圆角', oval: '椭圆', triangle: '三角', dash: '虚线' };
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
  function geometry(type, points, unit = 1) {
    const a = points[0], b = points.at(-1);
    const box = bounds(type === 'auto' ? points : [a, b]);
    const [tl, tr, br, bl] = corners(box);
    const w = tr.x - tl.x, h = bl.y - tl.y, size = Math.hypot(w, h);
    if (size < unit * 3) return [];
    if (type === 'auto') {
      if (distance(a, b) > size * 0.35 || Math.min(w, h) < unit * 3) type = 'line';
      else {
        const near = p => points.some(q => Math.hypot((p.x - q.x) / w, (p.y - q.y) / h) < 0.12);
        type = [tl, tr, br, bl].every(near) ? 'rect' : near(bl) && near(br) && !near(tl) && !near(tr) ? 'triangle' : 'oval';
      }
    }
    const len = distance(a, b);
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
    const entry = ctx.cache.get(e.elementId);
    return entry ? entry.element.version === e.version : !!ctx.overview?.get(e.elementId, e.version);
  }
  // 停笔后才进写队列。只持有刚写的历史项，保留逐笔撤销；手动美化则整批撤销。
  function naturalQueue(ctx, tools, apply) {
    const waiting = [];
    const pauseMs = 600;
    let timer, disposed = false;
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
        const idle = () => !disposed && !ctx.readOnly && tools.natural.auto && !ctx.inkBusy
          && tools.natural.strength === strength;
        if (!idle()) { schedule(pauseMs); return; }
        const batch = waiting.slice(0, 32);
        const source = batch.flatMap(job => job.elements).filter(e => currentStroke(ctx, e));
        // 预览期间再次落笔，丢弃计算结果，等下一个空隙再应用。
        const done = !source.length || await apply(source, strength, idle, replacements => {
          for (const { step } of batch) step.added = step.added.map(e => replacements.get(e.elementId) || e);
        });
        if (!done) { if (!disposed) schedule(pauseMs); return; }
        waiting.splice(0, batch.length);
        if (!flush && waiting.length) { schedule(0); return; }
      }
    }
    return {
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
      get pending() { return waiting.length > 0; },
      dispose() { disposed = true; clearTimeout(timer); waiting.length = 0; },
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
    const active = () => !ctx.readOnly && ['shape', 'text', 'lasso'].includes(tools.tool);
    const screen = p => ({ x: p.x * ctx.view.z + ctx.view.x, y: p.y * ctx.view.z + ctx.view.y });
    function previewLine(style) {
      const line = document.createElementNS(svg.namespaceURI, 'polyline');
      line.setAttribute('fill', 'none');
      if (style) {
        line.setAttribute('stroke', NS.rgba(style.color));
        line.setAttribute('stroke-width', style.width * ctx.view.z);
        return line;
      }
      const lasso = NS.LASSO_STYLE;
      line.setAttribute('stroke', lasso.color);
      line.setAttribute('stroke-width', lasso.width);
      line.setAttribute('stroke-dasharray', lasso.dash.join(' '));
      line.setAttribute('stroke-linecap', lasso.cap);
      line.setAttribute('stroke-linejoin', lasso.join);
      return line;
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
    function show(items, chosen) {
      bar.innerHTML = Object.entries(items).map(([id, name]) =>
        '<button type="button" data-edit="' + id + '" class="' + (id === chosen ? 'on' : '') + '">' + name + '</button>').join('');
    }
    function render() {
      svg.replaceChildren();
      bar.hidden = !active();
      if (bar.hidden) return;
      if (tools.tool === 'shape') return show(shapes, shape);
      if (tools.tool === 'text') { bar.textContent = '轻点画布插入文本框'; return; }
      if (!selected.length) return show({ free: '自由圈选', rect: '矩形框选', ...(clip.length ? { paste: '粘贴' } : {}) }, mode);
      box = bounds(selected.flatMap(e => corners(e.bounds)));
      const pts = corners(box);
      preview([[...pts, pts[0]]]);
      show({ ...(words ? { word: '实时字迹美化' } : { natural: '实时字迹美化 ' + tools.natural.strength + '%' }), original: '恢复原迹',
        copy: '复制', cut: '剪切', paste: '粘贴', smaller: '缩小', larger: '放大',
        color: '应用笔色', png: '图片', remove: '删除', close: '完成' });
      if (!words) bar.querySelector('[data-edit="natural"]').insertAdjacentHTML('afterend',
        '<input type="range" aria-label="美化强度" min="1" max="100" value="' + tools.natural.strength + '">');
      bar.querySelector('[data-edit="paste"]').disabled = !clip.length;
    }
    function reset() {
      epoch++;
      drag?.session.cancel();
      selected = []; box = null;
      render();
    }
    function select(poly) {
      const ticket = ++epoch;
      ctx.enqueue(async () => {
        if (ticket !== epoch) return;
        const hits = await strokesInSelection(ink, ctx.visible, poly, () => ticket !== epoch);
        if (ticket !== epoch) return;
        selected = hits;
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
    function replace(removed, prepare) {
      const ticket = ++epoch;
      selected = []; box = null;
      render();
      ctx.enqueue(async () => {
        if (removed.some(e => !ctx.cache.has(e.elementId))) return;
        const added = await prepare();
        await commitEdit(removed, added, await toEntries(added), () => {
          ctx.record({ added, removed });
          if (ticket === epoch && tools.tool === 'lasso') { selected = added.slice(); render(); }
        });
      });
    }
    function strokeElement({ bytes, bounds: [minX, minY, maxX, maxY] }, z) {
      return { elementId: ctx.newId(), z, version: ctx.nextVersion(),
        kind: 'stroke', payload: bytes, bounds: { minX, minY, maxX, maxY } };
    }
    async function restyle(source, strength, valid, onApply) {
      const replacements = new Map(), removed = [], added = [], entries = [];
      for (let start = 0; start < source.length; start += 64) {
        if (!valid()) return false;
        const batch = source.slice(start, start + 64);
        const result = await ink.restyle(batch.map(e => e.payload), strength);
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
        if (fresh.length) entries.push(...await toEntries(fresh));
      }
      if (!valid() || !source.every(e => currentStroke(ctx, e))) return false;
      if (added.length) await commitEdit(removed, added, entries, () => onApply(replacements, added, removed));
      return true;
    }
    // 同一批笔迹只进入一个队列。宿主支持识别时，拿不准的词保留原迹。
    const words = ctx.recognizeHandwriting && NS.handwritingQueue(ctx, tools.natural,
      (source, word, valid) => replaceWord(source, () => [word], valid));
    const natural = words || naturalQueue(ctx, tools, (source, strength, valid, updateHistory) => {
      const ticket = epoch;
      return restyle(source, strength, () => ticket === epoch && valid(), replacements => {
        updateHistory(replacements);
        if (selected.some(e => replacements.has(e.elementId))) {
          selected = selected.map(e => replacements.get(e.elementId) || e);
          render();
        }
      });
    });
    // 整词替换和恢复各是一笔编辑。提交前再次检查所有原始 ID 和版本，防止识别覆盖撤销或擦除。
    function replaceWord(source, makeElements, valid) {
      const current = () => !ctx.disposed && !ctx.readOnly && valid() && source.every(e => currentStroke(ctx, e));
      return ctx.enqueue(async () => {
        if (!current()) return;
        const added = makeElements().map(e => ({ ...e, elementId: ctx.newId(), version: ctx.nextVersion() }));
        const entries = await toEntries(added);
        if (!current()) return;
        await commitEdit(source, added, entries, () => {
          ctx.record({ added, removed: source });
          if (selected.some(e => source.includes(e))) reset();
        });
      });
    }
    function restoreWord({ element, note }) {
      if (note.handwriting) return replaceWord([element], () => note.handwriting.strokes.map(({ b, bounds, z }) =>
        ({ kind: 'stroke', z, bounds, payload: NS.noteInkBytes(b) })), () => true);
    }
    function restyleSelection(strength) {
      const ticket = ++epoch, source = selected;
      natural.exclude(source);
      // 已确认的美化独立于选框生命周期。完成、换笔或旋转屏幕只关闭选框。
      ctx.enqueue(() => restyle(source, strength, () => !ctx.disposed && !ctx.readOnly, (replacements, added, removed) => {
        ctx.record({ added, removed });
        // 同一选区连续点美化、恢复时，排队中的下一条命令也要拿到新 ID。
        source.forEach((e, i) => { source[i] = replacements.get(e.elementId) || e; });
        if (ticket === epoch && active()) render();
      }));
    }
    function transform(source, change, copy = false) {
      replace(copy ? [] : source, async () => {
        const result = await ink.transform(source.map(e => e.payload), change);
        if (result.length !== source.length) throw new Error('变换失败，请缩小选区');
        return result.map((item, i) => strokeElement(item, copy ? ctx.nextZ() : source[i].z));
      });
    }
    function draw(paths) {
      if (!paths.length) return;
      const style = { ...tools.strokeStyle({}).style, tool: NS.TOOL.FINELINER, flags: 0, speed: 0 };
      replace([], async () => {
        const result = [];
        for (const path of paths) {
          const raw = path.flatMap(({ x, y }) => [x, y, .5, 0, 0, 0]);
          result.push(...await NS.strokeElements(ink, { raw, style, gain: 0, stabilization: 0, tolerance: 0,
            elementId: ctx.newId(), z: ctx.nextZ(), version: ctx.nextVersion() }));
        }
        return result;
      });
    }
    bar.addEventListener('input', e => {
      if (e.target.type !== 'range' || !selected.length) return;
      tools.setStrength(Number(e.target.value));
      bar.querySelector('[data-edit="natural"]').textContent = '实时字迹美化 ' + tools.natural.strength + '%';
    });
    bar.addEventListener('click', e => {
      const id = e.target.closest('button')?.dataset.edit;
      if (!active() || !id) return;
      if (tools.tool === 'shape') { shape = id; render(); return; }
      if (id === 'free' || id === 'rect') { mode = id; reset(); return; }
      if (id === 'close') return reset();
      if (id === 'paste' && clip.length) {
        const b = bounds(clip.flatMap(e => corners(e.bounds)));
        const p = ctx.toWorld({ x: ctx.width / 2, y: ctx.height / 2 });
        return transform(clip, { dx: p.x - (b.minX + b.maxX) / 2, dy: p.y - (b.minY + b.maxY) / 2 }, true);
      }
      if (!selected.length) return;
      if (id === 'word' && words) {
        natural.exclude(selected);
        return words.convert(selected.slice());
      }
      if (id === 'natural') return restyleSelection(tools.natural.strength);
      if (id === 'original') return restyleSelection(0);
      if (id === 'png') {
        const list = selected.slice();
        NS.exportCanvas({ queryViewport: async () => list, saveExport: ctx.store.saveExport?.bind(ctx.store) }, ink,
          { title: '画布选区', format: 'png' }).catch(ctx.fail);
        return;
      }
      if (id === 'copy' || id === 'cut') { clip = selected.slice(); ctx.toast('已复制，可在画布中粘贴'); }
      if (id === 'copy') return render();
      if (id === 'cut' || id === 'remove') return replace(selected, async () => []);
      if (id === 'color') return transform(selected, { color: tools.strokeStyle({}).style.color });
      transform(selected, { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2, scale: id === 'larger' ? 1.2 : 1 / 1.2 });
    });
    function down(e, p) {
      if (!active()) return false;
      if (drag && e.pointerType === 'touch') return true;
      drag?.session.cancel();
      const start = ctx.toWorld(p);
      if (tools.tool === 'text') { notes.createText(start); tools.selectTool('pen'); return true; }
      const moving = box && inside(start, corners(box));
      if (!moving) reset();
      drag = { id: e.pointerId, start, moving, points: [start],
        session: ctx.sessions.open('edit', () => { clearTimeout(drag.timer); drag = null; render(); }) };
      return true;
    }
    function move(e, end = false) {
      if (!drag || e.pointerId !== drag.id) return false;
      const { points, start, moving } = drag;
      const p = ctx.toWorld(ctx.local(e));
      const dx = p.x - start.x, dy = p.y - start.y;
      clearTimeout(drag.timer);
      if (end) { drag.session.close(); drag = null; }
      if (e.type === 'pointercancel' || !active()) { render(); return true; }
      if (moving) {
        if (end && Math.hypot(dx, dy) * ctx.view.z >= 2) transform(selected, { dx, dy });
        else if (end) render();
        else {
          const pts = corners(box).map(q => ({ x: q.x + dx, y: q.y + dy }));
          preview([[...pts, pts[0]]]);
        }
        return true;
      }
      const sampled = end || distance(points.at(-1), p) * ctx.view.z >= 2;
      if (sampled) points.push(p);
      if (tools.tool === 'shape') {
        const paths = geometry(shape, points, 1 / ctx.view.z);
        if (end) { render(); draw(paths); }
        else if (shape === 'auto') {
          preview([points], false);
          drag.timer = setTimeout(() => preview(paths, false), 300);
        } else preview(paths, false);
      } else if (end) {
        const poly = mode === 'rect' ? corners(bounds([start, p])) : points;
        svg.replaceChildren();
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
    return { natural, restoreWord, reset, down, move, owns: id => drag?.id === id, get dragging() { return !!drag; },
      get selecting() { return selected.length > 0; } };
  }
  Object.assign(NS, { mountEditTools, shapePaths: geometry, insideSelection: inside, intersectsSelection, strokesInSelection });
})(typeof window !== 'undefined' ? window : globalThis);
