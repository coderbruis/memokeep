// 侧栏左边的图标栏：笔记 / 记忆两个分区，下面是插件区（内置的提醒 + 已启用的插件）。
// 原型 design/prototype/sidebar-nav-c-20261208.html（方案 C）。
// 图标栏只负责切换右边面板显示哪一组；打开页面仍交给面板里原来的按钮，事件和状态不另写一套。
(function workspaceRail() {
  const PANE_KEY = 'memokeep-sidebar-pane';
  // 插件多了以后图标栏只放固定的几个，其余收进「全部」面板（design/prototype/plugin-overflow-20261208.html 方案 A）。
  const PINNED_KEY = 'memokeep-rail-pinned';
  const DEFAULT_PINNED = 4;
  const PANES = { notes: '笔记', memory: '记忆', plugins: '插件', settings: '设置' };
  const VIEW_PANES = { start: 'notes', libraries: 'notes', favorites: 'notes', home: 'memory', cards: 'memory', plans: 'memory', learning: 'memory', memos: 'plugins', canvas: 'plugins', settings: 'settings' };

  function init() {
    if (document.documentElement.classList.contains('note-window')) return;
    const shell = document.querySelector('.shell'), header = shell?.querySelector(':scope > header'), rail = header?.querySelector('#workspaceRail');
    if (!rail) return;
    const title = document.querySelector('#workspacePaneTitle'), actions = document.querySelector('#workspacePaneActions');
    const pluginList = rail.querySelector('#workspaceRailPlugins'), more = rail.querySelector('#workspaceRailMore');
    const launcher = document.querySelector('#workspaceRailLauncher');
    const pomodoroItem = pluginList.querySelector('[data-rail-pomodoro]');
    const pomodoroPanel = document.querySelector('#pomodoroPanel'), pomodoroPill = document.querySelector('#pomodoroPill');
    const collapseButton = document.querySelector('#sidebarCollapseBtn');
    const collapsed = () => shell.classList.contains('sidebar-collapsed');
    // 用户自己收起了侧栏。
    const userCollapsed = () => typeof applicationShell !== 'undefined' ? Boolean(applicationShell.state.shell.sidebarCollapsed) : collapsed();
    function syncPaneActions(targetPane) {
      actions?.querySelectorAll('[data-pane-actions]').forEach(node => { node.hidden = node.dataset.paneActions !== targetPane; });
      const manage = actions?.querySelector('#workspacePaneManage');
      if (manage) manage.hidden = targetPane !== 'plugins' || header.querySelector('#sidebarPluginGroup')?.hidden !== false;
    }
    // 方案 3（恒定二级面板）：不再对无子菜单插件自动收起为 rail-only，保持侧栏宽度始终稳定不跳动。
    if (shell.classList.contains('rail-only')) {
      shell.classList.remove('rail-only');
      if (typeof applicationShell !== 'undefined') applicationShell.actions.applySidebarCollapsedState();
      else shell.classList.remove('sidebar-collapsed');
    }

    // 面板第一行：定位当前笔记、展开全部目录（design/prototype/sidebar-head-20261208.html 方案 A）。
    // 按钮就是原来「笔记」标题右边那一组，挪到这一行，事件和状态不变；新建按钮隐藏，新建走首页和知识库里的入口。
    const noteActions = header.querySelector('#sidebarNotesHeading .sidebar-action-bar');
    if (noteActions && actions) { noteActions.dataset.paneActions = 'notes'; actions.prepend(noteActions); }

    let pane = 'notes';
    try {
      const saved = localStorage.getItem(PANE_KEY);
      if (saved && saved !== 'settings' && PANES[saved]) pane = saved;
    } catch {}

    const pluginButtons = () => [...header.querySelectorAll('#sidebarPluginItems .nav[data-view]')];
    const isPluginView = view => pluginButtons().some(button => button.dataset.view === view);
    const pluginsOff = () => (document.documentElement.dataset.pluginsOff || '').split(/\s+/).filter(Boolean);
    const isCardNotebookView = () => (shell.dataset.libraries || '').split(/\s+/).includes('editing-card-note');
    const resolvedView = view => {
      if (view === 'libraries' && isCardNotebookView()) return 'cards';
      const mapped = typeof applicationShell !== 'undefined' ? applicationShell.actions?.editionNavigationSection?.(view) : null;
      return mapped || view;
    };
    const paneForViews = (views = currentViews()) => views.map(raw => {
      const view = resolvedView(raw);
      return isPluginView(view) ? 'plugins' : (VIEW_PANES[view] || '');
    }).find(Boolean) || '';
    const isUtilityView = (views = currentViews()) => views.length > 0 && !paneForViews(views);
    const lastPaneView = { notes: 'start', memory: 'home' };
    let lastNoteTabId = null;
    function rememberActiveTarget(views = currentViews()) {
      for (const raw of views) {
        const view = resolvedView(raw);
        if (isPluginView(view)) return;
        const owner = VIEW_PANES[view];
        if (owner === 'notes') {
          lastPaneView.notes = view;
          const activeDocId = typeof applicationShell !== 'undefined' ? applicationShell.state?.editor?.editingMarkdownDocumentId : null;
          if (view === 'libraries' && activeDocId) lastNoteTabId = String(activeDocId);
          else if (view !== 'libraries') lastNoteTabId = null;
          return;
        }
        if (owner === 'memory') {
          lastPaneView.memory = view;
          return;
        }
      }
    }
    function openPaneView(targetPane) {
      if (targetPane === 'notes') {
        if (lastNoteTabId) {
          const tabButton = [...document.querySelectorAll('#workspaceOpenTabs [data-open-tab], #noteTabsBar .note-tab-select[data-note-tab]')].find(btn => (btn.dataset.openTab || btn.dataset.noteTab) === lastNoteTabId);
          if (tabButton) { tabButton.click(); return; }
        }
        const preferred = lastPaneView.notes === 'libraries' ? 'start' : lastPaneView.notes;
        (header.querySelector(`nav .nav[data-view="${preferred}"]`) || header.querySelector('nav .nav[data-view="start"]'))?.click();
        return;
      }
      if (targetPane === 'memory') {
        (header.querySelector(`nav .nav[data-view="${lastPaneView.memory}"]`) || header.querySelector('nav .nav[data-view="home"]'))?.click();
      }
    }

    function setPane(next, { save = true } = {}) {
      if (!PANES[next]) return;
      pane = next;
      header.dataset.pane = next;
      syncSubmenu();
      syncPaneActions(next);
      syncActive();
      if (save && next !== 'settings') { try { localStorage.setItem(PANE_KEY, next); } catch {} }
    }

    // 桌面端将设置分类导航镜像到二级侧栏，避免设置页出现双侧栏。
    const settingsSubmenu = header.querySelector('#sidebarSettingsSubmenu');
    const settingsNav = document.querySelector('#settingsView .settings-navigation');
    function syncSettingsSubmenu() {
      if (!settingsSubmenu || !settingsNav) return;
      const sources = [...settingsNav.querySelectorAll('button[data-settings-panel]')];
      settingsSubmenu.replaceChildren(...sources.map(src => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'settings-rail-sub-item';
        const active = src.getAttribute('aria-pressed') === 'true';
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
        btn.hidden = src.hidden;
        btn.dataset.settingsPanel = src.dataset.settingsPanel;
        const label = src.querySelector(':scope > span:first-child')?.textContent.trim() || src.textContent.trim();
        const labelSpan = document.createElement('span');
        labelSpan.textContent = label;
        btn.append(labelSpan);
        const proBadge = src.querySelector('.ds-pro');
        if (proBadge) {
          const badge = document.createElement('span');
          badge.className = 'settings-rail-pro';
          badge.textContent = proBadge.textContent.trim();
          btn.append(badge);
        }
        btn.onclick = () => src.click();
        return btn;
      }));
    }
    if (settingsNav && settingsSubmenu) {
      syncSettingsSubmenu();
      new MutationObserver(syncSettingsSubmenu).observe(settingsNav, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-pressed', 'hidden', 'class']
      });
    }

    // 插件（含内置「提醒」）可在 nav 或 #sidebarPluginItems 中声明子菜单（data-nav-submenu="页面名"）。
    // 打开这样的页面时，恒定二级面板显示它的子菜单；没有子菜单的插件保持恒定二级面板展示插件列表。
    const submenuOf = view => [...header.querySelectorAll('[data-nav-submenu]')].find(node => node.dataset.navSubmenu === view && node.childElementCount);
    function syncSubmenu() {
      const view = pane === 'plugins' ? currentViews().map(resolvedView).find(submenuOf) : '';
      let insidePluginGroup = false;
      header.querySelectorAll('[data-nav-submenu]').forEach(node => {
        const active = Boolean(view) && node.dataset.navSubmenu === view;
        node.classList.toggle('is-current-submenu', active);
        if (active && node.closest('#sidebarPluginGroup')) insidePluginGroup = true;
      });
      header.querySelector('#sidebarPluginGroup')?.classList.toggle('has-current-submenu', insidePluginGroup);
      header.toggleAttribute('data-plugin-submenu', Boolean(view));
      if (title) {
        const navBtn = view ? header.querySelector(`nav .nav[data-view="${view}"]`) : null;
        const text = (navBtn?.querySelector('.nav-label')?.textContent.trim()) || PANES[pane];
        if (title.textContent !== text) title.textContent = text;
      }
    }

    function currentViews() { return (shell.dataset.view || '').split(/\s+/).filter(Boolean); }

    function syncActive() {
      const views = currentViews();
      const effectiveViews = views.map(resolvedView);
      const pomodoroOpen = Boolean(pomodoroPanel?.matches(':popover-open'));
      const launcherOpen = Boolean(launcher?.matches(':popover-open'));
      const popoverOpen = pomodoroOpen || launcherOpen;
      pomodoroItem?.classList.toggle('is-active', pomodoroOpen);
      more?.classList.toggle('is-active', launcherOpen && !pomodoroOpen);

      let onRailLink = false;
      rail.querySelectorAll('.workspace-rail-item[data-view-link]').forEach(button => {
        const on = !popoverOpen && views.includes(button.dataset.viewLink);
        if (on) onRailLink = true;
        button.classList.toggle('is-active', on);
        if (on) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
      });
      let onPluginView = paneForViews(views) === 'plugins';
      rail.querySelectorAll('[data-rail-view]:not([data-rail-pomodoro])').forEach(button => {
        const on = !popoverOpen && (views.includes(button.dataset.railView) || effectiveViews.includes(button.dataset.railView));
        if (on) onPluginView = true;
        button.classList.toggle('is-active', on);
        if (on) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
      });
      const onUtilityView = isUtilityView(views);
      // 方案 A：单一焦点。当前主画布在插件、设置/回收站/插件管理/文件预览页，或番茄钟/全部弹层打开时，笔记 / 记忆不同时高亮。
      rail.querySelectorAll('[data-rail-pane]').forEach(button => {
        const on = !popoverOpen && button.dataset.railPane === pane && !onRailLink && !onPluginView && !onUtilityView;
        button.classList.toggle('is-active', on && !collapsed());
        button.classList.toggle('is-current', on);
        button.setAttribute('aria-pressed', String(on && !collapsed()));
      });
    }

    // 已启用的插件各占一个图标，图标和名字取自面板里插件自己的按钮；停用的插件不显示。
    function syncPlugins() {
      const off = pluginsOff();
      const sources = pluginButtons();
      const wanted = new Set(sources.map(button => button.dataset.view));
      pluginList.querySelectorAll('[data-rail-plugin]').forEach(node => { if (!wanted.has(node.dataset.railView)) node.remove(); });
      for (const source of sources) {
        let item = pluginList.querySelector(`[data-rail-plugin][data-rail-view="${source.dataset.view}"]`);
        if (!item) {
          item = document.createElement('button');
          item.type = 'button';
          item.className = 'workspace-rail-item';
          item.dataset.railPlugin = source.dataset.plugin || '';
          item.dataset.railView = source.dataset.view;
          const icon = source.querySelector('svg')?.cloneNode(true);
          if (icon) { icon.removeAttribute('class'); item.append(icon); }
          const label = document.createElement('span');
          label.textContent = source.querySelector('.nav-label')?.textContent.trim() || source.dataset.view;
          item.append(label);
          item.title = `${label.textContent} · 插件`;
          pluginList.append(item);
        }
        item.hidden = off.includes(source.dataset.plugin);
      }
      if (more) more.hidden = !sources.length;
      const viewPane = paneForViews();
      setPane(viewPane || pane, { save: false });
      layoutPinned();
    }

    // ---- 固定到图标栏的插件 ----
    const launcherGrid = launcher?.querySelector('#workspaceRailLauncherGrid');
    const launcherSearch = launcher?.querySelector('#workspaceRailLauncherSearch');
    const launcherCount = launcher?.querySelector('#workspaceRailLauncherCount');
    const dot = more?.querySelector('.workspace-rail-dot');
    const railItems = () => [...pluginList.querySelectorAll('[data-rail-view]')];
    const enabledItems = () => railItems().filter(item => !item.dataset.railPlugin || !pluginsOff().includes(item.dataset.railPlugin));

    function pinnedViews() {
      try {
        const saved = JSON.parse(localStorage.getItem(PINNED_KEY) || 'null');
        // 番茄钟后来才挪进插件区：已经自己调过固定项的，补一次放在「提醒」后面。
        if (Array.isArray(saved) && !saved.includes('pomodoro') && !localStorage.getItem(`${PINNED_KEY}-pomodoro`)) {
          localStorage.setItem(`${PINNED_KEY}-pomodoro`, '1');
          const at = saved.indexOf('memos');
          saved.splice(at < 0 ? 0 : at + 1, 0, 'pomodoro');
          savePinned(saved);
        }
        // 画布是后来加的内置项：已经自己调过固定项的，补一次放在「番茄钟」后面。
        if (Array.isArray(saved) && !saved.includes('canvas') && !localStorage.getItem(`${PINNED_KEY}-canvas`)) {
          localStorage.setItem(`${PINNED_KEY}-canvas`, '1');
          const at = saved.indexOf('pomodoro');
          saved.splice(at < 0 ? saved.length : at + 1, 0, 'canvas');
          savePinned(saved);
        }
        if (Array.isArray(saved)) return saved;
      } catch {}
      return enabledItems().slice(0, DEFAULT_PINNED).map(item => item.dataset.railView);
    }
    function savePinned(views) { try { localStorage.setItem(PINNED_KEY, JSON.stringify(views)); } catch {} }
    function togglePinned(view) {
      const current = pinnedViews().filter(id => enabledItems().some(item => item.dataset.railView === id));
      savePinned(current.includes(view) ? current.filter(id => id !== view) : [...current, view]);
      layoutPinned();
      renderLauncher();
    }

    const badgeText = item => {
      const badge = item.querySelector('.workspace-rail-badge');
      return badge && !badge.hidden ? badge.textContent.trim() : '';
    };

    // 只显示固定的；窗口太矮放不下时，从后往前收进「全部」。正在看的插件即使没固定也临时显示，方便知道自己在哪。
    // 合并到下一帧执行，避免在切换标签的 MutationObserver 里读 scrollHeight/clientHeight 触发同步强制回流。
    let layoutRaf = 0;
    function scheduleLayoutPinned() {
      if (layoutRaf) return;
      layoutRaf = requestAnimationFrame(() => {
        layoutRaf = 0;
        layoutPinned();
      });
    }
    function layoutPinned() {
      if (!more) return;
      const pinned = new Set(pinnedViews()), views = currentViews();
      const enabled = enabledItems();
      for (const item of railItems()) {
        const show = enabled.includes(item) && (pinned.has(item.dataset.railView) || views.includes(item.dataset.railView));
        item.hidden = !show;
        item.classList.toggle('is-temporary', show && !pinned.has(item.dataset.railView));
      }
      const visible = () => railItems().filter(item => !item.hidden);
      let shown = visible();
      while (shown.length && pluginList.scrollHeight > pluginList.clientHeight + 1) {
        const last = [...shown].reverse().find(item => !views.includes(item.dataset.railView)) || shown[shown.length - 1];
        last.hidden = true;
        shown = visible();
      }
      const hidden = enabled.filter(item => item.hidden);
      more.hidden = !pluginButtons().length && !hidden.length;
      if (dot) dot.hidden = !hidden.some(badgeText);
      more.title = hidden.length ? `全部插件（另有 ${hidden.length} 个没显示）` : '全部插件';
    }

    function renderLauncher() {
      if (!launcherGrid) return;
      const query = (launcherSearch?.value || '').trim().toLowerCase();
      const pinned = new Set(pinnedViews());
      const items = enabledItems().filter(item => !query || `${item.dataset.railName || ''} ${item.textContent}`.toLowerCase().includes(query));
      launcherGrid.replaceChildren(...items.map(item => {
        const view = item.dataset.railView, name = item.dataset.railName || item.querySelector('span')?.textContent.trim() || view;
        const tile = document.createElement('div');
        tile.className = 'workspace-rail-tile';
        tile.dataset.launchView = view;
        tile.classList.toggle('is-pinned', pinned.has(view));
        const open = document.createElement('button');
        open.type = 'button'; open.className = 'workspace-rail-tile-open'; open.dataset.launchOpen = view;
        const icon = document.createElement('span'); icon.className = 'workspace-rail-tile-icon';
        const svg = item.querySelector('svg')?.cloneNode(true); if (svg) icon.append(svg);
        const label = document.createElement('span'); label.className = 'workspace-rail-tile-name'; label.textContent = name;
        open.append(icon, label);
        const count = badgeText(item);
        if (count) { const badge = document.createElement('em'); badge.className = 'workspace-rail-badge'; badge.textContent = count; open.append(badge); }
        const pin = document.createElement('button');
        pin.type = 'button'; pin.className = 'workspace-rail-tile-pin'; pin.dataset.launchPin = view;
        pin.title = pinned.has(view) ? `从图标栏取消固定「${name}」` : `把「${name}」固定到图标栏`;
        pin.setAttribute('aria-label', pin.title); pin.setAttribute('aria-pressed', String(pinned.has(view)));
        // 方案 B（design/prototype/plugin-pin-20261209.html）：图标右下角的小圆点，已固定是实心勾，没固定的移上去露出 ＋。
        pin.innerHTML = pinned.has(view) ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>' : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M12 5v14"/></svg>';
        tile.append(open, pin);
        return tile;
      }));
      if (!items.length) { const empty = document.createElement('p'); empty.className = 'workspace-rail-launcher-empty'; empty.textContent = '没有找到插件'; launcherGrid.append(empty); }
      if (launcherCount) launcherCount.textContent = `已固定 ${enabledItems().filter(item => pinned.has(item.dataset.railView)).length} 个`;
    }

    function placeLauncher() {
      const box = more.getBoundingClientRect(), rect = rail.getBoundingClientRect();
      launcher.style.left = `${Math.round(rect.right + 6)}px`;
      const height = launcher.offsetHeight;
      launcher.style.top = `${Math.round(Math.max(8, Math.min(box.bottom - height, innerHeight - height - 8)))}px`;
    }

    if (launcher && more) {
      more.addEventListener('click', event => {
        event.stopPropagation();
        if (launcher.matches(':popover-open')) { launcher.hidePopover(); return; }
        if (launcherSearch) launcherSearch.value = '';
        renderLauncher();
        launcher.showPopover();
        placeLauncher();
        launcherSearch?.focus({ preventScroll: true });
      });
      launcher.addEventListener('toggle', event => { more.setAttribute('aria-expanded', String(event.newState === 'open')); syncActive(); });
      launcherSearch?.addEventListener('input', () => { renderLauncher(); placeLauncher(); });
      launcherSearch?.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing) return;
        const first = launcherGrid.querySelector('[data-launch-open]');
        if (first) { event.preventDefault(); first.click(); }
      });
      launcher.addEventListener('click', event => {
        const pin = event.target.closest('[data-launch-pin]');
        if (pin) { togglePinned(pin.dataset.launchPin); return; }
        const open = event.target.closest('[data-launch-open]');
        if (open && open.dataset.launchOpen === 'pomodoro') { launcher.hidePopover(); togglePomodoro(more); return; }
        if (open) {
          launcher.hidePopover();
          header.querySelector(`nav .nav[data-view="${open.dataset.launchOpen}"]`)?.click();
          return;
        }
        if (event.target.closest('[data-plugin-manager]')) launcher.hidePopover();
      });
      new ResizeObserver(() => layoutPinned()).observe(rail);
    }

    function mirrorBadges() {
      rail.querySelectorAll('[data-rail-badge-of]').forEach(badge => {
        const source = document.getElementById(badge.dataset.railBadgeOf);
        const text = source?.textContent.trim() || '';
        badge.textContent = text;
        badge.hidden = !source || source.classList.contains('hidden') || source.hidden || !text || text === '0';
      });
      layoutPinned?.();
    }

    function toggleCollapsed() { collapseButton?.click(); }

    // 番茄钟放在插件区，和「提醒」一样是内置的：点开还是原来那个番茄钟面板，计时中图标下面显示剩余时间。
    function togglePomodoro() {
      if (!pomodoroPanel) return;
      if (pomodoroPanel.matches(':popover-open')) pomodoroPanel.hidePopover(); else pomodoroPanel.showPopover();
    }
    function mirrorPomodoro() {
      if (!pomodoroItem || !pomodoroPill) return;
      const running = pomodoroPill.classList.contains('active');
      const label = pomodoroItem.querySelector('span');
      const clock = pomodoroPill.querySelector('b')?.textContent.trim();
      const text = running && clock ? clock : '番茄钟';
      if (label.textContent !== text) label.textContent = text;
      pomodoroItem.classList.toggle('is-running', running);
      pomodoroItem.classList.toggle('is-break', pomodoroPill.classList.contains('break'));
      pomodoroItem.title = pomodoroPill.title || '番茄钟';
    }
    if (pomodoroPill) new MutationObserver(mirrorPomodoro).observe(pomodoroPill, { attributes: true, attributeFilter: ['class', 'title'], childList: true, subtree: true, characterData: true });
    pomodoroPanel?.addEventListener('toggle', event => {
      const open = event.newState === 'open';
      pomodoroItem?.setAttribute('aria-expanded', String(open));
      syncActive();
    });

    rail.addEventListener('click', event => {
      const paneButton = event.target.closest('[data-rail-pane]');
      if (paneButton) {
        const next = paneButton.dataset.railPane;
        const onRailLink = Boolean(rail.querySelector('.workspace-rail-item[data-view-link].is-active'));
        const onPluginView = paneForViews() === 'plugins';
        const onUtilityView = isUtilityView();
        // 当前在插件、设置、回收站、插件管理或文件预览等页面时，点「笔记 / 记忆」直接切回对应分区主视图，保持单一焦点且侧栏宽度不跳动。
        if (onPluginView || onRailLink || onUtilityView) {
          setPane(next);
          if (userCollapsed()) toggleCollapsed();
          openPaneView(next);
          return;
        }
        if (userCollapsed()) { setPane(next); toggleCollapsed(); return; }
        // 已经在这一组时再点一次，就收起面板，和标题行右边的收起按钮一样。
        if (next === pane) { toggleCollapsed(); return; }
        setPane(next);
        return;
      }
      const viewButton = event.target.closest('[data-rail-view]');
      if (!viewButton) return;
      if (viewButton.dataset.railView === 'pomodoro') { togglePomodoro(viewButton); return; }
      // 已经在这个插件里时再点一次，收起 / 展开二级面板，和「笔记」「记忆」保持统一。
      if (currentViews().includes(viewButton.dataset.railView)) { toggleCollapsed(); return; }
      const source = header.querySelector(`nav .nav[data-view="${viewButton.dataset.railView}"]`);
      source?.click();
    });

    // 打开某个页面时，面板自动切到它所在的那一组；设置、回收站这类公共页面保持原来的分组。
    // 只在打开的页面真的变了时才切分组；侧栏收起、展开这类 class 变化只刷新高亮。
    let lastViews = shell.dataset.view || '';
    let lastLibraries = shell.dataset.libraries || '';
    let handlingShellMutation = false;
    rememberActiveTarget(currentViews());
    new MutationObserver(() => {
      if (handlingShellMutation) return;
      handlingShellMutation = true;
      try {
        const views = currentViews();
        const nextViews = shell.dataset.view || '', nextLibraries = shell.dataset.libraries || '';
        const changed = nextViews !== lastViews || nextLibraries !== lastLibraries;
        lastViews = nextViews;
        lastLibraries = nextLibraries;
        if (changed) rememberActiveTarget(views);
        const next = changed ? paneForViews(views) : null;
        if (next && next !== pane) setPane(next);
        else {
          if (changed) syncSubmenu();
          syncActive();
        }
        if (changed) scheduleLayoutPinned();
      } finally {
        handlingShellMutation = false;
      }
    }).observe(shell, { attributes: true, attributeFilter: ['data-view', 'data-libraries', 'class'] });

    const items = header.querySelector('#sidebarPluginItems');
    if (items) new MutationObserver(syncPlugins).observe(items, { childList: true });
    // 子菜单由插件自己画，内容出现或清空时重新决定面板要不要展开。
    if (items) new MutationObserver(syncSubmenu).observe(items, { childList: true, subtree: true });
    new MutationObserver(syncPlugins).observe(document.documentElement, { attributes: true, attributeFilter: ['data-plugins-off'] });
    const group = header.querySelector('#sidebarPluginGroup');
    if (group) new MutationObserver(() => setPane(pane, { save: false })).observe(group, { attributes: true, attributeFilter: ['hidden'] });
    const badgeObserver = new MutationObserver(mirrorBadges);
    rail.querySelectorAll('[data-rail-badge-of]').forEach(badge => {
      const source = document.getElementById(badge.dataset.railBadgeOf);
      if (source) badgeObserver.observe(source, { attributes: true, attributeFilter: ['class', 'hidden'], childList: true, characterData: true, subtree: true });
    });

    // ⌘\（Windows 上 Ctrl+\）收起 / 展开侧栏。
    document.addEventListener('keydown', event => {
      if (event.code !== 'Backslash' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.defaultPrevented) return;
      event.preventDefault();
      toggleCollapsed();
    });

    syncPlugins();
    mirrorBadges();
    mirrorPomodoro();
    // 其他模块要让某一组露出来时用（比如侧栏里新建目录前切回「笔记」）。
    window.MemoKeepWorkspaceRail = { showPane: next => setPane(next) };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
