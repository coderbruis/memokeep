/**
 * 画布布局：拼成可写区域的页面（按行列编号）和定位点。
 * 布局随画布保存在存储里（Rust `CanvasLayout`，见 memokeep-storage canvas.rs），校验规则与之一致。
 * 这里只有纯数据与几何，不碰 DOM；编辑器负责显示和交互。
 */
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};

  const PAGE_W = 768, PAGE_H = 1024;
  const PAGES_MAX = 400, ANCHORS_MAX = 9, INDEX_MAX = 1000, NAME_MAX = 80;
  const JSON_MAX = 64 * 1024; // 与 Rust 版 LAYOUT_JSON_MAX 一致
  const DIRS = [[1, 0, '右'], [-1, 0, '左'], [0, 1, '下'], [0, -1, '上']];
  const EXPAND_MODES = ['both', 'vertical', 'horizontal'];
  const normalizeExpand = v => (EXPAND_MODES.includes(v) ? v : 'both');

  function invalid(message) {
    const error = new Error(`页面布局无效：${message}`);
    error.code = 'INVALID_DATA';
    return error;
  }

  /** 规范化并校验布局；不合法时抛出 INVALID_DATA（与 Rust 版一致）。 */
  function normalizeLayout(layout) {
    const pages = Array.isArray(layout?.pages) ? layout.pages : null;
    if (!pages || !pages.length || pages.length > PAGES_MAX) throw invalid(`页面数应在 1–${PAGES_MAX} 之间`);
    const seen = new Set(), outPages = [];
    for (const p of pages) {
      if (!Array.isArray(p) || p.length !== 2 || !p.every(v => Number.isInteger(v) && Math.abs(v) <= INDEX_MAX)) throw invalid('页面位置超出范围');
      const k = `${p[0]},${p[1]}`;
      if (seen.has(k)) throw invalid('页面重复');
      seen.add(k);
      outPages.push([p[0], p[1]]);
    }
    const anchors = Array.isArray(layout.anchors) ? layout.anchors : [];
    if (anchors.length > ANCHORS_MAX) throw invalid(`定位点最多 ${ANCHORS_MAX} 个`);
    const outAnchors = anchors.map(a => {
      const id = String(a?.id ?? ''), name = String(a?.name ?? '');
      if (!id || id.length > 64 || [...name].length > NAME_MAX) throw invalid('定位点名称或编号无效');
      if (![a.wx, a.wy, a.z].every(Number.isFinite) || a.z <= 0) throw invalid('定位点位置无效');
      return { ...a, id, name, wx: a.wx, wy: a.wy, z: a.z };
    });
    // 新版本加的字段（不认识的）原样保留，和 Rust 版一致；整体大小设上限。
    const out = { ...layout, pages: outPages, anchors: outAnchors };
    if (JSON.stringify(out).length > JSON_MAX) throw invalid('布局数据过大');
    return out;
  }

  /**
   * 页面集合。`layout` 为空（旧画布）时只有 (0,0) 一页。
   * 修改方法返回是否真的有变化，调用方据此决定要不要保存。
   */
  function createPages(layout) {
    const tiles = new Map();
    const key = (c, r) => `${c},${r}`;
    const put = (c, r) => tiles.set(key(c, r), { c, r });
    let expand, allowedDirs;
    function replace(next) {
      expand = normalizeExpand(next?.expand);
      allowedDirs = expand === 'vertical' ? DIRS.filter(([dc]) => dc === 0)
        : expand === 'horizontal' ? DIRS.filter(([, dr]) => dr === 0) : DIRS;
      tiles.clear();
      for (const [c, r] of next?.pages?.length ? next.pages : [[0, 0]]) put(c, r);
    }
    replace(layout);
    const rect = p => ({ x: p.c * PAGE_W, y: p.r * PAGE_H, w: PAGE_W, h: PAGE_H });
    return {
      get size() { return tiles.size; },
      get expand() { return expand; },
      replace,
      values: () => tiles.values(),
      has: (c, r) => tiles.has(key(c, r)),
      key,
      rect,
      at: (wx, wy) => tiles.get(key(Math.floor(wx / PAGE_W), Math.floor(wy / PAGE_H))) || null,
      add(c, r) { if (tiles.has(key(c, r)) || tiles.size >= PAGES_MAX) return false; put(c, r); return true; },
      /** 让页面盖住这个范围（内容落在纸外时自动补页）。 */
      cover(b) {
        if (!b) return false;
        let added = false;
        for (let c = Math.floor(b.minX / PAGE_W); c <= Math.floor(b.maxX / PAGE_W); c++)
          for (let r = Math.floor(b.minY / PAGE_H); r <= Math.floor(b.maxY / PAGE_H); r++) added = this.add(c, r) || added;
        return added;
      },
      /** 可以加页的空位：按画布扩展方向（自由/仅上下/仅左右）返回相邻空位。 */
      slots() {
        const out = new Map();
        for (const p of tiles.values()) for (const [dc, dr, dir] of allowedDirs) {
          const k = key(p.c + dc, p.r + dr);
          if (!tiles.has(k) && !out.has(k)) out.set(k, { c: p.c + dc, r: p.r + dr, from: p, dir });
        }
        return [...out.values()];
      },
      bounds() {
        let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
        for (const p of tiles.values()) { const q = rect(p); a = Math.min(a, q.x); b = Math.min(b, q.y); c = Math.max(c, q.x + q.w); d = Math.max(d, q.y + q.h); }
        return { minX: a, minY: b, maxX: c, maxY: d };
      },
      /** 页面集合的签名：页面变了才需要重画缩略图。 */
      signature: () => [...tiles.keys()].sort().join(';'),
      toPages: () => [...tiles.values()].map(p => [p.c, p.r]),
    };
  }

  // 搜索命中以世界坐标保存。定位点保留原缩放，正文按当前视口适配。
  function searchView({ anchorId, bounds }, anchors, width, height, minZoom, maxZoom) {
    const anchor = anchors.find(a => a.id === anchorId);
    if (!anchor && !bounds) return null;
    const scale = anchor ? anchor.z : Math.min(1.5,
      width * .82 / (bounds.maxX - bounds.minX), height * .72 / (bounds.maxY - bounds.minY));
    const z = Math.max(minZoom, Math.min(maxZoom, scale));
    const wx = anchor ? anchor.wx : (bounds.minX + bounds.maxX) / 2;
    const wy = anchor ? anchor.wy : (bounds.minY + bounds.maxY) / 2;
    return { x: width / 2 - wx * z, y: height / 2 - wy * z, z };
  }

  Object.assign(NS, { PAGE_W, PAGE_H, EXPAND_MODES, normalizeExpand, searchView, normalizeLayout, createPages });
})(typeof window !== 'undefined' ? window : globalThis);
