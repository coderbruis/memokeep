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

test('a sidebar directory click only expands the tree and does not take over the page', async () => {
  const h = fixture();
  await h.knowledge.handleKnowledgeTreeClick({ target: { closest: selector => selector === '[data-tree-library]' ? { dataset: { treeLibrary: 'folder' } } : null } });
  assert.equal(h.counts.libraries, 0);
  assert.equal(h.counts.tree, 1);
  assert.equal(h.state.knowledge.selectedLibraryId, 'folder');
  assert.equal(h.counts.leave, 0);
});

test('the shell mirrors the visible page and note editor state for CSS without :has()', () => {
  const h = fixture(); h.shell.bindNavigationEvents();
  const shell = h.document.querySelector('.shell'), libraries = h.document.querySelector('#librariesView');
  libraries.classList.add('editing-note', 'card-editor-immersive', 'unrelated');
  h.shell.showView('libraries');
  assert.equal(shell.getAttribute('data-view'), 'libraries');
  assert.equal(shell.getAttribute('data-libraries'), 'editing-note card-editor-immersive');
  h.shell.showView('cards');
  assert.equal(shell.getAttribute('data-view'), 'cards');
  assert.equal(shell.getAttribute('data-libraries'), '', 'hidden note page flags do not apply');
});

test('page-level styles do not hang :has() on .shell or html', () => {
  const web = path.join(__dirname, '../web');
  const offenders = fs.readdirSync(web).filter(name => name.endsWith('.css'))
    .flatMap(name => fs.readFileSync(path.join(web, name), 'utf8').split('\n').map((line, index) => [name, index + 1, line]))
    .filter(([, , line]) => /(?:\.shell|\bhtml)[^\s,{]*:has\(/.test(line))
    .map(([name, line]) => `${name}:${line}`);
  // Every node inserted into a long note made the browser re-check these and restyle the whole page.
  assert.deepEqual(offenders, []);
});
