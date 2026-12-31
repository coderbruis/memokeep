// 每个客户端只保留一个本机键。仅写入固定短码，绝不拼接错误正文、调用栈或用户内容。
(function (root) {
  'use strict';
  if (!root.addEventListener || root.MemoKeepDiagnostics) return;
  const key = 'memokeep.diagnostics.v1';
  const stages = new Set([
    'runtime', 'promise', 'startup', 'operation', 'save', 'sync', 'canvas.sync', 'library.sync', 'canvas', 'canvas.draft', 'ink.worker',
    'ink.model', 'ink.trajectory', 'ink.vision', 'ink.timeout', 'ink.multiword', 'ink.disagree',
  ]);
  const codes = new Set([
    'TypeError', 'SyntaxError', 'RangeError', 'ReferenceError', 'NetworkError', 'TimeoutError',
    'QuotaExceededError', 'SecurityError', 'InvalidStateError', 'DataError', 'NotAllowedError',
    'AbortError', 'UnknownError', 'TransactionInactiveError', 'DataCloneError',
    'INVALID_DATA', 'RECOGNITION_FAILED', 'CANVAS_READ_ONLY', 'CANVAS_QUOTA', 'NOT_FOUND',
    'PERMISSION_DENIED', 'WORKSPACE_MISMATCH', 'STORAGE_FAILURE', 'SQLITE_FULL', 'SQLITE_BUSY',
  ]);
  const recent = new Map();
  function record(stage, error, event) {
    try {
      if (!stages.has(stage)) return;
      const { code: value, name } = error || {};
      const code = codes.has(value) ? value : codes.has(name) ? name : '';
      const now = Date.now(), id = stage + (code ? ' ' + code : '');
      const last = recent.get(id);
      if (now >= last && now - last < 60000) return;
      recent.set(id, now);
      let site = '';
      if (event && Number.isSafeInteger(event.lineno) && event.lineno > 0) {
        const file = /(?:^|\/)(app|tauri-desktop|diagnostics|canvas-(?:board|editor|handwriting|toolbar|renderer)|ink-(?:client|worker|core))\.js$/.exec(event.filename?.split(/[?#]/)[0]);
        site = ' ' + (file?.[1] || 'script') + ':' + event.lineno +
          (Number.isSafeInteger(event.colno) ? ':' + event.colno : '');
      }
      const line = new Date(now).toISOString() + ' ' + id + site;
      const storage = root.localStorage;
      const previous = storage.getItem(key) || '';
      // 最多 32 行、2048 个 ASCII 字符（按 UTF-16 计最多 4 KiB），仅淘汰完整行。
      const lines = previous && previous.length <= 2048 && !/[^\x20-\x7e\n]/.test(previous)
        ? previous.split('\n').slice(-31) : [];
      lines.push(line);
      while (lines.length > 1 && lines.join('\n').length > 2048) lines.shift();
      storage.setItem(key, lines.join('\n'));
    } catch { /* 存储被禁用或写满时仍保留原有错误处理。 */ }
  }
  root.MemoKeepDiagnostics = { record };
  root.addEventListener('error', event => record('runtime', event.error, event));
  root.addEventListener('unhandledrejection', event => record('promise', event.reason));
})(globalThis);
