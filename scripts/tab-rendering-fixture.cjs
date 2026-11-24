const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createWindow } = require('@mixmark-io/domino');

function createTabFixture({ webRoot = path.join(__dirname, '../web'), notes = 10000, tabs = 100 } = {}) {
  const window = createWindow(fs.readFileSync(path.join(webRoot, 'index.html'), 'utf8'));
  const document = window.document;
  if (!Object.getOwnPropertyDescriptor(window.Element.prototype, 'dataset')) Object.defineProperty(window.Element.prototype, 'dataset', { get() {
    const element = this;
    return new Proxy({}, {
      get: (_, key) => element.getAttribute('data-' + String(key).replace(/[A-Z]/g, letter => '-' + letter.toLowerCase())) ?? undefined,
      set: (_, key, value) => { element.setAttribute('data-' + String(key).replace(/[A-Z]/g, letter => '-' + letter.toLowerCase()), value); return true; }
    });
  } });
  let idReads = 0, documentLookups = 0, notebookLookups = 0;
  const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  // Exercise the real assembly port with inert unrelated module factories.
  const factories = new Proxy({}, { get(target, key) {
    if (Object.hasOwn(target, key)) return target[key];
    if (key === 'createKnowledge') return () => ({ loadCollapsedLibraryIds: () => [] });
    if (key === 'createSelectors') return ({ state }) => ({ escapeHtml, documentById: id => {
      documentLookups++;
      return state.persistence.data.documents.find(doc => doc.id === id)
        || state.persistence.data.cardDocuments?.find(doc => doc.id === id)
        || env.openNoteTabs.find(tab => tab.id === id && tab.draftDocument)?.draftDocument;
    } });
    return () => ({});
  } });
  const env = {
    window, document, URLSearchParams, structuredClone,
    localStorage: { getItem: () => null }, openNoteTabs: [],
    activeCardNotebooks: () => { notebookLookups++; return []; },
    noteFileIcon: () => '<svg aria-hidden="true"></svg>', noteFileExtension: () => '',
    MemoKeepShortcuts: { label: () => '⌘S' }
  };
  const context = vm.createContext({ MemoKeepShell: factories });
  vm.runInContext(fs.readFileSync(path.join(webRoot, 'shell/assembly.js'), 'utf8'), context);
  const shell = context.MemoKeepShell.createShell({ environment: env });
  shell.state.persistence.data.documents = Array.from({ length: notes }, (_, i) => ({ get id() { idReads++; return `note-${i}`; }, title: `Note ${i}` }));
  shell.state.persistence.data.cardDocuments = [];
  env.openNoteTabs = Array.from({ length: tabs }, (_, i) => ({ id: `note-${notes - tabs + i}` }));
  shell.state.editor.editingMarkdownDocumentId = env.openNoteTabs[0]?.id || null;
  const { createNoteTabView } = require(path.join(webRoot, 'views/note-tabs.js'));
  const view = createNoteTabView(shell.ports.tabs);
  return { window, document, shell, env, view,
    counts: () => ({ idReads, documentLookups, notebookLookups }),
    resetCounts() { idReads = 0; documentLookups = 0; notebookLookups = 0; }
  };
}

module.exports = { createTabFixture };
