// 脑图只接管专用工具下的节点手势。落笔、双指仲裁和保存仍由画布编辑器负责。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const model = NS.mindMapModel;
  const clone = map => ({ ...map, nodes: map.nodes.map(n => ({ ...n })) });
  const empty = () => ({ v: 1, layout: 'right', nodes: [] });
  const nodeOf = (map, id) => map.nodes.find(n => n.id === id);
  const rect = n => ({ minX: n.x, minY: n.y, maxX: n.x + n.w, maxY: n.y + n.h });
  const center = n => ({ x: n.x + n.w / 2, y: n.y + n.h / 2 });

  NS.mountMindMap = function mountMindMap(ctx, options) {
    const { tools } = options;
    let enabled = false, annotating = false, annotations = true;
    let selected = null, drag = null, draft = null, lastTap = null, dragFrame = null;
    const cards = NS.mountMindMapCards(ctx, { ...options, onSaved: render });
    const view = NS.mountMindMapView(ctx, { ...options, action, changeText });
    const editing = e => enabled && !!e.map && ctx.layers.canEdit(e.element);
    const entries = () => ctx.visible.filter(editing);
    const find = (id, list = entries()) => list.find(e => nodeOf(e.map, id));
    const current = e => ctx.cache.get(e.elementId)?.element.version === e.version;

    function cancelDragFrame() {
      if (dragFrame !== null) { cancelAnimationFrame(dragFrame); dragFrame = null; }
    }
    function render() {
      cancelDragFrame();
      if (!enabled || ctx.disposed) return;
      const list = entries();
      const picked = find(selected, list);
      if (drag?.preview) {
        const index = list.indexOf(drag.entry);
        if (index >= 0) list[index] = { ...drag.entry, map: drag.preview };
      }
      view.render({ entries: list, current: picked || list[0], selected, annotating, annotations, draft, drag,
        cardCount: cards.count() });
    }
    function reset() {
      drag?.session.cancel();
      draft = selected = lastTap = null;
      annotating = false;
      annotations = true;
    }
    function toolChanged() {
      const on = tools.tool === 'mindmap' && !ctx.readOnly;
      if (on === enabled) return;
      view.finishText();
      reset();
      enabled = on;
      view.show(on);
      ctx.overview.relayout();
      ctx.drawDry();
    }

    // 独立主题各自存储。跨树拼接或转节点时，目标更新和原内容移除只能作为同一次操作保存、撤销。
    function commit(changes, strokes = []) {
      if (ctx.readOnly || ctx.disposed || !ctx.layers.writable) return false;
      if (ctx.historyTask) { ctx.toast('正在撤销或重做，请稍后再试'); return false; }
      const sources = changes.map(c => c.entry).filter(Boolean);
      if (sources.some(e => !current(e.element) || !ctx.layers.canEdit(e.element)) ||
          strokes.some(s => !current(s) || !ctx.layers.canEdit(s))) {
        ctx.toast('内容已变化，请重新选择');
        return false;
      }
      const added = [], removed = strokes.slice(), updated = [], replacements = [];
      for (const { entry, map } of changes) {
        const before = entry?.element;
        if (!map.nodes.length) { removed.push(before); continue; }
        const bounds = model.bounds(map);
        if (!bounds || !ctx.canCover(bounds)) { ctx.toast('分支超出画布页数或范围限制'); return false; }
        const payload = model.payload(map);
        // 同步消息还要容纳 Base64 和元数据。超限时不移除任何原笔迹。
        if (payload.length > 16 * 1024 * 1024) { ctx.toast('脑图过大，请分成多个主题'); return false; }
        const element = { elementId: before?.elementId || ctx.newId(), kind: 'mindmap', z: before?.z || ctx.nextZ(),
          bounds, payload, version: ctx.nextVersion(before?.version) };
        if (before) updated.push({ before, after: element });
        else added.push(element);
        replacements.push({ element, map });
      }
      if (removed.length) ctx.removeIds(removed.map(e => e.elementId));
      for (const next of replacements) {
        if (ctx.cache.has(next.element.elementId)) ctx.putEntry(next, { layout: true });
        else ctx.addEntries([next]);
      }
      const ops = [
        ...added.map(element => ({ op: 'add', element })),
        ...updated.map(({ after }) => ({ op: 'update', element: after })),
        ...removed.map(e => ({ op: 'delete', elementId: e.elementId, version: ctx.nextVersion() })),
      ];
      ctx.enqueue(async () => {
        await ctx.write(ops);
        ctx.record({ added, removed, updated });
      });
      ctx.drawDry();
      return true;
    }
    function focus(n) {
      selected = n.id;
      const { x, y, z } = ctx.view;
      if (n.x * z + x < 56 || (n.x + n.w) * z + x > ctx.width - 18 ||
          n.y * z + y < 68 || (n.y + n.h) * z + y > ctx.height - 70) options.locate({ bounds: rect(n) });
    }
    function add(entry, parent) {
      const map = entry ? clone(entry.map) : empty();
      const p = ctx.toWorld({ x: Math.max(160, ctx.width * .32), y: ctx.height / 2 });
      const node = model.add(map, { id: ctx.newId(), parent, ...(!parent && { x: p.x - 98, y: p.y - 39 }) });
      if (node && commit([{ entry, map }])) focus(node);
    }
    function changeText(node, title, sub) {
      const entry = find(node.id);
      if (entry && node === nodeOf(entry.map, node.id) && (node.title !== title || node.sub !== sub)) {
        const map = clone(entry.map);
        model.setText(nodeOf(map, node.id), title, sub);
        commit([{ entry, map }]);
      }
      // 失焦可能来自节点移出视口，不能在移除 DOM 的过程中同步重入渲染。
      ctx.drawDry();
    }
    function convert(elements, parent = null) {
      if (!elements.length) return ctx.toast('请先写下内容');
      const entry = parent && find(parent);
      if (parent && !entry) return ctx.toast('父节点已改变，原笔迹已保留');
      const map = entry ? clone(entry.map) : empty();
      const node = model.fromStrokes(map, ctx.newId(), elements);
      if (!node) return ctx.toast('请只圈选手写笔迹');
      if (parent && !model.reparent(map, node.id, parent)) return;
      if (!commit([{ entry, map }], elements)) return;
      if (!enabled) tools.selectTool('mindmap');
      draft = null;
      focus(node);
      render();
    }
    function guide(point, parent) {
      return { x: point.x - 90, y: point.y - 36, w: 180, h: 72, parent };
    }
    function beginWriting(area) {
      draft = { ...area, elements: [] };
      annotating = false;
      selected = null;
      render();
    }
    function action(key) {
      if (ctx.readOnly || ctx.disposed || ctx.active || drag || !enabled) return;
      // 反做会异步替换缓存。等到它完成再按稳定的节点 ID 取新图，避免旧副本覆盖刚恢复的分支。
      if (ctx.historyTask && key !== 'exit') {
        const id = selected;
        return ctx.historyTask.then(() => {
          if (id === selected && (!id || find(id))) action(key);
        });
      }
      view.finishText();
      if (key === 'exit') return tools.selectTool('pen');
      if (key === 'toggle' || key === 'annotation') {
        if (key === 'annotation') {
          draft = null;
          annotating = true;
          annotations = true;
        } else {
          annotations = !annotations;
          if (!annotations) annotating = false;
        }
        ctx.overview.relayout();
        return ctx.drawDry();
      }
      if (key === 'cancel' || key === 'edit') {
        draft = null;
        annotating = false;
        return render();
      }
      if (!ctx.layers.writable) return ctx.toast('请先选择可写图层');
      if (key === 'clear' && annotating && annotations) return ctx.onClearPage(true);
      if (key === 'convert') {
        tools.selectTool('lasso');
        return ctx.toast('圈选手写笔迹，再点「转节点」');
      }
      if (key === 'finish') {
        const writing = draft;
        // 等最后一笔生成原迹，避免快速点击完成时漏掉末笔。
        return options.flush().then(result => {
          if (!writing || writing !== draft || ctx.disposed) return;
          if (!result.success) return ctx.toast('原笔迹尚未保存，请稍后再试');
          convert(writing.elements.filter(current), writing.parent);
        }).catch(ctx.fail);
      }
      if (draft) return;
      if (key === 'write') return beginWriting(guide(ctx.toWorld({ x: ctx.width / 2, y: ctx.height / 2 }), null));
      annotating = false;
      if (key === 'root') return add(null, null);
      const entry = selected ? find(selected) : entries()[0];
      if (!entry) return ctx.toast('请先创建一个主题');
      const map = clone(entry.map);
      const n = nodeOf(map, selected) || map.nodes.find(n => !n.parent);
      if (key === 'child') return add(entry, n.id);
      if (key === 'sibling') return n.parent && add(entry, n.parent);
      if (key === 'cards') return cards.open(entry, n);
      if (key === 'tidy' || key === 'layout') {
        if (key === 'layout') map.layout = map.layout === 'both' ? 'right' : 'both';
        model.tidy(map);
        if (commit([{ entry, map }])) options.locate({ bounds: model.bounds(map) });
        return;
      }
      if (key === 'detach' && n.parent) {
        const branch = model.branch(map, n.id);
        model.remove(map, n.id);
        n.parent = null;
        if (n.ink?.length) n.loose = true;
        commit([{ entry, map }, { map: { ...map, nodes: branch } }]);
        return;
      }
      if (key === 'delete') {
        model.remove(map, n.id);
        selected = n.parent;
      } else if (key === 'style') {
        const styles = ['hand', 'card', 'solid'];
        n.style = styles[(styles.indexOf(n.style) + 1) % styles.length];
        model.setText(n, n.title);
      } else if (key === 'fold') n.folded = !n.folded;
      else if (model.colors.includes(key)) n.color = key;
      else return;
      commit([{ entry, map }]);
    }

    function down(e, p) {
      if (!enabled || draft || annotating) return false;
      if (drag) return true;
      view.finishText();
      const id = e.target.closest('.mkc-mm-node')?.dataset.node;
      const entry = id && find(id);
      if (!entry) { selected = lastTap = null; render(); return false; }
      e.preventDefault();
      const key = e.target.closest('[data-mm]')?.dataset.mm;
      drag = { pid: e.pointerId, start: p, entry, id, key, sub: !!e.target.closest('.mkc-mm-sub'),
        session: ctx.sessions.open('mindmap', () => { drag = null; lastTap = null; render(); }) };
      return true;
    }
    function targetFor(d, node) {
      const c = center(node);
      let best = null, distance = node.loose ? 240 / ctx.view.z : Infinity;
      for (const n of d.candidates) {
        if (n.id === node.parent) continue;
        if (!node.loose && (c.x < n.x || c.x > n.x + n.w || c.y < n.y || c.y > n.y + n.h)) continue;
        const p = center(n), dist = Math.hypot(c.x - p.x, c.y - p.y);
        if (dist < distance) { best = n; distance = dist; }
      }
      return best;
    }
    function move(e, p) {
      const d = drag;
      if (!d || d.pid !== e.pointerId) return false;
      const dx = p.x - d.start.x, dy = p.y - d.start.y;
      if (!d.moved && Math.hypot(dx, dy) < ctx.PAN_SLOP) return true;
      d.moved = true;
      if (d.key === 'add') d.guide = guide(ctx.toWorld(p), d.id);
      else if (!d.key) {
        if (!d.preview) {
          d.preview = clone(d.entry.map);
          d.moving = model.branch(d.preview, d.id);
          d.branch = new Set(d.moving.map(n => n.id));
          d.candidates = entries().flatMap(e => model.visible(e.map)).filter(n => !d.branch.has(n.id));
          d.original = nodeOf(d.entry.map, d.id);
        }
        const n = d.moving[0], mx = d.original.x + dx / ctx.view.z - n.x, my = d.original.y + dy / ctx.view.z - n.y;
        for (const item of d.moving) { item.x += mx; item.y += my; }
        d.target = targetFor(d, n);
      }
      if (dragFrame === null) dragFrame = requestAnimationFrame(render);
      return true;
    }
    function drop(d) {
      const map = d.preview, changes = [{ entry: d.entry, map }];
      if (d.target) {
        const dest = find(d.target.id);
        if (!dest) return;
        let tree = map;
        if (dest !== d.entry) {
          tree = clone(dest.map);
          tree.nodes.push(...model.branch(map, d.id));
          model.remove(map, d.id);
          changes.push({ entry: dest, map: tree });
        }
        if (!model.reparent(tree, d.id, d.target.id)) return;
      }
      if (!commit(changes)) return false;
      if (d.target) ctx.toast('已拼入「' + (d.target.title || '手写节点') + '」');
      return true;
    }
    function up(e) {
      const d = drag;
      if (!d || d.pid !== e.pointerId) return false;
      if (e.type !== 'pointerup' || ctx.readOnly || !current(d.entry.element)) { d.session.cancel(); return true; }
      move(e, ctx.local(e));
      d.session.close();
      drag = null;
      selected = d.id;
      if (d.guide || d.preview) {
        lastTap = null;
        cancelDragFrame();
        // 进入手写立即显示引导框。拖放成功由 commit 预约的画布帧统一刷新。
        if (d.guide) beginWriting(d.guide);
        else if (!drop(d)) render();
        return true;
      }
      const now = performance.now();
      if (!d.moved && d.key) action(d.key === 'add' ? 'child' : d.key);
      else if (!ctx.historyTask && !d.moved && lastTap?.id === d.id && now - lastTap.time < 380) {
        view.editText(nodeOf(d.entry.map, d.id), d.sub);
        lastTap = null;
        return true;
      }
      lastTap = !d.moved && !d.key ? { id: d.id, time: now } : null;
      render();
      return true;
    }
    function locate(entry, node) {
      options.locate({ bounds: rect(node) });
      const layer = ctx.layers.idOf(entry.element);
      if (ctx.readOnly || !ctx.layers.isVisible(entry.element) || ctx.layers.list.find(l => l.id === layer)?.locked) return;
      if (!ctx.layers.canEdit(entry.element)) options.changeLayer('select', layer);
      if (!ctx.layers.canEdit(entry.element)) return;
      tools.selectTool('mindmap');
      reset();
      if (!ctx.cache.has(entry.element.elementId)) ctx.addEntries([entry]);
      const map = clone(entry.map), byId = new Map(map.nodes.map(n => [n.id, n]));
      let changed = false;
      for (let p = byId.get(node.parent); p; p = byId.get(p.parent)) {
        if (p.folded) { changed = true; p.folded = false; }
      }
      if (changed) commit([{ entry, map }]);
      selected = node.id;
      render();
    }
    return {
      editing, render, convert, locate, reset, toolChanged, down, move, up, finishText: view.finishText,
      moveView() { if (enabled) view.moveView(selected); },
      get busy() { return !!draft || cards.active; },
      get writing() { return enabled && (annotating || !!draft); },
      get annotationsHidden() { return enabled && !annotations; },
      restoreIds(restored) {
        if (draft) draft.elements = draft.elements.map(e => restored.get(e.elementId) || e);
      },
      strokeTarget: () => enabled && (draft || (annotating ? 'annotation' : null)),
      canWriteAt: p => !!draft && ctx.canCover({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y }),
      hidden: e => enabled && !annotations && NS.isMindAnnotation(e.element),
      owns: id => drag?.pid === id,
      cancel(id) { if (drag?.pid === id) drag.session.cancel(); },
      onKey(e) {
        if (cards.active) return true;
        if (!enabled || e.type !== 'keydown' || e.key !== 'Escape') return false;
        if (drag) drag.session.cancel();
        else if (draft || annotating) action('cancel');
        else tools.selectTool('pen');
        return true;
      },
      destroy() { reset(); cancelDragFrame(); cards.destroy(); view.destroy(); },
    };
  };
})(typeof window !== 'undefined' ? window : globalThis);
