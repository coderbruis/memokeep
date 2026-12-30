const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

for (const viewport of [{ width: 390, height: 844 }, { width: 1076, height: 806 }]) {
  canvasBrowserTest(viewport.width + 'px 直尺松手和重开后手柄可触达，角度菜单避让顶栏并与图层互斥', async () => {
    const C = window.MemoKeepCanvas, root = document.querySelector('#board'), store = C.createMemoryCanvasStore();
    const get = selector => root.querySelector(selector);
    await store.createCanvas('ruler-layout', '尺规作图');
    const board = C.createCanvasBoard(root, { store });
    try {
      await board.openById('ruler-layout');
      const toggle = get('[data-act=ruler]'), angle = get('[data-ruler-action=angle]');
      const menu = get('.mkc-ruler-menu'), body = get('.mkc-ruler-body');
      const center = el => {
        const r = el.getBoundingClientRect();
        return [r.x + r.width / 2, r.y + r.height / 2];
      };
      function reachable(el) {
        const hit = document.elementFromPoint(...center(el));
        if (!el.contains(hit)) throw Error(el.outerHTML.slice(0, 70) + ' 被遮挡 ' + hit?.outerHTML.slice(0, 70));
      }
      function drag(x, y) {
        const [cx, cy] = center(body);
        for (const [type, clientX, clientY] of [['down', cx - 72, cy], ['move', x - 72, y], ['up', x - 72, y]]) {
          body.dispatchEvent(new PointerEvent('pointer' + type, { pointerId: 7, pointerType: 'touch', width: 16, height: 16,
            bubbles: true, cancelable: true, clientX, clientY, buttons: type === 'up' ? 0 : 1 }));
        }
      }
      toggle.click();
      drag(...center(get('.mkc-toolbar')));
      reachable(angle);
      toggle.click();
      toggle.click();
      reachable(angle);
      drag(innerWidth / 2 + (innerWidth > 900 ? 250 : 0), 230);
      angle.click();
      reachable(menu.querySelector('input'));
      reachable(menu.querySelector('[type=submit]'));
      const layers = get('[data-act=layers]');
      layers.click();
      if (!menu.hidden || layers.getAttribute('aria-expanded') !== 'true') throw Error('打开图层时未收起角度菜单');
    } finally { await board.close(); }
  }, viewport);
}
