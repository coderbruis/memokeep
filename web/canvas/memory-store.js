// 内存版画布存储（开发调试用，刷新即清空）。接口与 crates/memokeep-storage/src/canvas.rs 的 CanvasStore 对应，
// 之后换成 Tauri（桌面）或 Capacitor + Rust 静态库（iPad）的实现时，画布页面不用改。
// 规则与 Rust 版一致：同 ID 重复新增被忽略；删除留墓碑，迟到的新增不会让已删元素复活；笔画不可修改。
// 3 张可写画布的限额只在 Rust 版实现，这里不做。
//
// 元素：{ elementId, kind, z, bounds: { minX, minY, maxX, maxY }, payload: Uint8Array, version }
// 操作：{ op: 'add', element } | { op: 'update', element } | { op: 'delete', elementId, version }
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});

  const fail = (message, code) => Object.assign(new Error(message), { code });
  const validBounds = b => b && [b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite) && b.minX <= b.maxX && b.minY <= b.maxY;
  const intersects = (a, b) => a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;
  const byLayer = (...args) => NS.byLayer(...args);

  function createMemoryCanvasStore() {
    const canvases = new Map();
    const assets = new Map(); // assetId → { mime, data(base64) }

    function canvas(id) {
      const c = canvases.get(id);
      if (!c || c.deletedAt) throw fail('画布不存在', 'NOT_FOUND');
      return c;
    }

    return {
      async listCanvases() {
        return [...canvases.values()].filter(c => !c.deletedAt).sort((a, b) => b.updatedAt - a.updatedAt)
          .map(c => ({ canvasId: c.canvasId, title: c.title, createdAt: c.createdAt, updatedAt: c.updatedAt, writable: true, paper: c.paper ? { ...c.paper } : null, layout: c.layout ? JSON.parse(JSON.stringify(c.layout)) : null }));
      },
      /** 第三个参数是纸张设置（paper.js 的格式，可省略）；为兼容旧调用，传数字时当作时间。 */
      async createCanvas(canvasId, title, paper = null, now = Date.now()) {
        if (typeof paper === 'number') { now = paper; paper = null; }
        if (canvases.has(canvasId)) throw new Error('画布已存在');
        const clean = paper ? NS.normalizePaper(paper) : null;
        canvases.set(canvasId, { canvasId, title, paper: clean, createdAt: now, updatedAt: now, elements: new Map(), tombstones: new Set(), journal: 0 });
      },
      /** 更换纸张：不算编辑，不改更新时间。 */
      async setPaper(canvasId, paper) {
        const c = canvas(canvasId);
        c.paper = NS.normalizePaper(paper);
        return { ...c.paper };
      },
      /** 保存布局（页面与定位点），校验规则同 Rust 版。 */
      async setLayout(canvasId, layout) {
        const c = canvas(canvasId);
        c.layout = NS.normalizeLayout(layout);
        c.updatedAt = Date.now();
        return JSON.parse(JSON.stringify(c.layout));
      },
      /** 图片资源：按内容编号，同一张图只存一份。 */
      async putAsset(data) {
        const a = await NS.imageAssetOf(data);
        if (!assets.has(a.assetId)) assets.set(a.assetId, { mime: a.mime, data: a.data });
        return { assetId: a.assetId, mime: a.mime, size: a.size };
      },
      async getAsset(assetId) {
        const a = assets.get(assetId);
        return a ? { assetId, mime: a.mime, data: a.data } : null;
      },
      /** 可写名单只在 Rust 版有意义（限额）；内存版所有画布都可写。 */
      async chooseWritable() {},
      /** 改名不算编辑，不改更新时间；与 Rust 版一样去掉首尾空白，最长 80 字。 */
      async renameCanvas(canvasId, title) {
        const c = canvas(canvasId), clean = String(title ?? '').trim();
        if (!clean || [...clean].length > 80) throw fail('画布名称不能为空，最长 80 个字', 'INVALID_DATA');
        c.title = clean;
        return clean;
      },
      async deleteCanvas(canvasId, now = Date.now()) {
        canvas(canvasId).deletedAt = now;
      },
      /** 一批操作要么全部生效，要么都不生效。 */
      async applyOps(canvasId, ops, now = Date.now()) {
        const c = canvas(canvasId);
        for (const op of ops) {
          if (op.op === 'add' || op.op === 'update') {
            const e = op.element;
            if (!e?.elementId || !validBounds(e.bounds) || !(e.payload instanceof Uint8Array)) throw fail('元素数据无效', 'INVALID_DATA');
            if (op.op === 'update' && e.kind === 'stroke') throw fail('笔画提交后不可修改', 'INVALID_DATA');
          } else if (op.op !== 'delete') throw fail(`未知操作：${op.op}`, 'INVALID_DATA');
        }
        let applied = 0, ignored = 0;
        for (const op of ops) {
          if (op.op === 'add') {
            const e = op.element;
            if (c.elements.has(e.elementId) || c.tombstones.has(e.elementId)) { ignored++; continue; }
            c.elements.set(e.elementId, { ...e, bounds: { ...e.bounds } });
            applied++;
          } else if (op.op === 'update') {
            const e = op.element, old = c.elements.get(e.elementId);
            if (!old || old.version === e.version) { ignored++; continue; }
            c.elements.set(e.elementId, { ...e, bounds: { ...e.bounds } });
            applied++;
          } else {
            if (!c.elements.delete(op.elementId)) { ignored++; c.tombstones.add(op.elementId); continue; }
            c.tombstones.add(op.elementId);
            applied++;
          }
        }
        c.journal += ops.length;
        c.updatedAt = now;
        return { applied, ignored };
      },
      /** 与视口相交的元素，按层级从下到上。 */
      async queryViewport(canvasId, bounds) {
        return [...canvas(canvasId).elements.values()].filter(e => intersects(e.bounds, bounds)).sort(byLayer);
      },
    };
  }

  NS.createMemoryCanvasStore = createMemoryCanvasStore;
})(typeof window !== 'undefined' ? window : globalThis);
