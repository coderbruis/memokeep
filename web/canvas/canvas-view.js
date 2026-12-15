// 应用里的「画布」页面：画布列表 + 打开后的编辑器（普通脚本）。
// 存储：桌面版用 window.memoKeepDesktop.canvas（Rust 画布库，限额在 Rust 校验）；
// 没有桌面宿主时（浏览器预览）用内存存储，并提示数据不保存。
// 页面挂在 #canvasView 上，显示时渲染列表，隐藏时等写入完成后关闭编辑器。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});
  const doc = global.document;

  const escapeHtml = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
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
    let ink = null, editor = null, current = null, canvases = [], notice = '';

    view.classList.add('mk-canvas-page');
    view.innerHTML = `
      <div class="mk-canvas-home">
        <header class="mk-canvas-head">
          <div><h1>画布</h1><p class="mk-canvas-sub"></p></div>
          <button type="button" class="mk-canvas-new">新建画布</button>
        </header>
        <p class="mk-canvas-notice" hidden></p>
        <div class="mk-canvas-grid" role="list"></div>
      </div>
      <div class="mk-canvas-board" hidden>
        <div class="mk-canvas-bar"><button type="button" class="mk-canvas-back" title="返回画布列表">‹ 画布</button><span class="mk-canvas-title"></span></div>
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
      const readOnly = canvases.filter(c => !c.writable).length;
      $('.mk-canvas-sub').textContent = !persistent ? '浏览器预览：数据只在本页，刷新后清空'
        : `${readOnly ? `免费版可写 3 张画布，另有 ${readOnly} 张只读（仍可查看）` : '免费版可写 3 张画布'}。画布暂不包含在备份中`;
      $('.mk-canvas-grid').innerHTML = canvases.length ? canvases.map(c => `
        <article class="mk-canvas-card${c.writable ? '' : ' is-readonly'}" role="listitem" data-id="${escapeHtml(c.canvasId)}" tabindex="0">
          <div class="mk-canvas-thumb">${BOARD_ICON}</div>
          <div class="mk-canvas-meta">
            <strong>${escapeHtml(c.title)}</strong>
            <span>${formatTime(c.updatedAt)}${c.writable ? '' : '<em>只读</em>'}</span>
          </div>
          <div class="mk-canvas-actions">
            ${c.writable ? '' : '<button type="button" data-act="writable" title="把这张设为可写，最久没编辑的一张改为只读">设为可写</button>'}
            <button type="button" data-act="delete" title="删除画布">删除</button>
          </div>
        </article>`).join('') : '<p class="mk-canvas-empty">还没有画布。点「新建画布」开始自由书写。</p>';
    }

    async function create() {
      const title = `画布 ${canvases.length + 1}`;
      const id = uuid();
      try {
        await store.createCanvas(id, title);
      } catch (error) {
        showNotice(error.code === 'CANVAS_QUOTA' ? '免费版最多可写 3 张画布，开通会员后不限数量。也可以删除不需要的画布。' : `新建失败：${error.message}`);
        return;
      }
      showNotice('');
      await refresh();
      open(id);
    }

    function ensureInk() {
      if (!ink) ink = global.MemoKeepInk.startInkWorker(new URL('./', doc.baseURI));
      return ink;
    }

    async function open(id) {
      const info = canvases.find(c => c.canvasId === id);
      if (!info) return;
      await close();
      current = info;
      $('.mk-canvas-home').hidden = true;
      $('.mk-canvas-board').hidden = false;
      $('.mk-canvas-title').textContent = info.title;
      editor = NS.mountCanvasEditor($('.mk-canvas-stage'), {
        store, ink: ensureInk(), canvasId: id, deviceId: 'desktop', readOnly: !info.writable,
        onError: error => {
          if (error.code === 'CANVAS_READ_ONLY') { editor?.setReadOnly(true); options.toast?.('这张画布已变为只读：免费版可写 3 张画布'); }
          else options.toast?.(error.code === 'NOT_FOUND' ? '这张画布已被删除' : `画布暂时没能保存，会自动重试：${error.message}`, true);
        },
      });
    }

    async function close() {
      const leaving = editor;
      editor = null; current = null;
      if (leaving) {
        try {
          await leaving.flush();
          if (leaving.unsavedCount) options.toast?.(`有 ${leaving.unsavedCount} 处改动没能保存，请稍后再试或检查磁盘空间`, true);
        } finally { leaving.destroy(); }
      }
      $('.mk-canvas-board').hidden = true;
      $('.mk-canvas-home').hidden = false;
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

    $('.mk-canvas-new').addEventListener('click', create);
    $('.mk-canvas-back').addEventListener('click', async () => { await close(); await refresh(); });
    $('.mk-canvas-grid').addEventListener('click', event => {
      const card = event.target.closest('.mk-canvas-card');
      if (!card) return;
      const act = event.target.closest('[data-act]')?.dataset.act;
      if (act === 'delete') remove(card.dataset.id);
      else if (act === 'writable') makeWritable(card.dataset.id);
      else open(card.dataset.id);
    });
    $('.mk-canvas-grid').addEventListener('keydown', event => {
      const card = event.target.closest('.mk-canvas-card');
      if (card && event.key === 'Enter' && event.target === card) open(card.dataset.id);
    });

    return {
      /** 页面显示时调用。 */
      show: () => (editor ? undefined : refresh()),
      /** 页面隐藏时调用：等写入完成后关闭编辑器。 */
      hide: () => close(),
      get current() { return current; },
    };
  }

  /** 挂到 #canvasView：显示时渲染，隐藏时收起编辑器。 */
  function attachCanvasPage(view, options) {
    let page = null, visible = false;
    const sync = () => {
      const now = !view.classList.contains('hidden');
      if (now === visible) return;
      visible = now;
      if (now) { page = page || createCanvasPage(view, options); page.show(); }
      else page?.hide();
    };
    new MutationObserver(sync).observe(view, { attributes: true, attributeFilter: ['class'] });
    sync();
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
      if (view) attachCanvasPage(view, { toast: appToast });
    };
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start, { once: true }); else start();
  }
})(typeof window !== 'undefined' ? window : globalThis);
