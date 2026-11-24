const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture() {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/shell/workspace-history.js'), 'utf8'), context);
  const control = { stored: null, attempts: 0, writes: 0, failWrite: false, view: 'librariesView' };
  const data = { documents: [{ id: 'one' }, { id: 'two' }], cardDocuments: [] };
  const state = { persistence: { applicationDataReady: true, data }, editor: { editingMarkdownDocumentId: 'one' }, shell: { pageTabs: [] } };
  const env = { openNoteTabs: [{ id: 'one', scrollTop: 5 }, { id: 'two' }], localStorage: {
    getItem: () => control.stored,
    setItem: (_key, value) => { control.attempts++; if (control.failWrite) throw new Error('Storage unavailable'); control.stored = value; control.writes++; }
  } };
  const api = context.MemoKeepShell.createWorkspaceHistory({ state, env, actions: {},
    config: { $: selector => selector === '#librariesView' ? { scrollTop: 42 } : { id: control.view } } });
  return { api, state, env, control, read: () => JSON.parse(control.stored) };
}

test('identical render-time workspace preferences write once and update for scroll, view or deletion', () => {
  const h = fixture();
  h.api.rememberOpenNotes(); h.api.rememberOpenNotes(); h.api.rememberOpenNotes();
  assert.equal(h.control.writes, 1);
  h.api.rememberOpenNotes({ captureScroll: true });
  assert.equal(h.control.writes, 2);
  assert.equal(h.read().tabs[0].scrollTop, 42);
  h.control.view = 'settingsView'; h.api.rememberOpenNotes();
  assert.equal(h.control.writes, 3);
  assert.equal(h.read().view, 'settings');
  h.state.persistence.data.documents.splice(1, 1);
  h.api.rememberOpenNotes();
  assert.equal(h.control.writes, 4);
  assert.deepEqual(h.read().tabs.map(tab => tab.id), ['one']);
});

test('failed workspace writes never poison retry deduplication', () => {
  const h = fixture();
  h.control.failWrite = true;
  h.api.rememberOpenNotes();
  assert.equal(h.control.attempts, 1); assert.equal(h.control.writes, 0);
  h.control.failWrite = false;
  h.api.rememberOpenNotes(); h.api.rememberOpenNotes();
  assert.equal(h.control.attempts, 2); assert.equal(h.control.writes, 1);
  h.control.failWrite = true; h.control.view = 'settingsView';
  h.api.rememberOpenNotes();
  h.control.failWrite = false; h.api.rememberOpenNotes();
  assert.equal(h.control.attempts, 4); assert.equal(h.control.writes, 2);
  assert.equal(h.read().view, 'settings');
});

test('another window changing localStorage allows this window to persist its unchanged workspace again', () => {
  const h = fixture();
  h.api.rememberOpenNotes();
  const expected = h.control.stored;
  h.control.stored = JSON.stringify({ version: 1, tabs: [], view: 'home' });
  h.api.rememberOpenNotes();
  assert.equal(h.control.writes, 2);
  assert.equal(h.control.stored, expected);
  h.api.rememberOpenNotes();
  assert.equal(h.control.writes, 2);
});
