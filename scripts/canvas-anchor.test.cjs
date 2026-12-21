const test = require('node:test');
const assert = require('node:assert/strict');
require('../web/canvas/canvas-viewport.js');
const C = globalThis.MemoKeepCanvas;

function setup() {
  const sessions = C.createSessions();
  const a = { id: 'a', name: '位置1', wx: 360, wy: 440, z: 1.2 };
  const saved = [];
  const drag = C.createAnchorDrag({ sessions, draw() {}, save: () => saved.push({ ...a }) });
  drag.start(a, 7, { x: 424, y: 488 }, 1.66);
  return { drag, a, saved, sessions };
}

test('从标签按下立即拖动，按视口缩放折算位移，抬起仅保存一次', () => {
  const { a, drag, saved, sessions } = setup();
  assert.ok(drag.owns(7));
  assert.ok(!drag.owns(8));
  drag.move({ x: 507, y: 405 });
  assert.deepEqual(drag.display([a]), [{ ...a, wx: 410, wy: 390 }]);
  assert.equal(a.wx, 360);
  assert.equal(saved.length, 0);
  drag.finish({ x: 590, y: 405 });
  assert.deepEqual(saved, [{ id: 'a', name: '位置1', wx: 460, wy: 390, z: 1.2 }]);
  assert.equal(a.wx, 460);
  assert.ok(!drag.owns(7));
  assert.ok(!sessions.has('anchor'));
});

test('轻点、手指轻微抖动和拖回起点都不写布局', () => {
  const { a, drag, saved } = setup();
  drag.move({ x: 425, y: 490 });
  assert.equal(drag.display([a])[0], a);
  drag.finish({ x: 426, y: 489 });
  drag.start(a, 8, { x: 100, y: 110 }, 1);
  drag.move({ x: 260, y: 30 });
  drag.finish({ x: 100, y: 110 });
  assert.deepEqual(saved, []);
});

test('指针取消、双指接管和切换只读时放弃定位点预览', () => {
  for (const cancel of [x => x.drag.finish(null), x => x.sessions.cancelAll(), x => x.drag.cancel()]) {
    const x = setup();
    x.drag.move({ x: 507, y: 405 });
    cancel(x);
    assert.equal(x.drag.display([x.a])[0], x.a);
    assert.equal(x.a.wx, 360);
    assert.equal(x.a.wy, 440);
    assert.equal(x.saved.length, 0);
    assert.ok(!x.drag.owns(7));
  }
});

test('首次绘制前、刚跳转后和定位点重叠时，按当前视口命中最上层图标', () => {
  require('../web/canvas/canvas-renderer.js');
  const view = { x: 0, y: 0, z: 1 };
  const anchors = ['a', 'b'].map(id => ({ id, wx: 300, wy: 400 }));
  const renderer = C.createCanvasRenderer({ view }, { pages: {}, anchors, anchorStyle: 'target' });
  assert.equal(renderer.hitAnchor({ x: 300, y: 400 }).id, 'b');
  Object.assign(view, { x: -100, y: 100, z: 2 });
  assert.equal(renderer.hitAnchor({ x: 300, y: 400 }), null);
  assert.equal(renderer.hitAnchor({ x: 516, y: 900 }).id, 'b');
});
