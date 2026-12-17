// 应用里的「画布」页面：画布列表 + 打开后的编辑器（普通脚本）。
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

  function uuid() {
    if (global.crypto?.randomUUID) return global.crypto.randomUUID();
    const b = new Uint8Array(16);
    global.crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  function createCanvasPage(view, options = {}) {
    const desktop = options.store || global.memoKeepDesktop?.canvas;
    const store = desktop || NS.createMemoryCanvasStore();
    const persistent = !!desktop;
    let ink = null, editor = null, current = null, canvases = [], notice = '', exporting = false, sortBy = 'updated';
    // 缩略图按画布缓存，更新时间变了才重画；thumbRun 用来丢弃过时的一轮。
    const thumbs = new Map();
    let thumbRun = 0;

    view.classList.add('mk-canvas-page');
    view.innerHTML = `
      <div class="mk-canvas-home">
        <div class="mk-canvas-head">
          <h1>全部画布</h1>
          <span class="mk-canvas-quota" hidden><i><b></b></i><span></span></span>
          <input type="search" class="mk-canvas-search" placeholder="搜索画布" aria-label="搜索画布">
          <div class="mk-canvas-sort" role="group" aria-label="排序">
            <button type="button" data-sort="updated" class="on">最近修改</button><button type="button" data-sort="title">名称</button>
          </div>
        </div>
        <p class="mk-canvas-sub"></p>
        <p class="mk-canvas-notice" hidden></p>
        <div class="mk-canvas-grid" role="list"></div>
        <div class="mk-canvas-menu" role="menu" hidden></div>
      </div>
      <div class="mk-canvas-board" hidden>
        <div class="mk-canvas-bar">
          <button type="button" class="mk-canvas-back" title="返回画布列表">‹ 画布</button>
          <button type="button" class="mk-canvas-title" title="点击重命名"></button>
          <button type="button" class="mk-canvas-paper-btn" title="更换纸张类型和颜色">纸张</button>
          <div class="mk-canvas-export">
            <button type="button" class="mk-canvas-export-btn" aria-haspopup="menu" aria-expanded="false">导出</button>
            <div class="mk-canvas-export-menu" role="menu" hidden>
              <button type="button" role="menuitem" data-format="png">PNG 图片<small>适合分享、插入笔记</small></button>
              <button type="button" role="menuitem" data-format="svg">SVG 矢量图<small>放大不模糊，可再编辑</small></button>
            </div>
          </div>
        </div>
        <div class="mk-canvas-stage"></div>
      </div>`;
    const $ = sel => view.querySelector(sel);

    function showNotice(text) {
      notice = text || '';
      $('.mk-canvas-notice').textContent = notice;
      $('.mk-canvas-notice').hidden = !notice;
    }

    async function refresh() {
      try { canvases = await store.listCanvases(); } catch (error) { showNotice(`画布列表读取失败：${error.message}`); return; }
      const writable = canvases.filter(c => c.writable).length;
      const quota = $('.mk-canvas-quota');
      quota.hidden = !persistent;
      quota.querySelector('b').style.width = `${Math.min(100, (writable / CANVAS_FREE_WRITABLE) * 100)}%`;
      quota.querySelector('span').textContent = `可写 ${Math.min(writable, CANVAS_FREE_WRITABLE)} / ${CANVAS_FREE_WRITABLE}`;
      quota.title = '免费版可写 3 张画布，其余为只读，仍可查看和导出';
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
    function renderGrid() {
      const query = $('.mk-canvas-search').value.trim().toLowerCase();
      const list = canvases.filter(c => !query || c.title.toLowerCase().includes(query));
      if (sortBy === 'title') list.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN', { numeric: true }));
      else list.sort((a, b) => b.updatedAt - a.updatedAt);
      const tiles = list.map(c => `
        <article class="mk-canvas-card${c.writable ? '' : ' is-readonly'}" role="listitem" data-id="${escapeHtml(c.canvasId)}" tabindex="0" title="${escapeHtml(c.title)}">
          <div class="mk-canvas-thumb" style="${paperStyle(c)}">${BOARD_ICON}</div>
          <div class="mk-canvas-meta">
            <div class="mk-canvas-name"><strong>${escapeHtml(c.title)}</strong>
              <button type="button" class="mk-canvas-more" data-act="more" aria-haspopup="menu" aria-label="更多操作">⋯</button></div>
            <span>${formatTime(c.updatedAt)}${c.writable ? '' : '<em>只读</em>'}</span>
          </div>
        </article>`).join('');
      const empty = query && !list.length ? `<p class="mk-canvas-empty">没有找到「${escapeHtml(query)}」</p>` : '';
      $('.mk-canvas-grid').innerHTML = (query ? '' : `
        <button type="button" class="mk-canvas-card mk-canvas-new" role="listitem" data-act="new">
          <div class="mk-canvas-thumb"><span>＋</span></div>
          <div class="mk-canvas-meta"><div class="mk-canvas-name"><strong>新建画布</strong></div><span>${canvases.length ? '' : '开始自由书写'}</span></div>
        </button>`) + tiles + empty;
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
      const home = $('.mk-canvas-home').getBoundingClientRect();
      const a = anchor.getBoundingClientRect();
      const left = Math.min(a.right - home.left - menu.offsetWidth, home.width - menu.offsetWidth - 12);
      menu.style.left = `${Math.max(12, left)}px`;
      menu.style.top = `${a.bottom - home.top + $('.mk-canvas-home').scrollTop + 4}px`;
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
        <button type="button" class="canvas-nav-item${current?.canvasId === c.canvasId ? ' active' : ''}" role="listitem" data-canvas-id="${escapeHtml(c.canvasId)}" title="${escapeHtml(c.title)}${c.writable ? '' : '（只读）'}"${current?.canvasId === c.canvasId ? ' aria-current="page"' : ''}>
          <span class="canvas-nav-label">${escapeHtml(c.title)}</span>${c.writable ? '' : '<em>只读</em>'}
        </button>`).join('') : '<p class="canvas-nav-empty">还没有画布</p>';
    }
    function markSidebar() {
      sidebar.list?.querySelectorAll('.canvas-nav-item').forEach(item => {
        const on = current?.canvasId === item.dataset.canvasId;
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
            const data = await NS.collectStrokes(store, ensureInk(), info.canvasId);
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

    /** 原地改名：回车或离开输入框保存，Esc 取消。名称为空或没变时不保存。 */
    function editTitle(label, info) {
      if (label.hidden) return;
      const input = doc.createElement('input');
      input.className = 'mk-canvas-rename';
      input.value = info.title;
      input.maxLength = 80;
      input.setAttribute('aria-label', '画布名称');
      label.hidden = true;
      label.after(input);
      if (current?.canvasId === info.canvasId) editor?.relayout();
      input.focus();
      input.select();
      let done = false;
      const finish = async save => {
        if (done) return;
        done = true;
        const next = input.value.trim();
        input.remove();
        label.hidden = false;
        editor?.relayout();
        if (!save || !next || next === info.title) return;
        try {
          const saved = await store.renameCanvas(info.canvasId, next);
          info.title = typeof saved === 'string' ? saved : next;
          label.textContent = info.title;
          renderSidebar();
          if (current?.canvasId === info.canvasId) { $('.mk-canvas-title').textContent = info.title; editor?.relayout(); }
        } catch (error) {
          options.toast?.(error.code === 'NOT_FOUND' ? '这张画布已被删除' : `改名失败：${error.message}`, true);
        }
      };
      input.addEventListener('keydown', event => {
        event.stopPropagation();
        if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); finish(true); }
        else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
      });
      input.addEventListener('blur', () => finish(true));
      input.addEventListener('click', event => event.stopPropagation());
    }

    function setExportMenu(open) {
      $('.mk-canvas-export-menu').hidden = !open;
      $('.mk-canvas-export-btn').setAttribute('aria-expanded', String(open));
    }

    async function exportCurrent(format) {
      setExportMenu(false);
      if (!current || exporting) return;
      exporting = true;
      $('.mk-canvas-export-btn').disabled = true;
      $('.mk-canvas-export-btn').textContent = '正在导出…';
      try {
        // 先把还在排队的笔画写进存储，导出的是最新内容。
        await editor?.flush();
        const { path, scale } = await NS.exportCanvas(store, ensureInk(), { canvasId: current.canvasId, title: current.title, format, paper: NS.paperOf(current) });
        if (path) options.toast?.(`已导出：${path}${scale < 1 ? `（画布较大，已缩小到 ${Math.round(scale * 100)}%）` : ''}`);
      } catch (error) {
        options.toast?.(error.code === 'EMPTY' ? error.message : `导出失败：${error.message}`, true);
      } finally {
        exporting = false;
        $('.mk-canvas-export-btn').disabled = false;
        $('.mk-canvas-export-btn').textContent = '导出';
      }
    }

    /** 新建：先弹出对话框选名称和纸张，取消则什么也不做。 */
    let dialogOpen = false;
    async function create() {
      if (dialogOpen) return;
      const placeholder = `画布 ${canvases.length + 1}`;
      dialogOpen = true;
      let choice;
      try { choice = await NS.openPaperDialog({ mode: 'create', placeholder }); } finally { dialogOpen = false; }
      if (!choice) return;
      const title = choice.title || placeholder;
      const id = uuid();
      try {
        await store.createCanvas(id, title, choice.paper);
      } catch (error) {
        const text = error.code === 'CANVAS_QUOTA' ? '免费版最多可写 3 张画布，开通会员后不限数量。也可以删除不需要的画布。' : `新建失败：${error.message}`;
        // 正在画布里时列表上的提示看不到，改用提示条。
        if (current) options.toast?.(text, true); else showNotice(text);
        return;
      }
      showNotice('');
      await refresh();
      open(id);
    }

    /** 更换纸张：不算编辑，只读画布也可以换。 */
    async function changePaper(info) {
      if (dialogOpen || typeof store.setPaper !== 'function') return;
      dialogOpen = true;
      let choice;
      try { choice = await NS.openPaperDialog({ mode: 'edit', paper: NS.paperOf(info) }); } finally { dialogOpen = false; }
      if (!choice) return;
      try {
        info.paper = await store.setPaper(info.canvasId, choice.paper) || choice.paper;
      } catch (error) {
        options.toast?.(error.code === 'NOT_FOUND' ? '这张画布已被删除' : `更换纸张失败：${error.message}`, true);
        return;
      }
      if (current?.canvasId === info.canvasId) { current.paper = info.paper; editor?.setPaper(info.paper); }
      const thumb = view.querySelector(`.mk-canvas-card[data-id="${CSS.escape(info.canvasId)}"] .mk-canvas-thumb`);
      if (thumb) thumb.setAttribute('style', paperStyle(info));
    }

    function ensureInk() {
      if (!ink) ink = global.MemoKeepInk.startInkWorker(new URL('./', doc.baseURI));
      return ink;
    }

    // 每次打开或关闭都领一个序号；等上一张画布保存期间用户又点了别的，过时的那次不再挂载或切回列表。
    let nav = 0;
    async function open(id) {
      const info = canvases.find(c => c.canvasId === id);
      if (!info) return;
      const my = ++nav;
      await close(my);
      if (my !== nav) return;
      current = info;
      $('.mk-canvas-home').hidden = true;
      $('.mk-canvas-board').hidden = false;
      $('.mk-canvas-title').textContent = info.title;
      markSidebar();
      editor = NS.mountCanvasEditor($('.mk-canvas-stage'), {
        store, ink: ensureInk(), canvasId: id, deviceId: 'desktop', readOnly: !info.writable, paper: NS.paperOf(info),
        // 顶部工具栏避开左上角的返回、标题和导出按钮。
        topLeftInset: () => $('.mk-canvas-bar').getBoundingClientRect().right - $('.mk-canvas-stage').getBoundingClientRect().left,
        onError: error => {
          if (error.code === 'CANVAS_READ_ONLY') { editor?.setReadOnly(true); options.toast?.('这张画布已变为只读：免费版可写 3 张画布'); }
          else options.toast?.(error.code === 'NOT_FOUND' ? '这张画布已被删除' : `画布暂时没能保存，会自动重试：${error.message}`, true);
        },
      });
    }

    async function close(my = ++nav) {
      setExportMenu(false);
      const leaving = editor;
      editor = null; current = null;
      if (leaving) {
        try {
          await leaving.flush();
          if (leaving.unsavedCount) options.toast?.(`有 ${leaving.unsavedCount} 处改动没能保存，请稍后再试或检查磁盘空间`, true);
        } finally { leaving.destroy(); }
      }
      if (my !== nav) return;
      $('.mk-canvas-board').hidden = true;
      $('.mk-canvas-home').hidden = false;
      markSidebar();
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

    $('.mk-canvas-back').addEventListener('click', async () => { await close(); await refresh(); });
    $('.mk-canvas-paper-btn').addEventListener('click', () => { if (current) changePaper(current); });
    $('.mk-canvas-title').addEventListener('click', event => { if (current) editTitle(event.currentTarget, current); });
    $('.mk-canvas-export-btn').addEventListener('click', () => setExportMenu($('.mk-canvas-export-menu').hidden));
    $('.mk-canvas-export-menu').addEventListener('click', event => {
      const format = event.target.closest('[data-format]')?.dataset.format;
      if (format) exportCurrent(format);
    });
    view.addEventListener('pointerdown', event => {
      if (!event.target.closest('.mk-canvas-export')) setExportMenu(false);
    });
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
      else if (act === 'rename' && info) editTitle(view.querySelector(`.mk-canvas-card[data-id="${CSS.escape(id)}"] .mk-canvas-name strong`), info);
      else if (act === 'paper' && info) changePaper(info);
      else if (act === 'delete') remove(id);
      else if (act === 'writable') makeWritable(id);
    });
    $('.mk-canvas-menu').addEventListener('keydown', event => { if (event.key === 'Escape') setMenu(null); });
    view.addEventListener('pointerdown', event => {
      if (!event.target.closest('.mk-canvas-menu, .mk-canvas-more')) setMenu(null);
    });
    $('.mk-canvas-search').addEventListener('input', () => { renderGrid(); loadThumbnails(); });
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
      if (current?.canvasId === id) return;
      if (!canvases.some(c => c.canvasId === id)) await refresh();
      await open(id);
    }

    return {
      refresh,
      openById,
      /** 回到画布列表（侧栏「全部画布」）。 */
      home: async () => { await close(); await refresh(); },
      create,
      /** 立即写入未保存的内容（例如移动端 App 切到后台时），不关闭编辑器。 */
      flush: () => editor?.flush(),
      /** 页面显示时调用。 */
      show: () => (editor ? undefined : refresh()),
      /** 页面隐藏时调用：等写入完成后关闭编辑器。 */
      hide: () => close(),
      get current() { return current; },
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
      if (now) page.show(); else page.hide();
    };
    new MutationObserver(sync).observe(view, { attributes: true, attributeFilter: ['class'] });
    // 恢复备份（或撤销恢复）会整体替换画布库：重新读取画布列表。恢复在设置页进行，此时编辑器已关闭。
    global.addEventListener?.('memokeep:workspace-restored', () => { void page.refresh(); });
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
      attachCanvasPage(view, {
        toast: appToast,
        sidebar: {
          list: doc.getElementById('canvasNavList'),
          count: doc.getElementById('canvasNavCount'),
          create: doc.getElementById('canvasPaneNew'),
          home: navButton,
          showView: () => navButton?.click(),
        },
      });
    };
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start, { once: true }); else start();
  }
})(typeof window !== 'undefined' ? window : globalThis);
