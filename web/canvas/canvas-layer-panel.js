// 图层面板常驻画布上方，落笔和拖动画布不会关闭面板。所有图层修改经编辑器检查并保存。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const icons = {
    layers: '<path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"/>',
    add: '<path d="M5 12h14M12 5v14"/>',
    close: '<path d="m5 5 14 14M19 5 5 19"/>',
    done: '<path d="m4 12 5 5L20 6"/>',
    drag: '<path d="M9 6h.1M9 12h.1M9 18h.1M15 6h.1M15 12h.1M15 18h.1" stroke-width="3.5"/>',
    unlock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0"/>',
    eye: '<path d="M2 12S6 5 12 5s10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    hidden: '<path d="m3 3 18 18M9 5.5a10 10 0 0 1 3-.5c6 0 10 7 10 7a19 19 0 0 1-3 3.7M5 8a19 19 0 0 0-3 4s4 7 10 7a10 10 0 0 0 4-.8M10 10a3 3 0 0 0 4 4"/>',
    up: '<path d="M12 20V4m-6 6 6-6 6 6"/>',
    down: '<path d="M12 4v16m-6-6 6 6 6-6"/>',
  };
  const icon = key => NS.svg(icons[key] || NS.ICON[key], 'aria-hidden="true"');

  function mountLayerPanel(ctx, button, change) {
    const { root, layers } = ctx;
    const panel = document.createElement('section');
    panel.className = 'mkc-layer-panel';
    panel.hidden = true;
    panel.setAttribute('aria-label', '图层管理');
    panel.innerHTML = `
      <div class="mkc-layer-head"><strong>图层</strong>
        <button type="button" data-layer-action="add" aria-label="新建图层">${icon('add')}</button>
        <button type="button" data-layer-action="close" aria-label="收起图层">${icon('close')}</button>
      </div>
      <form hidden novalidate>
        <input aria-label="新图层名称" placeholder="输入图层名称" autocomplete="off" required>
        <button type="submit" aria-label="确认添加">${icon('done')}</button>
        <button type="button" data-layer-action="cancel" aria-label="取消添加">${icon('close')}</button>
      </form>
      <div class="mkc-tape-layer" hidden>
        <button type="button" data-layer-action="tape" title="胶带自测">${icon('tape')}<span>自测胶带</span></button>
        <button type="button" data-layer-action="tape-visible"></button>
        <button type="button" data-layer-action="tape-locked"></button>
      </div>
      <div class="mkc-layer-list" role="list" aria-label="图层从上到下排列"></div>
      <div class="mkc-layer-order">
        <button type="button" data-layer-action="up" aria-label="上移" title="上移">${icon('up')}</button>
        <button type="button" data-layer-action="down" aria-label="下移" title="下移">${icon('down')}</button>
        <button type="button" data-layer-action="solo"></button>
        <button type="button" data-layer-action="rename">重命名</button>
        <button type="button" data-layer-action="delete">删除</button>
      </div>
      <div class="mkc-layer-status" role="status"></div>
      <dialog class="mkc-layer-confirm" role="alertdialog">
        <strong></strong><p></p>
        <div>
          <button type="button" data-layer-action="cancelDelete" autofocus>取消</button>
          <button type="button" data-layer-action="confirmDelete">确认删除</button>
        </div>
      </dialog>`;
    root.append(panel);
    button.classList.add('mkc-layers-btn');
    button.innerHTML = icon('layers') + '<span class="mk-tb-lbl">图层</span>';
    const list = panel.querySelector('.mkc-layer-list'), status = panel.querySelector('.mkc-layer-status');
    const form = panel.querySelector('form'), input = form.querySelector('input');
    const dialog = panel.querySelector('dialog');
    const action = (name, el = panel) => el.querySelector(`[data-layer-action="${name}"]`);
    const current = () => layers.list.find(layer => layer.id === layers.active);
    let drag, frame, timer, renameId, deleting;
    const dirty = new Set();

    // 连写和拖动只标记受影响的层。删除在清理缓存前传入 ID，保留最后一项被删空的层。
    function refreshPreviews(changes) {
      if (panel.hidden) return;
      if (changes) {
        for (const item of changes) {
          const entry = typeof item === 'string' ? ctx.cache.get(item) : item;
          if (entry) dirty.add(layers.idOf(entry.element));
        }
        if (dirty.size) deferPreviews();
        return;
      }
      dirty.clear();
      for (const layer of layers.list) dirty.add(layer.id);
      schedulePreviews();
    }
    function deferPreviews() {
      clearTimeout(timer);
      timer = setTimeout(schedulePreviews, 160);
    }
    // 缩绘本地缓存（含隐藏层），不为缩略图额外查询或解码整张画布。
    function schedulePreviews() {
      if (panel.hidden || frame) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        if (panel.hidden || !dirty.size) return;
        if (ctx.inkBusy || ctx.sessions.active) return deferPreviews();
        const groups = new Map();
        for (const entry of ctx.cache.values()) {
          const id = layers.idOf(entry.element);
          if (!dirty.has(id)) continue;
          if (!groups.has(id)) groups.set(id, []);
          groups.get(id).push(entry);
        }
        for (const row of list.children) {
          const id = row.dataset.layerId;
          if (!dirty.delete(id)) continue;
          const entries = groups.get(id);
          const canvas = row.querySelector('canvas'), c = canvas.getContext('2d');
          c.clearRect(0, 0, canvas.width, canvas.height);
          if (!entries) continue;
          const ready = () => {
            if (!row.isConnected || panel.hidden) return;
            dirty.add(id);
            schedulePreviews();
          };
          let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
          for (const { element: { bounds: b } } of entries) {
            x = Math.min(x, b.minX); y = Math.min(y, b.minY);
            right = Math.max(right, b.maxX); bottom = Math.max(bottom, b.maxY);
          }
          const k = Math.min(84 / Math.max(1, right - x), 66 / Math.max(1, bottom - y));
          c.save();
          c.setTransform(k, 0, 0, k, (canvas.width - k * (x + right)) / 2, (canvas.height - k * (y + bottom)) / 2);
          for (const en of entries.sort((a, b) => layers.compare(a.element, b.element))) {
            if (en.path) NS.paintStroke(c, en.path, en.tool, en.color);
            else if (en.note) NS.paintLayerNote(c, en, ctx.ink, ready);
            else if (en.map) NS.paintLayerMindMap(c, en, ctx.ink, ready);
            else if (en.image) NS.drawCanvasImage(c, en.element.bounds, en.image,
              NS.decodeImage(en.image, ready, id => ctx.store.getAsset?.(id)));
          }
          c.restore();
        }
      });
    }

    function makeRow(layer) {
      const { id, visible, locked } = layer;
      const row = document.createElement('div');
      row.className = 'mkc-layer-row';
      row.dataset.layerId = id;
      row.setAttribute('role', 'listitem');
      row.classList.toggle('off', !visible);
      row.innerHTML = `
        <button type="button" data-layer-action="drag">${icon('drag')}</button>
        <button type="button" data-layer-action="select">
          <canvas width="96" height="78" aria-hidden="true"></canvas><span><b></b><small></small></span>
        </button>
        <button type="button" data-layer-action="toggleLock">${icon(locked ? 'lock' : 'unlock')}</button>
        <button type="button" data-layer-action="toggleVisible">${icon(visible ? 'eye' : 'hidden')}</button>`;
      labelRow(row, layer);
      return row;
    }
    function labelRow(row, { id, name, locked, visible }) {
      const selected = id === layers.active;
      row.classList.toggle('on', selected);
      action('select', row).setAttribute('aria-pressed', String(selected));
      row.querySelector('b').textContent = name;
      row.querySelector('small').textContent = !visible ? (locked ? '隐藏 · 锁定' : '已隐藏') :
        locked ? '已锁定' : selected ? (ctx.readOnly ? '当前图层' : '当前书写') : '';
      const labels = {
        drag: '拖动或按上下键排序', select: '选择', toggleLock: locked ? '解锁' : '锁定', toggleVisible: visible ? '隐藏' : '显示',
      };
      for (const [key, text] of Object.entries(labels)) {
        const b = action(key, row);
        b.disabled = ctx.readOnly;
        b.title = text + '「' + name + '」';
        b.setAttribute('aria-label', b.title);
      }
    }
    function renderTapes() {
      const row = panel.querySelector('.mkc-tape-layer'), tapes = ctx.tapes;
      row.hidden = !tapes?.layer.items.length;
      if (row.hidden) return;
      for (const [key, enabled, disabled, yes, no] of [
        ['visible', 'eye', 'hidden', '隐藏', '显示'], ['locked', 'lock', 'unlock', '解锁', '锁定'],
      ]) {
        const control = action('tape-' + key);
        const on = key === 'visible' ? tapes.visible : tapes.layer.locked;
        control.innerHTML = icon(on ? enabled : disabled);
        control.title = (on ? yes : no) + '自测胶带';
        control.setAttribute('aria-label', control.title);
        control.disabled = ctx.readOnly;
      }
    }
    function render({ renamed = false, previous = null } = {}) {
      const i = layers.list.findIndex(l => l.id === layers.active);
      const layer = layers.list[i];
      const label = '「' + layer.name + '」';
      button.title = '图层管理，当前' + label + (!layer.visible ? '已隐藏' : layer.locked ? '已锁定' : '');
      button.setAttribute('aria-label', button.title);
      button.setAttribute('aria-expanded', String(!panel.hidden));
      button.querySelector('span').textContent = '图层';
      button.classList.toggle('blocked', !layers.writable);
      if (panel.hidden) return;
      renderTapes();
      drag = null;
      if (deleting && (deleting.layer !== layer || ctx.readOnly)) abortDelete();
      const focus = document.activeElement, row = focus?.closest('.mkc-layer-row');
      const labelsOnly = renamed || previous !== null;
      if (labelsOnly) {
        labelRow(list.children[i], layer);
        const old = layers.list.findIndex(l => l.id === previous);
        if (old >= 0) labelRow(list.children[old], layers.list[old]);
      } else list.replaceChildren(...layers.list.map(makeRow));
      if (row && !labelsOnly) {
        const next = Array.from(list.children).find(el => el.dataset.layerId === row.dataset.layerId);
        if (next) action(focus.dataset.layerAction, next)?.focus({ preventScroll: true });
      }
      action('up').disabled = ctx.readOnly || i === 0;
      action('down').disabled = ctx.readOnly || i === layers.list.length - 1;
      action('solo').disabled = ctx.readOnly;
      action('solo').textContent = layers.list.every(l => l.visible === (l.id === layer.id)) ? '全部显示' : '仅看本层';
      action('add').disabled = ctx.readOnly || layers.list.length >= 32;
      action('rename').disabled = ctx.readOnly;
      if (ctx.readOnly || (renameId ? renameId !== layer.id : action('add').disabled)) form.hidden = true;
      const blocked = ctx.readOnly ? '画布只读' : layers.list.length === 1 ? '至少保留一个图层' :
        layer.locked ? '图层已锁定，解锁后才能删除' : '';
      action('delete').disabled = !!blocked || !!deleting;
      action('delete').title = blocked || '删除图层' + label;
      status.textContent = blocked || (!layer.visible ? label + '已隐藏，显示后才能编辑' : '当前书写层' + label);
      if (!labelsOnly) refreshPreviews();
    }
    function close() {
      if (panel.hidden) return;
      abortDelete();
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      frame = null;
      dirty.clear();
      drag = null;
      panel.hidden = form.hidden = true;
      button.setAttribute('aria-expanded', 'false');
    }
    function reveal(id) {
      const row = Array.from(list.children).find(el => el.dataset.layerId === id);
      row?.scrollIntoView({ block: 'nearest' });
    }
    function toggle() {
      if (!panel.hidden) return close();
      ctx.closePops();
      panel.hidden = false;
      render();
      reveal(layers.active);
    }
    function cancel() {
      form.hidden = true;
      action(renameId ? 'rename' : 'add').focus({ preventScroll: true });
    }
    function editName(rename) {
      renameId = rename ? layers.active : null;
      form.hidden = false;
      input.value = rename ? current().name : '';
      input.setAttribute('aria-label', rename ? '重命名图层' : '新图层名称');
      form.querySelector('[type="submit"]').setAttribute('aria-label', rename ? '确认重命名' : '确认添加');
      input.setCustomValidity('');
      input.focus();
      input.select();
    }
    form.addEventListener('submit', e => {
      e.preventDefault();
      if (form.hidden || ctx.readOnly || (renameId && renameId !== layers.active)) return;
      const name = input.value.trim();
      const error = layers.nameError(name, renameId);
      input.setCustomValidity(error);
      if (error) return input.reportValidity();
      if (renameId && name === current().name) return cancel();
      if (renameId ? change('rename', renameId, name) : change('add', name)) {
        form.hidden = true;
        reveal(layers.active);
      }
    });
    input.addEventListener('input', () => input.setCustomValidity(''));
    // 读取整板内容期间可能切换画布或选层。关闭后再打开同一层，也不能沿用旧的删除请求。
    function abortDelete() {
      if (deleting) deleting.cancelled = true;
      if (dialog.open) dialog.close();
    }
    function isDeleting(id) {
      return !!deleting && !deleting.cancelled && !panel.hidden && !ctx.readOnly &&
        deleting.layer.id === id && deleting.layer === current();
    }
    function confirmDelete(id, count) {
      if (!isDeleting(id) || dialog.open) return false;
      const title = '删除图层「' + deleting.layer.name + '」？';
      const message = `该图层的 ${count} 项内容将一并删除。此操作不可撤销。`;
      dialog.querySelector('strong').textContent = title;
      dialog.querySelector('p').textContent = message;
      dialog.setAttribute('aria-label', title + message);
      dialog.returnValue = '';
      return new Promise(resolve => {
        dialog.onclose = () => {
          dialog.onclose = null;
          resolve(dialog.returnValue === 'delete' && isDeleting(id));
        };
        dialog.showModal();
      });
    }
    dialog.addEventListener('keydown', e => e.stopPropagation());
    async function deleteCurrent() {
      if (deleting) return;
      form.hidden = true;
      deleting = { layer: current() };
      action('delete').disabled = true;
      try {
        if (await change('delete', deleting.layer.id)) reveal(layers.active);
      } finally {
        deleting = null;
        render();
      }
    }
    panel.addEventListener('click', e => {
      const b = e.target.closest('[data-layer-action]');
      if (!b || b.disabled) return;
      const op = b.dataset.layerAction, id = b.closest('.mkc-layer-row')?.dataset.layerId;
      if (op === 'close') { close(); button.focus({ preventScroll: true }); }
      else if (op === 'tape') { close(); ctx.tapes.switchMode(ctx.readOnly ? 'test' : 'tape'); }
      else if (op === 'tape-visible' || op === 'tape-locked') {
        ctx.tapes.changeLayer(op.slice(5));
        renderTapes();
      }
      else if (op === 'add' || op === 'rename') editName(op === 'rename');
      else if (op === 'cancel') cancel();
      else if (op === 'delete') deleteCurrent();
      else if (op === 'cancelDelete' || op === 'confirmDelete') dialog.close(op === 'confirmDelete' ? 'delete' : '');
      else if (op === 'solo') change('solo', layers.active);
      else if (op === 'up' || op === 'down') shift(layers.active, op === 'up' ? -1 : 1);
      else if (op === 'drag') { if (!e.detail) change('select', id); }
      else if (id) change(op, id);
    });
    function shift(id, delta) {
      const index = layers.list.findIndex(l => l.id === id);
      if (change('move', id, index + delta)) reveal(id);
    }
    panel.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !form.hidden) { e.stopPropagation(); if (!e.isComposing) cancel(); }
      if (e.target.dataset.layerAction !== 'drag' || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      shift(e.target.closest('.mkc-layer-row').dataset.layerId, e.key === 'ArrowUp' ? -1 : 1);
    });
    list.addEventListener('pointerdown', e => {
      const grip = e.target.closest('[data-layer-action="drag"]');
      if (!grip || grip.disabled || drag || e.button !== 0) return;
      e.preventDefault();
      const row = grip.closest('.mkc-layer-row');
      list.setPointerCapture(e.pointerId);
      drag = { pointer: e.pointerId, row, from: Array.from(list.children).indexOf(row) };
      row.classList.add('moving');
    });
    function position(y) {
      drag.marker?.classList.remove('before', 'after');
      const others = Array.from(list.children).filter(row => row !== drag.row);
      let to = 0;
      for (const row of others) {
        const r = row.getBoundingClientRect();
        if (y > r.top + r.height / 2) to++;
      }
      if (to !== drag.from) {
        const before = to < drag.from;
        drag.marker = others[before ? to : to - 1];
        drag.marker.classList.add(before ? 'before' : 'after');
      }
      return to;
    }
    list.addEventListener('pointermove', e => {
      if (drag?.pointer !== e.pointerId) return;
      const r = list.getBoundingClientRect();
      if (e.clientY < r.top + 20) list.scrollTop -= 12;
      else if (e.clientY > r.bottom - 20) list.scrollTop += 12;
      position(e.clientY);
    });
    function drop(e) {
      if (drag?.pointer !== e.pointerId) return;
      const to = e.type === 'pointerup' ? position(e.clientY) : drag.from;
      const { from, row, marker } = drag;
      drag = null;
      row.classList.remove('moving');
      marker?.classList.remove('before', 'after');
      if (to !== from) change('move', row.dataset.layerId, to);
    }
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) list.addEventListener(event, drop);
    render();
    return { toggle, close, render, refreshPreviews, confirmDelete, isDeleting, destroy() {
      close();
      panel.remove();
    } };
  }
  NS.mountLayerPanel = mountLayerPanel;
})(typeof window !== 'undefined' ? window : globalThis);
