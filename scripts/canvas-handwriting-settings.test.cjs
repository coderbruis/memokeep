const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function toolbar(saved, supported = true) {
  const context = vm.createContext({});
  for (const file of ['tools', 'canvas-toolbar']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas', file + '.js'), 'utf8'), context);
  }
  const api = context.MemoKeepCanvas;
  const fonts = [{ id: 'hand', name: '手写体' }, { id: 'serif', name: '衬线体' }];
  api.wordFonts = () => fonts;
  const nodes = new Map();
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector, {
      addEventListener(type, handler) { this[type] = handler; }, querySelectorAll: () => [],
    });
    return nodes.get(selector);
  };
  let pens = saved;
  const tools = api.mountToolbar({
    root: { querySelector: $ }, recognizeHandwriting: supported ? () => {} : undefined,
    readJson: (key, fallback) => key === 'memokeep.canvas.pens' ? structuredClone(pens) : fallback,
    writeJson(key, value) { assert.equal(key, 'memokeep.canvas.pens'); pens = structuredClone(value); },
  });
  const click = dataset => $('.mkc-natural-pages').click({ target: { closest: () => ({ dataset }) } });
  const input = (natural, value) => $('.mkc-natural-pages').input({ target: { dataset: { natural }, checked: value, value } });
  return { tools, input, click, saved: () => pens };
}

test('实时字迹美化只保留一个开关，兼容旧偏好，关闭后重开不擅自恢复', () => {
  const preset = { current: 'ballpoint', ballpoint: { size: 1.1, stab: .5 }, customPresets: { ballpoint: [{ id: 'a', size: 1.1 }] } };
  for (const mode of ['word', 'natural', undefined]) {
    const { tools } = toolbar({ natural: { auto: true, mode, font: 'serif' } });
    assert.equal(tools.natural.auto, true);
    assert.equal(tools.natural.font, 'serif');
    assert.ok(!('mode' in tools.natural));
  }
  const v = toolbar({ ...preset, natural: { auto: false, strength: 77, mode: 'natural' } });
  assert.equal(v.tools.natural.auto, false);
  v.input('auto', true);
  assert.deepEqual(v.saved().natural, { auto: true, strength: 77, font: 'hand', dynamicBold: false, uniform: false, language: 'auto', snap: 50 });
  v.click({ wordFont: 'serif' });
  v.click({ wordLanguage: 'zh' });
  v.input('dynamicBold', true);
  v.input('uniform', true);
  v.input('snap', '0');
  v.input('auto', false);
  const prefs = v.saved();
  assert.deepEqual(prefs.customPresets, preset.customPresets);
  assert.equal(prefs.ballpoint.size, 1.1);
  assert.equal(prefs.current, 'ballpoint');
  const reopened = toolbar(prefs);
  assert.deepEqual({ ...reopened.tools.natural }, { auto: false, strength: 77, font: 'serif', dynamicBold: true, uniform: true, language: 'zh', snap: 0 });
});

test('没有识别能力时仍可调强度，不覆盖识别偏好', () => {
  const natural = { mode: 'word', font: 'custom', auto: true, strength: 75, language: 'en', snap: 100 };
  const v = toolbar({ natural }, false);
  v.input('strength', '66');
  assert.deepEqual(v.saved().natural, { ...natural, strength: 66 });
  const { tools } = toolbar({ natural: { mode: 'invalid', language: 'invalid', snap: 120, strength: 0 } });
  assert.equal(tools.natural.auto, false);
  assert.equal(tools.natural.language, 'auto');
  assert.equal(tools.natural.snap, 50);
  assert.equal(tools.natural.strength, 50);
});
