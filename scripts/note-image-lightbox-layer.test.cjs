const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const rule = (css, selector) => {
  const match = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css);
  assert.ok(match, `missing ${selector}`);
  return match[1];
};
const zIndex = (css, selector) => Number(/z-index:\s*(\d+)/.exec(rule(css, selector))?.[1]);

// The preview lives on <body>; the note tab bar and its window drag layer used to cover its close button.
test('the image preview sits above the tab bar and drag layer, below the toast', () => {
  const enhancements = source('web/enhancements.css'), tabs = source('web/note-tabs.css');
  const lightbox = zIndex(enhancements, '.note-image-lightbox');
  assert.match(rule(enhancements, '.note-image-lightbox'), /position:\s*fixed/);
  assert.ok(lightbox > zIndex(tabs, '.note-window-drag-space'), 'drag layer must not cover the close button');
  assert.ok(lightbox > zIndex(tabs, '.note-tabs-bar'));
  assert.ok(zIndex(enhancements, '.toast') > lightbox, 'toasts from the preview stay visible');
});

// The editor marks its panels inert while loading; the preview leaves the editor before that is undone.
test('the preview is not left inert after it moves out of the editor', () => {
  const binding = source('web/shell/editor-binding.js');
  const bind = binding.indexOf('session.imagePreviewViewer = env.bindNoteImagePreview(session.imageLightbox);');
  const release = binding.indexOf('session.imageLightbox.inert = false;');
  assert.ok(binding.indexOf('setEditorInitializing(true);') < bind && bind < release, 'inert is cleared after binding');
  assert.match(source('modules/content/editor/image-format.js'), /document\.body\.append\(lightbox\)/);
});
