// 胶带只负责遮挡和自测。输入沿用画布的防误触、指针捕获和双指会话。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  function mountTapes(ctx, options) {
    const { root, view } = ctx;
    const { pages, tools, update, prepare, locate, openLayers } = options;
    const model = NS.tapeModel;
    const world = document.createElement('div');
    world.className = 'mkc-tape-world';
    world.setAttribute('aria-hidden', 'true');
    root.append(world);
    const quickbar = document.createElement('div');
    quickbar.className = 'mkc-tape-quickbar';
    quickbar.hidden = true;
    root.append(quickbar);
    NS.guardCanvasControl(quickbar, ctx, options.isPalm);
    quickbar.addEventListener('click', e => {
      const btn = e.target.closest('button[data-tq]');
      if (!btn) return;
      e.stopPropagation();
      const op = btn.dataset.tq;
      const t = item(selected);
      if (!t) return;
      if (op === 'remove') {
        if (layer.locked || ctx.readOnly) return ctx.toast('请先解锁胶带层');
        commit(layer.items.filter(row => row !== t), null);
      } else if (op === 'edit') {
        if (layer.locked || ctx.readOnly) return ctx.toast('请先解锁胶带层');
        const id = t.id;
        switchMode('tape');
        selected = id;
        render();
      } else if (op === 'color') {
        action('color', (t.color + 1) % model.palette.length);
      } else if (op === 'copy') {
        if (layer.locked || ctx.readOnly) return ctx.toast('请先解锁胶带层');
        const copy = { ...t, id: ctx.newId(), x: t.x + 16, y: t.y + 16 };
        commit([...layer.items, copy], copy.id);
      } else if (op === 'card' && cards) {
        action('make', t.id);
      }
    });
    const onKeyDown = e => {
      if ((e.key !== 'Delete' && e.key !== 'Backspace') || mode === 'write' || !selected) return;
      if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target?.isContentEditable) return;
      const t = item(selected);
      if (!t) return;
      e.preventDefault();
      if (layer.locked || ctx.readOnly) return ctx.toast('请先解锁胶带层');
      commit(layer.items.filter(row => row !== t), null);
    };
    window.addEventListener('keydown', onKeyDown);
    for (const el of root.querySelectorAll('[data-tool="tape"], .mkc-tape-layer')) {
      NS.guardCanvasControl(el, ctx, options.isPalm);
    }
    const panel = NS.mountTapePanel(ctx, action, options.isPalm);
    const cards = options.cards?.saveBatch && NS.mountTapeCards(ctx, {
      ...options, onSaved() { ctx.cards.refresh(); ctx.cards.layout(); renderPanel(); },
    });
    let layer = model.read(options.layer), mode = 'write', shape = 'line', width = 42, color = 0;
    let selected = null, drag = null, page = null, lastTransform = '', focusTimer;
    const revealed = new Set(), nodes = new Map(), history = [], redo = [], originals = [];
    const item = id => layer.items.find(t => t.id === id);
    const onPage = (key = page) => layer.items.filter(t => model.pageKey(t) === key);
    const editing = () => mode === 'tape' && !layer.locked && !ctx.readOnly;
    const currentPage = () => NS.outlineModel.activePage(pages, view, ctx.width, ctx.height);
    const shown = () => layer.visible || mode !== 'write';

    function renderQuickbar() {
      const t = mode !== 'write' && !drag && selected && item(selected);
      if (!t || ctx.readOnly) { quickbar.hidden = true; return; }
      const sx = (t.x + t.w / 2) * view.z + view.x;
      const sy = t.y * view.z + view.y - 10;
      quickbar.style.left = Math.max(90, Math.min(ctx.width - 90, sx)) + 'px';
      quickbar.style.top = Math.max(48, Math.min(ctx.height - 24, sy)) + 'px';
      quickbar.innerHTML = mode === 'tape'
        ? '<button type="button" data-tq="color">换色</button>'
          + '<button type="button" data-tq="copy">复制</button>'
          + (cards ? '<button type="button" data-tq="card">制卡</button>' : '')
          + '<button type="button" class="danger" data-tq="remove">删除</button>'
        : '<button type="button" data-tq="edit">编辑</button>'
          + '<button type="button" class="danger" data-tq="remove">删除</button>';
      quickbar.hidden = false;
    }
    function renderPanel() {
      const items = onPage();
      panel.render({ mode, items: items.map(t => ({ ...t, linked: !!ctx.cards?.hasTape(t.id) })), revealed, selected, color, shape, width,
        locked: layer.locked, visible: shown(), readOnly: ctx.readOnly, canMakeCards: !!cards });
      renderQuickbar();
    }
    // 手势帧只更新一次世界坐标变换，不清屏、不重画笔迹，也不逐条修改 DOM。
    function moveView() {
      if (!layer.items.length && !drag && !originals.length) return;
      const transform = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.z + ')';
      if (transform !== lastTransform) {
        world.style.transform = lastTransform = transform;
        if (!quickbar.hidden) renderQuickbar();
      }
    }
    function syncView() {
      moveView();
      if (mode === 'write' || drag) return;
      const next = currentPage();
      if (page === next) return;
      page = next;
      nodes.get(selected)?.classList.remove('picked');
      selected = null;
      renderPanel();
    }
    function position(el, t) {
      el.style.left = t.x + 'px';
      el.style.top = t.y + 'px';
      el.style.width = t.w + 'px';
      el.style.height = t.h + 'px';
      el.style.fontSize = Math.min(18, t.h * .48, t.w * .4) + 'px';
    }
    function display(t, index) {
      let el = nodes.get(t.id);
      if (!el) {
        el = document.createElement('span');
        el.className = 'mkc-tape';
        world.append(el);
        nodes.set(t.id, el);
      }
      position(el, t);
      const [fill, ink] = model.palette[t.color];
      el.style.setProperty('--tape', fill);
      el.style.color = ink;
      el.classList.toggle('revealed', revealed.has(t.id));
      el.classList.toggle('picked', editing() && selected === t.id);
      el.classList.toggle('starred', mode === 'test' && !!t.starred);
      const number = String(index).padStart(2, '0');
      if (el.dataset.number !== number) el.dataset.number = number;
      return el;
    }
    function render() {
      options.onHistoryChange();
      world.hidden = !shown();
      const counts = new Map(), live = new Set(layer.items.map(t => t.id));
      for (const [id, el] of nodes) {
        if (!live.has(id)) { el.remove(); nodes.delete(id); }
      }
      // 撤销删除时恢复原有叠放顺序，与从后往前命中的顺序一致。
      let next = world.firstChild;
      for (const t of layer.items) {
        const key = model.pageKey(t), index = (counts.get(key) || 0) + 1;
        counts.set(key, index);
        const el = display(t, index);
        if (next && el !== next) world.insertBefore(el, next);
        next = el.nextSibling;
      }
      moveView();
      renderPanel();
    }
    function clearFocus() {
      if (!focusTimer) return;
      clearTimeout(focusTimer);
      focusTimer = null;
      for (const el of originals.splice(0)) el.remove();
      for (const el of world.querySelectorAll('.located')) el.classList.remove('located');
    }
    function setMode(next) {
      cancel();
      clearFocus();
      if (mode === 'test') options.previewLayers();
      mode = next;
      selected = null;
      revealed.clear();
      root.classList.toggle('mkc-taping', mode !== 'write');
      page = currentPage();
      render();
    }
    function toolChanged() {
      if (tools.tool === 'tape') {
        prepare();
        setMode(layer.items.length || ctx.readOnly ? 'test' : 'tape');
      } else if (mode !== 'write') setMode('write');
    }
    function switchMode(next) {
      if (next === 'write') return tools.selectTool('pen');
      if (ctx.readOnly && next === 'tape') return ctx.toast('只读画布可以自测，不能修改胶带');
      if (tools.tool !== 'tape') tools.selectTool('tape');
      if (mode !== next) setMode(next);
    }
    function save(next) {
      if (ctx.readOnly || ctx.disposed || !update(next)) return false;
      layer = next;
      return true;
    }
    // 只保留胶带列表的不可变版本，锁定和显隐不随撤销回滚。
    function commit(items, pick) {
      if (layer.locked || !saveItems(items, history)) return;
      redo.length = 0;
      selected = pick;
      render();
    }
    function saveItems(items, stack) {
      const previous = layer.items;
      if (!save({ ...layer, items })) return false;
      stack.push(previous);
      if (stack.length > 100) stack.shift();
      return true;
    }
    // 橡皮操作由书写层的一次撤销管理。胶带历史里的旧快照不能提前复活已擦除的胶带。
    const erased = new Set();
    function changeErased(rows, restore) {
      if (layer.locked || !layer.visible || ctx.readOnly || drag) return false;
      const ids = new Set(rows.map(row => row.tape.id));
      const items = layer.items.filter(t => !ids.has(t.id));
      if (restore) {
        if (items.length !== layer.items.length) return false;
        for (const { tape, index } of rows) items.splice(index, 0, tape);
      } else if (rows.some(({ tape }) => item(tape.id) !== tape)) return false;
      if (!save({ ...layer, items })) return false;
      for (const id of ids) {
        if (restore) erased.delete(id);
        else erased.add(id);
      }
      selected = null;
      render();
      return true;
    }
    function eraseHits(hits) {
      const rows = [];
      layer.items.forEach((tape, index) => { if (hits.has(tape)) rows.push({ tape, index }); });
      return rows.length && changeErased(rows, false) ? rows : null;
    }
    function applyHistory(isRedo) {
      if (mode === 'write') return false;
      if (!editing() || drag) { ctx.toast('请在未锁定的贴胶带模式中撤销'); return true; }
      const from = isRedo ? redo : history;
      if (!from.length) return true;
      // 编辑撤销不回退后来的难点标记，已有的保存批次和历史快照始终不变。
      const stars = new Map(layer.items.map(t => [t.id, t.starred]));
      const items = from[from.length - 1].filter(t => !erased.has(t.id)).map(t => stars.has(t.id) && stars.get(t.id) !== t.starred
        ? { ...t, starred: stars.get(t.id) } : t);
      if (saveItems(items, isRedo ? history : redo)) {
        from.pop();
        selected = null;
        render();
      }
      return true;
    }
    function changeLayer(key) {
      if (drag || !save({ ...layer, [key]: key === 'visible' ? !shown() : !layer.locked })) return;
      if (key === 'visible' && !layer.visible && mode !== 'write') return switchMode('write');
      selected = null;
      render();
    }
    function toggle(id) {
      const t = item(id);
      if (mode !== 'test' || !t) return;
      clearFocus();
      page = model.pageKey(t);
      selected = id;
      if (!revealed.delete(id)) revealed.add(id);
      nodes.get(id)?.classList.toggle('revealed', revealed.has(id));
      renderPanel();
    }
    function action(name, value) {
      if (ctx.disposed || ctx.active || drag || cards?.active) return;
      // 惯性期间只变换世界层。执行命令前停在当前页，丢弃上一页列表里已经过期的单条操作。
      const before = page;
      if (!options.settleView()) return;
      if (before !== page && (name === 'star' || name === 'toggle' || (name === 'make' && value))) return;
      const t = item(selected);
      if (name === 'mode') return switchMode(value);
      if (name === 'layers') { panel.collapse?.(); return openLayers(); }
      if (name === 'make' && cards) {
        const items = onPage();
        const ids = value ? [value] : items.filter(row => row.starred).map(row => row.id);
        return cards.open(items, ids.length ? ids : items.map(row => row.id));
      }
      if (name === 'toggle') return toggle(value);
      if (name === 'all' || name === 'hide') {
        clearFocus();
        for (const row of onPage()) {
          if (name === 'all') revealed.add(row.id);
          else revealed.delete(row.id);
          nodes.get(row.id)?.classList.toggle('revealed', name === 'all');
        }
        selected = null;
        return renderPanel();
      } else if (name === 'star') {
        if (layer.locked || ctx.readOnly) return ctx.toast('请先解锁胶带层');
        const items = layer.items.map(row => row.id === value ? { ...row, starred: !row.starred } : row);
        if (save({ ...layer, items })) {
          nodes.get(value)?.classList.toggle('starred', !!item(value)?.starred);
        }
        return renderPanel();
      } else if (!editing()) return;
      else if (name === 'color') {
        color = value;
        if (t && t.color !== color) return commit(layer.items.map(row => row === t ? { ...t, color } : row), t.id);
      } else if (name === 'remove' && t) {
        return commit(layer.items.filter(row => row !== t), null);
      } else {
        if (name === 'shape') shape = value;
        if (name === 'width') width = value;
        selected = null;
      }
      render();
    }

    function discardPreview() {
      const { node, kind, item } = drag;
      drag = null;
      if (ctx.disposed) return;
      options.onHistoryChange();
      // 第二指接管时可能还没拖出预览。只回滚有变化的那一条，保留面板和其余胶带。
      if (node && kind === 'new') {
        node.remove();
        nodes.delete(item.id);
      } else if (node) position(node, item);
      options.settleView();
    }
    function down(e, p) {
      clearFocus();
      const origin = ctx.toWorld(p), tile = pages.at(origin.x, origin.y);
      if (drag) return true;
      if (mode === 'write') return;
      const picked = editing() && item(selected);
      const resizing = picked && Math.hypot(picked.x + picked.w - origin.x, picked.y + picked.h - origin.y) <= Math.min(36, 14 / view.z);
      if (!tile && !resizing) return;
      const target = resizing ? picked : model.hit(layer.items, origin, e.pointerType === 'touch' ? Math.min(10 / view.z, 15) : 0);
      if (mode === 'test') return e.pointerType === 'pen' ? null : target?.id;
      if (!editing()) return;
      const source = target ? pages.at(target.x, target.y) : tile;
      if (!source) return;
      const kind = resizing ? 'resize' : target ? 'move' : 'new';
      drag = { id: e.pointerId, kind, origin, p, shape, width, page: pages.rect(source), key: pages.key(source.c, source.r),
        item: target || { id: ctx.newId(), color },
        session: ctx.sessions.open('tape', discardPreview) };
      options.onHistoryChange();
      return true;
    }
    function move(e, p) {
      if (!owns(e.pointerId)) return false;
      if (!drag.preview && Math.hypot(p.x - drag.p.x, p.y - drag.p.y) < 4) return true;
      const point = ctx.toWorld(p);
      const next = drag.kind === 'move' && pages.at(point.x, point.y);
      drag.preview = model.geometry(drag, point, next ? pages.rect(next) : drag.page);
      if (!drag.node) {
        // 第一条胶带之前世界层尚未变换，首帧预览也要使用平移和缩放后的视口。
        moveView();
        drag.node = nodes.get(drag.item.id) || display(drag.preview, onPage(drag.key).length + 1);
      }
      position(drag.node, drag.preview);
      return true;
    }
    function up(e) {
      if (!owns(e.pointerId)) return false;
      if (e.type !== 'pointerup' || options.isPalm(e)) { cancel(); return true; }
      move(e, ctx.local(e));
      options.settleView();
      const { item: target, preview, kind, session, key } = drag;
      session.close();
      drag = null;
      if (preview && preview.w >= 14 && preview.h >= 11 && editing()) {
        page = model.pageKey(preview);
        color = target.color;
        const items = kind === 'new' ? [...layer.items, preview] : layer.items.map(t => t === target ? preview : t);
        commit(items, target.id);
        if (item(target.id) !== preview) render();
      } else {
        page = key;
        if (preview && kind === 'new') ctx.toast('请拖出更长或更高的胶带');
        selected = kind === 'new' ? null : target.id;
        if (selected) color = target.color;
        render();
      }
      return true;
    }
    function owns(id) { return drag?.id === id; }
    function cancel(id) { if (id == null || owns(id)) drag?.session.cancel(); }
    function locateCard(source) {
      if (!Array.isArray(source.tapes) || !source.tapes.length) return false;
      const targets = source.tapes.map(t => item(t?.id)).filter(Boolean);
      switchMode('test');
      clearFocus();
      revealed.clear();
      options.previewLayers(source.visibleLayerIds);
      const areas = targets.length ? targets : model.read({
        items: source.tapes.map(t => ({ ...t?.original, id: t?.id })),
      }).items;
      const bounds = areas.length ? {
        minX: Math.min(...areas.map(t => t.x)) - 60, minY: Math.min(...areas.map(t => t.y)) - 60,
        maxX: Math.max(...areas.map(t => t.x + t.w)) + 60, maxY: Math.max(...areas.map(t => t.y + t.h)) + 60,
      } : source.bounds;
      locate({ bounds });
      page = areas.length ? model.pageKey(areas[0]) : currentPage();
      selected = targets[0]?.id || null;
      if (!targets.length) for (const t of areas) {
        const el = document.createElement('span');
        el.className = 'mkc-tape-original';
        position(el, t);
        world.append(el);
        originals.push(el);
      }
      render();
      panel.collapse();
      for (const t of targets) nodes.get(t.id)?.classList.add('located');
      focusTimer = setTimeout(clearFocus, 3800);
      if (targets.length !== source.tapes.length) ctx.toast('原胶带已移除，已保留卡片快照');
      return true;
    }
    return {
      get layer() { return layer; }, get visible() { return shown(); }, get enabled() { return mode !== 'write'; },
      canApplyHistory: isRedo => editing() && !drag && (isRedo ? redo : history).length > 0,
      get screenshot() { return shown() && layer.items.length ? { items: layer.items, revealed: new Set(revealed) } : null; },
      get busy() { return !!drag || !!cards?.active; },
      down, move, up, owns, cancel, toggle, applyHistory, eraseHits, changeErased, changeLayer, switchMode, toolChanged, syncView, moveView,
      locate: locateCard, collapse: () => panel.collapse?.(), position: () => panel.position?.(),
      replace(raw) {
        cancel();
        history.length = redo.length = 0;
        erased.clear();
        layer = model.read(raw);
        setMode(mode);
      },
      readOnlyChanged() {
        if (ctx.readOnly && mode === 'tape') setMode('test');
        else render();
      },
      destroy() {
        cancel();
        clearTimeout(focusTimer);
        window.removeEventListener('keydown', onKeyDown);
        cards?.destroy(); panel.destroy(); quickbar.remove(); world.remove();
      },
    };
  }
  NS.mountTapes = mountTapes;
})(typeof window !== 'undefined' ? window : globalThis);

