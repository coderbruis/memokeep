const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('点星标、切卡片、拖笔参数和手写脑图时只刷新变化的内容', async () => {
  const C = window.MemoKeepCanvas, store = C.createMemoryCanvasStore(), ink = C.canvasInk();
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  const frame = () => new Promise(requestAnimationFrame);
  const get = selector => document.querySelector(selector);
  const click = selector => get(selector).click();
  let previews = 0, renders = 0;
  const preview = ink.preview.bind(ink), mount = C.mountMindMapView;
  ink.preview = (...args) => { previews++; return preview(...args); };
  C.mountMindMapView = (...args) => {
    const view = mount(...args), render = view.render;
    view.render = state => { renders++; return render(state); };
    return view;
  };
  await store.createCanvas('test', '课堂笔记');
  const pages = Array.from({ length: 400 }, (_, i) => [i % 20, Math.floor(i / 20)]);
  await store.setLayout('test', { pages, anchors: [] });
  const cards = [{ id: 'a', question: '例题', canvasSource: { canvasId: 'test',
    bounds: { minX: 300, minY: 200, maxX: 450, maxY: 300 } } }];
  const board = C.createCanvasBoard(get('#board'), { store, cards: { list: () => cards, topics: () => [] } });
  check(await board.openById('test'), '打开画布失败');
  await frame();

  // 星标不替换地图、列表或聚焦的按钮，收藏列表移除最后一项后仍可键盘导航。
  click('[data-act=outline]');
  const star = get('[data-outline-star="0,0"]'), tile = get('[data-outline-tile="0,0"]');
  const body = get('.mkc-outline-body'), other = get('[data-outline-page="19,19"]');
  body.scrollTop = 100;
  star.focus({ preventScroll: true });
  star.click();
  check(document.activeElement === star && body.scrollTop === 100, '收藏导致焦点或滚动位置丢失');
  check(other.isConnected && tile.isConnected && tile.querySelector('.mkc-outline-pin'), '收藏重建了其他页或未标记地图');
  check(star.getAttribute('aria-pressed') === 'true' && star.title === '取消收藏', '收藏状态错误');
  star.click();
  check(!tile.querySelector('.mkc-outline-pin') && star.getAttribute('aria-pressed') === 'false', '取消收藏状态错误');
  star.click();
  click('[data-outline-star="1,0"]');
  const fav = get('[data-outline-tab=fav]');
  fav.click();
  const first = get('[data-outline-star="0,0"]'), second = get('[data-outline-star="1,0"]');
  first.focus();
  first.click();
  check(document.activeElement === second && !first.isConnected, '取消收藏没有保留相邻行');
  second.click();
  check(document.activeElement === fav && get('.mkc-outline-empty'), '空收藏页状态错误');
  click('[data-act=outline]');

  const countFrames = async selector => {
    const added = [];
    const changes = new MutationObserver(records => {
      for (const record of records) added.push(...record.addedNodes);
    });
    changes.observe(get('.mkc-card-marks'), { childList: true });
    click(selector);
    await frame();
    changes.disconnect();
    return added.filter(n => n.classList.contains('mkc-card-frame')).length;
  };
  check(await countFrames('[data-act=cards]') === 1, '打开列表重建了多轮卡框');
  check(await countFrames('.mkc-card-question') === 1 && get('.mkc-card-frame.on'), '定位卡片要只在新视口建框');
  click('[data-card-action=close]');

  click('.mkc-pen.on');
  await frame();
  const preset = get('[data-preset="0"] canvas'), swatch = get('[data-pop-color]'), slider = get('[data-s=sizePos]');
  const setSize = pos => { slider.value = pos; slider.dispatchEvent(new Event('input', { bubbles: true })); };
  previews = 0;
  for (const pos of [.21, .44, .68]) setSize(pos);
  await frame();
  check(previews === 1 && preset.isConnected && swatch.isConnected, '调粗细时重绘了预设或重建了颜色');
  click('[data-act=preset-add]');
  click('[data-act=preset-save]');
  await frame();
  previews = 0;
  setSize(.26);
  await frame();
  check(previews === 2, '修改自定义预设应只预览主笔迹与该预设');
  check(get('.mkc-preset-meta .is-custom').nextElementSibling.textContent === get('[data-v=size]').textContent + 'pt', '自定义参数未更新');
  const customSize = get('[data-v=size]').textContent;
  click('[data-preset="0"]');
  get('.mkc-preset-meta .is-custom').closest('[data-preset]').click();
  check(get('[data-v=size]').textContent === customSize, '重新应用自定义预设丢失修改');
  click('.mkc-pen.on');

  click('[data-tool=mindmap]');
  click('[data-mm=root]');
  await frame();
  await board.flush();
  const wet = get('.mkc-wet');
  const drag = async el => {
    const box = el.getBoundingClientRect();
    const send = (target, type, dx) => target.dispatchEvent(new PointerEvent('pointer' + type, {
      pointerType: 'mouse', pointerId: 1, clientX: box.x + box.width / 2 + dx, clientY: box.y + box.height / 2,
      bubbles: true, cancelable: true, pressure: .5, buttons: type === 'up' ? 0 : 1,
    }));
    send(el, 'down', 0);
    send(wet, 'move', 60);
    await frame();
    renders = 0;
    send(wet, 'up', 80);
    await frame();
    await frame();
    check(renders === 1, '松手重复渲染脑图 ' + renders);
  };
  await drag(get('.mkc-mm-node.selected'));
  await drag(get('.mkc-mm-node.selected [data-mm=add]'));
  check(!get('.mkc-mm-guide').hidden && get('[data-mm=finish]').offsetWidth, '松手后应直接手写');
  await board.close();
});
