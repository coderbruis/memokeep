// 便利贴（普通脚本，挂在 window.MemoKeepCanvas）：数据格式定义，以及编辑器里的便利贴图层。
//
// 元素类型 note，payload 为 UTF-8 JSON：{ v, text, color, style, collapsed, w, h, ink, mode }；位置取包围盒左上角。
// 便利贴画在一层 DOM 上（随视图平移缩放），始终在笔迹上面。移动、改字、改样式用 update 操作，
// 新增和删除进撤销栈；改字等修改不进撤销栈。
// 导出和缩略图（canvas-export.js）按这里的定义画便利贴。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});

  // 颜色与样式：键名写进数据，名称和色值只影响显示。
  const NOTE_KIND = 'note', NOTE_HEAD = 34, NOTE_MIN_W = 140, NOTE_MIN_H = 100, NOTE_KEY = 'memokeep.canvas.note';
  const NOTE_COLORS = [
    { key: 'yellow', name: '柠檬黄', value: '#FFE88A' }, { key: 'orange', name: '杏橙', value: '#FFD2A3' },
    { key: 'pink', name: '樱粉', value: '#FFC9D9' }, { key: 'purple', name: '薰衣草', value: '#DCCFFF' },
    { key: 'blue', name: '天蓝', value: '#C2E2FF' }, { key: 'green', name: '薄荷绿', value: '#C9EFC4' },
    { key: 'gray', name: '云灰', value: '#E6E3DC' },
  ];
  const NOTE_STYLES = [{ key: 'plain', name: '便签' }, { key: 'lined', name: '横线' }, { key: 'grid', name: '方格' }, { key: 'tape', name: '胶带' }, { key: 'fold', name: '折角' }];
  const noteColor = key => (NOTE_COLORS.find(c => c.key === key) || NOTE_COLORS[0]).value;
  function textFormat(n) {
    return { size: Math.max(10, Math.min(96, Number(n.size) || 20)),
      foreground: /^#[0-9a-f]{6}$/i.test(n.foreground) ? n.foreground : '#252a36',
      bold: !!n.bold, align: ['left', 'center', 'right'].includes(n.align) ? n.align : 'left' };
  }
  function readNote(element) {
    try {
      const n = JSON.parse(new TextDecoder().decode(element.payload));
      const w = Math.max(NOTE_MIN_W, Number(n.w) || 220), h = Math.max(NOTE_MIN_H, Number(n.h) || 200);
      // ink：便利贴里的手写笔画，b 为笔迹二进制（base64，世界坐标），ox/oy 为写下时便利贴左上角；
      // 便利贴移动后按当前位置与 ox/oy 的差平移显示，不用改写笔画。mode：ink 用笔写 / text 用键盘打字。
      const ink = Array.isArray(n.ink) ? n.ink.filter(s => s && typeof s.b === 'string' && Number.isFinite(s.ox) && Number.isFinite(s.oy)) : [];
      if (n.style === 'textbox') return { v: 1, text: String(n.text ?? ''), style: 'textbox', mode: 'text',
        collapsed: false, w, h, ink: [], ...textFormat(n) };
      return { v: 1, text: String(n.text ?? ''), color: String(n.color || 'yellow'), style: String(n.style || 'plain'), collapsed: !!n.collapsed, w, h, ink, mode: n.mode === 'text' ? 'text' : 'ink' };
    } catch { return null; }
  }
  const toB64 = bytes => { let t = ''; for (let i = 0; i < bytes.length; i += 0x8000) t += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(t); };
  function appendNoteInk(note, strokes, bounds, strokeId) {
    if (strokeId && note.ink.some(item => item.strokeId === strokeId)) return note;
    const { minX: ox, minY: oy } = bounds;
    return { ...note, ink: note.ink.concat(strokes.map(st => ({ b: toB64(st.bytes), ox, oy, strokeId }))) };
  }
  const fromB64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
  const TEXT_ICON = '<svg class="mkc-ico" viewBox="0 0 24 24"><path d="M5 6V5h14v1M12 5v14M9 19h6"/></svg>';

  /**
   * 编辑器里的便利贴图层。ctx 由编辑器提供（见 canvas-editor.js 的「模块共用」）：
   * 视图与尺寸、元素缓存、写入队列、撤销记录，以及开始一笔手写（startInk）等。
   */
  function mountNotes(ctx) {
    const { root, cache, ink } = ctx;
    const enc = new TextEncoder();
    const layer = root.querySelector('.mkc-notes-world');
    const inkCanvas = root.querySelector('.mkc-notes-ink'), nctx = inkCanvas.getContext('2d');
    // 视口只负责显示。防抖期间持有独立快照，入队后由持久化队列负责重试。
    const noteEls = new Map(), pending = new Map();

    function save(id) {
      const edit = pending.get(id);
      if (!edit) return;
      clearTimeout(edit.timer);
      pending.delete(id);
      ctx.enqueue(() => ctx.write([{ op: 'update', element: edit.element, strokeId: edit.strokeId }]));
    }
    function writeNote(entry, note, { immediate = false, strokeId } = {}) {
      const old = entry.element;
      const h = note.collapsed ? NOTE_HEAD : note.h;
      const element = { ...old, payload: enc.encode(JSON.stringify(note)), version: ctx.nextVersion(),
        bounds: { minX: old.bounds.minX, minY: old.bounds.minY, maxX: old.bounds.minX + note.w, maxY: old.bounds.minY + h } };
      return putNote(entry, element, note, { immediate, strokeId });
    }
    function putNote(entry, element, note, { immediate, strokeId }) {
      const next = { element, note };
      ctx.putEntry(next);
      // 便利贴字迹画在单独一层上，内容变了（手写、擦除、撤销）要跟着重画，不能等下一次移动视图。
      render();
      if (note.ink.length || entry.note?.ink?.length) paintInk();
      const id = element.elementId;
      clearTimeout(pending.get(id)?.timer);
      pending.set(id, { element, strokeId, timer: immediate ? null : setTimeout(() => save(id), 500) });
      if (immediate) save(id);
      return next;
    }
    function create() {
      const w = 220, h = 200;
      const c = ctx.toWorld({ x: ctx.width / 2, y: ctx.height / 2 });
      const n = ctx.visible.filter(e => e.note).length % 6;
      const minX = c.x - w / 2 + n * 18, minY = c.y - h / 2 + n * 18;
      // 默认手写；要打字点标题栏上的「T」。
      const note = { v: 1, text: '', color: lastLook.color, style: lastLook.style, collapsed: false, w, h, ink: [], mode: 'ink' };
      const element = { elementId: ctx.newId(), kind: NOTE_KIND, z: ctx.nextZ(), bounds: { minX, minY, maxX: minX + w, maxY: minY + h }, payload: enc.encode(JSON.stringify(note)), version: ctx.nextVersion() };
      ctx.enqueue(async () => {
        ctx.addEntries([{ element, note }]);
        ctx.drawDry();
        await ctx.write([{ op: 'add', element }]);
        ctx.record({ added: [element], removed: [] });
      }).then(render);
    }
    function createText({ x, y }, source = {}) {
      const note = { v: 1, style: 'textbox', text: source.text || '', w: source.w || 220, h: source.h || 100,
        collapsed: false, mode: 'text', ink: [], ...textFormat(source) };
      const element = { elementId: ctx.newId(), kind: NOTE_KIND, z: ctx.nextZ(), version: ctx.nextVersion(),
        bounds: { minX: x, minY: y, maxX: x + note.w, maxY: y + note.h }, payload: enc.encode(JSON.stringify(note)) };
      ctx.addEntries([{ element, note }]);
      render();
      noteEls.get(element.elementId)?.querySelector('textarea').focus();
      ctx.enqueue(async () => {
        ctx.record({ added: [element], removed: [] });
        await ctx.write([{ op: 'add', element }]);
      });
    }
    function forget(id) {
      clearTimeout(pending.get(id)?.timer);
      pending.delete(id);
    }
    function remove(id) {
      forget(id);
      ctx.enqueue(async () => {
        const entry = cache.get(id);
        if (!entry) return;
        ctx.removeIds([id]);
        ctx.drawDry();
        await ctx.write([{ op: 'delete', elementId: id, version: ctx.nextVersion() }]);
        ctx.record({ added: [], removed: [entry.element] });
      });
    }
    function render() {
      const { view } = ctx;
      layer.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`;
      const seen = new Set();
      for (const entry of ctx.visible) {
        if (!entry.note) continue;
        const id = entry.element.elementId, n = entry.note, b = entry.element.bounds;
        seen.add(id);
        let el = noteEls.get(id);
        if (!el) { el = build(id); noteEls.set(id, el); layer.appendChild(el); }
        el.className = `mkc-note mkc-note-${n.style === 'textbox' || NOTE_STYLES.some(s => s.key === n.style) ? n.style : 'plain'}${n.collapsed ? ' collapsed' : ''}`;
        el.style.cssText = `left:${b.minX}px;top:${b.minY}px;width:${n.w}px;height:${n.collapsed ? NOTE_HEAD : n.h}px;--mkc-note:${noteColor(n.color)}`;
        const ta = el.querySelector('textarea');
        if (document.activeElement !== ta && ta.value !== n.text) ta.value = n.text;
        ta.readOnly = ctx.readOnly;
        if (n.style === 'textbox') {
          ta.style.cssText = `color:${n.foreground};font-size:${n.size}px;font-weight:${n.bold ? 700 : 400};text-align:${n.align};line-height:1.4`;
          ta.setAttribute('aria-label', '画布文本框');
        }
        el.querySelector('.mkc-note-peek').textContent = n.text.split('\n').find(l => l.trim()) || '便利贴';
        el.querySelector('[data-note="fold"]').title = n.collapsed ? '展开' : '收起';
        const modeBtn = el.querySelector('[data-note="mode"]');
        modeBtn.classList.toggle('on', n.mode === 'text');
        modeBtn.title = n.mode === 'ink' ? '改用键盘打字' : '改用笔手写';
        el.classList.toggle('mkc-note-inking', n.mode === 'ink');
        ta.placeholder = n.mode === 'ink' ? (n.ink.length ? '' : '用笔直接写…') : '写点什么…';
        ta.tabIndex = n.mode === 'ink' ? -1 : 0;
      }
      for (const [id, el] of noteEls) if (!seen.has(id)) { el.remove(); noteEls.delete(id); }
    }
    function build(id) {
      const el = document.createElement('div');
      el.dataset.id = id;
      el.innerHTML = `<div class="mkc-note-head"><button data-note="fold" aria-label="收起或展开"><svg viewBox="0 0 12 12"><path d="M3 4.5l3 3 3-3"/></svg></button><span class="mkc-note-peek"></span><button data-note="mode" aria-label="手写或打字">${TEXT_ICON}</button><button data-note="menu" aria-label="样式">⋯</button></div>
        <textarea placeholder="写点什么…" spellcheck="false"></textarea><span class="mkc-note-resize"></span>`;
      return el;
    }
    const entryOf = el => cache.get(el.closest('.mkc-note')?.dataset.id);
    layer.addEventListener('input', e => {
      const entry = entryOf(e.target);
      if (!entry || ctx.readOnly) return;
      const next = { ...entry.note, text: e.target.value };
      if (next.style === 'textbox' && e.target.scrollHeight > e.target.clientHeight) {
        next.h = Math.max(next.h, e.target.scrollHeight + 4);
      }
      writeNote(entry, next);
    });
    layer.addEventListener('click', e => {
      const b = e.target.closest('[data-note]'), entry = b && entryOf(b);
      if (!entry || ctx.readOnly) return;
      if (b.dataset.note === 'fold') writeNote(entry, { ...entry.note, collapsed: !entry.note.collapsed }, { immediate: true });
      else if (b.dataset.note === 'mode') {
        const mode = entry.note.mode === 'ink' ? 'text' : 'ink';
        writeNote(entry, { ...entry.note, mode }, { immediate: true });
        const ta = noteEls.get(entry.element.elementId)?.querySelector('textarea');
        if (mode === 'text') ta?.focus(); else ta?.blur();
        ctx.toast(mode === 'ink' ? '用笔模式：在便利贴里直接手写' : '打字模式：点便利贴输入文字');
      }
      else if (b.dataset.note === 'menu') openMenu(entry.element.elementId, b);
    });

    // 拖标题栏移动，拖右下角改大小；松手时保存。拖动中第二根手指落下（双指缩放）时放回原处，不保存。
    layer.addEventListener('pointerdown', e => {
      const el = e.target.closest('.mkc-note');
      if (!el) return;
      e.stopPropagation();
      ctx.closePops();
      const resizing = e.target.closest('.mkc-note-resize'), head = e.target.closest('.mkc-note-head');
      const entry = cache.get(el.dataset.id);
      if (ctx.readOnly || !entry || e.target.closest('button')) return;
      if (!resizing && !head) { startInk(e, entry); return; }
      if (ctx.sessions.has('note-drag')) return;
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch { /* 指针已失效：照样处理后续事件 */ }
      const start = { x: e.clientX, y: e.clientY }, b = { ...entry.element.bounds }, n = entry.note;
      let moved = false, last = start;
      const move = ev => {
        if (ev.pointerId !== e.pointerId) return;
        last = { x: ev.clientX, y: ev.clientY };
        const z = ctx.view.z, dx = (ev.clientX - start.x) / z, dy = (ev.clientY - start.y) / z;
        if (!moved && Math.hypot(dx * z, dy * z) < 3) return;
        moved = true;
        if (resizing) { el.style.width = `${Math.max(NOTE_MIN_W, n.w + dx)}px`; if (!n.collapsed) el.style.height = `${Math.max(NOTE_MIN_H, n.h + dy)}px`; }
        else { el.style.left = `${b.minX + dx}px`; el.style.top = `${b.minY + dy}px`; }
        if (!resizing && n.ink.length) { const live = cache.get(el.dataset.id); if (live) { live.element = { ...live.element, bounds: { ...b, minX: b.minX + dx, minY: b.minY + dy, maxX: b.maxX + dx, maxY: b.maxY + dy } }; ctx.drawDry(); } }
      };
      const detach = () => {
        session.close();
        el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
        el.removeEventListener('lostpointercapture', up);
        try { el.releasePointerCapture(e.pointerId); } catch { /* 捕获已释放 */ }
      };
      const session = ctx.sessions.open('note-drag', () => {
        detach();
        if (!moved) return;
        // 有手写的便利贴会暂时移动缓存中的笔迹。先回滚，再从缓存还原 DOM。
        const live = cache.get(el.dataset.id);
        if (live && !resizing && n.ink.length) live.element = { ...live.element, bounds: b };
        render();
        ctx.drawDry();
      });
      const up = ev => {
        if (ev.pointerId !== e.pointerId) return;
        if (ev.type !== 'pointerup') { session.cancel(); return; }
        detach();
        // 点一下标题栏（没拖动）：选中这张便利贴，弹出颜色、样式和删除。
        if (!moved) { if (head) select(el.dataset.id); return; }
        const z = ctx.view.z, dx = (last.x - start.x) / z, dy = (last.y - start.y) / z;
        const cur = cache.get(el.dataset.id);
        if (!cur) return;
        if (resizing) writeNote(cur, { ...cur.note, w: Math.round(Math.max(NOTE_MIN_W, n.w + dx)), h: n.collapsed ? n.h : Math.round(Math.max(NOTE_MIN_H, n.h + dy)) }, { immediate: true });
        else {
          const minX = b.minX + dx, minY = b.minY + dy;
          const element = { ...cur.element, version: ctx.nextVersion(), bounds: { minX, minY, maxX: minX + (b.maxX - b.minX), maxY: minY + (b.maxY - b.minY) } };
          putNote(cur, element, cur.note, { immediate: true });
        }
      };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
      el.addEventListener('lostpointercapture', up);
    });
    // 在便利贴上滚动也平移、缩放画布（正在编辑的文字超出时除外）。
    layer.addEventListener('wheel', e => {
      const ta = e.target.closest('textarea');
      if (ta && ta.scrollHeight > ta.clientHeight && !(e.ctrlKey || e.metaKey)) return;
      ctx.forwardWheel(e);
    }, { passive: false });

    // ---------- 便利贴手写 ----------
    // 用笔模式下，在便利贴正文里落笔就写进这张便利贴；湿墨层临时提到便利贴上面显示正在写的这一笔。
    function startInk(e, entry) {
      const n = entry.note;
      // Apple Pencil 在任何模式下都直接手写；打字模式只影响手指和鼠标（点一下就打字）。
      if (n.style === 'textbox' || n.collapsed || (n.mode !== 'ink' && e.pointerType !== 'pen')) return;
      if (!['pen', 'highlighter', 'eraser'].includes(ctx.tool)) return;
      // 普通电容笔在系统看来就是手指：用笔模式下便利贴正文就是书写区，手指（电容笔）也能写，
      // 不受「手指书写」开关限制；要移动便利贴拖标题栏。手掌照样忽略（startInk 里判断）。
      ctx.startInk(e, entry.element.elementId);
    }
    // iPad Safari：笔点到便利贴上会先触发系统的「随手写」（Scribble，把手写转成文字）、文字选择或滚动，
    // 随后发 pointercancel，这一笔就丢了。笔落在正文、或用笔模式下手指落在正文时，取消触摸的默认行为。
    layer.addEventListener('touchstart', e => {
      const el = e.target.closest('.mkc-note');
      if (!el || e.target.closest('.mkc-note-head, .mkc-note-resize')) return;
      const entry = cache.get(el.dataset.id);
      if (!entry || entry.note.collapsed || ctx.readOnly) return;
      const stylus = [...e.changedTouches].some(t => t.touchType === 'stylus');
      if (entry.note.style === 'textbox') return;
      if (stylus || entry.note.mode === 'ink') e.preventDefault();
    }, { passive: false });
    // 指针捕获在 Safari 上不一定能转到湿墨层，便利贴层上收到的后续事件也交给同一套处理。
    for (const type of ['pointermove', 'pointerup', 'pointercancel']) {
      layer.addEventListener(type, e => {
        const a = ctx.active;
        if (a?.noteId && e.pointerId === a.id) ctx.forwardPointer(e);
      });
    }
    function addInk(id, strokes, strokeId) {
      const cur = cache.get(id);
      if (!cur || !strokes.length) return;
      const before = cur.note.ink;
      writeNote(cur, appendNoteInk(cur.note, strokes, cur.element.bounds, strokeId), { immediate: true, strokeId });
      ctx.record({ note: id, ink: before });
    }
    // 撤销便利贴手写：整张便利贴换回之前的笔迹（位置、样式保持当前的）。返回可再次反做的记录。
    function invertInk(entry) {
      const cur = cache.get(entry.note);
      if (!cur) return entry;
      writeNote(cur, { ...cur.note, ink: entry.ink }, { immediate: true });
      return { note: entry.note, ink: cur.note.ink };
    }
    // 便利贴里的擦除：按笔画写下时的位置分组，把橡皮轨迹平移过去交给 Worker，结果替换回便利贴。
    function flushErase(g) {
      if (g.flushing || !g.circles.length) return;
      const circles = g.circles; g.circles = [];
      g.trail.length = 0;
      const cur = cache.get(g.noteId);
      if (!cur || !cur.note.ink.length) return;
      if (!g.before) g.before = cur.note.ink;
      const { mode, size } = ctx.eraser, r = size / 2 / ctx.view.z, { minX, minY } = cur.element.bounds;
      const strokes = cur.note.ink;
      g.flushing = (async () => {
        const next = strokes.slice();
        const groups = new Map();
        strokes.forEach((st, i) => { const k = `${st.ox},${st.oy}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); });
        const removed = new Set(), added = [];
        for (const idx of groups.values()) {
          const { ox, oy } = strokes[idx[0]], dx = minX - ox, dy = minY - oy;
          const shifted = Float64Array.from(circles, (v, i) => v - (i % 2 ? dy : dx));
          const items = idx.map(i => ({ id: String(i), bytes: fromB64(strokes[i].b) }));
          if (mode === 'stroke') (await ink.hit(items, shifted, r)).forEach(id => removed.add(Number(id)));
          else for (const ch of await ink.erase(items, shifted, r)) { removed.add(Number(ch.id)); for (const p of ch.pieces) added.push({ b: toB64(p.bytes), ox, oy }); }
        }
        if (!removed.size) return;
        const latest = cache.get(g.noteId);
        if (!latest || latest.note.ink !== strokes) return; // 期间被别的操作改过，放弃这一批
        writeNote(latest, { ...latest.note, ink: next.filter((_, i) => !removed.has(i)).concat(added) });
      })().catch(ctx.fail)
        .finally(() => { g.flushing = null; if (g.circles.length) flushErase(g); });
    }
    async function endErase(g) {
      if (g.lasso && g.lasso.length >= 3) {
        const cur = cache.get(g.noteId);
        if (!cur || !cur.note.ink.length) return;
        const strokes = cur.note.ink;
        const { minX, minY } = cur.element.bounds;
        const rendered = await ink.render(strokes.map(st => fromB64(st.b)));
        const removed = new Set();
        rendered.forEach((r, idx) => {
          if (!r || (g.hlOnly && r.tool !== NS.TOOL.HIGHLIGHTER)) return;
          const dx = minX - strokes[idx].ox, dy = minY - strokes[idx].oy;
          if (NS.intersectsSelection(r.polygon, g.lasso, dx, dy)) removed.add(idx);
        });
        if (!removed.size) return;
        const latest = cache.get(g.noteId);
        if (!latest || latest.note.ink !== strokes) return;
        writeNote(latest, { ...latest.note, ink: strokes.filter((_, i) => !removed.has(i)) }, { immediate: true });
        ctx.record({ note: g.noteId, ink: strokes });
        return;
      }
      while (g.flushing || g.circles.length) { flushErase(g); await g.flushing; }
      const cur = cache.get(g.noteId);
      if (cur && g.before && g.before !== cur.note.ink) {
        writeNote(cur, cur.note, { immediate: true });
        ctx.record({ note: g.noteId, ink: g.before });
      }
    }

    // ---------- 便利贴手写层 ----------
    // 便利贴手写画在便利贴层上面一张整屏 canvas 上，和画布笔迹同样按屏幕分辨率直接画，缩放后也清晰。
    // 每张便利贴的笔迹只画在自己范围内，并扣掉压在它上面的便利贴。
    const inkCache = new Map(); // 笔画 base64 → 渲染好的 { path, tool, color }，各便利贴共用
    let inkPending = false;
    function paintInk() {
      const { view, dpr } = ctx;
      nctx.setTransform(1, 0, 0, 1, 0, 0);
      nctx.clearRect(0, 0, inkCanvas.width, inkCanvas.height);
      const all = ctx.visible.filter(e => e.note), open = all.filter(e => !e.note.collapsed);
      const missing = [...new Set(open.flatMap(e => e.note.ink.map(s => s.b)).filter(b => !inkCache.has(b)))];
      if (missing.length && !inkPending) {
        inkPending = true;
        ink.render(missing.map(fromB64)).then(rendered => {
          rendered.forEach((r, i) => inkCache.set(missing[i], r ? { path: NS.polygonPath(r.polygon), tool: r.tool, color: r.color } : null));
          if (inkCache.size > 4000) [...inkCache.keys()].slice(0, 1000).forEach(k => inkCache.delete(k));
        }, () => {}).finally(() => { inkPending = false; ctx.drawDry(); });
      }
      const rectOf = e => { const b = e.element.bounds; return [b.minX, b.minY, e.note.w, e.note.collapsed ? NOTE_HEAD : e.note.h]; };
      for (const e of open) {
        if (!e.note.ink.length) continue;
        nctx.save();
        nctx.setTransform(dpr * view.z, 0, 0, dpr * view.z, dpr * view.x, dpr * view.y);
        const [x, y, w, h] = rectOf(e);
        nctx.beginPath(); nctx.rect(x, y, w, h); nctx.clip();
        for (const o of all.slice(all.indexOf(e) + 1)) {
          const [ox, oy, ow, oh] = rectOf(o);
          if (ox >= x + w || oy >= y + h || ox + ow <= x || oy + oh <= y) continue;
          nctx.beginPath(); nctx.rect(x - 1, y - 1, w + 2, h + 2); nctx.rect(ox, oy, ow, oh); nctx.clip('evenodd');
        }
        for (const st of e.note.ink) {
          const p = inkCache.get(st.b);
          if (!p) continue;
          nctx.save(); nctx.translate(x - st.ox, y - st.oy);
          NS.paintStroke(nctx, p.path, p.tool, p.color);
          nctx.restore();
        }
        nctx.restore();
      }
    }

    // ---------- 样式菜单 ----------
    // 颜色、样式、删除。最近一次选的颜色和样式用于下一张新便利贴。
    let lastLook = { color: 'yellow', style: 'plain', ...ctx.readJson(NOTE_KEY, {}) };
    const menu = document.createElement('div');
    menu.className = 'mkc-pop mkc-note-pop';
    root.appendChild(menu);
    function select(id) {
      const el = noteEls.get(id);
      if (!el) return;
      ctx.onSelect();
      for (const other of noteEls.values()) other.classList.toggle('mkc-note-selected', other === el);
      openMenu(id, el.querySelector('[data-note="menu"]'));
    }
    function openMenu(id, button) {
      const entry = cache.get(id);
      if (!entry) return;
      const n = entry.note;
      menu.dataset.id = id;
      if (n.style === 'textbox') {
        menu.innerHTML = `<h3 class="mkc-pop-title">文本框</h3>
          <div class="mkc-text-options">
          <button data-format="smaller">A−</button><span>${n.size}px</span><button data-format="larger">A＋</button>
          <button data-format="bold" aria-pressed="${n.bold}">加粗</button>
          <input type="color" aria-label="文字颜色" value="${n.foreground}">
          <button data-format="left">左对齐</button><button data-format="center">居中</button><button data-format="right">右对齐</button>
          <button data-format="copy">复制</button><button data-note-delete>删除</button></div>`;
      } else menu.innerHTML = `<h3 class="mkc-pop-title">便利贴</h3>
        <div class="mkc-note-sec">
          <div class="mkc-note-label">颜色</div>
          <div class="mkc-note-colors">${NOTE_COLORS.map(c => `<button type="button" class="${c.key === n.color ? 'on' : ''}" data-color-key="${c.key}" title="${c.name}" style="background:${c.value}"></button>`).join('')}</div>
        </div>
        <div class="mkc-note-sec">
          <div class="mkc-note-label">纸张样式</div>
          <div class="mkc-note-styles">${NOTE_STYLES.map(st => `<button type="button" class="${st.key === n.style ? 'on' : ''}" data-style-key="${st.key}"><span class="mkc-note-swatch mkc-note-${st.key}" style="--mkc-note:${noteColor(n.color)}"></span><span>${st.name}</span></button>`).join('')}</div>
        </div>
        <button type="button" class="mkc-note-delete" data-note-delete><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg><span>删除便利贴</span></button>`;
      const r = root.getBoundingClientRect(), b = button.getBoundingClientRect();
      menu.classList.add('on');
      menu.style.left = `${Math.min(ctx.width - menu.offsetWidth - 12, Math.max(12, b.left - r.left - menu.offsetWidth / 2))}px`;
      menu.style.top = `${Math.min(ctx.height - menu.offsetHeight - 12, b.bottom - r.top + 8)}px`;
    }
    menu.addEventListener('change', e => {
      const entry = cache.get(menu.dataset.id);
      if (!ctx.readOnly && entry?.note.style === 'textbox' && e.target.type === 'color')
        writeNote(entry, { ...entry.note, foreground: e.target.value }, { immediate: true });
    });
    menu.addEventListener('click', e => {
      const b = e.target.closest('button'), entry = cache.get(menu.dataset.id);
      if (ctx.readOnly || !b || !entry) return;
      if (b.dataset.noteDelete != null) { menu.classList.remove('on'); remove(entry.element.elementId); return; }
      const next = { ...entry.note };
      if (next.style === 'textbox') {
        const action = b.dataset.format;
        if (action === 'copy') {
          ctx.closePops();
          const { minX, minY } = entry.element.bounds;
          return createText({ x: minX + 24, y: minY + 24 }, next);
        }
        if (action === 'bold') next.bold = !next.bold;
        if (['left', 'right', 'center'].includes(action)) next.align = action;
        if (action === 'smaller' || action === 'larger') next.size = Math.max(10, Math.min(96, next.size + (action === 'larger' ? 2 : -2)));
        writeNote(entry, next, { immediate: true });
        return openMenu(entry.element.elementId, noteEls.get(entry.element.elementId).querySelector('[data-note="menu"]'));
      }
      if (b.dataset.colorKey) next.color = b.dataset.colorKey;
      if (b.dataset.styleKey) next.style = b.dataset.styleKey;
      lastLook = { color: next.color, style: next.style };
      ctx.writeJson(NOTE_KEY, lastLook);
      writeNote(entry, next, { immediate: true });
      openMenu(entry.element.elementId, noteEls.get(entry.element.elementId).querySelector('[data-note="menu"]'));
    });

    return {
      canvas: inkCanvas,
      create, createText, render, paintInk, addInk, invertInk, flushErase, endErase,
      /** 把还在等合并的便利贴修改立即排进写入队列（切换画布、关闭前）。 */
      forget, pendingIds: () => pending.keys(),
      get pendingCount() { return pending.size; },
      flush() { for (const id of pending.keys()) save(id); },
      destroy() { for (const edit of pending.values()) clearTimeout(edit.timer); pending.clear(); },
    };
  }

  Object.assign(NS, { NOTE_KIND, NOTE_HEAD, NOTE_COLORS, NOTE_STYLES, noteColor, readNote, appendNoteInk, noteInkBytes: fromB64, mountNotes });
})(typeof window !== 'undefined' ? window : globalThis);
