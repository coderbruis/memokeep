// 卡片标记从现有卡片反查，不写进画布、笔迹缓存、导出或撤销栈。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});
  const cardIcon = '<rect x="3" y="7" width="15" height="13" rx="2.5"/><path d="M6 3.5h13q2 0 2 2V16M7 12h7M7 15h4"/>';
  const closeIcon = '<path d="M6 6l12 12M18 6 6 18"/>';
  const limit = 256;
  function isCardRegion(source) {
    const b = source?.bounds;
    if (!b || ![b.minX, b.minY, b.maxX, b.maxY].every(n => Number.isFinite(n) && Math.abs(n) <= 1e7) ||
        b.maxX <= b.minX || b.maxY <= b.minY) return false;
    const poly = source.polygon;
    return !poly || (Array.isArray(poly) && poly.length >= 3 && poly.length <= limit &&
      poly.every(p => Number.isFinite(p?.x) && Number.isFinite(p?.y) &&
        p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY));
  }
  // 再圈一次同一区域不必精确落在旧边界上。两个选区重叠超过 65% 即归为一组并触发防重复提醒。
  function sameRegion(a, b) {
    const w = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
    const h = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
    if (w <= 0 || h <= 0) return false;
    const inter = w * h;
    const areaA = (a.maxX - a.minX) * (a.maxY - a.minY);
    const areaB = (b.maxX - b.minX) * (b.maxY - b.minY);
    return inter >= .65 * Math.min(areaA, areaB);
  }
  const FRAMES_KEY = 'memokeep.canvas.showCardFrames';
  const QUICK_PROMPTS = [
    { label: '解释概念', text: '这个概念的核心含义是什么？' },
    { label: '核心步骤', text: '这一流程的关键步骤有哪些？' },
    { label: '对比差异', text: '这几项的核心区别是什么？' },
  ];
  // 撤销删除后元素可能换了编号，节点编号仍保持不变。按原坐标回跳会误选移到旧位置的新节点。
  async function findCardNode(ctx, source) {
    const cached = ctx.cache.get(source.mindMapId);
    const current = cached?.map?.nodes.find(n => n.id === source.nodeId);
    if (current) return { entry: cached, node: current };
    const area = { minX: -1e15, minY: -1e15, maxX: 1e15, maxY: 1e15 };
    const entries = ctx.overview?.ready ? ctx.overview.entriesIn(area)
      : (await ctx.store.queryViewport(source.canvasId, area)).filter(e => e.kind === 'mindmap')
        .map(element => ({ element, map: NS.mindMapModel.read(element) }));
    let match;
    for (const entry of entries) {
      const node = entry.map?.nodes.find(n => n.id === source.nodeId);
      if (!node) continue;
      if (entry.element.elementId === source.mindMapId) return { entry, node };
      match = { entry, node };
    }
    return match;
  }
  function mountCanvasCards(ctx, { cards, info, tools, button, flush, locate, locateMindMapNode, layout, prepare, isPalm }) {
    const { root } = ctx;
    const node = (name, cls, text) => {
      const el = document.createElement(name);
      if (cls) el.className = cls;
      if (text != null) el.textContent = text;
      return el;
    };
    const action = (name, label, cls = '') => {
      const b = node('button', cls, label);
      b.type = 'button'; b.dataset.cardAction = name;
      return b;
    };
    const panel = node('section', 'mkc-cards-panel');
    const marks = node('div', 'mkc-card-marks');
    const head = node('div', 'mkc-cards-head');
    const body = node('div', 'mkc-cards-body');
    const status = node('div', 'mkc-cards-status');
    status.setAttribute('role', 'status');
    const title = node('strong');
    const dismiss = action('close', '');
    dismiss.innerHTML = NS.svg(closeIcon);
    dismiss.setAttribute('aria-label', '关闭卡片面板');
    head.append(title, dismiss);
    panel.setAttribute('aria-label', '画布记忆卡片');
    panel.hidden = marks.hidden = true;
    panel.append(head, status, body);
    root.append(marks, panel);
    button.classList.add('mkc-cards-btn');
    button.innerHTML = NS.svg(cardIcon) + '<em class="mk-tb-lbl">卡片</em><span></span>';
    button.setAttribute('aria-expanded', 'false');
    const badge = button.querySelector('span');

    const nodeGroups = new Map();
    const linkedTapes = new Set();
    let hasFrames = false;
    let groups = [], nodeCount = 0, current = null, active = null, epoch = 0, saving = false, inlineAnchor = null;
    let showFrames = (() => { try { return global.localStorage?.getItem(FRAMES_KEY) !== '0'; } catch { return true; } })();
    const saveShowFrames = v => {
      showFrames = !!v;
      try { global.localStorage?.setItem(FRAMES_KEY, showFrames ? '1' : '0'); } catch {}
    };
    const toolbar = root.querySelector('.mkc-toolbar');
    const regionOf = card => card?.canvasSource;
    const isTape = source => Array.isArray(source?.tapes) && source.tapes.length > 0;
    const currentGroup = source => source.nodeId ? nodeGroups.get(source.nodeId)
      : groups.find(g => !g.source.nodeId && isTape(g.source) === isTape(source) && sameRegion(g.source.bounds, source.bounds));
    function refresh() {
      groups = [];
      nodeGroups.clear();
      linkedTapes.clear();
      hasFrames = false;
      nodeCount = 0;
      let count = 0;
      for (const card of cards.list()) {
        const source = regionOf(card);
        if (source?.canvasId !== info.canvasId || !isCardRegion(source) ||
            (source.generation && info.generation && source.generation !== info.generation)) continue;
        let group = currentGroup(source);
        if (!group) {
          group = { source, cards: [] };
          groups.push(group);
          if (source.nodeId) nodeGroups.set(source.nodeId, group);
        }
        if (source.nodeId) nodeCount++;
        else if (isTape(source)) {
          for (const tape of source.tapes) if (tape?.id) linkedTapes.add(tape.id);
        } else hasFrames = true;
        group.cards.push(card);
        count++;
      }
      groups.sort((a, b) => a.source.bounds.minY - b.source.bounds.minY || a.source.bounds.minX - b.source.bounds.minX);
      button.title = '本画布卡片 · ' + count + ' 张';
      button.setAttribute('aria-label', button.title);
      badge.textContent = count > 99 ? '99+' : String(count);
      badge.hidden = !count;
    }
    function available() {
      let w = ctx.width, h = ctx.height, top = 0;
      if (!panel.hidden) {
        if (w <= 660) h = Math.max(80, panel.offsetTop - 10);
        else w = Math.max(160, w - panel.offsetWidth - 36);
        // 定位时避开上方的笔盒，窄屏还要给下方卡片面板留空。
        if (!toolbar.classList.contains('vertical') && toolbar.offsetTop < ctx.height / 2) {
          top = Math.max(0, Math.min(h - 80, toolbar.offsetTop + toolbar.offsetHeight + 10));
          h -= top;
        }
      }
      return { w, h, top };
    }
    function positionPanel() {
      if (panel.hidden) return;
      if (inlineAnchor && ctx.width > 660) {
        const { x, y, z } = ctx.view;
        const b = inlineAnchor.bounds;
        const leftPx = b.minX * z + x;
        const bottomPx = b.maxY * z + y;
        const topPx = b.minY * z + y;
        const panelW = Math.min(368, ctx.width - 28);
        const clampedLeft = Math.max(14, Math.min(leftPx, ctx.width - panelW - 14));
        const spaceBelow = ctx.height - bottomPx - 18;
        const placeTop = spaceBelow >= 280 ? bottomPx + 12 : Math.max(72, topPx - 360);
        panel.classList.add('mkc-card-inline');
        panel.style.left = clampedLeft + 'px';
        panel.style.right = 'auto';
        panel.style.top = Math.min(placeTop, Math.max(72, ctx.height - 290)) + 'px';
        panel.style.setProperty('--tool-bottom', '0px');
        return;
      }
      panel.classList.remove('mkc-card-inline');
      panel.style.left = '';
      panel.style.right = '';
      panel.style.top = '';
      const bottom = toolbar.offsetTop + toolbar.offsetHeight;
      const below = ctx.width > 660 && !toolbar.classList.contains('vertical') &&
        toolbar.offsetLeft + toolbar.offsetWidth > ctx.width - 350 && bottom < ctx.height - 245;
      panel.style.setProperty('--tool-bottom', (below ? bottom + 10 : 0) + 'px');
    }
    let marksPending = false;
    function renderMarks() {
      marksPending = false;
      const wantMarks = !panel.hidden || tools.tool === 'lasso' || (showFrames && hasFrames);
      marks.hidden = !wantMarks;
      if (marks.hidden) { marks.replaceChildren(); return; }
      marks.replaceChildren();
      const { x, y, z } = ctx.view;
      const { w, h, top: inset } = available();
      const px = n => n + 'px';
      const focus = current && currentGroup(current);
      // 柔和的已制卡区域卡框 + 左上角编号角标（防止重复制卡，角标可点击预览，框体不拦截书写）。
      if (showFrames || !panel.hidden || tools.tool === 'lasso') {
        groups.forEach((group, idx) => {
          if (group.source.nodeId || isTape(group.source)) return;
          const b = group.source.bounds;
          const sx = b.minX * z + x, sy = b.minY * z + y;
          const sw = (b.maxX - b.minX) * z, sh = (b.maxY - b.minY) * z;
          if (sx + sw <= 0 || sy + sh <= inset || sx >= w || sy >= h + inset) return;
          const isFocus = group === focus;
          const frame = node('div', 'mkc-card-frame' + (isFocus ? ' on' : ''));
          Object.assign(frame.style, { left: px(sx), top: px(sy), width: px(Math.max(24, sw)), height: px(Math.max(20, sh)) });
          const pill = action('jump', '', 'mkc-card-pill');
          pill.dataset.id = group.cards[0].id;
          pill.setAttribute('aria-pressed', String(isFocus));
          pill.setAttribute('aria-label', '查看卡片 ' + (idx + 1) + '（共 ' + group.cards.length + ' 张）');
          pill.textContent = group.cards.length > 1 ? `卡片 ${idx + 1} · ${group.cards.length}张` : `卡片 ${idx + 1}`;
          frame.append(pill);
          marks.append(frame);
        });
      }
      if (current && !focus) {
        const b = current.bounds;
        const outline = node('div', 'mkc-card-region');
        Object.assign(outline.style, {
          left: px(b.minX * z + x), top: px(b.minY * z + y),
          width: px((b.maxX - b.minX) * z), height: px((b.maxY - b.minY) * z),
        });
        if (current.polygon) {
          const points = current.polygon.map(p => (100 * (p.x - b.minX) / (b.maxX - b.minX)) + '% ' +
            (100 * (p.y - b.minY) / (b.maxY - b.minY)) + '%');
          outline.style.clipPath = 'polygon(' + points.join(',') + ')';
        }
        marks.append(outline);
      }
    }
    function toolChanged() {
      if (tools.tool === 'cards') return;
      const lasso = tools.tool === 'lasso';
      root.classList.toggle('mkc-card-lasso', lasso);
      if (!panel.hidden) {
        ++epoch;
        button.setAttribute('aria-expanded', 'false');
        panel.hidden = true;
        panel.classList.remove('mkc-card-inline');
        body.replaceChildren();
        active = current = inlineAnchor = null;
      }
      refresh();
      renderMarks();
    }
    function close() {
      if (!panel.hidden) tools.selectTool('pen');
    }
    function show(label, source, card, inline = false) {
      ++epoch;
      prepare();
      if (tools.tool !== 'cards') tools.selectTool('cards');
      root.classList.remove('mkc-card-lasso');
      current = source; active = card;
      inlineAnchor = inline && source ? source : null;
      panel.hidden = marks.hidden = false;
      positionPanel();
      button.setAttribute('aria-expanded', 'true');
      title.textContent = label;
      status.textContent = '';
      body.replaceChildren();
      body.scrollTop = 0;
      // 列表或表单填好后再量面板。若本次操作还要定位，交给新视口的 layout 一次画完。
      if (!marksPending) {
        marksPending = true;
        queueMicrotask(() => { if (marksPending && !ctx.disposed) renderMarks(); });
      }
    }
    function pageName(source) {
      if (source.nodeId) return '脑图节点';
      const b = source.bounds;
      const c = Math.floor((b.minX + b.maxX) / 2 / NS.PAGE_W);
      const r = Math.floor((b.minY + b.maxY) / 2 / NS.PAGE_H);
      const index = layout().pages.findIndex(([col, row]) => col === c && row === r);
      const page = index === -1 ? '画布选区' : '第 ' + (index + 1) + ' 页';
      return isTape(source) ? page + ' · 胶带' : page;
    }
    function list(id, message = '') {
      refresh();
      const card = groups.flatMap(g => g.cards).find(c => c.id === id);
      const totalCount = groups.reduce((s, g) => s + g.cards.length, 0);
      show(totalCount ? `本画布卡片 · ${totalCount}` : '本画布卡片', regionOf(card), card, false);
      status.textContent = message;
      const top = node('div', 'mkc-card-actions');
      top.append(action('lasso', '＋ 圈选画布内容制卡', 'mkc-card-primary'));
      const frameToggle = action('toggle-frames', showFrames ? '隐藏卡框' : '显示卡框', showFrames ? 'mkc-card-chip on' : 'mkc-card-chip');
      frameToggle.setAttribute('aria-pressed', String(showFrames));
      top.append(frameToggle);
      body.append(top);
      if (!groups.length) body.append(node('p', 'mkc-card-empty', '用套索圈选任意手写或图示，即可就地生成记忆卡片并自动标记卡框防重复。'));
      groups.forEach((group, index) => {
        const section = node('div', 'mkc-card-group');
        const name = node('div', 'mkc-card-row');
        const heading = action('jump', `卡片 ${index + 1} · ${pageName(group.source)}${group.cards.length > 1 ? ' · ' + group.cards.length + ' 张' : ''}`);
        heading.dataset.id = group.cards[0].id;
        name.append(heading);
        const tape = isTape(group.source);
        if (!group.source.nodeId && !tape) {
          const again = action('another', '＋ 再制一张');
          again.dataset.id = group.cards[0].id;
          name.append(again);
        }
        section.append(name);
        for (const item of group.cards) {
          const q = action(group.source.nodeId || tape ? 'open' : 'jump', item.question, 'mkc-card-question');
          q.dataset.id = item.id;
          q.setAttribute('aria-pressed', String(item === card));
          if (tape) {
            const row = node('div', 'mkc-card-row');
            const jump = action('jump', '回到原题');
            jump.dataset.id = item.id;
            row.append(q, jump);
            section.append(row);
            continue;
          }
          section.append(q);
          if (item === card && !group.source.nodeId) {
            const actions = node('div', 'mkc-card-actions');
            actions.append(action('open', '复习此卡', 'mkc-card-primary'), action('compare', '对比快照'));
            section.append(actions);
          }
        }
        body.append(section);
      });
      const selected = body.querySelector('[aria-pressed="true"]');
      if (selected) body.scrollTop = selected.offsetTop - 55;
    }
    function img(src, alt) {
      const image = node('img', 'mkc-card-preview');
      image.alt = alt; image.src = src;
      return image;
    }
    async function create(selection, original) {
      if (saving || ctx.disposed || isTape(selection) || isTape(original?.canvasSource)) return;
      const { bounds, polygon } = selection;
      const points = polygon?.length > limit ? Array.from({ length: limit }, (_, i) =>
        polygon[Math.round(i * (polygon.length - 1) / (limit - 1))]) : polygon;
      const source = { canvasId: info.canvasId, title: info.title || '未命名画布', bounds, generation: info.generation || 1,
        ...(points ? { polygon: points } : {}) };
      if (!isCardRegion(source)) return ctx.toast('请重新圈选制卡区域');
      refresh();
      show(original ? '对比快照' : '✨ 就地生成卡片', source, original, !original);
      const ticket = epoch;
      const alive = () => ticket === epoch && !ctx.disposed;
      const form = node('form', 'mkc-card-form');
      const prompt = node('textarea');
      prompt.placeholder = '输入一句问题，或轻点上方快捷模板…';
      prompt.rows = 2;
      prompt.required = true;
      prompt.maxLength = 300;
      const topic = node('select');
      topic.hidden = true;
      if (original) {
        form.append(node('strong', '', original.question));
      } else {
        const similar = currentGroup(source);
        if (similar) {
          const warn = node('div', 'mkc-card-dup-warn');
          warn.append(node('span', '', `⚠️ 该区域已制过 ${similar.cards.length} 张卡（${similar.cards[0].question.slice(0, 18)}）`));
          const hint = action('jump', '查看原卡', 'mkc-card-dup-btn');
          hint.dataset.id = similar.cards[0].id;
          warn.append(hint);
          form.append(warn);
        }
        const quickRow = node('div', 'mkc-card-quick');
        for (const qp of QUICK_PROMPTS) {
          const qb = node('button', 'mkc-card-qbtn', qp.label);
          qb.type = 'button';
          qb.addEventListener('click', () => { prompt.value = qp.text; prompt.focus(); prompt.select(); });
          quickRow.append(qb);
        }
        form.append(quickRow);
        const question = node('label', '', '正面问题');
        question.append(prompt);
        form.append(question);
      }
      const preview = node('div', 'mkc-card-images');
      form.append(preview, node('small', '', source.title + ' · ' + pageName(source)));
      if (!original) {
        const topicOpts = cards.topics(info);
        const topicChips = node('div', 'mkc-card-topics');
        const syncTopicChips = () => {
          topicChips.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.topicVal === topic.value));
        };
        for (const option of topicOpts) {
          const el = node('option', '', option.label);
          el.value = option.value; topic.append(el);
          const chip = node('button', 'mkc-card-chip', option.label);
          chip.type = 'button';
          chip.dataset.topicVal = option.value;
          chip.addEventListener('click', () => { topic.value = option.value; syncTopicChips(); });
          topicChips.append(chip);
        }
        syncTopicChips();
        const topicWrap = node('div', 'mkc-card-topic-wrap');
        topicWrap.append(node('span', 'mkc-card-sublbl', '归入主题'), topicChips, topic);
        form.append(topicWrap);
        const notice = cards.storageNotice?.();
        if (notice) form.append(node('small', '', notice));
      }
      const buttons = node('div', 'mkc-card-actions');
      const submit = node('button', 'mkc-card-primary', original ? '更新快照' : '保存卡片');
      submit.type = 'submit'; submit.disabled = true;
      buttons.append(action(original ? 'back' : 'cancel', original ? '保留原图' : '取消'), submit);
      form.append(buttons);
      body.append(form);
      if (!original) prompt.focus({ preventScroll: true });
      status.textContent = '正在生成快照…';
      let dataUrl;
      // 在异步读取结束前也拦住提交，包括输入框里的回车和重复点击。
      form.addEventListener('submit', async e => {
        e.preventDefault();
        if (!alive() || !dataUrl || saving || submit.disabled) return;
        const question = original?.question || prompt.value.trim();
        if (!question) { status.textContent = '请填写卡片标题'; prompt.focus(); return; }
        if (!original && currentGroup(source)?.cards.some(c => c.question.trim() === question)) {
          status.textContent = '此选区已有同名卡片，请换一个问题'; prompt.focus(); return;
        }
        saving = true; submit.disabled = true;
        status.textContent = '正在保存…';
        try {
          const result = await cards.save({ question, dataUrl, canvasSource: source, topic: topic.value, cardId: original?.id });
          if (ctx.disposed) return;
          if (alive()) {
            const message = original ? '已更新快照，复习记录已保留' : '卡片已保存';
            list(result.id, message + (result.localOnly ? ' · 仅本机' : ''));
            locate({ bounds });
          } else { refresh(); ctx.toast('卡片已保存'); }
        } catch (error) {
          if (alive()) { status.textContent = error.message || '保存失败，请重试'; submit.disabled = false; }
          else if (!ctx.disposed) ctx.toast(error.message || '卡片保存失败');
        } finally { saving = false; }
      });
      try {
        const saved = await flush();
        if (!alive()) return;
        if (!saved?.success) throw new Error('画布尚未保存，请先完成保存再制卡');
        let old;
        if (original) {
          old = await cards.snapshot(original);
          if (!alive()) return;
          if (!old) throw new Error('暂时无法读取原快照，请稍后重试');
          preview.append(node('small', '', '已保存的快照'), img(old, '已保存的快照'));
        }
        const result = await NS.captureCardRegion({ store: ctx.store, ink: ctx.ink, canvasId: info.canvasId,
          layout: layout(), bounds, polygon: points });
        if (!alive()) return;
        source.elementIds = result.elementIds;
        source.elementVersions = result.elementVersions;
        if (original) {
          status.textContent = old === result.dataUrl ? '原图与快照一致' : '更新只替换答案图片，保留复习记录';
          if (old === result.dataUrl) return;
        } else status.textContent = '';
        dataUrl = result.dataUrl;
        preview.append(node('small', '', original ? '当前选区' : '背面答案 · 选区快照'), img(dataUrl, '当前选区'));
        submit.disabled = false;
      } catch (error) {
        if (alive()) status.textContent = error.message || '生成快照失败，请重新圈选';
      }
    }
    async function click(e) {
      const el = e.target.closest('[data-card-action]');
      if (!el || saving) return;
      const id = el.dataset.id;
      switch (el.dataset.cardAction) {
        case 'jump': {
          const card = groups.flatMap(g => g.cards).find(c => c.id === id);
          if (card) locate({ cardId: id, bounds: card.canvasSource.bounds });
          break;
        }
        case 'another': {
          const card = groups.flatMap(g => g.cards).find(c => c.id === id);
          if (card) create(card.canvasSource);
          break;
        }
        case 'open': {
          const card = id ? cards.list().find(c => c.id === id) : active;
          try { if (card) await cards.open(card); } catch (error) { ctx.toast(error.message); }
          break;
        }
        case 'compare': if (active) create(active.canvasSource, active); break;
        case 'back': list(active?.id); break;
        case 'toggle-frames':
          saveShowFrames(!showFrames);
          list(active?.id);
          break;
        case 'lasso': tools.selectTool('lasso'); break;
        case 'cancel':
        case 'close': close(); break;
      }
    }
    // 这些控件不进入书写层手势队列，也不接管画布指针。手掌碰到按钮时忽略后续合成点击。
    for (const host of [button, panel, marks]) {
      let rejected = false;
      host.addEventListener('pointerdown', e => {
        rejected = isPalm(e, host === panel) || !!ctx.active;
        if (rejected) e.preventDefault();
      });
      host.addEventListener('click', e => {
        if (rejected && e.detail) { rejected = false; e.preventDefault(); e.stopImmediatePropagation(); }
      }, true);
    }
    panel.addEventListener('click', click);
    marks.addEventListener('click', click);
    refresh();
    renderMarks();
    return {
      create, layout: renderMarks, toolChanged, available, close, refresh,
      get nodeCount() { return nodeCount; },
      hasTape(id) { return linkedTapes.has(id); },
      locateTape(id) {
        const source = cards.list().find(c => c.id === id)?.canvasSource;
        if (!isTape(source) || !ctx.tapes || source.canvasId !== info.canvasId ||
            (source.generation && info.generation && source.generation !== info.generation)) return false;
        close();
        return ctx.tapes.locate(source);
      },
      locateNode(id) {
        const source = cards.list().find(c => c.id === id)?.canvasSource;
        if (!source?.nodeId) return false;
        close();
        const ticket = ++epoch;
        findCardNode(ctx, source).then(match => {
          if (ctx.disposed || ticket !== epoch) return;
          if (!match) return ctx.toast('原脑图节点已删除，卡片仍可复习');
          if (!ctx.layers.isVisible(match.entry.element)) return ctx.toast('原节点所在图层已隐藏');
          return locateMindMapNode(match.entry, match.node);
        }).catch(error => {
          if (!ctx.disposed && ticket === epoch) ctx.toast(error.message || '无法定位原脑图节点');
        });
        return true;
      },
      resize() {
        positionPanel();
        if (current && active && ctx.width && ctx.height) locate({ bounds: current.bounds });
        else renderMarks();
      },
      reveal(id, compare) {
        list(id);
        if (compare && active) create(active.canvasSource, active);
      },
      toggle() { if (!saving && !ctx.active) { if (panel.hidden) list(); else close(); } },
      onKey(e) {
        if (panel.hidden) return false;
        if (e.type === 'keydown' && e.key === 'Escape' && !e.isComposing) { close(); return true; }
        return panel.contains(e.target);
      },
      destroy() { ++epoch; panel.remove(); marks.remove(); },
    };
  }
  Object.assign(NS, { isCardRegion, mountCanvasCards, findCardNode });
})(typeof window !== 'undefined' ? window : globalThis);
