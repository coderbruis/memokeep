const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const domino = require('@mixmark-io/domino');

const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

// Real Quill in Domino with the note paste bindings.
function fixture(contents, notify = () => {}) {
  const window = domino.createWindow('<!doctype html><html><body><div id="editor"></div></body></html>', 'http://localhost/');
  const proto = window.Element.prototype;
  proto.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 400 });
  proto.getClientRects = () => [];
  proto.scrollIntoView = () => {};
  proto.getRootNode = function () { return this.ownerDocument; };
  const tokenList = Object.getPrototypeOf(window.document.body.classList);
  tokenList[Symbol.iterator] ||= function* () { for (let index = 0; index < this.length; index++) yield this.item(index); };
  window.document.getSelection = () => ({ rangeCount: 0, removeAllRanges() {}, addRange() {} });
  window.document.createRange = () => ({ setStart() {}, setEnd() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }) });
  const Observer = class { observe() {} disconnect() {} takeRecords() { return []; } };
  const context = vm.createContext({ window, self: window, document: window.document,
    navigator: { platform: 'MacIntel', userAgent: 'node' }, MutationObserver: Observer,
    Node: window.Node, HTMLElement: window.HTMLElement, Element: window.Element, Text: window.Text,
    DOMParser: class { parseFromString(html) { return domino.createDocument(html); } },
    getComputedStyle: () => ({ getPropertyValue: () => '' }), setTimeout, clearTimeout, console });
  vm.runInContext(source('web/vendor/quill/quill.js'), context);
  vm.runInContext(source('web/note-plain-paste.js'), context);
  const quill = new window.Quill('#editor', { modules: { toolbar: false }, theme: null });
  context.bindNotePlainPaste(quill, notify);
  quill.setContents(contents, 'api');
  // Domino has no focus, so record where the paste puts the caret.
  const caret = [];
  const setSelection = quill.setSelection.bind(quill);
  quill.setSelection = (...args) => { caret.push(typeof args[0] === 'number' ? args[0] : args[0]?.index); return setSelection(...args); };
  const ops = () => JSON.parse(JSON.stringify(quill.getContents().ops));
  return { window, quill, ops, caret: () => caret.at(-1) };
}

const quote = { attributes: { blockquote: true }, insert: '\n' };
// 标题 + 要点块：[!要点]、题目，最后一行是空的要点行。
const gist = () => [{ insert: '2.2 Rebalance' }, { attributes: { header: 3 }, insert: '\n' },
  { insert: '[!要点]' }, quote, { insert: '题目：是什么？' }, quote, quote];
const tail = f => f.ops().slice(4);

test('HTML pasted into a gist line stays inside the gist, with the caret after the text', () => {
  const f = fixture(gist());
  const index = f.quill.getLength() - 1;
  // Copied web paragraphs often end with an extra block, which used to leave the quote below.
  f.quill.clipboard.onPaste({ index, length: 0 }, { html: '<p>Rebalance 是 <b>重新分配</b></p><br>', text: '' });
  assert.deepEqual(tail(f), [{ insert: '题目：是什么？' }, quote, { insert: 'Rebalance 是 ' }, { attributes: { bold: true }, insert: '重新分配' }, quote]);
  assert.equal(f.caret(), f.quill.getLength() - 1, 'the caret stays on the pasted gist line');

  const many = fixture(gist());
  many.quill.clipboard.onPaste({ index: many.quill.getLength() - 1, length: 0 }, { html: '<p>第一段</p><h2>小标题</h2><ul><li>一项</li></ul>', text: '' });
  assert.deepEqual(tail(many), [{ insert: '题目：是什么？' }, quote, { insert: '第一段' }, quote, { insert: '小标题' }, quote, { insert: '一项' }, quote]);
});

test('Markdown and plain-text pastes into a quote keep their lines quoted', () => {
  const markdown = fixture(gist());
  const index = markdown.quill.getLength() - 1;
  markdown.quill.clipboard.dangerouslyPasteHTML(index, '<p>主要解决 <strong>扩容</strong></p>\n<p>第二行</p>\n', 'user');
  assert.deepEqual(tail(markdown), [{ insert: '题目：是什么？' }, quote, { insert: '主要解决 ' }, { attributes: { bold: true }, insert: '扩容' }, quote, { insert: '第二行' }, quote]);
  assert.equal(markdown.caret(), markdown.quill.getLength() - 1);

  const text = fixture([{ insert: '前后' }, quote]);
  text.quill.clipboard.onPaste({ index: 1, length: 0 }, { text: 'a\nb\n' });
  assert.equal(text.quill.getText(), '前a\nb后\n');
  assert.deepEqual(text.ops().filter(op => op.insert === '\n'), [quote, quote]);
});

test('pastes outside quotes keep Quill behaviour', () => {
  const f = fixture([{ insert: '正文' }, { insert: '\n' }]);
  f.quill.clipboard.onPaste({ index: 2, length: 0 }, { html: '<h2>标题</h2><p>段落</p>', text: '' });
  assert.deepEqual(f.ops(), [{ insert: '正文标题' }, { attributes: { header: 2 }, insert: '\n' }, { insert: '段落\n' }]);

  const html = fixture([{ insert: '\n' }]);
  html.quill.clipboard.dangerouslyPasteHTML(0, '<blockquote>引用</blockquote>', 'user');
  assert.deepEqual(html.ops(), [{ insert: '引用' }, quote, { insert: '\n' }]);
});

// WKWebView (the desktop app) rejects navigator.clipboard.readText() from a keyboard shortcut, which made
// Cmd+Shift+V always fail with 「无法读取剪贴板」. The desktop host reads the plain text instead.
test('Cmd+Shift+V pastes plain text read by the desktop host', async () => {
  const errors = [];
  const f = fixture([{ insert: '正文\n' }], message => errors.push(message));
  let hostReads = 0;
  f.window.memoKeepDesktop = { readClipboardText: async () => { hostReads++; return '第一行\r\n第二行'; } };
  f.quill.hasFocus = () => true;
  f.quill.getSelection = () => ({ index: 2, length: 0 });
  const event = f.window.document.createEvent('Event');
  event.initEvent('keydown', true, true);
  Object.assign(event, { key: 'v', code: 'KeyV', metaKey: true, shiftKey: true, ctrlKey: false, altKey: false, isComposing: false, repeat: false });
  f.quill.root.dispatchEvent(event);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(hostReads, 1);
  assert.deepEqual(errors, []);
  assert.deepEqual(f.ops(), [{ insert: '正文第一行\n第二行\n' }]);
});

// WKWebView has no native Cmd+Shift+V; plain inputs (memo title, AI input, search) get it from the shared fallback.
test('Cmd+Shift+V in a plain input pastes one line of host text; the Quill editor is not pasted twice', async () => {
  const f = fixture([{ insert: '正文\n' }]), doc = f.window.document;
  let hostReads = 0;
  f.window.memoKeepDesktop = { readClipboardText: async () => { hostReads++; return '第一行\r\n第二行'; } };
  const input = doc.createElement('input');
  input.value = '标题：';
  doc.body.appendChild(input);
  let inserted = null;
  input.selectionStart = input.selectionEnd = 3;
  input.setRangeText = text => { inserted = text; };
  f.window.InputEvent = class extends f.window.Event { constructor(type, init) { super(type, init); } };
  doc.execCommand = () => false;
  Object.defineProperty(doc, 'activeElement', { configurable: true, get: () => input });
  const press = target => {
    const event = doc.createEvent('Event');
    event.initEvent('keydown', true, true);
    Object.assign(event, { key: 'V', code: 'KeyV', metaKey: true, shiftKey: true, ctrlKey: false, altKey: false, isComposing: false, repeat: false });
    target.dispatchEvent(event);
    return event;
  };
  assert.equal(press(input).defaultPrevented, true);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(hostReads, 1);
  assert.equal(inserted, '第一行 第二行');

  input.readOnly = true;
  assert.equal(press(input).defaultPrevented, false, 'read-only fields keep the default behaviour');
  Object.defineProperty(doc, 'activeElement', { configurable: true, get: () => f.quill.root });
  f.quill.hasFocus = () => true;
  f.quill.getSelection = () => ({ index: 2, length: 0 });
  press(f.quill.root);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(hostReads, 2, 'the editor handles its own paste; the fallback skips it');
  assert.deepEqual(f.ops(), [{ insert: '正文第一行\n第二行\n' }]);
});
