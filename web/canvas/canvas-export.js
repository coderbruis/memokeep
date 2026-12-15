// 画布导出与缩略图（普通脚本，挂在 window.MemoKeepCanvas）。
// 读出整张画布的笔画，经笔迹 Worker 算出轮廓，再画成 PNG、写成 SVG，或画成列表里的缩略图。
// 观感与编辑器一致：同一套颜色、透明度、纸面颗粒（PNG）和荧光笔的正片叠底。
// SVG 是矢量轮廓，没有纸面颗粒，铅笔和蜡笔只按透明度近似。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});

  const PAPER = '#FFFDF8';
  const EVERYTHING = { minX: -1e15, minY: -1e15, maxX: 1e15, maxY: 1e15 };
  const BATCH = 400;

  /** 整张画布的笔画（从下到上）和内容范围；没有笔画时 bounds 为 null。 */
  async function collectStrokes(store, ink, canvasId) {
    const elements = (await store.queryViewport(canvasId, EVERYTHING)).filter(e => e.kind === 'stroke').sort(NS.byLayer);
    const strokes = [];
    for (let i = 0; i < elements.length; i += BATCH) {
      const rendered = await ink.render(elements.slice(i, i + BATCH).map(e => e.payload));
      for (const r of rendered) if (r && r.polygon && r.polygon.length >= 6) strokes.push(r);
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const { polygon } of strokes) {
      for (let i = 0; i + 1 < polygon.length; i += 2) {
        const x = polygon[i], y = polygon[i + 1];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
    return { strokes, bounds: strokes.length ? { minX, minY, maxX, maxY } : null };
  }

  /** 内容范围加留白，取整数像素。 */
  function frame(bounds, margin) {
    const x = Math.floor(bounds.minX - margin), y = Math.floor(bounds.minY - margin);
    return { x, y, w: Math.max(1, Math.ceil(bounds.maxX + margin) - x), h: Math.max(1, Math.ceil(bounds.maxY + margin) - y) };
  }

  const num = v => String(Math.round(v * 100) / 100);
  const hex = color => `#${((color >>> 8) & 0xffffff).toString(16).padStart(6, '0')}`;

  /** SVG 文本。坐标平移到 (0, 0) 起，单位与画布相同。 */
  function toSvg(data, { margin = 32, background = PAPER } = {}) {
    if (!data.bounds) throw new Error('画布还是空的');
    const f = frame(data.bounds, margin);
    const paths = data.strokes.map(({ tool, color, polygon }) => {
      const look = NS.APPEARANCE[tool] || {};
      // 颗粒在矢量图里画不出来，按颗粒强度再淡一点近似。
      const opacity = ((color & 255) / 255) * (look.alpha ?? 1) * (look.grain ? 1 - 0.2 * look.grain : 1);
      let d = `M${num(polygon[0] - f.x)} ${num(polygon[1] - f.y)}`;
      for (let i = 2; i + 1 < polygon.length; i += 2) d += `L${num(polygon[i] - f.x)} ${num(polygon[i + 1] - f.y)}`;
      const blend = look.blend ? ` style="mix-blend-mode:${look.blend}"` : '';
      return `<path d="${d}Z" fill="${hex(color)}"${opacity < 0.999 ? ` fill-opacity="${opacity.toFixed(3)}"` : ''}${blend}/>`;
    });
    const back = background ? `<rect width="100%" height="100%" fill="${background}"/>` : '';
    return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${f.w}" height="${f.h}" viewBox="0 0 ${f.w} ${f.h}">${back}<g>${paths.join('')}</g></svg>\n`;
  }

  /** 把笔画画到一个 canvas 上：画布坐标 (f.x, f.y) 对到左上角，再按 scale 缩放。 */
  function paint(canvas, data, f, scale, background) {
    const ctx = canvas.getContext('2d');
    if (background) { ctx.fillStyle = background; ctx.fillRect(0, 0, canvas.width, canvas.height); }
    ctx.setTransform(scale, 0, 0, scale, -f.x * scale, -f.y * scale);
    for (const { tool, color, polygon } of data.strokes) NS.paintStroke(ctx, NS.polygonPath(polygon), tool, color);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  /**
   * PNG 图片。默认 2 倍清晰度；画布太大时缩小到单边不超过 maxSide、总像素不超过 maxPixels，
   * 返回实际倍数，页面可据此提示「已缩小」。
   */
  async function toPng(data, { margin = 32, background = PAPER, scale = 2, maxSide = 8192, maxPixels = 40e6 } = {}) {
    if (!data.bounds) throw new Error('画布还是空的');
    const f = frame(data.bounds, margin);
    const s = Math.min(scale, maxSide / f.w, maxSide / f.h, Math.sqrt(maxPixels / (f.w * f.h)));
    const canvas = global.document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(f.w * s));
    canvas.height = Math.max(1, Math.round(f.h * s));
    paint(canvas, data, f, s, background);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('图片生成失败，画布可能太大');
    return { blob, scale: s, width: canvas.width, height: canvas.height };
  }

  /** 列表缩略图：整张内容缩放后居中放进 width × height（CSS 像素），按屏幕倍率绘制。 */
  function drawThumbnail(canvas, data, { width = 320, height = 200, margin = 24, background = PAPER, dpr = global.devicePixelRatio || 1 } = {}) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    if (!data.bounds) {
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = background; ctx.fillRect(0, 0, canvas.width, canvas.height);
      return canvas;
    }
    const f = frame(data.bounds, margin);
    // 内容很小时不放大到超过原尺寸，免得几笔字被放得很粗。
    const s = Math.min(canvas.width / f.w, canvas.height / f.h, dpr);
    const fit = { x: f.x - (canvas.width / s - f.w) / 2, y: f.y - (canvas.height / s - f.h) / 2 };
    paint(canvas, data, fit, s, background);
    return canvas;
  }

  const fileStem = title => String(title || '画布').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim().slice(0, 80) || '画布';

  /**
   * 保存导出的文件。桌面版由宿主弹出「存储为」窗口（返回路径，取消为 null）；
   * 浏览器预览没有宿主，改为浏览器下载。
   */
  async function saveExport(store, { title, format, blob }) {
    const fileName = fileStem(title);
    if (typeof store.saveExport === 'function') {
      return store.saveExport({ fileName, format, bytes: new Uint8Array(await blob.arrayBuffer()) });
    }
    const link = global.document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${fileName}.${format}`;
    global.document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    return link.download;
  }

  /** 导出一张画布：读笔画 → 生成 PNG 或 SVG → 保存。返回 { path, scale }；取消时 path 为 null。 */
  async function exportCanvas(store, ink, { canvasId, title, format }) {
    const data = await collectStrokes(store, ink, canvasId);
    if (!data.bounds) throw Object.assign(new Error('画布还是空的，写点什么再导出'), { code: 'EMPTY' });
    let blob, scale = 1;
    if (format === 'svg') blob = new Blob([toSvg(data)], { type: 'image/svg+xml' });
    else if (format === 'png') ({ blob, scale } = await toPng(data));
    else throw new Error(`不支持的格式：${format}`);
    return { path: await saveExport(store, { title, format, blob }), scale };
  }

  Object.assign(NS, { collectStrokes, toSvg, toPng, drawThumbnail, exportCanvas, exportFileStem: fileStem });
})(typeof window !== 'undefined' ? window : globalThis);
