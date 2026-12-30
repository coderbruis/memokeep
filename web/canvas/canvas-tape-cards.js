// 制卡使用已提交的画布内容和胶带位置。当前轮已揭晓的状态不参与截图。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const label = index => String(index).padStart(2, '0');
  const key = group => JSON.stringify(group.map(t => t.id).sort());

  // 按题截取保留同一行的题干和上下文，整页使用胶带所在的实际纸张（包括负坐标）。
  function region(group, whole) {
    const { PAGE_W: w, PAGE_H: h } = NS;
    const x = Math.floor(group[0].x / w) * w, y = Math.floor(group[0].y / h) * h;
    const top = Math.min(...group.map(t => t.y)), bottom = Math.max(...group.map(t => t.y + t.h));
    const pad = Math.max(80, Math.min(180, (bottom - top) * .65));
    return { minX: x, maxX: x + w, minY: whole ? y : Math.max(y, top - pad * 1.5),
      maxY: whole ? y + h : Math.min(y + h, bottom + pad) };
  }

  // 目标区跟随附件保存归一化位置。其他所有空直接盖入位图，复习、放大和查看背面都不能露出。
  function maskSnapshot(canvas, frame, scale, pad, items, group) {
    const { width, height } = canvas, c = canvas.getContext('2d');
    const targets = new Set(group.map(t => t.id)), rects = [];
    c.fillStyle = '#d7e1e8';
    items.forEach((t, i) => {
      const x = Math.floor((t.x - frame.x) * scale) + pad;
      const y = Math.floor((t.y - frame.y) * scale) + pad;
      const w = Math.ceil((t.x + t.w - frame.x) * scale) + pad - x;
      const h = Math.ceil((t.y + t.h - frame.y) * scale) + pad - y;
      if (targets.has(t.id)) {
        // 原始纸面位置供胶带被移除后回跳，复习遮挡始终使用快照坐标。
        rects.push({ id: t.id, index: i + 1, color: t.color, x: x / width, y: y / height, w: w / width, h: h / height,
          original: { x: t.x, y: t.y, w: t.w, h: t.h } });
      } else if (x < width - pad && y < height - pad && x + w > pad && y + h > pad) {
        c.fillRect(x, y, w, h);
      }
    });
    return rects;
  }

  async function capture(ctx, info, items, group, whole) {
    const bounds = region(group, whole);
    const visibleLayerIds = ctx.layers.list.filter(l => l.visible).map(l => l.id);
    const canvasSource = { canvasId: info.canvasId, title: info.title || '未命名画布', generation: info.generation || 1,
      bounds, visibleLayerIds };
    const { dataUrl } = await NS.captureCardRegion({
      store: ctx.store, ink: ctx.ink, canvasId: info.canvasId, layout: ctx.layers.layoutFields, bounds,
      paintOverlay(canvas, frame, scale, pad) {
        canvasSource.tapes = maskSnapshot(canvas, frame, scale, pad, items, group);
      },
    });
    return { dataUrl, canvasSource };
  }

  // 原图只在内存中解码。预览和放大共用画好的像素，切换卡片时先清空旧图。
  function drawPreview(canvas, preview, back) {
    const { image, canvasSource } = preview;
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const c = canvas.getContext('2d');
    c.drawImage(image, 0, 0);
    for (const t of canvasSource.tapes) {
      const [fill, ink] = NS.tapeModel.palette[t.color];
      const x = t.x * canvas.width, y = t.y * canvas.height, w = t.w * canvas.width, h = t.h * canvas.height;
      if (back) {
        c.strokeStyle = '#087d73'; c.lineWidth = 2;
        c.strokeRect(x, y, w, h);
      } else {
        c.fillStyle = fill; c.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
        c.font = '600 ' + Math.min(28, h * .5, w * .45) + 'px sans-serif';
        c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = ink;
        c.fillText(label(t.index), x + w / 2, y + h / 2, w);
      }
    }
  }

  function mountTapeCards(ctx, { cards, info, flush, onSaved, isPalm }) {
    const dialog = document.createElement('dialog');
    dialog.className = 'mkc-tape-cards';
    dialog.setAttribute('aria-label', '用胶带生成记忆卡');
    dialog.innerHTML = [
      '<header><strong>用胶带生成记忆卡</strong><button data-tape-card="close" aria-label="关闭">✕</button></header>',
      '<div class="mkc-tc-body">',
      '<div class="mkc-tc-row"><b>选择要考的内容</b><button data-tape-card="all"></button></div>',
      '<div class="mkc-tc-chips"></div>',
      '<div class="mkc-tc-modes"><button data-tape-card="merge">合为一张</button><button data-tape-card="split">每空一张</button></div>',
      '<div class="mkc-tc-row"><div><button data-tape-card="prev" aria-label="前一张">‹</button>',
      '<b class="mkc-tc-side"></b><button data-tape-card="next" aria-label="后一张">›</button></div>',
      '<button data-tape-card="side">查看背面</button></div>',
      '<div class="mkc-tc-image"><canvas tabindex="0" role="button" aria-label="放大或缩小卡片预览" data-tape-card="zoom"></canvas></div>',
      '<div class="mkc-tc-row"><small>灰色区域始终遮挡，点图可放大</small><button data-tape-card="whole">整页截图</button></div>',
      '<label>卡片标题<input name="question" maxlength="280" placeholder="输入问题或标题"></label>',
      '<label>记忆主题<select name="topic"></select></label>',
      '<small class="mkc-tc-notice"></small></div>',
      '<footer><span role="status"></span><button data-tape-card="cancel">取消</button>',
      '<button data-tape-card="save">生成卡片</button></footer>',
    ].join('');
    ctx.root.append(dialog);
    const el = selector => dialog.querySelector(selector);
    const control = name => el('[data-tape-card="' + name + '"]');
    const chips = el('.mkc-tc-chips'), imageBox = el('.mkc-tc-image'), canvas = el('canvas');
    const title = el('input'), topic = el('select'), status = el('[role="status"]'), submit = control('save');
    let draft, preview, saving = false, epoch = 0;
    const alive = ticket => dialog.open && !ctx.disposed && ticket === epoch;
    const groups = () => {
      const selected = draft.items.filter(t => draft.ids.has(t.id));
      return draft.split ? selected.map(t => [t]) : selected.length ? [selected] : [];
    };
    function unsaved(list) {
      const existing = new Set();
      for (const { canvasSource: s } of cards.list()) {
        if (s?.canvasId === info.canvasId && (s.generation || 1) === (info.generation || 1) &&
            Array.isArray(s.tapes) && s.tapes.every(t => t?.id)) existing.add(key(s.tapes));
      }
      return list.filter(group => !existing.has(key(group)));
    }
    function renderSide() {
      const count = groups().length;
      el('.mkc-tc-side').textContent = (draft.back ? '背面' : '正面') + (count > 1 ? ' · ' + (draft.index + 1) + ' / ' + count : '');
      control('side').textContent = draft.back ? '查看正面' : '查看背面';
      control('side').disabled = !preview;
      imageBox.hidden = !preview;
      if (preview) drawPreview(canvas, preview, draft.back);
    }
    async function refresh() {
      const ticket = ++epoch;
      preview = null;
      draft.back = false;
      canvas.width = canvas.height = 0;
      imageBox.classList.remove('expanded');
      submit.disabled = true;
      const list = groups(), count = unsaved(list).length;
      for (const child of chips.children) child.setAttribute('aria-pressed', String(draft.ids.has(child.dataset.id)));
      control('all').textContent = draft.ids.size === draft.items.length ? '清空' : '全选';
      control('merge').setAttribute('aria-pressed', String(!draft.split));
      control('split').setAttribute('aria-pressed', String(draft.split));
      control('prev').hidden = control('next').hidden = list.length <= 1;
      control('prev').disabled = draft.index === 0;
      control('next').disabled = draft.index >= list.length - 1;
      control('whole').textContent = draft.whole ? '按题截取' : '整页截图';
      submit.textContent = count ? '生成 ' + count + ' 张卡片' : '没有新卡片';
      renderSide();
      const group = list[draft.index];
      if (!group) { status.textContent = '请至少选择一条胶带'; return; }
      status.textContent = '正在生成快照…';
      try {
        const flushed = await draft.flushed;
        if (!alive(ticket)) return;
        if (!flushed?.success) throw new Error('请先保存画布再制卡');
        const shot = await capture(ctx, info, draft.items, group, draft.whole);
        if (!alive(ticket)) return;
        const image = new Image();
        image.src = shot.dataUrl;
        await image.decode();
        if (!alive(ticket)) return;
        preview = { ...shot, image, key: key(group) };
        renderSide();
        submit.disabled = count === 0;
        status.textContent = count < list.length ? '已跳过 ' + (list.length - count) + ' 张相同遮挡的卡片' : '';
      } catch (error) {
        if (alive(ticket)) status.textContent = error.message || '生成快照失败，请重新选择';
      }
    }
    function open(items, selectedIds) {
      if (dialog.open || saving || ctx.disposed) return;
      if (!items.length) return ctx.toast('请先贴一条胶带');
      draft = { items, ids: new Set(selectedIds), split: false, whole: false, index: 0, flushed: flush() };
      title.value = info.title || '回忆胶带下的内容';
      topic.replaceChildren(...cards.topics(info).map(row => new Option(row.label, row.value)));
      el('.mkc-tc-notice').textContent = '保存可见图层的快照，后续修改原页不会改写卡片。' + (cards.storageNotice?.() || '');
      chips.replaceChildren(...items.map((t, i) => {
        const b = document.createElement('button'), number = document.createElement('i');
        b.dataset.tapeCard = 'choose'; b.dataset.id = t.id;
        const [fill, ink] = NS.tapeModel.palette[t.color];
        number.style.backgroundColor = fill; number.style.color = ink;
        number.textContent = label(i + 1);
        b.append(number, '胶带' + (t.starred ? ' ★' : ''));
        return b;
      }));
      dialog.showModal();
      el('.mkc-tc-body').scrollTop = 0;
      refresh();
    }
    async function save() {
      if (saving || submit.disabled || !preview) return;
      const text = title.value.trim();
      if (!text) { status.textContent = '请填写卡片标题'; title.focus(); return; }
      const pending = unsaved(groups());
      if (!pending.length) { status.textContent = '所选胶带已制卡'; submit.disabled = true; return; }
      const ticket = epoch;
      saving = title.disabled = topic.disabled = true;
      dialog.setAttribute('aria-busy', 'true');
      try {
        const inputs = [];
        for (const group of pending) {
          status.textContent = '正在保存 ' + (inputs.length + 1) + ' / ' + pending.length;
          const { dataUrl, canvasSource } = key(group) === preview.key ? preview :
            await capture(ctx, info, draft.items, group, draft.whole);
          if (!alive(ticket)) return;
          const question = text + (draft.split ? ' · 胶带 ' + label(canvasSource.tapes[0].index) : '');
          inputs.push({ dataUrl, canvasSource, question, topic: topic.value });
        }
        const saved = await cards.saveBatch(inputs);
        if (!alive(ticket)) return;
        dialog.close();
        onSaved?.(saved);
        ctx.toast('已生成 ' + saved.length + ' 张胶带卡片' + (saved[0]?.localOnly ? ' · 仅本机' : ''));
      } catch (error) {
        if (alive(ticket)) status.textContent = error.message || '保存失败，请重试';
      } finally {
        saving = title.disabled = topic.disabled = false;
        dialog.removeAttribute('aria-busy');
      }
    }
    function action(b) {
      if (saving || !dialog.open || !draft) return;
      switch (b.dataset.tapeCard) {
        case 'close': case 'cancel': return dialog.close();
        case 'save': return save();
        case 'zoom': return imageBox.classList.toggle('expanded');
        case 'side': draft.back = !draft.back; return renderSide();
        case 'prev': draft.index--; break;
        case 'next': draft.index++; break;
        case 'whole': draft.whole = !draft.whole; break;
        case 'split': case 'merge': draft.split = b.dataset.tapeCard === 'split'; draft.index = 0; break;
        case 'all':
          draft.ids = new Set(draft.ids.size === draft.items.length ? [] : draft.items.map(t => t.id));
          draft.index = 0;
          break;
        case 'choose':
          if (!draft.ids.delete(b.dataset.id)) draft.ids.add(b.dataset.id);
          draft.index = 0;
          break;
      }
      refresh();
    }
    NS.guardCanvasControl(dialog, ctx, isPalm, true);
    dialog.addEventListener('click', e => {
      const b = e.target.closest('[data-tape-card]');
      if (b) action(b);
    });
    dialog.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.target === canvas && ['Enter', ' '].includes(e.key)) { e.preventDefault(); action(canvas); }
    });
    dialog.addEventListener('keyup', e => e.stopPropagation());
    dialog.addEventListener('cancel', e => { if (saving) e.preventDefault(); });
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      ++epoch;
      draft = preview = null;
      canvas.width = canvas.height = 0;
      chips.replaceChildren();
    });
    return { open, get active() { return dialog.open; }, destroy() { ++epoch; dialog.remove(); } };
  }
  NS.mountTapeCards = mountTapeCards;
})(typeof window !== 'undefined' ? window : globalThis);
