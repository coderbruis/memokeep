const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const domino = require('@mixmark-io/domino');

const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// The pinned timer never becomes key, so WebKit sends it no mouse moves while another app is active.
// Hover and tooltips must follow the cursor position polled from the host instead.
async function fixture() {
  const window = domino.createWindow(source('web/pomodoro-float.html').replace(/<script[\s\S]*?<\/script>/g, ''), 'http://localhost/');
  const document = window.document;
  if (!Object.getOwnPropertyDescriptor(window.Element.prototype, 'dataset')) Object.defineProperty(window.Element.prototype, 'dataset', { get() {
    const element = this, name = key => `data-${String(key).replace(/[A-Z]/g, char => '-' + char.toLowerCase())}`;
    return new Proxy({}, { get: (_, key) => element.getAttribute(name(key)) ?? undefined, set: (_, key, value) => { element.setAttribute(name(key), value); return true; } });
  } });
  window.Element.prototype.append ||= function (...nodes) { nodes.forEach(node => this.appendChild(typeof node === 'string' ? document.createTextNode(node) : node)); };
  let cursor = null;
  const at = { x: 0, y: 0 };
  document.elementFromPoint = (x, y) => cursor && x === at.x && y === at.y ? document.querySelector(cursor) : null;
  window.Element.prototype.getBoundingClientRect = () => ({ left: 200, top: 40, right: 230, bottom: 70, width: 30, height: 30 });
  for (const [name, value] of [['offsetWidth', 60], ['offsetHeight', 24], ['clientWidth', 398]]) Object.defineProperty(window.HTMLElement.prototype, name, { get: () => value, configurable: true });
  let grant = 0;
  const timers = new Set();
  const context = vm.createContext({ window, document, console, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    setTimeout, clearTimeout, setInterval: (fn, ms) => { const id = setInterval(fn, ms); timers.add(id); return id; } });
  window.CustomEvent = context.CustomEvent;
  vm.runInContext(source('web/domain/pomodoro.js'), context);
  window.MemoKeepPomodoro = context.MemoKeepPomodoro;
  const P = context.MemoKeepPomodoro, settings = { ...P.normalizeSettings(P.DEFAULTS), pinned: true, floatSize: 'pill' };
  const state = P.snapshot(P.initialState(settings), settings, Date.now());
  window.memoKeepDesktop = {
    read: async () => ({ plans: [], focusSessions: [] }),
    pomodoro: { get: async () => state, onState() {}, command: async () => {},
      getFloatPointer: async () => ({ pointer: cursor ? { ...at } : null, headroom: grant }) },
  };
  vm.runInContext(source('web/pomodoro-float.js'), context);
  await wait(20);
  return { document, timers, grantHeadroom(value) { grant = value; }, point(selector, x, y) { cursor = selector; Object.assign(at, { x, y }); }, leave() { cursor = null; } };
}

test('hover and the function name follow the polled cursor over the pinned timer', async () => {
  const f = await fixture();
  try {
    const tip = f.document.querySelector('.tip');
    assert.equal(tip.hidden, true);
    f.point('[data-cmd="colors"]', 210, 30);
    await wait(250);
    const palette = f.document.querySelector('[data-cmd="colors"]');
    assert.equal(palette.classList.contains('hover'), true, 'the hovered icon gets the hover style');
    assert.deepEqual([tip.hidden, tip.textContent], [false, '背景颜色']);

    f.point('[data-cmd="start"]', 150, 30);
    await wait(250);
    assert.equal(palette.classList.contains('hover'), false);
    assert.equal(f.document.querySelector('[data-cmd="start"]').classList.contains('hover'), true);
    assert.equal(tip.textContent, '开始专注');

    f.leave();
    await wait(250);
    assert.equal(f.document.querySelectorAll('.hover').length, 0);
    assert.equal(tip.hidden, true, 'leaving the window hides the tooltip');
  } finally { for (const id of f.timers) clearInterval(id); }
});

test('hover styles cover the class used while the timer is in the background', () => {
  const css = source('web/pomodoro-float.css');
  assert.match(css, /\.float \{[^}]*bottom: 8px;[^}]*height: min\(50px/, 'laid out from the bottom, under the transparent room for tooltips');
  for (const selector of ['.ib:is(:hover, .hover)', '.sw:is(:hover, .hover)', '.card .acts button:is(:hover, .hover)']) assert.ok(css.includes(selector), selector);
});

test('with room above the timer the tooltip sits right above the hovered icon', async () => {
  const f = await fixture();
  try {
    const tip = f.document.querySelector('.tip');
    // At the top of the screen there is no room above: the tooltip keeps its side position.
    f.point('[data-cmd="colors"]', 210, 50);
    await wait(250);
    assert.deepEqual([tip.hidden, tip.style.top], [false, '43px']);
    f.grantHeadroom(30);
    f.leave();
    await wait(250);
    f.point('[data-cmd="colors"]', 210, 50);
    await wait(250);
    assert.deepEqual([tip.hidden, tip.style.left, tip.style.top], [false, '185px', '10px'], 'centred above the icon');
    f.leave();
    await wait(250);
    assert.equal(tip.hidden, true);
  } finally { for (const id of f.timers) clearInterval(id); }
});
