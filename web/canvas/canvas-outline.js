// 页面导航只读取画布布局。落笔与拖动不重建列表，所有写入由编辑器的布局队列处理。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const model = NS.outlineModel;

  function mountCanvasOutline(ctx, { button, pages, navigation, anchors, update, addPage, locate, isPalm, prepare }) {
    const { root } = ctx;
    const drawer = document.createElement('aside');
    drawer.className = 'mkc-outline';
    drawer.hidden = true;
    drawer.setAttribute('aria-label', '无限画布导航');
    drawer.innerHTML = `
      <div class="mkc-outline-head">
        <div><strong>无限画布导航</strong><span></span>
          <button type="button" data-outline-action="close" aria-label="收起大纲">${NS.svg('<path d="m5 5 14 14M19 5 5 19"/>')}</button>
        </div>
        <div class="mkc-outline-tabs" role="group" aria-label="导航方式">
          <button type="button" data-outline-tab="pages">2D 地图</button>
          <button type="button" data-outline-tab="outline">大纲</button>
          <button type="button" data-outline-tab="fav">收藏</button>
        </div>
      </div>
      <div class="mkc-outline-body"></div>`;
    root.append(drawer);
    const body = drawer.lastElementChild, total = drawer.querySelector('span');
    const tabs = drawer.querySelectorAll('[data-outline-tab]');
    const toolbar = root.querySelector('.mkc-toolbar');
    const bar = button.closest('.mk-canvas-bar, .mkc-corner');
    let tab = 'pages', nav, active, editing, count, inset = 0;
    const items = new Map();
    function node(tag, cls, label) {
      const el = document.createElement(tag);
      el.className = cls;
      if (tag === 'button') el.type = 'button';
      if (label != null) el.textContent = label;
      return el;
    }
    function action(name, label) {
      const b = node('button', 'mkc-outline-action', label);
      b.dataset.outlineAction = name;
      return b;
    }
    function position() {
      if (drawer.hidden) return;
      const narrow = ctx.width < 720;
      // 脑图与书写共用同一工具栏。吸附动画期间按目标位置避让，分屏也保留两侧的点击区域。
      const vertical = toolbar.classList.contains('vertical');
      const x = parseFloat(toolbar.style.left), y = parseFloat(toolbar.style.top);
      let left = 14, right = 14, top = 14, bottom = 14;
      if (vertical) {
        if (x < ctx.width / 2) left = x + toolbar.offsetWidth + 12;
        else right = ctx.width - x + 12;
      }
      const edge = Math.min(left + 304, ctx.width - right);
      const bounds = bar.getBoundingClientRect(), area = root.getBoundingClientRect();
      if (bounds.left - area.left < edge + 8) top = Math.max(top, bounds.bottom - area.top + 10);
      if (!vertical && x < edge) {
        if (y < ctx.height / 2) top = Math.max(top, y + toolbar.offsetHeight + 10);
        else bottom = ctx.height - y + 10;
      }
      if (ctx.height - top - bottom < 240) { top = Math.max(12, bounds.bottom - area.top + 6); bottom = 8; }
      const oldWidth = drawer.offsetWidth;
      Object.assign(drawer.style, { left: left + 'px', top: top + 'px', bottom: bottom + 'px',
        maxWidth: Math.max(0, ctx.width - left - right) + 'px' });
      inset = narrow ? 0 : left + drawer.offsetWidth + 12;
      // 地图按钮使用绝对坐标，宽度变更时同步更新命中区，保留大纲编辑中的输入。
      if (tab === 'pages' && items.size && oldWidth !== drawer.offsetWidth) render();
    }
    function drawMap() {
      const map = node('div', 'mkc-outline-map');
      body.append(map);
      const width = map.clientWidth, height = map.clientHeight;
      for (const tile of model.mapTiles(pages, width, height)) {
        const item = items.get(tile.key);
        const b = node('button', 'mkc-outline-tile');
        b.dataset.outlineTile = tile.key;
        b.title = item.label + ' · ' + item.direction;
        b.setAttribute('aria-label', b.title);
        Object.assign(b.style, { left: tile.x / width * 100 + '%', top: tile.y + 'px', width: tile.w / width * 100 + '%', height: tile.h + 'px' });
        if (tile.w >= 24) b.append(node('span', '', 'P' + item.index));
        if (tile.w >= 36) b.append(node('small', '', tile.key));
        if (item.star) b.append(node('i', 'mkc-outline-pin', '★'));
        if (item.entry) b.append(node('i', 'mkc-outline-dot'));
        if (tile.w < 36) b.classList.add('small');
        if (tile.w < 12) b.classList.add('tiny');
        item.tile = b;
        map.append(b);
      }
      if (ctx.readOnly) return;
      const controls = node('div', 'mkc-outline-expand');
      controls.append(node('span', '', '扩页'));
      for (const [dc, dr, dir] of [[0,-1,'上'], [0,1,'下'], [-1,0,'左'], [1,0,'右']]) {
        if ((dc && pages.expand === 'vertical') || (dr && pages.expand === 'horizontal')) continue;
        const b = node('button', '', '＋' + dir);
        b.title = '向' + dir + '扩页';
        b.setAttribute('aria-label', b.title);
        b.dataset.outlineExpand = dc + ',' + dr;
        controls.append(b);
      }
      body.append(controls);
    }
    function pageRow(item, key) {
      const row = node('div', 'mkc-outline-row');
      const go = node('button', 'mkc-outline-page');
      go.dataset.outlinePage = key;
      go.append(node('b', '', item.label), node('small', '', item.direction));
      const star = node('button', 'mkc-outline-star', '★');
      star.dataset.outlineStar = key;
      star.disabled = ctx.readOnly;
      syncStar(star, item);
      row.append(go, star);
      item.row = row;
      body.append(row);
    }
    function syncStar(star, item) {
      star.setAttribute('aria-pressed', String(item.star));
      star.title = item.star ? '取消收藏' : '收藏此页';
      star.setAttribute('aria-label', star.title + ' · ' + item.label);
    }
    function showEmptyFavorites() {
      if (!body.childElementCount) body.append(node('p', 'mkc-outline-empty', '在 2D 地图的页面列表中点亮星标，即可收藏。'));
    }
    function toggleStar(star) {
      const key = star.dataset.outlineStar, item = items.get(key);
      const next = model.toggleStar(nav, key);
      if (!update(next)) return;
      nav = next;
      item.star = nav.favorites.includes(key);
      if (item.tile) {
        syncStar(star, item);
        if (item.star) item.tile.append(node('i', 'mkc-outline-pin', '★'));
        else item.tile.querySelector('.mkc-outline-pin')?.remove();
      } else {
        // 收藏列表只移除当前行，键盘焦点交给邻行或收藏页签。
        const focused = document.activeElement === star;
        const neighbor = item.row.nextElementSibling || item.row.previousElementSibling;
        item.row.remove();
        item.row = null;
        showEmptyFavorites();
        if (focused) (neighbor?.querySelector('[data-outline-star]') || tabs[2]).focus({ preventScroll: true });
      }
    }
    function drawOutline() {
      if (!ctx.readOnly) body.append(action('add', '＋ 添加当前页'));
      if (!nav.outline.length) body.append(node('p', 'mkc-outline-empty', ctx.readOnly ? '暂无大纲' : '为当前页添加标题，按章节组织画布。'));
      for (const entry of nav.outline) {
        const row = node('div', 'mkc-outline-entry' + (entry.parent ? ' child' : ''));
        const go = node('button', 'mkc-outline-jump');
        go.dataset.outlineJump = entry.page;
        go.append(node('b', '', entry.title), node('small', '', '(' + entry.page + ')'));
        row.append(go);
        if (!ctx.readOnly) {
          const edit = action('edit');
          edit.dataset.page = entry.page;
          edit.setAttribute('aria-label', '编辑大纲 · ' + entry.title);
          edit.innerHTML = NS.svg('<path d="m15 5 4 4M4 20l4.5-1L21 6.5 17.5 3 5 15.5Z"/>');
          row.append(edit);
        }
        items.get(entry.page).row = row;
        body.append(row);
      }
    }
    function edit(key) {
      const item = items.get(key);
      if (ctx.readOnly || !item) return;
      editing = key;
      const form = node('form', 'mkc-outline-form');
      form.innerHTML = `<strong></strong>
        <label>大纲标题<input name="title" placeholder="输入页面标题" autocomplete="off" required maxlength="40"></label>
        <label>所属章节<select name="parent"><option value="">一级标题</option></select></label>
        <div><button type="button" data-outline-action="cancel">取消</button>
        <button type="submit" data-outline-action="save">保存</button></div>`;
      form.querySelector('strong').textContent = 'P' + item.index + ' · ' + item.direction;
      const { title, parent } = form.elements;
      title.value = item.entry?.title || item.name || '';
      for (const row of nav.outline) {
        if (!row.parent && row.page !== key) parent.add(new Option(row.title, row.page));
      }
      parent.value = item.entry?.parent || '';
      parent.disabled = parent.length === 1 || nav.outline.some(row => row.parent === key);
      if (item.entry) form.append(action('remove', '从大纲移除'));
      form.onsubmit = e => {
        e.preventDefault();
        e.stopPropagation();
        if (ctx.readOnly || editing !== key) return;
        try { save(model.edit(nav, key, title.value, parent.value)); }
        catch (error) { ctx.toast(error.message); title.focus(); }
      };
      body.replaceChildren(form);
      title.focus({ preventScroll: true });
    }
    function mark(key, on) {
      const item = items.get(key);
      for (const el of [item?.tile, item?.row]) {
        if (!el) continue;
        el.classList.toggle('on', on);
        el.setAttribute('aria-current', on ? 'page' : 'false');
      }
    }
    function syncView() {
      if (drawer.hidden) return;
      if (count !== pages.size) {
        if (!editing) return render();
        total.textContent = '共 ' + pages.size + ' 页';
      }
      const key = model.activePage(pages, ctx.view, ctx.width, ctx.height);
      if (key === active) return;
      mark(active, false);
      active = key;
      mark(active, true);
      const add = body.querySelector('[data-outline-action="add"]');
      if (add) add.textContent = items.get(active)?.entry ? '编辑当前页标题' : '＋ 添加当前页';
    }
    function render(reset = false) {
      if (drawer.hidden) return;
      const scroll = reset ? 0 : body.scrollTop;
      editing = active = null;
      count = pages.size;
      total.textContent = '共 ' + count + ' 页';
      tabs[0].textContent = '2D 地图 (' + count + ')';
      for (const b of tabs) b.setAttribute('aria-pressed', String(b.dataset.outlineTab === tab));
      nav = model.read(pages, navigation());
      const names = new Map(), titles = new Map(nav.outline.map(row => [row.page, row]));
      const stars = new Set(nav.favorites);
      for (const anchor of anchors()) {
        const page = pages.at(anchor.wx, anchor.wy);
        if (page && anchor.name) names.set(pages.key(page.c, page.r), anchor.name);
      }
      items.clear();
      for (const page of pages.values()) {
        const key = pages.key(page.c, page.r), entry = titles.get(key), index = items.size + 1;
        const name = names.get(key), label = 'P' + index + ' · ' + (entry?.title || name || '未命名页');
        items.set(key, { page, index, entry, name, label, direction: model.direction(page), star: stars.has(key) });
      }
      body.replaceChildren();
      if (tab === 'outline') drawOutline();
      else {
        if (tab === 'pages') drawMap();
        for (const [key, item] of items) if (tab === 'pages' || item.star) pageRow(item, key);
        if (tab === 'fav') showEmptyFavorites();
      }
      syncView();
      body.scrollTop = scroll;
    }
    function save(next) {
      if (update(next)) render();
    }
    function close() {
      if (drawer.hidden) return;
      button.setAttribute('aria-expanded', 'false');
      drawer.hidden = true;
      body.replaceChildren();
      items.clear();
      editing = nav = null;
    }
    function jump(key, added = false) {
      const item = items.get(key);
      if (!item) return;
      if (!added && !inset) close();
      const { x, y, w, h } = pages.rect(item.page);
      locate({ bounds: { minX: x, minY: y, maxX: x + w, maxY: y + h } }, inset);
      syncView();
      if (!added) ctx.toast('已定位到 ' + item.label + ' · ' + item.direction);
    }
    drawer.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b || b.disabled || ctx.active) return;
      const d = b.dataset;
      if (d.outlineTab) { tab = d.outlineTab; render(true); }
      else if (d.outlineAction === 'close') close();
      else if (d.outlineAction === 'cancel') render();
      else if (d.outlineAction === 'add') edit(active);
      else if (d.outlineAction === 'edit') edit(d.page);
      else if (d.outlineAction === 'remove') save(model.remove(nav, editing));
      else if (d.outlineStar) toggleStar(b);
      else if (d.outlineExpand) {
        const slot = model.expansion(pages, active, ...d.outlineExpand.split(',').map(Number));
        if (!slot) return ctx.toast('已达到画布扩页上限');
        if (addPage(slot)) {
          render();
          jump(pages.key(slot.c, slot.r), true);
        }
      } else if (d.outlineTile || d.outlinePage || d.outlineJump) jump(d.outlineTile || d.outlinePage || d.outlineJump);
    });

    // 控件不参与书写层手势，仍需拦截触摸产生的合成点击。
    for (const host of [button, drawer]) {
      let rejected = false;
      host.addEventListener('pointerdown', e => {
        rejected = isPalm(e, host === drawer) || !!ctx.active;
        if (rejected) e.preventDefault();
      });
      host.addEventListener('click', e => {
        if (rejected && e.detail) { rejected = false; e.preventDefault(); e.stopImmediatePropagation(); }
      }, true);
    }
    return {
      toggle() {
        if (!drawer.hidden) return close();
        if (ctx.active || !prepare()) return;
        button.setAttribute('aria-expanded', 'true');
        drawer.hidden = false;
        position();
        render(true);
      },
      onKey(e) {
        if (drawer.hidden) return false;
        if (e.type !== 'keydown' || e.key !== 'Escape' || e.isComposing) return drawer.contains(e.target);
        if (e.target !== button && !root.contains(e.target) && e.target !== document.body) return false;
        if (editing) render();
        else { close(); button.focus({ preventScroll: true }); }
        return true;
      },
      close, syncView, render, position,
      get editing() { return !!editing; },
    };
  }

  NS.mountCanvasOutline = mountCanvasOutline;
})(typeof window !== 'undefined' ? window : globalThis);
