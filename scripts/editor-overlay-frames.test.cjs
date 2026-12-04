const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const domino = require('@mixmark-io/domino');

// Opening a note inserts the whole document at once. Overlay controls (heading folds, gist tools, diagram
// toggles) must not measure positions while binding: every synchronous read made the browser lay out the
// whole page again before the first paint. They measure once, in the next frame.
function harness(file, markup) {
  const window = domino.createWindow(`<form><div id="column"><div id="noteRichEditor"><div class="ql-editor">${markup}</div></div></div></form>`);
  const document = window.document, root = document.querySelector('.ql-editor'), column = document.querySelector('#column');
  // domino lacks a few newer DOM helpers the modules use.
  const proto = window.Element.prototype;
  proto.append ||= function (...nodes) { for (const node of nodes) this.appendChild(typeof node === 'string' ? document.createTextNode(node) : node); };
  proto.prepend ||= function (...nodes) { for (const node of nodes.reverse()) this.insertBefore(node, this.firstChild); };
  proto.replaceChildren ||= function (...nodes) { while (this.firstChild) this.removeChild(this.firstChild); this.append(...nodes); };
  proto.toggleAttribute ||= function (name, force) { const on = force ?? !this.hasAttribute(name); if (on) this.setAttribute(name, ''); else this.removeAttribute(name); return on; };
  for (const Collection of [Object.getPrototypeOf(root.children), Object.getPrototypeOf(document.querySelectorAll('*'))]) Collection[Symbol.iterator] ||= Array.prototype[Symbol.iterator];
  let reads = 0;
  const rect = () => { reads++; return { left: 0, top: 0, right: 600, bottom: 20, width: 600, height: 20 }; };
  window.Element.prototype.getBoundingClientRect = rect;
  window.Element.prototype.getClientRects = () => [rect()];
  for (const name of ['offsetWidth', 'offsetHeight']) Object.defineProperty(window.Element.prototype, name, { configurable: true, get() { reads++; return 600; } });
  if (!Object.getOwnPropertyDescriptor(window.Element.prototype, 'dataset')) Object.defineProperty(window.Element.prototype, 'dataset', { get() {
    const element = this;
    return new Proxy({}, { get: (_, key) => element.getAttribute('data-' + String(key).replace(/[A-Z]/g, c => '-' + c.toLowerCase())) ?? undefined,
      set: (_, key, value) => { element.setAttribute('data-' + String(key).replace(/[A-Z]/g, c => '-' + c.toLowerCase()), value); return true; } });
  } });
  const frames = [];
  const Observer = class { observe() {} disconnect() {} };
  const quill = { root, on() {}, off() {}, isEnabled: () => false, history: { ignoreChange: false }, getSelection: () => null };
  const context = vm.createContext({ window, document, console, CustomEvent: window.CustomEvent || class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    MutationObserver: Observer, ResizeObserver: Observer, Element: window.Element, Node: window.Node,
    getComputedStyle: () => ({ lineHeight: '24px', overflowY: 'auto' }), localStorage: { getItem: () => null, setItem() {} },
    requestAnimationFrame: callback => { frames.push(callback); return frames.length; }, cancelAnimationFrame() {},
    setTimeout: () => 1, clearTimeout() {}, requestIdleCallback: () => 1, cancelIdleCallback() {} });
  window.dispatchEvent ||= () => true;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../web', file), 'utf8'), context);
  return { context, quill, root, column, document, frames, get reads() { return reads; }, flush() { frames.splice(0).forEach(callback => callback()); } };
}

const NOTE = '<h2>一</h2><blockquote>[!要点]</blockquote><blockquote>要点内容</blockquote><p>正文</p><h2>二</h2><p>正文</p>';

test('heading folds are built while binding and positioned in the next frame', () => {
  const h = harness('note-heading-fold.js', NOTE);
  let layouts = 0;
  h.context.bindNoteHeadingFold(h.quill, h.column, () => { layouts++; });
  assert.equal(h.column.querySelectorAll('.note-heading-toggle').length, 2);
  assert.deepEqual([h.reads, layouts], [0, 0]);
  h.flush();
  assert.ok(h.reads > 0);
  assert.equal(h.column.querySelector('.note-heading-toggle').style.top, '0px');
});

test('gist marks are applied while binding and the tools are positioned in the next frame', () => {
  const h = harness('note-gist.js', NOTE);
  let layouts = 0;
  h.context.bindNoteGist(h.quill, h.column, { onLayout: () => { layouts++; } });
  assert.match(h.root.children[1].getAttribute('data-gist'), /marker/, 'marks take part in the first layout');
  assert.deepEqual([h.reads, layouts], [0, 0]);
  h.flush();
  assert.ok(h.reads > 0);
});

test('diagram toggles shown on open are positioned in the next frame', () => {
  const h = harness('diagram-preview.js', '<div class="ql-code-block-container"><div class="ql-code-block" data-language="mermaid">graph TD; A--&gt;B</div></div>');
  h.context.renderPreviewDiagrams = async () => {};
  h.context.bindEditorDiagramPreview(h.root, h.column, {});
  assert.equal(h.column.querySelectorAll('.note-diagram-toggle-host').length, 1);
  assert.equal(h.reads, 0);
  h.flush();
  assert.ok(h.reads > 0);
});

// WebKit (the desktop app) moved a Chinese IME composition out of the gist box when the empty line's
// rendering changed at compositionstart (its ::before placeholder was hidden). The placeholder now lives
// in the overlay layer, so composing never changes the line, its attributes or any ancestor's classes.
test('the empty-gist placeholder is an overlay and composing never touches the editor', () => {
  const h = harness('note-gist.js', '<h2>标题</h2><blockquote>[!要点]</blockquote><blockquote><br></blockquote><p>正文</p>');
  h.quill.isEnabled = () => true;
  h.context.getComputedStyle = () => ({ lineHeight: '24px', overflowY: 'auto', borderLeftWidth: '4px', paddingLeft: '14px', paddingTop: '3px', font: '15px sans-serif' });
  h.context.bindNoteGist(h.quill, h.column, {});
  h.flush();
  const line = h.root.children[2], hint = () => h.column.querySelector('.note-gist-placeholder');
  assert.doesNotMatch(line.getAttribute('data-gist'), /placeholder/, 'nothing is drawn inside the editor line');
  assert.equal(hint().hidden, false);
  assert.equal(hint().style.left, '18px');
  const writes = [], columnClass = h.column.className;
  for (const node of Array.from(h.root.children)) for (const name of ['setAttribute', 'removeAttribute', 'toggleAttribute']) {
    const original = node[name].bind(node); node[name] = (...args) => { writes.push([node.tagName, name, args[0]]); return original(...args); };
  }
  const fire = type => { const event = h.document.createEvent('Event'); event.initEvent(type, true, true); h.root.dispatchEvent(event); };
  fire('compositionstart');
  assert.equal(hint().hidden, true, 'the hint is hidden from the overlay');
  assert.equal(h.column.className, columnClass, 'no ancestor class changes restyle the composing line');
  h.context.window.MemoKeepNoteGist.refresh(); h.flush(); // a refresh requested mid-composition waits
  assert.deepEqual(writes, []);
  line.textContent = '在';
  fire('compositionend');
  assert.deepEqual(writes, [], 'nothing is rewritten synchronously at compositionend either');
  h.flush();
  assert.equal(hint().hidden, true, 'a written gist has no hint');
  assert.match(line.getAttribute('data-gist'), /line/);
});

// 同样的问题出现在普通引用：「> 」建出空引用后，提示「引用」以前是 blockquote::after，
// 输入法一组字它就消失，WebKit 把字挤出引用、光标跳走、引用也没了。现在也放在浮层里。
test('the empty-quote placeholder is an overlay and composing never touches the quote', () => {
  const h = harness('note-gist.js', '<h2>标题</h2><p>正文</p><blockquote><br></blockquote><p>后面</p>');
  h.quill.isEnabled = () => true;
  h.document.createRange = () => ({ selectNodeContents() {}, getClientRects: () => [] });
  h.context.getComputedStyle = () => ({ lineHeight: '24px', overflowY: 'auto', borderLeftWidth: '0px', paddingLeft: '16px', paddingTop: '1px', font: '15px sans-serif' });
  h.context.bindNoteGist(h.quill, h.column, {});
  h.flush();
  const line = h.root.children[2], hint = () => h.column.querySelector('.note-gist-placeholder');
  assert.equal(line.getAttribute('data-quote'), 'solo');
  assert.equal(line.getAttribute('data-gist'), null);
  assert.equal(hint().textContent, '引用');
  assert.equal(hint().hidden, false);
  assert.equal(hint().style.left, '16px');
  const writes = [];
  for (const node of Array.from(h.root.children)) for (const name of ['setAttribute', 'removeAttribute', 'toggleAttribute']) {
    const original = node[name].bind(node); node[name] = (...args) => { writes.push([node.tagName, name, args[0]]); return original(...args); };
  }
  const fire = type => { const event = h.document.createEvent('Event'); event.initEvent(type, true, true); h.root.dispatchEvent(event); };
  fire('compositionstart');
  assert.equal(hint().hidden, true);
  h.context.window.MemoKeepNoteGist.refresh(); h.flush();
  assert.deepEqual(writes, [], 'the quote line is not touched while composing');
  line.textContent = '引';
  fire('compositionend');
  assert.deepEqual(writes, []);
  h.flush();
  assert.equal(hint().hidden, true, 'a written quote has no hint');
  assert.equal(line.getAttribute('data-quote'), 'solo', 'the line is still a quote');
});

test('the gist hint and the empty-quote hint can show together', () => {
  const h = harness('note-gist.js', '<h2>标题</h2><blockquote>[!要点]</blockquote><blockquote><br></blockquote><p>正文</p><blockquote><br></blockquote>');
  h.quill.isEnabled = () => true;
  h.context.getComputedStyle = () => ({ lineHeight: '24px', overflowY: 'auto', borderLeftWidth: '0px', paddingLeft: '16px', paddingTop: '1px', font: '15px sans-serif' });
  h.context.bindNoteGist(h.quill, h.column, {});
  h.flush();
  const shown = Array.from(h.column.querySelectorAll('.note-gist-placeholder')).filter(hint => !hint.hidden).map(hint => hint.textContent);
  assert.deepEqual(shown, ['写下要点；想自己出题，第一行写「题目：……」', '引用']);
});
