const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTabFixture } = require('./tab-rendering-fixture.cjs');

function fixture() {
  const h = createTabFixture({ notes: 0, tabs: 0 }), counts = { libraries: 0, cards: 0, tree: 0, leave: 0 };
  const context = vm.createContext({});
  for (const name of ['shell', 'knowledge']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/shell', name + '.js'), 'utf8'), context);
  const env = { ...h.env, localStorage: { setItem() {} }, bindNewNoteFileControls() {},
    application: { editor: { session: { leaveActiveNoteEditor: async () => { counts.leave++; return true; } } },
      views: { tabs: { bindNoteTabs() {} }, cards: { render: () => { counts.cards++; } }, cardEditor: { fillLibrarySelects() {} } },
      cards: { runtime: { selectedCardIds: new Set() } }
    }
  };
  const actions = { ...h.shell.actions,
    bindProductNavigation() {}, renderSidebarFooterStatus() {}, syncSidebarSelection() {},
    renderLibraries: () => { counts.libraries++; }, renderSidebarKnowledgeTree: () => { counts.tree++; },
    collapseAllDirectories() {}, closeTreeItemMenus() {}, toggleSidebarLibrary() {}
  };
  const dependencies = { state: h.shell.state, config: h.shell.config, actions, env };
  dependencies.config.$$ = selector => Array.from(h.document.querySelectorAll(selector));
  const shell = context.MemoKeepShell.createShellFeatures(dependencies);
  const knowledge = context.MemoKeepShell.createKnowledge(dependencies);
  actions.showView = shell.showView;
  return { ...h, state: h.shell.state, shell, knowledge, counts };
}

test('primary libraries and cards navigation render the destination once after leaving the editor', async () => {
  const h = fixture(); h.shell.bindNavigationEvents();
  await h.document.querySelector('.nav[data-view="libraries"]').onclick();
  assert.equal(h.counts.libraries, 1);
  assert.equal(h.counts.tree, 1);
  await h.document.querySelector('.nav[data-view="cards"]').onclick();
  assert.equal(h.counts.cards, 1);
  assert.equal(h.counts.leave, 2);
});

test('a sidebar directory click uses showView as the single page-render owner', async () => {
  const h = fixture();
  await h.knowledge.handleKnowledgeTreeClick({ target: { closest: selector => selector === '[data-tree-library]' ? { dataset: { treeLibrary: 'folder' } } : null } });
  assert.equal(h.counts.libraries, 1);
  assert.equal(h.counts.tree, 1);
  assert.equal(h.state.knowledge.selectedLibraryId, 'folder');
  assert.equal(h.counts.leave, 1);
});
