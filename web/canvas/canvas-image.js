// 画布图片元素（普通脚本，挂在 window.MemoKeepCanvas）：编辑器和导出共用同一套读取、压缩与绘制规则。
//
// 元素类型 image，payload 为 UTF-8 JSON：{ v: 2, asset, nw, nh, flipX, flipY, rot }
// - asset：图片资源编号（图片内容的 SHA-256），图片本身存在画布库的资源表里，按编号读取（store.getAsset）。
//   旧数据 v1 内联 data URL（src），Rust 库升级时已搬走；网页内存版、手机网页版可能还有，照样能显示。
// - nw / nh：src 的像素尺寸；画布上的大小取包围盒，旋转 90°/270° 时包围盒宽高互换。
// - flipX / flipY：先翻转再旋转；rot 只取 0、90、180、270。
// 图片画在干墨层里、按层级和笔画交错，所以导入后的图片在之前的笔迹上面、之后写的笔迹在图片上面。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});

  const IMAGE_KIND = 'image';
  // 入库分辨率独立于画布缩略图和手势预览。允许高清长截图，单张 RGBA 工作区约 48 MiB。
  const MAX_SIDE = 8192;
  const MAX_PIXELS = 4096 * 3072;
  /** 压缩后的上限：笔画和图片一起存在画布库里，单张太大拖慢读取和备份。 */
  const MAX_BYTES = 6 * 1024 * 1024;
  /** 单个资源的上限，与 Rust 版 ASSET_MAX_BYTES 一致。 */
  const ASSET_MAX_BYTES = 8 * 1024 * 1024;
  const dec = new TextDecoder();

  const ASSET_ID = /^[0-9a-f]{64}$/;
  function readImage(element) {
    try {
      const m = JSON.parse(dec.decode(element.payload));
      const asset = typeof m?.asset === 'string' && ASSET_ID.test(m.asset) ? m.asset : null;
      const src = !asset && typeof m?.src === 'string' && m.src.startsWith('data:image/') ? m.src : null;
      if (!asset && !src) return null;
      const rot = [0, 90, 180, 270].includes(m.rot) ? m.rot : 0;
      const { v: _v, asset: _as, src: _s, nw: _w, nh: _h, flipX: _x, flipY: _y, rot: _r, ...extra } = m;
      const base = { nw: Math.max(1, +m.nw || 1), nh: Math.max(1, +m.nh || 1), flipX: !!m.flipX, flipY: !!m.flipY, rot, extra };
      return asset ? { v: 2, asset, ...base } : { v: 1, src, ...base };
    } catch { return null; }
  }
  /** 写进 payload 的内容（不含运行时字段）。 */
  const imageMeta = m => (m.asset ? { v: 2, asset: m.asset } : { v: 1, src: m.src });

  // 解码缓存：按资源编号（旧数据按 src）。资源按内容编号，换画布、换存储也能共用。
  const cache = new Map(); // key → { img, ready, failed, waiters, url }
  const keyOf = meta => meta.asset || meta.src;
  function start(item, meta, getAsset) {
    if (meta.src) { item.img.src = meta.src; return; }
    if (!getAsset) { item.failed = true; return; }
    dataUrl(meta, getAsset).then(url => {
      if (!url) throw new Error('missing');
      item.url = url;
      item.img.src = url;
    }).catch(() => { item.failed = true; for (const f of item.waiters) f(); item.waiters.clear(); });
  }
  /**
   * 解码图片；已解码时同步返回，否则返回 null 并在解码完成（或失败）后调用 onReady。
   * getAsset(assetId) → { mime, data(base64) }，一般是 store.getAsset。
   */
  function decoded(meta, onReady, getAsset) {
    const key = keyOf(meta);
    let item = cache.get(key);
    if (!item) {
      item = { img: new Image(), ready: false, failed: false, waiters: new Set(), url: meta.src || '' };
      cache.set(key, item);
      item.img.onload = () => { item.ready = true; for (const f of item.waiters) f(); item.waiters.clear(); };
      item.img.onerror = () => { item.failed = true; for (const f of item.waiters) f(); item.waiters.clear(); };
      start(item, meta, getAsset);
      if (cache.size > 64) cache.delete(cache.keys().next().value);
    }
    if (item.ready) return item.img;
    if (onReady && !item.failed) item.waiters.add(onReady);
    return null;
  }
  function load(meta, getAsset) {
    // 显式加载时可重试临时读取失败；渲染帧的 decoded 不自动重试。
    if (getAsset && meta.asset && cache.get(meta.asset)?.failed) cache.delete(meta.asset);
    return new Promise(resolve => {
      const done = () => resolve(cache.get(keyOf(meta))?.ready ? cache.get(keyOf(meta)).img : null);
      const img = decoded(meta, done, getAsset);
      if (img || cache.get(keyOf(meta))?.failed) done();
    });
  }
  /** 导入时已经有图片数据：直接放进缓存，放上画布时不用再读一次。 */
  function prime(assetId, src) {
    return load({ asset: assetId }, async () => ({ mime: src.slice(5, src.indexOf(';')), data: src.slice(src.indexOf(',') + 1) }));
  }
  /**
   * 网页版存储（内存、手机网页版）存资源用：校验图片类型和大小，按内容算编号（与 Rust 版一致：SHA-256 十六进制）。
   * 返回 { assetId, mime, size, data }；不是图片或太大时抛出 INVALID_DATA。
   */
  async function assetOf(data) {
    const bin = global.atob(String(data || ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const at = (i, s) => [...s].every((ch, k) => bytes[i + k] === ch.charCodeAt(0));
    const mime = bytes[0] === 0x89 && at(1, 'PNG') ? 'image/png'
      : bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? 'image/jpeg'
      : at(0, 'GIF8') ? 'image/gif' : at(0, 'RIFF') && at(8, 'WEBP') ? 'image/webp' : '';
    const bad = message => Object.assign(new Error(`图片资源无效：${message}`), { code: 'INVALID_DATA' });
    if (!bytes.length || bytes.length > ASSET_MAX_BYTES) throw bad('大小超出范围');
    if (!mime) throw bad('只支持 PNG、JPEG、GIF、WebP');
    const digest = new Uint8Array(await global.crypto.subtle.digest('SHA-256', bytes));
    const assetId = [...digest].map(b => b.toString(16).padStart(2, '0')).join('');
    return { assetId, mime, size: bytes.length, data: String(data) };
  }

  // SVG 和图片解码可以并发请求同一资源。完成后只由现有解码缓存保留图片。
  const loading = new Map();
  async function dataUrl(meta, getAsset) {
    if (meta.src) return meta.src;
    const { asset } = meta;
    const url = cache.get(asset)?.url;
    if (url) return url;
    if (!loading.has(asset)) {
      loading.set(asset, Promise.resolve().then(() => getAsset?.(asset))
        .then(a => a?.data ? `data:${a.mime};base64,${a.data}` : '')
        .catch(() => '').finally(() => loading.delete(asset)));
    }
    return loading.get(asset);
  }

  /** 把图片画到包围盒 b 里（ctx 已是世界坐标）。没解码好时画一个浅灰占位框。 */
  function drawImage(ctx, b, meta, img) {
    const w = b.maxX - b.minX, h = b.maxY - b.minY;
    ctx.save();
    if (!img) {
      ctx.fillStyle = 'rgba(120,120,120,.12)';
      ctx.fillRect(b.minX, b.minY, w, h);
      ctx.restore();
      return;
    }
    ctx.translate(b.minX + w / 2, b.minY + h / 2);
    ctx.rotate((meta.rot * Math.PI) / 180);
    ctx.scale(meta.flipX ? -1 : 1, meta.flipY ? -1 : 1);
    const sideways = meta.rot % 180 !== 0;
    const dw = sideways ? h : w, dh = sideways ? w : h;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
  }

  /** SVG 片段：坐标已减去 (fx, fy)。 */
  function imageSvg(b, meta, fx, fy, img) {
    const w = b.maxX - b.minX, h = b.maxY - b.minY;
    const sideways = meta.rot % 180 !== 0;
    const dw = sideways ? h : w, dh = sideways ? w : h;
    const cx = b.minX - fx + w / 2, cy = b.minY - fy + h / 2;
    const t = `translate(${cx} ${cy}) rotate(${meta.rot}) scale(${meta.flipX ? -1 : 1} ${meta.flipY ? -1 : 1})`;
    const href = meta.href || meta.src || cache.get(meta.asset)?.url || img?.src || '';
    return `<image href="${href}" x="${-dw / 2}" y="${-dh / 2}" width="${dw}" height="${dh}" preserveAspectRatio="none" transform="${t}"/>`;
  }

  function encode(canvas, type, quality) {
    return new Promise((resolve, reject) => canvas.toBlob(blob => {
      if (blob?.size) resolve(blob);
      else reject(new Error('图片编码失败，请换一张较小的图片'));
    }, type, quality));
  }

  // 只在无损编码超限时检查透明度，分条读取，避免再分配一张全尺寸位图。
  function hasAlpha(ctx, width, height) {
    for (let y = 0; y < height; y += 128) {
      const { data } = ctx.getImageData(0, y, width, Math.min(128, height - y));
      for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return true;
    }
    return false;
  }

  /**
   * 从已解码的原图绘制，保留截图细节，不将照片定位等原始文件元数据写入画布。
   * 返回 { src, data, nw, nh }，尺寸与实际存储的图片一致。
   */
  async function prepareFile(file) {
    if (!file || !/^image\//.test(file.type || '')) throw new Error('只能导入图片文件');
    const url = URL.createObjectURL(file);
    const canvas = global.document.createElement('canvas');
    try {
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = () => reject(new Error('这张图片无法读取'));
        i.src = url;
      });
      const nw0 = img.naturalWidth, nh0 = img.naturalHeight;
      if (!nw0 || !nh0) throw new Error('这张图片无法读取');
      let scale = Math.min(1, MAX_SIDE / Math.max(nw0, nh0), Math.sqrt(MAX_PIXELS / (nw0 * nh0)));
      let type = /^image\/(jpeg|jpg|heic|heif)$/i.test(file.type) ? 'image/jpeg' : 'image/png';
      for (;;) {
        const nw = canvas.width = Math.max(1, Math.round(nw0 * scale));
        const nh = canvas.height = Math.max(1, Math.round(nh0 * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('图片太大，请换一张较小的图片');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, nw, nh);
        let blob = await encode(canvas, type, 0.94);
        if (blob.size > MAX_BYTES && type === 'image/png') {
          // 照片从剪贴板粘贴时也可能是 PNG。优先保留尺寸，透明图不能转成 JPEG。
          type = hasAlpha(ctx, nw, nh) ? 'image/webp' : 'image/jpeg';
          blob = await encode(canvas, type, 0.92);
        }
        if (blob.size <= MAX_BYTES) {
          const src = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(new Error('这张图片无法读取'));
            reader.readAsDataURL(blob);
          });
          return { src, data: src.slice(src.indexOf(',') + 1), nw, nh };
        }
        // WebKit 不支持 WebP 编码时会返回 PNG。始终从原图重采样，避免反复有损压缩。
        scale *= Math.min(0.85, Math.sqrt(MAX_BYTES / blob.size));
      }
    } finally {
      canvas.width = canvas.height = 0;
      URL.revokeObjectURL(url);
    }
  }

  Object.assign(NS, { IMAGE_KIND, readImage, imageMeta, drawCanvasImage: drawImage, imageSvg, decodeImage: decoded, loadImage: load, primeImage: prime, imageDataUrl: dataUrl, imageAssetOf: assetOf, prepareImageFile: prepareFile });
})(typeof window !== 'undefined' ? window : globalThis);
