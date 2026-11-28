const test = require('node:test');
const assert = require('node:assert/strict');
const { createTabFixture } = require('./tab-rendering-fixture.cjs');

test('empty and single-first-note tab bars retain their constant-work lookup path', () => {
  const h = createTabFixture({ notes: 10000, tabs: 0 });
  h.view.renderNoteTabs();
  assert.deepEqual(h.counts(), { idReads: 0, documentLookups: 0, notebookLookups: 0 });
  h.env.openNoteTabs = [{ id: 'note-0' }];
  h.shell.state.editor.editingMarkdownDocumentId = 'note-0';
  h.view.renderNoteTabs();
  assert.deepEqual(h.counts(), { idReads: 1, documentLookups: 1, notebookLookups: 0 });
  h.shell.state.persistence.data.documents[0].title = 'Changed in place';
  h.view.renderNoteTabs();
  assert.equal(h.document.querySelector('[data-note-tab="note-0"] .note-tab-title').textContent, 'Changed in place');
});

test('assembled tab views index current documents once and skip hidden-strip lookups', t => {
  const h = createTabFixture();
  h.view.renderNoteTabs();
  assert.deepEqual(h.counts(), { idReads: 10000, documentLookups: 0, notebookLookups: 0 });
  assert.equal(h.document.querySelectorAll('[data-note-tab]').length, 100);
  h.resetCounts();
  h.view.renderOpenTabsStrip();
  assert.deepEqual(h.counts(), { idReads: 0, documentLookups: 0, notebookLookups: 0 });
  t.diagnostic('10,000 documents / 100 tail tabs: 10,000 ID reads; hidden strip: 0 ID reads');
});

test('tab indexes preserve first-match, draft and active notebook behavior without stale cross-render data', () => {
  const h = createTabFixture({ notes: 0, tabs: 0 }), data = h.shell.state.persistence.data;
  data.documents = [{ id: 'one', title: 'First' }, { id: 'one', title: 'Duplicate' }, { id: 'missing-owner', title: 'Gone' }];
  data.cardDocuments = [{ id: 'one', title: 'Card duplicate' }, { id: 'card', title: 'Card note' }];
  h.env.openNoteTabs = [{ id: 'one' }, { id: 'card', cardNotebookId: 'book' }, { id: 'missing-owner', cardNotebookId: 'missing' },
    { id: 'draft', draftDocument: { id: 'draft', title: 'Unsaved' }, dirty: true }];
  h.env.activeCardNotebooks = () => [{ id: 'book' }];
  h.shell.state.editor.editingMarkdownDocumentId = 'one';
  h.view.renderNoteTabs();
  assert.deepEqual(Array.from(h.env.openNoteTabs, tab => tab.id), ['one', 'card', 'draft']);
  assert.equal(h.document.querySelector('[data-note-tab="one"] .note-tab-title').textContent, 'First');
  assert.equal(h.document.querySelector('[data-note-tab="draft"] .note-tab-title').textContent, 'Unsaved');
  data.documents[0].title = 'Renamed in place';
  data.documents.splice(2, 1);
  data.cardDocuments.splice(1, 1);
  h.view.renderNoteTabs();
  assert.equal(h.document.querySelector('[data-note-tab="one"] .note-tab-title').textContent, 'Renamed in place');
  assert.ok(!h.document.querySelector('[data-note-tab="card"]'));
});

test('unchanged mixed open-tab strips retain controls, focus and horizontal scroll', () => {
  const h = createTabFixture({ notes: 3, tabs: 3 });
  h.shell.state.editor.editingMarkdownDocumentId = null;
  h.shell.ports.tabs.actions.pageTabItems = () => [{ key: 'page:settings', markup: '<div data-workspace-tab-key="page:settings"><button data-open-page-tab="settings">设置</button></div>' }];
  h.view.renderNoteTabs();
  const list = h.document.querySelector('.workspace-open-tabs-list'), button = list.querySelector('[data-open-tab="note-1"]');
  list.scrollLeft = 245;
  let focused;
  Object.defineProperty(button, 'focus', { value: () => { focused = button; } });
  Object.defineProperty(h.document, 'activeElement', { get: () => focused && h.document.contains(focused) ? focused : h.document.body });
  button.focus();
  h.view.renderOpenTabsStrip();
  assert.ok(h.document.querySelector('.workspace-open-tabs-list') === list);
  assert.ok(list.querySelector('[data-open-tab="note-1"]') === button);
  assert.ok(h.document.activeElement === button);
  assert.equal(list.scrollLeft, 245);
  h.shell.state.persistence.data.documents[0].title = 'Updated title';
  h.view.renderOpenTabsStrip();
  assert.ok(list.querySelector('[data-open-tab="note-1"]') === button, 'An unrelated renamed tab must preserve this control');
  assert.match(list.querySelector('[data-open-tab="note-0"]').textContent, /Updated title/);
  h.env.openNoteTabs.push({ id: 'draft', draftDocument: { id: 'draft', title: 'New draft' } });
  h.view.renderOpenTabsStrip();
  assert.equal(list.scrollLeft, 245);
  assert.match(list.querySelector('[data-open-tab="draft"]').textContent, /New draft/);
});

test('a previewed active tab is lit immediately and the next render restores the real state', () => {
  const h = createTabFixture({ notes: 3, tabs: 3 });
  h.shell.state.editor.editingMarkdownDocumentId = 'note-0';
  h.view.renderNoteTabs();
  const row = id => h.document.querySelector(`[data-note-tab-order="${id}"]`);
  const lit = () => Array.from(h.document.querySelectorAll('#noteTabsBar .note-tab.is-active'), item => item.dataset.noteTabOrder);
  h.view.previewActiveTab('note-2');
  assert.deepEqual(lit(), ['note-2']);
  assert.equal(row('note-2').querySelector('[role="tab"]').getAttribute('aria-selected'), 'true');
  assert.equal(row('note-0').querySelector('[role="tab"]').getAttribute('aria-selected'), 'false');
  // The open was cancelled: re-rendering the unchanged state must repaint the previewed rows.
  h.view.renderNoteTabs();
  assert.deepEqual(lit(), ['note-0']);
  assert.equal(row('note-2').querySelector('[role="tab"]').getAttribute('aria-selected'), 'false');
});
