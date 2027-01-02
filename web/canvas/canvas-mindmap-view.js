// 编辑时的节点和操作栏。坐标按画布世界坐标保存，手势跨过预取边界时增减节点。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const model = NS.mindMapModel;
  const button = (action, text, title = '') =>
    `<button type="button" data-mm="${action}" title="${title}">${text}</button>`;

  NS.mountMindMapView = function mountMindMapView(ctx, { info, isPalm, onDown, action, changeText }) {
    const { root } = ctx;
    const world = document.createElement('div'), controls = document.createElement('div');
    world.className = 'mkc-mm-world';
    controls.className = 'mkc-mm-controls';
    world.innerHTML = '<svg aria-hidden="true"></svg><div class="mkc-mm-guide" hidden>在这里手写</div>';
    root.querySelector('.mkc-notes').before(world);
    const edges = world.firstChild, guide = world.lastChild;
    const pen = NS.svg(NS.ICON.pen);
    const cards = NS.svg('<rect x="3" y="7" width="14" height="12" rx="2.5"/><path d="M6 3.5h12.5a2 2 0 0 1 2 2V15"/>');
    const layers = NS.svg('<path d="m12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5"/>');
    controls.innerHTML = `
      <div class="mkc-mm-top mkc-glass">
        ${button('theme', '<i></i>', '切换主题色')}
        ${button('cards', cards + '制卡 <i></i>')}
      </div>
      <div class="mkc-mm-bar mkc-glass">
        ${button('child', '＋ 子节点')}${button('style', '风格')}
        ${model.colors.map((c, i) => button(c, '<i style="background:' + c + '"></i>', ['砖红','青绿','蓝色','紫色','橙色'][i])).join('')}
        ${button('cards', '制卡')}${button('detach', '拆出')}${button('delete', '删除', '删除节点及其分支')}
      </div>
      <div class="mkc-mm-bottom mkc-glass">
        ${button('edit', NS.svg(NS.ICON.mindmap) + '脑图', '脑图编辑')}
        ${button('annotation', pen + '批注笔', '自由手写批注')}
        ${button('toggle', layers + '<span></span>', '显示或隐藏手写批注')}
        ${button('convert', NS.svg(NS.ICON.lasso) + '转节点', '圈选笔迹转节点')}
        ${button('root', '＋ 中心主题')}${button('child', '＋ 子节点')}${button('sibling', '↳ 同级')}
        ${button('tidy', '✨ 一键整齐排版')}${button('layout', '布局：向右树')}${button('cards', '🗂 分支批量制卡')}
        ${button('write', '手写节点', '在空白处写一个独立节点')}
        ${button('clear', '清空涂鸦', '清除当前图层全部手写批注，可撤销')}
        ${button('cancel', '取消')}${button('finish', '完成手写')}
        <button type="button" data-mm="exit" class="mkc-mm-done" title="退出脑图，返回书写">完成</button>
      </div>`;
    root.append(controls);
    const find = key => controls.querySelector('[data-mm="' + key + '"]');
    const bar = controls.querySelector('.mkc-mm-bar'), bottom = controls.querySelector('.mkc-mm-bottom');
    const exit = find('exit');
    const nodes = new Map(), lines = new Map();
    let graph = null, region = null, fallback = null;
    let rejected = false, editing = null;
    controls.addEventListener('pointerdown', e => {
      rejected = !!ctx.active || isPalm(e, true);
      if (rejected) e.preventDefault();
    });
    controls.addEventListener('click', e => {
      const key = e.target.closest('[data-mm]')?.dataset.mm;
      if (key && !(rejected && e.detail)) {
        if (key === 'theme') {
          const teal = controls.classList.toggle('teal');
          world.classList.toggle('teal', teal);
        }
        else action(key);
      }
      rejected = false;
    });
    world.addEventListener('pointerdown', e => {
      if (!e.target.closest('input, textarea')) onDown(e);
    });
    world.addEventListener('wheel', ctx.forwardWheel, { passive: false });
    world.addEventListener('contextmenu', e => { if (!editing) e.preventDefault(); });

    function transform() {
      const { x, y, z } = ctx.view;
      world.style.transform = `translate(${x}px,${y}px) scale(${z})`;
    }
    function moveView(selected) {
      transform();
      const r = ctx.viewRect();
      const cache = ctx.overview.ready ? null : ctx.visible;
      if (region && fallback === cache && region.minX <= r.minX && region.minY <= r.minY &&
          region.maxX >= r.maxX && region.maxY >= r.maxY) return;
      fallback = cache;
      const pad = 64 / ctx.view.z;
      region = { minX: r.minX - pad, minY: r.minY - pad, maxX: r.maxX + pad, maxY: r.maxY + pad };
      const entries = ctx.overview.mindMapsIn(region) ?? ctx.visible.filter(ctx.editingMindMap);
      drawNodes(entries, selected, null, true);
    }
    function position(n, el) {
      el.style.left = n.x + 'px';
      el.style.top = n.y + 'px';
      el.style.width = n.w + 'px';
      el.style.height = n.h + 'px';
    }
    function path(from, to, line, preview = false) {
      if (!line) {
        line = document.createElementNS(edges.namespaceURI, 'path');
        if (preview) line.setAttribute('stroke-dasharray', '7 5');
        edges.append(line);
      }
      line.setAttribute('d', NS.mindMapEdge(from, to));
      line.setAttribute('stroke', preview ? '#0f766e' : to.color);
      return line;
    }
    let preview;
    function makeNode(n, count, inkCanvas) {
      const el = document.createElement('div');
      el.dataset.node = n.id;
      el.className = 'mkc-mm-node mkc-mm-' + n.style;
      el.style.setProperty('--nc', n.color);
      el.innerHTML = '<div class="mkc-mm-title"></div><div class="mkc-mm-sub"></div>' +
        button('add', '＋', '点击添加子节点，拖出后直接手写') +
        (count ? button('fold', n.folded ? '+' + count : '−', n.folded ? '展开' : '折叠') : '');
      el.firstChild.textContent = n.title;
      el.children[1].textContent = n.sub;
      if (n.ink?.length) {
        el.classList.add('has-ink');
        el.append(inkCanvas || document.createElement('canvas'));
      }
      if (n.loose) {
        el.classList.add('loose');
        el.append(document.createElement('small'));
      }
      return el;
    }
    function editText(node, sub) {
      const el = nodes.get(node.id)?.el;
      if (!el || editing) return;
      const title = document.createElement('input'), detail = document.createElement('input');
      for (const [input, value, name] of [[title, node.title, '节点标题'], [detail, node.sub, '补充内容']]) {
        input.value = value;
        input.placeholder = name;
        input.setAttribute('aria-label', name);
      }
      const fields = document.createElement('div');
      fields.className = 'mkc-mm-fields';
      fields.append(title);
      if (!node.ink?.length) fields.append(detail);
      el.append(fields);
      bar.hidden = true;
      editing = cancel => {
        editing = null;
        fields.remove();
        const text = title.value.trim() || (node.ink?.length ? '' : node.title);
        changeText(node, cancel ? node.title : text, cancel ? node.sub : detail.value.trim());
      };
      fields.addEventListener('focusout', e => {
        if (!fields.contains(e.relatedTarget)) editing?.();
      });
      fields.addEventListener('keydown', e => {
        if (e.isComposing || !['Escape', 'Enter'].includes(e.key)) return;
        e.stopPropagation();
        e.preventDefault();
        editing?.(e.key === 'Escape');
      });
      const input = sub && detail.isConnected ? detail : title;
      input.focus({ preventScroll: true });
      input.select();
    }

    // 编辑提交时替换整棵树；拖动预览只修改节点坐标，可复用折叠结果和子节点计数。
    function index(entries) {
      if (graph && graph.entries.length === entries.length &&
          entries.every((entry, i) => entry.map === graph.entries[i].map && entry.element === graph.entries[i].element)) return graph;
      const visible = new Map(), counts = new Map();
      for (const entry of entries) {
        for (const n of entry.map.nodes) {
          if (n.parent) counts.set(n.parent, (counts.get(n.parent) || 0) + 1);
        }
        for (const n of model.visible(entry.map)) visible.set(n.id, n);
      }
      graph = { entries, visible, counts };
      return graph;
    }
    function removeNode(item) {
      item.el.remove();
      if (item.canvas) item.canvas.width = item.canvas.height = 0;
    }
    function clear() {
      graph = region = fallback = preview = null;
      edges.replaceChildren();
      lines.clear();
      for (const item of nodes.values()) removeNode(item);
      nodes.clear();
    }
    function drawNodes(entries, selected, drag, moving = false) {
      const before = graph;
      const { visible, counts } = index(entries);
      const scale = ctx.view.z * ctx.dpr;
      const inView = NS.mindMapInView;
      const keep = n => n && (n.id === selected || n.id === drag?.id || n.id === drag?.target?.id || inView(region, n));
      for (const [id, item] of nodes) if (!keep(visible.get(id))) {
        removeNode(item);
        nodes.delete(id);
      }
      // 连线单独裁剪。父子节点都在屏外时，曲线仍可能穿过视口。
      for (const [id, line] of lines) {
        const n = visible.get(id), parent = visible.get(n?.parent);
        if (parent && inView(region, parent, n)) continue;
        line.remove();
        lines.delete(id);
      }
      let previous = guide;
      for (const n of visible.values()) {
        const parent = visible.get(n.parent), line = lines.get(n.id);
        if (parent && (!line || before !== graph || drag?.branch?.has(n.id)) && inView(region, parent, n)) {
          lines.set(n.id, path(parent, n, line));
        }
        if (!keep(n)) continue;
        const count = counts.get(n.id) || 0;
        let item = nodes.get(n.id);
        const old = item?.node;
        const sameContent = old && old.ink === n.ink && old.w === n.w && old.h === n.h;
        if (!sameContent || item.count !== count || old.folded !== n.folded || old.title !== n.title ||
            old.sub !== n.sub || old.style !== n.style || old.color !== n.color || old.loose !== n.loose) {
          const reuse = sameContent && !!old.title === !!n.title;
          item?.el.remove();
          const el = makeNode(n, count, reuse && item.canvas);
          previous.after(el);
          // 松手拼入时会直接修改预览节点的属性，保留创建 DOM 时的值做比较。
          item = { el, count, node: { ...n }, canvas: n.ink?.length ? el.querySelector('canvas') : null,
            scale: reuse ? item.scale : null };
          nodes.set(n.id, item);
        }
        const { el } = item;
        previous = el;
        if (item.x !== n.x || item.y !== n.y) {
          position(n, el);
          item.x = n.x;
          item.y = n.y;
        }
        // 手势中只画首次进入的节点。现有节点沿用位图，缩放停止后统一补到目标分辨率。
        if (item.canvas && (!item.scale || (!moving && !drag && item.scale !== scale))) {
          item.scale = scale;
          NS.paintMindMapInk(item.canvas, n, ctx.ink, scale).catch(ctx.fail);
        }
        el.classList.toggle('selected', selected === n.id);
        el.classList.toggle('target', drag?.target?.id === n.id);
        if (n.loose) el.lastChild.textContent = drag?.id === n.id && drag.target
          ? '松手拼入「' + (drag.target.title || '手写节点') + '」' : '按住拖到脑图节点旁，松手自动拼入';
      }
      return graph;
    }
    function render({ entries, selected, current, draft, annotating, annotations, drag, cardCount }) {
      transform();
      region = ctx.viewRect();
      fallback = ctx.overview.ready ? null : ctx.visible;
      const { visible, counts } = drawNodes(entries, selected, drag);
      const ghost = draft || drag?.guide;
      guide.hidden = !ghost;
      if (ghost) position(ghost, guide);
      const from = drag?.target || visible.get(ghost?.parent), to = ghost || visible.get(drag?.id);
      if (from && to) preview = path(from, to, preview, true);
      else { preview?.remove(); preview = null; }
      if (drag) { bar.hidden = true; return; }
      const n = visible.get(selected);
      world.classList.toggle('writing', !!draft || annotating);
      exit.title = '退出「' + (info?.title || '手写脑图') + '」，返回书写';
      find('edit').classList.toggle('on', !annotating && !draft);
      find('annotation').classList.toggle('on', annotating);
      find('toggle').classList.toggle('on', annotations);
      find('toggle').querySelector('span').textContent = annotations ? '批注开' : '批注关';
      find('cards').querySelector('i').textContent = cardCount;
      find('layout').textContent = '布局：' + (current?.map.layout === 'both' ? '左右发散' : '向右树');
      find('sibling').disabled = !n?.parent;
      find('detach').hidden = !n?.parent;
      find('delete').hidden = !n?.parent && counts.has(n?.id);
      for (const b of bottom.children) {
        const key = b.dataset.mm;
        if (draft) b.hidden = !['cancel', 'finish'].includes(key);
        else if (annotating) b.hidden = !['edit', 'annotation', 'toggle', 'write', 'clear', 'exit'].includes(key);
        else if (['edit', 'annotation', 'toggle', 'convert', 'exit'].includes(key)) b.hidden = false;
        else if (key === 'root') b.hidden = !!n;
        else if (key === 'clear') b.hidden = true;
        else if (key === 'write') b.hidden = false;
        else b.hidden = ['cancel', 'finish'].includes(key) || !current || (!n && ['child', 'sibling'].includes(key));
      }
      controls.classList.toggle('narrow', ctx.width < 760);
      const compact = ctx.width < 550 && ctx.height >= 500;
      controls.classList.toggle('compact', compact);
      const host = ctx.writingBtn.closest('.mk-canvas-bar, .mkc-corner-right')?.getBoundingClientRect();
      const area = root.getBoundingClientRect();
      const inset = host && host.bottom > area.top ? host.bottom - area.top + 8 : 0;
      controls.style.setProperty('--mm-inset', inset + 'px');
      bar.hidden = !n || !!draft || annotating || !!editing;
      if (compact) { bar.style.left = ''; bar.style.top = ''; }
      if (!bar.hidden && !compact) {
        const { x, y, z } = ctx.view;
        const left = Math.max(8, Math.min(ctx.width - bar.offsetWidth - 10, x + n.x * z));
        const above = y + n.y * z - bar.offsetHeight - 8;
        const top = above >= inset + 60 ? above : y + (n.y + n.h) * z + 12;
        bar.style.left = left + 'px';
        bar.style.top = top + 'px';
        if (x + n.x * z > ctx.width || x + (n.x + n.w) * z < 0 || top < 0 || top > ctx.height - 60) bar.hidden = true;
      }
    }
    return {
      render, editText, moveView, finishText: () => editing?.(),
      show(on) {
        root.classList.toggle('mkc-mm-on', on);
        if (!on) clear();
      },
      destroy() { clear(); root.classList.remove('mkc-mm-on'); controls.remove(); world.remove(); },
    };
  };
})(typeof window !== 'undefined' ? window : globalThis);
