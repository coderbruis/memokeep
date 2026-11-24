const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const domino = require('@mixmark-io/domino');

const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// Real Quill in Domino. Input methods in WebKit can commit the space without a usable
// keydown (keyCode 229), so these edits arrive only as user text changes.
function fixture() {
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
  window.setTimeout = setTimeout; window.clearTimeout = clearTimeout;
  const Observer = class { observe() {} disconnect() {} takeRecords() { return []; } };
  const context = vm.createContext({ window, self: window, document: window.document,
    navigator: { platform: 'MacIntel', userAgent: 'node' }, MutationObserver: Observer,
    Node: window.Node, HTMLElement: window.HTMLElement, Element: window.Element, Text: window.Text,
    getComputedStyle: () => ({ getPropertyValue: () => '' }), setTimeout, clearTimeout, console });
  vm.runInContext(source('web/vendor/quill/quill.js'), context);
  vm.runInContext(source('web/note-markdown-shortcuts.js'), context);
  const quill = new window.Quill('#editor', { modules: { toolbar: false, keyboard: { bindings: context.createNoteMarkdownBindings() } }, theme: null });
  const dispose = context.bindNoteMarkdownInputRules(quill);
  const type = async text => { for (const char of text) quill.insertText(quill.getLength() - 1, char, 'user'); await wait(5); };
  const ops = () => JSON.parse(JSON.stringify(quill.getContents().ops));
  return { quill, type, ops, dispose };
}

test('a space committed by an input method still turns line-start markers into blocks', async () => {
  for (const [typed, expected] of [
    ['# 1', [{ insert: '1' }, { attributes: { header: 1 }, insert: '\n' }]],
    ['### 标题', [{ insert: '标题' }, { attributes: { header: 3 }, insert: '\n' }]],
    ['> 引用', [{ insert: '引用' }, { attributes: { blockquote: true }, insert: '\n' }]],
    ['- 项目', [{ insert: '项目' }, { attributes: { list: 'bullet' }, insert: '\n' }]],
    ['1. 第一', [{ insert: '第一' }, { attributes: { list: 'ordered' }, insert: '\n' }]],
    ['[x] 完成', [{ insert: '完成' }, { attributes: { list: 'checked' }, insert: '\n' }]],
  ]) {
    const f = fixture();
    await f.type(typed);
    assert.deepEqual(f.ops(), expected, typed);
    f.dispose();
  }
});

test('markers mid-line, inside headings, code blocks or API edits stay literal', async () => {
  const midLine = fixture();
  await midLine.type('a # b');
  assert.deepEqual(midLine.ops(), [{ insert: 'a # b\n' }]);

  const heading = fixture();
  heading.quill.setContents([{ insert: '#' }, { attributes: { header: 2 }, insert: '\n' }], 'api');
  await heading.type(' x');
  assert.deepEqual(heading.ops(), [{ insert: '# x' }, { attributes: { header: 2 }, insert: '\n' }]);

  const code = fixture();
  code.quill.setContents([{ insert: '#' }, { attributes: { 'code-block': 'plain' }, insert: '\n' }], 'api');
  await code.type(' x');
  assert.equal(code.quill.getText(), '# x\n');

  const api = fixture();
  api.quill.insertText(0, '# 1', 'api');
  await wait(5);
  assert.deepEqual(api.ops(), [{ insert: '# 1\n' }], 'programmatic content is not reinterpreted');
});

test('one undo after the fallback conversion restores the literal Markdown', async () => {
  const f = fixture();
  await f.type('# ');
  assert.deepEqual(f.ops(), [{ attributes: { header: 1 }, insert: '\n' }]);
  f.quill.history.undo();
  assert.equal(f.quill.getText(), '# \n');
  f.dispose();
  await f.type(' ');
  assert.equal(f.quill.getText(), '#  \n', 'a disposed editor no longer converts');
});
