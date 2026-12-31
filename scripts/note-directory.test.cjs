const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setup } = require('./memo-fixture.cjs');
function fixture() {
  const f = setup();
  const proto = f.window.Element.prototype;
  const host = f.document.querySelector('#libraryContent');
  const queryAll = host.querySelectorAll;
  Object.defineProperty(host, 'querySelectorAll', { configurable: true, value(selector) { return selector.includes(':popover-open') ? Array.from(queryAll.call(this, selector.replaceAll(':popover-open', ''))).filter(node => { try { return node.matches(':popover-open'); } catch { return false; } }) : queryAll.call(this, selector); } });
  if (!proto.append) proto.append = function(node) { this.appendChild(node); };
  if (!proto.prepend) proto.prepend = function(node) { this.insertBefore(node, this.firstChild); };
  f.context.TextEncoder = TextEncoder; f.context.Event = f.window.Event;
  f.context.requestAnimationFrame = fn => { fn(); return 1; }; f.context.cancelAnimationFrame = () => {};
  for (const file of ['note-file-types.js', 'note-directory.js']) f.run(fs.readFileSync(path.join(__dirname, '../web', file), 'utf8'));
  f.run(`data.knowledgeBases = [{ id: 'library', name: '<知识库>', type: 'general', description: '保留描述', language: 'Java' }];
    data.noteTags = Array.from({length: 12}, (_, i) => ({ id: 'tag-' + i, name: '标签' + i, updatedAt: '2026-10-01T00:00:00Z' }));
    data.documents = Array.from({length: 13}, (_, i) => ({ id: 'doc-' + i, title: '笔记' + i, knowledgeBaseId: 'library', content: '正文' + i, tagIds: i < 11 ? ['tag-0'] : [], metadata: {fileType: i % 2 ? 'txt' : 'md'}, updatedAt: '2026-10-01T00:00:00Z' }));`);
  f.run("application.editor.session.leaveActiveNoteEditor = async () => true; applicationShell.actions.showView = () => renderNoteTagDirectory(document.querySelector('#newNoteBtn'));");
  const $ = selector => f.document.querySelector(selector);
  return { ...f, $, mount() { f.run("document.querySelector('#libraryContent').innerHTML = renderNoteDirectory(data.knowledgeBases[0], data.documents, [], ''); mountNoteDirectory(data.knowledgeBases[0], data.documents)"); }, home() { f.run('renderNoteTagHome()'); } };
}
test('compact directory preserves metadata and exposes count, search, sort, views and edit action', () => {
  const f = fixture(); const before = f.run('JSON.stringify(data)'); f.mount();
  assert.equal(f.$('.note-directory-description'), undefined); assert.equal(f.$('.library-meta'), undefined);
  assert.equal(f.$('.note-directory-title h2').textContent, '<知识库>'); assert.equal(f.$('#noteDirectoryCount').textContent, '13 篇笔记');
  for (const selector of ['#noteDirectorySearch','#noteDirectorySort','#noteDirectoryFileType','[data-edit-library=library]']) assert.ok(f.$(selector));
  assert.equal(f.$('[data-note-directory-view]'), undefined, 'The directory only has the card view');
  assert.equal(f.run('JSON.stringify(data)'), before);
});
test('关闭更多菜单后，删除确认仍指向对应笔记卡片或目录按钮，并避开窗口边缘', async () => {
  const f = fixture();
  f.run("data.documents[2].title = data.documents[7].title = '手机笔记'");
  f.mount();
  const viewport = { innerWidth: 1200, innerHeight: 800 };
  Object.assign(f.window, viewport);
  Object.assign(f.context, viewport);
  const click = target => {
    f.context.target = target;
    return f.run('applicationShell.actions.handleLibraryContentClick({ target, stopPropagation() {} })');
  };
  for (const [id, [left, top, width, height], expected] of [
    ['doc-2', [350, 150, 220, 130], ['right', '580px', '193px']],
    ['doc-7', [930, 680, 220, 110], ['left', '676px', '672px']],
    ['library', [1130, 85, 30, 30], ['left', '876px', '78px']],
  ]) {
    const trigger = f.$(`[data-note-directory-menu="${id}"]`);
    const anchor = trigger.closest('[data-document-row]') || trigger;
    const menu = f.$(id === 'library' ? '#noteDirectoryLibraryMenu' : '#noteDirectoryDocumentMenu');
    let open = false;
    menu.showPopover = () => { open = true; };
    menu.hidePopover = () => { open = false; };
    const matches = menu.matches.bind(menu);
    Object.defineProperty(menu, 'matches', { configurable: true, value: selector => selector === ':popover-open' ? open : matches(selector) });
    trigger.getBoundingClientRect = anchor.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height });
    await click(trigger);
    assert.equal(open, true);
    const remove = menu.querySelector('[data-delete-document], [data-delete-library]');
    remove.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, height: 0, width: 0 });
    await click(remove);
    const pop = f.$('#treeDeletePopover');
    assert.equal(open, false);
    assert.equal(anchor.classList.contains('is-delete-target'), true);
    assert.deepEqual([pop.dataset.side, pop.style.left, pop.style.top], expected);
    pop.querySelector('[data-tree-delete-pop=cancel]').click();
    assert.equal(anchor.classList.contains('is-delete-target'), false);
  }
});
test('directory search, file filters, pagination and view changes retain the current scope', () => {
  const f = fixture(); f.run("for (let i = 0; i < 10; i++) data.documents.push({ id: 'extra-' + i, title: '额外' + i, knowledgeBaseId: 'library', content: '', tagIds: [], metadata: {fileType: 'md'}, updatedAt: '2026-09-01T00:00:00Z' })");
  f.mount(); assert.equal(f.document.querySelectorAll('[data-document-row]').length, 20);
  const next = f.$('[data-note-directory-page-action=next]'); f.$('#noteDirectoryPagination').onclick({ target: next }); assert.equal(f.document.querySelectorAll('[data-document-row]').length, 3);
  f.$('#noteDirectoryFileType').value = 'txt'; f.$('#noteDirectoryFileType').onchange({ target: f.$('#noteDirectoryFileType') }); assert.equal(f.document.querySelectorAll('[data-document-row]').length, 6);
  f.$('#noteDirectorySearch').value = '笔记1'; f.$('#noteDirectorySearch').oninput({ target: f.$('#noteDirectorySearch') }); assert.equal(f.document.querySelectorAll('[data-document-row]').length, 2);
  assert.equal(f.document.querySelectorAll('.note-directory-card').length, 2);
  assert.equal(f.$('.note-directory-footer').hidden, true, 'Pagination hides when one page is enough');
});
test('tag home keeps counts, search, sort, pagination and escaped tag names without modifying persisted data', () => {
  const f = fixture(); f.run("data.noteTags[11].name = '<标签>'"); const before = f.run('JSON.stringify(data)'); f.home();
  assert.equal(f.$('.note-directory-description'), undefined); assert.match(f.$('.note-directory-count').textContent, /12 个标签/); assert.match(f.$('.note-directory-count').textContent, /11 篇笔记/);
  assert.equal(f.document.querySelectorAll('[data-note-tag-card]').length, 10);
  f.$('#noteTagHomePagination').onclick({ target: f.$('[data-note-tag-home-page-action=next]') }); assert.equal(f.document.querySelectorAll('[data-note-tag-card]').length, 2);
  f.$('#noteTagHomeSearch').value = '<标签>'; f.$('#noteTagHomeSearch').oninput({ target: f.$('#noteTagHomeSearch') }); assert.equal(f.$('.note-tag-home-card h3').textContent, '<标签>'); assert.equal(f.$('.note-tag-home-card h3').children.length, 0);
  f.$('#noteTagHomeSort').value = 'name'; f.$('#noteTagHomeSort').onchange({ target: f.$('#noteTagHomeSort') }); assert.equal(f.run('JSON.stringify(data)'), before);
});
test('untagged notes remain reachable through a visible button and real directory click handler', async () => {
  const f = fixture(); f.home(); const button = f.$('[data-note-tag-open=untagged]'); assert.ok(button, 'The untagged scope needs a user-facing entry');
  f.context.target = button; f.run('handleNoteTagDirectoryClick({target})'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.run('selectedNoteTagId'), 'untagged'); assert.equal(f.$('#noteDirectoryCount').textContent, '2 篇笔记');
});
test('tag directory maintains breadcrumb, scoped notes and new-note tag preset', () => {
  const f = fixture(); f.run("selectedNoteTagId = 'tag-0'; renderNoteTagDirectory(document.querySelector('#newNoteBtn'))");
  assert.ok(f.$('[data-note-tag-home]')); assert.equal(f.$('#noteDirectoryCount').textContent, '11 篇笔记'); assert.match(f.$('#newNoteBtn').title, /标签0/);
});
