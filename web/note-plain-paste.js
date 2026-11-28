// 粘贴到引用（包括要点块）里：Quill 一行只能有一种块格式，网页、Markdown 转换来的段落换行不带引用，
// 会把粘贴的文字挤成引用外的普通段落，光标也落到下一行。这里让粘贴的每一行都留在引用里，
// 末尾多出的空行去掉；标题、列表在引用里按普通文字保留（同 noteMarkdownBlockRule），表格和代码块不动。
function fitNotePasteToQuote(Delta, delta) {
  const ops = [];
  for (const op of delta.ops || []) {
    if (typeof op.insert !== 'string' || !op.insert.includes('\n')) { ops.push(op); continue; }
    op.insert.split('\n').forEach((text, index) => {
      if (index) ops.push({ insert: '\n', attributes: op.attributes });
      if (text) ops.push(op.attributes ? { insert: text, attributes: op.attributes } : { insert: text });
    });
  }
  const isLine = op => op.insert === '\n';
  const quoted = ops.map(op => {
    if (!isLine(op) || op.attributes?.table || op.attributes?.['code-block']) return op;
    const { align, indent } = op.attributes || {};
    return { insert: '\n', attributes: { ...(align && { align }), ...(indent && { indent }), blockquote: true } };
  });
  while (quoted.length && isLine(quoted.at(-1)) && quoted.at(-1).attributes?.blockquote) quoted.pop();
  return new Delta(quoted);
}

function keepNotePasteInQuote(quill) {
  const clipboard = quill.clipboard, Delta = window.Quill.import('delta');
  if (!clipboard || clipboard.memoKeepQuotePaste) return;
  clipboard.memoKeepQuotePaste = true;
  // onPaste 把目标行的格式传给 convert（HTML 和纯文本都会经过这里）。
  const convert = clipboard.convert;
  clipboard.convert = function convertIntoQuote(input = {}, formats = {}) {
    const delta = convert.call(this, input, formats);
    return formats.blockquote && !formats['code-block'] ? fitNotePasteToQuote(Delta, delta) : delta;
  };
  // Markdown 粘贴走 dangerouslyPasteHTML(index, html)，不带目标格式。
  const pasteHTML = clipboard.dangerouslyPasteHTML;
  clipboard.dangerouslyPasteHTML = function pasteIntoQuote(index, html, source) {
    if (typeof index !== 'number' || !quill.getFormat(index).blockquote || quill.getFormat(index)['code-block']) return pasteHTML.apply(this, arguments);
    const paste = fitNotePasteToQuote(Delta, this.convert({ html, text: '' }));
    quill.updateContents(new Delta().retain(index).concat(paste), source || 'api');
    quill.setSelection(index + paste.length(), 'silent');
  };
}

// 桌面版（WKWebView）不让网页在快捷键里调用 navigator.clipboard.readText()（会被直接拒绝），由宿主读取。
function readNoteClipboardText() {
  const desktop = window.memoKeepDesktop?.readClipboardText;
  return desktop ? desktop() : navigator.clipboard.readText();
}

function bindNotePlainPaste(quill, notify) {
  keepNotePasteInQuote(quill);
  const isMac = (window.memoKeepDesktop?.platform || navigator.platform || '').toLowerCase().match(/darwin|mac/);
  quill.root.addEventListener('keydown', async event => {
    const primary = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (event.defaultPrevented || event.isComposing || !primary || !event.shiftKey || event.altKey
      || (event.code !== 'KeyV' && event.key.toLowerCase() !== 'v')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat || !quill.isEnabled()) return;
    const range = quill.getSelection();
    if (!range) return;
    try {
      const text = String(await readNoteClipboardText()).replace(/\r\n?/g, '\n');
      const current = quill.getSelection();
      // Clipboard reads can finish after switching notes or moving the caret.
      if (!text || !quill.root.isConnected || !quill.isEnabled() || !quill.hasFocus()
        || current?.index !== range.index || current?.length !== range.length) return;
      quill.history.cutoff();
      // Use Quill's text-only insertion to keep target code/table formatting and undo.
      quill.clipboard.onPaste(range, { text });
      quill.history.cutoff();
    } catch {
      notify?.('无法读取剪贴板，请重新复制后再试', true);
    }
  }, true);
}
