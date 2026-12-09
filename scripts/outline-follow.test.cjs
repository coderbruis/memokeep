const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const domino = require('@mixmark-io/domino');

// The outline follows reading (design/prototype/outline-follow-20261126.html, version A): the current
// section is the last heading above the reading line, a quarter down the visible area under the toolbar.
const NOTE = [[1, '总览'], [2, '一、基础'], [3, '甲'], [3, '乙'], [2, '二、进阶'], [3, '丙'], [3, '丁']];

function harness() {
  const window = domino.createWindow(`<div id="view"><div class="toolbar"></div><div class="ql-editor">${NOTE.map(([level, text]) => `<h${level}>${text}</h${level}><p>正文</p>`).join('')}</div>
    <aside class="panel"><div id="list"></div></aside></div>`);
  const document = window.document, proto = window.Element.prototype;
  proto.append ||= function (...nodes) { for (const node of nodes) this.appendChild(node); };
  proto.replaceChildren ||= function (...nodes) { while (this.firstChild) this.removeChild(this.firstChild); this.append(...nodes); };
  proto.toggleAttribute ||= function (name, force) { if (force ?? !this.hasAttribute(name)) this.setAttribute(name, ''); else this.removeAttribute(name); };
  proto.matches ||= () => false;
  if (!Object.getOwnPropertyDescriptor(proto, 'dataset')) Object.defineProperty(proto, 'dataset', { get() {
    const element = this;
    return new Proxy({}, { get: (_, key) => element.getAttribute('data-' + String(key).replace(/[A-Z]/g, c => '-' + c.toLowerCase())) ?? undefined,
      set: (_, key, value) => { element.setAttribute('data-' + String(key).replace(/[A-Z]/g, c => '-' + c.toLowerCase()), value); return true; } });
  } });
  for (const list of [document.querySelectorAll('*'), document.body.children]) Object.getPrototypeOf(list)[Symbol.iterator] ||= Array.prototype[Symbol.iterator];
  // Layout: headings 300px apart; the visible area runs from 100 (toolbar bottom) to 900, so the reading line sits at 300.
  const headings = [...document.querySelectorAll('h1, h2, h3')];
  const view = document.querySelector('#view'), list = document.querySelector('#list');
  let scroll = 0, scrollHeight = 5000;
  Object.defineProperties(view, { scrollTop: { get: () => scroll, set: value => { scroll = value; } }, clientHeight: { value: 900 }, scrollHeight: { get: () => scrollHeight } });
  Object.defineProperty(list, 'clientHeight', { value: 0 });
  proto.getBoundingClientRect = function () {
    if (this === view) return { top: 0, bottom: 900, height: 900 };
    if (this.className === 'toolbar') return { top: 0, bottom: 100, height: 100 };
    const index = headings.indexOf(this);
    if (index >= 0) { const top = 200 + index * 300 - scroll; return this.hidden ? { top: 0, bottom: 0, height: 0 } : { top, bottom: top + 30, height: 30 }; }
    return { top: 0, bottom: 0, height: 0 };
  };
  const frames = [], timers = [];
  const env = { window: { document, requestAnimationFrame: callback => { frames.push(callback); return frames.length; }, cancelAnimationFrame() {}, Quill: { find: () => null } },
    setTimeout: callback => { timers.push(callback); return timers.length; }, clearTimeout() {} };
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/editor/features/outline.js'), 'utf8'), context);
  const session = { richEditor: { root: document.querySelector('.ql-editor'), selection: {}, getSelection: () => null }, outlineList: list,
    outlinePanel: document.querySelector('.panel'), noteScrollViewport: view, richToolbar: document.querySelector('.toolbar'),
    editorMode: 'note', collapsedOutlineHeadings: new Set(), outlineScrollFrame: null, outlineJumpIndex: null };
  const features = {};
  Object.assign(features, context.MemoKeepShell.createEditorOutline({ state: {}, config: {}, actions: {}, env, session, features }));
  features.renderNoteOutline();
  const active = () => list.querySelector('.note-outline-item.active .note-outline-link')?.textContent;
  const trail = () => Array.from(list.querySelectorAll('.note-outline-item.trail .note-outline-link'), node => node.textContent);
  return { features, session, headings, view, list, active, trail,
    scrollTo(value) { scroll = value; features.scheduleOutlineFromScroll(); frames.splice(0).forEach(callback => callback()); },
    settle() { timers.splice(0).forEach(callback => callback()); }, setScrollHeight(value) { scrollHeight = value; } };
}

test('the current section follows the reading line and lights its parent chain', () => {
  const h = harness();
  h.scrollTo(0);
  assert.equal(h.active(), '总览', 'before the first heading crosses the line, the first heading is current');
  h.scrollTo(1050); // 丙 (index 5) at 200 + 1500 - 1050 = 650; 二、进阶 at 350 is still below the line; 乙 at 50
  assert.equal(h.active(), '乙');
  assert.deepEqual(h.trail(), ['总览', '一、基础']);
  h.scrollTo(1200); // 二、进阶 at 200
  assert.equal(h.active(), '二、进阶');
  assert.deepEqual(h.trail(), ['总览']);
  assert.equal(h.list.querySelector('.active .note-outline-link').getAttribute('aria-current'), 'location');
});

test('at the bottom the last heading is current, and hidden headings are skipped', () => {
  const h = harness();
  h.setScrollHeight(1500 + 900);
  h.scrollTo(1500);
  assert.equal(h.active(), '丁');
  h.setScrollHeight(5000);
  h.headings[3].hidden = true; // 乙 folded away
  h.scrollTo(1000);
  assert.equal(h.active(), '甲');
});

test('a heading collapsed out of the outline is shown through its visible parent', () => {
  const h = harness();
  h.session.collapsedOutlineHeadings.add(h.headings[1]);
  h.features.renderNoteOutline();
  h.scrollTo(700); // 乙 is current but its row is collapsed under 一、基础
  assert.equal(h.active(), '一、基础');
});

test('clicking an outline item keeps it current through the smooth scroll', () => {
  const h = harness();
  h.view.scrollTo = () => {}; h.view.addEventListener ||= () => {};
  h.scrollTo(0);
  h.features.jumpToOutlineHeading(5);
  assert.equal(h.active(), '丙');
  h.scrollTo(400); // midway through the animation another heading crosses the line
  assert.equal(h.active(), '丙');
  h.settle();
  h.scrollTo(1408); // landed: 丙 sits 8px above the line (200 + 1500 - 1408 = 292)
  assert.equal(h.active(), '丙');
});

// A pinned outline is position: sticky. Until the note scrolls far enough (and in WebKit, whose sticky
// reference differs), it sits lower than the sticky top; the list height must follow where the panel
// really is and stop at the visible bottom (the window or the scroll area, whichever is higher).
test('the pinned outline list fits between the panel and the visible bottom', () => {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/editor/features/outline.js'), 'utf8'), context);
  const rect = (top, bottom) => () => ({ top, bottom, left: 0, right: 1000, height: bottom - top });
  const vars = {};
  const session = {
    editorMode: 'note', outlinePinned: true,
    noteScrollViewport: { getBoundingClientRect: rect(48, 900), scrollHeight: 4000, clientHeight: 852, scrollTop: 0, querySelector: () => null },
    richWorkspace: { isConnected: true, getBoundingClientRect: rect(60, 4000) },
    outlineHoverTarget: { isConnected: true, offsetHeight: 40, style: {} },
    backToTopButton: { style: {} },
    richToolbar: { getBoundingClientRect: rect(48, 95) },
    outlinePanel: { getBoundingClientRect: rect(200, 700), style: { setProperty: (name, value) => { vars[name] = value; } } }
  };
  const env = { window: { innerWidth: 1400, innerHeight: 820 } };
  const features = context.MemoKeepShell.createEditorOutline({ state: {}, config: {}, actions: {}, env, session, features: {} });
  features.positionOutlineHoverTarget();
  // window bottom 820 - 18 = 802; the panel really starts at 200: 802 - 200 - 48 header = 554
  assert.equal(vars['--note-outline-list-height'], '554px');
  session.outlinePinned = false; // the floating preview is placed at the sticky top itself (95 + 18)
  features.positionOutlineHoverTarget();
  assert.equal(vars['--note-outline-list-height'], `${802 - 113 - 48}px`);
});

test('the header button collapses every heading with children, then expands them all again', () => {
  const h = harness();
  const fold = h.list.ownerDocument.createElement('button');
  h.session.outlineFold = fold;
  h.session.outlineRendered = null;
  h.features.renderNoteOutline();
  const shown = () => Array.from(h.list.querySelectorAll('.note-outline-link'), node => node.textContent);
  assert.equal(fold.hidden, false, 'shown when some heading has children');
  assert.equal(fold.title, '全部收起');
  h.features.toggleAllOutline();
  assert.deepEqual(shown(), ['总览'], 'everything under the top heading folds away');
  assert.equal(fold.title, '全部展开');
  h.features.toggleAllOutline();
  assert.deepEqual(shown(), NOTE.map(([, text]) => text));
  assert.equal(fold.title, '全部收起');
  // One section folded by hand: the button expands rather than collapsing the rest.
  h.list.querySelector('.note-outline-toggle[aria-label*="一、基础"]').onclick();
  assert.equal(fold.title, '全部展开');
  h.features.toggleAllOutline();
  assert.deepEqual(shown(), NOTE.map(([, text]) => text));
});
