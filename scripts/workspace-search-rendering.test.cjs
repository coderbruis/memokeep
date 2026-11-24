const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createTabFixture } = require('./tab-rendering-fixture.cjs');
const turn = () => new Promise(resolve => setImmediate(resolve));

function fixture() {
  const h = createTabFixture({ notes: 0, tabs: 0 }), data = h.shell.state.persistence.data;
  if (!h.window.Element.prototype.replaceChildren) Object.defineProperty(h.window.Element.prototype, 'replaceChildren', { value(...nodes) {
    while (this.firstChild) this.removeChild(this.firstChild);
    nodes.forEach(node => this.appendChild(node));
  } });
  const note = id => ({ id, title: `Title ${id}`, knowledgeBaseId: 'folder', metadata: { noteContent: `<p>Intro</p><p>needle passage ${id}</p>` } });
  data.documents = Array.from({ length: 10 }, (_, i) => note(`note-${i}`));
  data.cardDocuments = Array.from({ length: 6 }, (_, i) => note(`source-${i}`));
  data.cardNotebooks = data.cardDocuments.map((doc, i) => ({ id: `book-${i}`, sourceDocumentId: doc.id }));
  data.knowledgeBases = [{ id: 'folder', name: 'Folder' }];
  const control = { results: [
    ...data.documents.map(doc => ({ kind: 'note', id: doc.id, title: doc.title, text: 'native note result' })),
    ...data.cardNotebooks.map(book => ({ kind: 'notebook', id: book.id, title: book.id, text: 'native notebook result' })),
    ...Array.from({ length: 8 }, (_, i) => ({ kind: 'card', id: `card-${i}`, title: `card ${i}`, text: 'needle card' })),
    ...Array.from({ length: 6 }, (_, i) => ({ kind: 'memo', id: `memo-${i}`, title: `memo ${i}`, text: 'needle memo' }))
  ], queries: 0, parsed: [], opened: [], created: [] };
  const context = vm.createContext({});
  for (const name of ['shell', 'note-navigation']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/shell', name + '.js'), 'utf8'), context);
  const config = { ...h.shell.config, $$: selector => Array.from(h.document.querySelectorAll(selector)),
    desktop: { searchContent: async () => { control.queries++; return control.results; } } };
  const env = { ...h.env, application: { editor: { session: { leaveActiveNoteEditor: async () => true } }, state: { knowledge: { libraryById: () => data.knowledgeBases[0] } } },
    createNoteTab: async target => { control.created.push(target); } };
  const actions = { ...h.shell.actions, openNoteAtText: async (...args) => { control.opened.push(args); }, showView() {} };
  const dependencies = { state: h.shell.state, config, actions, env };
  const find = context.MemoKeepShell.createNoteNavigation(dependencies).findNotePassage;
  actions.findNotePassage = (...args) => { control.parsed.push(args[0]?.id); return find(...args); };
  const api = context.MemoKeepShell.createShellFeatures(dependencies);
  Object.assign(actions, api);
  actions.showView = () => {};
  Object.defineProperty(h.window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} });
  const dialog = h.document.querySelector('#workspaceSearchDialog');
  Object.defineProperty(dialog, 'close', { value() { dialog.removeAttribute('open'); } });
  Object.defineProperty(dialog, 'open', { get: () => dialog.hasAttribute('open') });
  h.document.querySelector('#workspaceSearchQuery').value = 'needle';
  api.bindWorkspaceSearch();
  return { ...h, config, actions, api, control, state: h.shell.state };
}

test('grouped search enriches only the visible three notes and three notebooks while retaining total counts', async () => {
  const h = fixture();
  await h.api.renderWorkspaceSearch();
  assert.deepEqual(h.control.parsed, ['note-0', 'note-1', 'note-2', 'source-0', 'source-1', 'source-2']);
  assert.equal(h.state.shell.workspaceSearchEntries.length, 12);
  assert.equal(h.document.querySelector('#workspaceSearchCount').textContent, '30 个结果');
  assert.equal(h.document.querySelector('[data-workspace-search-scope="note"] b').textContent, '10');
  assert.equal(h.document.querySelector('[data-workspace-search-scope="notebook"] b').textContent, '6');
  assert.equal(h.document.querySelectorAll('[data-workspace-search-index]').length, 12);
  assert.ok(h.control.results.every(entry => !entry.hit && !entry.excerpt), 'Native result objects must remain unmodified');
  assert.match(h.document.querySelector('#workspaceSearchResults').innerHTML, /needle<\/mark> passage note-0/);
});

test('scope clicks enrich newly visible notes and keep passage navigation without parsing hidden kinds', async () => {
  const h = fixture();
  await h.api.renderWorkspaceSearch(); h.control.parsed = [];
  h.document.querySelector('[data-workspace-search-scope="card"]').click(); await turn();
  assert.deepEqual(h.control.parsed, []);
  assert.equal(h.state.shell.workspaceSearchEntries.length, 8);
  h.document.querySelector('[data-workspace-search-scope="note"]').click(); await turn();
  assert.deepEqual(h.control.parsed, h.shell.state.persistence.data.documents.map(doc => doc.id));
  assert.equal(h.state.shell.workspaceSearchEntries.length, 10);
  assert.equal(h.state.shell.workspaceSearchEntries[9].hit.noteId, 'note-9');
  assert.equal(h.state.shell.workspaceSearchEntries[9].hit.quote, 'needle');
  h.document.querySelector('#workspaceSearchDialog').setAttribute('open', '');
  await h.api.openWorkspaceSearchResult(9);
  assert.deepEqual(h.control.opened, [['note-9', 'needle', 'needle passage note-9']]);
  assert.equal(h.control.queries, 3, 'Each scope render must still use the native query protocol');
});

test('notebook scope resolves newly shown source notes and empty results still create a note', async () => {
  const h = fixture();
  h.state.shell.workspaceSearchScope = 'notebook';
  await h.api.renderWorkspaceSearch();
  assert.deepEqual(h.control.parsed, ['source-0', 'source-1', 'source-2', 'source-3', 'source-4', 'source-5']);
  assert.equal(h.state.shell.workspaceSearchEntries[5].hit.noteId, 'source-5');
  h.control.results = []; h.control.parsed = [];
  await h.api.renderWorkspaceSearch();
  assert.deepEqual(h.control.parsed, []);
  assert.equal(h.state.shell.workspaceSearchEntries[0].kind, 'create');
  h.document.querySelector('#workspaceSearchDialog').setAttribute('open', '');
  await h.api.openWorkspaceSearchResult(0);
  assert.deepEqual(JSON.parse(JSON.stringify(h.control.created)), [{ kind: 'knowledge', libraryId: 'folder', title: 'needle' }]);
});
