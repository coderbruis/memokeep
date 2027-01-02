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
  async function createCanvasWithDialog(store, { placeholder, folder, folders, onCreateFolder, initialTab } = {}) {
    if (noWasm) throw Object.assign(new Error(NO_WASM_NOTICE), { code: 'NO_WASM' });
    const choice = await paperDialog({ mode: 'create', initialTab, placeholder, folder: folder === '/' ? '' : folder, folders, onCreateFolder });
    if (!choice) return null;
    const id = uuid();
    try {
      await store.createCanvas(id, choice.title || placeholder, choice.paper, choice.organization);
      if (choice.expand && choice.expand !== 'both' && typeof store.setLayout === 'function') {
        await store.setLayout(id, { pages: [[0, 0]], anchors: [], expand: choice.expand });
      }
      if (choice.penCaseId) NS.setActivePenCase?.(choice.penCaseId);
    } catch (error) {
      throw Object.assign(new Error(error.code === 'CANVAS_QUOTA' ? QUOTA_TEXT : `新建失败：${error.message}`), { code: error.code });
    }
    return id;
  }

  /** 快速画布：0 弹窗按默认快速画布预设直接创建。 */
  async function createQuickCanvas(store, { placeholder, folder, preset } = {}) {
    if (noWasm) throw Object.assign(new Error(NO_WASM_NOTICE), { code: 'NO_WASM' });
    const p = preset || NS.defaultQuickCanvasPreset?.() || { paper: NS.defaultCanvasPaper?.() || NS.DEFAULT_PAPER, expand: NS.defaultCanvasExpand?.() || 'both', folder: '' };
    const useFolder = String(folder && folder !== '/' ? folder : (p.folder || '')).trim();
    let organization;
    if (useFolder && NS.normalizeOrganization) {
      try { organization = NS.normalizeOrganization({ folder: useFolder }); } catch {}
    }
    const id = uuid();
    try {
      await store.createCanvas(id, placeholder || p.name || '快速画布', p.paper, organization);
      if (p.expand && p.expand !== 'both' && typeof store.setLayout === 'function') {
        await store.setLayout(id, { pages: [[0, 0]], anchors: [], expand: p.expand });
      }
      if (p.penCaseId) NS.setActivePenCase?.(p.penCaseId);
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
    let editor = null, current = null, exporting = false, releaseSession;
    container.classList.add('mk-canvas-board');
    container.hidden = true;
    container.innerHTML = `
        <div class="mk-canvas-bar">
          <div class="mk-canvas-island mk-canvas-island-left">
            <button type="button" class="mk-canvas-back" title="返回画布列表" aria-label="返回画布列表"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 5.5 9 12l6.5 6.5"/></svg></button>
            <div class="mk-canvas-mid"><button type="button" class="mk-canvas-title" title="点击重命名"></button></div>
            <span class="mk-canvas-bar-sep" aria-hidden="true"></span>
            <span class="mk-canvas-slot" data-slot="history"></span>
          </div>
          <div class="mk-canvas-island mk-canvas-island-right">
            <span class="mk-canvas-slot" data-slot="finger"></span>
            <button type="button" class="mk-canvas-paper-btn" title="纸张：更换纸张类型和颜色" aria-label="纸张"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3.5H7.5A2.5 2.5 0 0 0 5 6v12a2.5 2.5 0 0 0 2.5 2.5h9A2.5 2.5 0 0 0 19 18V8.5L14 3.5Z"/><path d="M14 3.5V8.5h5"/><path d="M8.5 12.5h7M8.5 16h4.5"/></svg><span class="mk-tb-lbl">纸张</span></button>
            <div class="mk-canvas-export">
              <button type="button" class="mk-canvas-export-btn" title="导出" aria-label="导出" aria-haspopup="menu" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 14.5V4"/><path d="M8.5 7.5 12 4l3.5 3.5"/><path d="M5.5 12.5V18a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-5.5"/></svg><span class="mk-tb-lbl">导出</span></button>
              <div class="mk-canvas-export-menu" role="menu" hidden>
                <button type="button" role="menuitem" data-format="screen">全屏截图<small>保存当前画面，不含工具栏</small></button>
                <button type="button" role="menuitem" data-format="region">套索区域截图<small>自由圈选或矩形框选后保存</small></button>
                <button type="button" role="menuitem" data-format="quiz" hidden>自测版 PNG<small>盖住全部胶带，合并为图片</small></button>
                <button type="button" role="menuitem" data-format="png">PNG 图片<small>适合分享、插入笔记</small></button>
                <button type="button" role="menuitem" data-format="svg">SVG 矢量图<small>放大不模糊，可再编辑</small></button>
              </div>
            </div>
            <span class="mk-canvas-slot" data-slot="writing"></span>
            <span class="mk-canvas-bar-sep" aria-hidden="true"></span>
            <button type="button" class="mk-canvas-labels-toggle" title="收起/展开菜单名称" aria-label="收起/展开菜单名称"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg></button>
          </div>
        </div>
        <div class="mk-canvas-stage"></div>`;
    const $ = sel => container.querySelector(sel);

    function setExportMenu(open) {
      if (open) {
        const hasTapes = !!editor?.hasTapes;
        $('[data-format="quiz"]').hidden = !hasTapes;
        $('[data-format="png"] small').textContent = hasTapes ? '答案版 · 不含胶带' : '适合分享、插入笔记';
        $('[data-format="svg"] small').textContent = hasTapes ? '答案版 · 不含胶带' : '放大不模糊，可再编辑';
      }
      $('.mk-canvas-export-menu').hidden = !open;
      $('.mk-canvas-export-btn').setAttribute('aria-expanded', String(open));
    }
    async function saved(target) {
      try {
        const result = await target.flush();
        if (result?.success && !target.unsavedCount) return true;
        toast('画布还有改动未保存，请检查存储空间后重试。', true);
      } catch (error) { toast(`画布保存失败：${error.message}`, true); }
      return false;
    }
    function chooseRecovery(title) {
      if (global.confirm(`「${title}」有未确认保存的草稿。恢复可能覆盖同一元素或布局的新修改，是否恢复？`)) return 'recover';
      return global.confirm('确定永久丢弃这份草稿？取消会保留草稿并返回。') ? 'discard' : 'cancel';
    }
    async function exportCurrent(format) {
      setExportMenu(false);
      if (!current || exporting) return;
      exporting = true;
      const btn = $('.mk-canvas-export-btn');
      btn.disabled = true; btn.title = '正在导出…';
      try {
        // 先把还在排队的笔画写进存储，导出的是最新内容。
        const target = editor, source = current, request = nav;
        if (format === 'screen' || format === 'region') {
          await target.screenshot(format === 'region', () => request === nav && target === editor);
          return;
        }
        const withTapes = format === 'quiz';
        // 回跳自测会临时隐藏答案层，保存期间即使退出自测也应沿用点击时的显隐。
        const quizLayout = withTapes ? target?.exportLayout : null;
        if (!target || !await saved(target) || request !== nav || target !== editor || target.unsavedCount) return;
        const { path, scale } = await NS.exportCanvas(store, canvasInk(), {
          canvasId: source.canvasId, title: source.title + (withTapes ? ' · 自测' : ''),
          format: withTapes ? 'png' : format, paper: NS.paperOf(source), layout: withTapes ? quizLayout : source.layout, withTapes,
        });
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
    let publishing;
    function session(target, info) {
      const idle = forChange => editor === target && !publishing && !exporting && !dialogOpen &&
        !$('.mk-canvas-rename') && target.idle(forChange);
      return {
        canvasId: info.canvasId, idle,
        async prepare(change) {
          if (!idle()) return null;
          const publish = await target.prepareExternal(change);
          if (!publish || !idle()) return publish === false ? false : null;
          return async commit => {
            if (!idle()) return false;
            // 仅在本地事务期间保护旧选区。网络、解码和读取均在这之前完成。
            // 新笔画仍直接进入湿墨层，已有元素不能从旧位置开始变换。
            const protect = e => {
              if (e.type === 'keydown') {
                if (!['Delete', 'Backspace'].includes(e.key) && !((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z')) return;
                if (!container.contains(e.target) && e.target !== doc.body && e.target !== doc.documentElement) return;
              } else if (e.target.closest('.mk-canvas-back') || (e.type === 'pointerdown' && target.canStartInk(e))) return;
              e.preventDefault();
              e.stopImmediatePropagation();
            };
            const events = ['pointerdown', 'click', 'beforeinput'];
            for (const type of events) container.addEventListener(type, protect, true);
            global.addEventListener('keydown', protect, true);
            try {
              publishing = commit().then(saved => {
                if (!saved) return false;
                publish();
                if (change.header) {
                  Object.assign(current, change.header);
                  $('.mk-canvas-title').textContent = current.title;
                }
                return true;
              });
              await target.orderWritesAfter(publishing);
              return await publishing;
            } finally {
              publishing = null;
              for (const type of events) container.removeEventListener(type, protect, true);
              global.removeEventListener('keydown', protect, true);
            }
          };
        },
      };
    }
    async function open(info, byId = false, target) {
      const observer = NS.sessionObserver;
      if (!observer && !byId) return mount(info);
      const request = ++nav;
      if (observer) await observer.enter();
      try {
        // 等待期间可能刚应用了改名、布局变更或删除，不能使用列表中的旧快照。
        let fresh;
        try { fresh = (await store.listCanvases()).find(c => c.canvasId === info.canvasId); }
        catch (error) { toast(`画布列表读取失败：${error.message}`, true); return false; }
        if (request !== nav) return false;
        if (!fresh || (target?.generation && fresh.generation && target.generation !== fresh.generation)) {
          toast(target?.cardId ? '原画布已删除或已更换，卡片快照仍可复习' : '这张画布已被删除', true);
          return false;
        }
        Object.assign(info, fresh);
        return await mount(info);
      } finally { observer?.ready(); }
    }
    async function mount(info) {
      if (noWasm) { toast(NO_WASM_NOTICE, true); return false; }
      const my = ++nav;
      if (!await close(my) || my !== nav) return false;
      let protectedStore;
      try {
        protectedStore = await NS.prepareCanvasStore(store, info, chooseRecovery, { warn: message => toast(message, true) });
      } catch (error) {
        toast(`画布草稿读取或恢复失败：${error.message}`, true);
        return false;
      }
      if (!protectedStore) return false;
      if (my !== nav) { protectedStore.release?.(); return false; }
      releaseSession = protectedStore.release;
      current = info;
      container.hidden = false;
      $('.mk-canvas-title').textContent = info.title;
      editor = NS.mountCanvasEditor($('.mk-canvas-stage'), {
        store: protectedStore, ink: canvasInk(), canvasId: info.canvasId, deviceId: options.deviceId || 'desktop', readOnly: !info.writable, paper: NS.paperOf(info), layout: info.layout || null,
        // 仅在布局保存成功后更新，离开时再同步给列表。
        onLayout: layout => { info.layout = layout; },
        cards: options.cards, info, onRegionScreenshot: () => exportCurrent('region'),
        slots: { history: $('[data-slot="history"]'), finger: $('[data-slot="finger"]'), writing: $('[data-slot="writing"]') },
        onError: error => {
          global.MemoKeepDiagnostics?.record('canvas', error);
          if (error.code === 'CANVAS_READ_ONLY') { editor?.setReadOnly(true); toast('这张画布已变为只读：免费版可写 3 张画布'); }
          else toast(error.code === 'NOT_FOUND' ? '这张画布已被删除' : `画布保存失败，请重试：${error.message}`, true);
        },
      });
      NS.sessionObserver?.opened?.(session(editor, info));
      options.onOpen?.(info);
      return true;
    }
    async function close(my = ++nav) {
      setExportMenu(false);
      const leaving = editor, info = current;
      if (publishing) await publishing.catch(() => {});
      if (my !== nav || editor !== leaving) return false;
      if (leaving && (!await saved(leaving) || leaving.unsavedCount)) {
        if (my !== nav || !await leaving.canLeaveDraft?.() || my !== nav) return false;
        if (!global.confirm('画布未写入资料库。保留本机草稿并离开？下次打开这张画布时可恢复，取消则留在这里重试。')) return false;
      }
      if (my !== nav || editor !== leaving) return false;
      editor = null; current = null;
      if (leaving) {
        leaving.destroy();
        releaseSession?.(); releaseSession = undefined;
        // 各工具在舞台上注册委托事件，下一张画布必须使用新的节点。
        const stage = $('.mk-canvas-stage');
        stage.replaceWith(stage.cloneNode(false));
      }
      container.hidden = true;
      if (leaving) {
        options.onClosed?.(info);
        NS.sessionObserver?.closed();
      }
      return true;
    }
    /** 按编号打开：画布信息从存储的列表里取。 */
    async function openById(id, target) {
      if (target?.cardId) {
        const source = options.cards?.list().find(c => c.id === target.cardId)?.canvasSource;
        if (source?.canvasId !== id || !NS.isCardRegion(source) ||
            (current?.canvasId === id && source.generation && current.generation && source.generation !== current.generation)) {
          toast('原选区不可用，卡片快照仍可复习', true);
          return false;
        }
        target = { ...target, bounds: source.bounds, generation: source.generation };
      }
      if (current?.canvasId === id) { ++nav; if (target) editor.locate(target); return true; }
      const info = { canvasId: id };
      if (!await open(info, true, target)) return false;
      if (target && current === info) editor.locate(target);
      return true;
    }
    /** 画布信息在外面被改了（列表里改名、换纸张）时同步过来。 */
    function update(info) {
      if (current?.canvasId !== info.canvasId) return;
      current = info;
      $('.mk-canvas-title').textContent = info.title;
      editor?.setPaper(info.paper);
      editor?.relayout();
    }

    $('.mk-canvas-back').addEventListener('click', async () => { if (await close()) options.onBack?.(); });
    $('.mk-canvas-paper-btn').addEventListener('click', async () => {
      const info = current;
      if (info && await changeCanvasPaper(store, info, toast)) { update(info); options.onChange?.(info); }
    });
    $('.mk-canvas-title').addEventListener('click', event => {
      if (!current) return;
      renameCanvasInPlace(event.currentTarget, current, { store, toast, onLayout: () => editor?.relayout(), onDone: info => { editor?.relayout(); options.onChange?.(info); } });
    });
    $('.mk-canvas-export-btn').addEventListener('click', () => setExportMenu($('.mk-canvas-export-menu').hidden));
    const labelsToggleBtn = $('.mk-canvas-labels-toggle');
    if (labelsToggleBtn) {
      const syncLabelsState = (show) => {
        container.classList.toggle('mkc-hide-labels', !show);
        labelsToggleBtn.setAttribute('aria-pressed', String(!show));
        labelsToggleBtn.title = show ? '收起菜单名称' : '展开菜单名称';
      };
      let initShow = true;
      try { initShow = JSON.parse(global.localStorage?.getItem('memokeep.canvas.showLabels') ?? 'true') !== false; } catch {}
      syncLabelsState(initShow);
      labelsToggleBtn.addEventListener('click', () => {
        const show = container.classList.contains('mkc-hide-labels');
        try { global.localStorage?.setItem('memokeep.canvas.showLabels', JSON.stringify(show)); } catch {}
        syncLabelsState(show);
        global.dispatchEvent?.(new CustomEvent('memokeep:canvas-labels', { detail: { show } }));
      });
    }
    $('.mk-canvas-export-menu').addEventListener('click', event => {
      const format = event.target.closest('[data-format]')?.dataset.format;
      if (format) exportCurrent(format);
    });
    $('.mk-canvas-bar').addEventListener('click', event => {
      const writing = event.target.closest('[data-act="writing"]');
      if (writing || event.target.closest('[data-act="layers"], [data-act="cards"], [data-act="outline"]')) setExportMenu(false);
      const otherPop = writing || event.target.closest('.mk-canvas-export, .mk-canvas-paper-btn, [data-act="cards"]');
      if ((!writing && $('.mkc-writing-pop.on')) || (otherPop && $('[data-act="layers"][aria-expanded="true"]'))) editor?.closePops();
    }, true);
    container.addEventListener('pointerdown', event => { if (!event.target.closest('.mk-canvas-export')) setExportMenu(false); });
    // Safari 的捏合手势：编辑页里一律不让它缩放网页（画布缩放由编辑器自己处理）。
    for (const type of ['gesturestart', 'gesturechange']) container.addEventListener(type, event => event.preventDefault(), { passive: false });

    return {
      open, openById, close, update,
      /** 立即写入未保存的内容（例如移动端 App 切到后台时），不关闭编辑器。 */
      flush: () => editor ? saved(editor) : Promise.resolve(true),
      relayout: () => editor?.relayout(),
      get current() { return current; },
    };
  }

  Object.assign(NS, { createCanvasBoard, createCanvasWithDialog, createQuickCanvas, changeCanvasPaper, renameCanvasInPlace, canvasInk, CANVAS_NO_WASM: noWasm ? NO_WASM_NOTICE : '' });
})(typeof window !== 'undefined' ? window : globalThis);
