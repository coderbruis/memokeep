const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const domino = require('@mixmark-io/domino');
const { noteTagFixture: fixture } = require('./fixtures/note-tags.cjs');

function domFixture() {
  const window = domino.createWindow('<button id="noteTagsNav"></button><div id="noteTagTree"></div><div id="knowledgeTree"></div>');
  const data = { noteTags: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
    documents: [{ id: 'first', title: 'First', tagIds: ['a'] }, { id: 'second', title: 'Second', tagIds: ['b'] }] };
  const f = fixture(data, undefined, window.document);
  f.run('noteTagTreeExpanded = true; renderSidebarNoteTags()');
  return { ...f, window, document: window.document, data };
}

test('expanding one tag preserves other root DOM, handlers, popover state and scroll position', () => {
  const f = domFixture();
  const first = f.tree.children[0], other = f.tree.children[1], button = other.querySelector('button');
  const menu = other.querySelector('[popover]'); menu.openForTest = true;
  let clicks = 0; button.addEventListener('click', () => clicks++);
  other.scrollLeft = 31; f.tree.scrollLeft = 17;
  f.run("expandedNoteTagIds.add('a'); renderSidebarNoteTags()");
  assert.ok(f.tree.children[0] !== first, 'Expanded root needs updated contents');
  assert.ok(f.tree.children[1] === other, 'Unchanged root retains its DOM');
  assert.ok(other.querySelector('button') === button, 'Unchanged button retains its DOM');
  button.dispatchEvent(new f.window.Event('click'));
  assert.equal(clicks, 1);
  assert.equal(menu.openForTest, true);
  assert.equal(other.scrollLeft, 31); assert.equal(f.tree.scrollLeft, 17);
  assert.match(f.tree.children[0].innerHTML, /data-note-tag-document="first"/);
});

test('selection changes and the real knowledge-tree refresh preserve unchanged tag groups', () => {
  const f = domFixture(), groups = Array.from(f.tree.children);
  f.run("selectedNoteTagId = 'b'; renderSidebarNoteTags()");
  assert.ok(groups.every((group, index) => f.tree.children[index] === group), 'Selection preserves root DOM');
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/shell/knowledge.js'), 'utf8'), f.context);
  const knowledgeTree = f.document.querySelector('#knowledgeTree');
  knowledgeTree.replaceChildren = () => { knowledgeTree.innerHTML = ''; };
  const knowledge = f.context.MemoKeepShell.createKnowledge({
    state: { persistence: { applicationDataReady: false }, knowledge: { knowledgeTreeCollapsed: true } },
    config: { $: selector => f.document.querySelector(selector) }, actions: { syncSidebarSelection() {} },
    env: { renderSidebarNoteTags: f.context.renderSidebarNoteTags, updateSidebarDirectoryToggle() {} }
  });
  knowledge.renderSidebarKnowledgeTree(); knowledge.renderSidebarKnowledgeTree();
  assert.ok(groups.every((group, index) => f.tree.children[index] === group), 'Knowledge refresh preserves root DOM');
});

test('note titles and direct memberships update only affected tag roots', () => {
  const f = domFixture();
  f.run("expandedNoteTagIds.add('a'); expandedNoteTagIds.add('b'); renderSidebarNoteTags()");
  const first = f.tree.children[0], other = f.tree.children[1];
  f.data.documents[0].title = 'Renamed'; f.context.renderSidebarNoteTags();
  assert.ok(f.tree.children[0] !== first, 'Title changes update the owning root');
  assert.ok(f.tree.children[1] === other, 'Title changes preserve unrelated roots');
  assert.match(f.tree.children[0].innerHTML, /Renamed/);
  f.data.documents[0].tagIds = ['b']; f.context.renderSidebarNoteTags();
  assert.doesNotMatch(f.tree.children[0].innerHTML, /data-note-tag-document="first"/);
  assert.match(f.tree.children[1].innerHTML, /data-note-tag-document="first"/);
  assert.match(f.tree.children[1].innerHTML, /data-note-tag-document="second"/);
});

test('root additions, removals, reordering and external replacements invalidate rendered-node reuse', () => {
  const f = domFixture(), first = f.tree.children[0];
  f.data.noteTags.push({ id: 'c', name: 'C' }); f.context.renderSidebarNoteTags();
  assert.equal(f.tree.children.length, 3); assert.ok(f.tree.children[0] !== first, 'Root additions rebuild the structure');
  f.data.noteTags.reverse(); f.context.renderSidebarNoteTags();
  assert.match(f.tree.children[0].innerHTML, /data-note-tag-directory="c"/);
  f.data.noteTags = f.data.noteTags.filter(tag => tag.id !== 'c'); f.context.renderSidebarNoteTags();
  assert.equal(f.tree.children.length, 2);
  const expected = f.tree.innerHTML;
  f.tree.innerHTML = '<div>external replacement</div>'; f.context.renderSidebarNoteTags();
  assert.equal(f.tree.innerHTML, expected);
  f.tree.appendChild(f.document.createTextNode('external text')); f.context.renderSidebarNoteTags();
  assert.equal(f.tree.innerHTML, expected);
});

test('collapse and empty-tag rendering discard previous root references before reopening', () => {
  const f = domFixture(), first = f.tree.children[0];
  f.tree.replaceChildren = () => { f.tree.innerHTML = ''; };
  f.run('noteTagTreeExpanded = false; renderSidebarNoteTags()');
  assert.equal(f.tree.children.length, 0);
  f.run('noteTagTreeExpanded = true; renderSidebarNoteTags()');
  assert.ok(f.tree.children[0] !== first, 'Reopening creates fresh root DOM');
  f.data.noteTags = []; f.context.renderSidebarNoteTags();
  assert.match(f.tree.innerHTML, /还没有标签/);
  f.data.noteTags = [{ id: 'a', name: 'New A' }]; f.context.renderSidebarNoteTags();
  assert.match(f.tree.innerHTML, /New A/);
  assert.ok(f.tree.children[0] !== first, 'An empty tag tree discards old root DOM');
});

test('descendant lookup follows reverse-ordered trees, cycles and children of missing parents', () => {
  const f = fixture({ documents: [], noteTags: [
    { id: 'leaf', parentId: 'child' }, { id: 'child', parentId: 'root' }, { id: 'root' },
    { id: 'a', parentId: 'b' }, { id: 'b', parentId: 'a' }, { id: 'orphan', parentId: 'missing' }
  ] });
  const ids = id => [...f.context.noteTagDescendantIds(id)].sort();
  assert.deepEqual(ids('root'), ['child', 'leaf', 'root']);
  assert.deepEqual(ids('a'), ['a', 'b']);
  assert.deepEqual(ids('missing'), ['missing', 'orphan']);
  assert.deepEqual(ids('unknown'), ['unknown']);
});

test('deep reverse-ordered descendant traversal visits parent links a bounded number of times', () => {
  let reads = 0;
  const count = 500;
  const noteTags = Array.from({ length: count }, (_, index) => ({ id: `tag-${index}`,
    get parentId() { reads++; return index ? `tag-${index - 1}` : null; } })).reverse();
  const f = fixture({ documents: [], noteTags });
  assert.equal(f.context.noteTagDescendantIds('tag-0').size, count);
  assert.ok(reads <= count * 6, `Read parent links ${reads} times for ${count} tags`);
});

test('opening a tag directory builds descendants once and still toggles direct or inherited notes', async () => {
  const f = fixture({ noteTags: [{ id: 'root', name: 'Root' }, { id: 'child', name: 'Child', parentId: 'root' }],
    documents: [{ id: 'doc', title: 'Note', tagIds: ['child'] }] });
  let calls = 0;
  const descendants = f.context.noteTagDescendantIds;
  f.context.noteTagDescendantIds = id => { calls++; return descendants(id); };
  f.context.renderSidebarNoteTags = () => {};
  await f.context.openNoteTagDirectory('root', { toggleExpanded: true });
  assert.equal(calls, 1);
  assert.equal(f.run("expandedNoteTagIds.has('root')"), true);
  await f.context.openNoteTagDirectory('root', { toggleExpanded: true });
  assert.equal(f.run("expandedNoteTagIds.has('root')"), false);
  const previous = calls;
  await f.context.openNoteTagDirectory('unknown', { toggleExpanded: true });
  assert.equal(f.run('selectedNoteTagId'), 'all');
  assert.equal(calls, previous);
});

test('sidebar tag indexing keeps direct membership, source order and one row for repeated tag IDs', () => {
  const f = fixture({ noteTags: [{ id: 'root', name: 'Root' }, { id: 'child', name: 'Child', parentId: 'root' }, { id: 'empty', name: 'Empty' }],
    documents: [
      { id: 'first', title: 'First', tagIds: ['root', 'root'] },
      { id: 'child-note', title: 'Child note', tagIds: ['child'] },
      { id: 'second', title: 'Second', tagIds: ['root'] },
      { id: 'untagged', title: 'Untagged' }
    ] });
  f.run("noteTagTreeExpanded = true; expandedNoteTagIds.add('root'); expandedNoteTagIds.add('child'); renderSidebarNoteTags()");
  const rows = [...f.tree.innerHTML.matchAll(/data-note-tag-document="([^"]+)" data-source-note-tag="([^"]+)"/g)].map(match => [match[1], match[2]]);
  assert.deepEqual(rows, [['child-note', 'child'], ['first', 'root'], ['second', 'root']]);
  assert.match(f.tree.innerHTML, /data-note-tag-directory="empty"/);
  assert.doesNotMatch(f.tree.innerHTML, /data-note-tag-document="untagged"/);
});

test('sidebar tag expansion reads document assignments a bounded number of times', () => {
  let reads = 0;
  const documents = Array.from({ length: 100 }, (_, index) => ({ id: `note-${index}`, title: 'Note', get tagIds() { reads++; return ['tag-0']; } }));
  const f = fixture({ documents, noteTags: Array.from({ length: 100 }, (_, index) => ({ id: `tag-${index}`, name: `Tag ${index}` })) });
  f.run('noteTagTreeExpanded = true; renderSidebarNoteTags()');
  assert.ok(reads <= documents.length * 4, `Read assignments ${reads} times for ${documents.length} documents`);
  assert.equal((f.tree.innerHTML.match(/data-note-tag-directory=/g) || []).length, 100);
});

test('an empty tag tree never inspects note assignments', () => {
  const f = fixture({ noteTags: [], documents: [{ get tagIds() { throw new Error('unneeded document scan'); } }] });
  f.run('noteTagTreeExpanded = true; renderSidebarNoteTags()');
  assert.match(f.tree.innerHTML, /还没有标签/);
});

test('sidebar tag selection highlights only the active source tag for the edited note', () => {
  const window = domino.createWindow('<div class="shell"><section id="librariesView" class="view"></section><div class="note-tag-nav-group"><button id="noteTagsNav"></button><div id="noteTagTree"></div></div></div>');
  Object.defineProperty(window.Element.prototype, 'dataset', {
    configurable: true,
    get() {
      const map = {};
      for (const attr of this.attributes || []) {
        if (attr.name.startsWith('data-')) {
          const key = attr.name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          map[key] = attr.value;
        }
      }
      return map;
    }
  });
  const data = {
    noteTags: [{ id: 'tag-a', name: '算法' }, { id: 'tag-b', name: '批量卡片' }],
    documents: [{ id: 'note-1', title: 'Agent核心架构', tagIds: ['tag-a', 'tag-b'] }]
  };
  const f = fixture(data, undefined, window.document);
  f.context.applicationShell.config.$ = selector => window.document.querySelector(selector);
  f.context.applicationShell.config.$$ = selector => Array.from(window.document.querySelectorAll(selector));
  f.context.applicationShell.state.editor.editingMarkdownDocumentId = 'note-1';
  f.run("noteTagTreeExpanded = true; expandedNoteTagIds.add('tag-a'); expandedNoteTagIds.add('tag-b'); renderSidebarNoteTags()");

  // Opened from knowledge base (selectedNoteTagId is null): no tag row should be highlighted.
  assert.equal(f.run("activeNoteTagSource('note-1')"), null);
  assert.equal(window.document.querySelectorAll('#noteTagTree [data-note-tag-document].active').length, 0);
  assert.equal(window.document.querySelectorAll('#noteTagTree .tree-document-row.is-row-active').length, 0);

  // Opened from tag-b: only the row under tag-b is highlighted, not tag-a.
  f.run("selectedNoteTagId = 'tag-b'; syncNoteTagSelection('libraries')");
  assert.equal(f.run("activeNoteTagSource('note-1')"), 'tag-b');
  const activeButtons = Array.from(window.document.querySelectorAll('#noteTagTree [data-note-tag-document].active'));
  assert.deepEqual(activeButtons.map(btn => btn.dataset.sourceNoteTag), ['tag-b']);
  assert.equal(window.document.querySelectorAll('#noteTagTree .tree-document-row.is-row-active').length, 1);

  // If tag-b is removed from the note while editing, tag selection clears so knowledge tree can take over.
  data.documents[0].tagIds = ['tag-a'];
  f.run("syncNoteTagSelection('libraries')");
  assert.equal(f.run("activeNoteTagSource('note-1')"), null);
  assert.equal(window.document.querySelectorAll('#noteTagTree [data-note-tag-document].active').length, 0);
});
