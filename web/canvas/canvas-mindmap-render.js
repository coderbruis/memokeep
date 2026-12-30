// 干墨、缩略图和导出共用世界坐标下的连线、文字布局和原迹。编辑工具只需另画交互控件。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const SYSTEM = '-apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  const HAND = '"Kaiti SC", "STKaiti", Georgia, serif';
  const { inkTitleHeight } = NS.mindMapModel;

  function mindMapEdge(parent, child) {
    const left = child.x + child.w / 2 < parent.x + parent.w / 2;
    const x = left ? parent.x : parent.x + parent.w, y = parent.y + parent.h / 2;
    const u = left ? child.x + child.w : child.x, v = child.y + child.h / 2;
    const dx = Math.max(40, Math.abs(u - x) * .48) * (left ? -1 : 1);
    return `M${x} ${y} C${x + dx} ${y}, ${u - dx} ${v}, ${u} ${v}`;
  }

  let measure;
  function wrap(text, font, width, single) {
    measure ||= global.document.createElement('canvas').getContext('2d');
    measure.font = font;
    const lines = [];
    for (const para of single ? [text.replace(/\n/g, ' ')] : text.split('\n')) {
      let line = '', truncated = '';
      for (const ch of para) {
        if (line && measure.measureText(line + ch).width > width) {
          if (single) return [truncated + '…'];
          lines.push(line);
          line = '';
        }
        line += ch;
        if (single && measure.measureText(line + '…').width <= width) truncated = line;
      }
      lines.push(line);
    }
    return lines;
  }

  function textLayout(node) {
    const solid = node.style === 'solid', hand = node.style === 'hand';
    const lines = [], size = hand ? 17 : 14;
    let height = 0;
    function add(text, family, weight, size, lineHeight, color) {
      if (!text) return;
      const font = `${weight} ${size}px ${family}`;
      if (lines.length) height += 3;
      for (const line of wrap(text, font, node.w - 32, node.ink?.length)) {
        lines.push({ text: line, font, family, weight, size, color, y: height + lineHeight / 2 });
        height += lineHeight;
      }
    }
    add(node.title, hand ? HAND : SYSTEM, 800, size, size * 1.35, solid ? '#fff' : '#1e2430');
    add(node.sub, SYSTEM, 400, 11.5, 15, solid ? 'rgba(255,255,255,.85)' : '#64748b');
    return { lines, height };
  }
  const mindMapTextHeight = node => Math.ceil(textLayout(node).height + 24);

  function nodeFrame(node) {
    const { lines, height } = textLayout(node);
    const solid = node.style === 'solid', hasInk = !!node.ink?.length;
    const inkTop = hasInk && node.title ? inkTitleHeight : 0;
    const header = solid && inkTop ? inkTop + 4 : 0;
    const top = ((hasInk ? inkTop + 4 : node.h) - height) / 2;
    for (const line of lines) line.y += top;
    // 实心节点也给原迹留白纸，保留写下时的颜色和透明度。
    const fill = solid ? (hasInk ? '#fff' : node.color) : node.style === 'hand' ? '#fffdf7' : 'rgba(255,255,255,.96)';
    return { node, lines, fill, solid, inkTop, header, strokes: [] };
  }

  // 手写节点移动只改节点坐标，笔迹数组保持不变。DOM 与静态层共用正在解码的轮廓。
  const inkCache = new WeakMap();
  function loadInk(strokes, ink) {
    if (!inkCache.has(strokes)) {
      const loading = ink.render(strokes.map(s => NS.noteInkBytes(s.b))).then(rows => {
        const result = [];
        rows.forEach((row, i) => {
          if (row?.polygon?.length >= 6) result.push({ ...row, ox: strokes[i].ox, oy: strokes[i].oy });
        });
        return result;
      });
      inkCache.set(strokes, loading);
      loading.catch(() => inkCache.delete(strokes));
    }
    return inkCache.get(strokes);
  }
  function frameOf(map, ink) {
    const visible = NS.mindMapModel.visible(map);
    const byId = new Map(visible.map(n => [n.id, n]));
    const nodes = visible.map(nodeFrame), edges = [], jobs = [];
    for (const item of nodes) {
      const { node } = item, parent = byId.get(node.parent);
      if (parent) edges.push({ d: mindMapEdge(parent, node), color: node.color, parent, node });
      if (node.ink?.length) jobs.push(loadInk(node.ink, ink).then(strokes => { item.strokes = strokes; }));
    }
    return { map, nodes, edges, ready: jobs.length ? Promise.all(jobs) : null };
  }
  async function prepareMindMap(map, ink) {
    const frame = frameOf(map, ink);
    await frame.ready;
    // 预览可以先展示可读部分，导出和制卡不能悄悄丢掉损坏的手写答案。
    if (frame.nodes.some(({ node, strokes }) => node.ink?.length && strokes.length !== node.ink.length)) {
      throw new Error('脑图中有手写笔迹无法读取，请检查原画布');
    }
    return frame;
  }

  function drawInk(ctx, strokes, inkTop) {
    for (const stroke of strokes) {
      ctx.save();
      ctx.translate(-stroke.ox, inkTop - stroke.oy);
      stroke.path ||= NS.polygonPath(stroke.polygon);
      NS.paintStroke(ctx, stroke.path, stroke.tool, stroke.color);
      ctx.restore();
    }
  }
  // 编辑浮层使用节点局部坐标。限制位图大小，避免高倍率下在手机端分配过大画布。
  const pending = new WeakMap();
  async function paintMindMapInk(canvas, node, ink, scale = 1) {
    const ticket = {}, mounted = canvas.isConnected;
    pending.set(canvas, ticket);
    const strokes = node.ink?.length ? await loadInk(node.ink, ink) : [];
    if (pending.get(canvas) !== ticket || (mounted && !canvas.isConnected)) return;
    const k = Math.min(scale, 4096 / Math.max(node.w, node.h), Math.sqrt(4e6 / (node.w * node.h)));
    canvas.width = Math.max(1, Math.floor(node.w * k));
    canvas.height = Math.max(1, Math.floor(node.h * k));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法绘制手写节点，请缩小画布后重试');
    ctx.setTransform(canvas.width / node.w, 0, 0, canvas.height / node.h, 0, 0);
    drawInk(ctx, strokes, node.title ? inkTitleHeight : 0);
  }

  function paintNode(ctx, item, scale) {
    const { node, lines, fill, solid, inkTop, header, strokes } = item;
    ctx.save();
    ctx.translate(node.x, node.y);
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(.8, .8, node.w - 1.6, node.h - 1.6, 15);
    else ctx.rect(.8, .8, node.w - 1.6, node.h - 1.6);
    ctx.save();
    ctx.shadowColor = solid ? 'rgba(15,23,42,.18)' : 'rgba(15,23,42,.07)';
    ctx.shadowOffsetY = (solid ? 12 : 7) * scale;
    ctx.shadowBlur = (solid ? 26 : 20) * scale;
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = node.color;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.clip();
    if (header) { ctx.fillStyle = node.color; ctx.fillRect(0, 0, node.w, header); }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const line of lines) {
      ctx.font = line.font;
      ctx.fillStyle = line.color;
      ctx.fillText(line.text, 16, line.y);
    }
    drawInk(ctx, strokes, inkTop);
    ctx.restore();
  }
  // 整张脑图共用一个元素包围盒。放大时只画视口附近的节点，连线两端都在屏外也可能穿过视口。
  function inView(view, a, b = a) {
    const pad = 56; // 阴影与曲线外扩
    return !view || (Math.max(a.x + a.w, b.x + b.w) >= view.minX - pad &&
      Math.max(a.y + a.h, b.y + b.h) >= view.minY - pad &&
      Math.min(a.x, b.x) <= view.maxX + pad && Math.min(a.y, b.y) <= view.maxY + pad);
  }
  function paintMindMap(ctx, frame, view) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineWidth = 2.2;
    ctx.globalAlpha = .68;
    for (const edge of frame.edges) {
      if (!inView(view, edge.parent, edge.node)) continue;
      edge.path ||= new Path2D(edge.d);
      ctx.strokeStyle = edge.color;
      ctx.stroke(edge.path);
    }
    ctx.restore();
    const scale = ctx.getTransform?.().a || 1;
    for (const item of frame.nodes) if (inView(view, item.node)) paintNode(ctx, item, scale);
  }

  const layerFrames = new WeakMap();
  function paintLayerMindMap(ctx, entry, ink, onReady, view) {
    let frame = layerFrames.get(entry);
    if (!frame) {
      frame = frameOf(entry.map, ink);
      layerFrames.set(entry, frame);
      if (frame.ready) {
        frame.waiting = new Set();
        frame.ready.catch(error => global.MemoKeepDiagnostics?.record('canvas', error)).then(() => {
          const callbacks = frame.waiting;
          frame.waiting = null;
          for (const fn of callbacks) fn();
        });
      }
    }
    if (onReady) frame.waiting?.add(onReady);
    paintMindMap(ctx, frame, view);
  }
  Object.assign(NS, { mindMapEdge, mindMapTextHeight, mindMapInView: inView,
    prepareMindMap, paintMindMapInk, paintMindMap, paintLayerMindMap });
})(typeof window !== 'undefined' ? window : globalThis);
