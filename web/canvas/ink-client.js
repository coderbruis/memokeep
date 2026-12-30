// 页面调用笔迹 Worker 的 Promise 接口（普通脚本，挂在 window.MemoKeepInk）。
// 每个请求带递增 id，Worker 按 id 回复；Worker 出错时所有等待中的请求都会失败，不会一直挂起。
// 点数组的缓冲区会转移给 Worker，调用后原 Float64Array 不能再用；需要保留时先 slice()。
(function (global) {
  'use strict';

  function createInkClient(worker) {
    let nextId = 0;
    const pending = new Map();
    const failAll = message => {
      for (const { reject } of pending.values()) reject(new Error(message));
      pending.clear();
    };
    worker.onmessage = event => {
      const { id, error, ...result } = event.data || {};
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      if (error) entry.reject(new Error(error)); else entry.resolve(result);
    };
    worker.onerror = event => {
      global.MemoKeepDiagnostics?.record('ink.worker', event?.error, event);
      failAll(event?.message || '笔迹核心出错');
    };

    function call(request, transfer = []) {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        worker.postMessage({ id, request }, transfer);
      });
    }

    return {
      /** 书写中的轮廓：压力灵敏度（gain，1 为不变）+ 防抖（0–1）+ 轮廓。 */
      preview: (style, points, gain, stabilization, minDistance = 0.25) => call({ op: 'preview', style, points, gain, stabilization, minDistance }, Array.isArray(points) ? points.map(p => p.buffer) : [points.buffer]).then(r => r.polygon),
      /** 抬笔提交，返回一笔或多笔 { bytes, bounds }。 */
      commit: (style, points, gain, stabilization, minDistance = 0.25) =>
        call({ op: 'commit', style, points, gain, stabilization, minDistance }, [points.buffer]).then(r => r.strokes),
      /** 已存笔画的工具、颜色和轮廓，顺序与输入一致；损坏的数据为 null。 */
      render: payloads => call({ op: 'render', payloads }).then(r => r.strokes),
      /** 按输入顺序返回每笔的 [x, y, …]，整批超出点数限制时返回 null。 */
      recognitionStrokes: (payloads, maxPoints) => call({ op: 'recognitionStrokes', payloads, maxPoints }).then(r => r.strokes),
      /** 橡皮沿路径擦（circles 为扁平圆心），只返回擦到的笔画及剩下的几段。 */
      erase: (items, circles, r) => call({ op: 'erase', items, circles, r }).then(res => res.changes),
      /** 整笔擦除：返回碰到任一圆的笔画 id。 */
      hit: (items, circles, tolerance) => call({ op: 'hit', items, circles, tolerance }).then(r => r.ids),
      restyle: (payloads, strength) => call({ op: 'restyle', payloads, strength }).then(r => r.strokes),
      transform: (payloads, change) => call({ op: 'transform', payloads, change }).then(r => r.strokes),
      terminate() { failAll('笔迹核心已关闭'); worker.terminate(); },
    };
  }

  function startInkWorker(baseUrl = global.location?.href) {
    const client = createInkClient(new Worker(new URL('canvas/ink-worker.js', baseUrl), { type: 'module' }));
    // 提前初始化，输入事件里不等待网络、编译或 Worker 回包。旧宿主加载失败时保留异步路径。
    import(new URL('canvas/ink-core.js', baseUrl).href)
      .then(m => m.loadInkCore())
      .then(handle => { client.livePreview = request => handle(request).result.polygon; })
      .catch(() => {});
    return client;
  }

  global.MemoKeepInk = { createInkClient, startInkWorker };
})(typeof window !== 'undefined' ? window : globalThis);
