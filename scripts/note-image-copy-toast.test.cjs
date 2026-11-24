const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// image-format.js runs outside the shell scope; the result must still reach the app toast.
function load({ clipboardFails = false } = {}) {
  const toasts = [], copied = [];
  class ClipboardItem { constructor(items) { this.items = items; } }
  const canvas = { getContext: () => ({ translate() {}, rotate() {}, drawImage() {} }), toBlob: done => done({ type: 'image/png' }) };
  const context = vm.createContext({
    window: {}, ClipboardItem, setTimeout, clearTimeout, console: { warn() {} },
    document: { createElement: () => canvas },
    navigator: { clipboard: { write: async items => { if (clipboardFails) throw new Error('denied'); copied.push(items); } } },
    applicationShell: { actions: { showToast: (message, error = false) => toasts.push([message, error]) } },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../modules/content/editor/image-format.js'), 'utf8'), context);
  const image = { complete: true, naturalWidth: 40, naturalHeight: 20, dataset: {}, getAttribute: () => null, style: {} };
  return { copy: () => context.copyNoteImageToClipboard(image), toasts, copied };
}

test('copying a note image shows a success toast', async () => {
  const f = load();
  assert.equal(await f.copy(), true);
  assert.equal(f.copied.length, 1);
  assert.deepEqual(f.toasts, [['图片已复制', false]]);
});

test('a failed image copy shows an error toast instead of failing silently', async () => {
  const f = load({ clipboardFails: true });
  assert.equal(await f.copy(), false);
  assert.deepEqual(f.toasts, [['图片复制失败，请确认图片已加载后重试', true]]);
});
