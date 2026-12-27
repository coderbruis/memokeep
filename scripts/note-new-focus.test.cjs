const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../web/note-tabs.js'), 'utf8');

async function create({ fileType = 'md', switched = false, editingTitle = false } = {}) {
  const calls = [];
  const title = { focus: () => calls.push('title'), select: () => calls.push('select'), matches: () => true };
  const body = { focus: () => calls.push('body'), ownerDocument: { activeElement: editingTitle ? title : null } };
  const editor = { editingMarkdownDocumentId: 'draft' };
  const context = vm.createContext({
    selectedNoteTagId: null, noteTagById: () => null,
    MemoKeepNoteFiles: { types: { md: { defaultTitle: '新笔记' }, txt: { defaultTitle: '文本' } } },
    applicationShell: {
      state: { editor, persistence: { data: { documents: [], cardNotebooks: [] } } },
      actions: { documentById: () => ({}), openMarkdownNoteEditor: async () => true },
      config: { uid: () => 'draft', $: selector => {
        if (selector === '#librariesView') return { classList: { remove() {} } };
        if (selector === '#inlineMarkdownNoteTitle') return title;
        if (selector.startsWith('#noteRichEditor ')) return body;
      } },
    },
    application: { domain: { comparableName: String }, views: { tabs: { renderNoteTabs() {} } },
      editor: { session: { saveNoteBeforeTabChange: async () => true } },
      state: { knowledge: { libraryById: () => ({ id: 'lib' }) } } },
    ready: async () => { calls.push('ready'); if (switched) editor.editingMarkdownDocumentId = 'other'; },
    fileType,
  });
  vm.runInContext(source, context);
  await vm.runInContext("captureActiveNoteDraft = ready; createNoteTab({kind:'knowledge',libraryId:'lib',fileType})", context);
  return calls;
}

test('new rich notes focus the first paragraph after loading and text files still select the title', async () => {
  assert.deepEqual(await create(), ['ready', 'body']);
  assert.deepEqual(await create({ fileType: 'txt' }), ['ready', 'title', 'select']);
});

test('loading a draft cannot steal focus from another tab or a title being edited', async () => {
  assert.deepEqual(await create({ switched: true }), ['ready']);
  assert.deepEqual(await create({ editingTitle: true }), ['ready']);
});

test('the naming dialog closes before the new note body receives focus', async () => {
  const calls = [];
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(require.resolve('../web/shell/notebooks.js'), 'utf8'), context);
  const fields = {
    '#newNoteFileType': { value: 'md' },
    '#newNoteName': { value: '测试' },
    '#newNoteLibrary': { value: 'lib' },
    '#newNoteNameForm button[type="submit"]': {},
    '#newNoteNameDialog': { close: () => calls.push('close') },
    '#noteRichEditor .ql-editor[contenteditable="true"]': { focus: () => calls.push('body') },
  };
  const notebooks = context.MemoKeepShell.createNotebooks({
    state: { editor: { editingMarkdownDocumentId: 'draft' }, persistence: {} },
    config: { $: selector => fields[selector] },
    env: {
      application: { state: { knowledge: { libraryById: id => ({ id }) } } },
      MemoKeepNoteFiles: { types: { md: {} } },
      createNoteTab: async () => ({ id: 'draft', metadata: { editorMode: 'note' } }),
    },
  });
  await notebooks.handleNewNoteNameSubmit({ preventDefault() {} });
  assert.deepEqual(calls, ['close', 'body']);
});
