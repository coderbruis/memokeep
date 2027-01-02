// 编辑器里的图片操作（普通脚本，挂在 window.MemoKeepCanvas.mountImageEditor）。图片格式与绘制见 canvas-image.js。
//
// 点选画布上的图片进入图片模式：拖动、拖角缩放（保持比例）、翻转、旋转、置顶、删除；操作栏跟在图片下面。
// 图片画在干墨层里；图片模式下上面盖一层透明的操作层接管指针，退出后在图片外照常书写。
// 拖动和缩放过程中只改内存，松手时写一次存储、记一步撤销。
// 不在图片模式时：手指、鼠标轻点图片直接选中；长按（450ms 内基本不动）直接拿起来拖动。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});
  const IMG_MIN = 24, HOLD_MS = 450, HOLD_SLOP = 8, MOVE_SLOP = 3, MAX_RECENT_SHOTS = 6;
  const recentShots = [];
  const shotListeners = new Set();
  function notifyShots() { for (const fn of shotListeners) try { fn(recentShots); } catch {} }
  function pushRecentScreenshot(blob, title = '套索截图') {
    if (!blob) return null;
    const url = typeof URL !== 'undefined' && URL.createObjectURL ? URL.createObjectURL(blob) : '';
    const item = { id: 'shot_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), blob, url, title, at: Date.now() };
    recentShots.unshift(item);
    while (recentShots.length > MAX_RECENT_SHOTS) {
      const drop = recentShots.pop();
      if (drop?.url) try { URL.revokeObjectURL(drop.url); } catch {}
    }
    notifyShots();
    return item;
  }
  function removeRecentScreenshot(id) {
    const idx = recentShots.findIndex(x => x.id === id);
    if (idx < 0) return;
    const [drop] = recentShots.splice(idx, 1);
    if (drop?.url) try { URL.revokeObjectURL(drop.url); } catch {}
    notifyShots();
  }
  function clearRecentScreenshots() {
    while (recentShots.length) {
      const drop = recentShots.pop();
      if (drop?.url) try { URL.revokeObjectURL(drop.url); } catch {}
    }
    notifyShots();
  }
  function formatShotTime(ts) {
    const d = new Date(ts);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  /** ctx 即编辑器的 shared（见 canvas-editor.js 的「模块共用」）。 */
  function mountImageEditor(ctx) {
    const { root, cache, store } = ctx;
    const enc = new TextEncoder();
    const $ = sel => root.querySelector(sel);
    const layer = $('.mkc-imgedit'), sel = $('.mkc-imgsel'), bar = $('.mkc-imgbar'), input = $('.mkc-image-input');
    const shotPop = document.createElement('div');
    shotPop.className = 'mkc-pop mkc-img-pop';
    root.appendChild(shotPop);
    let mode = false, selected = null, importing = null;
    const syncShotDot = () => $('.mkc-image-btn')?.classList.toggle('has-shots', recentShots.length > 0);
    const closeShotPop = () => shotPop.classList.remove('on');
    function renderShotPop() {
      if (!recentShots.length) { closeShotPop(); return; }
      const [latest, ...rest] = recentShots;
      const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
      shotPop.innerHTML = `
        <div class="mkc-img-pop-hd">
          <h3 class="mkc-pop-title">导入图片</h3>
          <button type="button" class="mkc-img-clear" data-shot-clear>清空截图</button>
        </div>
        <div class="mkc-img-sec-lbl"><span>刚截取的图片 · 点击或拖入画布</span><small>${recentShots.length} 张</small></div>
        <div class="mkc-shot-hero" data-shot-use="${latest.id}" role="button" tabindex="0">
          <img src="${latest.url}" alt="${esc(latest.title)}" />
          <span class="mkc-shot-badge">刚截取 · ${formatShotTime(latest.at)}</span>
          <button type="button" class="mkc-shot-del" data-shot-del="${latest.id}" aria-label="删除截图">×</button>
        </div>
        ${rest.length ? `<div class="mkc-shot-grid">${rest.map(item => `
          <div class="mkc-shot-item" data-shot-use="${item.id}" role="button" tabindex="0">
            <img src="${item.url}" alt="${esc(item.title)}" />
            <span class="mkc-shot-time">${formatShotTime(item.at)}</span>
            <button type="button" class="mkc-shot-del" data-shot-del="${item.id}" aria-label="删除截图">×</button>
          </div>`).join('')}</div>` : ''}
        <button type="button" class="mkc-img-pick-local" data-shot-local>从相册 / 本地选择图片…</button>
      `;
    }
    function openPicker() {
      if (!recentShots.length) return input.click();
      if (shotPop.classList.contains('on')) { closeShotPop(); return; }
      ctx.closePops();
      renderShotPop();
      shotPop.classList.add('on');
      const btn = $('.mkc-image-btn');
      const r = root.getBoundingClientRect(), b = btn ? btn.getBoundingClientRect() : { right: r.left + 64, top: r.top + 120 };
      shotPop.style.left = `${b.right - r.left + 12}px`;
      shotPop.style.top = `${b.top - r.top - 40}px`;
      if (ctx.clampPop) ctx.clampPop(shotPop);
    }
    let shotDragging = null;
    function endShotDrag() {
      if (!shotDragging) return;
      shotDragging.ghost?.remove();
      shotPop.classList.remove('dragging');
      global.removeEventListener('pointermove', onShotMove);
      global.removeEventListener('pointerup', onShotUp);
      global.removeEventListener('pointercancel', onShotCancel);
      shotDragging = null;
    }
    function onShotMove(ev) {
      if (!shotDragging || ev.pointerId !== shotDragging.pointerId) return;
      const dx = ev.clientX - shotDragging.sx, dy = ev.clientY - shotDragging.sy;
      if (!shotDragging.moved && Math.hypot(dx, dy) >= 10) {
        shotDragging.moved = true;
        shotPop.classList.add('dragging');
        const ghost = document.createElement('div');
        ghost.className = 'mkc-shot-ghost';
        ghost.innerHTML = `<img src="${shotDragging.item.url}" alt="" />`;
        document.body.appendChild(ghost);
        shotDragging.ghost = ghost;
      }
      if (shotDragging.ghost) {
        shotDragging.ghost.style.left = `${ev.clientX}px`;
        shotDragging.ghost.style.top = `${ev.clientY}px`;
      }
    }
    function onShotUp(ev) {
      if (!shotDragging || ev.pointerId !== shotDragging.pointerId) return;
      const cur = shotDragging;
      endShotDrag();
      if (!cur.moved) return;
      closeShotPop();
      const rect = root.getBoundingClientRect();
      const inside = ev.clientX >= rect.left && ev.clientX <= rect.right && ev.clientY >= rect.top && ev.clientY <= rect.bottom;
      if (inside && cur.item?.blob) {
        const worldCenter = ctx.toWorld(ctx.local(ev));
        importFile(cur.item.blob, { worldCenter });
      }
    }
    function onShotCancel(ev) {
      if (!shotDragging || ev.pointerId !== shotDragging.pointerId) return;
      endShotDrag();
    }
    shotPop.addEventListener('pointerdown', e => {
      if (e.target.closest('[data-shot-del], [data-shot-clear], [data-shot-local]')) return;
      const use = e.target.closest('[data-shot-use]');
      if (!use) return;
      const item = recentShots.find(x => x.id === use.dataset.shotUse);
      if (!item) return;
      e.preventDefault();
      endShotDrag();
      shotDragging = { pointerId: e.pointerId, item, sx: e.clientX, sy: e.clientY, moved: false, ghost: null };
      global.addEventListener('pointermove', onShotMove);
      global.addEventListener('pointerup', onShotUp);
      global.addEventListener('pointercancel', onShotCancel);
    });
    shotPop.addEventListener('click', e => {
      const del = e.target.closest('[data-shot-del]');
      if (del) {
        e.stopPropagation();
        removeRecentScreenshot(del.dataset.shotDel);
        renderShotPop();
        return;
      }
      if (e.target.closest('[data-shot-clear]')) {
        clearRecentScreenshots();
        closeShotPop();
        return;
      }
      if (e.target.closest('[data-shot-local]')) {
        closeShotPop();
        input.click();
        return;
      }
      const use = e.target.closest('[data-shot-use]');
      if (use) {
        const hit = recentShots.find(x => x.id === use.dataset.shotUse);
        closeShotPop();
        if (hit?.blob) importFile(hit.blob);
      }
    });
    const onShotsChange = () => {
      syncShotDot();
      if (shotPop.classList.contains('on')) renderShotPop();
    };
    shotListeners.add(onShotsChange);
    syncShotDot();
    // 一次拖动（操作层上的移动、缩放、平移，或长按拿起后的移动），同一时间只有一个。
    let drag = null;
    // 长按等待中：{ pointerId, id, at, x, y, timer }。
    let hold = null;

    // 图片按资源编号从存储读取（store.getAsset）；没有这个接口的旧存储只能显示内联图片。
    const getAsset = id => (typeof store.getAsset === 'function' ? store.getAsset(id) : null);

    function renderBar() {
      bar.innerHTML = selected && cache.get(selected)
        ? `<button data-img="flipX" title="左右翻转">左右翻转</button><button data-img="flipY" title="上下翻转">上下翻转</button>
           <button data-img="rotate" title="向右旋转 90°">旋转</button><button data-img="front" title="置于顶层">置顶</button>
           <button data-img="delete" class="mkc-imgbar-danger" title="删除图片">删除</button>`
        : '';
    }
    // 图片模式只在选中某张图片时存在（操作栏跟在图片下面）；取消选中就退出。
    function setMode(on, id = null) {
      mode = !!on && !!id && !ctx.readOnly;
      selected = mode ? id : null;
      cancelDrag();
      root.classList.toggle('mkc-image-mode', mode);
      $('.mkc-image-btn')?.classList.toggle('on', mode);
      if (mode) ctx.closePops();
      renderBar();
      renderSel();
    }
    // 拖动中保留临时矩形。合成层、图片命中和撤销记录共用的缓存只在松手时替换一次。
    function boundsOf(entry) {
      return drag?.bounds && drag.id === entry.element.elementId ? drag.bounds : entry.element.bounds;
    }
    let selectionStyle = '';
    function positionSelection(b) {
      const { view } = ctx;
      const x0 = b.minX * view.z + view.x, y0 = b.minY * view.z + view.y, w = (b.maxX - b.minX) * view.z, h = (b.maxY - b.minY) * view.z;
      const style = `display:block;left:${x0}px;top:${y0}px;width:${w}px;height:${h}px`;
      if (selectionStyle !== style) sel.style.cssText = selectionStyle = style;
      return { x0, y0, w, h };
    }
    function renderSel() {
      const entry = mode && selected && cache.get(selected);
      if (!entry) { selectionStyle = ''; sel.style.display = 'none'; bar.classList.remove('mkc-imgbar-near'); bar.style.left = bar.style.top = ''; return; }
      const { width, height } = ctx;
      const { x0, y0, w, h } = positionSelection(boundsOf(entry));
      // 操作栏跟在图片下方；下面放不下就放到上方，再不行贴着可见区域边缘。
      bar.classList.add('mkc-imgbar-near');
      const bw = drag?.barWidth || bar.offsetWidth || 360, bh = drag?.barHeight || bar.offsetHeight || 46, gap = 16, pad = 10;
      let top = y0 + h + gap;
      if (top + bh > height - pad) top = y0 - gap - bh;
      top = Math.min(Math.max(top, pad), height - bh - pad);
      const left = Math.min(Math.max(x0 + w / 2 - bw / 2, pad), Math.max(pad, width - bw - pad));
      bar.style.left = `${left}px`; bar.style.top = `${top}px`;
    }

    function encode(meta) {
      const { nw, nh, flipX, flipY, rot } = meta;
      // extra：新版本加的图片字段，原样写回。
      return enc.encode(JSON.stringify({ ...meta.extra, ...NS.imageMeta(meta), nw, nh, flipX, flipY, rot }));
    }
    function replace(entry, element) {
      const next = { element, image: NS.readImage(element) || entry.image };
      ctx.putEntry(next, { layout: true });
      ctx.drawDry();
    }
    // 把改动写进存储并记一步撤销；before 为开始改之前的元素。
    function commit(element, before) {
      ctx.enqueue(async () => { await ctx.write([{ op: 'update', element }]); ctx.record({ imageEdit: element.elementId, before }); });
    }
    function edit(id, change) {
      const cur = cache.get(id);
      if (!cur) return;
      const meta = change.meta ? { ...cur.image, ...change.meta } : cur.image;
      const element = { ...cur.element, ...(change.z ? { z: change.z } : {}), bounds: change.bounds || cur.element.bounds, payload: encode(meta), version: ctx.nextVersion() };
      replace(cur, element);
      commit(element, cur.element);
    }
    // 撤销、重做：换回之前的位置和样子。返回可再次反做的记录。
    async function invertEdit(entry) {
      const cur = cache.get(entry.imageEdit);
      if (!cur) return entry;
      const back = { ...entry.before, version: ctx.nextVersion() };
      replace(cur, back);
      await ctx.write([{ op: 'update', element: back }]);
      return { imageEdit: entry.imageEdit, before: cur.element };
    }
    async function importFile(file, opts) {
      if (ctx.readOnly) return;
      if (ctx.layers?.writable === false) return ctx.toast('请先选择可写图层');
      // 连续粘贴时一次只解码一张大图。离开画布前也要等资源入库、元素写入。
      const task = Promise.resolve(importing).then(() => insertFile(file, opts));
      importing = task;
      try { await task; } finally { if (importing === task) importing = null; }
    }
    async function insertFile(file, opts) {
      let prepared;
      try { prepared = await NS.prepareImageFile(file); } catch (error) { ctx.toast(error?.message || '这张图片无法导入'); return; }
      const { src, data, nw, nh } = prepared;
      // 图片本身存成资源（按内容编号，同一张图只存一份），元素里只放编号。
      let asset;
      try { asset = await store.putAsset(data); } catch (error) { ctx.toast(error?.message || '这张图片没能保存'); return; }
      await NS.primeImage(asset.assetId, src); // 先解码好，放上画布时直接显示，不闪占位框
      // 初始大小：不超过可见区域的六成，也不放大到超过原图像素。
      const r = ctx.viewRect(), vw = r.maxX - r.minX, vh = r.maxY - r.minY;
      const s = Math.min(1, (vw * 0.6) / nw, (vh * 0.6) / nh);
      const w = Math.max(IMG_MIN, nw * s), h = Math.max(IMG_MIN, nh * s);
      const c = opts?.worldCenter || ctx.toWorld({ x: ctx.width / 2, y: ctx.height / 2 });
      const meta = { v: 2, asset: asset.assetId, nw, nh, flipX: false, flipY: false, rot: 0 };
      const element = { elementId: ctx.newId(), kind: NS.IMAGE_KIND, z: ctx.nextZ(), bounds: { minX: c.x - w / 2, minY: c.y - h / 2, maxX: c.x + w / 2, maxY: c.y + h / 2 }, payload: encode(meta), version: ctx.nextVersion() };
      await ctx.enqueue(async () => {
        ctx.addEntries([{ element, image: NS.readImage(element) }]);
        ctx.drawDry();
        await ctx.write([{ op: 'add', element }]);
        ctx.record({ added: [element], removed: [] });
      });
      setMode(true, element.elementId);
    }
    function remove(id) {
      const entry = cache.get(id);
      if (!entry) return;
      setMode(false);
      ctx.enqueue(async () => {
        ctx.removeIds([id]);
        ctx.drawDry();
        await ctx.write([{ op: 'delete', elementId: id, version: ctx.nextVersion() }]);
        ctx.record({ added: [], removed: [entry.element] });
      });
    }
    // 切换当前层会复用 visible。按当前层缓存可编辑图片，点选和连续笔迹的边界检测共用。
    let source, activeLayer, pictures;
    function visibleImages() {
      if (source !== ctx.visible || activeLayer !== ctx.layers?.active) {
        source = ctx.visible;
        activeLayer = ctx.layers?.active;
        pictures = source.filter(entry => entry.image && (!ctx.layers || ctx.layers.canEdit(entry.element)));
      }
      return pictures;
    }
    function entryAt(p) {
      const w = ctx.toWorld(p), visible = visibleImages();
      for (let i = visible.length - 1; i >= 0; i--) {
        const e = visible[i], b = e.element.bounds;
        if (w.x >= b.minX && w.x <= b.maxX && w.y >= b.minY && w.y <= b.maxY) return e;
      }
      return null;
    }

    // ---------- 拖动 ----------
    // 双指缩放开始时（ctx.sessions.cancelAll）放弃拖动：图片放回原处，不保存。
    function startDrag(g) {
      cancelDrag();
      drag = g;
      g.barWidth = bar.offsetWidth;
      g.barHeight = bar.offsetHeight;
      g.session = ctx.sessions.open('image-drag', () => {
        if (drag !== g) return;
        drag = null;
        endLift(g);
        if (g.kind === 'pan') ctx.endGesture();
        else if (g.bounds) {
          renderSel();
          ctx.drawImageMove(g.bounds, g.before.bounds);
        }
      });
    }
    function cancelDrag() { drag?.session.cancel(); }
    function endLift(g) { if (g.lifted) root.classList.remove('mkc-image-lifted'); }
    function preview(g, bounds) {
      const before = g.bounds || g.before.bounds;
      if (before.minX === bounds.minX && before.minY === bounds.minY &&
          before.maxX === bounds.maxX && before.maxY === bounds.maxY) return;
      g.bounds = bounds;
      // 缩放手柄立即跟手，操作栏随干墨帧统一更新。
      if (g.kind === 'scale') positionSelection(bounds);
      ctx.drawImageMove(before, bounds);
    }
    function moveDrag(g, p) {
      const { view } = ctx;
      if (g.kind === 'pan') {
        if (Math.hypot(p.x - g.start.x, p.y - g.start.y) > ctx.PAN_SLOP) g.moved = true;
        if (g.moved) ctx.beginGesture();
        view.x += p.x - g.last.x; view.y += p.y - g.last.y; g.last = p; ctx.gestureFrame();
      } else if (g.kind === 'move') {
        if (!g.moved && Math.hypot(p.x - g.start.x, p.y - g.start.y) < (g.lifted ? 0 : MOVE_SLOP)) return;
        g.moved = true;
        const dx = (p.x - g.start.x) / view.z, dy = (p.y - g.start.y) / view.z, b = g.before.bounds;
        preview(g, { minX: b.minX + dx, minY: b.minY + dy, maxX: b.maxX + dx, maxY: b.maxY + dy });
      } else if (g.kind === 'scale') {
        const w = ctx.toWorld(p);
        // 取拖动方向上更大的比例，保持宽高比。
        const k = Math.max(((w.x - g.fixed.x) * g.sx) / g.w, ((w.y - g.fixed.y) * g.sy) / g.h, IMG_MIN / Math.min(g.w, g.h));
        const nw = g.w * k, nh = g.h * k;
        const minX = g.sx > 0 ? g.fixed.x : g.fixed.x - nw, minY = g.sy > 0 ? g.fixed.y : g.fixed.y - nh;
        g.moved = true;
        preview(g, { minX, minY, maxX: minX + nw, maxY: minY + nh });
      }
    }
    function finishDrag(g) {
      drag = null;
      g.session.close();
      endLift(g);
      if (g.kind === 'pan') {
        ctx.endGesture();
        // 操作层覆盖整个画布。轻点空白必须退出模式，才能把下一笔交还给书写层。
        if (!g.moved) setMode(false);
        return;
      }
      const cur = cache.get(g.id);
      if (!g.bounds || !cur) return;
      // 最后一帧已在同一位置绘制（或已排队）。只提交最终位置，不重编图片或额外刷屏。
      const element = { ...cur.element, bounds: g.bounds, version: ctx.nextVersion() };
      ctx.putEntry({ element, image: cur.image }, { layout: true });
      commit(element, g.before);
    }

    // ---------- 图片模式下的操作层 ----------
    layer.addEventListener('pointerdown', e => {
      if (!mode || drag) return;
      e.preventDefault();
      const p = ctx.local(e), handle = e.target.closest('[data-h]')?.dataset.h;
      const cur = selected && cache.get(selected);
      if (handle && cur) {
        const b = cur.element.bounds;
        // 以对角为固定点缩放。
        const fixed = { x: handle.includes('w') ? b.maxX : b.minX, y: handle.includes('n') ? b.maxY : b.minY };
        startDrag({ kind: 'scale', id: cur.element.elementId, pointer: e.pointerId, before: cur.element, fixed, w: b.maxX - b.minX, h: b.maxY - b.minY, sx: handle.includes('w') ? -1 : 1, sy: handle.includes('n') ? -1 : 1 });
      } else {
        const hit = entryAt(p);
        if (hit) {
          if (selected !== hit.element.elementId) setMode(true, hit.element.elementId);
          startDrag({ kind: 'move', id: hit.element.elementId, pointer: e.pointerId, before: hit.element, start: p, moved: false });
        } else startDrag({ kind: 'pan', pointer: e.pointerId, last: p, start: p, moved: false });
      }
      try { layer.setPointerCapture?.(e.pointerId); } catch { /* 指针已经抬起（或是合成事件）时忽略 */ }
    });
    layer.addEventListener('pointermove', e => { if (drag && e.pointerId === drag.pointer) moveDrag(drag, ctx.local(e)); });
    const layerUp = e => { if (drag && e.pointerId === drag.pointer) finishDrag(drag); };
    layer.addEventListener('pointerup', layerUp);
    const layerCancel = e => { if (drag && e.pointerId === drag.pointer) cancelDrag(); };
    layer.addEventListener('pointercancel', layerCancel);
    // 长按拿起图片时，捕获指针的仍是原来的书写层。
    function lostCapture(e) {
      if (hold?.pointerId === e.pointerId) cancelHold();
      layerCancel(e);
    }
    root.addEventListener('lostpointercapture', lostCapture);
    layer.addEventListener('wheel', ctx.forwardWheel, { passive: false });

    // ---------- 不在图片模式时：轻点选中、长按拿起 ----------
    // 编辑器在书写层收到的指针事件先交给这里；返回 true 表示这个指针已归图片处理。
    function cancelHold() { if (hold) { clearTimeout(hold.timer); hold.session.close(); hold = null; } }
    function pointerDown(e, p) {
      cancelHold();
      if (mode || ctx.readOnly) return;
      const hit = entryAt(p);
      if (!hit) return;
      const id = hit.element.elementId, pointerId = e.pointerId;
      const h = { pointerId, id, x: p.x, y: p.y };
      h.session = ctx.sessions.open('image-hold', () => { clearTimeout(h.timer); if (hold === h) hold = null; });
      h.timer = setTimeout(() => {
        cancelHold();
        const cur = cache.get(id);
        if (!cur) return;
        // 结束可能已开始的平移，拿起图片跟着手指走。
        ctx.abandonPointer(pointerId);
        setMode(true, id);
        startDrag({ kind: 'move', id, pointer: pointerId, before: cur.element, start: { x: p.x, y: p.y }, moved: false, lifted: true });
        root.classList.add('mkc-image-lifted');
        global.navigator?.vibrate?.(10);
      }, HOLD_MS);
      hold = h;
      return true;
    }
    function pointerMove(e, p) {
      if (hold && e.pointerId === hold.pointerId && Math.hypot(p.x - hold.x, p.y - hold.y) > HOLD_SLOP) cancelHold();
      if (!drag?.lifted || e.pointerId !== drag.pointer) return false;
      moveDrag(drag, p);
      return true;
    }
    // 轻点选中图片；长按计时器触发后由拖动会话接管。
    function pointerUp(e) {
      const h = hold;
      if (h && e.pointerId === h.pointerId) {
        cancelHold();
        const p = ctx.local(e);
        if (e.type === 'pointerup' && !ctx.active?.eraser
            && Math.hypot(p.x - h.x, p.y - h.y) <= HOLD_SLOP && cache.get(h.id)) {
          ctx.abandonPointer(e.pointerId);
          setMode(true, h.id);
          return true;
        }
      }
      if (!drag?.lifted || e.pointerId !== drag.pointer) return false;
      if (e.type === 'pointerup') finishDrag(drag);
      else cancelDrag();
      return true;
    }

    // ---------- 操作栏、导入、快捷键 ----------
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      input.value = '';
      if (file) importFile(file);
    });
    bar.addEventListener('click', e => {
      const act = e.target.closest('[data-img]')?.dataset.img;
      const cur = selected && cache.get(selected);
      if (act === 'done') setMode(false);
      else if (!cur) return;
      else if (act === 'flipX' || act === 'flipY') {
        // 翻转按屏幕方向：旋转了 90°/270° 时，屏幕上的左右对应图片自身的上下。
        const sideways = cur.image.rot % 180 !== 0;
        const key = (act === 'flipX') !== sideways ? 'flipX' : 'flipY';
        edit(cur.element.elementId, { meta: { [key]: !cur.image[key] } });
      } else if (act === 'rotate') {
        const b = cur.element.bounds, cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2, w = b.maxX - b.minX, h = b.maxY - b.minY;
        edit(cur.element.elementId, { meta: { rot: (cur.image.rot + 90) % 360 }, bounds: { minX: cx - h / 2, minY: cy - w / 2, maxX: cx + h / 2, maxY: cy + w / 2 } });
      } else if (act === 'front') edit(cur.element.elementId, { z: ctx.nextZ() });
      else if (act === 'delete') remove(cur.element.elementId);
      renderBar();
    });
    function onKey(e) {
      if (!mode || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape') setMode(false);
      else if ((e.key === 'Backspace' || e.key === 'Delete') && selected) { e.preventDefault(); remove(selected); }
    }
    // 桌面：粘贴图片、把图片文件拖进画布，都直接导入。
    function onPaste(e) {
      if (ctx.readOnly || !root.isConnected || root.closest('[hidden]') || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return;
      const file = [...(e.clipboardData?.files || [])].find(f => /^image\//.test(f.type));
      if (file) { e.preventDefault(); importFile(file); }
    }
    global.addEventListener('keydown', onKey);
    global.addEventListener('paste', onPaste);
    root.addEventListener('dragover', e => { if ([...(e.dataTransfer?.items || [])].some(i => i.kind === 'file')) e.preventDefault(); });
    root.addEventListener('drop', e => {
      const file = [...(e.dataTransfer?.files || [])].find(f => /^image\//.test(f.type));
      if (!file) return;
      e.preventDefault();
      importFile(file);
    });

    return {
      get mode() { return mode; },
      get selected() { return selected; },
      get draggingId() { return drag?.id; },
      get importing() { return importing; },
      entryAt,
      /** 正在等长按（这时不切临时橡皮擦）。 */
      get holding() { return !!hold; },
      setMode, exit: () => { closeShotPop(); setMode(false); }, renderSel, boundsOf, getAsset, invertEdit,
      openPicker, closePicker: closeShotPop,
      pointerDown, pointerMove, pointerUp, visibleImages,
      destroy() {
        cancelHold();
        endShotDrag();
        closeShotPop();
        shotPop.remove();
        shotListeners.delete(onShotsChange);
        root.classList.remove('mkc-image-mode');
        root.removeEventListener('lostpointercapture', lostCapture);
        global.removeEventListener('keydown', onKey);
        global.removeEventListener('paste', onPaste);
      },
    };
  }

  Object.assign(NS, {
    mountImageEditor,
    pushRecentScreenshot,
    getRecentScreenshots: () => recentShots.slice(),
    removeRecentScreenshot,
    clearRecentScreenshots,
  });
})(typeof window !== 'undefined' ? window : globalThis);
