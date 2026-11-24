// Test-only marker/inline-row drivers: actual modules, synthetic data, no real workspace.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const domino = require('@mixmark-io/domino');
const Inline = require('../../web/domain/inline-cards.js');
const Anchors = require('../../web/domain/card-anchors.js');
const webRoot = path.resolve(__dirname, '../../web');

function notebooks(data, { web = webRoot, uid = () => 'synthetic-new-id' } = {}) {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(web, 'shell/notebooks.js'), 'utf8'), context);
  return context.MemoKeepShell.createNotebooks({ state: { persistence: { data } }, config: { uid }, actions: {},
    env: { application: { domain: Inline } } });
}

function cardMarks(data, { web = webRoot, documentId = 'target', text = '合成正文中可以被引用的一段话。\n', enabled = () => true } = {}) {
  const window = domino.createWindow('<div id="column"><div id="editor"></div></div>');
  const document = window.document, root = document.querySelector('#editor'), column = document.querySelector('#column');
  window.Element.prototype.append ||= function (...nodes) { for (const node of nodes) this.appendChild(node); };
  window.Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 400 });
  const Observer = class { observe() {} disconnect() {} };
  let timeout = null, sourceIndexesBuilt = 0;
  const context = vm.createContext({ window, document, MutationObserver: Observer, ResizeObserver: Observer,
    setTimeout: callback => { timeout = callback; return 1; }, clearTimeout: () => { timeout = null; },
    setInterval: () => 1, clearInterval() {}, requestAnimationFrame: () => 1, cancelAnimationFrame() {} });
  window.MemoKeepCardAnchors = Anchors;
  for (const file of ['editor/features/rich-text.js', 'note-card-marks.js']) vm.runInContext(fs.readFileSync(path.join(web, file), 'utf8'), context);
  const state = { persistence: { data } };
  const features = context.MemoKeepShell.createEditorRichText({ state, config: {}, actions: {}, env: {}, session: {}, features: {} });
  const saved = [], callbacks = new Map();
  const quill = { root, getContents: () => ({ ops: [{ insert: text }] }), getLines: () => [],
    getLine: () => [null], getLength: () => text.length, getLeaf: () => [null],
    on: (event, callback) => callbacks.set(event, callback), off: event => callbacks.delete(event) };
  const options = { documentId: () => documentId, cards: () => state.persistence.data.cards,
    sourceDocumentOf: card => (state.persistence.data.items || []).find(item => item.id === card.knowledgeItemId)?.documentId || card.pointDocumentId || '',
    enabled, saveAnchors: updates => saved.push(...updates), openCard() {}, reviewCard() {}, createCard() {} };
  if (features.createCardSourceDocumentLookup) options.createSourceDocumentLookup = () => {
    sourceIndexesBuilt++;
    return features.createCardSourceDocumentLookup();
  };
  const api = context.bindNoteCardMarks(quill, column, options);
  return { api, state, saved, features, options, quill,
    get sourceIndexesBuilt() { return sourceIndexesBuilt; },
    flush() { const callback = timeout; timeout = null; callback?.(); },
    textChange() { callbacks.get('editor-change')?.('text-change', null, null, 'user'); } };
}

module.exports = { notebooks, cardMarks, webRoot };
