// WebView 本机恢复队列。SQLite 是正本，IndexedDB 仅保留未确认的操作和布局。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});
  const transient = new Set(['InvalidStateError', 'TransactionInactiveError', 'AbortError', 'UnknownError']);
  let opening;
  function database() {
    if (opening) return opening;
    const forget = () => { if (opening === pending) opening = null; };
    const pending = new Promise((resolve, reject) => {
      const request = global.indexedDB.open('memokeep-canvas-recovery', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('pending');
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('草稿库正被其他窗口占用'));
      request.onsuccess = () => {
        const db = request.result;
        if (opening !== pending) return db.close(); // 已报阻塞的请求仍可能稍后成功。
        db.onclose = forget;
        db.onversionchange = () => { forget(); db.close(); };
        resolve(db);
      };
    });
    opening = pending;
    pending.catch(forget);
    return pending;
  }

  async function access(mode, run, retry = true) {
    const pending = database();
    let db;
    try {
      db = await pending;
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('pending', mode);
        tx.onabort = () => reject(tx.error || new DOMException('画布草稿事务中断', 'AbortError'));
        try {
          const request = run(tx.objectStore('pending'));
          tx.oncomplete = () => resolve(request?.result);
        } catch (error) { tx.abort(); reject(error); }
      });
    } catch (error) {
      global.MemoKeepDiagnostics?.record('canvas.draft', error);
      // 关闭通知可能晚于下一笔。只淘汰出错的连接，并发落笔共用新连接。
      // 只按原键重试草稿事务，不重放笔迹计算和资料库写入。
      if (transient.has(error?.name)) {
        if (opening === pending) { opening = null; db?.close(); }
        if (retry) return access(mode, run, false);
      }
      throw error;
    }
  }

  // 兼容旧四段键。新增会话与批次号，重试时在同一事务内替换本会话的上一批。
  const journal = {
    keys: prefix => access('readonly', table => table.getAllKeys(global.IDBKeyRange.bound(prefix, [...prefix, []]))),
    read: key => access('readonly', table => table.get(key)),
    exists: async key => (await access('readonly', table => table.getKey(key))) !== undefined,
    replace: (key, value, previous, strokes = []) => access('readwrite', table => {
      table.put(value, key);
      if (previous) table.delete(previous);
      for (const raw of strokes) table.delete(raw);
    }),
    remove: key => access('readwrite', table => table.delete(key)),
  };

  // 编辑器存活期间跳过它的草稿。Web Lock 在窗口异常退出后由浏览器释放。
  const active = new Set();
  async function reserve(id) {
    if (!global.navigator?.locks) {
      if (active.has(id)) return null;
      active.add(id);
      return () => active.delete(id);
    }
    return new Promise((resolve, reject) => {
      global.navigator.locks.request('memokeep.canvas.' + id, { ifAvailable: true }, lock => {
        if (!lock) return resolve(null);
        return new Promise(release => resolve(release));
      }).catch(reject);
    });
  }

  async function recoverStroke(store, info, input) {
    const elements = await NS.strokeElements(NS.canvasInk(), input);
    if (!elements.length) return;
    if (input.noteId) {
      // Merge into the latest note. Never replace newer text or recreate a deleted note.
      if (!input.noteBounds) throw new Error('缺少便利贴位置，原始笔迹已保留');
      const rows = await store.queryViewport(info.canvasId, input.noteBounds);
      const current = rows.find(row => row.elementId === input.noteId && row.kind === NS.NOTE_KIND);
      const note = current && NS.readNote(current);
      if (!note) throw new Error('便利贴已移动或删除，原始笔迹已保留');
      const strokes = elements.map(element => ({ bytes: element.payload }));
      const next = NS.appendNoteInk(note, strokes, input.noteBounds, input.elementId);
      if (next === note) return;
      const element = { ...current, version: input.version, payload: new TextEncoder().encode(JSON.stringify(next)) };
      await store.applyOps(info.canvasId, [{ op: 'update', element }]);
      return;
    }
    const ops = elements.map(element => ({ op: 'add', element }));
    if (!store.saveBatch) return store.applyOps(info.canvasId, ops);
    const pages = NS.createPages(info.layout);
    const before = pages.size;
    for (const element of elements) pages.cover(element.bounds);
    const layout = pages.size === before ? undefined : { anchors: [], ...info.layout, pages: pages.toPages() };
    await store.saveBatch(info.canvasId, { ops, layout });
    if (layout) info.layout = layout;
  }

  async function recover(store, info, prefix, choose, log, warning) {
    const sessions = new Map();
    let pending;
    try { pending = await log.keys(prefix); }
    catch {
      warning('无法检查本机草稿，原草稿将保留。仍可写入资料库。');
      return true;
    }
    for (const key of pending) {
      const kind = key[3], session = key[4] || JSON.stringify(prefix);
      if (!['ops', 'layout', 'stroke', 'batch'].includes(kind)) continue;
      if (!sessions.has(session)) sessions.set(session, []);
      sessions.get(session).push(key);
    }
    for (const [id, keys] of sessions) {
      const release = await reserve(id);
      if (!release) continue;
      try {
        // 枚举后另一个实例可能已确认并清理，获得锁后重新读取。
        const rows = [];
        for (const key of keys) {
          let value;
          try { value = await log.read(key); }
          catch {
            warning('无法读取本机草稿，原草稿将保留。仍可写入资料库。');
            return true;
          }
          if (value !== undefined) rows.push({ key, value });
        }
        if (!rows.length) continue;
        const choice = await choose(info.title);
        if (choice !== 'recover' && choice !== 'discard') return false;
        // 先恢复已生成的批次与旧布局，再把未计算的笔迹合入最新状态。
        const order = { ops: 0, layout: 1, batch: 2, stroke: 3 };
        rows.sort((a, b) => order[a.key[3]] - order[b.key[3]] || (a.key[5] || 0) - (b.key[5] || 0));
        for (const { key, value } of rows) {
          if (choice === 'recover') {
            if (key[3] === 'ops') await store.applyOps(info.canvasId, value);
            else if (key[3] === 'stroke') await recoverStroke(store, info, value);
            else if (key[3] === 'batch') {
              await store.saveBatch(info.canvasId, value);
              if (value.layout) info.layout = value.layout;
            } else info.layout = await store.setLayout(info.canvasId, value) || value;
          }
          try { await log.remove(key); }
          catch (error) {
            if (choice === 'discard') throw error;
            warning('已恢复到资料库，但未清理本机草稿。再次打开时请核对后再恢复。');
          }
        }
      } finally { release(); }
    }
    return true;
  }

  async function prepareCanvasStore(store, info, choose, { log = journal, warn = () => {} } = {}) {
    if (!store.meta) return store;
    const { deviceId, workspaceId, draftSource } = await store.meta();
    if (!deviceId) throw new Error('无法确定画布库身份');
    const prefix = [deviceId, workspaceId || '', info.canvasId];
    const session = Array.from(global.crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
    let warned = false;
    function warning(message) {
      if (!warned) { warned = true; warn(message); }
    }
    // 只接收原生库已确认的改绑来源。旧键保留到用户明确处理，取消或中断后仍可重试。
    const sources = draftSource && draftSource !== workspaceId ? [[deviceId, draftSource, info.canvasId], prefix] : [prefix];
    for (const source of sources) {
      if (!await recover(store, info, source, choose, log, warning)) return null;
    }
    const release = await reserve(session);
    if (!release) throw new Error('无法创建独立画布会话');
    const durable = new Map();
    const previous = new Map();
    const strokes = new Map();
    let batch = 0;
    // 抬笔后先保存原始采样。生成操作后在同一草稿事务内替换。
    async function stageStroke(input) {
      if (strokes.has(input.elementId)) return;
      const key = [...prefix, 'stroke', session, ++batch];
      try {
        await log.replace(key, input);
        strokes.set(input.elementId, key);
      } catch { warning('本机未能暂存笔迹，正在尝试直接保存到资料库。'); }
    }
    async function clearStroke(id) {
      const key = strokes.get(id);
      if (!key) return;
      try { await log.remove(key); strokes.delete(id); }
      catch { warning('未能清理原始笔迹草稿，再次打开时请核对。'); }
    }
    const protect = (kind, method) => async (id, value) => {
      if (id !== info.canvasId) throw new Error('画布编号已变化');
      const key = [...prefix, kind, session, ++batch];
      let confirmed = previous.get(kind);
      durable.delete(kind);
      const ops = kind === 'batch' ? value.ops : kind === 'ops' ? value : [];
      const ids = strokes.size ? ops.map(op => op.strokeId || op.element?.elementId).filter(id => strokes.has(id)) : [];
      try {
        await log.replace(key, value, confirmed, ids.map(id => strokes.get(id)));
        for (const id of ids) strokes.delete(id);
        confirmed = key;
        previous.set(kind, key);
        durable.set(kind, key);
      } catch {
        warning('本机草稿暂不可用，将直接保存到资料库。');
      }
      // 即使草稿超额也尝试写正本。正本失败时由编辑器保留整批并重试。
      const result = await store[method](id, value);
      NS.sessionObserver?.committed();
      for (const id of ids) if (strokes.has(id)) await clearStroke(id);
      if (confirmed) {
        try {
          await log.remove(confirmed);
          if (previous.get(kind) === confirmed) previous.delete(kind);
        }
        catch { warning('已保存到资料库，但未清理本机草稿。再次打开时请核对后再恢复。'); }
      }
      if (durable.get(kind) === key) durable.delete(kind);
      return result;
    };
    return {
      ...store, release, stageStroke, clearStroke,
      hasDraft: kind => durable.has(kind),
      async verifyDraft(kind) {
        // 退出前复核真实批次，覆盖浏览器回收、其他窗口清理及无 Web Locks 的环境。
        const key = durable.get(kind);
        if (!key) return false;
        try {
          const exists = await log.exists(key);
          return exists && key === durable.get(kind);
        } catch { return false; }
      },
      ...(store.saveBatch ? { saveBatch: protect('batch', 'saveBatch') } : {}),
      applyOps: protect('ops', 'applyOps'),
      setLayout: protect('layout', 'setLayout'),
    };
  }
  NS.prepareCanvasStore = prepareCanvasStore;
})(typeof window !== 'undefined' ? window : globalThis);
