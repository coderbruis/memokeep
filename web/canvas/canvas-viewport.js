/**
 * 手势中的画面：单指拖动、双指缩放、松手后的惯性滑动共用同一个手势会话。
 *
 * - 开始（begin）后，干墨层和 DOM 图层（便利贴、图片操作层）只做 CSS 整体变换，不重画；
 *   底下的整板缩略图补上露出来的区域。
 * - 变换比例变化较大或拖出较远时，在下一帧按当前位置以半分辨率重画一次干墨层（中途重画），
 *   干墨层换成新的基准；DOM 图层始终相对手势开始时的位置变换。
 * - 结束（end）时去掉所有变换；干墨层还是半分辨率画面时先同步画清晰，避免闪一下。
 *
 * 拖动接着双指、双指接着惯性都在同一个会话里，不需要交接基准。
 */
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const REBASE_GAP = 180, LITE_RES = 0.5;
  const tf = (x, y, s) => `translate3d(${x}px, ${y}px, 0) scale(${s})`;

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
      session = { dom: at, dry: { ...at, lite: false, at: 0 } };
      for (const el of [o.dry, ...o.layers()]) { el.style.transformOrigin = '0 0'; el.style.willChange = 'transform'; }
      return true;
    }

    function frame() {
      if (!session) return;
      const { width, height, dpr } = o.size();
      o.overview.paint(view, dpr);
      const s = view.z / session.dom.z;
      const domTf = tf(view.x - session.dom.x * s, view.y - session.dom.y * s, s);
      for (const el of o.layers()) el.style.transform = domTf;
      const d = session.dry, ds = view.z / d.z, dx = view.x - d.x * ds, dy = view.y - d.y * ds;
      o.dry.style.transform = tf(dx, dy, d.lite ? ds / LITE_RES : ds);
      const far = ds < 0.7 || ds > 1.6 || Math.abs(dx) > width * 0.3 || Math.abs(dy) > height * 0.3;
      if (!far || queued || performance.now() - d.at < REBASE_GAP) return;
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
      if (session) rebase();
    }

    /** 结束手势：去掉变换。返回 true 表示干墨层已按当前视图画好（调用方可以跳过一次重画）。 */
    function end() {
      if (!session) return false;
      const lite = session.dry.lite;
      session = null;
      cancelAnimationFrame(queued); queued = 0;
      if (lite) o.renderDry(o.size().dpr);
      for (const el of [o.dry, ...o.layers()]) { el.style.transform = ''; el.style.willChange = ''; }
      o.overview.hide();
      return lite;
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

  NS.createGestureView = createGestureView;
  NS.createSessions = createSessions;
})(typeof window !== 'undefined' ? window : globalThis);
