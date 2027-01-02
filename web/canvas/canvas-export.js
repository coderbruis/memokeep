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

  function noteFrame(element, note) {
    return { x: element.bounds.minX, y: element.bounds.minY, w: note.w, h: note.collapsed ? NS.NOTE_HEAD : note.h, note };
  }
  async function renderNoteInk(n, ink) {
    const strokes = n.note.ink;
    if (!strokes.length || n.note.collapsed) return;
    const rendered = await ink.render(strokes.map(s => NS.noteInkBytes(s.b)));
    n.ink = [];
    rendered.forEach((r, i) => {
      if (r?.polygon?.length >= 6) n.ink.push({ ...r, dx: n.x - strokes[i].ox, dy: n.y - strokes[i].oy });
    });
  }
  async function visibleElements(store, canvasId, layout, region) {
    let rows = await store.queryViewport(canvasId, region?.bounds || EVERYTHING);
    if (region?.hideAnnotations) rows = rows.filter(e => !NS.isMindAnnotation(e));
    if (region?.polygon) rows = rows.filter(({ bounds: { minX: x, minY: y, maxX: u, maxY: v } }) =>
      NS.intersectsSelection([x, y, u, y, u, v, x, v], region.polygon));
    const model = NS.createCanvasLayers?.(layout);
    return model ? rows.filter(model.isVisible).sort(model.compare)
      : rows.sort((a, b) => Number(a.kind === NS.NOTE_KIND) - Number(b.kind === NS.NOTE_KIND) || NS.byLayer(a, b));
  }
  /** 只解码可见内容。旧画布保留便利贴浮在笔迹上的顺序。 */
  async function collectStrokes(store, ink, canvasId, layout, region, format) {
    const all = await visibleElements(store, canvasId, layout, region);
    const decoded = new Map();
    const elements = all.filter(e => e.kind === 'stroke');
    const notes = [];
    if (NS.readNote) for (const e of all) if (e.kind === NS.NOTE_KIND) {
      const note = NS.readNote(e);
      if (!note) continue;
      const frame = noteFrame(e, note);
      notes.push(frame);
      decoded.set(e, { note: frame });
    }
    const fonts = notes.filter(n => n.note.handwriting).map(n => NS.loadWordFont(n.note));
    if (fonts.length) await Promise.all(fonts);
    // 图片：和笔画按层级交错绘制；先解码好，导出时同步画。
    const images = [], sources = new Map();
    const getAsset = id => store.getAsset?.(id);
    if (NS.readImage) for (const e of all) if (e.kind === NS.IMAGE_KIND) {
      const meta = NS.readImage(e);
      if (!meta) continue;
      // 同一资源只读一次，各元素仍保留自己的位置和变换。SVG 只需内嵌数据，不必解码。
      const key = meta.asset || meta.src;
      if (!sources.has(key)) sources.set(key, format === 'svg'
        ? { href: await NS.imageDataUrl(meta, getAsset) }
        : { img: await NS.loadImage(meta, getAsset) });
      const { img, href } = sources.get(key);
      if (href) meta.href = href;
      const image = { z: e.z, id: e.elementId, bounds: e.bounds, meta, img };
      if (region && !image.img) throw new Error('选区内有图片未加载成功，请稍后重试');
      images.push(image);
      decoded.set(e, { image });
    }
    const strokes = [];
    for (let i = 0; i < elements.length; i += BATCH) {
      const rendered = await ink.render(elements.slice(i, i + BATCH).map(e => e.payload));
      rendered.forEach((r, k) => {
        if (!r?.polygon || r.polygon.length < 6) return;
        if (region?.polygon && !NS.intersectsSelection(r.polygon, region.polygon)) return;
        const e = elements[i + k], stroke = { ...r, z: e.z, id: e.elementId };
        strokes.push(stroke);
        decoded.set(e, { stroke });
      });
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const { polygon } of strokes) {
      for (let i = 0; i + 1 < polygon.length; i += 2) {
        const x = polygon[i], y = polygon[i + 1];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
    // 便利贴里的手写：轮廓按写下时的位置算，画的时候平移到便利贴现在的位置。
    for (const n of notes) {
      if (n.note.ink.length) await renderNoteInk(n, ink);
      if (n.note.handwriting) {
        n.layout = NS.wordLayout(n.note);
        minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x + Math.max(n.w, n.layout.width));
        minY = Math.min(minY, n.y + Math.min(0, n.h - n.layout.height)); maxY = Math.max(maxY, n.y + n.h);
        continue;
      }
      // WebKit 文本框高度会取整。用实际折行布局扩展导出范围，不改写原始框高。
      if (n.note.style === 'textbox') n.layout = textLayout(n);
      const height = Math.max(n.h, n.layout?.height ?? 0);
      // 胶带会伸出上边一点，阴影往下，范围略放宽。
      minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x + n.w);
      minY = Math.min(minY, n.y - 12); maxY = Math.max(maxY, n.y + height + 8);
    }
    for (const e of all) if (e.kind === 'mindmap') {
      const map = NS.mindMapModel.read(e);
      const b = map && NS.mindMapModel.bounds(map);
      if (!b) continue;
      decoded.set(e, { mindMap: await NS.prepareMindMap(map, ink) });
      minX = Math.min(minX, b.minX); maxX = Math.max(maxX, b.maxX);
      minY = Math.min(minY, b.minY); maxY = Math.max(maxY, b.maxY);
    }
    for (const { bounds: b } of images) {
      minX = Math.min(minX, b.minX); maxX = Math.max(maxX, b.maxX);
      minY = Math.min(minY, b.minY); maxY = Math.max(maxY, b.maxY);
    }
    // 复用解码前的顺序，避免按元素类型分批后打乱跨层遮挡。
    const layers = all.filter(e => decoded.has(e)).map(e => ({ id: e.elementId, z: e.z, version: e.version, ...decoded.get(e) }));
    // 列表缩略图与试题 PNG 采用完整遮挡，绝不读取本轮揭晓状态。普通圈选卡和答案导出保留原文。
    if (!region && layout?.tapeLayer?.visible !== false && layout?.tapeLayer?.items?.length && NS.tapeModel) {
      for (const tape of NS.tapeModel.read(layout.tapeLayer).items) {
        layers.push({ tape });
        minX = Math.min(minX, tape.x); maxX = Math.max(maxX, tape.x + tape.w);
        minY = Math.min(minY, tape.y); maxY = Math.max(maxY, tape.y + tape.h);
      }
    }
    return { strokes, images, layers, notes, bounds: layers.length ? { minX, minY, maxX, maxY } : null };
  }

  // ---------- 便利贴 ----------
  const NOTE_FONT = '15px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif', NOTE_LINE = 24, NOTE_PAD = 14;
  let measureCtx = null;
  /** 按宽度折行。只有固定纸面的便利贴按可用高度截取。 */
  function noteLines(n, font = NOTE_FONT) {
    measureCtx = measureCtx || global.document.createElement('canvas').getContext('2d');
    measureCtx.font = font;
    const max = n.w - NOTE_PAD * 2, out = [];
    for (const para of n.note.text.split('\n')) {
      let line = '';
      for (const ch of para) {
        if (line && measureCtx.measureText(line + ch).width > max) {
          out.push(line);
          line = n.note.style === 'textbox' ? ch : ch.trimStart();
        } else line += ch;
      }
      out.push(line);
    }
    if (n.note.style === 'textbox') return out;
    const room = Math.max(0, Math.floor((n.h - NS.NOTE_HEAD - NOTE_PAD + 4) / NOTE_LINE));
    return out.slice(0, room);
  }
  const peek = n => n.note.text.split('\n').find(l => l.trim()) || '便利贴';
  const foldPath = (ctx, n, fold) => {
    ctx.beginPath();
    ctx.moveTo(n.x, n.y); ctx.lineTo(n.x + n.w, n.y);
    if (fold) { ctx.lineTo(n.x + n.w, n.y + n.h - 22); ctx.lineTo(n.x + n.w - 22, n.y + n.h); } else ctx.lineTo(n.x + n.w, n.y + n.h);
    ctx.lineTo(n.x, n.y + n.h); ctx.closePath();
  };
  function textLayout(n) {
    if (n.layout) return n.layout;
    const { size, align, foreground, bold } = n.note;
    const font = (bold ? '700 ' : '') + size + 'px -apple-system, "PingFang SC", sans-serif';
    const x = align === 'center' ? n.w / 2 : align === 'right' ? n.w - NOTE_PAD : NOTE_PAD;
    const lineHeight = size * 1.4, lines = noteLines(n, font);
    return { font, align, foreground, height: Math.ceil(4 + lines.length * lineHeight),
      lines: lines.map((text, i) => ({ text, x: n.x + x, y: n.y + 2 + (i + .5) * lineHeight })) };
  }
  function paintNote(ctx, n) {
    if (n.note.handwriting) {
      const t = n.layout || NS.wordLayout(n.note);
      ctx.save();
      ctx.translate(n.x + t.x, n.y + t.y); ctx.scale(t.scale, t.scale);
      if (t.matrix) ctx.transform(...t.matrix);
      ctx.font = t.font; ctx.fillStyle = n.note.foreground; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      if (t.outline) {
        ctx.strokeStyle = n.note.foreground;
        ctx.lineWidth = t.outline;
        ctx.lineJoin = 'round';
      }
      const draw = (text, x, font) => {
        if (font && ctx.font !== font) ctx.font = font;
        ctx.fillText(text, x, 0);
        if (t.outline) ctx.strokeText(text, x, 0);
      };
      if (t.offsets) Array.from(n.note.text).forEach((ch, i) => draw(ch, t.offsets[i], t.fonts?.[i]));
      else draw(n.note.text, 0);
      ctx.restore();
      return;
    }
    if (n.note.style === 'textbox') {
      const t = textLayout(n);
      ctx.save();
      ctx.font = t.font; ctx.fillStyle = t.foreground; ctx.textAlign = t.align; ctx.textBaseline = 'middle';
      for (const line of t.lines) ctx.fillText(line.text, line.x, line.y);
      ctx.restore();
      return;
    }
    const { note } = n, fold = note.style === 'fold' && !note.collapsed;
    ctx.save();
    ctx.shadowColor = 'rgba(60,45,10,.16)'; ctx.shadowBlur = 14; ctx.shadowOffsetY = 5;
    ctx.fillStyle = NS.noteColor(note.color);
    foldPath(ctx, n, fold); ctx.fill();
    ctx.restore();
    ctx.save();
    foldPath(ctx, n, fold); ctx.clip();
    if (!note.collapsed) {
      const top = n.y + NS.NOTE_HEAD;
      if (note.style === 'lined') {
        ctx.fillStyle = 'rgba(0,0,0,.12)';
        for (let y = top + NOTE_LINE; y < n.y + n.h - 4; y += NOTE_LINE) ctx.fillRect(n.x + NOTE_PAD, y, n.w - NOTE_PAD * 2, 1);
      } else if (note.style === 'grid') {
        ctx.fillStyle = 'rgba(0,0,0,.08)';
        for (let y = top; y < n.y + n.h; y += 16) ctx.fillRect(n.x, y, n.w, 1);
        for (let x = n.x; x < n.x + n.w; x += 16) ctx.fillRect(x, top, 1, n.h - NS.NOTE_HEAD);
      }
      ctx.fillStyle = '#3A3428'; ctx.font = NOTE_FONT; ctx.textBaseline = 'middle';
      noteLines(n).forEach((line, i) => ctx.fillText(line, n.x + NOTE_PAD, top + 2 + NOTE_LINE * i + NOTE_LINE / 2));
    } else {
      ctx.fillStyle = '#3A3428'; ctx.font = `600 13px -apple-system, "PingFang SC", sans-serif`; ctx.textBaseline = 'middle';
      let text = peek(n);
      while (text.length > 1 && ctx.measureText(text).width > n.w - 44) text = text.slice(0, -2) + '…';
      ctx.fillText(text, n.x + 32, n.y + NS.NOTE_HEAD / 2);
    }
    for (const st of n.ink || []) {
      ctx.save(); ctx.translate(st.dx, st.dy);
      NS.paintStroke(ctx, NS.polygonPath(st.polygon), st.tool, st.color);
      ctx.restore();
    }
    if (fold) { ctx.fillStyle = 'rgba(0,0,0,.16)'; ctx.beginPath(); ctx.moveTo(n.x + n.w, n.y + n.h - 22); ctx.lineTo(n.x + n.w - 22, n.y + n.h - 22); ctx.lineTo(n.x + n.w - 22, n.y + n.h); ctx.fill(); }
    ctx.restore();
    if (note.style === 'tape') {
      ctx.save();
      ctx.translate(n.x + n.w / 2, n.y); ctx.rotate(-3 * Math.PI / 180);
      ctx.fillStyle = 'rgba(255,255,255,.6)'; ctx.fillRect(-38, -10, 76, 22);
      ctx.restore();
    }
  }
  // 干墨和整板预览共用字迹排版与非编辑层便签的墨迹。条目换版后旧结果随条目回收。
  const layerNotes = new WeakMap();
  function paintLayerNote(ctx, entry, ink, onReady) {
    if (entry.note.handwriting) {
      const n = noteFrame(entry.element, entry.note);
      n.layout = NS.displayWordLayout(entry.note, onReady);
      return paintNote(ctx, n);
    }
    let n = layerNotes.get(entry);
    if (!n) {
      n = noteFrame(entry.element, entry.note);
      layerNotes.set(entry, n);
      const loading = n.note.ink?.length && !n.note.collapsed && ink && renderNoteInk(n, ink);
      if (loading) {
        n.waiting = new Set();
        loading.catch(error => global.MemoKeepDiagnostics?.record('canvas', error)).then(() => {
          const callbacks = n.waiting;
          n.waiting = null;
          for (const fn of callbacks) fn();
        });
      }
    }
    if (onReady) n.waiting?.add(onReady);
    paintNote(ctx, n);
  }
  let clipSeq = 0;
  const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  function noteSvg(n, f) {
    if (n.note.handwriting) {
      const t = n.layout || NS.wordLayout(n.note);
      const lang = /\p{Script=Han}/u.test(n.note.text) ? 'zh-CN' : 'en';
      const matrix = t.matrix ? ' matrix(' + t.matrix.join(' ') + ')' : '';
      const features = t.variant ? ' style="font-feature-settings:&quot;calt&quot; 1,&quot;salt&quot; ' + t.variant + '"' : '';
      const outline = t.outline ? ' stroke="' + esc(n.note.foreground) + '" stroke-width="' + t.outline + '" stroke-linejoin="round"' : '';
      if (t.offsets && t.families) {
        const spans = Array.from(n.note.text).map((ch, i) =>
          `<tspan x="${t.offsets[i]}" font-family="${esc(t.families[i])}">${esc(ch)}</tspan>`
        ).join('');
        return `<text xml:lang="${lang}" transform="translate(${num(n.x + t.x - f.x)} ${num(n.y + t.y - f.y)}) scale(${t.scale})${matrix}"${features}${outline} font-family="${esc(t.family)}" font-size="100" font-weight="${t.weight}" fill="${esc(n.note.foreground)}">${spans}</text>`;
      }
      const positions = t.offsets ? ` x="${t.offsets.join(' ')}"` : '';
      return `<text xml:lang="${lang}"${positions} transform="translate(${num(n.x + t.x - f.x)} ${num(n.y + t.y - f.y)}) scale(${t.scale})${matrix}"${features}${outline} font-family="${esc(t.family)}" font-size="100" font-weight="${t.weight}" fill="${esc(n.note.foreground)}">${esc(n.note.text)}</text>`;
    }
    if (n.note.style === 'textbox') {
      const t = textLayout(n), anchor = { left: 'start', center: 'middle', right: 'end' }[t.align];
      return t.lines.map(line => `<text x="${num(line.x - f.x)}" y="${num(line.y - f.y)}" text-anchor="${anchor}" dominant-baseline="middle" font-weight="${n.note.bold ? 700 : 400}" font-size="${n.note.size}" fill="${t.foreground}" xml:space="preserve">${esc(line.text)}</text>`).join('');
    }
    const { note } = n, x = n.x - f.x, y = n.y - f.y, fold = note.style === 'fold' && !note.collapsed, fill = NS.noteColor(note.color);
    const shape = fold
      ? `<path d="M${num(x)} ${num(y)}h${num(n.w)}v${num(n.h - 22)}l-22 22H${num(x)}Z" fill="${fill}" filter="url(#mkn)"/>`
      : `<rect x="${num(x)}" y="${num(y)}" width="${num(n.w)}" height="${num(n.h)}" rx="4" fill="${fill}" filter="url(#mkn)"/>`;
    let deco = '', text = '';
    if (!note.collapsed) {
      const top = y + NS.NOTE_HEAD;
      if (note.style === 'lined') for (let ly = top + NOTE_LINE; ly < y + n.h - 4; ly += NOTE_LINE) deco += `<rect x="${num(x + NOTE_PAD)}" y="${num(ly)}" width="${num(n.w - NOTE_PAD * 2)}" height="1" fill="#000" fill-opacity=".12"/>`;
      else if (note.style === 'grid') {
        for (let ly = top; ly < y + n.h; ly += 16) deco += `<rect x="${num(x)}" y="${num(ly)}" width="${num(n.w)}" height="1" fill="#000" fill-opacity=".08"/>`;
        for (let lx = x; lx < x + n.w; lx += 16) deco += `<rect x="${num(lx)}" y="${num(top)}" width="1" height="${num(n.h - NS.NOTE_HEAD)}" fill="#000" fill-opacity=".08"/>`;
      }
      text = noteLines(n).map((line, i) => `<text x="${num(x + NOTE_PAD)}" y="${num(top + 2 + NOTE_LINE * i + NOTE_LINE / 2)}" dominant-baseline="middle" font-size="15" fill="#3A3428" xml:space="preserve">${esc(line)}</text>`).join('');
    } else text = `<text x="${num(x + 32)}" y="${num(y + NS.NOTE_HEAD / 2)}" dominant-baseline="middle" font-size="13" font-weight="600" fill="#3A3428">${esc(peek(n))}</text>`;
    let inkSvg = '';
    for (const st of n.ink || []) {
      const ox = st.dx - f.x, oy = st.dy - f.y, look = NS.APPEARANCE[st.tool] || {};
      const opacity = ((st.color & 255) / 255) * (look.alpha ?? 1);
      let d = `M${num(st.polygon[0] + ox)} ${num(st.polygon[1] + oy)}`;
      for (let i = 2; i + 1 < st.polygon.length; i += 2) d += `L${num(st.polygon[i] + ox)} ${num(st.polygon[i + 1] + oy)}`;
      inkSvg += `<path d="${d}Z" fill="${hex(st.color)}"${opacity < 0.999 ? ` fill-opacity="${opacity.toFixed(3)}"` : ''}/>`;
    }
    if (inkSvg) {
      const clip = `mknc${++clipSeq}`;
      deco += `<clipPath id="${clip}"><rect x="${num(x)}" y="${num(y)}" width="${num(n.w)}" height="${num(n.h)}"/></clipPath><g clip-path="url(#${clip})">${inkSvg}</g>`;
    }
    if (fold) deco += `<path d="M${num(x + n.w)} ${num(y + n.h - 22)}h-22v22Z" fill="#000" fill-opacity=".16"/>`;
    const tape = note.style === 'tape' ? `<rect x="${num(x + n.w / 2 - 38)}" y="${num(y - 10)}" width="76" height="22" fill="#fff" fill-opacity=".6" transform="rotate(-3 ${num(x + n.w / 2)} ${num(y)})"/>` : '';
    return `<g font-family="-apple-system, PingFang SC, Microsoft YaHei, sans-serif">${shape}${deco}${text}${tape}</g>`;
  }

  /** 内容范围加留白，取整数像素。 */
  function frame(bounds, margin) {
    const x = Math.floor(bounds.minX - margin), y = Math.floor(bounds.minY - margin);
    return { x, y, w: Math.max(1, Math.ceil(bounds.maxX + margin) - x), h: Math.max(1, Math.ceil(bounds.maxY + margin) - y) };
  }

  const num = v => String(Math.round(v * 100) / 100);
  const hex = color => `#${((color >>> 8) & 0xffffff).toString(16).padStart(6, '0')}`;

  function paintOrder(data) {
    return data.layers || [...data.strokes.map(stroke => ({ stroke })), ...(data.notes || []).map(note => ({ note }))];
  }

  function strokeSvg({ tool, color, polygon }, x, y) {
    const look = NS.APPEARANCE[tool] || {};
    // 颗粒在矢量图里画不出来，按颗粒强度再淡一点近似。
    const opacity = ((color & 255) / 255) * (look.alpha ?? 1) * (look.grain ? 1 - 0.2 * look.grain : 1);
    let d = `M${num(polygon[0] - x)} ${num(polygon[1] - y)}`;
    for (let i = 2; i + 1 < polygon.length; i += 2) d += `L${num(polygon[i] - x)} ${num(polygon[i + 1] - y)}`;
    const blend = look.blend ? ` style="mix-blend-mode:${look.blend}"` : '';
    return `<path d="${d}Z" fill="${hex(color)}"${opacity < 0.999 ? ` fill-opacity="${opacity.toFixed(3)}"` : ''}${blend}/>`;
  }

  function mindMapSvg(map, f) {
    const edges = map.edges.map(e => `<path d="${e.d}" stroke="${e.color}"/>`).join('');
    const nodes = map.nodes.map(({ node, lines, fill, solid, inkTop, header, strokes }) => {
      const clip = `mkmm${++clipSeq}`;
      const rect = `<rect x=".8" y=".8" width="${num(node.w - 1.6)}" height="${num(node.h - 1.6)}" rx="15"`;
      const box = `${rect} fill="${fill}" stroke="${node.color}" stroke-width="1.6" filter="url(#${solid ? 'mkms' : 'mkmc'})"/>`;
      const band = header ? `<rect width="${num(node.w)}" height="${header}" fill="${node.color}"/>` : '';
      const text = lines.map(l => `<text x="16" y="${num(l.y)}" dominant-baseline="middle" font-family="${esc(l.family)}" font-size="${l.size}" font-weight="${l.weight}" fill="${l.color}" xml:space="preserve">${esc(l.text)}</text>`).join('');
      const ink = strokes.map(s => strokeSvg(s, s.ox, s.oy - inkTop)).join('');
      return `<g transform="translate(${num(node.x)} ${num(node.y)})">${box}<clipPath id="${clip}">${rect}/></clipPath><g clip-path="url(#${clip})">${band}${text}${ink}</g></g>`;
    }).join('');
    return `<g transform="translate(${num(-f.x)} ${num(-f.y)})"><g fill="none" stroke-width="2.2" stroke-opacity=".68" stroke-linecap="round">${edges}</g>${nodes}</g>`;
  }

  /** SVG 文本。坐标平移到 (0, 0) 起，单位与画布相同。 */
  function toSvg(data, { margin = 32, background = PAPER } = {}) {
    if (!data.bounds) throw new Error('画布还是空的');
    const f = frame(data.bounds, margin);
    const paths = paintOrder(data).map(layer => {
      if (layer.tape) {
        const { x, y, w, h, color } = layer.tape;
        return `<rect x="${num(x - f.x)}" y="${num(y - f.y)}" width="${w}" height="${h}" fill="${NS.tapeModel.palette[color][0]}"/>`;
      }
      if (layer.note) return noteSvg(layer.note, f);
      if (layer.image) return NS.imageSvg(layer.image.bounds, layer.image.meta, f.x, f.y, layer.image.img);
      if (layer.mindMap) return mindMapSvg(layer.mindMap, f);
      return strokeSvg(layer.stroke, f.x, f.y);
    });
    const back = background ? `<rect width="100%" height="100%" fill="${background}"/>` : '';
    let defs = data.notes?.length ? '<defs><filter id="mkn" x="-10%" y="-10%" width="120%" height="130%"><feDropShadow dx="0" dy="5" stdDeviation="6" flood-color="#3C2D0A" flood-opacity=".16"/></filter></defs>' : '';
    if (data.layers?.some(layer => layer.mindMap)) {
      defs += '<defs><filter id="mkms" x="-30%" y="-50%" width="160%" height="240%"><feDropShadow dx="0" dy="12" stdDeviation="13" flood-color="#0f172a" flood-opacity=".18"/></filter>' +
        '<filter id="mkmc" x="-30%" y="-50%" width="160%" height="240%"><feDropShadow dx="0" dy="7" stdDeviation="10" flood-color="#0f172a" flood-opacity=".07"/></filter></defs>';
    }
    return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${f.w}" height="${f.h}" viewBox="0 0 ${f.w} ${f.h}">${defs}${back}<g>${paths.join('')}</g></svg>\n`;
  }

  function clipPolygon(ctx, points) {
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
    ctx.closePath();
    ctx.clip('evenodd');
  }

  /** 把笔画画到一个 canvas 上：画布坐标 (f.x, f.y) 对到左上角，再按 scale 缩放。 */
  function paint(canvas, data, f, scale, background, clip) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法生成图片，请缩小范围后重试');
    if (background) { ctx.fillStyle = background; ctx.fillRect(0, 0, canvas.width, canvas.height); }
    ctx.setTransform(scale, 0, 0, scale, -f.x * scale, -f.y * scale);
    if (clip) { ctx.save(); clipPolygon(ctx, clip); }
    paintLayers(ctx, data);
    if (clip) ctx.restore();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  function paintLayers(ctx, data) {
    for (const layer of paintOrder(data)) {
      if (layer.tape) {
        const { x, y, w, h, color } = layer.tape;
        ctx.fillStyle = NS.tapeModel.palette[color][0];
        ctx.fillRect(x, y, w, h);
        continue;
      }
      if (layer.note) { paintNote(ctx, layer.note); continue; }
      if (layer.image) { NS.drawCanvasImage(ctx, layer.image.bounds, layer.image.meta, layer.image.img); continue; }
      if (layer.mindMap) { NS.paintMindMap(ctx, layer.mindMap); continue; }
      const { tool, color, polygon } = layer.stroke;
      NS.paintStroke(ctx, NS.polygonPath(polygon), tool, color);
    }
  }

  // 截图保留当前胶带的遮挡与揭晓，制卡和自测版导出的规则不变。
  function paintScreenTapes(ctx, tapes) {
    const counts = new Map();
    for (const t of tapes.items) {
      const page = NS.tapeModel.pageKey(t), index = (counts.get(page) || 0) + 1;
      counts.set(page, index);
      const [fill, ink] = NS.tapeModel.palette[t.color];
      if (tapes.revealed.has(t.id)) {
        ctx.save();
        ctx.setLineDash([4, 3]); ctx.lineWidth = 1.5; ctx.strokeStyle = ink;
        ctx.strokeRect(t.x, t.y, t.w, t.h);
        ctx.restore();
        continue;
      }
      ctx.fillStyle = fill;
      ctx.fillRect(t.x, t.y, t.w, t.h);
      ctx.fillStyle = ink;
      ctx.font = '600 ' + Math.min(18, t.h * .48, t.w * .4) + 'px -apple-system, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(index).padStart(2, '0'), t.x + t.w / 2, t.y + t.h / 2, t.w);
    }
  }

  // 按点击时的世界坐标重绘，保留视口留白和纸纹。只查询包围盒，套索统一在像素层裁剪。
  async function captureScreenshot({ store, ink, canvasId, layout, paper, bounds, polygon, zoom, dpr, desk, tapes, hideAnnotations }) {
    const width = (bounds.maxX - bounds.minX) * zoom, height = (bounds.maxY - bounds.minY) * zoom;
    if (!(width > 0 && height > 0 && Number.isFinite(width * height)) || (polygon && polygon.length < 3)) {
      throw new Error('截图范围太小，请重新圈选');
    }
    const view = { x: -bounds.minX * zoom, y: -bounds.minY * zoom, z: zoom };
    // 大尺寸分屏或选区限制单次离屏分配，编码后立即释放像素缓冲。
    const k = Math.min(dpr, 8192 / Math.max(width, height), Math.sqrt(12e6 / (width * height)));
    const data = await collectStrokes(store, ink, canvasId, layout, { bounds, hideAnnotations });
    const canvas = global.document.createElement('canvas');
    try {
      canvas.width = Math.max(1, Math.round(width * k));
      canvas.height = Math.max(1, Math.round(height * k));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('无法生成截图，请缩小范围后重试');
      if (polygon) {
        ctx.setTransform(k * zoom, 0, 0, k * zoom, k * view.x, k * view.y);
        clipPolygon(ctx, polygon);
        ctx.resetTransform();
      }
      ctx.fillStyle = desk;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      NS.paintPageSurface(ctx, paper, NS.createPages(layout), view, width, height, k);
      paintLayers(ctx, data);
      if (tapes) paintScreenTapes(ctx, tapes);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('生成截图失败，请缩小范围后重试');
      return blob;
    } finally { canvas.width = canvas.height = 0; }
  }

  // 只对制卡快照检查实际像素，排除仅圈到文本框空白或全透明图片的情况。
  function blankRegion(canvas) {
    const ctx = canvas.getContext('2d');
    for (let y = 0; y < canvas.height; y += 128) {
      const { data } = ctx.getImageData(0, y, canvas.width, Math.min(128, canvas.height - y));
      const pixels = new Uint32Array(data.buffer);
      if (pixels.some(pixel => pixel !== pixels[0])) return false;
    }
    return true;
  }

  function corners({ minX, minY, maxX, maxY }) {
    return [{ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }];
  }
  // 只在查看卡片时检查选区。已有笔迹不可变，仅新笔迹需要验证轮廓是否真正穿过套索。
  async function cardRegionChanged(store, info, source) {
    if (!info || info.canvasId !== source?.canvasId || !NS.isCardRegion(source) ||
        (info.generation && source.generation && info.generation !== source.generation) ||
        !Array.isArray(source.elementIds) || !Array.isArray(source.elementVersions)) return false;
    const polygon = source.polygon || corners(source.bounds);
    const rows = await visibleElements(store, info.canvasId, info.layout, { bounds: source.bounds, polygon });
    const ids = new Set(source.elementIds), extra = [];
    let index = 0;
    for (const e of rows) {
      if (e.kind === 'stroke' && !ids.has(e.elementId)) { extra.push(e.payload); continue; }
      if (e.kind !== 'stroke' && e.kind !== NS.NOTE_KIND && e.kind !== NS.IMAGE_KIND && e.kind !== 'mindmap') continue;
      if (source.elementIds[index] !== e.elementId || source.elementVersions[index] !== (e.version || '')) return true;
      index++;
    }
    if (index !== source.elementIds.length) return true;
    for (let i = 0; i < extra.length; i += BATCH) {
      const strokes = await NS.canvasInk().render(extra.slice(i, i + BATCH));
      if (strokes.some(s => s?.polygon?.length >= 6 && NS.intersectsSelection(s.polygon, polygon))) return true;
    }
    return false;
  }

  /** 从已落盘的图文生成独立答案。沿用导出层序，锁定底图可见，隐藏层和交互控件不入图。 */
  async function captureCardRegion({ store, ink, canvasId, layout, bounds, polygon, paintOverlay }) {
    const { minX, minY, maxX, maxY } = bounds || {};
    if (![minX, minY, maxX, maxY].every(Number.isFinite) || minX >= maxX || minY >= maxY ||
        !Number.isFinite((maxX - minX) * (maxY - minY))) throw new Error('请重新圈选制卡区域');
    const clip = polygon ?? corners(bounds);
    if (!Array.isArray(clip) || clip.length < 3 || clip.some(p => !Number.isFinite(p?.x) || !Number.isFinite(p?.y))) throw new Error('请重新圈选制卡区域');
    const data = await collectStrokes(store, ink, canvasId, layout, { bounds, polygon: clip });
    if (!data.layers.length) throw new Error('选区内没有可见内容');
    const canvas = global.document.createElement('canvas');
    const f = frame(bounds, 0);
    const maxBytes = 1024 * 1024, maxSide = 1600, pad = 8;
    // 像素留白固定，缩小照片时从原始内容重绘，避免反复缩放导致文字模糊。
    let scale = Math.min(2, (maxSide - 2 * pad) / Math.max(f.w, f.h), Math.sqrt(1.4e6 / (f.w * f.h)));
    try {
      for (;;) {
        canvas.width = Math.min(maxSide, Math.ceil(f.w * scale) + 2 * pad);
        canvas.height = Math.min(maxSide, Math.ceil(f.h * scale) + 2 * pad);
        paint(canvas, data, { x: f.x - pad / scale, y: f.y - pad / scale }, scale, PAPER, clip);
        if (blankRegion(canvas)) throw new Error('选区内没有可见内容');
        // 每次缩放重试都按本次的实际像素和留白计算遮挡，不能沿用首次生成时的位置。
        paintOverlay?.(canvas, f, scale, pad);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('生成快照失败，请缩小选区后重试');
        if (blob.size <= maxBytes) {
          const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(new Error('读取快照失败，请重新制卡'));
            reader.readAsDataURL(blob);
          });
          return { dataUrl, elementIds: data.layers.map(layer => layer.id), elementVersions: data.layers.map(layer => layer.version || '') };
        }
        scale *= Math.min(.8, Math.sqrt(maxBytes / blob.size));
      }
    } finally {
      canvas.width = canvas.height = 0;
    }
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
      if (background) { const ctx = canvas.getContext('2d'); ctx.fillStyle = background; ctx.fillRect(0, 0, canvas.width, canvas.height); }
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

  /**
   * 导出一张画布：读笔画 → 生成 PNG 或 SVG → 保存。返回 { path, scale }；取消时 path 为 null。
   * 背景用画布纸张的底色；辅助线不导出（导出的是内容，范围按笔迹裁切）。
   */
  async function exportCanvas(store, ink, { canvasId, title, format, paper, layout, withTapes = false }) {
    if (layout?.tapeLayer) {
      layout = { ...layout, tapeLayer: withTapes ? { ...layout.tapeLayer, visible: true } : null };
    }
    const background = paper?.background || PAPER;
    const data = await collectStrokes(store, ink, canvasId, layout, undefined, format);
    if (!data.bounds) throw Object.assign(new Error('画布还是空的，写点什么再导出'), { code: 'EMPTY' });
    let blob, scale = 1;
    if (format === 'svg') blob = new Blob([toSvg(data, { background })], { type: 'image/svg+xml' });
    else if (format === 'png') ({ blob, scale } = await toPng(data, { background }));
    else throw new Error(`不支持的格式：${format}`);
    return { path: await saveExport(store, { title, format, blob }), scale };
  }

  Object.assign(NS, { collectStrokes, toSvg, toPng, drawThumbnail, exportCanvas, captureScreenshot, saveCanvasExport: saveExport,
    captureCardRegion, cardRegionChanged, paintLayerNote, exportFileStem: fileStem });
})(typeof window !== 'undefined' ? window : globalThis);
