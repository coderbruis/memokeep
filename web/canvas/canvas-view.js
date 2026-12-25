// 应用里的「画布」页面：全部画布列表（普通脚本）；打开后的编辑页在 canvas-board.js。
// 画布和笔记、记忆一样是固定分区：侧栏二级面板列出全部画布（#canvasNavList），点一张直接打开。
// 存储：桌面版用 window.memoKeepDesktop.canvas（Rust 画布库，限额在 Rust 校验）；
// 没有桌面宿主时（浏览器预览）用内存存储，并提示数据不保存。
// 页面挂在 #canvasView 上，显示时渲染列表，隐藏时等写入完成后关闭编辑器。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});
  const doc = global.document;

  const escapeHtml = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const CANVAS_FREE_WRITABLE = 3;
  const BOARD_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 18c3-1 4-8 7-8s2 6 5 6 3-4 4-5"/></svg>';

  function formatTime(ms) {
    const d = new Date(ms), now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (d.toDateString() === now.toDateString()) return `今天 ${time}`;
    return `${d.getFullYear() === now.getFullYear() ? '' : `${d.getFullYear()}年`}${d.getMonth() + 1}月${d.getDate()}日 ${time}`;
  }

  function createCanvasPage(view, options = {}) {
    const desktop = options.store || global.memoKeepDesktop?.canvas;
    const store = desktop || NS.createMemoryCanvasStore();
    const persistent = !!desktop;
    const limit = desktop?.meta
      ? desktop.meta().then(({ writableLimit = CANVAS_FREE_WRITABLE }) => writableLimit).catch(() => undefined)
      : CANVAS_FREE_WRITABLE;
    const toast = (text, error) => options.toast?.(text, error);
    let canvases = [], notice = '', sortBy = 'updated';
    // 缩略图按画布缓存，更新时间变了才重画；thumbRun 用来丢弃过时的一轮。
    const thumbs = new Map();
    let thumbRun = 0;

    view.classList.add('mk-canvas-page');
    view.innerHTML = `
      <div class="mk-canvas-home">
        <div class="mk-canvas-head">
          <h1>全部画布</h1>
          <span class="mk-canvas-quota" hidden><i><b></b></i><span></span></span>
          <div class="mk-canvas-sort" role="group" aria-label="排序">
            <button type="button" data-sort="updated" class="on">最近修改</button><button type="button" data-sort="title">名称</button>
          </div>
        </div>
        <p class="mk-canvas-sub"></p>
        <p class="mk-canvas-notice" hidden></p>
        <div data-canvas-library></div>
        <div class="mk-canvas-grid" role="list"></div>
        <div class="mk-canvas-menu" role="menu" hidden></div>
      </div>
      <div></div>`;
    const $ = sel => view.querySelector(sel);
    const home = $('.mk-canvas-home');

    // 编辑页（canvas-board.js）：打开画布时盖住列表，返回时回到列表。
    const board = NS.createCanvasBoard(view.lastElementChild, {
      store, toast, deviceId: 'desktop',
      onOpen: () => { home.hidden = true; markSidebar(); },
      onClosed: () => { home.hidden = false; markSidebar(); },
      onBack: () => refresh(),
      // 编辑页里改名后侧栏跟着变。
      onChange: () => renderSidebar(),
    });

    function showNotice(text) {
      notice = text || NS.CANVAS_NO_WASM;
      $('.mk-canvas-notice').textContent = notice;
      $('.mk-canvas-notice').hidden = !notice;
    }

    async function refresh() {
      if (NS.CANVAS_NO_WASM && !notice) showNotice('');
      try { canvases = await store.listCanvases(); } catch (error) { showNotice(`画布列表读取失败：${error.message}`); return; }
      const maximum = await limit;
      const quota = $('.mk-canvas-quota');
      quota.hidden = !persistent || maximum == null;
      if (!quota.hidden) {
        const writable = canvases.filter(c => c.writable).length;
        quota.querySelector('b').style.width = maximum ? `${Math.min(100, (writable / maximum) * 100)}%` : '0%';
        quota.querySelector('span').textContent = `可写 ${writable} / ${maximum}`;
        quota.title = `可写 ${maximum} 张画布，其余为只读，仍可查看和导出`;
      }
      $('.mk-canvas-sub').textContent = persistent ? '' : '浏览器预览：数据只在本页，刷新后清空';
      $('.mk-canvas-sub').hidden = persistent;
      renderGrid();
      renderSidebar();
      loadThumbnails();
    }

    /** 封面背景：画布纸张按缩略图比例缩小。 */
    function paperStyle(info) {
      const css = NS.paperCss(NS.paperOf(info), 0.5);
      return `background-color:${css.backgroundColor};background-image:${css.backgroundImage};background-size:${css.backgroundSize};background-position:${css.backgroundPosition}`;
    }
    /** 文稿库网格：第一格是「新建」，其余按排序和搜索显示，封面是画布缩略图。 */
    const state = {};
    function renderGrid() {
      const list = [...canvases];
      if (sortBy === 'title') list.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN', { numeric: true }));
      else list.sort((a, b) => b.updatedAt - a.updatedAt);
      const tiles = list.map(c => `
        <article data-library-card="${escapeHtml(c.canvasId)}" class="mk-canvas-card${c.writable ? '' : ' is-readonly'}" role="listitem" data-id="${escapeHtml(c.canvasId)}" tabindex="0" title="${escapeHtml(c.title)}">
          <div class="mk-canvas-thumb" style="${paperStyle(c)}">${BOARD_ICON}</div>
          <div class="mk-canvas-meta">
            <div class="mk-canvas-name"><strong>${escapeHtml(c.title)}</strong>
              <button type="button" class="mk-canvas-more" data-act="more" aria-haspopup="menu" aria-label="更多操作">⋯</button></div>
            <span>${formatTime(c.updatedAt)}${c.writable ? '' : '<em>只读</em>'}</span>
          </div>
        </article>`).join('');
      $('.mk-canvas-grid').innerHTML = `
        <button type="button" class="mk-canvas-card mk-canvas-new" role="listitem" data-act="new">
          <div class="mk-canvas-thumb"><span>＋</span></div>
          <div class="mk-canvas-meta"><div class="mk-canvas-name"><strong>新建画布</strong></div><span>${canvases.length ? '' : '开始自由书写'}</span></div>
        </button>` + tiles;
      NS.mountCanvasLibrary(home, { store, canvases, state, toast, onOpen: board.openById });
    }

    function setMenu(card, anchor) {
      const menu = $('.mk-canvas-menu');
      if (!card) { menu.hidden = true; menu.dataset.id = ''; return; }
      const info = canvases.find(c => c.canvasId === card.dataset.id);
      if (!info) return;
      menu.dataset.id = info.canvasId;
      menu.innerHTML = `
        <button type="button" role="menuitem" data-act="open">打开</button>
        <button type="button" role="menuitem" data-act="rename">重命名</button>
        <button type="button" role="menuitem" data-act="paper">更换纸张</button>
        ${info.writable ? '' : '<button type="button" role="menuitem" data-act="writable" title="最久没编辑的一张会改为只读">设为可写</button>'}
        <button type="button" role="menuitem" data-act="delete" class="danger">删除</button>`;
      menu.hidden = false;
      const box = home.getBoundingClientRect();
      const a = anchor.getBoundingClientRect();
      const left = Math.min(a.right - box.left - menu.offsetWidth, box.width - menu.offsetWidth - 12);
      menu.style.left = `${Math.max(12, left)}px`;
      menu.style.top = `${a.bottom - box.top + home.scrollTop + 4}px`;
    }

    // 侧栏二级面板：每张画布一行，当前打开的高亮；只读的标出来。
    const sidebar = options.sidebar || {};
    function renderSidebar() {
      if (sidebar.count) {
        sidebar.count.textContent = canvases.length ? String(canvases.length) : '';
        sidebar.count.classList.toggle('hidden', !canvases.length);
      }
      if (!sidebar.list) return;
      sidebar.list.innerHTML = canvases.length ? canvases.map(c => `
        <button type="button" class="canvas-nav-item${board.current?.canvasId === c.canvasId ? ' active' : ''}" role="listitem" data-canvas-id="${escapeHtml(c.canvasId)}" title="${escapeHtml(c.title)}${c.writable ? '' : '（只读）'}"${board.current?.canvasId === c.canvasId ? ' aria-current="page"' : ''}>
          <span class="canvas-nav-label">${escapeHtml(c.title)}</span>${c.writable ? '' : '<em>只读</em>'}
        </button>`).join('') : '<p class="canvas-nav-empty">还没有画布</p>';
    }
    function markSidebar() {
      sidebar.list?.querySelectorAll('.canvas-nav-item').forEach(item => {
        const on = board.current?.canvasId === item.dataset.canvasId;
        item.classList.toggle('active', on);
        if (on) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current');
      });
    }

    /** 依次给卡片画缩略图（不并发，免得一次读出所有画布）；失败时保留占位图标。 */
    async function loadThumbnails() {
      const run = ++thumbRun;
      for (const info of canvases) {
        if (run !== thumbRun) return;
        const slot = view.querySelector(`.mk-canvas-card[data-id="${CSS.escape(info.canvasId)}"] .mk-canvas-thumb`);
        if (!slot) continue;
        let cached = thumbs.get(info.canvasId);
        if (!cached || cached.updatedAt !== info.updatedAt) {
          try {
            const data = await NS.collectStrokes(store, NS.canvasInk(), info.canvasId);
            if (!data.bounds) { thumbs.delete(info.canvasId); continue; }
            cached = { updatedAt: info.updatedAt, canvas: NS.drawThumbnail(doc.createElement('canvas'), data, { width: 300, height: 400, background: null }) };
            thumbs.set(info.canvasId, cached);
          } catch { continue; }
          if (run !== thumbRun) return;
        }
        const image = cached.canvas;
        image.className = 'mk-canvas-thumb-image';
        slot.replaceChildren(image);
        slot.classList.add('has-image');
      }
    }

    async function create() {
      let id;
      try { id = await NS.createCanvasWithDialog(store, { folder: state.folder, placeholder: `画布 ${canvases.length + 1}` }); } catch (error) {
        // 正在画布里时列表上的提示看不到，改用提示条。
        if (board.current) toast(error.message, true); else showNotice(error.message);
        return;
      }
      if (!id) return;
      showNotice('');
      await refresh();
      open(id);
    }

    async function changePaper(info) {
      if (!await NS.changeCanvasPaper(store, info, toast)) return;
      board.update(info);
      const thumb = view.querySelector(`.mk-canvas-card[data-id="${CSS.escape(info.canvasId)}"] .mk-canvas-thumb`);
      if (thumb) thumb.setAttribute('style', paperStyle(info));
    }
    function rename(info) {
      const label = view.querySelector(`.mk-canvas-card[data-id="${CSS.escape(info.canvasId)}"] .mk-canvas-name strong`);
      if (label) NS.renameCanvasInPlace(label, info, { store, toast, onDone: () => { board.update(info); renderSidebar(); renderGrid(); loadThumbnails(); } });
    }
    function open(id) {
      if (NS.CANVAS_NO_WASM) { showNotice(''); return; }
      const info = canvases.find(c => c.canvasId === id);
      if (info) board.open(info);
    }

    async function remove(id) {
      const info = canvases.find(c => c.canvasId === id);
      if (!info || !global.confirm(`删除画布「${info.title}」？`)) return;
      try { await store.deleteCanvas(id); thumbs.delete(id); showNotice(''); } catch (error) { showNotice(`删除失败：${error.message}`); }
      await refresh();
    }

    async function makeWritable(id) {
      // 这一张放第一位，其余按最近编辑排；超出名额的（最久没编辑的）变为只读。
      const others = canvases.filter(c => c.writable && c.canvasId !== id).map(c => c.canvasId);
      try { await store.chooseWritable([id, ...others]); showNotice(''); } catch (error) { showNotice(`设置失败：${error.message}`); }
      await refresh();
    }

    $('.mk-canvas-grid').addEventListener('click', event => {
      const card = event.target.closest('.mk-canvas-card');
      if (!card || event.target.closest('.mk-canvas-rename')) return;
      const act = event.target.closest('[data-act]')?.dataset.act;
      if (act === 'new') create();
      else if (act === 'more') { event.stopPropagation(); setMenu($('.mk-canvas-menu').dataset.id === card.dataset.id && !$('.mk-canvas-menu').hidden ? null : card, event.target.closest('[data-act]')); }
      else open(card.dataset.id);
    });
    $('.mk-canvas-menu').addEventListener('click', event => {
      const act = event.target.closest('[data-act]')?.dataset.act;
      const id = $('.mk-canvas-menu').dataset.id;
      if (!act || !id) return;
      setMenu(null);
      const info = canvases.find(c => c.canvasId === id);
      if (act === 'open') open(id);
      else if (act === 'rename' && info) rename(info);
      else if (act === 'paper' && info) changePaper(info);
      else if (act === 'delete') remove(id);
      else if (act === 'writable') makeWritable(id);
    });
    $('.mk-canvas-menu').addEventListener('keydown', event => { if (event.key === 'Escape') setMenu(null); });
    view.addEventListener('pointerdown', event => {
      if (!event.target.closest('.mk-canvas-menu, .mk-canvas-more')) setMenu(null);
    });
    $('.mk-canvas-sort').addEventListener('click', event => {
      const btn = event.target.closest('[data-sort]');
      if (!btn) return;
      sortBy = btn.dataset.sort;
      $('.mk-canvas-sort').querySelectorAll('button').forEach(b => b.classList.toggle('on', b === btn));
      renderGrid(); loadThumbnails();
    });
    $('.mk-canvas-grid').addEventListener('keydown', event => {
      const card = event.target.closest('.mk-canvas-card');
      if (card && event.key === 'Enter' && event.target === card) open(card.dataset.id);
    });

    /** 从侧栏打开某张画布：列表里还没有时先刷新一次。 */
    async function openById(id) {
      if (board.current?.canvasId === id) return;
      if (!canvases.some(c => c.canvasId === id)) await refresh();
      open(id);
    }

    return {
      refresh,
      openById,
      /** 回到画布列表（侧栏「全部画布」）。 */
      home: async () => { if (await board.close()) await refresh(); },
      create,
      flush: () => board.flush(),
      /** 页面显示时调用。 */
      show: () => (board.current ? undefined : refresh()),
      /** 页面隐藏时调用：等写入完成后关闭编辑器。 */
      hide: () => board.close(),
      get current() { return board.current; },
    };
  }

  /**
   * 挂到 #canvasView：显示时渲染，隐藏时收起编辑器。
   * 侧栏（options.sidebar：list、count、create 按钮、showView 打开画布页面）启动时就填好画布列表。
   */
  function attachCanvasPage(view, options = {}) {
    const page = createCanvasPage(view, options);
    let visible = false;
    const sync = () => {
      const now = !view.classList.contains('hidden');
      if (now === visible) return;
      visible = now;
      if (now) page.show();
      else page.hide().then(closed => {
        if (!closed && !visible && page.current) sidebar.showView?.();
      });
    };
    new MutationObserver(sync).observe(view, { attributes: true, attributeFilter: ['class'] });
    // 恢复备份（或撤销恢复）会整体替换画布库：重新读取画布列表。恢复在设置页进行，此时编辑器已关闭。
    global.addEventListener?.('memokeep:workspace-restored', () => { void page.refresh(); });
    global.addEventListener?.('memokeep:canvas-changed', () => { void page.refresh(); });
    NS.notify = options.toast;
    const sidebar = options.sidebar || {};
    // 先让画布页面显示出来（由应用切换页面），再打开或新建。
    const showView = () => { if (view.classList.contains('hidden')) sidebar.showView?.(); sync(); };
    sidebar.list?.addEventListener('click', event => {
      const item = event.target.closest('[data-canvas-id]');
      if (!item) return;
      showView();
      page.openById(item.dataset.canvasId);
    });
    sidebar.create?.addEventListener('click', () => { showView(); page.create(); });
    // 已在画布页面时再点「全部画布」：关掉正在编辑的画布，回到列表。
    sidebar.home?.addEventListener('click', () => { if (visible && page.current) page.home(); });
    doc.addEventListener('visibilitychange', () => { if (doc.hidden) void page.flush(); });
    sync();
    if (!visible) page.refresh();
    return () => page;
  }

  Object.assign(NS, { createCanvasPage, attachCanvasPage });

  // 用应用自己的提示条（#toast）。
  function appToast(text, error = false) {
    const toast = doc.getElementById('toast');
    if (!toast) return;
    toast.textContent = text;
    toast.classList.toggle('error', error);
    toast.classList.remove('hidden');
    clearTimeout(appToast.timer);
    appToast.timer = setTimeout(() => toast.classList.add('hidden'), 3200);
  }

  if (doc && !global.MemoKeepCanvasNoAutoAttach) {
    const start = () => {
      const view = doc.getElementById('canvasView');
      if (!view) return;
      const navButton = doc.querySelector('nav .nav[data-view="canvas"]');
      const getPage = attachCanvasPage(view, {
        toast: appToast,
        sidebar: {
          list: doc.getElementById('canvasNavList'),
          count: doc.getElementById('canvasNavCount'),
          create: doc.getElementById('canvasPaneNew'),
          home: navButton,
          showView: () => navButton?.click(),
        },
      });
      NS.flushForWindowClose = () => getPage().flush();
    };
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start, { once: true }); else start();
  }
})(typeof window !== 'undefined' ? window : globalThis);
