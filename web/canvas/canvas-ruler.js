// 直尺是当前编辑器的屏幕辅助工具。尺身只做变换，沿边的线仍由原有笔迹管线保存。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const model = NS.rulerModel;
  const clamp = (x, low, high) => Math.max(low, Math.min(high, x));

  function drawScale(canvas, pose, zoom, dpr, unit, digits) {
    const { width, height } = pose;
    const w = Math.round(width * dpr), h = Math.round(height * dpr);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const c = canvas.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, width, height);
    c.strokeStyle = '#345c66';
    c.fillStyle = '#163f48';
    c.lineWidth = 1;
    c.textAlign = 'center';
    c.font = '600 11px -apple-system, system-ui, sans-serif';
    const { major, step, sub } = model.scale(zoom, unit);
    c.beginPath();
    for (let i = 0; i * step / sub <= width - 28; i++) {
      const x = (Math.floor((14 + i * step / sub) * dpr) + .5) / dpr;
      const size = i % sub === 0 ? 15 : i % (sub / 2) === 0 ? 10 : 5;
      c.moveTo(x, 0); c.lineTo(x, size);
      c.moveTo(x, height); c.lineTo(x, height - size);
      if (digits && i % sub === 0) c.fillText(String(Number((i * major / sub).toFixed(2))), x, 27);
    }
    c.stroke();
  }

  function mountRuler(ctx, { tools, isPalm, prepare, pinchUp, bindTrackpad, settleView }) {
    const { root } = ctx;
    const button = root.querySelector('[data-act="ruler"]');
    const toolbar = button.closest('.mkc-toolbar');
    const bar = ctx.writingBtn.closest('.mk-canvas-bar, .mkc-corner');
    const ruler = document.createElement('div');
    ruler.className = 'mkc-ruler';
    ruler.hidden = true;
    // 两边留出可穿透的起笔区；只有中间的尺身接收拖动。
    ruler.innerHTML = `
      <canvas aria-hidden="true"></canvas>
      <div class="mkc-ruler-body" title="拖动直尺，双指旋转，沿上下边缘画线">
        <button type="button" data-ruler-action="unit" title="切换厘米和英寸">cm</button>
        <button type="button" data-ruler-action="angle" aria-expanded="false" title="设置直尺角度">
          ${NS.svg('<path d="M20 18H4L17 5M12 18a8 8 0 0 0-2.35-5.65"/>')}<b>0°</b>
        </button>
        <button type="button" data-ruler-action="rotate" aria-label="旋转直尺" title="拖动旋转直尺">
          ${NS.svg('<path d="M21 11a9 9 0 1 0-2.6 7M21 4v7h-7"/><circle cx="12" cy="12" r="1"/>')}
        </button>
      </div>`;
    const menu = document.createElement('form');
    menu.className = 'mkc-ruler-menu mkc-glass';
    menu.hidden = true;
    menu.setAttribute('aria-label', '直尺设置');
    menu.innerHTML = `
      <div><label>角度<input aria-label="直尺角度" type="number" inputmode="decimal" step="0.1" min="-360" max="360" required>°</label>
        <button type="submit">应用</button></div>
      <div>${[0, 30, 45, 60, 90].map(n => `<button type="button" data-angle="${n}">${n}°</button>`).join('')}</div>
      <div><button type="button" data-ruler-action="center">居中</button>
        <button type="button" data-ruler-action="digits">隐藏数字</button>
        <button type="button" data-ruler-action="hide">收起直尺</button></div>`;
    root.append(ruler, menu);
    const body = ruler.querySelector('.mkc-ruler-body'), scale = ruler.querySelector('canvas');
    const angle = body.querySelector('[data-ruler-action=angle]'), label = angle.querySelector('b');
    const units = body.querySelector('[data-ruler-action=unit]'), input = menu.querySelector('input');
    let pose, drag, lastTap, zoom, unit = 'cm', digits = true;
    const center = () => ({ x: ctx.width / 2, y: ctx.height / 2 });

    function place(next) {
      const margin = Math.min(60, ctx.width / 2, ctx.height / 2);
      pose = { ...next, x: clamp(next.x, margin, ctx.width - margin), y: clamp(next.y, margin, ctx.height - margin) };
      ruler.style.transform = `translate3d(${pose.x - pose.width / 2}px,${pose.y - pose.height / 2}px,0) rotate(${pose.angle}deg)`;
      const text = pose.angle + '°';
      if (label.textContent !== text) label.textContent = text;
    }
    // 尺身可以伸到工具栏下面，只在松手、停靠或改变可用空间后给中央手柄留出触控位置。
    function avoidToolbar(event) {
      if (ruler.hidden || drag || ctx.active || (event && event.target !== toolbar)) return;
      const area = root.getBoundingClientRect(), head = bar.getBoundingClientRect(), box = toolbar.getBoundingClientRect();
      let x = pose.x + area.left, y = pose.y + area.top;
      const gap = 28;
      const covered = r => x > r.left - gap && x < r.right + gap && y > r.top - gap && y < r.bottom + gap;
      if (covered(head)) y = head.bottom + gap;
      if (covered(box)) {
        if (toolbar.classList.contains('vertical')) x = box.left - area.left < area.right - box.right ? box.right + gap : box.left - gap;
        else y = box.top - area.top < area.bottom - box.bottom ? box.bottom + gap : box.top - gap;
      }
      if (x !== pose.x + area.left || y !== pose.y + area.top) place({ ...pose, x: x - area.left, y: y - area.top });
    }
    function syncScale(force = false) {
      if (ruler.hidden || (!force && ctx.view.z === zoom)) return;
      zoom = ctx.view.z;
      drawScale(scale, pose, zoom, ctx.dpr, unit, digits);
    }
    function closeMenu() {
      if (menu.hidden) return false;
      menu.hidden = true;
      angle.setAttribute('aria-expanded', 'false');
      return true;
    }
    function openMenu() {
      input.value = pose.angle;
      menu.hidden = false;
      angle.setAttribute('aria-expanded', 'true');
      positionMenu();
    }
    function positionMenu() {
      const area = root.getBoundingClientRect(), head = bar.getBoundingClientRect();
      const w = menu.offsetWidth, x = clamp(pose.x - w / 2, 6, ctx.width - w - 6);
      const top = x + area.left + w > head.left && x + area.left < head.right ? Math.max(6, head.bottom - area.top + 6) : 6;
      menu.style.maxHeight = Math.max(44, ctx.height - top - 6) + 'px';
      const h = menu.offsetHeight;
      const y = pose.y - h - 58;
      menu.style.left = x + 'px';
      menu.style.top = clamp(y >= top ? y : pose.y + 58, top, ctx.height - h - 6) + 'px';
    }
    function resize() {
      if (ruler.hidden || !ctx.width || !ctx.height) return;
      cancel();
      const width = Math.min(760, Math.round(ctx.width * .8), Math.max(230, ctx.height - 36));
      const height = 88;
      ruler.style.width = width + 'px';
      ruler.style.height = height + 'px';
      place({ ...(pose || { ...center(), angle: 0 }), width, height });
      avoidToolbar();
      syncScale(true);
      // 软键盘改变可用高度时只移动菜单，保留正在输入的角度和焦点。
      if (!menu.hidden) positionMenu();
    }
    function hide() {
      cancel();
      closeMenu();
      ruler.hidden = true;
      lastTap = null;
      button.setAttribute('aria-pressed', 'false');
    }
    const writing = () => tools.tool === 'pen' || tools.tool === 'highlighter';
    NS.guardCanvasControl(button, ctx, isPalm);
    button.addEventListener('click', () => {
      if (ctx.readOnly || ctx.active || drag) return;
      if (!ruler.hidden) return hide();
      if (!prepare()) return;
      if (!writing()) tools.selectTool('pen');
      ruler.hidden = false;
      button.setAttribute('aria-pressed', 'true');
      resize();
    });
    function setAngle(value) {
      if (Number.isFinite(value)) place({ ...pose, angle: Number(model.normalize(value).toFixed(1)) });
      closeMenu();
    }
    NS.guardCanvasControl(menu, ctx, isPalm);
    menu.addEventListener('submit', e => {
      e.preventDefault();
      if (!ctx.active) setAngle(input.valueAsNumber);
    });
    menu.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b || ctx.active) return;
      if (b.dataset.angle != null) return setAngle(Number(b.dataset.angle));
      switch (b.dataset.rulerAction) {
        case 'center': place({ ...pose, ...center() }); avoidToolbar(); closeMenu(); break;
        case 'digits':
          digits = !digits;
          b.textContent = digits ? '隐藏数字' : '显示数字';
          syncScale(true);
          break;
        case 'hide': hide(); break;
      }
    });
    function outside(e) {
      // 在纸上收起菜单由编辑器判断轻点或落笔，不能先在捕获阶段把菜单关闭。
      if (!menu.hidden && !menu.contains(e.target) && !ruler.contains(e.target) &&
          !e.target.closest('.mkc-paper-input') && !isPalm(e)) closeMenu();
    }
    root.addEventListener('pointerdown', outside, true);
    bar.addEventListener('click', closeMenu, true);
    toolbar.addEventListener('transitionend', avoidToolbar);
    function tap(action, point) {
      if (action === 'unit') {
        unit = unit === 'cm' ? 'in' : 'cm';
        units.textContent = unit;
        syncScale(true);
      } else if (action) {
        if (menu.hidden) openMenu(); else closeMenu();
      } else {
        const now = performance.now();
        if (lastTap && now - lastTap.time < 350 && Math.hypot(lastTap.x - point.x, lastTap.y - point.y) < 20) {
          openMenu();
          lastTap = null;
        } else lastTap = { ...point, time: now };
      }
    }
    // 实际指针由抬起处理，键盘和辅助功能直接触发 click。
    body.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!e.detail && b && !ctx.active && !drag) tap(b.dataset.rulerAction);
    });
    const local = e => ({ x: e.clientX - drag.left, y: e.clientY - drag.top });
    let pairFrame = null;
    function clearPairFrame() {
      if (pairFrame !== null) cancelAnimationFrame(pairFrame);
      pairFrame = null;
    }
    function placePair() {
      place(model.pair(drag.base, drag.from, drag.otherFrom, drag.point, drag.other));
    }
    function paintPair() {
      // 两指的抬起可能分属相邻两帧。先保留最后一次完整的尺位，避免只按一指尾点短暂转动。
      if (drag.lifted != null) {
        pairFrame = requestAnimationFrame(() => finish());
        return;
      }
      pairFrame = null;
      placePair();
    }
    function cancel() { drag?.session.cancel(); }
    // 一只手按住尺子，另一只手落笔时固定当前位置，避免起笔瞬间尺子跳回原处。
    function finish(handoff = false) {
      if (!drag) return;
      const { moved, session } = drag;
      if (pairFrame !== null) { clearPairFrame(); placePair(); }
      session.close();
      drag = null;
      if (!handoff) {
        settleView();
        if (moved) avoidToolbar();
      }
    }
    function down(e) {
      if (ctx.active || isPalm(e) || e.button !== 0) return;
      if (!drag) {
        if (!prepare(e)) return;
        const { left, top } = root.getBoundingClientRect();
        const initial = pose;
        drag = { left, top, id: e.pointerId, type: e.pointerType, base: pose, action: e.target.closest('button')?.dataset.rulerAction,
          session: ctx.sessions.open('ruler', () => {
            clearPairFrame();
            drag = null;
            if (!ctx.disposed) { place(initial); settleView(); }
          }) };
        drag.from = drag.point = local(e);
      } else if (drag.type === 'touch' && e.pointerType === 'touch' && drag.second == null) {
        settleView();
        drag.second = e.pointerId;
        drag.base = pose;
        drag.from = drag.point;
        drag.otherFrom = drag.other = local(e);
        drag.moved = true;
        closeMenu();
      } else return;
      e.preventDefault();
      try { body.setPointerCapture(e.pointerId); } catch { /* 指针已离开 */ }
    }
    function move(e) {
      if (!drag || drag.lifted === e.pointerId || (drag.id !== e.pointerId && drag.second !== e.pointerId)) return;
      if (ctx.active || isPalm(e) || e.type === 'pointercancel' || e.type === 'lostpointercapture') return cancel();
      const p = local(e);
      if (e.pointerId === drag.id) drag.point = p; else drag.other = p;
      const { base, from, action } = drag;
      const dx = p.x - from.x, dy = p.y - from.y;
      if (drag.moved || Math.hypot(dx, dy) >= 3) {
        if (!drag.moved) settleView();
        drag.moved = true;
        lastTap = null;
        closeMenu();
        if (drag.other) {
          // 两指分开派发，一帧只提交一次。两指均已抬起时同步提交尾点。
          if (pairFrame === null) pairFrame = requestAnimationFrame(paintPair);
          if (e.type === 'pointerup') {
            if (drag.lifted != null) finish();
            else drag.lifted = e.pointerId;
          }
          return;
        }
        if (action === 'rotate') place(model.rotate(base, from, p));
        else place({ ...base, x: base.x + dx, y: base.y + dy });
      }
      if (e.type !== 'pointerup') return;
      const { moved } = drag;
      finish();
      if (!moved) tap(action, p);
    }
    body.addEventListener('pointerdown', down);
    for (const event of ['pointermove', 'pointerup', 'pointercancel', 'lostpointercapture']) body.addEventListener(event, move);
    body.addEventListener('lostpointercapture', pinchUp);
    bindTrackpad(body);
    body.addEventListener('wheel', e => { if (drag) e.preventDefault(); else ctx.forwardWheel(e); }, { passive: false });
    return {
      get visible() { return !ruler.hidden; },
      get busy() { return !!drag; },
      get contact() { return drag?.type === 'touch' && !drag.other ? { id: drag.id, point: drag.point } : null; },
      guide(p) { return ruler.hidden || !writing() ? null : model.guide(pose, p, 12); },
      toolChanged() { if (!ruler.hidden && !writing()) hide(); },
      escape() { if (!menu.hidden) closeMenu(); else hide(); },
      closeMenu, handoff: () => finish(true),
      finish, resize, hide, syncScale,
      destroy() {
        cancel();
        root.removeEventListener('pointerdown', outside, true);
        bar.removeEventListener('click', closeMenu, true);
        toolbar.removeEventListener('transitionend', avoidToolbar);
        menu.remove(); ruler.remove();
      },
    };
  }
  NS.mountRuler = mountRuler;
})(typeof window !== 'undefined' ? window : globalThis);
