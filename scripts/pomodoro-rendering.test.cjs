const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createWindow } = require('@mixmark-io/domino');
const { patchBrowserPopovers } = require('./shell-fixture.cjs');
const P = require('../web/domain/pomodoro.js');
const Plans = require('../web/domain/plans.js');

async function fixture() {
  const window = createWindow('<button id="pomodoroPill"></button><div id="pomodoroPanel" popover></div><section id="homeView" class="hidden"></section>');
  const document = window.document;
  if (!Object.getOwnPropertyDescriptor(window.Element.prototype, 'dataset')) Object.defineProperty(window.Element.prototype, 'dataset', { get() {
    const node = this;
    return new Proxy({}, {
      get: (_, key) => node.getAttribute('data-' + String(key).replace(/[A-Z]/g, letter => '-' + letter.toLowerCase())),
      set: (_, key, value) => { node.setAttribute('data-' + String(key).replace(/[A-Z]/g, letter => '-' + letter.toLowerCase()), value); return true; }
    });
  } });
  patchBrowserPopovers(window, document);
  let at = Date.parse('2026-11-22T10:00:00Z'), tick, listener, statisticsCalls = 0;
  const settings = P.normalizeSettings({});
  let current = P.snapshot(P.start(P.initialState(settings), settings, at, { planId: 'plan', sessionId: 'session' }), settings, at);
  window.memoKeepDesktop = { pomodoro: {
    get: async () => current,
    command: async () => current,
    onState: callback => { listener = callback; }
  } };
  window.setInterval = callback => { tick = callback; return 1; };
  const context = vm.createContext({
    Date: class extends Date { static now() { return at; } },
    MemoKeepPlans: Plans,
    MemoKeepPomodoro: { ...P,
      minutesByDay: (...args) => { statisticsCalls++; return P.minutesByDay(...args); },
      totalMinutes: (...args) => { statisticsCalls++; return P.totalMinutes(...args); }
    }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/shell/pomodoro.js'), 'utf8'), context);
  const data = { focusSessions: [], plans: [{ id: 'plan', name: '学习', startDate: '2026-11-01' }, { id: 'other', name: '其他', startDate: '2026-11-01' }] };
  const api = context.MemoKeepShell.createPomodoroFeatures({
    state: { persistence: { data } },
    config: { $: selector => document.querySelector(selector), now: () => at },
    actions: { escapeHtml: value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;') },
    env: { window }
  });
  api.bindPomodoro();
  await Promise.resolve();
  api.openPomodoro();
  return { api, document, data,
    get statisticsCalls() { return statisticsCalls; },
    get state() { return current; },
    tick(ms = 1000) { at += ms; tick(); },
    emit(next, event) { current = next; listener({ state: next, event }); }
  };
}

test('clock ticks retain panel controls and focus without recomputing focus history', async () => {
  const h = await fixture(), panel = h.document.querySelector('#pomodoroPanel');
  panel.querySelector('[data-pomodoro="settings"]').click();
  const select = panel.querySelector('[data-pomodoro-plan]'), toggle = panel.querySelector('[data-pomodoro-switch]');
  const pill = h.document.querySelector('#pomodoroPill'), pillChild = pill.firstElementChild;
  const beforeOffset = Number(panel.querySelector('.fg').getAttribute('stroke-dashoffset'));
  // Domino leaves focus() unimplemented; track the focused node and its connection.
  let focused;
  Object.defineProperty(h.document, 'activeElement', { get: () => focused && h.document.contains(focused) ? focused : h.document.body });
  Object.defineProperty(select, 'focus', { value: () => { focused = select; } });
  select.value = 'other';
  select.focus();
  const calls = h.statisticsCalls;
  for (let i = 0; i < 60; i++) h.tick();
  assert.ok(panel.querySelector('[data-pomodoro-plan]') === select, 'The plan select must keep its identity');
  assert.equal(select.value, 'other', 'A pending native select interaction must survive clock ticks');
  assert.ok(h.document.activeElement === select, 'The focused select must stay in the document');
  assert.ok(panel.querySelector('[data-pomodoro-switch]') === toggle, 'Settings controls must keep their identity');
  assert.ok(pill.firstElementChild === pillChild, 'The pill ring must keep its identity');
  assert.equal(h.statisticsCalls, calls, 'Clock-only updates must not rescan focus history');
  assert.equal(panel.querySelector('.pomodoro-dial b').textContent, '24:00');
  assert.equal(pill.querySelector('b').textContent, '24:00');
  assert.match(panel.querySelector('.pomodoro-dial').getAttribute('aria-label'), /剩余 24:00/);
  assert.match(pill.getAttribute('aria-label'), /剩余 24:00/);
  assert.ok(Number(panel.querySelector('.fg').getAttribute('stroke-dashoffset')) < beforeOffset);
});

test('native state changes still rebuild controls for phase, pause, settings and idle transitions', async () => {
  const h = await fixture(), panel = h.document.querySelector('#pomodoroPanel');
  const before = panel.querySelector('[data-pomodoro-plan]');
  const settings = { ...h.state.settings, focus: 45 };
  h.emit({ ...h.state, phase: 'break', long: true, totalMs: 15 * P.MINUTE, leftMs: 15 * P.MINUTE,
    endsAt: Date.parse('2026-11-22T10:15:00Z'), settings }, { type: 'focus-complete', session: {} });
  assert.ok(panel.querySelector('[data-pomodoro-plan]') !== before);
  assert.ok(panel.querySelector('[data-pomodoro="skip"]'));
  assert.match(panel.querySelector('.pomodoro-dial').getAttribute('aria-label'), /^长休息中/);
  assert.match(panel.querySelector('.pomodoro-phases').textContent, /专注 45 分钟/);
  assert.ok(h.document.querySelector('#pomodoroPill').classList.contains('break'));
  h.tick();
  assert.equal(panel.querySelector('.pomodoro-dial b').textContent, '14:59');
  h.emit({ ...h.state, running: false, endsAt: null, leftMs: 12 * P.MINUTE });
  const paused = panel.innerHTML;
  assert.ok(panel.querySelector('[data-pomodoro="resume"]'));
  h.tick();
  assert.equal(panel.innerHTML, paused);
  h.emit(P.snapshot(P.initialState(settings), settings, Date.now()));
  assert.ok(panel.querySelector('[data-pomodoro="start"]'));
  assert.ok(!panel.querySelector('[data-pomodoro="skip"]'));
  assert.match(h.document.querySelector('#pomodoroPill').textContent, /今天/);
});

test('closed panels receive no DOM mutations or history scans during ticks', async () => {
  const h = await fixture(), panel = h.document.querySelector('#pomodoroPanel');
  panel.hidePopover();
  const before = panel.innerHTML, calls = h.statisticsCalls;
  h.tick();
  assert.equal(panel.innerHTML, before);
  assert.equal(h.statisticsCalls, calls);
  assert.equal(h.document.querySelector('#pomodoroPill b').textContent, '24:59');
});

test('open panels refresh after data changes and day rollover while ordinary ticks remain cheap', async () => {
  const h = await fixture(), panel = h.document.querySelector('#pomodoroPanel');
  h.data.plans = [...h.data.plans, { id: 'future', name: '新计划', startDate: '2026-11-23' }];
  h.tick();
  assert.ok(!panel.querySelector('option[value="future"]'));
  const afterPlans = h.statisticsCalls;
  h.tick();
  assert.equal(h.statisticsCalls, afterPlans);
  const calls = h.statisticsCalls;
  h.data.focusSessions = [{ id: 'focus', planId: 'plan', minutes: 25, startedAt: '2026-11-22T09:00:00Z' }];
  h.tick();
  assert.ok(h.statisticsCalls > calls);
  assert.match(panel.querySelector('.pomodoro-today').textContent, /25 分钟/);
  h.data.plans = h.data.plans.map(plan => plan.id === 'plan' ? { ...plan, name: '已重命名' } : plan);
  h.tick();
  assert.match(panel.querySelector('option[value="plan"]').textContent, /已重命名/);
  assert.equal(h.document.querySelector('.pomodoro-pill-label').textContent, '已重命名');
  h.data.plans[0].name = '就地更新';
  h.api.renderPomodoroPill();
  h.tick();
  assert.equal(panel.querySelector('option[value="plan"]').textContent, '就地更新');
  h.data.plans.push({ id: 'added', name: '新增计划', startDate: '2026-11-22' });
  h.tick();
  assert.ok(panel.querySelector('option[value="added"]'));
  const oldSelect = panel.querySelector('[data-pomodoro-plan]');
  h.tick(24 * 60 * P.MINUTE);
  assert.ok(panel.querySelector('[data-pomodoro-plan]') !== oldSelect);
  assert.ok(panel.querySelector('option[value="future"]'));
  assert.match(panel.querySelector('.pomodoro-today').textContent, /今天专注 0 分钟/);
});
