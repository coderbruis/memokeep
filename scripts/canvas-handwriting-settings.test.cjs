const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function toolbar(saved, supported = true, inkModel, readOnly = false) {
  let timer;
  const context = vm.createContext({
    setTimeout(fn, ms) { timer = { fn, ms }; return timer; },
    clearTimeout(id) { if (id === timer) timer = undefined; },
  });
  for (const file of ['tools', 'canvas-toolbar']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas', file + '.js'), 'utf8'), context);
  }
  const api = context.MemoKeepCanvas;
  const fonts = [{ id: 'hand', name: '手写体' }, { id: 'serif', name: '衬线体' }];
  api.wordFonts = () => fonts;
  api.wordFont = id => id === 'serif' ? 'Georgia' : 'cursive';
  const nodes = new Map(), messages = [];
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector, {
      style: { setProperty() {} }, classList: { toggle() {}, contains() { return false; } },
      children: Array.from({ length: 3 }, () => ({ dataset: {}, classList: { toggle() {} } })),
      addEventListener(type, handler) { this[type] = handler; }, querySelectorAll: () => [],
      querySelector(child) { return $(selector + ' ' + child); },
    });
    return nodes.get(selector);
  };
  $('[data-font-sample]').firstElementChild = { style: {} };
  let pens = saved, idle = true;
  const tools = api.mountToolbar({
    root: Object.assign($('root'), { querySelector: $, closest: () => null }), recognizeHandwriting: supported ? () => {} : undefined,
    store: { inkModel }, readOnly, idle: () => idle, toast: message => messages.push(message),
    readJson: (key, fallback) => key === 'memokeep.canvas.pens' ? structuredClone(pens) : fallback,
    writeJson(key, value) { assert.equal(key, 'memokeep.canvas.pens'); pens = structuredClone(value); },
  });
  const click = dataset => $('.mkc-natural-pages').click({ target: { closest: () => ({ dataset }) } });
  const input = (natural, value) => $('.mkc-natural-pages').input({ target: { dataset: { natural }, checked: value, value } });
  const open = () => $('[data-act="pen-natural"]').click();
  function settle(isIdle = true) {
    idle = isIdle;
    const task = timer;
    timer = undefined;
    if (task) { assert.equal(task.ms, 400); task.fn(); }
  }
  return { tools, input, click, open, $, messages, saved: () => pens, settle };
}

test('极速草稿启用日常笔记笔盒，保留用户的快速画布默认模板和书写设置', () => {
  const storage = new Map([
    ['memokeep-canvas-quick-presets', JSON.stringify([{ id: 'custom', penCaseId: 'course', isDefault: true }])],
    ['memokeep.canvas.pens', JSON.stringify({ activePenCase: 'course', current: 'dynamic', natural: { auto: true } })],
  ]);
  const context = vm.createContext({ localStorage: {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
  } });
  for (const file of ['tools', 'canvas-toolbar', 'paper', 'paper-dialog']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/canvas', file + '.js'), 'utf8'), context);
  }
  const api = context.MemoKeepCanvas;
  const draft = api.draftCanvasPreset();
  assert.equal(draft.paper.kind, 'dots');
  assert.equal(draft.paper.spacing, 26);
  assert.equal(draft.expand, 'both');
  api.setActivePenCase(draft.penCaseId);
  const pens = JSON.parse(storage.get('memokeep.canvas.pens'));
  assert.equal(pens.activePenCase, 'daily');
  assert.equal(pens.natural.auto, true);
  assert.equal(api.defaultQuickCanvasPreset().id, 'custom');
  const tray = toolbar(pens).$('.mkc-tray').innerHTML;
  assert.match(tray, /data-slot="highlighter"/);
  assert.doesNotMatch(tray, /data-slot="dynamic"/);
});

test('仅可写且开启实时美化时按书写语言预热，切换字体和只读查看不触发', () => {
  const warmed = [];
  const model = { status: async () => true, warmup: language => warmed.push(language) };
  const saved = { natural: { auto: true, language: 'zh' } };
  toolbar(saved, true, model, true).settle();
  toolbar(saved, false, model).settle();
  toolbar(saved, true, model).settle(false);
  const v = toolbar({}, true, model);
  assert.deepEqual(warmed, []);
  v.input('auto', true);
  assert.deepEqual(warmed, []);
  v.settle();
  v.click({ wordFont: 'serif' });
  v.settle();
  v.click({ wordLanguage: 'en' });
  v.settle();
  v.click({ wordLanguage: 'auto' });
  v.input('auto', false);
  v.settle();
  v.click({ wordLanguage: 'zh' });
  v.settle();
  toolbar(saved, true, model).settle();
  assert.deepEqual(warmed, ['auto', 'en', 'zh']);
});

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
  assert.deepEqual(v.saved().natural, { auto: true, autoShape: false, strength: 77, preserveInk: false, font: 'wenkai-lite', dynamicBold: true, uniform: true, snapPaper: true, fixedSize: 0, letterSpacing: 0, lineHeight: 1.4, language: 'auto', snap: 80 });
  v.click({ wordFont: 'serif' });
  assert.equal(v.$('[data-font-sample]').firstElementChild.style.fontFamily, 'Georgia');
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
  assert.deepEqual({ ...reopened.tools.natural }, { auto: false, autoShape: false, strength: 77, preserveInk: false, font: 'serif', dynamicBold: true, uniform: true, snapPaper: true, fixedSize: 0, letterSpacing: 0, lineHeight: 1.4, language: 'zh', snap: 0 });
});

test('实时图形美化独立于字迹美化，切换后重开保留设置', () => {
  for (const supported of [true, false]) {
    const v = toolbar({}, supported);
    const toggle = v.$('[data-writing-shape]');
    assert.equal(v.tools.natural.autoShape, false);
    toggle.checked = true;
    toggle.change();
    const reopened = toolbar(v.saved(), supported);
    assert.equal(reopened.tools.natural.auto, false);
    assert.equal(reopened.tools.natural.autoShape, true);
    reopened.open();
    reopened.click({ act: 'natural-back' });
    assert.equal(reopened.$('[data-writing-shape]').checked, true);
  }
});

test('没有识别能力时仍可调强度，不覆盖识别偏好', () => {
  const natural = { mode: 'word', font: 'custom', auto: true, strength: 75, language: 'en', snap: 100 };
  const v = toolbar({ natural }, false);
  v.input('strength', '66');
  assert.deepEqual(v.saved().natural, { ...natural, autoShape: false, strength: 66 });
  const { tools } = toolbar({ natural: { mode: 'invalid', language: 'invalid', snap: 120, strength: 0 } });
  assert.equal(tools.natural.auto, false);
  assert.equal(tools.natural.language, 'auto');
  assert.equal(tools.natural.snap, 80);
  assert.equal(tools.natural.strength, 50);
});

test('打开书写设置才检查模型，检查中、下载中和已就绪时不重复下载', async () => {
  let checks = 0, downloads = 0, checked, downloaded;
  const model = {
    notice: '旧版模型说明',
    status() { checks++; return new Promise(resolve => { checked = resolve; }); },
    download() { downloads++; return new Promise(resolve => { downloaded = resolve; }); },
  };
  const v = toolbar({}, true, model);
  const button = v.$('[data-act="ink-model"]'), label = button.querySelector('span');
  const download = () => v.click({ act: 'ink-model' });
  assert.doesNotMatch(v.$('.mkc-writing-pop').innerHTML, /旧版模型说明|mkc-model-notice|mkc-hint|中文可连续写|轻点美化后的字词/);
  assert.equal(checks, 0);
  v.open();
  assert.equal(button.disabled, true);
  assert.equal(label.textContent, '检查中…');
  download();
  assert.equal(downloads, 0);
  checked(false);
  await new Promise(setImmediate);
  assert.equal(button.disabled, false);
  assert.equal(label.textContent, '下载');
  const pending = download();
  assert.equal(button.disabled, true);
  assert.equal(label.textContent, '下载中…');
  download();
  v.open();
  assert.equal(checks, 1);
  assert.equal(downloads, 1);
  downloaded(true);
  await pending;
  assert.equal(button.disabled, true);
  assert.equal(label.textContent, '已就绪');
  download();
  assert.equal(downloads, 1);
  assert.deepEqual(v.saved(), {}, '模型状态不写入画笔偏好');
});

test('模型下载失败后允许重试，未就绪时保留下载入口', async () => {
  let attempts = 0;
  const v = toolbar({}, true, {
    status: async () => false,
    async download() {
      if (++attempts === 1) throw Error('网络不可用');
      return attempts === 3;
    },
  });
  const button = v.$('[data-act="ink-model"]');
  v.open();
  await new Promise(setImmediate);
  for (const text of ['重试下载', '重新下载', '已就绪']) {
    await v.click({ act: 'ink-model' });
    assert.equal(button.querySelector('span').textContent, text);
    assert.equal(button.disabled, text === '已就绪');
  }
  assert.equal(attempts, 3);
  assert.equal(v.messages.length, 1);
  assert.match(v.messages[0], /继续使用系统识别/);
});

test('中文模式隐藏英文模型，切回自动和英文后重新检查，不自动下载', async () => {
  let checks = 0, downloads = 0;
  const v = toolbar({ natural: { language: 'zh' } }, true, {
    async status() { checks++; return true; }, download() { downloads++; },
  });
  const button = v.$('[data-act="ink-model"]');
  v.open();
  assert.ok(button.hidden);
  assert.equal(checks, 0);
  for (const language of ['auto', 'en']) {
    v.click({ wordLanguage: language });
    await new Promise(setImmediate);
    assert.ok(!button.hidden);
    assert.equal(button.querySelector('span').textContent, '已就绪');
    assert.equal(button.disabled, true);
    v.click({ wordLanguage: 'zh' });
    assert.ok(button.hidden);
  }
  assert.equal(checks, 2);
  assert.equal(downloads, 0);
});

test('双语宿主只检查当前语言的模型，切换语言和开启美化均不自动下载', async () => {
  const checks = [], downloads = [];
  const model = lang => ({
    async status() { checks.push(lang); return false; },
    async download() { downloads.push(lang); return true; },
  });
  const v = toolbar({ natural: { language: 'zh' } }, true, {
    ...model('en'), chinese: model('zh'),
  });
  const zh = v.$('[data-act="ink-model-zh"]'), en = v.$('[data-act="ink-model"]');
  assert.match(v.$('.mkc-writing-pop').innerHTML, /data-act="ink-model-zh"[^>]*>中文手写模型/);
  assert.deepEqual(checks, []);
  v.open();
  v.input('auto', true);
  await new Promise(setImmediate);
  assert.deepEqual(checks, ['zh']);
  assert.ok(!zh.hidden && en.hidden);
  v.click({ wordLanguage: 'en' });
  await new Promise(setImmediate);
  assert.deepEqual(checks, ['zh', 'en']);
  assert.ok(zh.hidden && !en.hidden);
  await v.click({ act: 'ink-model-zh' });
  v.click({ wordLanguage: 'auto' });
  await new Promise(setImmediate);
  assert.deepEqual(checks.slice(2).sort(), ['en', 'zh']);
  assert.ok(!zh.hidden && !en.hidden);
  assert.deepEqual(downloads, []);
});

test('自动模式下中文模型检查、下载失败和重试不影响英文就绪状态', async () => {
  let checked, attempts = 0;
  const v = toolbar({}, true, {
    status: async () => true,
    download: () => assert.fail('英文模型不应重复下载'),
    chinese: {
      status: () => new Promise(resolve => { checked = resolve; }),
      async download() {
        if (++attempts === 1) throw Error('下载中断');
        return true;
      },
    },
  });
  const zh = v.$('[data-act="ink-model-zh"]'), en = v.$('[data-act="ink-model"]');
  const download = () => v.click({ act: 'ink-model-zh' });
  v.open();
  await new Promise(setImmediate);
  assert.equal(zh.querySelector('span').textContent, '检查中…');
  assert.equal(en.querySelector('span').textContent, '已就绪');
  checked(false);
  await new Promise(setImmediate);
  assert.equal(zh.querySelector('span').textContent, '下载');
  assert.equal(attempts, 0);
  await download();
  assert.equal(zh.querySelector('span').textContent, '重试下载');
  assert.equal(zh.disabled, false);
  assert.equal(en.querySelector('span').textContent, '已就绪');
  assert.equal(en.disabled, true);
  assert.match(v.messages[0], /中文手写模型.*继续使用系统识别/);
  const pending = download();
  assert.equal(zh.querySelector('span').textContent, '下载中…');
  download();
  await pending;
  assert.equal(zh.querySelector('span').textContent, '已就绪');
  assert.equal(zh.disabled, true);
  assert.equal(attempts, 2);
  assert.deepEqual(v.saved(), {});
});

test('不支持模型的宿主不显示下载项，也不会发起检查', () => {
  let checks = 0;
  const model = { status() { checks++; } };
  for (const v of [toolbar({}), toolbar({}, false, model)]) {
    v.open();
    assert.doesNotMatch(v.$('.mkc-writing-pop').innerHTML, /ink-model|mkc-model-notice/);
  }
  assert.equal(checks, 0);
});

test('保留手写时只调强度，不加载模型，切回转字保留字体和语言', () => {
  const warmed = [], model = { status: async () => true, warmup: lang => warmed.push(lang) };
  const v = toolbar({ natural: { auto: true, font: 'serif', language: 'en' } }, true, model);
  v.click({ beautify: 'ink' });
  v.input('strength', '68');
  v.settle();
  const reopened = toolbar(v.saved(), true, model);
  reopened.open();
  reopened.settle();
  assert.deepEqual(warmed, []);
  assert.equal(reopened.$('[data-word-options]').hidden, true);
  assert.equal(reopened.$('[data-ink-options]').hidden, false);
  assert.equal(reopened.tools.natural.strength, 68);
  reopened.click({ beautify: 'font' });
  reopened.settle();
  assert.equal(reopened.saved().natural.font, 'serif');
  assert.equal(reopened.saved().natural.preserveInk, false);
  assert.deepEqual(warmed, ['en']);
});

test('动态加粗默认开启，尊重已有关闭设置和用户再次关闭的选择', () => {
  const v = toolbar({});
  assert.equal(v.tools.natural.dynamicBold, true);
  assert.equal(toolbar({ natural: { dynamicBold: false } }).tools.natural.dynamicBold, false);
  v.input('dynamicBold', false);
  assert.equal(toolbar(v.saved()).tools.natural.dynamicBold, false);
});
