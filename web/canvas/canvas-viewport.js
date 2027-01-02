/**
 * 手势中的画面：单指拖动、双指缩放、松手后的惯性滑动共用同一个手势会话。
 *
 * - 开始（begin）后，干墨层和图片操作层做 CSS 整体变换，整板缩略图补上露出的区域。
 *   美化字和原笔同帧缩放，编辑器单独移动点击区、文本框和便利贴。
 * - 变换比例变化较大或拖出较远时，以半分辨率重画干墨层。预览可用时连续移动期间先沿用当前画面，停顿时再重画，
 *   干墨层换成新的基准；DOM 图层始终相对手势开始时的位置变换。
 * - 结束时可保留最后一帧，高清干墨完成后再原子替换。期间再次捏合沿用原基准。
 *
 * 拖动接着双指、双指接着惯性都在同一个会话里，不需要交接基准。
 */
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const REBASE_GAP = 180, LITE_RES = 0.5;
  NS.OVERVIEW_ZOOM = 0.3;
  const tf = (x, y, s) => `translate3d(${x}px, ${y}px, 0) scale(${s})`;

  // 惯性速度用每个标准帧的位移表示。按采样时间加权，同一段轨迹分批派发时不放大末速。
  const FRAME_MS = 1000 / 60, FRICTION = .92;
  function trackPan(pan, dx, dy, time) {
    const dt = Math.max(1, time - pan.lastAt) / FRAME_MS;
    const keep = Math.pow(.55, dt);
    pan.vx = pan.vx * keep + dx * (1 - keep) / dt;
    pan.vy = pan.vy * keep + dy * (1 - keep) / dt;
    pan.lastAt = time;
  }
  // 分屏切回时，首批触摸可能一次送来几帧的位移。速度只按真实输入算，
  // 只对这批迟到的大步补中间位置，后续输入更新同一个终点，不排队重播。
  function movePan(view, pan, dx, dy, time, firstTouch) {
    if (firstTouch) {
      pan.start = { at: pan.lastAt, fromX: view.x, fromY: view.y, x: view.x, y: view.y };
    }
    trackPan(pan, dx, dy, time);
    const start = pan.start;
    if (start) {
      start.x += dx; start.y += dy;
      if (start.pending) return;
      const elapsed = time - start.at;
      const distance = Math.hypot(start.x - start.fromX, start.y - start.fromY);
      if (elapsed >= FRAME_MS * 1.5 && elapsed <= 100 && distance > 20) {
        start.pending = true;
        view.x = start.fromX; view.y = start.fromY;
        return;
      }
    }
    view.x += dx; view.y += dy;
  }
  function advancePanStart(view, pan, now) {
    const s = pan.start;
    // 首批正常位移已提交后立即退出。下一次采样即使隔了很久也属于续拖。
    if (!s.pending) { pan.start = null; return false; }
    // 微任务和紧随其后的 rAF 可能属于同一显示帧，不能吞掉第一步。
    now ??= performance.now();
    if (s.paintedAt === undefined) {
      // 首帧先走一半。后面按实际帧间隔向最新位置追赶，不能把补偿和新输入整段相加。
      s.stepX = (s.x - view.x) / 2;
      s.stepY = (s.y - view.y) / 2;
      s.remaining = 1;
    } else {
      // 同一显示帧内不重复消耗补偿，但新到的触点仍要跟手。
      if (now - s.paintedAt < FRAME_MS * .45) now = s.paintedAt;
      const dt = (now - s.paintedAt) / FRAME_MS;
      // 只在原运动方向上保留余量，转弯时横向直接跟手，折返时立即归零。
      // 静止时一帧到位，持续快拖也在 50ms 内追上，不延长整段拖动的延迟。
      const along = (s.x - view.x) * s.stepX + (s.y - view.y) * s.stepY;
      const length2 = s.stepX * s.stepX + s.stepY * s.stepY;
      s.remaining = along > 0 ? Math.max(0, Math.min(s.remaining - dt / 3, along / length2 - dt)) : 0;
    }
    s.paintedAt = now;
    view.x = s.x - s.stepX * s.remaining;
    view.y = s.y - s.stepY * s.remaining;
    if (s.remaining * Math.hypot(s.stepX, s.stepY) > .5) return true;
    view.x = s.x; view.y = s.y;
    pan.start = null;
    return false;
  }
  function advanceInertia(view, velocity, elapsed) {
    // 累加整个时间段内的位移。遇到一次长帧，和分成若干小帧的终点一致。
    const decay = Math.pow(FRICTION, Math.min(64, Math.max(0, elapsed)) / FRAME_MS);
    const distance = FRICTION * (1 - decay) / (1 - FRICTION);
    view.x += velocity.vx * distance;
    view.y += velocity.vy * distance;
    velocity.vx *= decay;
    velocity.vy *= decay;
  }

  // 两指中心始终用于平移。只在指距变化足够大时启动缩放，阈值使用屏幕坐标，和画布倍率无关。
  function createPinchScale(first, second) {
    const span = (a, b) => Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    let base = span(first, second);
    let paired = false, waitingSince, prevA = first, prevB = second, lastStep = 0;
    let slop, gain = 0, drifting = false;
    // 越过阈值时只应用超出的距离，随后逐步跟上真实倍率。回捏时保留已达到的响应比例，
    // 不再穿过一段倍率不变的起步区。
    function zoom(delta) {
      const change = Math.abs(delta);
      if (change > slop) gain = Math.max(gain, Math.min(1, 1.5 * (change - slop) / change));
      return 1 + delta * gain / base;
    }
    return (a, b, now, ending = false) => {
      const d = span(a, b);
      // 缩放中两指可能分帧送达。中心始终跟手，倍率等另一指一帧。
      // 若一指固定，后续单边拉伸不再等待。抬手直接采用最后的实际指距。
      if (gain) {
        if (a !== first && b !== second) {
          first = a; second = b; waitingSince = undefined;
        } else if (!ending && (a !== first || b !== second)) {
          waitingSince ??= now;
          if (now - waitingSince < FRAME_MS * .45) return null;
        }
        return gain === 1 ? d / base : zoom(d - base);
      }
      // 预览刷新和起步补帧会再次读到已经判过的触点，不能因此进入单边捏合等待。
      if (a === first && b === second) return 1;
      slop = Math.max(16, Math.min(32, base * .08));
      const together = prevA === first && prevB === second;
      const delta = d - base, change = Math.abs(delta);
      // 加速时两指速度可能相差很大。若一指刚好追上另一指上一帧的位置，仍是错帧平移。
      const caughtUp = change > slop && (Math.abs(span(prevA, b) - base) <= slop || Math.abs(span(a, prevB) - base) <= slop);
      prevA = a; prevB = b;
      // 每次 pointermove 都产生一个新坐标对象。两指分帧上报时，先到的一指只带动中心，
      // 短暂等待另一指跟上；若另一指一直固定，仍允许单边捏合。
      if (a !== first && b !== second) {
        const ax = a.x - first.x, ay = a.y - first.y, bx = b.x - second.x, by = b.y - second.y;
        const travel = Math.hypot(ax + bx, ay + by) / 2;
        const step = d - span(first, second);
        first = a; second = b; paired = true; waitingSince = undefined;
        // 连续两组同步触点的指距同向变化，才能在移动中降低启动阈值。
        // 单次跳动、错帧追赶和随平移缓慢漂移的指距仍按纯平移处理。
        const drift = Math.abs(step) < travel * .25;
        const steady = together && !drift && Math.abs(step) < slop && ax * bx + ay * by > 0;
        const mixed = steady && step * lastStep > 0;
        lastStep = steady ? step : 0;
        // 两指沿指距方向相向或背向运动时无需等到平移防抖阈值。
        const opposed = !drifting && ax * bx + ay * by < 0 && Math.abs(step) > travel * 2;
        if (drift) drifting = true;
        if (mixed || opposed) slop = 6;
        else if (drift || (caughtUp && ax * bx + ay * by > 0)) {
          if (change <= slop) base = d;
          return 1;
        }
      } else if (change > slop) {
        if (ending && paired) return 1;
        waitingSince ??= now;
        if (!ending && now - waitingSince < FRAME_MS * .9) return null;
      }
      if (change <= slop) { waitingSince = undefined; return 1; }
      first = a; second = b; waitingSince = undefined;
      return zoom(delta);
    };
  }

  /**
   * @param {object} o
   * @param {HTMLElement} o.dry                干墨层画布
   * @param {() => HTMLElement[]} o.layers     随手势变换的 DOM 图层
   * @param {object} o.overview                canvas-overview.js
   * @param {object} o.view                    编辑器的视图对象 { x, y, z }（手势中由编辑器直接改）
   * @param {() => {width, height, dpr}} o.size
   * @param {(scale: number) => void} o.renderDry  按给定的像素倍数重画干墨层（不含 DOM 图层）
   * @param {() => void} [o.onRebase]          中途重画之后（编辑器借此加载新露出区域的内容）
   */
  function createGestureView(o) {
    let session = null, held = null, queued = 0;
    const view = o.view;
    function transformDry(transform) {
      o.dry.style.transform = transform;
      if (o.aboveNotes) o.aboveNotes.style.transform = transform;
    }

    function begin() {
      if (session) return false;
      const at = { x: view.x, y: view.y, z: view.z };
      session = { layers: o.layers(), dom: at, dry: held || { ...at, lite: false, at: 0 } };
      held = null;
      for (const el of [o.dry, ...session.layers]) { el.style.transformOrigin = '0 0'; el.style.willChange = 'transform'; }
      return true;
    }

    function frame() {
      if (!session) return;
      const { width, height } = o.size();
      if (session.layers.length) {
        const s = view.z / session.dom.z;
        const domTf = tf(view.x - session.dom.x * s, view.y - session.dom.y * s, s);
        for (const el of session.layers) el.style.transform = domTf;
      }
      const d = session.dry, ds = view.z / d.z, dx = view.x - d.x * ds, dy = view.y - d.y * ds;
      const preview = o.overview.paint(view, { dx, dy, ds, width, height, base: d });
      transformDry(tf(dx, dy, d.lite ? ds / LITE_RES : ds));
      const far = ds < 0.7 || ds > 1.6 || Math.abs(dx) > width * 0.3 || Math.abs(dy) > height * 0.3;
      // 刚开图时底图可能尚未完成。即使只拖动一点，也要用已加载的内容补齐露出的边缘。
      const exposed = dx > 0 || dy > 0 || dx + width * ds < width || dy + height * ds < height;
      if (!far && (preview || !exposed)) { cancelRebase(); return; }
      // 平移、惯性和缩放都先用现成预览，只有停顿后才补画。没有预览时保留定期重画。
      if (preview) {
        cancelRebase();
        // 缩小时原墨层精度足够，露出的区域用预览补齐。放大或平移停稳后才补画。
        if (ds < 1 || view.z <= NS.OVERVIEW_ZOOM) return;
        idle = setTimeout(queueRebase, REBASE_GAP);
      } else if (!d.lite || performance.now() - d.at >= REBASE_GAP) queueRebase();
    }

    let idle = 0;
    function cancelRebase() {
      if (idle) clearTimeout(idle);
      if (queued) cancelAnimationFrame(queued);
      idle = queued = 0;
    }
    function queueRebase() {
      idle = 0;
      if (!session || queued) return;
      const owner = session;
      queued = requestAnimationFrame(() => {
        queued = 0;
        if (session !== owner) return;
        rebase();
        o.onRebase?.();
      });
    }

    // 按当前视图重画干墨层，并把它的基准换成当前视图。画面和变换必须一起换，否则会错位一下。
    function rebase() {
      session.dry = { x: view.x, y: view.y, z: view.z, lite: true, at: performance.now() };
      o.renderDry(o.size().dpr * LITE_RES);
      transformDry(tf(0, 0, 1 / LITE_RES));
    }

    /**
     * 手势中内容变了（新区域加载好、图片解码好、笔画增删）要重画干墨层时调用：
     * 不能按当前视图直接画满分辨率，干墨层身上还带着相对旧基准的变换。
     */
    function repaint() {
      if (!session) return;
      cancelRebase();
      rebase();
    }

    function clearPreview() {
      held = null;
      transformDry('');
      o.dry.style.willChange = '';
      o.overview.hide();
    }
    function end(defer = false) {
      if (!session) return;
      const { layers, dry, dom } = session;
      if (defer && view.z !== dom.z && o.overview.ready) {
        // 最后一批触点可能在 rAF 前抬起，先将预览放到真正的终点。
        frame();
        held = dry;
      }
      session = null;
      cancelRebase();
      for (const el of layers) { el.style.transform = ''; el.style.willChange = ''; }
      if (!held) clearPreview();
    }

    return { begin, frame, end, repaint, clearPreview, get holding() { return !!held; }, get active() { return !!session; } };
  }

  /**
   * 指针上正在进行的操作（拖便利贴、拖图片、等长按……）的登记处。
   * 每个操作登记时给出放弃时要做的事（放回原处、停掉计时等）；双指缩放开始、编辑器关闭时 cancelAll 一次全部放弃，
   * 不用逐个模块去问。操作正常结束时 close，只注销、不执行放弃。
   */
  function createSessions() {
    const open = new Set();
    return {
      get active() { return open.size > 0; },
      open(kind, onCancel) {
        const s = {
          kind,
          close() { open.delete(s); },
          cancel() { if (open.delete(s)) onCancel?.(); },
        };
        open.add(s);
        return s;
      },
      has: kind => [...open].some(s => s.kind === kind),
      cancelAll() { for (const s of [...open]) s.cancel(); },
    };
  }

  // 入口沿用纸面的抬笔保护。已打开的面板可立即操作，但触点中途变宽也要拒绝。
  function guardCanvasControl(host, ctx, isPalm, inPanel = false) {
    const blocked = new Set();
    let blockClick = false;
    function sample(e) {
      if (e.type === 'pointermove' && e.pointerType !== 'touch') return;
      const id = e.pointerId;
      if (e.type === 'pointerdown') blocked.delete(id);
      // 抬起时接触面常已缩回 1px，合成的 click 在 WebKit 中也可能没有 pointerId。
      blockClick = blocked.has(id) || !!ctx.active || !!isPalm?.(e, inPanel);
      if (e.type === 'pointerup' || e.type === 'pointercancel') blocked.delete(id);
      else if (blockClick) {
        blocked.add(id);
        if (e.type === 'pointerdown') e.preventDefault();
      }
    }
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
      host.addEventListener(type, sample);
    }
    host.addEventListener('click', e => {
      if (ctx.active || (blockClick && e.detail)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      blockClick = false;
    }, true);
  }
  NS.guardCanvasControl = guardCanvasControl;

  // 只移动预览副本，避免手势取消前的临时坐标被其他布局写入带走。
  function createAnchorDrag({ sessions, draw, save }) {
    let drag = null;
    function start(anchor, id, p, zoom) {
      drag?.session.cancel();
      drag = { anchor, id, p, zoom, preview: null, session: sessions.open('anchor', () => {
        const moved = drag.preview;
        drag = null;
        if (moved) draw();
      }) };
    }
    function move(p) {
      const { anchor, zoom } = drag;
      const dx = p.x - drag.p.x, dy = p.y - drag.p.y;
      if (!drag.preview && Math.hypot(dx, dy) < 3) return;
      drag.preview = { ...anchor, wx: anchor.wx + dx / zoom, wy: anchor.wy + dy / zoom };
      draw();
    }
    function finish(p) {
      if (!p) { drag.session.cancel(); return; }
      move(p);
      const { anchor, preview, session } = drag;
      session.close();
      drag = null;
      if (!preview || (preview.wx === anchor.wx && preview.wy === anchor.wy)) return;
      anchor.wx = preview.wx;
      anchor.wy = preview.wy;
      save();
    }
    return {
      start, move, finish, owns: id => !!drag && drag.id === id,
      cancel: () => drag?.session.cancel(),
      display: list => drag?.preview ? list.map(a => a === drag.anchor ? drag.preview : a) : list,
    };
  }

  NS.trackPan = trackPan;
  NS.movePan = movePan;
  NS.advancePanStart = advancePanStart;
  NS.advanceInertia = advanceInertia;
  NS.createPinchScale = createPinchScale;
  NS.createAnchorDrag = createAnchorDrag;
  NS.createGestureView = createGestureView;
  NS.createSessions = createSessions;
})(typeof window !== 'undefined' ? window : globalThis);
