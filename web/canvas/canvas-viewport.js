/**
 * 手势中的画面：单指拖动、双指缩放、松手后的惯性滑动共用同一个手势会话。
 *
 * - 开始（begin）后，干墨层和 DOM 图层（便利贴、图片操作层）只做 CSS 整体变换，不重画；
 *   底下的整板缩略图补上露出来的区域。
 * - 变换比例变化较大或拖出较远时，以半分辨率重画干墨层。预览可用时连续移动期间先沿用当前画面，停顿时再重画，
 *   干墨层换成新的基准；DOM 图层始终相对手势开始时的位置变换。
 * - 结束（end）时去掉所有变换，由编辑器在同一帧恢复完整画面。
 *
 * 拖动接着双指、双指接着惯性都在同一个会话里，不需要交接基准。
 */
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const REBASE_GAP = 180, GESTURE_IDLE = 50, LITE_RES = 0.5;
  const tf = (x, y, s) => `translate3d(${x}px, ${y}px, 0) scale(${s})`;

  // 两指中心始终用于平移。只在指距变化足够大时启动缩放，阈值使用屏幕坐标，和画布倍率无关。
  function createPinchScale(first, second) {
    const span = (a, b) => Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    let base = span(first, second);
    let paired = false, waitingSince, zooming = false, fullScale = false;
    return (a, b, now, ending = false) => {
      const d = span(a, b);
      if (fullScale) return d / base;
      const slop = Math.max(16, Math.min(32, base * .08));
      const delta = d - base, change = Math.abs(delta);
      // 每次 pointermove 都产生一个新坐标对象。两指分帧上报时，先到的一指只带动中心，
      // 短暂等待另一指跟上；若另一指一直固定，仍允许单边捏合。
      if (!zooming && a !== first && b !== second) {
        const ax = a.x - first.x, ay = a.y - first.y, bx = b.x - second.x, by = b.y - second.y;
        const travel = Math.hypot(ax + bx, ay + by) / 2;
        first = a; second = b; paired = true; waitingSince = undefined;
        // 两指同向且速度相近时优先平移。跟随缓慢漂移，但不把快拖时错开一帧的距离当成新基准。
        if (Math.hypot(ax - bx, ay - by) < travel * .8) {
          if (change <= slop) base = d;
          return 1;
        }
      } else if (!zooming && change > slop) {
        if (ending && paired) return 1;
        waitingSince ??= now;
        if (!ending && now - waitingSince < 32) return null;
      }
      if (change <= slop) { waitingSince = undefined; return 1; }
      // 越过阈值的第一帧只应用超出的部分，明显捏合后恢复真实指距比例，回捏也连续。
      zooming = true;
      const amount = (change - slop) * 1.5;
      if (amount >= change) fullScale = true;
      return 1 + Math.sign(delta) * Math.min(amount, change) / base;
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
    let session = null, queued = 0;
    const view = o.view;

    function begin() {
      if (session) return false;
      const at = { x: view.x, y: view.y, z: view.z };
      session = { layers: o.layers(), dom: at, dry: { ...at, lite: false, at: 0 } };
      for (const el of [o.dry, ...session.layers]) { el.style.transformOrigin = '0 0'; el.style.willChange = 'transform'; }
      return true;
    }

    function frame() {
      if (!session) return;
      const { width, height } = o.size();
      const s = view.z / session.dom.z;
      const domTf = tf(view.x - session.dom.x * s, view.y - session.dom.y * s, s);
      for (const el of session.layers) el.style.transform = domTf;
      const d = session.dry, ds = view.z / d.z, dx = view.x - d.x * ds, dy = view.y - d.y * ds;
      const preview = o.overview.paint(view, { dx, dy, ds, width, height });
      o.dry.style.transform = tf(dx, dy, d.lite ? ds / LITE_RES : ds);
      const far = ds < 0.7 || ds > 1.6 || Math.abs(dx) > width * 0.3 || Math.abs(dy) > height * 0.3;
      if (!far) { cancelRebase(); return; }
      // 平移、惯性和缩放都先用现成预览，只有停顿后才补画。没有预览时保留定期重画。
      if (preview) {
        cancelRebase();
        idle = setTimeout(queueRebase, GESTURE_IDLE);
      } else if (performance.now() - d.at >= REBASE_GAP) queueRebase();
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
      o.dry.style.transform = tf(0, 0, 1 / LITE_RES);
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

    /** 结束手势后由调用方同步重画完整画面，销毁编辑器时无需再画。 */
    function end() {
      if (!session) return;
      const { layers } = session;
      session = null;
      cancelRebase();
      for (const el of [o.dry, ...layers]) { el.style.transform = ''; el.style.willChange = ''; }
      o.overview.hide();
    }

    return { begin, frame, end, repaint, get active() { return !!session; } };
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

  NS.createPinchScale = createPinchScale;
  NS.createAnchorDrag = createAnchorDrag;
  NS.createGestureView = createGestureView;
  NS.createSessions = createSessions;
})(typeof window !== 'undefined' ? window : globalThis);
