// 便利贴（普通脚本，挂在 window.MemoKeepCanvas）：数据格式定义，以及编辑器里的便利贴图层。
//
// 元素类型 note，payload 为 UTF-8 JSON：{ v, text, color, style, collapsed, w, h, ink, mode }；位置取包围盒左上角。
// 便利贴画在一层 DOM 上（随视图平移缩放），始终在笔迹上面。移动、改字、改样式用 update 操作，
// 新增和删除进撤销栈；改字等修改不进撤销栈。
// 导出和缩略图（canvas-export.js）按这里的定义画便利贴。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});
  const enc = new TextEncoder();

  // 颜色与样式：键名写进数据，名称和色值只影响显示。
  const NOTE_KIND = 'note', NOTE_HEAD = 34, NOTE_MIN_W = 140, NOTE_MIN_H = 100, NOTE_KEY = 'memokeep.canvas.note';
  const NOTE_COLORS = [
    { key: 'yellow', name: '奶油黄', value: '#FDF3C7' }, { key: 'orange', name: '复古牛皮', value: '#D8C09E' },
    { key: 'pink', name: '蜜桃粉', value: '#F6D5CF' }, { key: 'purple', name: '丁香紫', value: '#E9E2F6' },
    { key: 'blue', name: '雾霾蓝', value: '#DCE8F4' }, { key: 'green', name: '鼠尾草绿', value: '#DCE3D2' },
    { key: 'gray', name: '暖宣白', value: '#F7F1E3' },
  ];
  const NOTE_STYLES = [
    { key: 'torn', name: '手撕宣纸' }, { key: 'binder', name: '活页打孔' },
    { key: 'kraft', name: '双角牛皮' }, { key: 'folder', name: '回形针卡' },
    { key: 'washi', name: '和纸胶带' },
    { key: 'plain', name: '经典纯色' }, { key: 'lined', name: '横线' },
    { key: 'grid', name: '方格' }, { key: 'tape', name: '胶带' }, { key: 'fold', name: '折角' },
  ];
  const noteColor = key => (NOTE_COLORS.find(c => c.key === key) || NOTE_COLORS[0]).value;
  function textFormat(n) {
    return { size: Math.max(10, Math.min(96, Number(n.size) || 20)),
      foreground: typeof n.foreground === 'string' && /^#[0-9a-f]{6}$/i.test(n.foreground) ? n.foreground : '#252a36',
      bold: !!n.bold, align: ['left', 'center', 'right'].includes(n.align) ? n.align : 'left' };
  }
  // 识别词复用文本框格式。原迹必须整批有效，避免损坏时只还原一部分笔画。
  const MAX_WORD_STROKES = 64;
  // 转换与重开共用字符范围，避免混排结果重开后退化为无法还原的普通文本框。
  function wordCharacters(text) {
    return typeof text === 'string' && text.length <= 64 &&
      /^[\p{Script=Han}A-Za-z0-9，。！？、：；（）,.!?:;()'’%-]{1,32}$/u.test(text);
  }
  function isWordText(text) {
    return wordCharacters(text) && /[\p{Script=Han}A-Za-z0-9]/u.test(text) && !/^[A-Za-z]$/.test(text) &&
      !/^['’-]|['’-]$/.test(text);
  }
  const wordSpacing = value => Number.isInteger(value) && value >= -2 && value <= 8 ? value : 0;
  function wordSource(n) {
    const source = n.handwriting;
    // 擦除后可能只剩一个字母或标点。跨字连笔无法独立还原时不冒用整词原笔。
    const partial = source?.partial === true;
    if (!source || typeof source.font !== 'string' || !source.font || source.font.length > 80 ||
        !(partial ? wordCharacters(n.text) : isWordText(n.text)) ||
        ![n.w, n.h].every(v => Number.isFinite(v) && v > 0) ||
        !Array.isArray(source.strokes) || (!partial && !source.strokes.length) || source.strokes.length > MAX_WORD_STROKES) return null;
    for (const s of source.strokes) {
      const b = s?.bounds;
      if (!b || ![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite) || b.minX > b.maxX || b.minY > b.maxY ||
          typeof s.z !== 'string' || !s.z || typeof s.b !== 'string' || s.b.length < 28 || s.b.length % 4 ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(s.b)) return null;
    }
    return source;
  }
  function readNote(element) {
    try {
      const n = JSON.parse(new TextDecoder().decode(element.payload));
      const w = Math.max(NOTE_MIN_W, Number(n.w) || 220), h = Math.max(NOTE_MIN_H, Number(n.h) || 200);
      // ink：便利贴里的手写笔画，b 为笔迹二进制（base64，世界坐标），ox/oy 为写下时便利贴左上角；
      // 便利贴移动后按当前位置与 ox/oy 的差平移显示，不用改写笔画。mode：ink 用笔写 / text 用键盘打字。
      const ink = Array.isArray(n.ink) ? n.ink.filter(s => s && typeof s.b === 'string' && Number.isFinite(s.ox) && Number.isFinite(s.oy)) : [];
      if (n.style === 'textbox') {
        const handwriting = wordSource(n);
        return { v: 1, text: String(n.text ?? ''), style: 'textbox', mode: 'text',
          collapsed: false, w, h, ink: [], ...textFormat(n),
          ...(handwriting ? { handwriting, w: n.w, h: n.h, spacing: wordSpacing(n.spacing), size: Number.isFinite(n.size) && n.size > 0 ? n.size : n.h } : {}) };
      }
      return { v: 1, text: String(n.text ?? ''), color: String(n.color || 'yellow'), style: String(n.style || 'plain'), collapsed: !!n.collapsed, w, h, ink, mode: n.mode === 'text' ? 'text' : 'ink' };
    } catch { return null; }
  }
  const toB64 = bytes => { let t = ''; for (let i = 0; i < bytes.length; i += 0x8000) t += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(t); };
  // 和重开画布共用校验，避免为校验再解码一次包含全部原迹的 JSON。
  function makeWordEntry(source, { x, y, w, h }, { text, bold, color, font, size, spacing, style, candidates }) {
    const note = { v: 1, style: 'textbox', text, w, h, size: size > 0 ? size : h, bold: !!bold,
      ...(wordSpacing(spacing) ? { spacing } : {}),
      foreground: '#' + (color >>> 8).toString(16).padStart(6, '0'),
      handwriting: { font, ...(style ? { style } : {}),
        ...(candidates?.length ? { candidates: [...new Set(candidates)].filter(isWordText).slice(0, 5) } : {}),
        strokes: source.map(e => ({ b: toB64(e.payload), z: e.z, bounds: e.bounds })) } };
    if (!wordSource(note)) return null;
    const element = { kind: NOTE_KIND, z: source[0].z, payload: enc.encode(JSON.stringify(note)),
      bounds: { minX: x, minY: y, maxX: x + w, maxY: y + h } };
    return { element, note };
  }
  function appendNoteInk(note, strokes, bounds, strokeId) {
    if (strokeId && note.ink.some(item => item.strokeId === strokeId)) return note;
    const { minX: ox, minY: oy } = bounds;
    return { ...note, ink: note.ink.concat(strokes.map(st => ({ b: toB64(st.bytes), ox, oy, strokeId }))) };
  }
  function fromB64(text) {
    const raw = atob(text), bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }
  // 放大后量字形（包括斜体越过起点的部分和下伸笔画），再等比放回原迹范围。
  // 编辑器、缩略图和导出共用同一套基线和缩放，避免小字号被浏览器舍入。
  let wordMeasure;
  const wordFamily = n => NS.wordFont?.(n.handwriting.font) || 'sans-serif';
  function wordStyle(n, han = /\p{Script=Han}/u.test(n.text)) {
    const family = wordFamily(n);
    const look = n.handwriting.style, w = look?.weight;
    const outlined = han && Number.isFinite(look?.outline) && look.outline >= 0 && look.outline <= 2.2;
    // 中文按常规字重测量和描边，避免浏览器合成粗体与描边叠加。旧字保持原有字重。
    const weight = outlined ? 400 : Number.isInteger(w) && w >= 330 && w <= 700 ? w : n.bold ? 600 : 400;
    return { family, weight, outline: outlined ? look.outline : 0, font: weight + ' 100px ' + family };
  }
  function wordLayout(n) {
    // 保留擦除前的字号、基线与字距，避免重新按剩余文字的宽高拉伸或向左收拢。
    const saved = n.handwriting.partial && n.handwriting.layout;
    if (saved && Array.isArray(saved.offsets) && saved.offsets.length === Array.from(n.text).length &&
        [saved.x, saved.y, saved.scale, saved.ratio, saved.skew, ...saved.offsets].every(Number.isFinite) &&
        saved.scale > 0 && saved.ratio > 0 && saved.ratio <= 1.01 && Math.abs(saved.skew) <= .061) {
      return { ...wordStyle(n, saved.han === true), width: n.w, height: n.h,
        x: saved.x, y: saved.y, scale: saved.scale, offsets: saved.offsets,
        matrix: [saved.ratio, 0, saved.skew, 1, 0, 0], variant: [1, 2].includes(saved.variant) ? saved.variant : 0 };
    }
    const style = wordStyle(n);
    wordMeasure ||= global.document.createElement('canvas').getContext('2d');
    wordMeasure.font = style.font;
    // 默认整词排版保留字体连笔。自定义间距按画布单位计算，SVG 和 Canvas 共用字形起点，
    // 不依赖不同 WebView 对 Canvas letterSpacing 的支持。
    const spacing = wordSpacing(n.spacing);
    // 有中文标点或中西文交界时按实际墨迹边缘收紧空白。纯英文沿用字体连字。
    const fit = !!n.handwriting.style;
    const optical = n.handwriting.style && /\p{Script=Han}/u.test(n.text) && /[a-z0-9，。！？、,.!?]/i.test(n.text);
    const runs = spacing || optical || (fit && /\p{Script=Han}/u.test(n.text)) ? Array.from(n.text) : [n.text];
    const metrics = runs.map(text => wordMeasure.measureText(text));
    const radius = style.outline / 2;
    const top = Math.max(...metrics.map(m => m.actualBoundingBoxAscent ?? 80)) + radius;
    const bottom = Math.max(...metrics.map(m => m.actualBoundingBoxDescent ?? 20)) + radius;
    const height = Math.max(1, top + bottom);
    const targetH = Number.isFinite(n.size) && n.size > 0 ? n.size : n.h;
    const unit = targetH / height;
    let pen = 0, left = Infinity, right = -Infinity;
    const origins = metrics.map((m, i) => {
      if (i && optical) {
        const pad = /[，。！？、,.!?]/.test(runs[i]) ? .05 : .12;
        const edge = right + (m.actualBoundingBoxLeft ?? 0) + height * pad + spacing / unit;
        pen = Math.max(0, Math.min(pen + height * .12, Math.max(pen - height * .42, edge)));
      }
      if (i && fit) pen = Math.max(pen, right + (m.actualBoundingBoxLeft ?? 0) + height * .055);
      const x = pen;
      left = Math.min(left, x - (m.actualBoundingBoxLeft ?? 0));
      right = Math.max(right, x + (m.actualBoundingBoxRight ?? m.width));
      pen += Math.max(0, m.width + spacing / unit);
      return x;
    });
    const look = n.handwriting.style;
    const slant = Number.isFinite(look?.slant) && Math.abs(look.slant) <= .06 && /\p{Script=Han}/u.test(n.text)
      ? look.slant : 0;
    // 字形顶边和底边错开的距离也计入占位，编辑、导出和擦除共用这个包围框。
    left += Math.min(slant * top, -slant * bottom) - radius;
    right += Math.max(slant * top, -slant * bottom) + radius;
    const rawW = Math.max(1, right - left);
    if (fit) {
      // 新字严格限制在本字区域。优先保持行高，异常狭窄的词等比收小，避免压成一条线。
      const stretch = Number.isFinite(look.stretch) && Math.abs(look.stretch - 1) <= .031 ? look.stretch : 1;
      const sy = /^\p{Script=Han}$/u.test(n.text) ? unit : Math.min(unit, n.w / (.72 * rawW));
      const sx = Math.min(sy, n.w / rawW) * (.985 + .45 * (stretch - 1));
      const width = rawW * sx;
      return { ...style, width, height: height * sy, scale: sy, x: -left * sx, y: n.h - bottom * sy,
        matrix: [sx / sy, 0, -slant * sx / sy, 1, 0, 0], variant: [1, 2].includes(look.variant) ? look.variant : 0,
        offsets: runs.length > 1 ? origins : null };
    }
    // 更早版本没有字形参数，沿用已有导出和擦除的测量口径。
    const scale = Math.min(unit, n.w * 1.45 / rawW);
    return { ...style, scale, width: rawW * scale, height: height * scale,
      x: -left * scale, y: n.h - bottom * scale,
      offsets: runs.length > 1 ? origins : null };
  }
  async function loadWordFont(n) {
    try {
      // 内置字体在首次测量后立即检查。等本机字体库期间若刚好加载完成，会缓存后备字体的尺寸。
      if (!NS.hasWordFont?.(n.handwriting.font)) await NS.wordFontsReady;
      const fonts = global.document.fonts, { font } = wordStyle(n);
      if (fonts && !fonts.check(font, n.text)) {
        await fonts.load(font, n.text);
        return true;
      }
    } catch { /* 缺少自定义字体时仍用本机后备字体显示。 */ }
    return false;
  }
  // 同一版字迹的干墨、整板预览和点选范围共用排版。字库就绪后只更新一次。
  const wordLayouts = new WeakMap();
  function displayWordLayout(note, onReady) {
    let state = wordLayouts.get(note);
    if (!state || state.layout.family !== wordFamily(note)) {
      state = { layout: wordLayout(note), waiting: new Set() };
      wordLayouts.set(note, state);
      loadWordFont(note).then(loaded => {
        const callbacks = state.waiting;
        state.waiting = null;
        if (wordLayouts.get(note) !== state || (!loaded && state.layout.family === wordFamily(note))) return;
        state.layout = wordLayout(note);
        for (const notify of callbacks) notify(state.layout);
      });
    }
    if (onReady) state.waiting?.add(onReady);
    return state.layout;
  }
  function wordBounds({ note, element }) {
    const t = displayWordLayout(note);
    const minX = element.bounds.minX, maxY = element.bounds.minY + note.h;
    return { minX, minY: maxY - t.height, maxX: minX + t.width, maxY };
  }

  // 首次擦到整词范围时才拆字测量。纯英文整词排版用前缀宽度保留字偶间距。
  const glyphBoxes = new WeakMap();
  function glyphsOf(text, t) {
    if (glyphBoxes.has(t)) return glyphBoxes.get(t);
    wordMeasure ||= global.document.createElement('canvas').getContext('2d');
    wordMeasure.font = t.font;
    const sx = t.scale * (t.matrix?.[0] ?? 1), skew = t.scale * (t.matrix?.[2] || 0);
    const r = t.outline / 2;
    let prefix = '';
    const glyphs = Array.from(text, (ch, i) => {
      const m = wordMeasure.measureText(ch);
      prefix += ch;
      const offset = t.offsets?.[i] ?? (i ? wordMeasure.measureText(prefix).width - m.width : 0);
      const top = -(m.actualBoundingBoxAscent ?? 80), bottom = m.actualBoundingBoxDescent ?? 20;
      return { ch, offset,
        minX: t.x + sx * (offset - (m.actualBoundingBoxLeft ?? 0) - r) + Math.min(top * skew, bottom * skew),
        maxX: t.x + sx * (offset + (m.actualBoundingBoxRight ?? m.width) + r) + Math.max(top * skew, bottom * skew),
        minY: t.y + t.scale * (top - r), maxY: t.y + t.scale * (bottom + r) };
    });
    glyphBoxes.set(t, glyphs);
    return glyphs;
  }

  // 原笔坐标与排版坐标可不同。只在完整笔画之间分配原迹，穿过切口的连笔留给整步撤销。
  function keptStrokes(strokes, glyphs, start, end, width) {
    if (!strokes.length) return [];
    const left = Math.min(...strokes.map(s => s.bounds.minX));
    const right = Math.max(...strokes.map(s => s.bounds.maxX));
    const edge = i => left + (right - left) * (glyphs[i - 1].maxX + glyphs[i].minX) / (2 * width);
    const lo = start ? edge(start) : -Infinity, hi = end < glyphs.length ? edge(end) : Infinity;
    const kept = strokes.filter(({ bounds: b }) => b.maxX > lo && b.minX < hi);
    return kept.some(({ bounds: b }) => b.minX < lo || b.maxX > hi) ? [] : kept;
  }

  // null 表示没有命中，空数组表示整词擦完。保留的每一段独立占位，空出来的位置可以继续写。
  function eraseWord(entry, hit) {
    const { element, note } = entry, { minX: x, minY: y } = element.bounds;
    if (!hit(wordBounds(entry))) return null;
    if (Array.from(note.text).length === 1) return [];
    const t = displayWordLayout(note), glyphs = glyphsOf(note.text, t);
    const erased = glyphs.map(g => hit({ minX: x + g.minX, minY: y + g.minY, maxX: x + g.maxX, maxY: y + g.maxY }));
    if (!erased.some(Boolean)) return null;
    const result = [], { handwriting: source } = note;
    for (let i = 0; i < glyphs.length;) {
      if (erased[i]) { i++; continue; }
      const start = i;
      while (i < glyphs.length && !erased[i]) i++;
      const run = glyphs.slice(start, i);
      const left = Math.min(...run.map(g => g.minX)), right = Math.max(...run.map(g => g.maxX));
      const top = Math.min(...run.map(g => g.minY)), bottom = Math.max(...run.map(g => g.maxY));
      if (!(right > left && bottom > top)) return null;
      const ratio = t.matrix?.[0] ?? 1, offset = run[0].offset;
      const layout = { x: t.x + t.scale * ratio * offset - left, y: t.y - top, scale: t.scale,
        ratio, skew: t.matrix?.[2] || 0, variant: t.variant, han: source.layout?.han ?? /\p{Script=Han}/u.test(note.text),
        offsets: run.map(g => g.offset - offset) };
      const strokes = keptStrokes(source.strokes, glyphs, start, i, t.width);
      const part = { ...note, text: run.map(g => g.ch).join(''), w: right - left, h: bottom - top,
        handwriting: { font: source.font, style: source.style, partial: true, layout, strokes } };
      const bounds = { minX: x + left, minY: y + top, maxX: x + right, maxY: y + bottom };
      result.push({ note: part, element: { ...element, bounds, payload: enc.encode(JSON.stringify(part)) } });
    }
    return result;
  }
  const TEXT_ICON = '<svg class="mkc-ico" viewBox="0 0 24 24"><path d="M5 6V5h14v1M12 5v14M9 19h6"/></svg>';

  /**
   * 编辑器里的便利贴图层。ctx 由编辑器提供（见 canvas-editor.js 的「模块共用」）：
   * 视图与尺寸、元素缓存、写入队列、撤销记录，以及开始一笔手写（startInk）等。
   */
  function mountNotes(ctx) {
    const { root, cache, ink } = ctx;
    const layer = root.querySelector('.mkc-notes-world');
    const events = layer.parentElement || layer;
    const words = layer.parentElement?.querySelector('.mkc-words-world') || layer;
    const inkCanvas = root.querySelector('.mkc-notes-ink');
    inkCanvas.width = inkCanvas.height = 0;
    // 视口只负责显示。防抖期间持有独立快照，入队后由持久化队列负责重试。
    const noteEls = new Map(), pending = new Map();
    const rendered = new WeakMap();

    function save(id) {
      const edit = pending.get(id);
      if (!edit) return;
      clearTimeout(edit.timer);
      pending.delete(id);
      ctx.enqueue(() => ctx.write([{ op: 'update', element: edit.element, strokeId: edit.strokeId }]));
    }
    function writeNote(entry, note, { immediate = false, strokeId } = {}) {
      const old = entry.element;
      const h = note.collapsed ? NOTE_HEAD : note.h;
      const element = { ...old, payload: enc.encode(JSON.stringify(note)), version: ctx.nextVersion(),
        bounds: { minX: old.bounds.minX, minY: old.bounds.minY, maxX: old.bounds.minX + note.w, maxY: old.bounds.minY + h } };
      return putNote(entry, element, note, { immediate, strokeId });
    }
    function putNote(entry, element, note, { immediate, strokeId }) {
      const next = { element, note };
      ctx.putEntry(next);
      // 便利贴字迹画在单独一层上，内容变了（手写、擦除、撤销）要跟着重画，不能等下一次移动视图。
      render();
      if (note.ink.length || entry.note?.ink?.length) paintInk(strokeId ? entry : null);
      const id = element.elementId;
      clearTimeout(pending.get(id)?.timer);
      pending.set(id, { element, strokeId, timer: immediate ? null : setTimeout(() => save(id), 500) });
      if (immediate) save(id);
      return next;
    }
    function create() {
      const w = 220, h = 200;
      const c = ctx.toWorld({ x: ctx.width / 2, y: ctx.height / 2 });
      const n = ctx.visible.filter(e => e.note).length % 6;
      const minX = c.x - w / 2 + n * 18, minY = c.y - h / 2 + n * 18;
      // 默认手写；要打字点标题栏上的「T」。
      const note = { v: 1, text: '', color: lastLook.color, style: lastLook.style, collapsed: false, w, h, ink: [], mode: 'ink' };
      const element = { elementId: ctx.newId(), kind: NOTE_KIND, z: ctx.nextZ(), bounds: { minX, minY, maxX: minX + w, maxY: minY + h }, payload: enc.encode(JSON.stringify(note)), version: ctx.nextVersion() };
      ctx.enqueue(async () => {
        ctx.addEntries([{ element, note }]);
        ctx.drawDry();
        await ctx.write([{ op: 'add', element }]);
        ctx.record({ added: [element], removed: [] });
      }).then(render);
    }
    function createText({ x, y }, source = {}) {
      const note = { v: 1, style: 'textbox', text: source.text || '', w: source.w || 220, h: source.h || 100,
        collapsed: false, mode: 'text', ink: [], ...textFormat(source) };
      const element = { elementId: ctx.newId(), kind: NOTE_KIND, z: ctx.nextZ(), version: ctx.nextVersion(),
        bounds: { minX: x, minY: y, maxX: x + note.w, maxY: y + note.h }, payload: enc.encode(JSON.stringify(note)) };
      ctx.addEntries([{ element, note }]);
      render();
      ctx.drawDry();
      noteEls.get(element.elementId)?.querySelector('textarea').focus();
      ctx.enqueue(async () => {
        ctx.record({ added: [element], removed: [] });
        await ctx.write([{ op: 'add', element }]);
      });
    }
    function forget(id) {
      clearTimeout(pending.get(id)?.timer);
      pending.delete(id);
    }
    function remove(id) {
      forget(id);
      ctx.enqueue(async () => {
        const entry = cache.get(id);
        if (!entry) return;
        ctx.removeIds([id]);
        ctx.drawDry();
        await ctx.write([{ op: 'delete', elementId: id, version: ctx.nextVersion() }]);
        ctx.record({ added: [], removed: [entry.element] });
      });
    }
    // 外层始终按屏幕裁切，只移动内层世界。对已挂载的文字每帧只更新一次变换。
    let preview = null;
    function move() {
      const { view } = ctx;
      layer.style.transform = `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.z})`;
      // 这里只移动透明点击区。字形始终随普通笔迹绘入干墨层，松手不再切换排版方式。
      if (words !== layer) words.style.transform = layer.style.transform;
      if (preview && inkCanvas.width) {
        const s = view.z / preview.view.z;
        inkCanvas.style.transform = `translate(${view.x - preview.view.x * s}px, ${view.y - preview.view.y * s}px) scale(${s})`;
      }
    }
    function render() {
      if (preview) { preview = null; inkCanvas.style.transform = ''; }
      move();
      renderNotes(ctx.visible);
    }
    function moveGesture(entries) {
      if (entries) {
        // 同一张便签墨迹画布按半分辨率覆盖四周各半屏，不另分配大图。
        const { view, width, height } = ctx;
        const previous = preview?.entries;
        preview = { entries, view: { x: view.x / 2 + width / 4, y: view.y / 2 + height / 4, z: view.z / 2 } };
        if (previous?.length !== entries.length || entries.some((e, i) => e !== previous[i])) renderNotes(entries);
        paintInk();
      }
      if (noteEls.size || inkCanvas.width) move();
    }
    function renderNotes(entries) {
      const seen = new Set();
      for (const entry of entries) {
        if (!entry.note || (ctx.layers && !ctx.layers.canEdit(entry.element))) continue;
        const id = entry.element.elementId, n = entry.note, b = entry.element.bounds;
        seen.add(id);
        let el = noteEls.get(id);
        // 跨预取边界时仅挂载新进入的项。常规渲染仍负责撤销拖拽中的临时样式。
        if (preview && el && rendered.get(el) === entry) continue;
        if (el && !!n.handwriting !== (el.dataset.note === 'word')) { el.remove(); el = null; }
        if (!el) { el = n.handwriting ? buildWord(id) : build(id); noteEls.set(id, el); (n.handwriting ? words : layer).appendChild(el); }
        const previous = rendered.get(el);
        rendered.set(el, entry);
        if (n.handwriting) {
          if (el.disabled !== ctx.readOnly) el.disabled = ctx.readOnly;
          if (!previous || previous.element.version !== entry.element.version) renderWord(el, entry);
          continue;
        }
        el.className = `mkc-note mkc-note-${n.style === 'textbox' || NOTE_STYLES.some(s => s.key === n.style) ? n.style : 'plain'}${n.collapsed ? ' collapsed' : ''}`;
        el.style.cssText = `left:${b.minX}px;top:${b.minY}px;width:${n.w}px;height:${n.collapsed ? NOTE_HEAD : n.h}px;--mkc-note:${noteColor(n.color)}`;
        const ta = el.querySelector('textarea');
        if (document.activeElement !== ta && ta.value !== n.text) ta.value = n.text;
        ta.readOnly = ctx.readOnly;
        if (n.style === 'textbox') {
          ta.style.cssText = `color:${n.foreground};font-size:${n.size}px;font-weight:${n.bold ? 700 : 400};text-align:${n.align};line-height:1.4`;
          ta.setAttribute('aria-label', '画布文本框');
        }
        el.querySelector('.mkc-note-peek').textContent = n.text.split('\n').find(l => l.trim()) || '便利贴';
        el.querySelector('[data-note="fold"]').title = n.collapsed ? '展开' : '收起';
        const modeBtn = el.querySelector('[data-note="mode"]');
        modeBtn.classList.toggle('on', n.mode === 'text');
        modeBtn.title = n.mode === 'ink' ? '改用键盘打字' : '改用笔手写';
        el.classList.toggle('mkc-note-inking', n.mode === 'ink');
        ta.placeholder = n.mode === 'ink' ? (n.ink.length ? '' : '用笔直接写…') : '写点什么…';
        ta.tabIndex = n.mode === 'ink' ? -1 : 0;
      }
      for (const [id, el] of noteEls) if (!seen.has(id)) { el.remove(); noteEls.delete(id); }
    }
    function renderWord(el, { element, note }) {
      const { elementId, version, bounds } = element;
      function place(button, layout) {
        const height = Math.max(note.h, layout.height);
        button.style.left = bounds.minX + 'px';
        button.style.top = bounds.minY + note.h - height + 'px';
        button.style.width = Math.max(note.w, layout.width) + 'px';
        button.style.height = height + 'px';
      }
      const layout = displayWordLayout(note, ready => {
        if (disposed) return;
        const current = noteEls.get(elementId), latest = rendered.get(current);
        if (latest?.note.handwriting && latest.element.version === version) place(current, ready);
      });
      el.setAttribute('aria-label', note.text);
      place(el, layout);
    }
    function buildWord(id) {
      const el = document.createElement('button');
      el.type = 'button';
      el.dataset.id = id;
      el.dataset.note = 'word';
      el.className = 'mkc-note mkc-note-word';
      return el;
    }
    function build(id) {
      const el = document.createElement('div');
      el.dataset.id = id;
      el.innerHTML = `<div class="mkc-note-head"><button data-note="fold" aria-label="收起或展开"><svg viewBox="0 0 12 12"><path d="M3 4.5l3 3 3-3"/></svg></button><span class="mkc-note-peek"></span><button data-note="mode" aria-label="手写或打字">${TEXT_ICON}</button><button data-note="menu" aria-label="样式">⋯</button></div>
        <textarea placeholder="写点什么…" spellcheck="false"></textarea><span class="mkc-note-resize"></span>`;
      return el;
    }
    function editableNote(id) {
      const entry = cache.get(id);
      return entry && (!ctx.layers || ctx.layers.canEdit(entry.element)) ? entry : null;
    }
    // 抬笔后才判断补笔。只接受重心在单字内部的笔画，贴边续写、跨字和整词都不覆盖旧字。
    function rewriteTarget(raw) {
      if (!noteEls.size) return;
      let x0 = raw[0], y0 = raw[1], x1 = x0, y1 = y0;
      for (let i = 6; i < raw.length; i += 6) {
        x0 = Math.min(x0, raw[i]); x1 = Math.max(x1, raw[i]);
        y0 = Math.min(y0, raw[i + 1]); y1 = Math.max(y1, raw[i + 1]);
      }
      const x = (x0 + x1) / 2, y = (y0 + y1) / 2;
      for (const id of noteEls.keys()) {
        const entry = cache.get(id);
        if (!entry?.note?.handwriting || entry.note.text.length > 2) continue;
        const box = entry.element.bounds;
        if (x < box.minX || y > box.maxY || [...entry.note.text].length !== 1) continue;
        const b = wordBounds(entry), dx = (b.maxX - b.minX) * .14, dy = (b.maxY - b.minY) * .14;
        if (x < b.minX + dx || x > b.maxX - dx || y < b.minY + dy || y > b.maxY - dy) continue;
        if (x0 >= b.minX - dx && x1 <= b.maxX + dx && y0 >= b.minY - dy && y1 <= b.maxY + dy && editableNote(id)) return entry;
      }
    }
    const entryOf = el => editableNote(el.closest('.mkc-note')?.dataset.id);
    events.addEventListener('input', e => {
      const entry = entryOf(e.target);
      if (!entry || ctx.readOnly) return;
      const next = { ...entry.note, text: e.target.value };
      if (next.style === 'textbox' && e.target.scrollHeight > e.target.clientHeight) {
        next.h = Math.max(next.h, e.target.scrollHeight + 4);
      }
      writeNote(entry, next);
    });
    events.addEventListener('click', e => {
      const b = e.target.closest('[data-note]'), entry = b && entryOf(b);
      if (!entry || ctx.readOnly) return;
      // Apple Pencil 抬笔后 WebKit 还可能补发 click。只有套索工具允许主动点选改字。
      if (b.dataset.note === 'word') {
        if (ctx.tool === 'lasso') select(entry.element.elementId);
        return;
      }
      if (b.dataset.note === 'fold') writeNote(entry, { ...entry.note, collapsed: !entry.note.collapsed }, { immediate: true });
      else if (b.dataset.note === 'mode') {
        const mode = entry.note.mode === 'ink' ? 'text' : 'ink';
        writeNote(entry, { ...entry.note, mode }, { immediate: true });
        const ta = noteEls.get(entry.element.elementId)?.querySelector('textarea');
        if (mode === 'text') ta?.focus(); else ta?.blur();
        ctx.toast(mode === 'ink' ? '用笔模式：在便利贴里直接手写' : '打字模式：点便利贴输入文字');
      }
      else if (b.dataset.note === 'menu') openMenu(entry.element.elementId, b);
    });

    // 拖标题栏移动，拖右下角改大小；松手时保存。拖动中第二根手指落下（双指缩放）时放回原处，不保存。
    events.addEventListener('pointerdown', e => {
      const el = e.target.closest('.mkc-note');
      if (!el || el.dataset.note === 'word') return;
      e.stopPropagation();
      ctx.closePops();
      const resizing = e.target.closest('.mkc-note-resize'), head = e.target.closest('.mkc-note-head');
      const entry = cache.get(el.dataset.id);
      if (ctx.readOnly || !entry || e.target.closest('button')) return;
      if (!resizing && !head) { startInk(e, entry); return; }
      if (ctx.sessions.has('note-drag')) return;
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch { /* 指针已失效：照样处理后续事件 */ }
      const start = { x: e.clientX, y: e.clientY }, b = { ...entry.element.bounds }, n = entry.note;
      let moved = false, last = start;
      const move = ev => {
        if (ev.pointerId !== e.pointerId) return;
        last = { x: ev.clientX, y: ev.clientY };
        const z = ctx.view.z, dx = (ev.clientX - start.x) / z, dy = (ev.clientY - start.y) / z;
        if (!moved && Math.hypot(dx * z, dy * z) < 3) return;
        moved = true;
        if (resizing) { el.style.width = `${Math.max(NOTE_MIN_W, n.w + dx)}px`; if (!n.collapsed) el.style.height = `${Math.max(NOTE_MIN_H, n.h + dy)}px`; }
        else { el.style.left = `${b.minX + dx}px`; el.style.top = `${b.minY + dy}px`; }
        if (!resizing && n.ink.length) { const live = cache.get(el.dataset.id); if (live) { live.element = { ...live.element, bounds: { ...b, minX: b.minX + dx, minY: b.minY + dy, maxX: b.maxX + dx, maxY: b.maxY + dy } }; ctx.drawDry(); } }
      };
      const detach = () => {
        session.close();
        el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
        el.removeEventListener('lostpointercapture', up);
        try { el.releasePointerCapture(e.pointerId); } catch { /* 捕获已释放 */ }
      };
      const session = ctx.sessions.open('note-drag', () => {
        detach();
        if (!moved) return;
        // 有手写的便利贴会暂时移动缓存中的笔迹。先回滚，再从缓存还原 DOM。
        const live = cache.get(el.dataset.id);
        if (live && !resizing && n.ink.length) live.element = { ...live.element, bounds: b };
        render();
        ctx.drawDry();
      });
      const up = ev => {
        if (ev.pointerId !== e.pointerId) return;
        if (ev.type !== 'pointerup') { session.cancel(); return; }
        detach();
        // 点一下标题栏（没拖动）：选中这张便利贴，弹出颜色、样式和删除。
        if (!moved) { if (head) select(el.dataset.id); return; }
        const z = ctx.view.z, dx = (last.x - start.x) / z, dy = (last.y - start.y) / z;
        const cur = cache.get(el.dataset.id);
        if (!cur) return;
        if (resizing) writeNote(cur, { ...cur.note, w: Math.round(Math.max(NOTE_MIN_W, n.w + dx)), h: n.collapsed ? n.h : Math.round(Math.max(NOTE_MIN_H, n.h + dy)) }, { immediate: true });
        else {
          const minX = b.minX + dx, minY = b.minY + dy;
          const element = { ...cur.element, version: ctx.nextVersion(), bounds: { minX, minY, maxX: minX + (b.maxX - b.minX), maxY: minY + (b.maxY - b.minY) } };
          putNote(cur, element, cur.note, { immediate: true });
        }
      };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
      el.addEventListener('lostpointercapture', up);
    });
    // 在便利贴上滚动也平移、缩放画布（正在编辑的文字超出时除外）。
    events.addEventListener('wheel', e => {
      const ta = e.target.closest('textarea');
      if (ta && ta.scrollHeight > ta.clientHeight && !(e.ctrlKey || e.metaKey)) return;
      ctx.forwardWheel(e);
    }, { passive: false });

    // ---------- 便利贴手写 ----------
    // 用笔模式下，在便利贴正文里落笔就写进这张便利贴；湿墨层临时提到便利贴上面显示正在写的这一笔。
    function startInk(e, entry) {
      const n = entry.note;
      // Apple Pencil 在任何模式下都直接手写；打字模式只影响手指和鼠标（点一下就打字）。
      if (n.style === 'textbox' || n.collapsed || (n.mode !== 'ink' && e.pointerType !== 'pen')) return;
      if (!['pen', 'highlighter', 'eraser'].includes(ctx.tool)) return;
      // 普通电容笔在系统看来就是手指：用笔模式下便利贴正文就是书写区，手指（电容笔）也能写，
      // 不受「手指书写」开关限制；要移动便利贴拖标题栏。手掌照样忽略（startInk 里判断）。
      ctx.startInk(e, entry.element.elementId);
    }
    // iPad Safari：笔点到便利贴上会先触发系统的「随手写」（Scribble，把手写转成文字）、文字选择或滚动，
    // 随后发 pointercancel，这一笔就丢了。笔落在正文、或用笔模式下手指落在正文时，取消触摸的默认行为。
    events.addEventListener('touchstart', e => {
      const el = e.target.closest('.mkc-note');
      if (!el || e.target.closest('.mkc-note-head, .mkc-note-resize')) return;
      const entry = cache.get(el.dataset.id);
      if (!entry || entry.note.collapsed || ctx.readOnly) return;
      const stylus = [...e.changedTouches].some(t => t.touchType === 'stylus');
      if (entry.note.style === 'textbox') return;
      if (stylus || entry.note.mode === 'ink') e.preventDefault();
    }, { passive: false });
    // 指针捕获在 Safari 上不一定能转到湿墨层，便利贴层上收到的后续事件也交给同一套处理。
    for (const type of ['pointermove', 'pointerup', 'pointercancel']) {
      events.addEventListener(type, e => {
        const a = ctx.active;
        if (a?.noteId && e.pointerId === a.id) ctx.forwardPointer(e);
      });
    }
    function addInk({ noteId: id, noteBounds, elementId: strokeId }, entries) {
      const cur = cache.get(id);
      if (!cur || !entries.length) return;
      const before = cur.note.ink;
      const strokes = entries.map(e => ({ bytes: e.element.payload }));
      // 解码期间便签可能已被拖动，笔迹坐标仍以抬笔时的便签原点为准。
      const next = appendNoteInk(cur.note, strokes, noteBounds, strokeId);
      if (next === cur.note) return;
      // 交接前已经解码，直接复用新轮廓，不再异步重放旧笔迹。
      entries.forEach(({ path, tool, color }, i) => inkCache.set(next.ink[before.length + i].b, { path, tool, color }));
      writeNote(cur, next, { immediate: true, strokeId });
      ctx.record({ note: id, ink: before });
    }
    // 撤销便利贴手写：整张便利贴换回之前的笔迹（位置、样式保持当前的）。返回可再次反做的记录。
    function invertInk(entry) {
      const cur = cache.get(entry.note);
      if (!cur) return entry;
      writeNote(cur, { ...cur.note, ink: entry.ink }, { immediate: true });
      return { note: entry.note, ink: cur.note.ink };
    }
    // 便利贴里的擦除：按笔画写下时的位置分组，把橡皮轨迹平移过去交给 Worker，结果替换回便利贴。
    function flushErase(g) {
      if (g.flushing || !g.circles.length) return;
      const { circles, r } = g.takeEraseBatch();
      g.trail.splice(0, circles.length);
      g.trailRadii.splice(0, circles.length / 2);
      const cur = cache.get(g.noteId);
      if (!cur || !cur.note.ink.length) return;
      if (!g.before) g.before = cur.note.ink;
      const { mode } = g.settings, { minX, minY } = cur.element.bounds;
      const strokes = cur.note.ink;
      g.flushing = (async () => {
        const next = strokes.slice();
        const groups = new Map();
        strokes.forEach((st, i) => { const k = `${st.ox},${st.oy}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); });
        const removed = new Set(), added = [];
        for (const idx of groups.values()) {
          const { ox, oy } = strokes[idx[0]], dx = minX - ox, dy = minY - oy;
          const shifted = Float64Array.from(circles, (v, i) => v - (i % 2 ? dy : dx));
          let items = idx.map(i => ({ id: String(i), bytes: fromB64(strokes[i].b) }));
          if (g.hlOnly) {
            const rendered = await ink.render(items.map(item => item.bytes));
            items = items.filter((_, i) => rendered[i]?.tool === NS.TOOL.HIGHLIGHTER);
          }
          if (mode === 'stroke') (await ink.hit(items, shifted, r)).forEach(id => removed.add(Number(id)));
          else for (const ch of await ink.erase(items, shifted, r)) { removed.add(Number(ch.id)); for (const p of ch.pieces) added.push({ b: toB64(p.bytes), ox, oy }); }
        }
        if (!removed.size) return;
        const latest = cache.get(g.noteId);
        if (!latest || latest.note.ink !== strokes) return; // 期间被别的操作改过，放弃这一批
        writeNote(latest, { ...latest.note, ink: next.filter((_, i) => !removed.has(i)).concat(added) });
      })().catch(ctx.fail)
        .finally(() => { g.flushing = null; if (g.circles.length) flushErase(g); });
    }
    async function endErase(g) {
      if (g.lasso && g.lasso.length >= 3) {
        const cur = cache.get(g.noteId);
        if (!cur || !cur.note.ink.length) return;
        const strokes = cur.note.ink;
        const { minX, minY } = cur.element.bounds;
        const rendered = await ink.render(strokes.map(st => fromB64(st.b)));
        const removed = new Set();
        rendered.forEach((r, idx) => {
          if (!r || (g.hlOnly && r.tool !== NS.TOOL.HIGHLIGHTER)) return;
          const dx = minX - strokes[idx].ox, dy = minY - strokes[idx].oy;
          if (NS.intersectsSelection(r.polygon, g.lasso, dx, dy)) removed.add(idx);
        });
        if (!removed.size) return;
        const latest = cache.get(g.noteId);
        if (!latest || latest.note.ink !== strokes) return;
        writeNote(latest, { ...latest.note, ink: strokes.filter((_, i) => !removed.has(i)) }, { immediate: true });
        ctx.record({ note: g.noteId, ink: strokes });
        return;
      }
      while (g.flushing || g.circles.length) { flushErase(g); await g.flushing; }
      const cur = cache.get(g.noteId);
      if (cur && g.before && g.before !== cur.note.ink) {
        writeNote(cur, cur.note, { immediate: true });
        ctx.record({ note: g.noteId, ink: g.before });
      }
    }

    // ---------- 便利贴手写层 ----------
    // 便利贴手写画在便利贴层上面一张整屏 canvas 上，和画布笔迹同样按屏幕分辨率直接画，缩放后也清晰。
    // 每张便利贴的笔迹只画在自己范围内，并扣掉压在它上面的便利贴。
    const inkCache = new Map(); // 笔画 base64 → 渲染好的 { path, tool, color }，各便利贴共用
    const INK_CACHE_LIMIT = 4000;
    let inkPending = false, refreshPending = false, disposed = false;
    async function loadInk(missing) {
      inkPending = true;
      refreshPending = false;
      try {
        const rendered = await ink.render(missing.map(b => {
          try { return fromB64(b); } catch { return new Uint8Array(); } // 单条坏数据交给 Worker 跳过
        }));
        if (disposed) return;
        missing.forEach((key, i) => {
          const r = rendered[i];
          inkCache.set(key, r ? { path: NS.polygonPath(r.polygon), tool: r.tool, color: r.color } : null);
        });
      } catch {
        // 只响应加载期间收到的外部刷新，避免失败自旋，也不能漏掉新视口。
        if (!refreshPending) return;
      } finally { inkPending = false; }
      if (preview) { paintInk(); move(); }
      else if (!root.classList?.contains('mkc-gesturing')) paintInk();
    }
    function prepareInk(notes) {
      const needed = new Set();
      for (const { note } of notes) {
        if (!note.collapsed) for (const st of note.ink) needed.add(st.b);
      }
      // 在屏笔迹超过上限也须保留，避免每次画完又淘汰下一帧必需的轮廓。
      if (inkCache.size > INK_CACHE_LIMIT) for (const key of inkCache.keys()) {
        if (!needed.has(key)) inkCache.delete(key);
        if (inkCache.size <= INK_CACHE_LIMIT) break;
      }
      const missing = [];
      let drawable = false;
      for (const key of needed) {
        if (!inkCache.has(key)) missing.push(key);
        else if (inkCache.get(key)) drawable = true;
      }
      if (missing.length) {
        if (inkPending) refreshPending = true;
        else loadInk(missing);
      }
      return drawable;
    }
    let inkFrame = null;
    function paintInk(appending) {
      if (disposed) return;
      const { dpr, width, height } = ctx;
      const view = preview?.view || ctx.view;
      const all = (preview?.entries || ctx.visible).filter(e => {
        // 文本框和识别词的底色透明，不能把下面便利贴的笔画整块裁掉。
        if (!e.note || e.note.style === 'textbox' || (ctx.layers && !ctx.layers.canEdit(e.element))) return false;
        const b = e.element.bounds;
        return b.maxX * view.z + view.x > 0 && b.minX * view.z + view.x < width &&
          b.maxY * view.z + view.y > 0 && b.minY * view.z + view.y < height;
      });
      const w = Math.round(width * dpr), h = Math.round(height * dpr);
      if (!w || !h || !prepareInk(all)) {
        inkFrame = null;
        if (inkCanvas.width || inkCanvas.height) inkCanvas.width = inkCanvas.height = 0;
        return;
      }
      const resized = inkCanvas.width !== w || inkCanvas.height !== h;
      if (inkCanvas.width !== w) inkCanvas.width = w;
      if (inkCanvas.height !== h) inkCanvas.height = h;
      const nctx = inkCanvas.getContext('2d');
      if (!nctx) return;
      // 仅在视口、位置、遮挡顺序和旧笔迹都与上次一致时追加。拖动和撤销仍按全量结果绘制。
      const id = appending?.element.elementId;
      const append = appending && !resized && !inkPending && inkFrame && dpr === inkFrame.dpr &&
        view.x === inkFrame.x && view.y === inkFrame.y && view.z === inkFrame.z &&
        all.length === inkFrame.elements.length && all.every(({ element }, i) =>
          inkFrame.elements[i] === (element.elementId === id ? appending.element : element));
      inkFrame = { x: view.x, y: view.y, z: view.z, dpr, elements: all.map(e => e.element) };
      if (!resized && !append) {
        nctx.setTransform(1, 0, 0, 1, 0, 0);
        nctx.clearRect(0, 0, w, h);
      }
      for (let i = 0; i < all.length; i++) {
        const e = all[i], { w, h, ink } = e.note;
        if (e.note.collapsed || !ink.length || (append && e.element.elementId !== id)) continue;
        nctx.save();
        nctx.setTransform(dpr * view.z, 0, 0, dpr * view.z, dpr * view.x, dpr * view.y);
        const { minX: x, minY: y } = e.element.bounds;
        nctx.beginPath(); nctx.rect(x, y, w, h); nctx.clip();
        for (let j = i + 1; j < all.length; j++) {
          const { element, note } = all[j], { minX: ox, minY: oy } = element.bounds;
          const ow = note.w, oh = note.collapsed ? NOTE_HEAD : note.h;
          if (ox >= x + w || oy >= y + h || ox + ow <= x || oy + oh <= y) continue;
          nctx.beginPath(); nctx.rect(x - 1, y - 1, w + 2, h + 2); nctx.rect(ox, oy, ow, oh); nctx.clip('evenodd');
        }
        for (let index = append ? appending.note.ink.length : 0; index < ink.length; index++) {
          const st = ink[index];
          const p = inkCache.get(st.b);
          if (!p) continue;
          nctx.save(); nctx.translate(x - st.ox, y - st.oy);
          NS.paintStroke(nctx, p.path, p.tool, p.color);
          nctx.restore();
        }
        nctx.restore();
      }
    }

    // ---------- 样式菜单 ----------
    // 颜色、样式、删除。最近一次选的颜色和样式用于下一张新便利贴。
    let lastLook = { color: 'yellow', style: 'plain', ...ctx.readJson(NOTE_KEY, {}) };
    const menu = document.createElement('div');
    menu.className = 'mkc-pop mkc-note-pop';
    root.appendChild(menu);
    function select(id) {
      const el = noteEls.get(id);
      if (!el) return;
      ctx.onSelect();
      for (const other of noteEls.values()) other.classList.toggle('mkc-note-selected', other === el);
      openMenu(id, el.dataset.note === 'word' ? el : el.querySelector('[data-note="menu"]'));
    }
    function openMenu(id, button) {
      const entry = cache.get(id);
      if (!entry) return;
      const n = entry.note;
      menu.dataset.id = id;
      menu.classList.toggle('mkc-word-pop', !!n.handwriting);
      if (n.handwriting) {
        menu.innerHTML = '<div class="mkc-text-options" data-choices></div>' +
          '<div class="mkc-text-options"><button type="button" data-format="correct">改字</button>' +
          (n.handwriting.strokes.length ? '<button type="button" data-format="restore">恢复原迹</button>' : '') +
          '<button type="button" data-note-delete>删除</button></div>';
        const list = menu.querySelector('[data-choices]');
        for (const value of NS.wordChoices(ctx, entry)) {
          const item = document.createElement('button');
          item.type = 'button'; item.dataset.candidate = value; item.textContent = value;
          list.appendChild(item);
        }
      } else if (n.style === 'textbox') {
        menu.innerHTML = `<h3 class="mkc-pop-title">文本框</h3>
          <div class="mkc-text-options">
          <button data-format="smaller">A−</button><span>${n.size}px</span><button data-format="larger">A＋</button>
          <button data-format="bold" aria-pressed="${n.bold}">加粗</button>
          <input type="color" aria-label="文字颜色" value="${n.foreground}">
          <button data-format="left">左对齐</button><button data-format="center">居中</button><button data-format="right">右对齐</button>
          <button data-format="copy">复制</button><button data-note-delete>删除</button></div>`;
      } else menu.innerHTML = `<h3 class="mkc-pop-title">便利贴</h3>
        <div class="mkc-note-sec">
          <div class="mkc-note-label">颜色</div>
          <div class="mkc-note-colors">${NOTE_COLORS.map(c => `<button type="button" class="${c.key === n.color ? 'on' : ''}" data-color-key="${c.key}" title="${c.name}" style="background:${c.value}"></button>`).join('')}</div>
        </div>
        <div class="mkc-note-sec">
          <div class="mkc-note-label">纸张样式</div>
          <div class="mkc-note-styles">${NOTE_STYLES.map(st => `<button type="button" class="${st.key === n.style ? 'on' : ''}" data-style-key="${st.key}"><span class="mkc-note-swatch mkc-note-${st.key}" style="--mkc-note:${noteColor(n.color)}"></span><span>${st.name}</span></button>`).join('')}</div>
        </div>
        <button type="button" class="mkc-note-delete" data-note-delete><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg><span>删除便利贴</span></button>`;
      const r = root.getBoundingClientRect(), b = button.getBoundingClientRect();
      const cardEl = noteEls.get(id), cardRect = cardEl ? cardEl.getBoundingClientRect() : b;
      delete menu.dataset.mode;
      menu.classList.add('on');
      // 优先贴在便签右侧或左侧，不遮挡便签正文。
      const rightX = cardRect.right - r.left + 12;
      const leftX = cardRect.left - r.left - menu.offsetWidth - 12;
      const x = rightX + menu.offsetWidth <= ctx.width - 12 ? rightX
        : leftX >= 12 ? leftX
        : Math.min(ctx.width - menu.offsetWidth - 12, Math.max(12, b.left - r.left - menu.offsetWidth / 2));
      const y = Math.min(ctx.height - menu.offsetHeight - 12, Math.max(12, cardRect.top - r.top));
      menu.style.left = `${x}px`;
      menu.style.top = `${y}px`;
    }
    let lastAnchorBtn = null;
    function renderCreatePicker() {
      const curColor = lastLook.color || 'gray';
      const curStyle = NOTE_STYLES.some(s => s.key === lastLook.style) ? lastLook.style : 'torn';
      lastLook = { color: curColor, style: curStyle };
      menu.innerHTML = `<h3 class="mkc-pop-title">添加手账便利贴</h3>
        <div class="mkc-note-sec">
          <div class="mkc-note-label">莫兰迪纸色</div>
          <div class="mkc-note-colors">${NOTE_COLORS.map(c => `<button type="button" class="${c.key === curColor ? 'on' : ''}" data-pick-color="${c.key}" title="${c.name}" style="background:${c.value}"></button>`).join('')}</div>
        </div>
        <div class="mkc-note-sec">
          <div class="mkc-note-label">手账款式</div>
          <div class="mkc-note-styles">${NOTE_STYLES.map(st => `<button type="button" class="${st.key === curStyle ? 'on' : ''}" data-pick-style="${st.key}"><span class="mkc-note-swatch mkc-note-${st.key}" style="--mkc-note:${noteColor(curColor)}"></span><span>${st.name}</span></button>`).join('')}</div>
        </div>
        <button type="button" class="mkc-note-create-cta" data-pick-confirm>＋ 放到画布上</button>`;
    }
    function openCreatePicker(anchorBtn) {
      if (ctx.readOnly) return;
      if (menu.classList.contains('on') && menu.dataset.mode === 'create') {
        menu.classList.remove('on');
        delete menu.dataset.mode;
        return;
      }
      ctx.closePops();
      lastAnchorBtn = anchorBtn || lastAnchorBtn;
      menu.dataset.id = '';
      menu.dataset.mode = 'create';
      menu.classList.remove('mkc-word-pop');
      renderCreatePicker();
      menu.classList.add('on');
      const r = root.getBoundingClientRect(), b = lastAnchorBtn ? lastAnchorBtn.getBoundingClientRect() : { right: r.left + 64, top: r.top + 80 };
      menu.style.left = `${Math.min(ctx.width - menu.offsetWidth - 12, Math.max(12, b.right - r.left + 12))}px`;
      menu.style.top = `${Math.min(ctx.height - menu.offsetHeight - 12, Math.max(12, b.top - r.top))}px`;
    }
    menu.addEventListener('change', e => {
      const entry = editableNote(menu.dataset.id);
      if (!ctx.readOnly && entry?.note.style === 'textbox' && e.target.type === 'color')
        writeNote(entry, { ...entry.note, foreground: e.target.value }, { immediate: true });
    });
    menu.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (ctx.readOnly || !b) return;
      if (menu.dataset.mode === 'create') {
        if (b.dataset.pickColor) { lastLook.color = b.dataset.pickColor; ctx.writeJson(NOTE_KEY, lastLook); renderCreatePicker(); return; }
        if (b.dataset.pickStyle) { lastLook.style = b.dataset.pickStyle; ctx.writeJson(NOTE_KEY, lastLook); renderCreatePicker(); return; }
        if (b.dataset.pickConfirm != null) { menu.classList.remove('on'); delete menu.dataset.mode; return create(); }
        return;
      }
      const entry = editableNote(menu.dataset.id);
      if (!entry) return;
      if (b.dataset.noteDelete != null) { menu.classList.remove('on'); remove(entry.element.elementId); return; }
      if (entry.note.handwriting) {
        if (b.dataset.format === 'correct') {
          const row = menu.querySelector('[data-choices]');
          row.innerHTML = '<input aria-label="修正文字" maxlength="64"><button type="button" data-format="confirm">确定</button>';
          const input = row.querySelector('input');
          input.value = entry.note.text;
          input.focus(); input.select();
          input.addEventListener('keydown', ev => {
            if (!ev.isComposing && ev.key === 'Enter') row.querySelector('button').click();
            if (ev.key === 'Escape') ctx.closePops();
          });
          return;
        }
        const value = b.dataset.format === 'confirm' ? menu.querySelector('[data-choices] input').value.trim() : b.dataset.candidate;
        if (value !== undefined && !isWordText(value)) return ctx.toast('请输入有效的单字或词组');
        ctx.closePops();
        if (value !== undefined) return ctx.correctWord(entry, value);
        if (b.dataset.format === 'restore') ctx.restoreWord(entry);
        return;
      }
      const next = { ...entry.note };
      if (next.style === 'textbox') {
        const action = b.dataset.format;
        if (action === 'copy') {
          ctx.closePops();
          const { minX, minY } = entry.element.bounds;
          return createText({ x: minX + 24, y: minY + 24 }, next);
        }
        if (action === 'bold') next.bold = !next.bold;
        if (['left', 'right', 'center'].includes(action)) next.align = action;
        if (action === 'smaller' || action === 'larger') next.size = Math.max(10, Math.min(96, next.size + (action === 'larger' ? 2 : -2)));
        writeNote(entry, next, { immediate: true });
        return openMenu(entry.element.elementId, noteEls.get(entry.element.elementId).querySelector('[data-note="menu"]'));
      }
      if (b.dataset.colorKey) next.color = b.dataset.colorKey;
      if (b.dataset.styleKey) next.style = b.dataset.styleKey;
      lastLook = { color: next.color, style: next.style };
      ctx.writeJson(NOTE_KEY, lastLook);
      writeNote(entry, next, { immediate: true });
      openMenu(entry.element.elementId, noteEls.get(entry.element.elementId).querySelector('[data-note="menu"]'));
    });

    return {
      canvas: inkCanvas,
      create, openCreatePicker, createText, render, select, wordBounds, rewriteTarget, moveGesture, paintInk, addInk, invertInk, flushErase, endErase,
      /** 把还在等合并的便利贴修改立即排进写入队列（切换画布、关闭前）。 */
      forget, pendingIds: () => pending.keys(),
      get pendingCount() { return pending.size; },
      flush() { for (const id of pending.keys()) save(id); },
      destroy() {
        disposed = true;
        inkFrame = null;
        inkCache.clear();
        for (const edit of pending.values()) clearTimeout(edit.timer);
        pending.clear();
      },
    };
  }

  Object.assign(NS, { NOTE_KIND, NOTE_HEAD, MAX_WORD_STROKES, NOTE_COLORS, NOTE_STYLES, noteColor, readNote, isWordText, makeWordEntry, wordLayout, displayWordLayout, wordBounds, loadWordFont,
    eraseWord, appendNoteInk, noteInkBytes: fromB64, noteInkBase64: toB64, mountNotes });
})(typeof window !== 'undefined' ? window : globalThis);
