(function expose(root) {
  function createPageTabFeatures({ state, config, actions, env }) {
    state.shell.pageTabs = [];
    state.shell.workspaceTabOrder = [];
    let bound = false;
    const currentView = () => config.$('.shell > .view:not(.hidden)')?.id.replace(/View$/, '');
    // 正在显示的页面标签。知识库页在编辑笔记时算笔记标签，不算「知识库」。
    const activePageTabId = () => {
      const view = currentView();
      if (view === 'libraries' && state.editor.editingMarkdownDocumentId) return null;
      return pageTabInfo(view)?.id || null;
    };
    const escape = value => actions.escapeHtml(String(value)).replace(/"/g, '&quot;');

    function pageTabInfo(name) {
      if (config.isNoteWindow || typeof name !== 'string') return null;
      const id = actions.editionNavigationSection?.(name) || name;
      if (id === 'settings') return { id, view: id, label: '设置与偏好', icon: 'settings', available: true };
      // 记忆卡片常驻标签：切到笔记或别的标签后还留在标签栏，点一下回来（和设置一样，关掉才消失）。
      if (id === 'cards') return { id, view: id, label: '记忆卡片', icon: 'layers', available: true };
      // 知识库（目录页）也是常驻标签。笔记编辑器和目录共用 librariesView：打开笔记时选中的是笔记标签，见 activePageTabId。
      if (id === 'libraries') return { id, view: id, label: '知识库', icon: 'book-open', available: true };
      const manifests = env.window.MemoKeepPlugins || [];
      if (id === 'plugins') return manifests.length ? { id, view: id, label: '插件', icon: 'puzzle', available: true } : null;
      const plugin = manifests.find(item => item.nav?.view === id);
      if (plugin) {
        if (!config.$(`#${name}View`)) return null;
        return { id, view: name, label: plugin.nav.label, icon: plugin.nav.icon, plugin: true,
          available: actions.isPluginEnabled?.(plugin.feature) !== false };
      }
      // 其余页面（今天、备忘录、收藏、计划、回收站……）都是普通标签：名称和图标取标题栏里登记的那一项，和顶部显示一致。
      // 文件预览只是临时看一下拖进来的文件，不留标签（点回去只剩空页面）。
      if (id === 'filePreview' || !/^[A-Za-z]+$/.test(name) || !config.$(`#${name}View`)) return null;
      const entry = config.$(`.workspace-titlebar [data-workspace-page="${name}"]`);
      if (!entry) return null;
      const icon = entry.querySelector('use')?.getAttribute('href')?.replace(/^#icon-/, '') || 'file-text';
      return { id, view: name, label: entry.textContent.trim(), icon, available: true };
    }

    function rememberPageTab(name) {
      const info = pageTabInfo(name); if (!info) return;
      // 打开笔记（包括从搜索、复习里打开）也会切到 librariesView：不顺带生成「知识库」标签。
      if (info.id === 'libraries' && state.editor.editingMarkdownDocumentId) return;
      getWorkspaceTabOrder();
      const tab = state.shell.pageTabs.find(tab => tab.id === info.id);
      if (tab) tab.view = info.view;
      else state.shell.pageTabs.push({ id: info.id, view: info.view });
    }

    function restorePageTabs(saved) {
      const tabs = [], seen = new Set();
      for (const entry of Array.isArray(saved) ? saved.slice(0, 100) : []) {
        const info = pageTabInfo(entry?.view);
        if (!info || info.id !== entry.id || seen.has(info.id)) continue;
        seen.add(info.id); tabs.push({ id: info.id, view: info.view });
      }
      state.shell.pageTabs = tabs;
      ensurePinnedTab();
    }

    // 首页是固定标签：始终在最左边，不能关闭，也不能拖走；关掉其他标签后总有地方可回。
    const PINNED = 'start', PINNED_KEY = `page:${PINNED}`;
    function ensurePinnedTab() {
      if (state.shell.pageTabs.some(tab => tab.id === PINNED) || !pageTabInfo(PINNED)) return;
      state.shell.pageTabs.unshift({ id: PINNED, view: PINNED });
    }
    const pinFirst = order => order.includes(PINNED_KEY) ? [PINNED_KEY, ...order.filter(key => key !== PINNED_KEY)] : order;

    function getWorkspaceTabOrder() {
      ensurePinnedTab();
      const keys = [...state.shell.pageTabs.map(tab => `page:${tab.id}`), ...env.openNoteTabs.map(tab => `note:${tab.id}`)];
      const valid = new Set(keys), seen = new Set();
      state.shell.workspaceTabOrder = [...state.shell.workspaceTabOrder, ...keys].filter(key => {
        if (!valid.has(key) || seen.has(key)) return false;
        seen.add(key); return true;
      });
      state.shell.workspaceTabOrder = pinFirst(state.shell.workspaceTabOrder);
      return [...state.shell.workspaceTabOrder];
    }

    function syncTabModelOrder() {
      const positions = new Map(getWorkspaceTabOrder().map((key, index) => [key, index]));
      env.openNoteTabs.sort((a, b) => positions.get(`note:${a.id}`) - positions.get(`note:${b.id}`));
      state.shell.pageTabs.sort((a, b) => positions.get(`page:${a.id}`) - positions.get(`page:${b.id}`));
    }

    function restoreWorkspaceTabOrder(saved) {
      state.shell.workspaceTabOrder = Array.isArray(saved) ? saved.filter(key => typeof key === 'string') : [];
      syncTabModelOrder();
    }

    function orderWorkspaceTabs(items) {
      const positions = new Map(getWorkspaceTabOrder().map((key, index) => [key, index]));
      return [...items].sort((a, b) => positions.get(a.key) - positions.get(b.key));
    }

    const tabActionPending = () => Boolean(state.shell.pageTabPending || env.noteTabActionPending || env.noteTabBatchPending || state.persistence.dataSavePending);

    function reorderWorkspaceTabs(sourceKey, targetKey, after = false) {
      if (tabActionPending() || sourceKey === targetKey || sourceKey === PINNED_KEY) return false;
      let order = getWorkspaceTabOrder(); const from = order.indexOf(sourceKey);
      if (from < 0 || !order.includes(targetKey)) return false;
      order.splice(from, 1); order.splice(order.indexOf(targetKey) + (after ? 1 : 0), 0, sourceKey);
      order = pinFirst(order);
      if (order.every((key, index) => key === state.shell.workspaceTabOrder[index])) return false;
      state.shell.workspaceTabOrder = order; syncTabModelOrder();
      renderPageTabs(); actions.rememberOpenNotes?.();
      return true;
    }

    function moveWorkspaceTab(key, direction) {
      const order = getWorkspaceTabOrder(), index = order.indexOf(key), target = index + direction;
      return index >= 0 && target >= 0 && target < order.length && reorderWorkspaceTabs(key, order[target], direction > 0);
    }

    function tabMarkup(tab, active) {
      const info = pageTabInfo(tab.view); if (!info) return '';
      const label = info.label;
      const title = info.available ? label : `${label}（已停用，点击管理插件）`;
      const disabled = tabActionPending() ? ' disabled' : '';
      const pinned = tab.id === PINNED;
      const close = pinned ? '' : `<button type="button" class="workspace-page-tab-close" data-close-page-tab="${escape(tab.id)}" aria-label="关闭标签：${escape(label)}" title="关闭标签"${disabled}><svg aria-hidden="true"><use href="#icon-x"></use></svg></button>`;
      return `<div class="workspace-page-tab${active === tab.id ? ' is-active' : ''}${info.available ? '' : ' is-unavailable'}${pinned ? ' is-pinned' : ''}" draggable="${!pinned}" data-workspace-tab-key="page:${escape(tab.id)}"${pinned ? '' : ' title="拖动排序；Alt + Shift + 左右方向键调整位置"'}><button type="button" class="workspace-page-tab-select" data-open-page-tab="${escape(tab.id)}" role="tab" aria-selected="${active === tab.id}" aria-controls="${escape(tab.view)}View" title="${escape(title)}"${disabled}><svg aria-hidden="true"><use href="#icon-${escape(info.icon)}"></use></svg><span class="workspace-page-tab-label">${escape(label)}</span>${info.available ? '' : '<small class="workspace-page-tab-state">已停用</small>'}</button>${close}</div>`;
    }

    function workspacePageTabItems() {
      const active = activePageTabId();
      return state.shell.pageTabs.map(tab => ({ key: `page:${tab.id}`, markup: tabMarkup(tab, active) })).filter(item => item.markup);
    }

    function syncPageTabChrome() {
      const top = config.$('#workspacePageTabs'), shell = config.$('.shell');
      if (!shell || config.isNoteWindow) return;
      const current = activePageTabId();
      // 从笔记编辑器退回目录页（如关闭最后一篇笔记或删掉当前笔记）时，确保当前页面已登记为正式标签，避免回退成无关闭按钮的 .workspace-titlebar 并排在「首页」前面。
      if (current && !state.shell.pageTabs.some(tab => tab.id === current)) rememberPageTab(currentView());
      const active = state.shell.pageTabs.some(tab => tab.id === current) ? current : null;
      // 值没变就不写：.shell 上的属性一改，整棵界面都要重算样式（笔记里每次回车都会走到这里）。
      if (active) { if (shell.dataset.pageTabActive !== active) shell.dataset.pageTabActive = active; } else if ('pageTabActive' in shell.dataset) delete shell.dataset.pageTabActive;
      const hasTabs = String(state.shell.pageTabs.length > 0);
      if (shell.dataset.pageTabs !== hasTabs) shell.dataset.pageTabs = hasTabs;
      if (top) { top.hidden = true; if (top.childElementCount) top.replaceChildren(); }
      config.$('#noteTabsBar .note-page-tabs')?.remove();
      bindPageTabs();
    }

    function renderPageTabs() {
      syncPageTabChrome();
      env.application?.views.tabs?.renderNoteTabs();
    }

    function refreshTabs() {
      renderPageTabs(); actions.rememberOpenNotes?.();
    }

    async function runPageTabAction(run) {
      if (state.shell.pageTabPending || env.noteTabActionPending || env.noteTabBatchPending || state.persistence.dataSavePending) return false;
      state.shell.pageTabPending = true; refreshTabs();
      try { return await run(); }
      catch (error) { actions.showToast(error.message || '标签切换失败，请再试一次', true); return false; }
      finally { state.shell.pageTabPending = false; refreshTabs(); }
    }

    async function leaveCurrentPage() {
      if (!await env.application.editor.session.leaveActiveNoteEditor()) return false;
      if (currentView() === 'freeReview') await actions.finishActiveFreeReview?.();
      return true;
    }

    function openPageTab(id) {
      return runPageTabAction(async () => {
        const tab = state.shell.pageTabs.find(tab => tab.id === id), info = tab && pageTabInfo(tab.view);
        if (!info || !await leaveCurrentPage()) return false;
        if (info.available) actions.showView(tab.view);
        else {
          actions.showView('plugins'); actions.renderPlugins?.({ tab: 'mine' });
          actions.showToast(`「${info.label}」已停用，可在插件管理中启用`);
        }
        return true;
      });
    }

    function closePageTab(id) {
      if (id === PINNED && pageTabInfo(PINNED)) return Promise.resolve(false);
      return runPageTabAction(async () => {
        const tabs = state.shell.pageTabs, index = tabs.findIndex(tab => tab.id === id);
        if (index < 0) return false;
        if (activePageTabId() === id) {
          if (!await leaveCurrentPage()) return false;
          const order = getWorkspaceTabOrder(), position = order.indexOf(`page:${id}`);
          const candidates = [...order.slice(position + 1), ...order.slice(0, position).reverse()];
          const next = candidates.find(key => key.startsWith('page:')
            ? pageTabInfo(tabs.find(tab => `page:${tab.id}` === key)?.view)?.available
            : env.openNoteTabs.some(tab => `note:${tab.id}` === key && (tab.draftDocument || actions.documentById(tab.id))));
          if (next?.startsWith('page:')) actions.showView(tabs.find(tab => `page:${tab.id}` === next).view);
          else if (next) { if (!await env.activateNoteTab(next.slice(5))) return false; }
          else actions.showView('start');
        }
        state.shell.pageTabs = tabs.filter(tab => tab.id !== id);
        return true;
      });
    }

    // Right-click actions on the mixed tab strip: page and note tabs close together, matching note tab behavior.
    async function closeWorkspaceTabGroup(action, key) {
      if (tabActionPending() || !['current', 'others', 'all', 'left', 'right'].includes(action) || !getWorkspaceTabOrder().includes(key)) return false;
      const split = key.indexOf(':'), kind = key.slice(0, split), id = key.slice(split + 1);
      if (action === 'left' || action === 'right') return closeWorkspaceTabSide(action, key, kind, id);
      if (action === 'current') {
        if (kind === 'page') return closePageTab(id);
        await env.closeNoteTabGroup('current', id);
        return !env.openNoteTabs.some(tab => tab.id === id);
      }
      const keepNote = action === 'others' && kind === 'note' ? id : null;
      const keepPage = action === 'others' && kind === 'page' ? id : null;
      if (env.openNoteTabs.some(tab => tab.id !== keepNote)) {
        await env.closeNoteTabGroup(keepNote ? 'others' : 'all', keepNote || env.openNoteTabs[0].id);
        // An unsaved-note prompt was cancelled: keep the page tabs as they are.
        if (env.openNoteTabs.some(tab => tab.id !== keepNote)) return false;
      }
      const current = activePageTabId();
      state.shell.pageTabs = state.shell.pageTabs.filter(tab => tab.id === keepPage || tab.id === current || tab.id === PINNED);
      if (current && current !== keepPage && current !== PINNED && state.shell.pageTabs.some(tab => tab.id === current) && !await closePageTab(current)) { refreshTabs(); return false; }
      if (keepPage && activePageTabId() !== keepPage) await openPageTab(keepPage);
      else if (keepNote && (currentView() !== 'libraries' || state.editor.editingMarkdownDocumentId !== keepNote)) await env.activateNoteTab(keepNote);
      refreshTabs();
      return true;
    }

    // 关闭左侧 / 右侧：按标签栏的实际顺序，笔记和页面标签一起算。正在看的标签被关掉时切到右键点的那个。
    async function closeWorkspaceTabSide(action, key, kind, id) {
      const order = getWorkspaceTabOrder(), at = order.indexOf(key);
      const victims = (action === 'left' ? order.slice(0, at) : order.slice(at + 1)).filter(item => item !== PINNED_KEY);
      if (!victims.length) return false;
      const noteIds = victims.filter(item => item.startsWith('note:')).map(item => item.slice(5));
      const pageIds = victims.filter(item => item.startsWith('page:') && item !== PINNED_KEY).map(item => item.slice(5));
      const view = currentView(), editing = state.editor.editingMarkdownDocumentId;
      const activeKey = view === 'libraries' && editing ? `note:${editing}` : activePageTabId() ? `page:${activePageTabId()}` : null;
      if (noteIds.length) {
        await env.closeNoteTabGroup(action, noteIds[0], noteIds);
        // 有未保存笔记的提示被取消了：剩下的不再关。
        if (env.openNoteTabs.some(tab => noteIds.includes(tab.id))) { refreshTabs(); return false; }
      }
      const current = activePageTabId();
      state.shell.pageTabs = state.shell.pageTabs.filter(tab => !pageIds.includes(tab.id) || tab.id === current);
      if (current && pageIds.includes(current) && !await closePageTab(current)) { refreshTabs(); return false; }
      if (activeKey && victims.includes(activeKey)) {
        if (kind === 'page') await openPageTab(id);
        else await env.activateNoteTab(id);
      }
      refreshTabs();
      return true;
    }

    function bindPageTabs() {
      if (bound) return; bound = true;
      env.document.addEventListener('click', event => {
        const button = event.target.closest('[data-open-page-tab], [data-close-page-tab]');
        if (!button || button.disabled) return;
        event.preventDefault();
        if (button.dataset.closePageTab) void closePageTab(button.dataset.closePageTab);
        else void openPageTab(button.dataset.openPageTab);
      });
      env.document.addEventListener('keydown', event => {
        const tab = event.target.closest?.('[data-open-page-tab], [data-open-tab]');
        if (!tab || !event.altKey || !event.shiftKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        event.preventDefault(); event.stopPropagation();
        const key = tab.parentElement.dataset.workspaceTabKey, host = tab.closest('#noteTabsBar, #workspaceOpenTabs');
        if (moveWorkspaceTab(key, event.key === 'ArrowLeft' ? -1 : 1)) {
          Array.from(host.querySelectorAll('[data-workspace-tab-key]')).find(row => row.dataset.workspaceTabKey === key)?.querySelector('[role="tab"], [data-open-tab]')?.focus();
        }
      });
      bindWorkspaceTabDrag();
    }

    function bindWorkspaceTabDrag() {
      let draggedKey = null;
      const row = event => {
        const tab = event.target.closest?.('[data-workspace-tab-key]');
        return tab?.parentElement.matches('.note-tab-list, .workspace-open-tabs-list') ? tab : null;
      };
      const clearTargets = () => env.document.querySelectorAll('.is-workspace-tab-drop-target').forEach(tab => tab.classList.remove('is-workspace-tab-drop-target', 'is-workspace-tab-drop-after'));
      const clear = () => { draggedKey = null; clearTargets(); };
      const after = (event, tab) => { const bounds = tab.getBoundingClientRect(); return event.clientX >= bounds.left + bounds.width / 2; };
      env.document.addEventListener('dragstart', event => {
        const tab = row(event); if (!tab) return;
        if (tabActionPending() || event.target.closest('[data-close-page-tab], [data-close-note-tab], [data-close-open-tab]')) { event.preventDefault(); return; }
        draggedKey = tab.dataset.workspaceTabKey;
        event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('application/x-memokeep-workspace-tab', draggedKey);
      });
      env.document.addEventListener('dragover', event => {
        const tab = row(event); if (!draggedKey || !tab || tabActionPending()) return;
        event.preventDefault(); event.dataTransfer.dropEffect = 'move';
        clearTargets(); tab.classList.add('is-workspace-tab-drop-target'); tab.classList.toggle('is-workspace-tab-drop-after', after(event, tab));
        const list = tab.parentElement, bounds = list.getBoundingClientRect();
        if (event.clientX < bounds.left + 28) list.scrollLeft -= 24;
        else if (event.clientX > bounds.right - 28) list.scrollLeft += 24;
      });
      env.document.addEventListener('drop', event => {
        const tab = row(event); if (!draggedKey || !tab) return;
        event.preventDefault(); reorderWorkspaceTabs(draggedKey, tab.dataset.workspaceTabKey, after(event, tab)); clear();
      });
      env.document.addEventListener('dragend', clear);
    }
    return { pageTabInfo, rememberPageTab, restorePageTabs, renderPageTabs, syncPageTabChrome, workspacePageTabItems,
      getWorkspaceTabOrder, restoreWorkspaceTabOrder, orderWorkspaceTabs, reorderWorkspaceTabs, moveWorkspaceTab, openPageTab, closePageTab,
      closeWorkspaceTabGroup, workspaceTabActionPending: tabActionPending };
  }
  Object.assign(root.MemoKeepShell ||= {}, { createPageTabFeatures });
})(globalThis);
