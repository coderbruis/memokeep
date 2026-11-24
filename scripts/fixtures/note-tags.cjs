const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function noteTagFixture(data, source = fs.readFileSync(path.join(__dirname, '../../web/note-tags.js'), 'utf8'), document) {
  const tree = document?.querySelector('#noteTagTree') || { innerHTML: '', replaceChildren() { this.innerHTML = ''; } };
  const nav = document?.querySelector('#noteTagsNav') || { setAttribute() {}, classList: { toggle() {} } };
  if (document) {
    // Domino can retain stale children after innerHTML replacement. Read actual
    // siblings so DOM-identity assertions cannot pass against detached nodes.
    Object.defineProperty(tree, 'children', { configurable: true, get() {
      const elements = [];
      for (let node = this.firstChild; node; node = node.nextSibling) if (node.nodeType === 1) elements.push(node);
      return elements;
    } });
  }
  const escape = value => String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const context = vm.createContext({
    applicationShell: { state: { persistence: { data }, editor: {} },
      config: { $: selector => selector === '#noteTagTree' ? tree : selector === '#noteTagsNav' ? nav : null, $$: () => [] },
      actions: { escapeHtml: escape, showView() {} } },
    application: { editor: { session: { leaveActiveNoteEditor: async () => true } } },
    noteDirectoryAttribute: escape, noteFileIcon: () => '<i></i>'
  });
  vm.runInContext(source, context);
  return { context, tree, run: code => vm.runInContext(code, context) };
}

module.exports = { noteTagFixture };
