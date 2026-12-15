const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Closing the tab of an unsaved new note must redraw the sidebar tree, otherwise its
// 「未命名笔记」 row stays behind and can be neither opened nor deleted.
function load({ active }) {
  const calls = { tree: 0, tabs: 0 };
  const context = vm.createContext({
    applicationShell: {
      state: { editor: { editingMarkdownDocumentId: active, saveActiveNoteEditor: async () => true }, persistence: { dataSavePending: false } },
      actions: { renderSidebarKnowledgeTree: () => { calls.tree += 1; }, documentById: id => (id === 'saved' ? { id } : null),
        openMarkdownNoteEditor: async () => true, syncSidebarSelection() {}, renderLibraries() {}, updateNoteWindowTitle() {}, showUnsavedNoteDialog: async () => 'discard' },
      config: { $: () => ({ classList: { contains: () => false, toggle() {} }, focus() {} }) },
    },
    application: { views: { tabs: { renderNoteTabs: () => { calls.tabs += 1; } } },
      editor: { session: { flushActiveNoteEditor: async () => true, resetActiveNoteEditor() {} } } },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/note-tabs.js'), 'utf8'), context);
  vm.runInContext(`openNoteTabs.push({ id: 'saved' }, { id: 'draft', draftDocument: { id: 'draft', knowledgeBaseId: 'lib' } });`, context);
  return { context, calls, tabs: () => JSON.parse(vm.runInContext('JSON.stringify(openNoteTabs.map(tab => tab.id))', context)) };
}

test('closing the active draft tab redraws the sidebar tree', async () => {
  const h = load({ active: 'draft' });
  assert.equal(await vm.runInContext(`closeNoteTab('draft')`, h.context), true);
  assert.deepEqual(h.tabs(), ['saved']);
  assert.ok(h.calls.tree >= 1);
});

test('closing a background draft tab redraws the sidebar tree', async () => {
  const h = load({ active: 'saved' });
  assert.equal(await vm.runInContext(`closeNoteTab('draft')`, h.context), true);
  assert.deepEqual(h.tabs(), ['saved']);
  assert.ok(h.calls.tree >= 1);
});
