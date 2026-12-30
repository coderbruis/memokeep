// 一个 mindmap 元素保存同层的多棵树。节点的 x、y 是世界坐标，手写 ink 与便利贴共用原迹格式。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const colors = ['#a63a2b', '#0f766e', '#2563eb', '#7c3aed', '#d97706'];
  const GAP_X = 84, GAP_Y = 36, inkTitleHeight = 28;
  const enc = new TextEncoder(), dec = new TextDecoder('utf-8', { fatal: true });
  const payload = map => enc.encode(JSON.stringify(map));

  function validInk(s) {
    return Number.isFinite(s?.ox) && Number.isFinite(s.oy) && typeof s.b === 'string' &&
      s.b.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(s.b);
  }
  function validNode(n) {
    return typeof n?.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(n.id) &&
      (n.parent === null || typeof n.parent === 'string') &&
      [n.x, n.y, n.w, n.h, n.x + n.w, n.y + n.h].every(Number.isFinite) && n.w > 0 && n.h > 0 &&
      typeof n.title === 'string' && typeof n.sub === 'string' &&
      typeof n.color === 'string' && /^#[0-9a-f]{6}$/i.test(n.color) &&
      ['hand', 'solid', 'card'].includes(n.style) && typeof n.folded === 'boolean' &&
      (n.ink === undefined || (Array.isArray(n.ink) && n.ink.every(validInk))) &&
      (n.loose === undefined || n.loose === false || (n.loose === true && n.parent === null && n.ink?.length));
  }
  function read(element) {
    try {
      if (element.kind && element.kind !== 'mindmap') return null;
      const map = JSON.parse(dec.decode(element.payload));
      if (map?.v !== 1 || !['right', 'both'].includes(map.layout) || !Array.isArray(map.nodes)) return null;
      const ids = new Set();
      for (const n of map.nodes) {
        if (!validNode(n) || ids.has(n.id)) return null;
        ids.add(n.id);
      }
      // 单父节点且 ID 唯一，从所有根走不到的节点必有断链或环，整张拒读以免改写时丢失原迹。
      const kids = children(map);
      return walk(kids, kids.get(null)).length === ids.size ? map : null;
    } catch { return null; }
  }

  function children(map) {
    const kids = new Map();
    for (const n of map.nodes) {
      if (!kids.has(n.parent)) kids.set(n.parent, []);
      kids.get(n.parent).push(n);
    }
    return kids;
  }
  function walk(kids, roots = [], visibleOnly = false) {
    const nodes = roots.slice();
    for (const n of nodes) {
      if (visibleOnly && n.folded) continue;
      for (const child of kids.get(n.id) || []) nodes.push(child);
    }
    return nodes;
  }
  function visible(map) {
    const kids = children(map);
    return walk(kids, kids.get(null), true);
  }
  function branch(map, id) {
    const root = map.nodes.find(n => n.id === id);
    return root ? walk(children(map), [root]) : [];
  }
  function box(nodes) {
    if (!nodes.length) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.w);
      maxY = Math.max(maxY, n.y + n.h);
    }
    return { minX, minY, maxX, maxY };
  }
  const bounds = map => box(visible(map));

  function shift(nodes, dx, dy) {
    for (const n of nodes) {
      n.x += dx;
      n.y += dy;
    }
  }
  function move(map, id, dx, dy) {
    const nodes = branch(map, id);
    if (!nodes.length || !Number.isFinite(dx) || !Number.isFinite(dy)) return false;
    shift(nodes, dx, dy);
    return true;
  }
  function remove(map, id) {
    const removed = new Set(branch(map, id));
    if (!removed.size) return false;
    map.nodes = map.nodes.filter(n => !removed.has(n));
    return true;
  }

  function setText(n, title, sub = n.sub) {
    if (typeof title !== 'string' || typeof sub !== 'string') return false;
    if (n.ink?.length) {
      // 标题从节点上沿向外增加，渲染时给原迹留同样的偏移，画布上的字保持原位。
      const change = (Number(!!title) - Number(!!n.title)) * inkTitleHeight;
      n.y -= change;
      n.h += change;
    }
    n.title = title;
    n.sub = sub;
    if (!n.ink?.length) {
      const minW = n.parent === null ? 196 : 180;
      n.w = Math.min(230, Math.max(minW, 32 + title.length * (n.style === 'hand' ? 17 : 14), 32 + sub.length * 11.5));
      n.h = Math.max(n.parent === null ? 78 : 72, NS.mindMapTextHeight?.(n) || 0);
    }
    return true;
  }
  function leftSide(map, parent, index) {
    if (map.layout !== 'both' || !parent) return false;
    if (parent.parent === null) return index % 2 === 1;
    return parent.x < map.nodes.find(n => n.id === parent.parent).x;
  }
  // 同一横向范围内按从上到下检查一次，避免连续遇到多个相邻分支时反复试探。
  function clearSpace(b, others) {
    const blockers = others.filter(n => n.x < b.maxX && n.x + n.w > b.minX).sort((a, b) => a.y - b.y);
    let dy = 0;
    for (const n of blockers) {
      if (n.y >= b.maxY + dy) break;
      if (n.y + n.h > b.minY + dy) dy = n.y + n.h + GAP_Y - b.minY;
    }
    return dy;
  }
  function attach(n, parent) {
    parent.folded = false;
    delete parent.loose;
    delete n.loose;
  }
  function add(map, options) {
    const { id, parent = null, x, y, sub = '', folded = false, ink, loose } = options;
    const p = map.nodes.find(n => n.id === parent);
    if ((parent !== null && !p) || map.nodes.some(n => n.id === id)) return null;
    const count = map.nodes.filter(n => n.parent === parent).length;
    const n = { id, parent, x: x ?? 0, y: y ?? 0, folded, title: '', sub: '',
      color: options.color ?? p?.color ?? colors[0], style: options.style ?? (p || ink?.length ? 'hand' : 'solid'),
      ...(ink && { ink }), ...(loose && { loose }) };
    const title = options.title ?? (ink?.length ? '' : p ? '新分支 ' + (count + 1) : '中心主题');
    if (!setText(n, title, sub)) return null;
    n.w = options.w ?? n.w;
    n.h = options.h ?? n.h;
    if (!validNode(n)) return null;
    if (p) {
      if (x == null) n.x = leftSide(map, p, count) ? p.x - GAP_X - n.w : p.x + p.w + GAP_X;
      if (y == null) n.y = p.y + (p.h - n.h) / 2;
      attach(n, p);
    }
    if (x == null || y == null) n.y += clearSpace(box([n]), map.nodes);
    map.nodes.push(n);
    return n;
  }
  function reparent(map, id, parent) {
    const nodes = branch(map, id), n = nodes[0], p = map.nodes.find(item => item.id === parent);
    if (!n || (parent !== null && !p) || nodes.includes(p)) return false;
    const moving = new Set(nodes), others = map.nodes.filter(item => !moving.has(item));
    n.parent = parent;
    if (p) {
      attach(n, p);
      n.color = p.color;
      const b = box(nodes);
      if (b.minX < p.x + p.w && b.maxX > p.x && b.minY < p.y + p.h && b.maxY > p.y) {
        const index = map.nodes.filter(item => item.parent === parent).indexOf(n);
        const dx = leftSide(map, p, index) ? p.x - GAP_X - b.maxX : p.x + p.w + GAP_X - b.minX;
        shift(nodes, dx, p.y + (p.h - n.h) / 2 - n.y);
      }
    }
    shift(nodes, 0, clearSpace(box(nodes), others));
    return true;
  }

  function tidy(map) {
    const kids = children(map), roots = kids.get(null) || [];
    if (!roots.length) return;
    const order = walk(kids, roots), spans = new Map(), groups = new Map();
    // 从叶子量到根。折叠的后代也保留空间，重新展开不会压住相邻分支。
    for (let i = order.length - 1; i >= 0; i--) {
      const n = order[i], list = kids.get(n.id) || [];
      const sides = map.layout === 'both' && n.parent === null
        ? [list.filter((_, i) => i % 2 === 0), list.filter((_, i) => i % 2 === 1)] : [list];
      const rows = sides.map(nodes => ({ nodes,
        height: nodes.reduce((sum, child) => sum + spans.get(child) + GAP_Y, 0) - GAP_Y }));
      groups.set(n, rows);
      spans.set(n, Math.max(n.h, ...rows.map(row => row.height)));
    }
    // 以首个主题为锚，其他根及散落的手写节点各排一组，不改变树的归属。
    roots.sort((a, b) => Number(!!a.loose) - Number(!!b.loose));
    const first = roots[0], center = first.x + first.w / 2;
    let top = first.y + (first.h - spans.get(first)) / 2;
    for (const root of roots) {
      root.x = center - root.w / 2;
      root.y = top + (spans.get(root) - root.h) / 2;
      top += spans.get(root) + GAP_Y * 2;
    }
    const left = new Set();
    for (const n of order) {
      groups.get(n).forEach(({ nodes, height }, side) => {
        const goLeft = left.has(n) || side === 1;
        let y = n.y + (n.h - height) / 2;
        for (const child of nodes) {
          if (goLeft) left.add(child);
          child.x = goLeft ? n.x - GAP_X - child.w : n.x + n.w + GAP_X;
          child.y = y + (spans.get(child) - child.h) / 2;
          y += spans.get(child) + GAP_Y;
        }
      });
    }
  }

  function fromStrokes(map, id, elements) {
    if (!elements?.length) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const e of elements) {
      const b = e?.bounds;
      if (e?.kind !== 'stroke' || !ArrayBuffer.isView(e.payload) || e.payload.BYTES_PER_ELEMENT !== 1 || !e.payload.length ||
          !b || ![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite) || b.minX > b.maxX || b.minY > b.maxY) return null;
      minX = Math.min(minX, b.minX);
      minY = Math.min(minY, b.minY);
      maxX = Math.max(maxX, b.maxX);
      maxY = Math.max(maxY, b.maxY);
    }
    const w = Math.max(142, maxX - minX + 28), h = Math.max(64, maxY - minY + 28);
    const x = (minX + maxX - w) / 2, y = (minY + maxY - h) / 2;
    const ink = elements.map(e => ({ b: NS.noteInkBase64(e.payload), ox: x, oy: y }));
    return add(map, { id, x, y, w, h, ink, loose: true });
  }

  NS.mindMapModel = { colors, inkTitleHeight, read, payload, bounds, visible, branch, move, reparent, tidy, add, remove, fromStrokes, setText };
})(typeof window !== 'undefined' ? window : globalThis);
