// 笔迹 Worker 的消息处理：把页面发来的请求交给 memokeep-ink 的 WASM，返回结果和可转移的缓冲区。
// 与 Worker 环境无关，Node 测试直接调用。规则全部在 Rust（crates/memokeep-ink），这里只做数据搬运。
//
// 请求 { op, ... }，返回 { result, transfer }：
// - preview  { style, points, gain, stabilization, minDistance }          → { polygon }   书写中：输入处理 + 轮廓
// - previewAppend 同 preview，另带 session、offset，只传从 offset 起的真实点，返回完整轮廓或 reset
// - closePreview { session } 释放这一笔的预览缓存，无回执
// - commit   { style, points, gain, stabilization, minDistance } → { strokes: [{ bytes, bounds }] }  抬笔：输入处理 + 整理编码
// - render   { payloads: [Uint8Array] }                       → { strokes: [{ tool, color, polygon } | null] }  损坏的为 null
// - erase    { items: [{ id, bytes }], circles, r }           → { changes: [{ id, pieces: [{ bytes, bounds }] }] }  只返回擦到的
// - hit      { items: [{ id, bytes }], circles, tolerance }   → { ids }       整笔擦除：碰到任一圆的笔画
// style：{ tool, color, width, flags, nibFlatness, nibAngle, zoom, speed, sharpness, pattern, streamline, contrast, waveHeight, waveWidth, finished }；points：Float64Array，每点 6 个数 x, y, pressure, tilt, azimuth, t；
// circles：Float64Array，圆心 x0, y0, x1, y1, …；gain：压力灵敏度（1 为不变）；stabilization：防抖 0–1。

import init, * as wasm from '../vendor/memokeep-ink/memokeep_ink_wasm.js';

// 主线程与 Worker 复用同一份笔迹模块。按字节加载，兼容未设置 WASM MIME 的宿主。
export async function loadInkCore() {
  const response = await fetch(new URL('../vendor/memokeep-ink/memokeep_ink_wasm_bg.wasm', import.meta.url));
  if (!response.ok) throw new Error(`笔迹核心加载失败：${response.status}`);
  await init({ module_or_path: await response.arrayBuffer() });
  return createInkCore(wasm);
}

export function createInkCore(ink) {
  const withStyle = (style, use) => {
    const s = new ink.StrokeStyle(style.tool, style.color >>> 0, style.width, style.flags | 0, style.nibFlatness || 0, style.nibAngle || 0);
    try {
      const pen = style.penInput;
      if (pen) s.setPenInput(!!pen.softStart, !!pen.adaptive, !!pen.pressure, style.history || 0, style.predicted || 0);
      if (style.finished) s.finished = true;
      if (Number.isFinite(style.sharpness)) s.sharpness = style.sharpness;
      if (style.pattern) s.pattern = style.pattern;
      if (style.streamline) s.streamline = style.streamline;
      if (style.contrast) s.contrast = style.contrast;
      if (style.underline) {
        s.waveHeight = style.waveHeight;
        s.waveWidth = style.waveWidth;
      }
      return use(s);
    } finally { s.free(); }
  };
  // wasm-bindgen 对象要手动释放；读出数据后立刻 free。
  const take = list => list.map(item => {
    try { return { bytes: item.bytes, bounds: item.bounds }; } finally { item.free(); }
  });
  const restyle = (bytes, strength) => {
    const item = ink.restyleStroke(bytes, strength);
    return item ? take([item])[0] : null;
  };
  const buffers = strokes => strokes.map(s => s.bytes.buffer);
  const writing = (fn, { style, points, gain = 1, stabilization = 0, minDistance = 0.25 }) =>
    withStyle(style, s => fn(s, points, gain, stabilization, style.zoom ?? 1, style.speed ?? 0, minDistance));

  // 页面共用一个 Worker。只缓存最近一笔，最多 16384 点（768 KiB），不参与正式提交。
  const maxPrefix = 16384 * 6;
  let prefix = null;
  const ops = {
    previewAppend: request => {
      const { session, offset, points } = request;
      const end = offset + points.length;
      if (end > maxPrefix || (offset && (prefix?.session !== session || prefix.end !== offset))) {
        if (prefix?.session === session) prefix = null;
        return { result: { reset: true }, transfer: [] };
      }
      if (!offset) prefix = { session, end, data: points };
      else {
        if (end > prefix.data.length) {
          const data = new Float64Array(Math.min(maxPrefix, Math.max(end, 2 * prefix.data.length)));
          data.set(prefix.data);
          prefix.data = data;
        }
        prefix.data.set(points, offset);
        prefix.end = end;
      }
      return ops.preview({ ...request, points: prefix.data.subarray(0, end) });
    },
    closePreview: ({ session }) => {
      if (prefix?.session === session) prefix = null;
      return { result: {}, transfer: [] };
    },
    preview: request => {
      // 一张样字卡片只发一次消息，每一笔独立收锋，字间不连线。
      if (Array.isArray(request.points)) {
        const polygon = request.points.map(points => writing(ink.previewWriting, { ...request, points }));
        return { result: { polygon }, transfer: polygon.map(path => path.buffer) };
      }
      const polygon = writing(ink.previewWriting, request);
      return { result: { polygon }, transfer: [polygon.buffer] };
    },
    commit: request => {
      const strokes = take(writing(ink.commitWriting, request));
      return { result: { strokes }, transfer: buffers(strokes) };
    },
    render: ({ payloads }) => {
      const strokes = payloads.map(bytes => {
        let rendered;
        try { rendered = ink.renderStroke(bytes); } catch { return null; }
        try { return { tool: rendered.tool, color: rendered.color, polygon: rendered.polygon }; } finally { rendered.free(); }
      });
      return { result: { strokes }, transfer: strokes.filter(Boolean).map(s => s.polygon.buffer) };
    },
    // 圈选识别用原笔中心线。已保存的笔画不保证有采样时间，不能据此推算停顿。
    recognitionStrokes: ({ payloads, maxPoints }) => {
      let count = 0;
      const strokes = [];
      for (const bytes of payloads) {
        const decoded = ink.decodeOriginal(bytes);
        try {
          const points = decoded.points;
          count += points.length / 6;
          if (!points.length || count > maxPoints) return { result: { strokes: null }, transfer: [] };
          const xy = [];
          for (let i = 0; i < points.length; i += 6) xy.push(points[i], points[i + 1]);
          strokes.push(xy);
        } finally { decoded.free(); }
      }
      return { result: { strokes }, transfer: [] };
    },
    // null 表示无需替换。原迹随笔迹存储，不依赖当前编辑器的撤销栈。
    restyle: ({ payloads, strength }) => {
      if (!Number.isInteger(strength) || strength < 0 || strength > 100) throw new Error('无效的美化强度');
      const strokes = payloads.map(bytes => restyle(bytes, strength));
      return { result: { strokes }, transfer: buffers(strokes.filter(Boolean)) };
    },
    // 编辑已定型的坐标，不能重跑书写防抖、速度和压感。
    transform: ({ payloads, change }) => {
      const { x = 0, y = 0, dx = 0, dy = 0, scale = 1, sx = scale, sy = scale, angle = 0, color, keepWidth = false } = change;
      if (![x, y, dx, dy, scale, sx, sy, angle].every(Number.isFinite) || sx === 0 || sy === 0) throw new Error('无效变换');
      const cos = Math.cos(angle), sin = Math.sin(angle);
      const widthScale = keepWidth ? 1 : Math.sqrt(Math.abs(sx * sy));
      const strokes = payloads.flatMap(bytes => {
        const decoded = ink.decodeOriginal(bytes);
        try {
          const style = decoded.style;
          try {
            const points = decoded.points;
            for (let i = 0; i < points.length; i += 6) {
              const px = (points[i] - x) * sx;
              const py = (points[i + 1] - y) * sy;
              points[i] = x + px * cos - py * sin + dx;
              points[i + 1] = y + px * sin + py * cos + dy;
            }
            const rgba = color == null ? style.color : (color & 0xffffff00) | (style.color & 255);
            const moved = withStyle({ tool: style.tool, width: Math.max(0.5, style.width * widthScale), color: rgba,
              flags: style.flags, nibAngle: style.transformedNibAngle(sx, sy, angle), nibFlatness: style.nibFlatness },
            s => take(ink.commitStroke(s, points, 0)));
            const strength = decoded.strength;
            return strength ? moved.map(item => restyle(item.bytes, strength) || item) : moved;
          } finally { style.free(); }
        } finally { decoded.free(); }
      });
      return { result: { strokes }, transfer: buffers(strokes) };
    },
    erase: ({ items, circles, r }) => {
      const changes = [];
      for (const { id, bytes } of items) {
        const pieces = ink.erasePath(bytes, circles, r);
        if (pieces) changes.push({ id, pieces: take(pieces) });
      }
      return { result: { changes }, transfer: changes.flatMap(c => buffers(c.pieces)) };
    },
    hit: ({ items, circles, tolerance }) => {
      if (circles.length < 2) return { result: { ids: [] }, transfer: [] };
      // 仍只处理成对的圆心。点选时直接传坐标，拖擦时每笔只跨一次 WASM 边界。
      if (circles.length % 2) circles = circles.slice(0, -1);
      const ids = items.filter(({ bytes }) => {
        try {
          return circles.length === 2 ? ink.hitTest(bytes, circles[0], circles[1], tolerance) : ink.hitPath(bytes, circles, tolerance);
        } catch { return false; }
      }).map(i => i.id);
      return { result: { ids }, transfer: [] };
    },
  };

  return function handle(request) {
    const op = ops[request?.op];
    if (!op) return { result: { error: `未知操作：${request?.op}` }, transfer: [] };
    try { return op(request); } catch (error) { return { result: { error: String(error?.message || error) }, transfer: [] }; }
  };
}
