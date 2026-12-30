// 图层面板从上往下排列，绘制和导出按相反顺序。同层仍按原来的 z 和元素 ID 排序。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const MAX_LAYERS = 32, NAME_MAX = 20, MARK = '~L~';
  // 批注仍是普通笔画。用层级键标识，沿用原有的擦除、分段、恢复和跨端存储。
  const ANNOTATION = '~M~';
  NS.isMindAnnotation = e => e?.kind === 'stroke' && typeof e.z === 'string' && e.z.includes(ANNOTATION);
  const rank = e => e.kind === 'note' ? 2 : Number(NS.isMindAnnotation(e));
  const defaults = [
    { id: 'fix', name: '订正', visible: true, locked: false },
    { id: 'answer', name: '作答', visible: true, locked: false },
    { id: 'base', name: '底图', visible: true, locked: true },
  ];

  function readLayers(rows, complete) {
    const list = [], seen = new Set();
    let custom = 0;
    for (const row of Array.isArray(rows) ? rows : []) {
      const id = row?.id;
      if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || seen.has(id)) continue;
      const preset = defaults.find(l => l.id === id);
      if (list.length >= MAX_LAYERS) break;
      if (!complete && !preset) {
        if (custom >= MAX_LAYERS - defaults.length) continue;
        custom++;
      }
      const name = typeof row.name === 'string' && row.name.trim() || preset?.name || '图层';
      list.push({ ...row, id, name, visible: row.visible !== false,
        locked: typeof row.locked === 'boolean' ? row.locked : !!preset?.locked });
      seen.add(id);
    }
    // 删除内置层后以用户保存的完整列表为准。旧画布和损坏的空列表仍补齐内置层。
    if (complete && list.length) return list;
    const [fix, answer, base] = defaults;
    if (!seen.has('fix')) list.unshift({ ...fix });
    if (!seen.has('base')) list.push({ ...base });
    if (!seen.has('answer')) list.splice(list.findIndex(l => l.id === 'base'), 0, { ...answer });
    return list;
  }

  function createCanvasLayers(layout, currentLayout) {
    let list, index, fallback, active = 'answer';
    function install(next) {
      list = next;
      index = new Map(list.map((l, i) => [l.id, i]));
      // 旧端新增的无标记元素始终回落到同一层，不随当前选择或拖动排序改变归属。
      fallback = ['answer', 'fix', 'base'].find(id => index.has(id)) || [...index.keys()].sort()[0];
      if (!index.has(active)) {
        const answer = list[index.get('answer')];
        active = answer?.visible && !answer.locked ? 'answer' :
          (list.find(l => l.visible && !l.locked) || list.find(l => l.visible) || list[0]).id;
      }
    }
    function replace(nextLayout) {
      layout = nextLayout;
      install(readLayers(layout?.layers, layout?.layersComplete === true));
    }
    replace(layout);

    function layoutFields(rows) {
      return defaults.every(d => rows.some(l => l.id === d.id))
        ? { layers: rows } : { layers: rows, layersComplete: true };
    }
    // 只存每个图层一条记录。保存队列可能还在用上一份布局，不能原地修改。
    function change(next) {
      const current = currentLayout ? currentLayout() : { pages: [[0, 0]], anchors: [], ...layout };
      if (!NS.canExtendLayout(current, { ...current, ...layoutFields(next) })) return false;
      install(next);
      return true;
    }
    function toggle(id, key) {
      if (!index.has(id)) return false;
      return change(list.map(l => l.id === id ? { ...l, [key]: !l[key] } : l));
    }
    function writable() {
      const layer = list[index.get(active)];
      return layer.visible && !layer.locked;
    }
    function nameError(name, exceptId) {
      if (typeof name !== 'string' || !name.trim()) return '请输入图层名称';
      name = name.trim();
      if ([...name].length > NAME_MAX) return '图层名最多 20 个字';
      if (/\p{Cc}/u.test(name)) return '图层名不能包含控制字符';
      return list.some(l => l.id !== exceptId && l.name === name) ? '已有同名图层' : '';
    }
    // z 是已有的字符串层级键。保留作答层原值，其他层只附加稳定 ID，
    // 这样换序无需重写笔迹，擦除分段、字迹美化和撤销沿用原 z 即可保留归属。
    function idOf(element) {
      const z = element?.z;
      const pos = typeof z === 'string' ? z.lastIndexOf(MARK) : -1;
      if (pos < 0) return fallback;
      const id = z.slice(pos + MARK.length);
      return index.has(id) ? id : fallback;
    }
    return {
      get list() { return list; },
      get layoutFields() { return layoutFields(list); },
      get active() { return active; },
      get writable() { return writable(); },
      replace, idOf, nameError,
      stamp: (z, annotation = false) => z + (annotation ? ANNOTATION : '') + (active === 'answer' ? '' : MARK + active),
      isVisible: element => list[index.get(idOf(element))].visible,
      canEdit: element => writable() && idOf(element) === active,
      aboveActive: element => index.get(idOf(element)) < index.get(active),
      // 编辑时同层便签浮在笔迹上方，锁定、切层与导出时也保持相同遮挡关系。
      compare: (a, b) => index.get(idOf(b)) - index.get(idOf(a)) ||
        rank(a) - rank(b) || NS.byLayer(a, b),
      select(id) {
        if (!index.has(id) || id === active) return false;
        active = id;
        return true;
      },
      toggleVisible: id => toggle(id, 'visible'),
      toggleLock: id => toggle(id, 'locked'),
      move(id, toIndex) {
        const from = index.get(id);
        if (from == null || !Number.isInteger(toIndex) || toIndex < 0 || toIndex >= list.length || from === toIndex) return false;
        const next = list.slice();
        next.splice(toIndex, 0, next.splice(from, 1)[0]);
        return change(next);
      },
      solo(id) {
        if (!index.has(id)) return false;
        const showAll = list.every(l => l.visible === (l.id === id));
        return change(list.map(l => ({ ...l, visible: showAll || l.id === id })));
      },
      rename(id, name) {
        if (!index.has(id) || nameError(name, id)) return false;
        name = name.trim();
        if (name === list[index.get(id)].name) return true;
        return change(list.map(l => l.id === id ? { ...l, name } : l));
      },
      remove(id) {
        if (!index.has(id) || list.length <= 1 || list[index.get(id)].locked) return false;
        return change(list.filter(l => l.id !== id));
      },
      add(name) {
        if (list.length >= MAX_LAYERS || nameError(name)) return false;
        name = name.trim();
        const id = global.crypto.randomUUID?.() || Array.from(global.crypto.getRandomValues(new Uint8Array(16)),
          b => b.toString(16).padStart(2, '0')).join('');
        if (index.has(id)) return false;
        const next = list.slice();
        next.splice(index.get(active), 0, { id, name, visible: true, locked: false });
        if (!change(next)) return false;
        active = id;
        return true;
      },
    };
  }
  NS.createCanvasLayers = createCanvasLayers;
})(typeof window !== 'undefined' ? window : globalThis);
