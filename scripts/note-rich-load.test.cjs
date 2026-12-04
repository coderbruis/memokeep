const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const domino = require('@mixmark-io/domino');

const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const imageId = '019332ac-8624-4111-8888-000000000001';
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGNQcDvxP2pL038AEiUEvVyVVmsAAAAASUVORK5CYII=';
const note = id => `<h2>合成正文</h2><p>图片之前</p><p><img src="memokeep-image://${id}" data-memokeep-image-id="${id}" data-file-name="原图.png" alt="原图.png" width="420" height="280" data-image-rotation="90"></p><p>图片之后</p>`;
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const tick = () => new Promise(resolve => setImmediate(resolve));

// Real Quill, image formats, sanitizer and serializer; Domino supplies the DOM
// without launching a GUI. Geometry/observer behavior remains a desktop UI check.
function fixture(read) {
  const window = domino.createWindow('<!doctype html><html><body><main id="librariesView"><div id="inlineMarkdownNoteForm"><input id="inlineMarkdownNoteTitle" value="合成笔记"><div id="editor"></div></div></main></body></html>', 'http://localhost/');
  const proto = window.Element.prototype;
  proto.append ||= function (...nodes) { for (const node of nodes) this.appendChild(typeof node === 'string' ? this.ownerDocument.createTextNode(node) : node); };
  proto.replaceWith ||= function (...nodes) { for (const node of nodes) this.parentNode.insertBefore(typeof node === 'string' ? this.ownerDocument.createTextNode(node) : node, this); this.remove(); };
  proto.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 400 });
  proto.getClientRects = () => [];
  proto.scrollIntoView = () => {};
  proto.getRootNode = function () { return this.ownerDocument; };
  const tokenList = Object.getPrototypeOf(window.document.body.classList);
  tokenList[Symbol.iterator] ||= function* () { for (let index = 0; index < this.length; index++) yield this.item(index); };
  for (const list of [window.document.querySelectorAll('img'), window.document.body.querySelectorAll('img')]) {
    Object.getPrototypeOf(list)[Symbol.iterator] ||= function* () { for (let index = 0; index < this.length; index++) yield this[index]; };
    Object.getPrototypeOf(list).forEach ||= Array.prototype.forEach;
  }
  if (!Object.getOwnPropertyDescriptor(proto, 'dataset')) Object.defineProperty(proto, 'dataset', { get() {
    const element = this, attribute = key => 'data-' + key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
    return new Proxy({}, { get: (_, key) => element.getAttribute(attribute(key)) ?? undefined,
      set: (_, key, value) => { element.setAttribute(attribute(key), String(value)); return true; },
      deleteProperty: (_, key) => { element.removeAttribute(attribute(key)); return true; } });
  } });
  window.document.getSelection = () => ({ rangeCount: 0, removeAllRanges() {}, addRange() {} });
  const Observer = class { observe() {} disconnect() {} takeRecords() { return []; } };
  const frames = [];
  window.setTimeout = setTimeout; window.clearTimeout = clearTimeout;
  window.performance = performance;
  window.requestAnimationFrame = callback => { frames.push(callback); return frames.length; };
  window.cancelAnimationFrame = () => {};
  const context = vm.createContext({ window, self: window, document: window.document,
    navigator: { platform: 'MacIntel', userAgent: 'node' }, MutationObserver: Observer,
    Node: window.Node, HTMLElement: window.HTMLElement, Element: window.Element, Text: window.Text,
    DOMParser: class { parseFromString(html) { return domino.createDocument(html); } },
    getComputedStyle: element => ({ display: element.tagName === 'IMG' ? 'inline' : 'block', whiteSpace: 'normal', overflowY: 'visible', direction: 'ltr', getPropertyValue: () => '' }),
    setTimeout, clearTimeout, console });
  for (const file of ['web/vendor/quill/quill.js', 'modules/content/editor/table-format.js', 'modules/content/editor/image-format.js',
    'web/shell/content.js', 'web/editor/features/save-history.js', 'web/editor/features/rich-text.js']) vm.runInContext(source(file), context);
  const Quill = window.Quill;
  const quill = new Quill('#editor', { registry: context.createNoteImageRegistry(Quill, ['header', 'bold', 'image', 'table']), modules: { toolbar: false }, theme: null });
  context.registerNoteImageClipboard(quill);
  const session = { richEditor: quill, richNoteContent: '', richEditorLoading: false, serializedRichNote: null, noteTagIds: [],
    editor: { value: '' }, editorMode: 'note', richNoteInitialized: true, inlineTagRows: [], target: { id: 'synthetic' }, editorToken: 'token' };
  window.document.querySelector('#inlineMarkdownNoteForm').dataset.editorToken = 'token';
  const state = { editor: { editingMarkdownDocumentId: 'synthetic' }, persistence: { data: { documents: [], cardDocuments: [] } } };
  const config = { $: selector => window.document.querySelector(selector), desktop: { readNoteImage: read } };
  const env = { window, document: window.document, ...Object.fromEntries(['noteImageLayout', 'writeNoteImageLayout', 'noteTableCellWidth', 'serializeNoteTableWidths'].map(key => [key, context[key]])),
    parseNoteCodeStyle: () => null, normalizeNoteCodeName: () => '', serializeNoteLinkCards() {}, serializeNoteCodeStyles() {}, structuredClone,
    openNoteTabs: [], createNoteImageRegistry: context.createNoteImageRegistry, registerNoteLinkCard() {}, registerNoteCodeStyle() {}, createNoteMarkdownBindings: () => ({}) };
  const actions = { reconcileInlineTagRows: rows => rows, loadNoteEditorAssets: async () => {} };
  actions.sanitizeRichNoteContent = context.MemoKeepShell.createContent({ state, config, actions, env }).sanitizeRichNoteContent;
  const features = {};
  Object.assign(features, context.MemoKeepShell.createEditorSaveHistory({ state, config, actions, env, session, features }));
  Object.assign(features, context.MemoKeepShell.createEditorRichText({ state, config, actions, env, session, features }));
  return { window, context, session, quill, state, config, env, actions, features, frames,
    load: html => { session.richNoteContent = html; session.serializedRichNote = null; return features.loadRichNote(html); } };
}

test('cold local images do not delay body rendering and preserve source references before/after hydration', async () => {
  const gate = deferred(), calls = [], h = fixture(id => { calls.push(id); return gate.promise; });
  const html = note(imageId), loading = h.load(html);
  assert.match(h.quill.root.textContent, /图片之前/);
  assert.match(h.quill.root.textContent, /图片之后/);
  assert.equal(h.quill.isEnabled(), false);
  assert.notEqual(h.quill.root.querySelector('img').getAttribute('src'), png);
  assert.equal(h.features.serializeRichNote(), html, 'saving during loading retains the source, not placeholder bytes');
  await tick(); assert.deepEqual(calls, [imageId]);
  gate.resolve({ dataUrl: png, fileName: '磁盘文件名.png' }); await loading;
  const image = h.quill.root.querySelector('img');
  assert.equal(image.getAttribute('src'), png);
  assert.equal(image.dataset.memokeepImageId, imageId);
  assert.equal(image.dataset.fileName, '原图.png');
  const saved = h.features.serializeRichNote();
  assert.match(saved, new RegExp(`src="memokeep-image://${imageId}"`));
  assert.match(saved, /width="420"/); assert.match(saved, /height="280"/); assert.match(saved, /data-image-rotation="90"/);
  assert.doesNotMatch(saved, /data:image|图片不可用/);
  assert.equal(h.quill.isEnabled(), true);
});

test('native image requests start synchronously before real Quill clipboard conversion', async () => {
  const gate = deferred(), events = [], h = fixture(() => { events.push('native-read'); return gate.promise; });
  const convert = h.quill.clipboard.convertHTML.bind(h.quill.clipboard);
  h.quill.clipboard.convertHTML = html => { events.push('clipboard-convert'); return convert(html); };
  const loading = h.load(note(imageId));
  assert.deepEqual(events, ['native-read', 'clipboard-convert']);
  assert.match(h.quill.root.textContent, /图片之后/);
  gate.resolve({ dataUrl: png }); await loading;
  assert.equal(h.quill.root.querySelector('img').getAttribute('src'), png);
});

test('missing image keeps its ID and layout and can be read on a later reopen', async () => {
  let reads = 0;
  const h = fixture(async () => { reads++; return null; });
  await h.load(note(imageId));
  const saved = h.features.serializeRichNote();
  assert.match(saved, new RegExp(imageId)); assert.match(saved, /width="420"/);
  assert.equal(h.quill.root.querySelector('img').title, '图片暂时不可用，重新打开笔记可重试');
  await h.load(saved);
  assert.equal(reads, 2, 'a failure is not cached as a permanently missing image');
  assert.match(h.features.serializeRichNote(), new RegExp(imageId));
});

test('synchronous and asynchronous native failures preserve the source and permit retry', async () => {
  for (const asynchronous of [false, true]) {
    let reads = 0;
    const h = fixture(() => {
      reads++;
      if (reads > 1) return Promise.resolve({ dataUrl: png });
      if (asynchronous) return Promise.reject(new Error('synthetic unavailable'));
      throw new Error('synthetic unavailable');
    });
    await h.load(note(imageId));
    const saved = h.features.serializeRichNote();
    assert.match(saved, new RegExp(`memokeep-image://${imageId}`));
    assert.equal(h.quill.isEnabled(), true);
    await h.load(saved);
    assert.equal(reads, 2);
    assert.equal(h.quill.root.querySelector('img').getAttribute('src'), png);
  }
});

test('reopening a hydrated source uses the image cache and later text edits save the original image reference', async () => {
  let reads = 0;
  const h = fixture(async () => { reads++; return { dataUrl: png }; });
  await h.load(note(imageId));
  const saved = h.features.serializeRichNote();
  await h.load(saved);
  assert.equal(reads, 1);
  assert.equal(h.quill.root.querySelector('img').getAttribute('src'), png);
  h.quill.insertText(0, '编辑后的正文', 'user');
  h.session.serializedRichNote = null; // The real editor's text-change callback invalidates this cache.
  const edited = h.features.captureSnapshot();
  assert.match(edited.noteContent, /编辑后的正文/);
  assert.match(edited.noteContent, new RegExp(`memokeep-image://${imageId}`));
  assert.doesNotMatch(edited.noteContent, /data:image/);
});

test('open-tab image discovery and document scans wait for idle time', async () => {
  const idle = [], reads = [], h = fixture(async id => { reads.push(id); return { dataUrl: png }; });
  let scanned = 0;
  h.window.requestIdleCallback = callback => idle.push(callback);
  h.env.openNoteTabs = [{ id: 'other' }];
  h.state.persistence.data.documents = [{ id: 'other', get metadata() { scanned++; return { noteContent: note(imageId) }; } }];
  await h.load('<p>正文无需等待其他标签图片</p>');
  assert.equal(scanned, 0); assert.equal(reads.length, 0);
  idle.shift()();
  assert.equal(scanned, 1); assert.equal(reads.length, 0);
  await idle.shift()();
  assert.deepEqual(reads, [imageId]);
  await idle.shift()();
});

test('disposed editor and a superseded same-editor load reject late image writes', async () => {
  const old = deferred(), next = deferred(), newerId = imageId.replace(/1$/, '2');
  const h = fixture(id => id === imageId ? old.promise : next.promise);
  const first = h.load(note(imageId)), oldImage = h.quill.root.querySelector('img');
  const second = h.load(note(newerId)), currentImage = h.quill.root.querySelector('img');
  await tick(); old.resolve({ dataUrl: png }); await first;
  assert.equal(h.session.richEditorLoading, true, 'old completion does not clear the new loading guard');
  assert.equal(currentImage.dataset.memokeepImageId, newerId);
  assert.equal(oldImage.getAttribute('src'), currentImage.getAttribute('src'));
  h.session.disposed = true;
  next.resolve({ dataUrl: 'data:image/png;base64,newer' }); await second;
  assert.notEqual(currentImage.getAttribute('src'), 'data:image/png;base64,newer');
  assert.equal(h.quill.isEnabled(), false);
});

test('duplicate references share one native read and keep both image positions', async () => {
  const gate = deferred(), calls = [], h = fixture(id => { calls.push(id); return gate.promise; });
  const loading = h.load(note(imageId) + note(imageId));
  await tick(); assert.deepEqual(calls, [imageId]);
  gate.resolve({ dataUrl: png }); await loading;
  const images = [...h.quill.root.querySelectorAll('img')];
  assert.equal(images.length, 2);
  assert.ok(images.every(image => image.getAttribute('src') === png && image.dataset.memokeepImageId === imageId));
  assert.equal((h.features.serializeRichNote().match(/memokeep-image:\/\//g) || []).length, 2);
});

test('image hydration respects a read-only editor and a removed image is not reinserted', async () => {
  const gate = deferred(), h = fixture(() => gate.promise);
  h.quill.enable(false);
  const loading = h.load(note(imageId));
  h.quill.root.querySelector('.note-image-frame').remove();
  await tick(); gate.resolve({ dataUrl: png }); await loading;
  assert.equal(Boolean(h.quill.root.querySelector('img')), false);
  assert.equal(h.quill.isEnabled(), false);
});

test('editor rebuild waits for assets, cancels stale sessions, and creates Quill read-only', async () => {
  for (const stale of [true, false]) {
    const h = fixture(async () => null), options = [], assets = deferred();
    h.actions.loadNoteEditorAssets = () => assets.promise;
    h.env.window.Quill = class { constructor(_selector, value) { options.push(value); throw new Error('fixture constructor reached'); } };
    h.env.createNoteImageRegistry = () => ({});
    const initializing = h.features.initializeRichNoteEditor();
    await tick(); assert.equal(options.length, 0);
    if (stale) h.session.disposed = true;
    assets.resolve();
    if (stale) { await initializing; assert.equal(options.length, 0); }
    else { await assert.rejects(initializing, /fixture constructor reached/); assert.equal(options[0].readOnly, true); }
  }
});

test('read-only source previews hydrate local images so the section after the image is visible', async () => {
  const calls = [], h = fixture(async id => { calls.push(id); return { dataUrl: png }; });
  const enlarged = []; h.env.ReviewPresentation = { enlarge: image => enlarged.push(image.getAttribute('src')) };
  const content = h.context.MemoKeepShell.createContent({ state: h.state, config: h.config, actions: h.actions, env: h.env });
  const container = h.window.document.createElement('article');
  container.innerHTML = content.sanitizeRichNoteContent(note(imageId) + `<p><img src="memokeep-image://${imageId.replace(/1$/, '2')}"></p>`);
  assert.match(container.querySelector('img').getAttribute('src'), /^memokeep-image:\/\//);
  content.hydrateNoteImages(container);
  await tick();
  assert.deepEqual(calls, [imageId, imageId.replace(/1$/, '2')]);
  for (const image of container.querySelectorAll('img')) assert.equal(image.getAttribute('src'), png);
  const first = container.querySelector('img');
  assert.equal(first.getAttribute('role'), 'button', 'loaded preview images can be opened');
  first.onclick(); first.onkeydown({ key: 'Enter', preventDefault() {} });
  assert.deepEqual(enlarged, [png, png]);
  assert.match(container.textContent, /图片之后/);

  const missing = fixture(async () => null);
  const offline = missing.context.MemoKeepShell.createContent({ state: missing.state, config: missing.config, actions: missing.actions, env: missing.env });
  const host = missing.window.document.createElement('article');
  host.innerHTML = offline.sanitizeRichNoteContent(note(imageId));
  offline.hydrateNoteImages(host); await tick();
  assert.equal(host.querySelector('img').getAttribute('src'), null, 'an unreadable image does not keep an unloadable protocol URL');
  assert.equal(host.querySelector('img').getAttribute('alt'), '图片不可用');
  assert.equal(host.querySelector('img').getAttribute('role'), null, 'a missing image is not offered for enlarging');
});

test('loading a note does not read the browser selection; reads resume once the editor is ready', async () => {
  const h = fixture(async () => null);
  let selectionReads = 0;
  const original = h.window.document.getSelection;
  h.window.document.getSelection = () => { selectionReads++; return original(); };
  // Each browser selection read forces a layout of the whole page; while the editor is loading
  // (inert, unfocused) the selection cannot be inside it, so Quill gets "no selection" directly.
  h.features.guardSelectionReads(h.quill, () => h.session.richEditorLoading);
  await h.load('<h2>标题</h2><p>第一段</p><blockquote>引用</blockquote><p>第二段</p>');
  h.session.richEditorLoading = true; h.quill.update('user'); h.session.richEditorLoading = false;
  assert.equal(selectionReads, 0);
  assert.match(h.quill.root.textContent, /第二段/);
  h.quill.selection.getRange();
  assert.ok(selectionReads > 0, 'normal editing still reads the real selection');
});

// 长笔记分帧载入：先同步画第一屏，其余每帧补一段。用真实 Quill，带代码块样式、列表和表格。
function longNoteFixture() {
  const h = fixture(async () => null);
  for (const file of ['modules/content/editor/code-details.js', 'modules/content/editor/code-format.js']) vm.runInContext(source(file), h.context);
  // 用真实的代码块样式读写，保存和清洗时才会保留 data-code-style。
  for (const key of ['parseNoteCodeStyle', 'packNoteCodeStyle', 'normalizeNoteCodeStyle', 'serializeNoteCodeStyles', 'normalizeNoteCodeName']) h.env[key] = h.context[key];
  const Quill = h.window.Quill, Delta = Quill.import('delta');
  const formats = ['header', 'bold', 'list', 'code-block', 'image', 'table'];
  const editor = () => {
    const registry = h.context.createNoteImageRegistry(Quill, formats);
    h.context.registerNoteCodeStyle(Quill, registry, { getDefault: () => ({}), isLoading: () => h.session.richEditorLoading });
    const host = h.window.document.createElement('div');
    h.window.document.body.appendChild(host);
    const quill = new Quill(host, { registry, modules: { toolbar: false }, theme: null });
    h.context.registerNoteImageClipboard(quill);
    return quill;
  };
  const quill = editor();
  h.session.richEditor = quill;
  const style = h.context.packNoteCodeStyle(h.context.normalizeNoteCodeStyle({ theme: 'dark' }));
  // 段落后紧跟代码块：只按行数切，分段点就会落在代码块第一行上。
  const sample = sections => {
    const delta = new Delta();
    for (let index = 0; index < sections; index++) {
      if (index % 10 === 0) delta.insert(`第 ${index / 10 + 1} 章`).insert('\n', { header: 2 });
      delta.insert(`第 ${index} 段正文，`).insert('加粗', { bold: true }).insert('。\n');
      if (index % 3 === 0) for (const line of ['const a = 1;', 'const b = 2;', 'console.log(a + b);']) delta.insert(line).insert('\n', { 'code-block': 'plain', codeStyle: style });
      if (index % 4 === 1) for (const item of ['要点一', '要点二']) delta.insert(item).insert('\n', { list: 'bullet' });
      if (index % 15 === 7) for (const row of ['row-a', 'row-b']) delta.insert('单元格').insert('\n', { table: `${row}${index}` }).insert('单元格').insert('\n', { table: `${row}${index}` });
    }
    return delta;
  };
  // 存下来的 HTML 用应用自己的序列化生成；对照组是改动前的一次性载入。
  const stored = delta => {
    const source = editor();
    h.session.richEditor = source;
    source.setContents(delta, 'silent');
    h.session.serializedRichNote = null;
    const html = h.features.serializeRichNote();
    h.session.richEditor = quill;
    h.session.serializedRichNote = null;
    return html;
  };
  const oneShot = html => {
    const reference = editor(), template = h.window.document.createElement('template');
    h.session.richEditorLoading = true;
    template.innerHTML = h.actions.sanitizeRichNoteContent(html);
    reference.setContents(reference.clipboard.convertHTML(template.innerHTML), 'silent');
    h.session.richEditorLoading = false;
    return reference;
  };
  const drain = async loading => {
    let done = false;
    loading.then(() => { done = true; });
    for (let guard = 0; !done && guard < 500; guard++) {
      h.frames.splice(0).forEach(callback => callback());
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    assert.ok(done, 'loading finishes once frames run');
  };
  return { ...h, quill, Delta, sample, stored, oneShot, drain };
}
const containers = quill => quill.root.querySelectorAll('.ql-code-block-container').length;

test('long notes paint the first screen at once, add the rest frame by frame, and end identical to a one-shot load', async () => {
  const h = longNoteFixture(), html = h.stored(h.sample(120)), expected = h.oneShot(html);
  // 表格列宽等功能监听 editor-change 处理新内容：最后一次通知时必须看得到整篇。
  let headingsAtLastChange = 0;
  h.quill.on('editor-change', type => { if (type === 'text-change') headingsAtLastChange = h.quill.root.querySelectorAll('h2').length; });
  const loading = h.load(html);
  const firstBlocks = h.quill.root.children.length;
  assert.ok(firstBlocks > 20 && firstBlocks < expected.root.children.length / 3, `first screen only (${firstBlocks} blocks)`);
  assert.equal(h.quill.isEnabled(), false, 'read-only until the whole note is present');
  assert.equal(h.quill.root.dataset.memokeepLoading, '', 'enhancements are told to wait');
  assert.equal(h.features.serializeRichNote(), html, 'saving mid-load keeps the whole stored note');
  h.frames.splice(0).forEach(callback => callback()); await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(h.quill.root.children.length > firstBlocks, 'a later frame appends more');
  assert.equal(h.features.serializeRichNote(), html, 'still the stored note while appending');
  await h.drain(loading);
  assert.deepEqual(plainOps(h.quill.getContents().ops), plainOps(expected.getContents().ops));
  assert.equal(h.quill.root.innerHTML, expected.root.innerHTML);
  assert.equal(containers(h.quill), containers(expected), 'no code block is split at a chunk boundary');
  assert.equal(headingsAtLastChange, 12, 'change listeners see the appended part of the note');
  const styledLines = quill => quill.getContents().ops.filter(op => op.attributes?.codeStyle).reduce((sum, op) => sum + op.insert.length, 0);
  assert.equal(styledLines(h.quill), 120, 'every code line keeps its code style (40 blocks × 3 lines)');
  assert.equal(h.quill.root.dataset.memokeepLoading, undefined);
  assert.equal(h.quill.isEnabled(), true);
  // 补完后保存，和一次性载入后保存的结果相同。
  h.session.serializedRichNote = null;
  const loadedHtml = h.features.serializeRichNote();
  h.session.richEditor = expected; h.session.serializedRichNote = null;
  assert.equal(loadedHtml, h.features.serializeRichNote());
});

test('a newer load stops an unfinished long load before it appends into the next note', async () => {
  const h = longNoteFixture();
  const first = h.load(h.stored(h.sample(120)));
  const second = h.load('<p>另一篇笔记</p>');
  await h.drain(first); await second;
  assert.equal(h.quill.root.textContent, '另一篇笔记');
  assert.equal(h.session.richEditorLoading, false);
  assert.equal(h.quill.root.dataset.memokeepLoading, undefined);
});

test('a note reopened deep down loads up to that position before the first paint', async () => {
  const h = longNoteFixture(), html = h.stored(h.sample(300));
  Object.defineProperty(h.window.Element.prototype, 'offsetHeight', { configurable: true, get() { return this.children.length * 20; } });
  h.env.openNoteTabs = [{ id: 'synthetic', scrollTop: 4000 }];
  const loading = h.load(html);
  // 默认视口 900：至少要盖住 4000 + 900 × 1.5 = 5350px，也就是 268 个 20px 的块。
  assert.ok(h.quill.root.children.length >= 268, `covers the saved position (${h.quill.root.children.length} blocks)`);
  await h.drain(loading);
  assert.equal(h.quill.root.innerHTML, h.oneShot(html).root.innerHTML);
  delete h.window.Element.prototype.offsetHeight;
});

test('short notes load in one step', async () => {
  const h = longNoteFixture(), html = h.stored(h.sample(15));
  await h.load(html);
  assert.equal(h.frames.length, 0, 'no frame is needed');
  assert.equal(h.quill.root.innerHTML, h.oneShot(html).root.innerHTML);
});

// Recorded in the desktop app (WebKit): committing a Chinese IME word in an empty quote line deletes the
// composed pinyin, drops the now-empty <blockquote>, and inserts the word under the editor root with the
// old line's background inlined. Quill then records a new plain paragraph plus the old line without its
// format. The guard restores the word into the original line in the same undo step.
const plainOps = ops => JSON.parse(JSON.stringify(ops));
function imeFixture(start) {
  const h = fixture(async () => null);
  const Delta = h.window.Quill.import('delta');
  h.context.queueMicrotask = queueMicrotask;
  h.window.queueMicrotask = queueMicrotask;
  h.window.document.createRange = () => ({ setStart() {}, setEnd() {} });
  const host = h.window.document.createElement('div');
  h.window.document.body.appendChild(host);
  const Quill = h.window.Quill;
  const quill = new Quill(host, { registry: h.context.createNoteImageRegistry(Quill, ['header', 'bold', 'blockquote', 'background', 'image']), modules: { toolbar: false }, theme: null });
  h.session.richEditor = quill;
  quill.setContents(start(Delta), 'silent');
  h.features.guardEmptyLineComposition(quill);
  const fire = (type, data) => { const event = h.window.document.createEvent('Event'); event.initEvent(type, true, true); event.data = data; quill.root.dispatchEvent(event); };
  // Quill writes the composed result in a microtask after compositionend; the guard checks after that.
  const compose = async (index, word, recorded) => {
    quill.selection.getRange = () => [{ index, length: 0 }];
    fire('compositionstart', '');
    fire('compositionend', word);
    quill.updateContents(recorded(new Delta()), 'user');
    // Repaired within the same task (microtasks only): no frame can paint the broken intermediate state.
    await new Promise(resolve => queueMicrotask(() => queueMicrotask(() => queueMicrotask(resolve))));
  };
  return { ...h, quill, Delta, compose };
}

test('an IME word committed into an empty quote line stays in the quote (WebKit block removal)', async () => {
  const h = imeFixture(Delta => new Delta().insert('标题').insert('\n', { header: 3 }).insert('[!要点]').insert('\n', { blockquote: true }).insert('\n', { blockquote: true }).insert('后文\n'));
  await h.compose(9, '才是', delta => delta.retain(9).insert('才是', { background: '#f3f5fd' }).insert('\n').retain(1, { blockquote: null }));
  assert.deepEqual(plainOps(h.quill.getContents().ops), plainOps(new h.Delta().insert('标题').insert('\n', { header: 3 }).insert('[!要点]').insert('\n', { blockquote: true })
    .insert('才是').insert('\n', { blockquote: true }).insert('后文\n').ops));
});

test('an IME word that WebKit wraps in <font> and Quill drops is restored into the quote', async () => {
  // Recorded in WebKit: the word lands in <font><span style="caret-color">, which Quill does not recognise,
  // so only the line without its quote format is recorded. Here at the end of the note and mid-note.
  let h = imeFixture(Delta => new Delta().insert('第一行\n').insert('\n', { blockquote: true }));
  await h.compose(4, '引用', delta => delta.retain(4).retain(1, { blockquote: null }));
  assert.deepEqual(plainOps(h.quill.getContents().ops), plainOps(new h.Delta().insert('第一行\n引用').insert('\n', { blockquote: true }).ops));
  h = imeFixture(Delta => new Delta().insert('前文\n').insert('\n', { blockquote: true }).insert('后文\n'));
  await h.compose(3, '引用', delta => delta.retain(3).retain(1, { blockquote: null }).insert('\n'));
  assert.deepEqual(plainOps(h.quill.getContents().ops), plainOps(new h.Delta().insert('前文\n引用').insert('\n', { blockquote: true }).insert('后文\n').ops));
});

test('the IME guard keeps the user\'s own inline format and ignores unrelated changes', async () => {
  const h = imeFixture(Delta => new Delta().insert('前\n').insert('\n', { blockquote: true }).insert('后\n'));
  await h.compose(2, '粗', delta => delta.retain(2).insert('粗', { bold: true }));
  assert.deepEqual(plainOps(h.quill.getContents().ops), plainOps(new h.Delta().insert('前\n').insert('粗', { bold: true }).insert('\n', { blockquote: true }).insert('后\n').ops));
  const other = imeFixture(Delta => new Delta().insert('前\n').insert('\n', { blockquote: true }).insert('后\n'));
  // Text elsewhere changed too: not WebKit's block removal, leave it alone.
  await other.compose(2, '字', delta => delta.retain(2).retain(1, { blockquote: null }).insert('另'));
  assert.deepEqual(plainOps(other.quill.getContents().ops), plainOps(new other.Delta().insert('前\n\n另后\n').ops));
});

test('the IME guard leaves ordinary commits and non-empty lines untouched', async () => {
  const h = imeFixture(Delta => new Delta().insert('引用').insert('\n', { blockquote: true }).insert('\n', { blockquote: true }).insert('后文\n'));
  // A normal commit (Chrome, or WebKit without the block removal): the word is already in the line.
  await h.compose(3, '才是', delta => delta.retain(3).insert('才是'));
  assert.deepEqual(plainOps(h.quill.getContents().ops), plainOps(new h.Delta().insert('引用').insert('\n', { blockquote: true }).insert('才是').insert('\n', { blockquote: true }).insert('后文\n').ops));
  // Composing at the end of a non-empty line is never rewritten, even if the result looks similar.
  const before = h.quill.getContents();
  await h.compose(2, '好', delta => delta.retain(2).insert('好').insert('\n'));
  assert.deepEqual(plainOps(h.quill.getContents().ops), plainOps(before.compose(new h.Delta().retain(2).insert('好').insert('\n')).ops));
});
