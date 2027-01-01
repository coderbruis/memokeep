// node --test scripts/record-save.browser.cjs with local Playwright and an in-memory desktop bridge.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { webkit, chromium } = require('playwright');
const { recordFixture } = require('./fixtures/record-save.cjs');
const root = path.resolve(__dirname, '..');

async function checkWindows(browser, rich, enabled) {
  const h = recordFixture({ count: 1, enabled });
  Object.assign(h.remote(), { version: 2, cardOrganizationVersion: 1, knowledgeBases: [{ id: 'lib', name: 'Library' }],
    items: [], cardNotebooks: [], sourceChanges: [] });
  h.remote().documents[0] = {
    id: 'note-0', knowledgeBaseId: 'lib', title: 'A', content: rich ? '' : 'old', tagIds: [],
    sourceType: rich ? 'manual-markdown' : 'manual-text', createdAt: '2026-01-01', updatedAt: '2026-01-01',
    metadata: { editorMode: rich ? 'note' : 'text', noteContent: rich ? '<p>old</p>' : '', noteContentInitialized: rich,
      versions: [], size: rich ? 10 : 3, fileType: rich ? 'md' : 'txt',
      ...(rich ? { inlineTagRows: [{ raw: '', itemId: 'tag', tags: [] }], inlineCardCount: 0 } : {}),
      sourceBlocks: [{ id: 'block', text: 'old', type: 'p', index: 0 }], sourceVersion: 1 },
  };
  const context = await browser.newContext();
  try {
    await context.route('**/*', route => {
      const url = new URL(route.request().url()), file = path.resolve(root, '.' + url.pathname);
      if (url.origin !== 'https://notes.test' || !file.startsWith(root + path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({ path: file, contentType: file.endsWith('.js') ? 'application/javascript;charset=utf-8' : undefined });
    });
    await context.exposeFunction('bridge', (method, ...args) => h.desktop[method](...args));
    await context.addInitScript(() => {
      window.memoKeepDesktop = { platform: 'darwin', onDataChanged: () => () => {},
        readChanges: (...args) => window.bridge('readChanges', ...args),
        writeChanges: (...args) => window.bridge('writeChanges', ...args), read: () => window.bridge('read') };
    });
    const body = page => page.locator(rich ? '.ql-editor[contenteditable=true]' : '#notePlainTextContent').first();
    const save = page => page.evaluate(() => applicationShell.state.editor.saveActiveNoteEditor());
    async function open() {
      const page = await context.newPage();
      page.setDefaultTimeout(6500);
      await page.goto('https://notes.test/web/index.html');
      await page.waitForFunction(() => applicationShell.state.persistence.applicationDataReady && !document.querySelector('.shell').inert);
      await page.evaluate(() => {
        const { actions, state } = applicationShell;
        actions.showView('libraries');
        state.knowledge.selectedLibraryId = 'lib';
        actions.openMarkdownNoteEditor(state.persistence.data.documents.find(note => note.id === 'note-0'));
      });
      await body(page).waitFor();
      return page;
    }
    const [left, right] = await Promise.all([open(), open()]);
    const title = left.locator('#inlineMarkdownNoteTitle');
    await title.fill('B');
    await body(right).fill('new');
    assert.equal(await save(right), true);
    await left.evaluate(() => application.persistence.refresh());
    for (const next of ['B', 'C']) {
      await title.fill(next);
      assert.equal(await save(left), true);
      await left.evaluate(() => application.persistence.refresh());
      const saved = h.remote().documents[0];
      assert.equal(saved.title, next);
      assert.equal(rich ? saved.metadata.noteContent : saved.content, rich ? '<p>new</p>' : 'new');
      assert.equal(await (rich ? body(left).textContent() : body(left).inputValue()), 'new');
    }
  } finally { await context.close(); }
}

for (const engine of [webkit, chromium]) {
  test(engine.name() + ' repeated title saves preserve another window’s text and rich content', { timeout: 60000 }, async t => {
    const browser = await engine.launch({ executablePath: process.env[engine.name().toUpperCase() + '_BIN'] });
    t.after(() => browser.close());
    for (const rich of [false, true]) for (const enabled of [false, true]) await checkWindows(browser, rich, enabled);
  });
}
