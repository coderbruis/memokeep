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

// 其余可编辑区域（备忘录标题、AI 助手输入框、搜索框等）的「粘贴为纯文本」。
// 旧版 Chromium 宿主原生支持 Cmd + Shift + V；macOS WKWebView 没有这个快捷键，按下去什么也不发生，这里补上。
// 在 document 冒泡阶段处理：Quill 正文（bindNotePlainPaste）和笔记文本模式已经自己处理并阻止了默认行为，这里跳过。
const NOTE_PLAIN_PASTE_INPUTS = new Set(['', 'text', 'search', 'url', 'email', 'tel']);
function isNotePlainPasteKey(event, isMac) {
  const primary = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  return primary && event.shiftKey && !event.altKey && !event.isComposing && (event.code === 'KeyV' || event.key?.toLowerCase() === 'v');
}
function plainPasteTarget(element) {
  if (!element || element.disabled || element.readOnly) return null;
  if (element.localName === 'textarea') return element;
  if (element.localName === 'input') return NOTE_PLAIN_PASTE_INPUTS.has(String(element.getAttribute('type') || '').toLowerCase()) ? element : null;
  return element.isContentEditable ? element : null;
}
function bindGlobalNotePlainPaste(doc) {
  if (!doc || doc.memoKeepPlainPaste) return;
  doc.memoKeepPlainPaste = true;
  const view = window;
  doc.addEventListener('keydown', async event => {
    const isMac = (window.memoKeepDesktop?.platform || navigator.platform || '').toLowerCase().match(/darwin|mac/);
    if (event.defaultPrevented || !isNotePlainPasteKey(event, isMac)) return;
    const target = plainPasteTarget(doc.activeElement);
    if (!target) return;
    event.preventDefault();
    if (event.repeat) return;
    const field = target.localName !== 'input' && target.localName !== 'textarea' ? null : target;
    const before = field ? [field.selectionStart, field.selectionEnd] : null;
    let text;
    try { text = String(await readNoteClipboardText()).replace(/\r\n?/g, '\n'); } catch {
      const toast = doc.getElementById('toast');
      if (toast) { toast.textContent = '无法读取剪贴板，请重新复制后再试'; toast.classList.add('error'); toast.classList.remove('hidden'); view.setTimeout(() => toast.classList.add('hidden'), 3200); }
      return;
    }
    // 读剪贴板期间焦点或光标变了就不插入，避免粘到别处。
    if (!text || doc.activeElement !== target || (field && (field.selectionStart !== before[0] || field.selectionEnd !== before[1]))) return;
    if (target.localName === 'input') text = text.replace(/\n+/g, ' ');
    // insertText 和打字一样：保留撤销、遵守 maxlength、触发 input 事件。
    if (doc.execCommand('insertText', false, text) || !field) return;
    field.setRangeText(text, field.selectionStart, field.selectionEnd, 'end');
    field.dispatchEvent(new view.InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: text }));
  });
}
if (typeof document !== 'undefined') bindGlobalNotePlainPaste(document);
