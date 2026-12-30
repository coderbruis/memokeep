// 书写时面板退出命中区域。自测和贴胶带复用同一面板，收起不改变本轮进度。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const icons = {
    fold: '<path d="m6 15 6-6 6 6"/>',
    star: '<path d="m12 3 2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3-5.8 3 1.1-6.5-4.7-4.6 6.5-.9Z"/>',
    eye: '<path d="M2 12Q12-4 22 12 12 28 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    layers: '<path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"/>',
    remove: '<path d="M3 6h18m-12 0V3h6v3M5 6l1 15h12l1-15m-9 4v7m4-7v7"/>',
  };
  const icon = name => NS.svg(icons[name] || NS.ICON[name], 'aria-hidden="true"');
  const digits = n => String(n).padStart(2, '0');

  function setLabel(b, label) {
    b.title = label;
    b.setAttribute('aria-label', label);
  }
  function button(name, text, { value, label, pressed, disabled, symbol } = {}) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.tapeAction = name;
    if (value != null) b.dataset.value = value;
    if (symbol) b.innerHTML = icon(symbol);
    if (text) b.append(text);
    if (label) setLabel(b, label);
    if (pressed != null) b.setAttribute('aria-pressed', String(pressed));
    if (disabled) b.disabled = true;
    return b;
  }
  function strip(color, text) {
    const el = document.createElement('span');
    const [fill, ink] = NS.tapeModel.palette[color];
    el.className = 'mkc-tp-strip';
    el.style.setProperty('--tape', fill);
    el.style.color = ink;
    el.textContent = text;
    return el;
  }
  function row(cls, ...children) {
    const el = document.createElement('div');
    el.className = 'mkc-tp-' + cls;
    el.append(...children);
    return el;
  }

  function updateTestRow(r, t, shown, picked) {
    if (r.shown !== shown || r.linked !== !!t.linked) {
      r.text.data = (shown ? '已揭晓' : '待揭晓') + (t.linked ? ' · 已制卡' : '');
      r.linked = !!t.linked;
    }
    if (r.shown !== shown) {
      setLabel(r.toggle, (shown ? '盖回' : '揭晓') + '胶带 ' + r.number);
      r.toggle.setAttribute('aria-pressed', String(shown));
      r.shown = shown;
    }
    if (r.starred !== !!t.starred) {
      setLabel(r.star, (t.starred ? '取消难点 ' : '标记难点 ') + r.number);
      r.star.setAttribute('aria-pressed', String(!!t.starred));
      r.starred = !!t.starred;
    }
    if (r.picked !== picked) {
      r.item.classList.toggle('picked', picked);
      r.picked = picked;
    }
  }

  function testPanel(ctx, s, body, foot) {
    const { canMakeCards } = s;
    const total = s.items.length, disabled = s.locked || s.readOnly;
    const meter = document.createElement('progress');
    meter.max = total || 1;
    meter.setAttribute('aria-label', '本页已揭晓');
    const status = document.createElement('small');
    const all = button('all', '全部揭晓'), hide = button('hide', '全部盖回');
    body.append(row('between', '原页自测', status), meter, row('options', all, hide));
    const rows = [];
    function createRow(t, i) {
      const number = digits(i + 1), text = document.createTextNode('');
      const toggle = button('toggle', '', { value: t.id });
      toggle.append(strip(t.color, number), text);
      const star = button('star', '', { value: t.id, symbol: 'star', disabled });
      const item = row('item', toggle, star);
      if (canMakeCards) item.append(button('make', '', {
        value: t.id, label: '用胶带 ' + number + ' 制卡', symbol: 'card',
      }));
      body.append(item);
      return { item, number, text, toggle, star, picked: false };
    }
    // 跨页松手时先填满可见区域，剩余行分帧补齐。续滑时暂停，进度和批量操作始终覆盖整页。
    let current = s, frame;
    function appendRows() {
      frame = null;
      const end = ctx.inkBusy ? rows.length : Math.min(total, rows.length + 32);
      while (rows.length < end) {
        const t = current.items[rows.length], r = createRow(t, rows.length);
        updateTestRow(r, t, current.revealed.has(t.id), current.selected === t.id);
        rows.push(r);
      }
      if (rows.length < total) frame = requestAnimationFrame(appendRows);
      else if (total) body.append(row('hint', disabled ? '轻点揭晓，再点盖回。胶带已锁定或画布只读，不能修改难点。' :
        '轻点胶带揭晓，再点盖回。点星标记难点。'));
      else body.append(row('hint', disabled ? '本页还没有胶带。' : '本页还没有胶带，切换到「贴胶带」遮住答案。'));
    }
    const make = canMakeCards && button('make', '生成记忆卡', { symbol: 'card', disabled: !total });
    foot.append(make || button('mode', '退出自测', { value: 'write' }));

    // revealed 在同一轮内原地增删，比较每行上次实际显示的值，保留滚动位置和焦点。
    let progress = -1, stars = 0;
    function update(next) {
      if (total !== next.items.length || disabled !== (next.locked || next.readOnly) ||
          canMakeCards !== next.canMakeCards ||
          current.items.some((t, i) => t.id !== next.items[i].id || t.color !== next.items[i].color)) return false;
      current = next;
      let revealedCount = 0, starCount = 0;
      next.items.forEach((t, i) => {
        const shown = next.revealed.has(t.id);
        if (shown) revealedCount++;
        if (t.starred) starCount++;
        if (rows[i]) updateTestRow(rows[i], t, shown, next.selected === t.id);
      });
      if (progress !== revealedCount) {
        progress = revealedCount;
        status.textContent = progress + ' / ' + total + ' 已揭晓';
        meter.value = progress;
        if (all.disabled !== (progress === total)) all.disabled = progress === total;
        if (hide.disabled !== !progress) hide.disabled = !progress;
      }
      if (make && stars !== starCount) {
        stars = starCount;
        make.lastChild.data = stars ? '用难点制卡 · ' + stars : '生成记忆卡';
      }
      return true;
    }
    update(s);
    appendRows();
    return { update, dispose() { if (frame != null) cancelAnimationFrame(frame); } };
  }

  function foldedSummary(s) {
    if (s.mode !== 'test') return s.selected ? '编辑' : '设置';
    let count = 0;
    for (const t of s.items) if (s.revealed.has(t.id)) count++;
    return count + '/' + s.items.length;
  }

  function tapePanel(s, body) {
    if (s.locked || !s.visible || s.readOnly) {
      body.append(row('hint', s.readOnly ? '画布只读，可以切换到自测。' :
        s.locked ? '胶带层已锁定，解锁后可以编辑。' : '胶带层已隐藏，请先显示。'));
      return;
    }
    const n = s.items.findIndex(t => t.id === s.selected);
    if (n >= 0) {
      body.append(row('between', '胶带 ' + digits(n + 1), button('deselect', '继续贴')));
      const actions = row('options', button('remove', '删除胶带', { symbol: 'remove' }));
      if (s.canMakeCards) actions.append(button('make', '单独制卡', { symbol: 'card', value: s.selected }));
      body.append(actions);
    }
    const colors = row('colors');
    ['薄荷', '晴蓝', '蜜杏', '丁香'].forEach((label, i) => {
      const b = button('color', '', { label, value: i, pressed: s.color === i });
      b.append(strip(i, ''));
      colors.append(b);
    });
    body.append(row('label', '颜色'), colors, row('label', '新胶带形状'),
      row('options', button('shape', '直条', { value: 'line', pressed: s.shape === 'line' }),
        button('shape', '矩形', { value: 'box', pressed: s.shape === 'box' })));
    if (s.shape === 'line') {
      body.append(row('options', ...[42, 55, 85].map((value, i) =>
        button('width', ['细', '中', '粗'][i], { value, pressed: s.width === value }))));
    }
    body.append(row('hint', n >= 0 ? '拖动胶带调整位置，拖右下角圆点缩放。' :
      s.shape === 'line' ? '在答案上划过，松手贴好直条胶带。' : '拖出矩形，遮住整段推导或图片。'));
  }

  function mountTapePanel(ctx, action, isPalm) {
    const { root } = ctx;
    const panel = document.createElement('section');
    panel.className = 'mkc-tape-panel';
    panel.setAttribute('aria-label', '胶带自测');
    panel.hidden = true;
    const head = row('head'), body = row('body'), foot = row('foot');
    panel.append(head, body, foot);
    root.append(panel);
    const toolbar = root.querySelector('.mkc-toolbar');
    const bar = ctx.writingBtn?.closest('.mk-canvas-bar, .mkc-corner') || root.querySelector('.mkc-corner-right');
    const zoom = root.querySelector('.mkc-zoom');
    let state, list, folded = false;

    // 只在打开或工具栏重新停靠、视口改变时读布局，不参与画布手势帧。
    function position() {
      if (panel.hidden) return;
      const narrow = ctx.width <= 660;
      const area = root.getBoundingClientRect();
      let top = Math.max(12, (bar?.getBoundingClientRect().bottom ?? area.top) - area.top + 10);
      let bottom = zoom ? ctx.height - zoom.offsetTop + 10 : 12;
      let right = 12, left = 12;
      if (toolbar) {
        // 吸附的过渡动画尚未结束，读取目标坐标而非上一帧的 offsetLeft/Top。
        const x = parseFloat(toolbar.style.left) || toolbar.offsetLeft;
        const y = parseFloat(toolbar.style.top) || toolbar.offsetTop;
        if (toolbar.classList.contains('vertical')) {
          if (x > ctx.width / 2) right = ctx.width - x + 10;
          else left = x + toolbar.offsetWidth + 10;
        } else if (y < ctx.height / 2) top = Math.max(top, y + toolbar.offsetHeight + 10);
        else bottom = Math.max(bottom, ctx.height - y + 10);
      }
      const available = Math.max(50, ctx.height - top - bottom);
      const enteringNarrow = narrow && !panel.classList.contains('narrow');
      panel.classList.toggle('narrow', narrow);
      panel.classList.toggle('short', available < 245);
      Object.assign(panel.style, {
        top: narrow ? 'auto' : top + 'px', bottom: narrow ? bottom + 'px' : 'auto',
        right: right + 'px', maxWidth: Math.max(0, ctx.width - right - left) + 'px',
        maxHeight: (narrow ? Math.min(available, Math.max(180, ctx.height * .46)) : available) + 'px',
      });
      if (enteringNarrow) collapse();
    }
    function render(s) {
      const opening = panel.hidden;
      const changedMode = state?.mode !== s.mode;
      const sameTest = !opening && !changedMode && s.mode === 'test' && state.readOnly === s.readOnly;
      state = s;
      if (s.mode === 'write') {
        list?.dispose();
        list = null;
        if (!panel.hidden) panel.hidden = true;
        return;
      }
      if (opening || changedMode) folded = ctx.width <= 660;
      const summary = folded ? foldedSummary(s) : '';
      if (sameTest && folded === body.hidden) {
        if (folded) {
          const text = head.lastElementChild.lastChild;
          if (text.data !== summary) text.data = summary;
          return;
        }
        if (list?.update(s)) return;
      }
      list?.dispose();
      list = null;
      const scroll = changedMode || folded || body.hidden ? 0 : body.scrollTop;
      const old = panel.contains(document.activeElement) && document.activeElement.dataset;
      if (opening) panel.hidden = false;
      head.replaceChildren(...['write', 'tape', 'test'].map((value, i) =>
        button('mode', [s.readOnly ? '退出' : '书写', '贴胶带', '自测'][i], {
          value, pressed: s.mode === value, disabled: s.readOnly && value === 'tape',
        })));
      const fold = button('fold', summary, {
        symbol: 'fold', label: folded ? '展开胶带面板' : '收起胶带面板',
      });
      fold.setAttribute('aria-expanded', String(!folded));
      head.append(fold);
      body.hidden = foot.hidden = folded;
      if (!folded) {
        body.replaceChildren();
        foot.replaceChildren(button('layers', '', { symbol: 'layers', label: '胶带图层' }));
        if (s.mode === 'test') list = testPanel(ctx, s, body, foot);
        else {
          tapePanel(s, body);
          foot.append(button('mode', '开始自测', { symbol: 'eye', value: 'test' }));
        }
        if (scroll) body.scrollTop = scroll;
      }
      if (opening) position();
      if (old) Array.from(panel.querySelectorAll('button')).find(b => !b.closest('[hidden]') &&
        b.dataset.tapeAction === old.tapeAction && b.dataset.value === old.value)?.focus({ preventScroll: true });
    }
    function collapse() {
      if (panel.hidden || folded) return;
      folded = true;
      render(state);
    }
    NS.guardCanvasControl(panel, ctx, isPalm, true);
    panel.addEventListener('click', e => {
      const target = e.target.closest('[data-tape-action]');
      if (!target || target.disabled) return;
      const { tapeAction: name, value } = target.dataset;
      if (name === 'fold' || (folded && name === 'mode' && value === state.mode)) {
        folded = !folded;
        render(state);
        return;
      }
      if (panel.classList.contains('narrow') && ['toggle', 'all', 'hide'].includes(name)) collapse();
      action(name, name === 'color' || name === 'width' ? Number(value) : value);
    });
    return { render, position, collapse, destroy() { list?.dispose(); panel.remove(); } };
  }
  NS.mountTapePanel = mountTapePanel;
})(typeof window !== 'undefined' ? window : globalThis);
