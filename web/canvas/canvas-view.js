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
    let canvases = [], notice = '', sortBy = 'updated', subTab = 'all', activeFolder = '';
    const FOLDER_KEY = 'memokeep:canvas-folders:v1';
    const readFolders = () => {
      try { const a = JSON.parse(global.localStorage?.getItem(FOLDER_KEY) || '[]'); return Array.isArray(a) ? a.filter(Boolean) : []; } catch { return []; }
    };
    const saveFolder = name => {
      const n = String(name || '').trim();
      if (!n) return;
      const list = readFolders();
      if (!list.includes(n)) { list.push(n); try { global.localStorage?.setItem(FOLDER_KEY, JSON.stringify(list)); } catch {} }
    };
    const folderOf = info => String(info?.layout?.organization?.folder || '').trim();
    const paperLabel = info => {
      const k = NS.paperOf(info)?.kind || 'dots';
      return k === 'lines' ? '横线' : k === 'grid' ? '网格' : k === 'dots' ? '点阵' : '空白';
    };
    // 直接复用卡片里的缩略图，updatedAt 只记录已成功展示的版本。
    const cards = new Map();
    let listRun = 0, thumbnailRun = 0, thumbnailObserver, library;
    let pageVisible = !view.classList.contains('hidden');

    view.classList.add('mk-canvas-page');
    view.innerHTML = `
      <div class="mk-canvas-home">
        <div class="mk-canvas-head">
          <div class="mk-title-tabs" role="tablist">
            <button type="button" class="on" data-subtab="all">全部画布</button>
            <button type="button" data-subtab="recent">最近手写</button>
          </div>
          <div class="mk-folder-crumb" hidden>
            <button type="button" data-act="back-all">‹ 全部画布</button><span>/</span><strong></strong>
          </div>
          <span class="mk-canvas-quota" hidden><i><b></b></i><span></span></span>
          <div class="mk-canvas-head-right">
            <div class="mk-canvas-sort" role="group" aria-label="排序">
              <button type="button" data-sort="updated" class="on">最近修改</button><button type="button" data-sort="title">名称</button>
            </div>
            <button type="button" class="mk-btn-sec mk-new-folder-btn" data-act="new-folder">＋ 新建目录</button>
            <button type="button" class="mk-btn-pri" data-act="new-top">＋ 新建画布</button>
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
    let listReady = false;
    const board = NS.createCanvasBoard(view.lastElementChild, {
      store, toast, deviceId: 'desktop', cards: options.cards,
      onOpen: () => { home.hidden = true; stopThumbnails(); markSidebar(); },
      onClosed: info => {
        // 卡片回跳单独读取画布，切到另一张前把已保存的布局同步回侧栏缓存。
        const listed = canvases.find(c => c.canvasId === info.canvasId);
        if (listed && listed.generation === info.generation) listed.layout = info.layout;
        home.hidden = false;
        markSidebar();
      },
      onBack: () => refresh(),
      // 编辑页里改名后侧栏跟着变。
      onChange: info => { Object.assign(canvases.find(c => c.canvasId === info.canvasId) || {}, info); renderSidebar(); },
    });

    function showNotice(text) {
      notice = text || NS.CANVAS_NO_WASM;
      $('.mk-canvas-notice').textContent = notice;
      $('.mk-canvas-notice').hidden = !notice;
    }

    async function refresh({ reset = false } = {}) {
      const run = ++listRun;
      if (reset) {
        stopThumbnails();
        listReady = false;
        for (const card of cards.values()) card.node.remove();
        cards.clear();
      }
      if (NS.CANVAS_NO_WASM && !notice) showNotice('');
      let next;
      try { next = await store.listCanvases(); } catch (error) {
        if (run === listRun) showNotice(`画布列表读取失败：${error.message}`);
        return;
      }
      const maximum = await limit;
      if (run !== listRun) return;
      canvases = next;
      listReady = true;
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
    }

    /** 封面背景：画布纸张按缩略图比例缩小。 */
    function paperStyle(info) {
      const css = NS.paperCss(NS.paperOf(info), 0.5);
      return `background-color:${css.backgroundColor};background-image:${css.backgroundImage};background-size:${css.backgroundSize};background-position:${css.backgroundPosition}`;
    }
    /** 文稿库网格：第一格是「新建」，其余按排序和搜索显示，封面是画布缩略图。 */
    const state = {};
    const grid = $('.mk-canvas-grid');
    function createCard(id) {
      const node = doc.createElement('article');
      node.dataset.libraryCard = node.dataset.id = id;
      node.className = 'mk-canvas-card';
      node.setAttribute('role', 'listitem');
      node.tabIndex = 0;
      node.innerHTML = `
        <div class="mk-canvas-thumb-wrap">
          <div class="mk-canvas-thumb">${BOARD_ICON}</div>
          <span class="mk-canvas-paper-badge"></span>
          <button type="button" class="mk-canvas-more" data-act="more" aria-haspopup="menu" aria-label="更多操作">⋯</button>
        </div>
        <div class="mk-canvas-meta">
          <div class="mk-canvas-name"><strong></strong></div>
          <span></span>
        </div>`;
      const card = { node, slot: node.querySelector('.mk-canvas-thumb') };
      cards.set(id, card);
      return card;
    }
    function renderGrid() {
      const allFolders = [...new Set([...readFolders(), ...canvases.map(folderOf).filter(Boolean)])];
      if (activeFolder && !allFolders.includes(activeFolder)) activeFolder = '';
      $('.mk-title-tabs').hidden = !!activeFolder;
      $('.mk-new-folder-btn').hidden = !!activeFolder;
      const crumb = $('.mk-folder-crumb');
      crumb.hidden = !activeFolder;
      if (activeFolder) crumb.querySelector('strong').textContent = activeFolder;

      const recent = !activeFolder && subTab === 'recent';
      const list = recent ? [...canvases] : canvases.filter(c => folderOf(c) === activeFolder);
      if (recent || sortBy === 'updated') list.sort((a, b) => b.updatedAt - a.updatedAt);
      if (recent) list.splice(8);
      if (sortBy === 'title') list.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN', { numeric: true }));

      grid.querySelectorAll('.mk-folder-card, .mk-canvas-empty').forEach(el => el.remove());
      const ids = new Set(list.map(c => c.canvasId));
      for (const [id, card] of cards) {
        if (ids.has(id)) continue;
        card.node.remove();
        cards.delete(id);
      }

      // 先放青玉色文件夹卡片
      if (!activeFolder && subTab === 'all') {
        for (const name of allFolders) {
          const cnt = canvases.filter(c => folderOf(c) === name).length;
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.className = 'mk-folder-card';
          btn.dataset.openFolder = name;
          btn.innerHTML = `<span class="mk-cf-a" aria-hidden="true"><span class="mk-cf-tab"></span><span class="mk-cf-back"></span><span class="mk-cf-p1"></span><span class="mk-cf-p2"></span><span class="mk-cf-front"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg><span class="mk-cf-cnt">${cnt} 张</span></span></span><span class="mk-cf-name">${escapeHtml(name)}</span><span class="mk-cf-meta">目录 · ${cnt} 张画布</span>`;
          grid.appendChild(btn);
        }
      }

      for (const info of list) {
        const { node, slot } = cards.get(info.canvasId) || createCard(info.canvasId);
        if (node.title !== info.title) {
          node.title = info.title;
          node.querySelector('strong').textContent = info.title;
        }
        node.classList.toggle('is-readonly', !info.writable);
        const badge = node.querySelector('.mk-canvas-paper-badge');
        if (badge) badge.textContent = paperLabel(info);
        const meta = node.querySelector('.mk-canvas-meta > span');
        const time = formatTime(info.updatedAt) + (info.writable ? '' : '<em>只读</em>');
        if (meta.innerHTML !== time) meta.innerHTML = time;
        const paper = paperStyle(info);
        if (slot.getAttribute('style') !== paper) slot.setAttribute('style', paper);
        grid.appendChild(node);
      }
      if (!grid.children.length) {
        const emp = doc.createElement('p');
        emp.className = 'mk-canvas-empty';
        emp.textContent = activeFolder ? '此目录暂无画布，点击右上角「＋ 新建画布」开始书写' : '还没有画布，点击右上角「＋ 新建画布」开始自由书写';
        grid.appendChild(emp);
      }
      if (library) library.update(canvases);
      else library = NS.mountCanvasLibrary(home, { store, canvases, state, toast, onOpen: board.openById });
      loadThumbnails(list);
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

    function stopThumbnails() {
      thumbnailRun++;
      thumbnailObserver?.disconnect();
      thumbnailObserver = null;
    }
    /** 仅串行读取进入列表可视范围的画布，新图准备好后再替换旧图。 */
    function loadThumbnails(list) {
      stopThumbnails();
      const run = thumbnailRun, jobs = new Map();
      let filtered = false;
      for (const info of list) {
        const card = cards.get(info.canvasId);
        const layers = JSON.stringify(info.layout?.layers);
        if (card.updatedAt === info.updatedAt && card.layers === layers) continue;
        const { slot } = card;
        // 隐藏图层后，加载失败也不能继续展示旧图上的内容。
        if (card.layers !== layers && slot.classList.contains('has-image')) {
          slot.innerHTML = BOARD_ICON;
          slot.classList.remove('has-image');
          card.updatedAt = null;
        }
        if (card.node.hidden) filtered = true;
        jobs.set(card.node, { info, card, layers });
      }
      if (!jobs.size || !pageVisible || home.hidden) return;
      let pending = Promise.resolve();
      function setVisible(node, show) {
        const job = jobs.get(node);
        if (!job || run !== thumbnailRun) return;
        job.visible = show;
        if (!show || job.queued) return;
        job.queued = true;
        pending = pending.then(async () => {
          const current = () => run === thumbnailRun && job.visible && node.isConnected;
          if (!current()) return;
          const { info, card, layers } = job, { slot } = card;
          const data = await NS.collectStrokes(store, NS.canvasInk(), info.canvasId, info.layout);
          if (!current()) return;
          if (data.bounds) {
            const image = NS.drawThumbnail(doc.createElement('canvas'), data, { width: 400, height: 300, background: null });
            image.className = 'mk-canvas-thumb-image';
            slot.replaceChildren(image);
            slot.classList.add('has-image');
          } else if (slot.classList.contains('has-image')) {
            slot.innerHTML = BOARD_ICON;
            slot.classList.remove('has-image');
          }
          card.updatedAt = info.updatedAt;
          card.layers = layers;
          thumbnailObserver?.unobserve(node);
          jobs.delete(node);
        }).catch(() => { /* 保留旧图，下次刷新重试。 */ }).finally(() => { job.queued = false; });
      }
      // 列表无需滚动且没有被搜索隐藏的卡片时，直接显示首屏。
      if (global.IntersectionObserver && (filtered || home.scrollHeight > home.clientHeight)) {
        thumbnailObserver = new global.IntersectionObserver(entries => {
          for (const entry of entries) setVisible(entry.target, entry.isIntersecting);
        }, { root: home });
      }
      for (const node of jobs.keys()) {
        if (thumbnailObserver) thumbnailObserver.observe(node);
        else setVisible(node, true);
      }
    }

    async function create() {
      let id;
      try { id = await NS.createCanvasWithDialog(store, { folder: activeFolder || state.folder, placeholder: `画布 ${canvases.length + 1}` }); } catch (error) {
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
      cards.get(info.canvasId)?.slot.setAttribute('style', paperStyle(info));
    }
    function rename(info) {
      const label = cards.get(info.canvasId)?.node.querySelector('.mk-canvas-name strong');
      if (label) NS.renameCanvasInPlace(label, info, { store, toast, onDone: () => {
        const current = canvases.find(c => c.canvasId === info.canvasId);
        if (!current) return;
        current.title = info.title;
        board.update(current);
        renderSidebar();
        renderGrid();
      } });
    }
    function open(id) {
      if (NS.CANVAS_NO_WASM) { showNotice(''); return; }
      const info = canvases.find(c => c.canvasId === id);
      if (info) board.open(info);
    }

    async function remove(id) {
      const info = canvases.find(c => c.canvasId === id);
      if (!info || !global.confirm(`删除画布「${info.title}」？`)) return;
      try { await store.deleteCanvas(id); showNotice(''); } catch (error) { showNotice(`删除失败：${error.message}`); }
      await refresh();
    }

    async function makeWritable(id) {
      // 这一张放第一位，其余按最近编辑排；超出名额的（最久没编辑的）变为只读。
      const others = canvases.filter(c => c.writable && c.canvasId !== id).map(c => c.canvasId);
      try { await store.chooseWritable([id, ...others]); showNotice(''); } catch (error) { showNotice(`设置失败：${error.message}`); }
      await refresh();
    }

    $('.mk-canvas-head').addEventListener('click', event => {
      const tab = event.target.closest('[data-subtab]');
      if (tab) {
        subTab = tab.dataset.subtab;
        $('.mk-title-tabs').querySelectorAll('button').forEach(b => b.classList.toggle('on', b === tab));
        renderGrid();
        return;
      }
      if (event.target.closest('[data-act="back-all"]')) { activeFolder = ''; renderGrid(); return; }
      if (event.target.closest('[data-act="new-top"]')) { create(); return; }
      if (event.target.closest('[data-act="new-folder"]')) {
        const name = global.prompt?.('新建目录名称', '');
        if (name && name.trim()) { saveFolder(name); renderGrid(); }
      }
    });
    $('.mk-canvas-grid').addEventListener('click', event => {
      const folderBtn = event.target.closest('[data-open-folder]');
      if (folderBtn) { activeFolder = folderBtn.dataset.openFolder || ''; renderGrid(); return; }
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
      renderGrid();
    });
    $('.mk-canvas-grid').addEventListener('keydown', event => {
      const card = event.target.closest('.mk-canvas-card');
      if (card && event.key === 'Enter' && event.target === card) open(card.dataset.id);
    });

    /** 从侧栏打开某张画布：列表里还没有时先刷新一次。 */
    async function openById(id, target) {
      if (target) return board.openById(id, target);
      if (board.current?.canvasId === id) return;
      if (!canvases.some(c => c.canvasId === id)) await refresh();
      open(id);
    }

    return {
      refresh,
      openById,
      canvasInfo: id => board.current?.canvasId === id ? board.current :
        listReady ? canvases.find(c => c.canvasId === id) || null : undefined,
      cardChanged: source => NS.cardRegionChanged(store, canvases.find(c => c.canvasId === source.canvasId), source),
      /** 回到画布列表（侧栏「全部画布」）。 */
      home: async () => { if (await board.close()) await refresh(); },
      create,
      flush: () => board.flush(),
      /** 页面显示时调用。 */
      show: () => { pageVisible = true; return board.current ? undefined : refresh(); },
      /** 页面隐藏时调用：等写入完成后关闭编辑器。 */
      hide: () => { pageVisible = false; stopThumbnails(); return board.close(); },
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
    global.addEventListener?.('memokeep:workspace-restored', () => { void page.refresh({ reset: true }); });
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
        cards: global.MemoKeepDesktopCanvasCards,
        sidebar: {
          list: doc.getElementById('canvasNavList'),
          count: doc.getElementById('canvasNavCount'),
          create: doc.getElementById('canvasPaneNew'),
          home: navButton,
          showView: () => navButton?.click(),
        },
      });
      NS.flushForWindowClose = () => getPage().flush();
      NS.cardCanvasInfo = id => getPage().canvasInfo(id);
      NS.cardChanged = source => getPage().cardChanged(source);
      NS.locateCard = async (card, compare = false) => {
        const { canvasId, bounds, generation } = card.canvasSource;
        if (!NS.isCardRegion(card.canvasSource)) { appToast('原选区不可用，快照仍可复习', true); return false; }
        if (view.classList.contains('hidden')) navButton?.click();
        return getPage().openById(canvasId, { bounds, cardId: card.id, generation, compare });
      };
    };
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start, { once: true }); else start();
  }
})(typeof window !== 'undefined' ? window : globalThis);
