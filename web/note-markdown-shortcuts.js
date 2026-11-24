// Editors currently applying a Markdown conversion; their own edits must not trigger the input fallback.
const noteMarkdownTransforming = new WeakSet();

// Block rules shared by the space keybinding and the typed-input fallback. Returns [format, value] or null.
function noteMarkdownBlockRule(line, prefixText) {
  const formats = line.formats();
  // Once a heading exists, spaces must not reinterpret its text as another block.
  if (formats.table || formats.header || formats['code-block']) return null;
  const prefix = prefixText.replace(/^ {0,3}/, '');
  const heading = /^(#{1,6})$/.exec(prefix);
  const task = /^(?:[-+*] )?\[([ xX]?)\]$/.exec(prefix);
  // 引用（包括要点块）里不能再套列表或标题：Quill 一行只能有一种块格式，转换会把这一行挤出引用。
  // 「1. 」「- 」等留作普通文字，导出 Markdown 时仍是引用里的列表。
  if (formats.blockquote && (heading || task || /^(?:[-+*]|\d{1,9}[.)])$/.test(prefix))) return null;
  if (heading) return ['header', heading[1].length];
  if (prefix === '>') return ['blockquote', true];
  if (/^[-+*]$/.test(prefix)) return ['list', 'bullet'];
  if (/^\d{1,9}[.)]$/.test(prefix)) return ['list', 'ordered'];
  if (task) return ['list', /x/i.test(task[1]) ? 'checked' : 'unchecked'];
  return null;
}

function createNoteMarkdownBindings() {
  const Delta = window.Quill.import('delta');
  const escaped = (text, index) => {
    let slashes = 0;
    while (index > 0 && text[--index] === '\\') slashes += 1;
    return slashes % 2 === 1;
  };
  const contextAt = (quill, range, context) => {
    const event = context.event;
    if (!quill.isEnabled() || range.length || event.isComposing || event.keyCode === 229
      || quill.selection.composing || event.altKey || event.ctrlKey || event.metaKey) return null;
    const [line, offset] = quill.getLine(range.index);
    if (!line || line.formats()['code-block']) return null;
    const start = quill.getIndex(line);
    const prefix = quill.getText(start, offset);
    // getText omits embeds; offsets must still refer to the original document.
    if (prefix.length !== offset) return null;
    return { line, offset, start, prefix };
  };
  const finish = (quill, delta, index) => {
    noteMarkdownTransforming.add(quill);
    try {
      quill.history.cutoff();
      quill.updateContents(delta, 'user');
      quill.setSelection(index, 0, 'user');
      quill.history.cutoff();
      quill.scrollSelectionIntoView();
    } finally { noteMarkdownTransforming.delete(quill); }
  };
  const transformBlock = (quill, state, format, value, space) => {
    const length = state.offset + (space ? 1 : 0);
    // Retain the typed space in history so one undo recovers the literal Markdown.
    if (space) {
      noteMarkdownTransforming.add(quill);
      try { quill.insertText(state.start + state.offset, ' ', 'user'); }
      finally { noteMarkdownTransforming.delete(quill); }
    }
    const delta = new Delta().retain(state.start).delete(length)
      .retain(state.line.length() - length - 1).retain(1, { [format]: value });
    finish(quill, delta, state.start);
    return false;
  };
  return {
    // Handle the whole line instead of Quill's current text leaf (which changes with inline formatting).
    'list autofill': false,
    // 多级列表：光标在列表项的任意位置按 Tab 都缩进一级（Quill 默认只在行首缩进，行中插入制表符）。
    // Shift+Tab 同样在任意位置减少一级（下面的 indent 负责 Tab）。
    outdent: {
      key: 'Tab', shiftKey: true, format: ['blockquote', 'indent', 'list'],
      handler(range, context) {
        if (context.format.table || context.format['code-block']) return true;
        if (range.length === 0 && context.offset !== 0 && !context.format.list) return true;
        this.quill.format('indent', '-1', 'user');
        return false;
      }
    },
    indent: {
      key: 'Tab', format: ['blockquote', 'indent', 'list'],
      handler(range, context) {
        if (context.format.table || context.format['code-block']) return true;
        if (range.length === 0 && context.offset !== 0 && !context.format.list) return true;
        this.quill.format('indent', '+1', 'user');
        return false;
      }
    },
    'markdown block': {
      key: ' ', collapsed: true,
      handler(range, context) {
        const state = contextAt(this.quill, range, context);
        if (!state || context.format.code || context.format.link) return true;
        const rule = noteMarkdownBlockRule(state.line, state.prefix);
        return rule ? transformBlock(this.quill, state, rule[0], rule[1], true) : true;
      }
    },
    'markdown code fence': {
      key: 'Enter', collapsed: true,
      handler(range, context) {
        const state = contextAt(this.quill, range, context);
        if (!state || state.line.statics.blotName !== 'block' || context.format.code || context.format.link
          || state.offset !== state.line.length() - 1) return true;
        const fence = /^ {0,3}(?:```|~~~)([\w-]{1,32})?$/.exec(state.prefix);
        if (!fence) return true;
        return transformBlock(this.quill, state, 'code-block', fence[1]?.toLowerCase() || true, false);
      }
    },
    'markdown inline': {
      key: ['*', '_', '~', '`'], shiftKey: null, collapsed: true,
      handler(range, context) {
        const quill = this.quill;
        const state = contextAt(quill, range, context);
        if (!state || context.format.code || context.format.link) return true;
        const text = state.prefix + context.event.key;
        const rules = [['**', 'bold'], ['__', 'bold'], ['~~', 'strike'], ['*', 'italic'], ['_', 'italic'], ['`', 'code']];
        for (const [marker, format] of rules) {
          if (!text.endsWith(marker)) continue;
          const end = text.length - marker.length;
          const start = text.lastIndexOf(marker, end - marker.length);
          if (start < 0 || escaped(text, start) || escaped(text, end) || text[start - 1] === marker[0]) continue;
          const body = text.slice(start + marker.length, end);
          if (!body || body.trim() !== body || body.includes(marker[0])) continue;
          // Underscores inside identifiers remain literal, including Unicode identifiers.
          if (marker[0] === '_' && /[\p{L}\p{N}_]/u.test(text[start - 1] || '')) continue;
          const preceding = text.slice(0, start);
          const openCode = preceding.split('').reduce((count, char, index) => count + (char === '`' && !escaped(preceding, index) ? 1 : 0), 0) % 2;
          if (format !== 'code' && openCode) continue;
          const index = state.start + start;
          const content = quill.getContents(index, range.index - index);
          if (content.ops.some(op => typeof op.insert !== 'string' || op.attributes?.code || op.attributes?.link)) continue;
          quill.insertText(range.index, context.event.key, 'user');
          const delta = new Delta().retain(index).delete(marker.length)
            .retain(body.length, { [format]: true }).delete(marker.length);
          const caret = range.index + 1 - marker.length * 2;
          finish(quill, delta, caret);
          // Continue typing after the closing marker without extending the converted style.
          quill.format(format, false, 'silent');
          return false;
        }
        return true;
      }
    }
  };
}

// WebKit and input methods may deliver the space with keyCode 229 / isComposing, or
// without a matching keydown, so the binding above never sees it. Fall back to the
// committed text: a user-typed space after a block marker converts the same way.
function bindNoteMarkdownInputRules(quill) {
  const Delta = window.Quill.import('delta');
  let timer = null, attempts = 0;
  const convert = index => {
    timer = null;
    if (!quill.isEnabled() || noteMarkdownTransforming.has(quill)) return;
    // Wait until the input method commits; editing the line mid-composition breaks it.
    if (quill.composition?.isComposing || quill.selection.composing) {
      if (attempts++ < 20) timer = setTimeout(() => convert(index), 50);
      return;
    }
    if (index >= quill.getLength() || !/^[ \u00a0]$/.test(quill.getText(index, 1))) return;
    const [line, offset] = quill.getLine(index);
    if (!line || line.statics.blotName !== 'block' && line.statics.blotName !== 'list' && line.statics.blotName !== 'blockquote') return;
    const start = quill.getIndex(line), prefix = quill.getText(start, offset);
    // getText omits embeds; offsets must still refer to the original document.
    if (prefix.length !== offset) return;
    const marker = quill.getFormat(Math.max(start, index - 1), 1);
    if (marker.code || marker.link) return;
    const rule = noteMarkdownBlockRule(line, prefix);
    if (!rule) return;
    const length = offset + 1, selection = quill.getSelection();
    const delta = new Delta().retain(start).delete(length).retain(line.length() - length - 1).retain(1, { [rule[0]]: rule[1] });
    noteMarkdownTransforming.add(quill);
    try {
      quill.history.cutoff();
      quill.updateContents(delta, 'user');
      // Keep the caret where the user is typing; it moves left by the removed marker.
      const caret = selection && selection.index > index ? Math.max(start, selection.index - length) : start;
      quill.setSelection(caret, 0, 'user');
      quill.history.cutoff();
    } finally { noteMarkdownTransforming.delete(quill); }
  };
  const onChange = (delta, _old, source) => {
    if (source !== 'user' || noteMarkdownTransforming.has(quill)) return;
    const ops = delta.ops || [];
    const retain = typeof ops[0]?.retain === 'number' && !ops[0].attributes ? ops[0].retain : 0;
    const insert = ops[retain ? 1 : 0];
    if (ops.length !== (retain ? 2 : 1) || typeof insert?.insert !== 'string' || insert.attributes && Object.keys(insert.attributes).some(key => key === 'code' || key === 'link')) return;
    // Only a space typed right after a line-start marker, e.g. "#" + " ".
    if (!/[ \u00a0]$/.test(insert.insert) || insert.insert.length > 2) return;
    clearTimeout(timer); attempts = 0;
    const index = retain + insert.insert.length - 1;
    timer = setTimeout(() => convert(index), 0);
  };
  quill.on('text-change', onChange);
  return () => { clearTimeout(timer); quill.off('text-change', onChange); };
}
