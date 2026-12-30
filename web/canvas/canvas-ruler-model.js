// 直尺使用视口 CSS 像素，角度沿屏幕顺时针增加。缩放只影响刻度与纸面的换算。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const RAD = Math.PI / 180;

  function normalize(angle) {
    const a = angle % 360;
    return a > 180 ? a - 360 : a < -180 ? a + 360 : a || 0;
  }
  function snap(angle) {
    const a = normalize(angle), nearest = Math.round(a / 15) * 15;
    return (Math.abs(a - nearest) <= 1.5 ? nearest : Math.round(a * 10) / 10) || 0;
  }
  function turn(angle, ux, uy, vx, vy) {
    // 指尖重合或旋转柄经过尺心时没有可靠方向。纯平移也要保留手动输入的精确角度。
    if (Math.hypot(ux, uy) < 1 || Math.hypot(vx, vy) < 1) return angle;
    const delta = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return Math.abs(delta) < 1e-10 ? angle : snap(angle + delta / RAD);
  }
  function rotate(pose, from, to) {
    const { x, y } = pose;
    return { ...pose, angle: turn(pose.angle, from.x - x, from.y - y, to.x - x, to.y - y) };
  }
  function pair(pose, a, b, c, d) {
    // 双指中点跟手，尺心绕它转过实际吸附的角度。改变指距不改变尺长。
    const angle = turn(pose.angle, b.x - a.x, b.y - a.y, d.x - c.x, d.y - c.y);
    const delta = (angle - pose.angle) * RAD, cos = Math.cos(delta), sin = Math.sin(delta);
    const x = pose.x - (a.x + b.x) / 2, y = pose.y - (a.y + b.y) / 2;
    return { ...pose, angle,
      x: (c.x + d.x) / 2 + x * cos - y * sin,
      y: (c.y + d.y) / 2 + x * sin + y * cos };
  }

  function guide({ x, y, angle, width, height }, point, slop = 8) {
    const cos = Math.cos(angle * RAD), sin = Math.sin(angle * RAD);
    const along = p => (p.x - x) * cos + (p.y - y) * sin;
    const across = (point.y - y) * cos - (point.x - x) * sin;
    const edge = (across < 0 ? -1 : 1) * height / 2;
    // 起笔命中有限线段才吸附；整笔固定同一条边，允许越过尺端继续画。
    const pastEnd = Math.max(0, Math.abs(along(point)) - width / 2);
    if (Math.hypot(pastEnd, across - edge) > slop + 1e-8) return null;
    const ox = x - edge * sin, oy = y + edge * cos;
    return p => {
      const distance = along(p);
      return { x: ox + distance * cos, y: oy + distance * sin };
    };
  }

  function scale(zoom, unit) {
    // 纸面采用 96 画布单位/英寸，和设备像素密度无关。细刻度至少间隔 3 个屏幕像素。
    const inch = unit === 'in', sub = inch ? 16 : 10;
    const pixels = 96 * zoom / (inch ? 1 : 2.54);
    const steps = inch ? [.25, .5, 1, 2, 4] : [.2, .5, 1, 2, 5];
    const major = steps.find(n => n * pixels > 3 * sub) || steps.at(-1);
    return { step: pixels * major, major, sub };
  }

  NS.rulerModel = { normalize, snap, rotate, pair, guide, scale };
})(typeof window !== 'undefined' ? window : globalThis);
