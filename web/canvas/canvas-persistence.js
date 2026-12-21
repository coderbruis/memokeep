(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});
  // 存储明确拒绝、重试也不会成功的错误码；其余写入错误视为暂时的，稍后重试。
  const REJECTED = new Set(['CANVAS_READ_ONLY', 'NOT_FOUND', 'PERMISSION_DENIED', 'INVALID_DATA', 'CANVAS_QUOTA']);
  const RETRY_MIN = 2000, RETRY_MAX = 30000;

  // 在计算前固定编号和版本，重新计算分段时沿用同一组 UUID，避免写入成功但回执丢失后重复落笔。
  NS.strokeElements = async function strokeElements(ink, input) {
    const { style, raw, gain, stabilization, tolerance, elementId, z, version } = input;
    const strokes = await ink.commit(style, Float64Array.from(raw), gain, stabilization, tolerance);
    const tail = parseInt(elementId.slice(-8), 16);
    return strokes.map(({ bounds, bytes }, index) => ({
      elementId: elementId.slice(0, -8) + ((tail + index) >>> 0).toString(16).padStart(8, '0'),
      kind: 'stroke', z, version, payload: bytes,
      bounds: { minX: bounds[0], minY: bounds[1], maxX: bounds[2], maxY: bounds[3] },
    }));
  };

  // 支持整批保存的宿主共用一条写队列，旧适配器仍分别等待布局和元素。
  NS.createCanvasPersistence = function createCanvasPersistence({
    store, canvasId, stats, onError, report, active, readOnly, flushNotes, onBlocked,
    layout: readLayout, onLayout,
  }) {
    const atomic = typeof store.saveBatch === 'function';
    let disposed = false;
    let chain = Promise.resolve();
    let pendingWrites = 0;
    let busy = 0; // 排队中的修改数：有修改进行中时推迟视口查询，避免还没写入的本地修改被查询结果覆盖。
    const enqueue = task => {
      busy++;
      chain = chain.then(task).catch(error => {
        stats.error = String(error?.message || error);
        report();
        notify(error);
      }).finally(() => { busy--; });
      return chain;
    };
    // 只重试无副作用的笔迹计算。生成元素后，写入及重试由 write 独占，避免重复落笔。
    const failedPreparations = new Set();
    function enqueuePrepared(prepare, apply) {
      const run = async () => {
        let result;
        try { result = await prepare(); }
        catch (error) {
          failedPreparations.add(run);
          throw error;
        }
        await apply(result);
      };
      return enqueue(run);
    }
    // 抬笔时立即开始暂存，即使前一笔仍在排队。计算与重试必须等本笔草稿事务结束。
    function enqueueStroke(input, prepare, apply) {
      const staged = store.stageStroke?.(input);
      return enqueuePrepared(async () => {
        await staged;
        return prepare(input);
      }, apply);
    }
    // 同一段连续失败只提示一次，写入成功后重新计。
    let notified = false;
    const notify = error => { if (!notified) { notified = true; onError(error); } };
    let layoutTimer = 0, layoutDirty = false, layoutChain = Promise.resolve();
    let layoutVersion = 0, attemptedVersion = 0, queuedLayout = null, writingLayout = false;
    // 同一时刻最多保留正在写入和下一份布局。只有最新版本能确认保存或授权使用草稿离开。
    function queueLayout() {
      clearTimeout(layoutTimer);
      layoutTimer = 0;
      if (atomic) {
        if (!queuedLayout) {
          queuedLayout = true;
          layoutChain = enqueue(() => {
            queuedLayout = null;
            if (layoutDirty) return write([]);
          });
        }
        return layoutChain;
      }
      const version = layoutVersion;
      let layout;
      try { layout = readLayout(); }
      catch (error) {
        stats.error = String(error?.message || error);
        report(); onError(error);
        return layoutChain;
      }
      const scheduled = !!queuedLayout;
      queuedLayout = { layout, version };
      if (scheduled) return layoutChain;
      layoutChain = layoutChain.then(async () => {
        const job = queuedLayout;
        queuedLayout = null;
        writingLayout = true;
        attemptedVersion = job.version;
        try {
          const saved = await store.setLayout(canvasId, job.layout);
          if (job.version === layoutVersion) {
            layoutDirty = false;
            onLayout(saved || job.layout);
          }
        } catch (error) {
          stats.error = String(error?.message || error);
          report(); onError(error);
        } finally { writingLayout = false; }
      });
      return layoutChain;
    }
    function saveLayout({ now = false } = {}) {
      if ((readOnly() && !layoutDirty) || (!atomic && typeof store.setLayout !== 'function')) return layoutChain;
      layoutDirty = true;
      layoutVersion++;
      if (now) return queueLayout();
      clearTimeout(layoutTimer);
      layoutTimer = setTimeout(queueLayout, 300);
      return layoutChain;
    }
    // 暂时写不进去（数据库忙、磁盘暂不可用等）的操作留在本地继续显示，稍后连同新操作一起重试。
    // 元素操作可以安全重放：重复新增被忽略，删除留墓碑。
    let unsaved = [], retryTimer = 0, retryDelay = RETRY_MIN;
    async function write(ops) {
      const batch = unsaved.concat(ops);
      const version = atomic && layoutDirty ? layoutVersion : 0;
      if (!batch.length && !version) return;
      pendingWrites++; report();
      let layout;
      try {
        if (version) {
          clearTimeout(layoutTimer);
          layoutTimer = 0;
          // Even when the layout version is unchanged this batch may contain new elements.
          attemptedVersion = 0;
          layout = readLayout();
          attemptedVersion = version;
        }
        if (atomic) await store.saveBatch(canvasId, { ops: batch, layout });
        else await store.applyOps(canvasId, batch);
        unsaved = []; retryDelay = RETRY_MIN; notified = false; stats.error = '';
      } catch (error) {
        unsaved = batch;
        stats.error = String(error?.message || error);
        notify(error);
        clearTimeout(retryTimer);
        onBlocked();
        if (!disposed && !REJECTED.has(error?.code)) {
          retryTimer = setTimeout(() => enqueue(() => write([])), retryDelay);
          retryDelay = Math.min(RETRY_MAX, retryDelay * 2);
        }
        return;
      } finally { pendingWrites--; report(); }
      if (version && version === layoutVersion) {
        layoutDirty = false;
        onLayout(layout);
      }
    }
    let draining;
    async function drain() {
      for (const run of failedPreparations) enqueue(run);
      failedPreparations.clear();
      flushNotes();
      if (unsaved.length) { clearTimeout(retryTimer); enqueue(() => write([])); }
      // 落笔可能补页或产生便利贴写入。反复核对两个队尾，持续输入时保守地阻止关闭。
      let retried = false;
      for (let round = 0; round < 4; round++) {
        const operations = chain;
        await operations;
        flushNotes();
        if (layoutTimer) queueLayout();
        const layouts = layoutChain;
        await layouts;
        flushNotes();
        if (operations !== chain || layouts !== layoutChain || layoutTimer) continue;
        if (layoutDirty && !retried) {
          retried = true;
          queueLayout();
          continue;
        }
        break;
      }
      const pendingOperations = unsaved.length + busy + failedPreparations.size;
      return { success: !pendingOperations && !layoutDirty && !active(), pendingOperations, layoutSaved: !layoutDirty };
    }
    return {
      enqueue, enqueuePrepared, enqueueStroke, write, notify, saveLayout,
      get saving() { return pendingWrites > 0; },
      get busy() { return busy > 0; },
      get unsaved() { return unsaved; },
      flush() {
        if (!draining) draining = drain().finally(() => { draining = null; });
        return draining;
      },
      async canLeaveDraft() {
        if (writingLayout || queuedLayout || attemptedVersion !== layoutVersion) return false;
        if (failedPreparations.size || busy || active() || layoutTimer || !(unsaved.length || layoutDirty)) return false;
        const ops = unsaved, layout = layoutChain;
        if (atomic) {
          if (!await store.verifyDraft?.('batch')) return false;
        } else {
          if (ops.length && !await store.verifyDraft?.('ops')) return false;
          if (layoutDirty && !await store.verifyDraft?.('layout')) return false;
        }
        flushNotes();
        return !failedPreparations.size && !busy && !active() && !layoutTimer && attemptedVersion === layoutVersion && ops === unsaved && layout === layoutChain;
      },
      get unsavedCount() { return unsaved.length + busy + failedPreparations.size + Number(layoutDirty); },
      dispose() {
        disposed = true;
        clearTimeout(layoutTimer);
        clearTimeout(retryTimer);
      },
    };
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
