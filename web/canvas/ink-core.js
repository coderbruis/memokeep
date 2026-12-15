// 笔迹 Worker 的消息处理：把页面发来的请求交给 memokeep-ink 的 WASM，返回结果和可转移的缓冲区。
// 与 Worker 环境无关，Node 测试直接调用。规则全部在 Rust（crates/memokeep-ink），这里只做数据搬运。
//
// 请求 { op, ... }，返回 { result, transfer }：
// - preview  { style, points, gain, stabilization }          → { polygon }   书写中：输入处理 + 轮廓
// - commit   { style, points, gain, stabilization, minDistance } → { strokes: [{ bytes, bounds }] }  抬笔：输入处理 + 整理编码
// - render   { payloads: [Uint8Array] }                       → { strokes: [{ tool, color, polygon } | null] }  损坏的为 null
// - erase    { items: [{ id, bytes }], circles, r }           → { changes: [{ id, pieces: [{ bytes, bounds }] }] }  只返回擦到的
// - hit      { items: [{ id, bytes }], circles, tolerance }   → { ids }       整笔擦除：碰到任一圆的笔画
// style：{ tool, color, width, flags, nibFlatness, nibAngle }；points：Float64Array，每点 6 个数 x, y, pressure, tilt, azimuth, t；
// circles：Float64Array，圆心 x0, y0, x1, y1, …；gain：压力灵敏度（1 为不变）；stabilization：防抖 0–1。

export function createInkCore(ink) {
  const withStyle = (style, use) => {
    const s = new ink.StrokeStyle(style.tool, style.color >>> 0, style.width, style.flags | 0, style.nibFlatness || 0, style.nibAngle || 0);
    try { return use(s); } finally { s.free(); }
  };
  // wasm-bindgen 对象要手动释放；读出数据后立刻 free。
  const take = list => list.map(item => {
    try { return { bytes: item.bytes, bounds: item.bounds }; } finally { item.free(); }
  });
  const buffers = strokes => strokes.map(s => s.bytes.buffer);
  const prepared = ({ points, gain = 1, stabilization = 0 }) => (gain === 1 && !stabilization ? points : ink.prepareInput(points, gain, stabilization));

  const ops = {
    preview: request => {
      const polygon = withStyle(request.style, s => ink.outlinePoints(s, prepared(request)));
      return { result: { polygon }, transfer: [polygon.buffer] };
    },
    commit: request => {
      const strokes = take(withStyle(request.style, s => ink.commitStroke(s, prepared(request), request.minDistance ?? 0.25)));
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
    erase: ({ items, circles, r }) => {
      const changes = [];
      for (const { id, bytes } of items) {
        const pieces = ink.erasePath(bytes, circles, r);
        if (pieces) changes.push({ id, pieces: take(pieces) });
      }
      return { result: { changes }, transfer: changes.flatMap(c => buffers(c.pieces)) };
    },
    hit: ({ items, circles, tolerance }) => {
      const ids = items.filter(({ bytes }) => {
        for (let i = 0; i + 1 < circles.length; i += 2) {
          try { if (ink.hitTest(bytes, circles[i], circles[i + 1], tolerance)) return true; } catch { return false; }
        }
        return false;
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
