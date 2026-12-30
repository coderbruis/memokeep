const test = require('node:test');
const assert = require('node:assert/strict');
require('../web/canvas/canvas-ruler-model.js');
const { normalize, snap, rotate, pair, guide, scale } = globalThis.MemoKeepCanvas.rulerModel;
const ruler = Object.freeze({ x: 100, y: 80, angle: 0, width: 160, height: 40 });
const point = (x, y) => ({ x, y });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, actual + ' ≠ ' + expected);

test('直尺角度跨越半圈，常用角只在拖动容差内吸附', () => {
  assert.deepEqual([540, -540, 359, -370, -720].map(normalize), [180, -180, -1, -10, 0]);
  assert.deepEqual([43.5, -61.5, 91.6, 178.9, 358.8, 22.24].map(snap), [45, -60, 91.6, 180, 0, 22.2]);
  assert.deepEqual(rotate(ruler, point(180, 80), point(100, 145)), { ...ruler, angle: 90 });
  assert.equal(rotate({ ...ruler, angle: 170 }, point(100, 20), point(160, 80)).angle, -100);
  assert.deepEqual(rotate(ruler, point(180, 80), ruler), ruler);
});

test('双指转动绕指间中点，平移、改变指距和触点重合均保持尺长和精确角度', () => {
  const a = point(100, 80), b = point(180, 80);
  const next = pair(ruler, a, b, point(200, 100), point(202, 220));
  assert.equal(next.angle, 90);
  near(next.x, 201);
  near(next.y, 120);
  assert.equal(next.width, ruler.width);
  assert.equal(next.height, ruler.height);
  const exact = { ...ruler, angle: 44.75 };
  assert.deepEqual(pair(exact, a, b, point(100, 60), point(220, 60)), { ...exact, x: 120, y: 60 });
  assert.deepEqual(pair(exact, a, b, a, a), { ...exact, x: 60 });
  assert.deepEqual(pair(exact, a, a, b, a), { ...exact, x: 140 });
});

test('尺边只吸附靠近长边的起笔，有限端点以外及尺身中间不吸附', () => {
  assert.equal(guide(ruler, point(105, 80), 10), null);
  assert.equal(guide(ruler, point(130, 50), 9), null);
  assert.equal(guide(ruler, point(187, 53), 8), null);
  assert.equal(guide(ruler, point(10, 100), 9), null);
  const upper = guide(ruler, point(183, 56), 5);
  assert.deepEqual(upper(point(190, 135)), point(190, 60));
  assert.deepEqual(upper(point(-200, 100)), point(-200, 60));
  assert.deepEqual(guide(ruler, point(120, 107), 7)(point(90, 53)), point(90, 100));
});

test('直尺旋转后对每个采样点做正交投影，起笔之后移动尺子不改变已锁定的边', () => {
  for (const angle of [90, -90, 30, -135, 180, 17.7]) {
    const pose = { ...ruler, angle }, rad = angle * Math.PI / 180;
    const offset = (along, across) => point(
      ruler.x + along * Math.cos(rad) - across * Math.sin(rad),
      ruler.y + along * Math.sin(rad) + across * Math.cos(rad));
    const project = guide(pose, offset(-50, 25), 5);
    pose.angle = 0;
    pose.x += 50;
    for (const t of [-300, -80, 5, 120]) {
      const actual = project(offset(t, -25)), expected = offset(t, 20);
      near(actual.x, expected.x);
      near(actual.y, expected.y);
    }
  }
});

test('直尺厘米和英寸刻度随画布缩放，最小和最大倍率都保留可读的分格', () => {
  assert.deepEqual(scale(1, 'cm'), { step: 96 / 2.54, major: 1, sub: 10 });
  assert.deepEqual(scale(1, 'in'), { step: 96, major: 1, sub: 16 });
  for (const zoom of [.2, .25, .5, .67, 1, 1.25, 2, 3, 4, 5, 6]) {
    const cm = scale(zoom, 'cm'), inch = scale(zoom, 'in');
    near(cm.step / cm.major * 2.54, 96 * zoom);
    near(inch.step / inch.major, 96 * zoom);
    for (const s of [cm, inch]) assert.ok(s.step / s.sub >= 3 && s.step <= 150);
  }
});
