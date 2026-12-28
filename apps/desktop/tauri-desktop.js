import '../../web/diagnostics.js';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import StateMerge from '../../web/state-merge.js';
import Search from '../../web/domain/content-search.js';

const { mergeWindowData, applyDataPatch, createDataPatch } = StateMerge;
const scope = 'desktop';
const readSnapshot = async () => { await prepareRecords(); return invoke('plugin:memokeep-workspace|read', { scope }); };
const readFields = fields => invoke('plugin:memokeep-workspace|read_fields', { fields });
const bridgeError = error => error instanceof Error ? error : new Error(error?.message || String(error));
let updatingIndex;
let recordPreparation;
async function prepareRecords() {
  return recordPreparation ??= (async () => {
    const status = await invoke('plugin:memokeep-workspace|record_status');
    if (!status || typeof status.enabled !== 'boolean') return false;
    if (!status.enabled && status.isolated && getCurrentWindow().label === 'main') {
      await invoke('plugin:memokeep-workspace|activate_records', { expectedRevision: status.revision, confirm: true });
      return true;
    }
    return status.enabled;
  })().catch(error => { recordPreparation = undefined; throw bridgeError(error); });
}

async function writeRecordChanges(patch, token, context) {
  const notes = patch.fields.filter(field => field.kind === 'entities' && ['documents', 'cardDocuments'].includes(field.key));
  if (!notes.length || notes.some(field => field.beforeOrder || field.afterOrder) || patch.reviewBaseline || !await prepareRecords()) return null;
  const ordinary = patch.fields.filter(field => !notes.includes(field));
  for (let attempt = 0; attempt < 3; attempt++) {
    const requests = notes.map(field => ({ field: field.key, changes: field.changes.map(row => ({ id: row.id, value: null })) }));
    const selected = await invoke('plugin:memokeep-workspace|read_records', { requests });
    const other = ordinary.length ? await readFields(ordinary.map(field => field.key)) : null;
    if (other && other.revision !== selected.revision) continue;
    const data = { ...selected.data, ...other?.data }, merged = applyDataPatch(data, patch);
    const records = notes.map(field => ({ field: field.key, changes: field.changes.map(row => ({ id: row.id, value: merged[field.key]?.find(value => value.id === row.id) || null })) }));
    const updated = Object.fromEntries(ordinary.filter(field => Object.hasOwn(merged, field.key)).map(field => [field.key, merged[field.key]]));
    const removed = ordinary.filter(field => !Object.hasOwn(merged, field.key)).map(field => field.key);
    const versions = !ordinary.length && !context && selected.versions;
    let saved;
    try { saved = await invoke('plugin:memokeep-workspace|write_records', { expectedRevision: selected.revision, records, updated, removed, ...(versions ? { versions } : {}), ...(context ? { context } : {}) }); }
    catch (error) { if (error?.code === 'STALE_REVISION') continue; throw error; }
    const response = { fields: patch.fields.map(field => field.kind === 'entities'
      ? { ...field, changes: field.changes.map(row => ({ id: row.id, before: row.before, after: merged[field.key]?.find(value => value.id === row.id) })) }
      : { ...field, after: merged[field.key] }) };
    const refreshRequired = token !== selected.revision || saved?.rebased === true;
    return { patch: response, token: refreshRequired ? null : (saved?.revision ?? saved), refreshRequired };
  }
  throw new Error('其他窗口正在保存，请重试。');
}

async function searchContent(query) {
  const terms = Search.searchTerms(query);
  for (let attempt = 0; attempt < 3; attempt++) {
    const rows = await invoke('plugin:memokeep-workspace|query_search', { terms, allowDelta: true });
    if (Array.isArray(rows)) return rows;
    updatingIndex ??= (async () => {
      const snapshot = rows || await readSnapshot();
      try {
        await invoke('plugin:memokeep-workspace|index_search', {
          incremental: !!rows,
          revision: snapshot.revision, entries: Search.indexContent(snapshot.data),
        });
      } catch (error) {
        if (error?.code !== 'STALE_REVISION') throw error;
      }
    })().finally(() => { updatingIndex = undefined; });
    await updatingIndex;
  }
  return Search.searchContent((await readSnapshot()).data, query);
}

async function imageCommand(name, args) {
  try { return await invoke(`plugin:memokeep-workspace|${name}`, args); }
  catch (error) { throw bridgeError(error); }
}

async function workspaceBackup(action, token) {
  try { return await invoke('plugin:memokeep-workspace|workspace_backup', { request: { action, token } }); }
  catch (error) { throw bridgeError(error); }
}

async function saveNoteImage({ bytes, name }) {
  const blob = new Blob([bytes]);
  if (blob.size > 25 * 1024 * 1024) throw new Error('图片不能超过 25 MB');
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return imageCommand('save_image', { bytes: dataUrl.slice(dataUrl.indexOf(',') + 1), name: name || '' });
}

async function chooseNoteImage() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/png,image/jpeg,image/gif,image/webp';
  input.hidden = true;
  document.body.append(input);
  try {
    const file = await new Promise(resolve => {
      input.addEventListener('change', () => resolve(input.files[0]), { once: true });
      input.addEventListener('cancel', () => resolve(null), { once: true });
      input.click();
    });
    return file ? await saveNoteImage({ bytes: file, name: file.name }) : null;
  } finally {
    input.remove();
  }
}

async function save(data, base, context) {
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const snapshot = await readSnapshot();
      const merged = mergeWindowData(base ?? snapshot.data, data, snapshot.data);
      try {
        await invoke('plugin:memokeep-workspace|write', { scope, expectedRevision: snapshot.revision, data: merged, ...(context ? { context } : {}) });
        return merged;
      } catch (error) {
        if (error?.code !== 'STALE_REVISION') throw error;
      }
    }
    throw new Error('其他窗口正在保存，请重试。');
  } catch (error) {
    throw bridgeError(error);
  }
}

async function readChanges(token) {
  try {
    if (token != null && (await readFields([])).revision === token) return { patch: { fields: [] }, token };
    const { data, revision } = await readSnapshot();
    return { data, token: revision };
  } catch (error) { throw bridgeError(error); }
}

async function writeChanges(patch, token, context) {
  const keys = patch.fields.map(field => field.key);
  const fields = patch.reviewBaseline ? [...new Set([...keys, 'reviewRecords'])] : keys;
  try {
    const records = await writeRecordChanges(patch, token, context);
    if (records) return records;
    for (let attempt = 0; attempt < 3; attempt++) {
      const selected = token == null ? null : await readFields(fields);
      const matches = selected !== null && selected.revision === token;
      const { data, revision } = matches ? selected : await readSnapshot();
      const merged = applyDataPatch(data, patch);
      const response = matches ? { patch: createDataPatch(data, merged) } : { data: merged };
      const removed = keys.filter(key => !Object.hasOwn(merged, key));
      const updated = Object.fromEntries(keys.filter(key => Object.hasOwn(merged, key)).map(key => [key, merged[key]]));
      let saved;
      try {
        saved = await invoke('plugin:memokeep-workspace|write_fields', { expectedRevision: revision, updated, removed, ...(context ? { context } : {}) });
      } catch (error) {
        if (error?.code === 'STALE_REVISION') continue;
        throw error;
      }
      return { ...response, token: saved };
    }
    throw new Error('其他窗口正在保存，请重试。');
  } catch (error) { throw bridgeError(error); }
}

function subscribe(callback) {
  let disposed = false;
  const registration = listen('workspace-changed', () => { if (!disposed) callback(); });
  registration.catch(console.error);
  return () => {
    if (disposed) return;
    disposed = true;
    void registration.then(dispose => dispose(), console.error);
  };
}

const speechCommand = (name, args) => invoke(`plugin:memokeep-workspace|speech_${name}`, args)
  .catch(error => { throw bridgeError(error); });
const speechListeners = new Set();
let speechRegistration;
const registerSpeechEvents = () => speechRegistration ??= listen('workspace-speech', ({ payload }) => {
  for (const callback of speechListeners) callback(payload);
}).catch(error => { speechRegistration = undefined; throw error; });
const speechControl = action => speechCommand('control', { action });

function desktopEvent(name, callback) {
  let released = false;
  const registration = listen(name, ({ payload }) => { if (!released) callback(payload); });
  registration.catch(console.error);
  return () => {
    if (released) return;
    released = true;
    void registration.then(dispose => dispose(), console.error);
  };
}

const petCommand = (name, args) => invoke(`plugin:memokeep-workspace|pet_${name}`, args)
  .catch(error => { throw bridgeError(error); });

const pomodoroCommand = (name, args) => invoke(`plugin:memokeep-workspace|pomodoro_${name}`, args)
  .catch(error => { throw bridgeError(error); });

const openedFileListeners = new Set();
let openedFileRegistration;
function watchOpenedFiles() {
  return openedFileRegistration ??= listen('workspace-files', () => {
    for (const callback of openedFileListeners) callback();
  }).catch(error => { openedFileRegistration = undefined; throw bridgeError(error); });
}
const fileCommand = (name, args) => invoke(`plugin:memokeep-workspace|files_${name}`, args)
  .catch(error => { throw bridgeError(error); });

// 画布存储（canvas.sqlite3）：接口与 web/canvas/memory-store.js 相同；笔画二进制经 base64 传输。
// 错误保留 code（CANVAS_QUOTA、CANVAS_READ_ONLY 等），页面据此提示开通会员或切换只读。
const canvasError = error => { throw Object.assign(bridgeError(error), error?.code ? { code: error.code } : {}); };
// 读写都走 canvas_call（{ op, ...参数 }，与 iPad 的 C 接口同一套请求）；导出另走 canvas_save_export。
const canvasCall = (op, args = {}) => invoke('plugin:memokeep-workspace|canvas_call', { request: { op, ...args } }).catch(canvasError);
const canvasCommand = (name, args) => invoke(`plugin:memokeep-workspace|canvas_${name}`, args).catch(canvasError);
function bytesToBase64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(text);
}
function base64ToBytes(text) {
  const raw = atob(text), bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
const wireElement = element => ({ ...element, payload: bytesToBase64(element.payload) });
const wireOps = ops => ops.map(op => op.op === 'delete'
  ? { op: 'delete', elementId: op.elementId, version: op.version }
  : { op: op.op, element: wireElement(op.element) });
const canvasStore = {
  meta: () => canvasCall('meta'),
  listCanvases: () => canvasCall('list'),
  createCanvas: (canvasId, title, paper = null, organization = null) => canvasCall('create', { canvasId, title, paper, organization }),
  organize: (canvasId, organization) => canvasCall('organize', { canvasId, organization }),
  searchNotes: (query, after = 0, canvasIds = null) => canvasCall('searchNotes', { query, after, canvasIds }),
  deleteCanvas: canvasId => canvasCall('delete', { canvasId }),
  chooseWritable: canvasIds => canvasCall('chooseWritable', { canvasIds }),
  applyOps: (canvasId, ops) => canvasCall('apply', { canvasId, ops: wireOps(ops) }),
  saveBatch: (canvasId, { ops, layout }) => canvasCall('saveBatch', { canvasId, ops: wireOps(ops), layout }),
  queryViewport: async (canvasId, bounds) => (await canvasCall('query', { canvasId, bounds })).map(element => ({ ...element, payload: base64ToBytes(element.payload) })),
  renameCanvas: (canvasId, title) => canvasCall('rename', { canvasId, title }),
  setPaper: (canvasId, paper) => canvasCall('setPaper', { canvasId, paper }),
  setLayout: (canvasId, layout) => canvasCall('setLayout', { canvasId, layout }),
  putAsset: data => canvasCall('putAsset', { data }),
  getAsset: assetId => canvasCall('getAsset', { assetId }),
  purgeAssets: () => canvasCall('purgeAssets'),
  // 导出图片：弹出系统「存储为」窗口；返回保存路径，取消时返回 null。
  saveExport: ({ fileName, format, bytes }) => canvasCommand('save_export', { fileName, format, data: bytesToBase64(bytes) }),
};

window.memoKeepDesktop = {
  canvas: canvasStore,
  platform: 'darwin',
  nativeDocumentDrop: /^Mac/.test(globalThis.navigator?.platform || '') && !(globalThis.navigator?.maxTouchPoints > 1),
  read: async () => {
    try { return (await readSnapshot()).data; }
    catch (error) { throw bridgeError(error); }
  },
  write: save,
  readChanges,
  writeChanges,
  recordStorageStatus: () => invoke('plugin:memokeep-workspace|record_status'),
  async activateRecordStorage({ confirm = false } = {}) {
    if (!confirm) throw new Error('请先确认记录存储升级；原数据未修改。');
    const status = await invoke('plugin:memokeep-workspace|record_status');
    await invoke('plugin:memokeep-workspace|activate_records', { expectedRevision: status.revision, confirm: true });
    recordPreparation = Promise.resolve(true);
    return invoke('plugin:memokeep-workspace|record_status');
  },
  listNoteSummaries: async (collection = 'documents', offset = 0, limit = 50) => await prepareRecords()
    ? invoke('plugin:memokeep-workspace|note_summaries', { collection, offset, limit }) : null,
  async readNoteRecord(collection, id, knownRevision = null) {
    if (!await prepareRecords()) return null;
    if (knownRevision != null) {
      const current = await readFields([]);
      // The caller keeps its own token invalidation if another window commits after this check.
      if (current.revision === knownRevision) return { unchanged: true, revision: current.revision };
    }
    const result = await invoke('plugin:memokeep-workspace|read_records', { requests: [{ field: collection, changes: [{ id, value: null }] }] });
    return { revision: result.revision, record: result.data[collection]?.[0] || null };
  },
  searchContent,
  // 粘贴为纯文本：WKWebView 不让网页在快捷键里直接读剪贴板，由宿主读取（只有文字）。
  readClipboardText: () => invoke('plugin:memokeep-workspace|read_clipboard_text'),
  readLinkPreview: (url, options = {}) => invoke('plugin:memokeep-workspace|read_link_preview', { url, refresh: options.refresh === true })
    .catch(error => ({ error: error?.message || String(error) })),
  readLinkPreviewImage: url => invoke('plugin:memokeep-workspace|read_link_preview_image', { url })
    .catch(error => ({ error: error?.message || String(error) })),
  async takeOpenedNoteFiles() {
    // Subscribe before the readiness/drain call; the SQLite queue survives earlier events.
    await watchOpenedFiles();
    return fileCommand('pending');
  },
  onNoteFilesOpened(callback) {
    openedFileListeners.add(callback);
    void watchOpenedFiles().catch(console.error);
    return () => openedFileListeners.delete(callback);
  },
  acknowledgeOpenedNoteFile: id => fileCommand('ack', { id }),
  releaseOpenedNoteFile: token => fileCommand('revoke', { token }),
  saveFileToDirectory: ({ token, fileName, content }) => fileCommand('save', { token, fileName, content }),
  onNativeFileDrag: callback => desktopEvent('workspace-file-drag', callback),
  onNativeFileError: callback => desktopEvent('workspace-file-error', callback),
  onNativeFileDrop: callback => desktopEvent('workspace-file-drop', callback),
  backupPreviewSupported: true,
  exportBackup: () => workspaceBackup('export'),
  exportModuleJson: () => workspaceBackup('exportModules'),
  markdownPublishing: true,
  getMarkdownPublishStatus: () => invoke('plugin:memokeep-workspace|publishing_status'),
  chooseKnowledgeStorageFolder: () => invoke('plugin:memokeep-workspace|choose_publish_directory'),
  importBackup: options => {
    if (options.apply) return workspaceBackup('apply', options.apply);
    if (options.cancel) return workspaceBackup('cancel', options.cancel);
    if (options.undo) return workspaceBackup('undo');
    if (options.status) return workspaceBackup('status');
    return workspaceBackup('preview');
  },
  onDataChanged: subscribe,
  getLocalDataPath: () => invoke('plugin:memokeep-workspace|data_path'),
  notify: input => invoke('plugin:memokeep-workspace|desktop_notify', {
    notification: typeof input === 'string' ? { title: 'MemoKeep', body: input } : input,
  }).catch(error => { console.warn('系统通知未发送', error); return false; }),
  // 不带参数：把主窗口叫到前面；桌面伙伴带上页面（review / growth / memos / cards）时由主窗口打开那一页。
  openApp: view => (view ? petCommand('open', { target: String(view) }) : invoke('plugin:memokeep-workspace|open_app')).catch(error => { throw bridgeError(error); }),
  // 桌面伙伴（小久）：主窗口显示 / 隐藏；伙伴窗口自己读摘要、拖动、弹右键菜单。
  showPet: () => petCommand('visible', { visible: true }),
  hidePet: () => petCommand('visible', { visible: false }),
  onPetEvent: callback => desktopEvent('workspace-pet', callback),
  // 桌宠通知：主窗口在小久的气泡里显示一段文字和最多两个按钮；按钮按下时主窗口从 onPetEvent 收到
  // { type: 'notice', id, action }。小久被隐藏时返回 false，不会因此重新出现。
  showPetNotice: notice => petCommand('notice', { notice }),
  clearPetNotice: id => petCommand('notice_clear', { id: String(id) }),
  onPetNotice: callback => desktopEvent('pet-notice', callback),
  petNoticeAction: (id, action, open = false) => petCommand('notice_action', { id: String(id), action: String(action), open: open === true }),
  async readPetSummary() {
    const data = (await readFields(['cards', 'settings'])).data || {};
    const cards = Array.isArray(data.cards) ? data.cards : [], now = Date.now();
    return {
      dueCount: cards.filter(card => card.status === 'active' && card.dueAt <= now).length,
      cardCount: cards.length,
      growth: globalThis.MemoKeepDomain?.engagementSummary?.({ ...data, cards }, now),
    };
  },
  getPetPosition: async () => (await petCommand('position')) || { x: 0, y: 0 },
  setPetPosition: (position, save = false) => petCommand('move', { x: Number(position?.x), y: Number(position?.y), save: save === true }),
  showPetContextMenu: () => petCommand('menu'),
  startReview: () => petCommand('open', { target: 'review' }),
  onRequestClose(callback) {
    return getCurrentWindow().onCloseRequested(event => {
      event.preventDefault();
      return callback(false);
    }).catch(console.error);
  },
  confirmClose: () => getCurrentWindow().destroy(),
  setNoteWindowTitle: title => getCurrentWindow().setTitle(title),
  reminders: {
    check: activeReceipt => invoke('plugin:memokeep-workspace|reminders_check', { activeReceipt: activeReceipt || null }).catch(error => { throw bridgeError(error); }),
    acknowledge: receipt => invoke('plugin:memokeep-workspace|reminders_ack', { receipt }).catch(error => { throw bridgeError(error); }),
    onDue: callback => desktopEvent('workspace-reminders', callback),
  },
  pomodoro: {
    get: () => pomodoroCommand('get'),
    command: (command, payload = {}) => pomodoroCommand('command', { command, payload }),
    onState: callback => desktopEvent('workspace-pomodoro', callback),
    onOpenPanel: callback => desktopEvent('workspace-pomodoro-open', callback),
    // Only the pinned timer window may read or move its own position.
    getFloatPosition: () => pomodoroCommand('float_position'),
    moveFloat: (position, save = false) => pomodoroCommand('float_move', { x: Number(position?.x), y: Number(position?.y), save: save === true }),
    getFloatPointer: () => pomodoroCommand('float_pointer'),
  },
  speech: {
    available: () => speechCommand('available').catch(() => false),
    status: (language = 'zh-CN') => speechCommand('status', { language }).catch(() => ({ supported: false })),
    async start(id, terms = [], options = {}) {
      await registerSpeechEvents();
      return speechCommand('start', { id, terms, options });
    },
    stop: () => speechControl('stop'),
    cancel: () => speechControl('cancel'),
    openSettings: code => speechCommand('settings', { code }),
    onEvent(callback) {
      speechListeners.add(callback);
      return () => speechListeners.delete(callback);
    },
  },
  saveNoteImage,
  chooseNoteImage,
  readNoteImage: id => imageCommand('read_image', { id }),
  deleteNoteImage: id => imageCommand('delete_image', { id }),
};
