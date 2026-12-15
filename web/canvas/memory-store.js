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

  const validBounds = b => b && [b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite) && b.minX <= b.maxX && b.minY <= b.maxY;
  const intersects = (a, b) => a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;
  const byLayer = (...args) => NS.byLayer(...args);

  function createMemoryCanvasStore() {
    const canvases = new Map();

    function canvas(id) {
      const c = canvases.get(id);
      if (!c || c.deletedAt) throw new Error('画布不存在');
      return c;
    }

    return {
      async listCanvases() {
        return [...canvases.values()].filter(c => !c.deletedAt).sort((a, b) => b.updatedAt - a.updatedAt)
          .map(c => ({ canvasId: c.canvasId, title: c.title, createdAt: c.createdAt, updatedAt: c.updatedAt, writable: true }));
      },
      async createCanvas(canvasId, title, now = Date.now()) {
        if (canvases.has(canvasId)) throw new Error('画布已存在');
        canvases.set(canvasId, { canvasId, title, createdAt: now, updatedAt: now, elements: new Map(), tombstones: new Set(), journal: 0 });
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
            if (!e?.elementId || !validBounds(e.bounds) || !(e.payload instanceof Uint8Array)) throw new Error('元素数据无效');
            if (op.op === 'update' && e.kind === 'stroke') throw new Error('笔画提交后不可修改');
          } else if (op.op !== 'delete') throw new Error(`未知操作：${op.op}`);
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
