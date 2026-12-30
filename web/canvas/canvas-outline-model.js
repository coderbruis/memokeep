// 大纲和收藏按页坐标引用，页码沿用画布的扩页顺序。逻辑目录与地图位置彼此独立。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const titleOf = value => typeof value === 'string' ? [...value.trim()].slice(0, 40).join('').trimEnd() : '';
  const rootItem = ({ parent, ...row }) => row;

  function read(pages, raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const keys = new Set(Array.from(pages.values(), p => pages.key(p.c, p.r)));
    const favorites = new Set(), items = new Map();
    for (const page of Array.isArray(source.favorites) ? source.favorites : []) {
      if (keys.has(page)) favorites.add(page);
    }
    for (const row of Array.isArray(source.outline) ? source.outline : []) {
      if (!keys.has(row?.page) || items.has(row.page)) continue;
      const title = titleOf(row.title);
      if (title) items.set(row.page, { ...row, title });
    }
    // 只承认直接指向一级标题的引用，断链、循环或多级数据仍可作为独立标题定位。
    const roots = [], children = new Map();
    for (const row of items.values()) {
      const parent = items.get(row.parent);
      if (!parent || parent.parent) roots.push(rootItem(row));
      else {
        if (!children.has(row.parent)) children.set(row.parent, []);
        children.get(row.parent).push(row);
      }
    }
    const outline = roots.flatMap(row => [row, ...(children.get(row.page) || [])]);
    return { ...source, favorites: [...favorites], outline };
  }

  function edit(nav, page, title, parent = '') {
    title = titleOf(title);
    if (!title) throw new Error('请输入大纲标题');
    const old = nav.outline.find(row => row.page === page);
    const item = { ...old, page, title };
    if (parent) {
      if (parent === page || !nav.outline.some(row => row.page === parent && !row.parent)) throw new Error('请选择有效的一级标题');
      if (nav.outline.some(row => row.parent === page)) throw new Error('请先移出此标题下的子项');
      item.parent = parent;
    } else delete item.parent;
    if (old && old.parent === item.parent) {
      return { ...nav, outline: nav.outline.map(row => row === old ? item : row) };
    }
    const outline = nav.outline.filter(row => row !== old);
    // 归入已有标题时插在组末。子项提升时也紧跟原组，避免改变其他组的顺序。
    const group = parent || old?.parent;
    let index = group ? outline.findIndex(row => row.page === group) + 1 : outline.length;
    while (index < outline.length && outline[index].parent === group) index++;
    outline.splice(index, 0, item);
    return { ...nav, outline };
  }

  function remove(nav, page) {
    const outline = nav.outline.filter(row => row.page !== page).map(row => row.parent === page ? rootItem(row) : row);
    return { ...nav, outline };
  }

  function toggleStar(nav, page) {
    const favorites = nav.favorites.includes(page) ? nav.favorites.filter(key => key !== page) : [...nav.favorites, page];
    return { ...nav, favorites };
  }

  function direction({ c, r }) {
    if (!c && !r) return '中心页 (0,0)';
    const x = c < 0 ? '左 ' + -c : c > 0 ? '右 ' + c : '';
    const y = r < 0 ? '上 ' + -r : r > 0 ? '下 ' + r : '';
    return [y, x].filter(Boolean).join('·') + ` (${c},${r})`;
  }

  function mapTiles(pages, width, height) {
    const { minX, maxX, minY, maxY } = pages.bounds();
    const cols = (maxX - minX) / NS.PAGE_W, rows = (maxY - minY) / NS.PAGE_H;
    const pad = Math.min(14, width / 8, height / 8);
    // 极长或稀疏的画布保留空位，间隔随格子一起缩小，避免负宽高。
    const gap = Math.min(6, (width - 2 * pad) / cols / 5, (height - 2 * pad) / rows / 5);
    const w = Math.min(72, (width - 2 * pad - (cols - 1) * gap) / cols,
      (height - 2 * pad - (rows - 1) * gap) / rows * .78);
    const h = w * 1.25;
    const left = (width - cols * w - (cols - 1) * gap) / 2;
    const top = (height - rows * h - (rows - 1) * gap) / 2;
    return Array.from(pages.values(), ({ c, r }) => ({
      key: pages.key(c, r), w, h,
      x: left + (c - minX / NS.PAGE_W) * (w + gap),
      y: top + (r - minY / NS.PAGE_H) * (h + gap),
    }));
  }

  function activePage(pages, view, width, height) {
    const x = (width / 2 - view.x) / view.z, y = (height / 2 - view.y) / view.z;
    const hit = pages.at(x, y);
    if (hit) return pages.key(hit.c, hit.r);
    let nearest, best = Infinity;
    for (const page of pages.values()) {
      const box = pages.rect(page);
      const dx = Math.max(0, box.x - x, x - box.x - box.w);
      const dy = Math.max(0, box.y - y, y - box.y - box.h);
      const distance = dx * dx + dy * dy;
      if (distance < best) { nearest = page; best = distance; }
    }
    return nearest ? pages.key(nearest.c, nearest.r) : null;
  }

  function expansion(pages, key, dc, dr) {
    if (pages.size >= NS.PAGES_MAX || !Number.isInteger(dc) || !Number.isInteger(dr) || Math.abs(dc) + Math.abs(dr) !== 1) return null;
    if ((dc && pages.expand === 'vertical') || (dr && pages.expand === 'horizontal')) return null;
    if (typeof key !== 'string') return null;
    let [c, r] = key.split(',').map(Number);
    if (pages.key(c, r) !== key || !pages.has(c, r)) return null;
    do { c += dc; r += dr; } while (pages.has(c, r));
    if (Math.abs(c) > NS.INDEX_MAX || Math.abs(r) > NS.INDEX_MAX) return null;
    return { c, r, dir: dc ? (dc > 0 ? '右' : '左') : (dr > 0 ? '下' : '上') };
  }

  NS.outlineModel = { read, edit, remove, toggleStar, direction, mapTiles, activePage, expansion };
})(typeof window !== 'undefined' ? window : globalThis);
