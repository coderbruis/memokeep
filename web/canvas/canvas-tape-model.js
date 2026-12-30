// 胶带和定位点一样用世界坐标保存。揭晓、选中和拖动预览只属于当前视图。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const palette = [
    ['#98e3cd', '#145e53'], ['#afcff8', '#265795'], ['#ffd79e', '#8b5017'], ['#d3c2f8', '#63419a'],
  ];
  const clamp = (v, lo, hi) => Math.min(Math.max(lo, v), hi);
  const round = v => Math.round(v * 10) / 10;
  const pageKey = t => Math.floor(t.x / NS.PAGE_W) + ',' + Math.floor(t.y / NS.PAGE_H);
  const bounds = t => ({ minX: t.x, minY: t.y, maxX: t.x + t.w, maxY: t.y + t.h });

  function read(layer) {
    const seen = new Set(), items = [];
    for (const t of Array.isArray(layer?.items) ? layer.items : []) {
      if (!t || typeof t.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(t.id) || seen.has(t.id)) continue;
      if (![t.x, t.y, t.w, t.h].every(Number.isFinite) || t.w < 1 || t.h < 1 ||
          t.w > NS.PAGE_W || t.h > NS.PAGE_H) continue;
      const col = Math.floor(t.x / NS.PAGE_W), row = Math.floor(t.y / NS.PAGE_H);
      if (Math.abs(col) > NS.INDEX_MAX || Math.abs(row) > NS.INDEX_MAX ||
          t.x + t.w > (col + 1) * NS.PAGE_W + 1e-6 || t.y + t.h > (row + 1) * NS.PAGE_H + 1e-6) continue;
      seen.add(t.id);
      items.push({ ...t, color: Number.isInteger(t.color) && palette[t.color] ? t.color : 0 });
    }
    return { ...layer, visible: layer?.visible !== false, locked: layer?.locked === true, items };
  }

  // 先精确命中最上层胶带，再放大手指热区，避免误选相邻的空。
  function hit(items, p, pad) {
    let near = null;
    for (let i = items.length - 1; i >= 0; i--) {
      const t = items[i];
      const distance = Math.max(t.x - p.x, p.x - t.x - t.w, t.y - p.y, p.y - t.y - t.h);
      if (distance <= 0) return t;
      if (!near && distance <= pad) near = t;
    }
    return near;
  }

  function geometry(drag, p, page) {
    const { origin, item, kind, shape, width } = drag;
    const right = page.x + page.w, bottom = page.y + page.h;
    const x = clamp(p.x, page.x, right), y = clamp(p.y, page.y, bottom);
    if (kind === 'move') return {
      ...item, x: round(clamp(item.x + p.x - origin.x, page.x, right - item.w)),
      y: round(clamp(item.y + p.y - origin.y, page.y, bottom - item.h)),
    };
    if (kind === 'resize') return {
      ...item, w: round(clamp(x - item.x, 14, right - item.x)), h: round(clamp(y - item.y, 11, bottom - item.y)),
    };
    const line = shape === 'line';
    const left = round(Math.min(x, origin.x)), top = round(Math.min(y, origin.y));
    return {
      ...item, x: left, w: round(Math.max(x, origin.x) - left),
      y: line ? round(clamp(origin.y - width / 2, page.y, bottom - width)) : top,
      h: line ? width : round(Math.max(y, origin.y) - top),
    };
  }
  NS.tapeModel = { palette, read, hit, bounds, geometry, pageKey };
})(typeof window !== 'undefined' ? window : globalThis);

