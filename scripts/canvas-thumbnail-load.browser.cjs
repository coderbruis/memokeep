const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('导出和缩略图复用同一图片资源，保留各自的变换和 SVG 内嵌数据', async () => {
  const C = window.MemoKeepCanvas, source = document.createElement('canvas');
  const check = (ok, message) => { if (!ok) throw Error(message); };
  source.width = source.height = 4;
  source.getContext('2d').fillRect(0, 0, 4, 4);
  const url = source.toDataURL(), asset = 'a'.repeat(64);
  let reads = 0, loads = 0;
  const load = C.loadImage;
  C.loadImage = (...args) => { loads++; return load(...args); };
  const store = {
    queryViewport: async () => [0, 90].map((rot, i) => ({
      elementId: 'pic' + i, kind: 'image', z: String(i),
      bounds: { minX: i * 10, minY: 0, maxX: i * 10 + 4, maxY: 4 },
      payload: new TextEncoder().encode(JSON.stringify({ asset, nw: 4, nh: 4, rot })),
    })),
    async getAsset() { reads++; return { mime: 'image/png', data: url.split(',')[1] }; },
    async saveExport({ bytes }) { return bytes; },
  };
  const save = async format => (await C.exportCanvas(store, {}, { canvasId: 'c', format })).path;
  const embedded = svg => svg.split(url).length === 3 && svg.includes('rotate(90)');
  check(embedded(new TextDecoder().decode(await save('svg'))), 'SVG 中的图片或旋转丢失');
  check(reads === 1 && loads === 0, '导出 SVG 重读或解码了图片');
  reads = 0;
  const data = await C.collectStrokes(store, {}, 'c');
  const thumb = C.drawThumbnail(document.createElement('canvas'), data);
  check(thumb.width && data.images[0].img === data.images[1].img && reads === 1 && loads === 1, '缩略图未复用资源');
  check(embedded(C.toSvg(data)), '通用收集结果未保留 SVG 内嵌数据');
  check((await save('png')).length && (await save('svg')).length && reads === 1, '导出未复用已解码资源');
  const other = { asset: 'b'.repeat(64) };
  const [href, image] = await Promise.all([C.imageDataUrl(other, store.getAsset), C.loadImage(other, store.getAsset)]);
  check(href === url && image.src === url && reads === 2, '并发解码与内嵌读取了两次');
  const missing = { asset: 'c'.repeat(64) };
  check(!await C.loadImage(missing, async () => null), '缺图必须返回空结果');
  check((await C.loadImage(missing, store.getAsset))?.src === url, '资源恢复后仍无法重新加载');
});

canvasBrowserTest('画布列表按可见范围加载，切换页面或图层后旧任务不能重画', async () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  root.id = 'canvasView';
  root.style.height = '560px';
  root.classList.add('hidden');
  const list = Array.from({ length: 48 }, (_, i) => ({
    canvasId: String(i), title: '画布' + i, writable: true, updatedAt: 100 - i,
  }));
  const reads = [], draws = [];
  let pending;
  C.collectStrokes = async (_, __, id) => { reads.push(id); if (pending) await pending; return { id, bounds: true }; };
  C.drawThumbnail = (image, data) => { draws.push(data.id); return image; };
  const page = C.createCanvasPage(root, { store: { listCanvases: async () => structuredClone(list) } });
  const home = root.querySelector('.mk-canvas-home');
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const frame = () => new Promise(requestAnimationFrame);
  const until = async condition => {
    const start = performance.now();
    while (!condition()) {
      if (performance.now() - start > 2000) throw Error('等待缩略图超时 ' + reads + ' / ' + draws);
      await frame();
    }
  };
  await page.refresh();
  await frame();
  check(!reads.length, '预读侧栏时加载了缩略图');
  root.classList.remove('hidden');
  await page.show();
  await until(() => draws.includes('0'));
  await frame();
  check(reads.length < list.length && !reads.includes('47'), '首屏读取了整份列表');
  home.scrollTop = home.scrollHeight;
  await until(() => draws.includes('47'));
  list[0].layout = { layers: [{ id: 'answer', visible: false }] };
  await page.refresh();
  await frame();
  check(!root.querySelector('[data-id="0"] canvas'), '屏外卡片仍保留已隐藏图层');
  reads.length = draws.length = 0;
  let release;
  pending = new Promise(resolve => { release = resolve; });
  home.scrollTop = 0;
  await until(() => reads.includes('0'));
  await page.hide();
  pending = null;
  release();
  await frame();
  check(!draws.length, '页面隐藏后仍应用过期结果');
  await page.show();
  await until(() => draws.includes('0'));
  check(draws.filter(id => id === '0').length === 1, '回到列表时重复绘制');
  await page.hide();
});
