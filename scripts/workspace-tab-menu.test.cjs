const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const domino = require('@mixmark-io/domino');
const { createNoteTabView } = require('../web/views/note-tabs.js');

const html = fs.readFileSync(path.join(__dirname, '../web/index.html'), 'utf8');
const turn = () => new Promise(resolve => setImmediate(resolve));
const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

function createWindow() {
  const window = domino.createWindow(html);
  if (!Object.getOwnPropertyDescriptor(window.Element.prototype, 'dataset')) {
    Object.defineProperty(window.Element.prototype, 'dataset', { get() {
      const element = this, name = key => `data-${String(key).replace(/[A-Z]/g, char => '-' + char.toLowerCase())}`;
      return new Proxy({}, {
        get: (_, key) => element.getAttribute(name(key)) ?? undefined,
        set: (_, key, value) => { element.setAttribute(name(key), value); return true; },
        deleteProperty: (_, key) => { element.removeAttribute(name(key)); return true; },
      });
    } });
  }
  if (!window.Element.prototype.replaceChildren) window.Element.prototype.replaceChildren = function (...nodes) { while (this.firstChild) this.removeChild(this.firstChild); nodes.forEach(node => this.appendChild(node)); };
  if (!window.Element.prototype.append) window.Element.prototype.append = function (...nodes) { nodes.forEach(node => this.appendChild(node)); };
  window.HTMLElement.prototype.scrollIntoView = function () {};
  if (!window.Element.prototype.getBoundingClientRect) window.Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, bottom: 0, width: 0, height: 0 });
  return window;
}

function dispatch(window, node, type, values = {}) {
  const event = window.document.createEvent('Event'); event.initEvent(type, true, true);
  for (const [key, value] of Object.entries(values)) Object.defineProperty(event, key, { value });
  node.dispatchEvent(event); return event;
}

function loadPageTabs() {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/shell/page-tabs.js'), 'utf8'), context);
  return context.MemoKeepShell.createPageTabFeatures;
}

function viewFixture({ withWorkspaceGroup = true } = {}) {
  const window = createWindow(), document = window.document, calls = [];
  const state = { tabs: [{ id: 'one' }, { id: 'two' }], activeId: null, focusedEditor: false, hasChanges: () => false };
  const notes = [{ id: 'one', title: '第一篇' }, { id: 'two', title: '第二篇' }];
  const pageTabs = loadPageTabs()({
    state: { shell: {}, persistence: {} }, config: { $: selector => document.querySelector(selector) },
    actions: { escapeHtml }, env: { window, get openNoteTabs() { return state.tabs; } },
  });
  pageTabs.rememberPageTab('settings');
  const actions = {
    documentById: id => notes.find(note => note.id === id), activeNotebooks: () => [], escapeHtml,
    shortcuts: { label: () => '⌘S', matches: () => false }, fileExtension: () => '', fileIcon: () => '<svg aria-hidden="true"></svg>',
    activate: async id => { calls.push(['activate', id]); return true; }, closeTab: async () => {}, requestNew: async () => {},
    pageTabItems: () => pageTabs.workspacePageTabItems(), orderWorkspaceTabs: items => pageTabs.orderWorkspaceTabs(items),
    closeGroup: async (action, id) => { calls.push(['closeGroup', action, id]); },
    closeWorkspaceGroup: withWorkspaceGroup ? async (action, key) => { calls.push(['closeWorkspaceGroup', action, key]); } : null,
  };
  class Observer { observe() {} disconnect() {} }
  const platform = { window, document, requestFrame: () => 0, cancelFrame() {}, ResizeObserver: Observer, MutationObserver: Observer };
  const view = createNoteTabView({ state, actions, $: selector => document.querySelector(selector), platform });
  view.renderNoteTabs(); view.bindNoteTabs();
  const menu = document.querySelector('#noteTabContextMenu');
  let open = false;
  Object.assign(menu, { showPopover() { open = true; }, hidePopover() { open = false; }, getBoundingClientRect: () => ({ width: 120, height: 90 }) });
  Object.defineProperty(menu, 'matches', { value: selector => selector === ':popover-open' ? open : false });
  return { window, document, state, view, calls, menu, isOpen: () => open, event: (node, type, values) => dispatch(window, node, type, values) };
}

test('right-clicking a page tab in the open-tabs strip shows the same close menu as note tabs', async () => {
  const f = viewFixture();
  const strip = f.document.querySelector('#workspaceOpenTabs');
  const page = strip.querySelector('[data-workspace-tab-key="page:settings"] .workspace-page-tab-label');
  assert.equal(f.event(page, 'contextmenu', { clientX: 40, clientY: 30 }).defaultPrevented, true);
  assert.equal(f.isOpen(), true);
  assert.deepEqual([...f.menu.querySelectorAll('[data-tab-menu-action]')].map(button => button.textContent), ['关闭其他', '关闭左侧', '关闭右侧', '关闭当前', '关闭全部']);
  assert.equal(f.menu.querySelector('[data-tab-menu-action="others"]').disabled, false);
  f.event(f.menu.querySelector('[data-tab-menu-action="others"]'), 'click'); await turn();
  assert.equal(f.isOpen(), false);
  assert.deepEqual(f.calls, [['closeWorkspaceGroup', 'others', 'page:settings']]);

  f.event(strip.querySelector('[data-open-tab="two"]'), 'contextmenu', { clientX: 0, clientY: 0 });
  f.event(f.menu.querySelector('[data-tab-menu-action="all"]'), 'click'); await turn();
  assert.deepEqual(f.calls.at(-1), ['closeWorkspaceGroup', 'all', 'note:two'], 'note tabs in the strip get the menu as well');
});

test('close left / right are offered only when there are tabs on that side', async () => {
  const f = viewFixture();
  const strip = f.document.querySelector('#workspaceOpenTabs');
  const keys = [...strip.querySelectorAll('[data-workspace-tab-key]')].map(row => row.dataset.workspaceTabKey);
  const open = key => f.event(strip.querySelector(`[data-workspace-tab-key="${key}"] [data-open-tab], [data-workspace-tab-key="${key}"] .workspace-page-tab-label`), 'contextmenu', { clientX: 0, clientY: 0 });
  const disabled = action => f.menu.querySelector(`[data-tab-menu-action="${action}"]`).disabled;
  open(keys[0]);
  assert.deepEqual([disabled('left'), disabled('right')], [true, false]);
  f.event(f.menu.querySelector('[data-tab-menu-action="right"]'), 'click'); await turn();
  assert.deepEqual(f.calls.at(-1), ['closeWorkspaceGroup', 'right', keys[0]]);
  open(keys.at(-1));
  assert.deepEqual([disabled('left'), disabled('right')], [false, true]);
  f.event(f.menu.querySelector('[data-tab-menu-action="left"]'), 'click'); await turn();
  assert.deepEqual(f.calls.at(-1), ['closeWorkspaceGroup', 'left', keys.at(-1)]);
});

test('the active note bar menu covers page tabs and keeps the note-only fallback', async () => {
  const f = viewFixture({ withWorkspaceGroup: false });
  f.state.activeId = 'one'; f.view.renderNoteTabs();
  const bar = f.document.querySelector('#noteTabsBar');
  f.event(bar.querySelector('[data-note-tab="one"]'), 'contextmenu', { clientX: 0, clientY: 0 });
  f.event(f.menu.querySelector('[data-tab-menu-action="current"]'), 'click'); await turn();
  assert.deepEqual(f.calls, [['closeGroup', 'current', 'one']]);
  const pageSelect = bar.querySelector('[data-workspace-tab-key="page:settings"] [role="tab"]');
  assert.equal(f.event(pageSelect, 'keydown', { key: 'ContextMenu' }).defaultPrevented, true);
  assert.equal(f.isOpen(), true);
  assert.equal(f.event(f.document.body, 'contextmenu').defaultPrevented, false, 'right-clicks outside tabs keep the native menu');
});

function groupFixture({ view = 'settings', cancelNotes = false } = {}) {
  const window = createWindow(), document = window.document, calls = [];
  const show = name => document.querySelectorAll('.shell > .view').forEach(node => node.classList.toggle('hidden', node.id !== `${name}View`));
  show(view);
  window.MemoKeepPlugins = [{ id: 'example', feature: 'example.feature', nav: { view: 'example', label: '示例', icon: 'puzzle' } }];
  const env = {
    window, document, openNoteTabs: [{ id: 'a' }, { id: 'b' }],
    application: { views: { tabs: { renderNoteTabs() {} } }, editor: { session: { leaveActiveNoteEditor: async () => true } } },
    async closeNoteTabGroup(action, id, only = null) {
      calls.push(only ? ['closeNoteTabGroup', action, id, only] : ['closeNoteTabGroup', action, id]);
      if (!cancelNotes) env.openNoteTabs = env.openNoteTabs.filter(tab => only ? !only.includes(tab.id) : action === 'others' ? tab.id === id : action === 'current' ? tab.id !== id : false);
    },
    async activateNoteTab(id) { calls.push(['activateNoteTab', id]); state.editor.editingMarkdownDocumentId = id; show('libraries'); return true; },
  };
  const state = { shell: {}, editor: { editingMarkdownDocumentId: null }, persistence: { dataSavePending: false } };
  const actions = { escapeHtml, showView: name => { calls.push(['showView', name]); show(name); }, showToast() {}, rememberOpenNotes() {}, documentById: id => ({ id }) };
  const api = loadPageTabs()({ state, config: { $: selector => document.querySelector(selector) }, actions, env });
  api.restorePageTabs([{ id: 'settings', view: 'settings' }, { id: 'plugins', view: 'plugins' }]);
  return { api, env, state, calls, pages: () => [...state.shell.pageTabs].map(tab => tab.id) };
}

test('closing others from a page tab closes notes and other pages, then shows the kept page', async () => {
  const f = groupFixture();
  assert.equal(await f.api.closeWorkspaceTabGroup('others', 'page:plugins'), true);
  assert.deepEqual(f.env.openNoteTabs, []);
  assert.deepEqual(f.pages(), ['start', 'plugins']);
  assert.deepEqual(f.calls, [['closeNoteTabGroup', 'all', 'a'], ['showView', 'plugins']]);
});

test('closing others from a note keeps that note active and drops every page tab', async () => {
  const f = groupFixture();
  assert.equal(await f.api.closeWorkspaceTabGroup('others', 'note:b'), true);
  assert.deepEqual(f.env.openNoteTabs.map(tab => tab.id), ['b']);
  assert.deepEqual(f.pages(), ['start'], 'the pinned start page stays');
  assert.deepEqual(f.calls.at(0), ['closeNoteTabGroup', 'others', 'b']);
  assert.deepEqual(f.calls.at(-1), ['activateNoteTab', 'b']);
});

test('closing all tabs returns to the start page, and a cancelled unsaved-note prompt keeps the page tabs', async () => {
  const all = groupFixture();
  assert.equal(await all.api.closeWorkspaceTabGroup('all', 'page:settings'), true);
  assert.deepEqual([all.env.openNoteTabs, all.pages()], [[], ['start']]);
  assert.deepEqual(all.calls.at(-1), ['showView', 'start']);

  const cancelled = groupFixture({ cancelNotes: true });
  assert.equal(await cancelled.api.closeWorkspaceTabGroup('all', 'page:settings'), false);
  assert.deepEqual(cancelled.pages(), ['start', 'settings', 'plugins']);
  assert.equal(cancelled.env.openNoteTabs.length, 2);
});

test('closing the current page tab only affects that page, and pending work blocks the menu action', async () => {
  const f = groupFixture();
  assert.equal(await f.api.closeWorkspaceTabGroup('current', 'page:plugins'), true);
  assert.deepEqual(f.pages(), ['start', 'settings']);
  assert.equal(f.env.openNoteTabs.length, 2);
  f.state.persistence.dataSavePending = true;
  assert.equal(await f.api.closeWorkspaceTabGroup('all', 'page:settings'), false);
  assert.equal(await f.api.closeWorkspaceTabGroup('others', 'page:missing'), false);
  assert.deepEqual(f.pages(), ['start', 'settings']);
});

test('close right / left follow the strip order across pages and notes', async () => {
  const right = groupFixture();
  assert.equal(JSON.stringify(right.api.getWorkspaceTabOrder()), JSON.stringify(['page:start', 'page:settings', 'page:plugins', 'note:a', 'note:b']));
  assert.equal(await right.api.closeWorkspaceTabGroup('right', 'page:settings'), true);
  assert.deepEqual(right.env.openNoteTabs, []);
  assert.deepEqual(right.pages(), ['start', 'settings'], 'the page being viewed and everything left of it stay');
  assert.equal(JSON.stringify(right.calls[0]), JSON.stringify(['closeNoteTabGroup', 'right', 'a', ['a', 'b']]));

  // Viewing the settings page and closing everything left of note b: the viewed page goes, so note b becomes active.
  const left = groupFixture();
  assert.equal(await left.api.closeWorkspaceTabGroup('left', 'note:b'), true);
  assert.deepEqual(left.env.openNoteTabs.map(tab => tab.id), ['b']);
  assert.deepEqual(left.pages(), ['start']);
  assert.deepEqual(left.calls.at(-1), ['activateNoteTab', 'b']);

  const first = groupFixture();
  assert.equal(await first.api.closeWorkspaceTabGroup('left', 'page:settings'), false, 'only the pinned start page is on the left');
  const cancelled = groupFixture({ cancelNotes: true });
  assert.equal(await cancelled.api.closeWorkspaceTabGroup('right', 'page:plugins'), false);
  assert.deepEqual(cancelled.pages(), ['start', 'settings', 'plugins'], 'a cancelled unsaved-note prompt keeps every tab');
});

// 首页是固定标签：总在最左边，没有关闭按钮，关不掉也拖不走。
test('the start page is a pinned tab that cannot be closed or moved', async () => {
  const f = groupFixture();
  assert.equal(f.api.getWorkspaceTabOrder()[0], 'page:start');
  const markup = f.api.workspacePageTabItems().find(item => item.key === 'page:start').markup;
  assert.match(markup, /is-pinned/);
  assert.doesNotMatch(markup, /data-close-page-tab/);
  assert.equal(await f.api.closePageTab('start'), false);
  assert.equal(await f.api.closeWorkspaceTabGroup('current', 'page:start'), false);
  assert.equal(f.api.reorderWorkspaceTabs('page:start', 'note:b', true), false);
  assert.equal(f.api.reorderWorkspaceTabs('page:plugins', 'page:start', false), true);
  assert.equal(f.api.getWorkspaceTabOrder()[0], 'page:start', 'nothing can be dropped in front of it');
  f.api.restorePageTabs([{ id: 'settings', view: 'settings' }]);
  assert.deepEqual(f.pages(), ['start', 'settings'], 'restoring a saved session brings it back');
});

// 知识库（目录页）也是常驻标签，可关闭、右键。它和笔记编辑器共用 librariesView：
// 打开笔记时选中的是笔记标签，打开笔记也不会顺带生成「知识库」标签。
test('the knowledge base directory is a page tab that yields to an open note', () => {
  const state = { shell: {}, persistence: {}, editor: { editingMarkdownDocumentId: 'note-1' } };
  const pageTabs = loadPageTabs()({
    state, config: { $: selector => selector === '.shell > .view:not(.hidden)' ? { id: 'librariesView' } : null },
    actions: { escapeHtml }, env: { window: {}, openNoteTabs: [{ id: 'note-1' }] },
  });
  pageTabs.rememberPageTab('libraries');
  assert.equal(state.shell.pageTabs.length, 0, 'opening a note does not add a 知识库 tab');
  state.editor.editingMarkdownDocumentId = null;
  pageTabs.rememberPageTab('libraries');
  assert.deepEqual(JSON.parse(JSON.stringify(state.shell.pageTabs)), [{ id: 'libraries', view: 'libraries' }]);
  const markup = () => pageTabs.workspacePageTabItems()[0].markup;
  assert.match(markup(), /workspace-page-tab is-active/);
  assert.match(markup(), /data-close-page-tab="libraries"/);
  assert.match(markup(), /知识库/);
  state.editor.editingMarkdownDocumentId = 'note-1';
  assert.doesNotMatch(markup(), /is-active/, 'while a note is open its own tab is the selected one');
  pageTabs.restorePageTabs([{ id: 'libraries', view: 'libraries' }]);
  assert.equal(state.shell.pageTabs.length, 1);
});

// 今天、备忘录、收藏、计划等页面都是普通标签（可关闭、右键），名称和图标取标题栏登记的那一项；文件预览不留标签。
test('every registered page becomes an ordinary tab, except the transient file preview', () => {
  const document = require('@mixmark-io/domino').createDocument(`<main class="shell">
    <div class="workspace-titlebar">${[['home', 'sun', '今天'], ['memos', 'list-checks', '备忘录'], ['favorites', 'star', '收藏'], ['plans', 'calendar-days', '计划'], ['filePreview', 'file-text', '文件预览']]
      .map(([page, icon, label]) => `<span data-workspace-page="${page}"><svg><use href="#icon-${icon}"></use></svg>${label}</span>`).join('')}</div>
    ${['home', 'memos', 'favorites', 'plans', 'filePreview'].map(page => `<section id="${page}View" class="view"></section>`).join('')}</main>`);
  const state = { shell: {}, persistence: {}, editor: {} };
  const pageTabs = loadPageTabs()({ state, config: { $: selector => document.querySelector(selector) }, actions: { escapeHtml }, env: { window: {}, openNoteTabs: [] } });
  assert.deepEqual(['home', 'memos', 'favorites', 'plans'].map(page => { const info = pageTabs.pageTabInfo(page); return [info.label, info.icon]; }),
    [['今天', 'sun'], ['备忘录', 'list-checks'], ['收藏', 'star'], ['计划', 'calendar-days']]);
  assert.equal(pageTabs.pageTabInfo('filePreview'), null);
  assert.equal(pageTabs.pageTabInfo('missing'), null);
  for (const page of ['home', 'memos', 'plans', 'filePreview']) pageTabs.rememberPageTab(page);
  assert.deepEqual(Array.from(state.shell.pageTabs, tab => tab.id), ['home', 'memos', 'plans']);
  assert.match(pageTabs.workspacePageTabItems().map(item => item.markup).join(''), /data-close-page-tab="memos"/);
});
