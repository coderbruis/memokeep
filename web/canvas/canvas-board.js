// 画布编辑页（普通脚本，挂在 window.MemoKeepCanvas.createCanvasBoard）：顶栏（返回、撤销重做、名称、纸张、导出）+ 编辑器。
// 不含画布列表：桌面的「全部画布」列表在 canvas-view.js，手机端用资料库自己的列表，两边都直接用这个编辑页。
// 也放着列表页和编辑页共用的几件事：原地改名、换纸张、新建（选名称和纸张）、笔迹 Worker、锁定模式提示。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});
  const doc = global.document;

  // 笔迹引擎是 WebAssembly。iPad / iPhone 开启锁定模式时 App 内网页没有 WebAssembly，画布写了也留不下字：不打开画布，提示原因和解决办法。
  const noWasm = typeof global.WebAssembly === 'undefined';
  const NO_WASM_NOTICE = '当前环境不支持画布的笔迹引擎（iPad / iPhone 开启锁定模式时会这样）。请在「设置 → 隐私与安全性 → 锁定模式 → 配置网页浏览」中将 MemoKeep 排除，或关闭锁定模式后重试。';
  const QUOTA_TEXT = '免费版最多可写 3 张画布，开通会员后不限数量。也可以删除不需要的画布。';

  let sharedInk = null;
  /** 笔迹 Worker 整个页面共用一个，第一次用到时启动。 */
  function canvasInk() {
    if (!sharedInk) sharedInk = global.MemoKeepInk.startInkWorker(new URL('./', doc.baseURI));
    return sharedInk;
  }

  function uuid() {
    if (global.crypto?.randomUUID) return global.crypto.randomUUID();
    const b = new Uint8Array(16);
    global.crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  // 同一时间只开一个纸张对话框。
  let dialogOpen = false;
  async function paperDialog(opts) {
    if (dialogOpen) return null;
    dialogOpen = true;
    try { return await NS.openPaperDialog(opts); } finally { dialogOpen = false; }
  }

  /** 新建：先弹出对话框选名称和纸张，取消返回 null。失败时抛出错误，QUOTA 的提示文字已换好。 */
  async function createCanvasWithDialog(store, { placeholder }) {
    if (noWasm) throw Object.assign(new Error(NO_WASM_NOTICE), { code: 'NO_WASM' });
    const choice = await paperDialog({ mode: 'create', placeholder });
    if (!choice) return null;
    const id = uuid();
    try {
      await store.createCanvas(id, choice.title || placeholder, choice.paper);
    } catch (error) {
      throw Object.assign(new Error(error.code === 'CANVAS_QUOTA' ? QUOTA_TEXT : `新建失败：${error.message}`), { code: error.code });
    }
    return id;
  }

  /** 更换纸张：不算编辑，只读画布也可以换。成功时改好 info.paper 并返回 true。 */
  async function changeCanvasPaper(store, info, toast) {
    if (typeof store.setPaper !== 'function') return false;
    const choice = await paperDialog({ mode: 'edit', paper: NS.paperOf(info) });
    if (!choice) return false;
    try {
      info.paper = await store.setPaper(info.canvasId, choice.paper) || choice.paper;
      return true;
    } catch (error) {
      toast?.(error.code === 'NOT_FOUND' ? '这张画布已被删除' : `更换纸张失败：${error.message}`, true);
      return false;
    }
  }

  /** 原地改名：回车或离开输入框保存，Esc 取消。名称为空或没变时不保存；保存后改好 info.title 并调用 onDone。 */
  function renameCanvasInPlace(label, info, { store, toast, onLayout, onDone }) {
    if (label.hidden) return;
    const input = doc.createElement('input');
    input.className = 'mk-canvas-rename';
    input.value = info.title;
    input.maxLength = 80;
    input.setAttribute('aria-label', '画布名称');
    label.hidden = true;
    label.after(input);
    onLayout?.();
    input.focus();
    input.select();
    let done = false;
    const finish = async save => {
      if (done) return;
      done = true;
      const next = input.value.trim();
      input.remove();
      label.hidden = false;
      onLayout?.();
      if (!save || !next || next === info.title) return;
      try {
        const saved = await store.renameCanvas(info.canvasId, next);
        info.title = typeof saved === 'string' ? saved : next;
        label.textContent = info.title;
        onDone?.(info);
      } catch (error) {
        toast?.(error.code === 'NOT_FOUND' ? '这张画布已被删除' : `改名失败：${error.message}`, true);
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

  /**
   * 编辑页挂在 container 上（打开画布时显示，关闭时隐藏）。
   * options：store、toast、deviceId；onBack 点返回（编辑页已关好）；onOpen / onClosed 打开、关闭后；
   * onChange(info) 在编辑页里改了名称或纸张，列表据此更新。
   */
  function createCanvasBoard(container, options = {}) {
    const { store } = options;
    const toast = (text, error) => options.toast?.(text, error);
    let editor = null, current = null, exporting = false;
    container.classList.add('mk-canvas-board');
    container.hidden = true;
    container.innerHTML = `
        <div class="mk-canvas-bar">
          <button type="button" class="mk-canvas-back" title="返回画布列表" aria-label="返回画布列表"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button>
          <span class="mk-canvas-vsep"></span>
          <span class="mk-canvas-slot" data-slot="history"></span>
          <div class="mk-canvas-mid"><button type="button" class="mk-canvas-title" title="点击重命名"></button></div>
          <span class="mk-canvas-slot" data-slot="finger"></span>
          <button type="button" class="mk-canvas-paper-btn" title="纸张：更换纸张类型和颜色" aria-label="纸张"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="3.5" width="14" height="17" rx="2"/><path d="M8 8h8M8 11.5h8M8 15h5"/></svg></button>
          <div class="mk-canvas-export">
            <button type="button" class="mk-canvas-export-btn" title="导出" aria-label="导出" aria-haspopup="menu" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4"/><path d="M8 8l4-4 4 4"/><path d="M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/></svg></button>
            <div class="mk-canvas-export-menu" role="menu" hidden>
              <button type="button" role="menuitem" data-format="png">PNG 图片<small>适合分享、插入笔记</small></button>
              <button type="button" role="menuitem" data-format="svg">SVG 矢量图<small>放大不模糊，可再编辑</small></button>
            </div>
          </div>
        </div>
        <div class="mk-canvas-stage"></div>`;
    const $ = sel => container.querySelector(sel);

    function setExportMenu(open) {
      $('.mk-canvas-export-menu').hidden = !open;
      $('.mk-canvas-export-btn').setAttribute('aria-expanded', String(open));
    }
    async function exportCurrent(format) {
      setExportMenu(false);
      if (!current || exporting) return;
      exporting = true;
      const btn = $('.mk-canvas-export-btn');
      btn.disabled = true; btn.title = '正在导出…';
      try {
        // 先把还在排队的笔画写进存储，导出的是最新内容。
        await editor?.flush();
        const { path, scale } = await NS.exportCanvas(store, canvasInk(), { canvasId: current.canvasId, title: current.title, format, paper: NS.paperOf(current) });
        if (path) toast(`已导出：${path}${scale < 1 ? `（画布较大，已缩小到 ${Math.round(scale * 100)}%）` : ''}`);
      } catch (error) {
        toast(error.code === 'EMPTY' ? error.message : `导出失败：${error.message}`, true);
      } finally {
        exporting = false;
        btn.disabled = false; btn.title = '导出';
      }
    }

    // 每次打开或关闭都领一个序号；等上一张画布保存期间用户又点了别的，过时的那次不再挂载或收起。
    let nav = 0;
    async function open(info) {
      if (noWasm) { toast(NO_WASM_NOTICE, true); return false; }
      const my = ++nav;
      await close(my);
      if (my !== nav) return false;
      current = info;
      container.hidden = false;
      $('.mk-canvas-title').textContent = info.title;
      editor = NS.mountCanvasEditor($('.mk-canvas-stage'), {
        store, ink: canvasInk(), canvasId: info.canvasId, deviceId: options.deviceId || 'desktop', readOnly: !info.writable, paper: NS.paperOf(info), layout: info.layout || null,
        // 布局保存后同步到画布信息（和列表共用同一个对象），再次打开时用最新的页面和定位点。
        onLayout: layout => { info.layout = layout; },
        // 撤销 / 重做和手指书写放进顶栏。
        slots: { history: $('[data-slot="history"]'), finger: $('[data-slot="finger"]') },
        onError: error => {
          if (error.code === 'CANVAS_READ_ONLY') { editor?.setReadOnly(true); toast('这张画布已变为只读：免费版可写 3 张画布'); }
          else toast(error.code === 'NOT_FOUND' ? '这张画布已被删除' : `画布暂时没能保存，会自动重试：${error.message}`, true);
        },
      });
      options.onOpen?.(info);
      return true;
    }
    async function close(my = ++nav) {
      setExportMenu(false);
      const leaving = editor;
      editor = null; current = null;
      if (leaving) {
        try {
          await leaving.flush();
          if (leaving.unsavedCount) toast(`有 ${leaving.unsavedCount} 处改动没能保存，请稍后再试或检查磁盘空间`, true);
        } finally { leaving.destroy(); }
      }
      if (my !== nav) return;
      container.hidden = true;
      if (leaving) options.onClosed?.();
    }
    /** 按编号打开：画布信息从存储的列表里取。 */
    async function openById(id) {
      if (current?.canvasId === id) return true;
      let list;
      try { list = await store.listCanvases(); } catch (error) { toast(`画布列表读取失败：${error.message}`, true); return false; }
      const info = list.find(c => c.canvasId === id);
      if (!info) { toast('这张画布已被删除', true); return false; }
      return open(info);
    }
    /** 画布信息在外面被改了（列表里改名、换纸张）时同步过来。 */
    function update(info) {
      if (current?.canvasId !== info.canvasId) return;
      current = info;
      $('.mk-canvas-title').textContent = info.title;
      editor?.setPaper(info.paper);
      editor?.relayout();
    }

    $('.mk-canvas-back').addEventListener('click', async () => { await close(); options.onBack?.(); });
    $('.mk-canvas-paper-btn').addEventListener('click', async () => {
      const info = current;
      if (info && await changeCanvasPaper(store, info, toast)) { update(info); options.onChange?.(info); }
    });
    $('.mk-canvas-title').addEventListener('click', event => {
      if (!current) return;
      renameCanvasInPlace(event.currentTarget, current, { store, toast, onLayout: () => editor?.relayout(), onDone: info => { editor?.relayout(); options.onChange?.(info); } });
    });
    $('.mk-canvas-export-btn').addEventListener('click', () => setExportMenu($('.mk-canvas-export-menu').hidden));
    $('.mk-canvas-export-menu').addEventListener('click', event => {
      const format = event.target.closest('[data-format]')?.dataset.format;
      if (format) exportCurrent(format);
    });
    container.addEventListener('pointerdown', event => { if (!event.target.closest('.mk-canvas-export')) setExportMenu(false); });

    return {
      open, openById, close, update,
      /** 立即写入未保存的内容（例如移动端 App 切到后台时），不关闭编辑器。 */
      flush: () => editor?.flush(),
      relayout: () => editor?.relayout(),
      get current() { return current; },
    };
  }

  Object.assign(NS, { createCanvasBoard, createCanvasWithDialog, changeCanvasPaper, renameCanvasInPlace, canvasInk, CANVAS_NO_WASM: noWasm ? NO_WASM_NOTICE : '' });
})(typeof window !== 'undefined' ? window : globalThis);
