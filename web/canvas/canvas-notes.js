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
  const NOTE_KIND = 'note', NOTE_HEAD = 34, NOTE_MIN_W = 160, NOTE_MIN_H = 110, NOTE_KEY = 'memokeep.canvas.note';
  const NOTE_COLORS = [
    { key: 'orange', name: '原浆牛皮', value: '#E2D0B4', fiberDark: 'rgba(105,74,40,0.28)',  fiberMid: 'rgba(145,108,64,0.22)',  fiberLight: 'rgba(255,248,232,0.34)', speck: 'rgba(84,56,28,0.24)' },
    { key: 'gray',   name: '暖宣米白', value: '#F3EBD8', fiberDark: 'rgba(138,112,78,0.20)', fiberMid: 'rgba(176,149,108,0.18)', fiberLight: 'rgba(255,255,250,0.45)', speck: 'rgba(122,94,58,0.18)' },
    { key: 'yellow', name: '麦穗奶油', value: '#F4E4BD', fiberDark: 'rgba(142,102,42,0.22)', fiberMid: 'rgba(182,138,68,0.18)',  fiberLight: 'rgba(255,252,235,0.40)', speck: 'rgba(124,84,30,0.20)' },
    { key: 'green',  name: '桑皮抹茶', value: '#D8DECB', fiberDark: 'rgba(72,90,62,0.22)',   fiberMid: 'rgba(110,126,92,0.20)',  fiberLight: 'rgba(248,252,240,0.36)', speck: 'rgba(64,80,54,0.20)' },
    { key: 'pink',   name: '樱花粉纸', value: '#EED5CD', fiberDark: 'rgba(138,84,74,0.22)',  fiberMid: 'rgba(176,118,108,0.18)', fiberLight: 'rgba(255,246,244,0.38)', speck: 'rgba(124,72,64,0.18)' },
    { key: 'blue',   name: '暮蓝手抄', value: '#D5DFE8', fiberDark: 'rgba(68,88,112,0.22)',  fiberMid: 'rgba(104,126,152,0.18)', fiberLight: 'rgba(246,250,255,0.38)', speck: 'rgba(58,76,98,0.20)' },
    { key: 'purple', name: '丁香绵纸', value: '#E5DEEE', fiberDark: 'rgba(98,80,124,0.22)',  fiberMid: 'rgba(136,116,164,0.18)', fiberLight: 'rgba(252,248,255,0.38)', speck: 'rgba(84,68,108,0.20)' },
  ];
  // 面板主推 4 款手作纸品装订；旧款式继续兼容渲染。
  const ARTISAN_STYLES = [
    { key: 'clip',  name: '黄铜回形针', desc: '叠层手作纸', icon: '📎' },
    { key: 'washi', name: '和纸胶带',   desc: '半透贴顶笺', icon: '🩹' },
    { key: 'torn',  name: '手撕宣纸',   desc: '自然毛边纸', icon: '🌿' },
    { key: 'pin',   name: '复古黄铜钉', desc: '单钉厚卡纸', icon: '📌' },
  ];
  const NOTE_STYLES = [
    ...ARTISAN_STYLES,
    { key: 'binder', name: '活页打孔' }, { key: 'kraft', name: '双角牛皮' },
    { key: 'folder', name: '回形针卡' }, { key: 'plain', name: '经典纯色' },
    { key: 'lined', name: '横线' }, { key: 'grid', name: '方格' },
    { key: 'tape', name: '胶带' }, { key: 'fold', name: '折角' },
  ];
  const notePalette = key => NOTE_COLORS.find(c => c.key === key) || NOTE_COLORS[0];
  const noteColor = key => notePalette(key).value;

  // 程序化手作纤维纸纹理（按纸色懒生成并缓存，离线可用、零外链资源）
  const paperTexCache = new Map();
  function paperRng(seed) {
    let t = seed >>> 0;
    return () => {
      t = (t + 0x6D2B79F5) >>> 0;
      let r = Math.imul(t ^ (t >>> 15), t | 1);
      r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }
  function paperTexture(key) {
    const p = notePalette(key);
    if (paperTexCache.has(p.key)) return paperTexCache.get(p.key);
    if (typeof global.document === 'undefined') return '';
    try {
      const size = 280, c = global.document.createElement('canvas');
      c.width = size; c.height = size;
      const g2 = c.getContext('2d');
      if (!g2) return '';
      let seed = 17;
      for (let i = 0; i < p.key.length; i++) seed = (seed * 31 + p.key.charCodeAt(i)) | 0;
      const rand = paperRng(seed);
      g2.fillStyle = p.value;
      g2.fillRect(0, 0, size, size);
      for (let i = 0; i < 60; i++) {
        const x = rand() * size, y = rand() * size, r = 16 + rand() * 44;
        const grad = g2.createRadialGradient(x, y, 0, x, y, r);
        grad.addColorStop(0, rand() > 0.5 ? 'rgba(255,252,244,0.09)' : 'rgba(92,66,34,0.055)');
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        g2.fillStyle = grad;
        g2.fillRect(x - r, y - r, r * 2, r * 2);
      }
      for (let i = 0; i < 1500; i++) {
        const x = rand() * size, y = rand() * size, w = 0.6 + rand() * 1.1;
        g2.fillStyle = rand() > 0.45 ? 'rgba(95,70,38,0.055)' : 'rgba(255,250,240,0.09)';
        g2.fillRect(x, y, w, w);
      }
      const fibers = (count, stroke, minL, maxL, maxW) => {
        g2.strokeStyle = stroke;
        g2.lineCap = 'round';
        for (let i = 0; i < count; i++) {
          const x = rand() * size, y = rand() * size;
          const len = minL + rand() * (maxL - minL), ang = rand() * Math.PI * 2;
          const bend = (rand() - 0.5) * len * 0.7;
          const ex = x + Math.cos(ang) * len, ey = y + Math.sin(ang) * len;
          const cx = (x + ex) / 2 - Math.sin(ang) * bend, cy = (y + ey) / 2 + Math.cos(ang) * bend;
          g2.lineWidth = 0.35 + rand() * maxW;
          for (const ox of [-size, 0, size]) {
            for (const oy of [-size, 0, size]) {
              if (x + ox < -18 || x + ox > size + 18 || y + oy < -18 || y + oy > size + 18) continue;
              g2.beginPath();
              g2.moveTo(x + ox, y + oy);
              g2.quadraticCurveTo(cx + ox, cy + oy, ex + ox, ey + oy);
              g2.stroke();
            }
          }
        }
      };
      fibers(120, p.fiberLight, 4, 14, 0.55);
      fibers(130, p.fiberMid,   3, 13, 0.65);
      fibers(70,  p.fiberDark,  2, 10, 0.7);
      for (let i = 0; i < 85; i++) {
        const x = rand() * size, y = rand() * size, rx = 0.5 + rand() * 1.3, ry = 0.4 + rand() * 0.8;
        g2.fillStyle = p.speck;
        g2.save(); g2.translate(x, y); g2.rotate(rand() * Math.PI);
        g2.beginPath(); g2.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); g2.fill();
        g2.restore();
      }
      const url = c.toDataURL('image/png');
      paperTexCache.set(p.key, url);
      return url;
    } catch { return ''; }
  }
  const BRASS_CLIP_BACK = '<svg class="mkc-clip-back" viewBox="0 0 46 96" fill="none"><path d="M12 26 L12 16 C12 7.5 18.5 3 24 3 C29.5 3 35 7.5 35 16 L35 30" stroke="#9d7d46" stroke-width="5.2" stroke-linecap="round"/><path d="M12.5 22 L12.5 16 C12.5 8.5 18.5 4.2 24 4.2 C29.2 4.2 34.2 8.2 34.2 16" stroke="rgba(255,244,214,0.48)" stroke-width="1.2" stroke-linecap="round"/></svg>';
  function brassClipFront(id) {
    const gid = 'mkcBrassF_' + String(id || '0').replace(/[^a-zA-Z0-9_-]/g, '');
    return `<svg class="mkc-clip-front" viewBox="0 0 46 96" fill="none"><defs><linearGradient id="${gid}" x1="4" y1="10" x2="42" y2="88" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#6f542b"/><stop offset="22%" stop-color="#ccb078"/><stop offset="48%" stop-color="#7c5e31"/><stop offset="76%" stop-color="#b8985f"/><stop offset="100%" stop-color="#58401e"/></linearGradient></defs><path d="M35 20 L35 72 C35 81.5 28.5 87 22 87 C15.5 87 10 81.5 10 72 L10 38" stroke="url(#${gid})" stroke-width="5.2" stroke-linecap="round"/><path d="M34 22 L34 71.5 C34 80.2 28 85.4 22 85.4 C16 85.4 11 80.2 11 71.5 L11 39" stroke="rgba(255,248,224,0.62)" stroke-width="1.25" stroke-linecap="round"/></svg>`;
  }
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
      /^[\p{Script=Han}\x21-\x7e，。！？、：；（）‘’“”《》【】…—·￥＋－＝×÷±≤≥≠％＃＆＠～｜]{1,32}$/u.test(text) &&
      !/<[^<>]+>/u.test(text);
  }
  function isSymbolText(text) {
    return wordCharacters(text) && text.length <= 3 && !/[\p{Script=Han}A-Za-z0-9]/u.test(text);
  }
  function isNumericText(text) {
    return wordCharacters(text) && /\d/.test(text) && !/[\p{Script=Han}A-Za-z]/u.test(text);
  }
  function isWordText(text) {
    if (!wordCharacters(text) || /^[A-Za-z]$/.test(text)) return false;
    if (!/[\p{Script=Han}A-Za-z0-9]/u.test(text)) return isSymbolText(text);
    return !/^['’]|^-(?!\d)|['’-]$/.test(text);
  }
  const wordSpacing = value => Number.isInteger(value) && value >= -2 && value <= 8 ? value : 0;
  function wordSource(n) {
    const source = n.handwriting;
    // 分段后可能只剩一个字母或标点。跨字连笔无法独立还原时不冒用整词原笔。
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
      return { v: 1, text: String(n.text ?? ''), color: String(n.color || 'orange'), style: String(n.style || 'clip'), lined: !!n.lined, collapsed: !!n.collapsed, w, h, ink, mode: n.mode === 'text' ? 'text' : 'ink' };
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
  // 书法与艺术中文字体常缺少数字/标点字形或设计偏散，统一配对内置霞鹜文楷作为手写数字/标点副字体。
  const artisticFonts = new Set([
    'hand', 'longcang', 'mashanzheng', 'zhimangxing', 'liujianmaocao',
    'yshi', 'datong', 'yisu-huasha', 'yisu-louhen', 'kuaile', 'childfun',
  ]);
  const BOTTOM_PUNCT = /^[。，、.,]+$/;
  const MID_PUNCT = /^[-—·•+=×÷±≤≥≠~～]+$/;
  const SECONDARY_CHAR = /^[0-9，。！？、：；（）‘’“”《》【】…—·￥＋－＝×÷±≤≥≠％＃＆＠～｜!#$%&'()*+,\-./:;<=>?@[\]^_`{|}~]$/;
  function numberStyle(n) {
    const source = n.handwriting;
    // 从中英文切出的数字或标点仍沿用整词字体。没有 style 的旧字也不改变。
    return !!source.style && (source.partial ? source.layout?.numeric === true : isNumericText(n.text) || isSymbolText(n.text));
  }
  function wordFamily(n, numeric = numberStyle(n)) {
    const font = n.handwriting.font;
    return NS.wordFont?.(numeric && artisticFonts.has(font) ? 'wenkai-lite' : font) || 'sans-serif';
  }
  function secondaryFamily(n) {
    const font = n.handwriting.font;
    return artisticFonts.has(font) ? (NS.wordFont?.('wenkai-lite') || 'sans-serif') : null;
  }
  function wordStyle(n, han = /\p{Script=Han}/u.test(n.text)) {
    const numeric = numberStyle(n), family = wordFamily(n, numeric);
    const look = n.handwriting.style, w = look?.weight;
    const outlined = (han || numeric) && Number.isFinite(look?.outline) && look.outline >= 0 && look.outline <= 2.2;
    // 数字符号避免合成粗体堵住字腔，轻描边保留笔压变化。
    const weight = numeric || outlined ? 400 : Number.isInteger(w) && w >= 330 && w <= 700 ? w : n.bold ? 600 : 400;
    const outline = outlined ? look.outline * (numeric ? .3 : 1) : 0;
    return { family, weight, outline, numeric, font: weight + ' 100px ' + family };
  }
  // WebKit 会把字面两侧和到基线的留白一起计入 measureText，尤其影响 1、句点和横线。
  // 只为数字和符号按 100px 的实际墨迹量一次，字体未就绪时不缓存后备字体。
  const numberMetrics = new Map();
  function measureGlyph(text, style) {
    if (!style.numeric || !wordMeasure.canvas || !wordMeasure.getImageData) return wordMeasure.measureText(text);
    const key = style.font + '\n' + text;
    if (numberMetrics.has(key)) return numberMetrics.get(key);
    const dim = wordMeasure.canvas.width, x = 36, y = 134;
    wordMeasure.clearRect(0, 0, dim, dim);
    wordMeasure.fillText(text, x, y);
    let pixels;
    try { pixels = wordMeasure.getImageData(0, 0, dim, dim).data; }
    catch { return wordMeasure.measureText(text); } // 宿主禁止读取像素时保留常规排版。
    let l = dim, r = 0, t = dim, b = 0;
    for (let i = 0; i < dim * dim; i++) {
      if (pixels[4 * i + 3] < 16) continue;
      const col = i % dim, row = Math.floor(i / dim);
      l = Math.min(l, col); r = Math.max(r, col + 1);
      t = Math.min(t, row); b = row + 1;
    }
    if (l >= r || !l || !t || r === dim || b === dim) return wordMeasure.measureText(text);
    const m = { actualBoundingBoxLeft: x - l, actualBoundingBoxRight: r - x,
      actualBoundingBoxAscent: y - t, actualBoundingBoxDescent: b - y, width: r - l };
    if (global.document.fonts?.check?.(style.font, text)) {
      if (numberMetrics.size >= 256) numberMetrics.clear();
      numberMetrics.set(key, m);
    }
    return m;
  }
  function startWordMeasure(font) {
    if (!wordMeasure) {
      const canvas = global.document.createElement('canvas');
      canvas.width = canvas.height = 192;
      wordMeasure = canvas.getContext('2d', { willReadFrequently: true });
    }
    wordMeasure.font = font;
  }
  function wordLayout(n) {
    // 保留分段前的字号、基线与字距，避免重新按剩余文字的宽高拉伸或向左收拢。
    const saved = n.handwriting.partial && n.handwriting.layout;
    if (saved && Array.isArray(saved.offsets) && saved.offsets.length === Array.from(n.text).length &&
        [saved.x, saved.y, saved.scale, saved.ratio, saved.skew, ...saved.offsets].every(Number.isFinite) &&
        saved.scale > 0 && saved.ratio > 0 && saved.ratio <= 1.01 && Math.abs(saved.skew) <= .061) {
      return { ...wordStyle(n, saved.han === true), width: n.w, height: n.h,
        x: saved.x, y: saved.y, scale: saved.scale, offsets: saved.offsets,
        matrix: [saved.ratio, 0, saved.skew, 1, 0, 0], variant: [1, 2].includes(saved.variant) ? saved.variant : 0 };
    }
    const style = wordStyle(n);
    startWordMeasure(style.font);
    // 默认整词排版保留字体连笔。自定义间距按画布单位计算，SVG 和 Canvas 共用字形起点，
    // 不依赖不同 WebView 对 Canvas letterSpacing 的支持。
    const spacing = wordSpacing(n.spacing);
    // 有中文标点或中西文交界时按实际墨迹边缘收紧空白。纯英文沿用字体连字。
    const fit = !!n.handwriting.style;
    const optical = n.handwriting.style && /\p{Script=Han}/u.test(n.text) && /[a-z0-9，。！？、,.!?]/i.test(n.text);
    const secFamily = !style.numeric && fit ? secondaryFamily(n) : null;
    const hasMixedSec = !!secFamily && /\p{Script=Han}/u.test(n.text) && Array.from(n.text).some(ch => SECONDARY_CHAR.test(ch));
    const runs = spacing || optical || style.numeric || hasMixedSec || (fit && /\p{Script=Han}/u.test(n.text)) ? Array.from(n.text) : [n.text];
    const secFont = hasMixedSec ? `400 100px ${secFamily}` : null;
    const runFonts = hasMixedSec ? runs.map(ch => SECONDARY_CHAR.test(ch) ? secFont : style.font) : null;
    const runFamilies = hasMixedSec ? runs.map(ch => SECONDARY_CHAR.test(ch) ? secFamily : style.family) : null;
    const metrics = runs.map((text, i) => {
      if (runFonts) wordMeasure.font = runFonts[i];
      return measureGlyph(text, style);
    });
    if (runFonts) wordMeasure.font = style.font;
    const radius = style.outline / 2;
    const top = Math.max(...metrics.map(m => m.actualBoundingBoxAscent ?? 80)) + radius;
    const bottom = Math.max(...metrics.map(m => m.actualBoundingBoxDescent ?? 20)) + radius;
    const height = Math.max(1, top + bottom);
    const targetH = Number.isFinite(n.size) && n.size > 0 ? n.size : n.h;
    const zero = style.numeric && measureGlyph('0', style);
    const digitHeight = zero ? Math.max(1, (zero.actualBoundingBoxAscent ?? 80) + (zero.actualBoundingBoxDescent ?? 20) + radius * 2) : height;
    const unit = targetH / digitHeight;
    let pen = 0, left = Infinity, right = -Infinity;
    const origins = metrics.map((m, i) => {
      if (i && style.numeric) {
        const gap = Math.max(.06 * digitHeight, .13 * digitHeight + spacing / unit);
        pen = right + (m.actualBoundingBoxLeft ?? 0) + gap;
      } else if (i && optical) {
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
    if (style.numeric) {
      // 数字与独立标点禁止横向压扁，按语义分档控制标点高度与基线位置。
      const symbol = isSymbolText(n.text);
      const isBottom = symbol && BOTTOM_PUNCT.test(n.text);
      const isMid = symbol && MID_PUNCT.test(n.text);
      const capHeight = isBottom ? targetH * .28 : isMid ? targetH * .52 : targetH;
      const capUnit = capHeight / height;
      const sy = symbol
        ? Math.min(n.w / rawW, n.h / height, capUnit, targetH !== n.h ? unit : Infinity)
        : Math.min(unit, n.h / height, n.w / rawW);
      const sx = sy;
      const inkX = (n.w - rawW * sx) / 2;
      const yFactor = isBottom ? .88 : isMid ? .5 : symbol ? .85 : 1;
      const inkY = (n.h - height * sy) * yFactor;
      return { ...style, inkX, inkY, width: rawW * sx, height: height * sy, scale: sy,
        x: inkX - left * sx, y: inkY + top * sy, matrix: [1, 0, 0, 1, 0, 0],
        offsets: runs.length > 1 ? origins : null };
    }
    if (fit) {
      // 新字严格限制在本字区域。优先保持行高，异常狭窄的词等比收小，避免压成一条线。
      const stretch = Number.isFinite(look.stretch) && Math.abs(look.stretch - 1) <= .031 ? look.stretch : 1;
      // 统一字号的中文连笔和单字同高，只在水平方向适配原框。旧词沿用原来的缩放。
      const sy = look.lockHeight === true || /^\p{Script=Han}$/u.test(n.text) ? unit : Math.min(unit, n.w / (.72 * rawW));
      const sx = Math.min(sy, n.w / rawW) * (.985 + .45 * (stretch - 1));
      const width = rawW * sx;
      return { ...style, width, height: height * sy, scale: sy, x: -left * sx, y: n.h - bottom * sy,
        matrix: [sx / sy, 0, -slant * sx / sy, 1, 0, 0], variant: [1, 2].includes(look.variant) ? look.variant : 0,
        offsets: runs.length > 1 ? origins : null,
        ...(runFonts ? { fonts: runFonts, families: runFamilies } : {}) };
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
      const sec = secondaryFamily(n);
      let loaded = false;
      if (fonts && !fonts.check(font, n.text)) {
        await fonts.load(font, n.text);
        loaded = true;
      }
      if (fonts && sec && !fonts.check(`400 100px ${sec}`, '0123456789.,')) {
        await fonts.load(`400 100px ${sec}`, '0123456789.,');
        loaded = true;
      }
      if (loaded) return true;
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
    const minX = element.bounds.minX + (t.inkX || 0), minY = element.bounds.minY + (t.inkY ?? note.h - t.height);
    return { minX, minY, maxX: minX + t.width, maxY: minY + t.height };
  }

  // 橡皮擦和套索共用字形范围。纯英文整词排版用前缀宽度保留字偶间距。
  const glyphBoxes = new WeakMap();
  function glyphsOf(text, t) {
    if (glyphBoxes.has(t)) return glyphBoxes.get(t);
    startWordMeasure(t.font);
    const sx = t.scale * (t.matrix?.[0] ?? 1), skew = t.scale * (t.matrix?.[2] || 0);
    const r = t.outline / 2;
    let prefix = '';
    const glyphs = Array.from(text, (ch, i) => {
      const m = measureGlyph(ch, t);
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

  // 同一落笔可能保存为多个共用 z 的片段，恢复时只能整笔分配。
  function wordRuns(strokes, glyphs, hits, width) {
    const pens = new Map();
    for (const { z, bounds: b } of strokes) {
      const pen = pens.get(z);
      if (!pen) pens.set(z, { left: b.minX, right: b.maxX });
      else { pen.left = Math.min(pen.left, b.minX); pen.right = Math.max(pen.right, b.maxX); }
    }
    // 原字有宽有窄。能一一对应时沿真实空隙分字，不能时沿用排版比例并拒绝截断连笔。
    const columns = [], spans = [...pens.values()].sort((a, b) => a.left - b.left);
    for (const pen of spans) {
      const last = columns.at(-1);
      if (!last || pen.left > last.right) columns.push({ ...pen });
      else last.right = Math.max(last.right, pen.right);
    }
    const left = columns[0]?.left ?? 0, right = columns.at(-1)?.right ?? 0;
    const edges = [-Infinity];
    for (let i = 1; i < glyphs.length; i++) {
      edges.push(columns.length === glyphs.length ? (columns[i - 1].right + columns[i].left) / 2 :
        left + (right - left) * (glyphs[i - 1].maxX + glyphs[i].minX) / (2 * width));
    }
    edges.push(Infinity);
    // 仅被选区切开的连笔组无法独立恢复。同侧相邻的独立字仍需保留原迹。
    const split = Array(hits.length).fill(false);
    for (let start = 0, end = 1; end <= hits.length; end++) {
      if (spans.some(p => p.left < edges[end] && p.right > edges[end])) continue;
      if (hits.slice(start, end).some(hit => hit !== hits[start])) split.fill(true, start, end);
      start = end;
    }
    const runs = [];
    for (let i = 0; i < glyphs.length;) {
      const start = i++;
      while (i < glyphs.length && hits[i] === hits[start] && split[i] === split[start]) i++;
      const original = split[start] ? [] : strokes.filter(({ z }) => {
        const pen = pens.get(z);
        return pen.left >= edges[start] && pen.left < edges[i] && pen.right <= edges[i];
      });
      runs.push({ start, end: i, strokes: original });
    }
    return runs;
  }

  // 只生成临时片段，实际编辑时才替换原件。全选沿用原件，保留连笔原迹和整词候选。
  function partitionWord(entry, hit, erase = false) {
    const { element, note } = entry, { minX: x, minY: y } = element.bounds;
    const single = Array.from(note.text).length === 1;
    // 橡皮可用整词相交粗筛。套索判断字形中心，整词中心在圈外时也可能选中部分字。
    if ((erase || single) && !hit(wordBounds(entry))) return null;
    if (single) return { picked: [entry], kept: [] };
    const t = displayWordLayout(note), glyphs = glyphsOf(note.text, t);
    const hits = glyphs.map(g => hit({ minX: x + g.minX, minY: y + g.minY, maxX: x + g.maxX, maxY: y + g.maxY }));
    if (!hits.some(Boolean)) return null;
    if (hits.every(Boolean)) return { picked: [entry], kept: [] };
    const picked = [], kept = [], { handwriting: source } = note;
    for (const { start, end, strokes } of wordRuns(source.strokes, glyphs, hits, t.numeric ? note.w : t.width)) {
      if (erase && hits[start]) continue;
      const run = glyphs.slice(start, end);
      const left = Math.min(...run.map(g => g.minX)), right = Math.max(...run.map(g => g.maxX));
      const top = Math.min(...run.map(g => g.minY)), bottom = Math.max(...run.map(g => g.maxY));
      if (!(right > left && bottom > top)) return null;
      const ratio = t.matrix?.[0] ?? 1, offset = run[0].offset;
      const layout = { x: t.x + t.scale * ratio * offset - left, y: t.y - top, scale: t.scale,
        ratio, skew: t.matrix?.[2] || 0, variant: t.variant, han: source.layout?.han ?? /\p{Script=Han}/u.test(note.text),
        ...(t.numeric ? { numeric: true } : {}), offsets: run.map(g => g.offset - offset) };
      const part = { ...note, text: run.map(g => g.ch).join(''), w: right - left, h: bottom - top,
        handwriting: { font: source.font, style: source.style, partial: true, layout, strokes } };
      const bounds = { minX: x + left, minY: y + top, maxX: x + right, maxY: y + bottom };
      const target = hits[start] ? picked : kept;
      target.push({ note: part, element: { ...element, bounds, payload: enc.encode(JSON.stringify(part)) } });
    }
    return { picked, kept };
  }

  // null 表示没有命中，空数组表示整词擦完。
  function eraseWord(entry, hit) {
    return partitionWord(entry, hit, true)?.kept ?? null;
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
      const w = 264, h = 196;
      const c = ctx.toWorld({ x: ctx.width / 2, y: ctx.height / 2 });
      const n = ctx.visible.filter(e => e.note).length % 6;
      const minX = c.x - w / 2 + n * 18, minY = c.y - h / 2 + n * 18;
      // 默认手写；要打字点标题栏上的「T」。
      const note = { v: 1, text: '', color: lastLook.color || 'orange', style: lastLook.style || 'clip', lined: !!lastLook.lined, collapsed: false, w, h, ink: [], mode: 'ink' };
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
      // 字形已绘入干墨层。点击区只需二维定位，避免 WebKit 首次缩小时为整板透明按钮分配合成图层。
      if (words !== layer) words.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`;
      if (preview && inkCanvas.width) {
        const s = view.z / preview.view.z;
        inkCanvas.style.transform = `translate(${view.x - preview.view.x * s}px, ${view.y - preview.view.y * s}px) scale(${s})`;
      }
    }
    function render() {
      const released = !!preview;
      if (preview) { preview = null; inkCanvas.style.transform = ''; }
      move();
      renderNotes(ctx.visible, released);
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
      if (noteEls.size || waitingWords.size || inkCanvas.width) move();
    }
    // 字形已经画进墨层。缩小时分帧挂载新进入的透明按钮，避免一次布局整板文字。
    const waitingWords = new Map();
    let wordFrame = null;
    // 套索点选、搜索定位可直接取到尚未轮到的字。
    function noteElement(id) {
      const entry = waitingWords.get(id);
      if (!entry) return noteEls.get(id);
      waitingWords.delete(id);
      const el = buildWord(id);
      noteEls.set(id, el);
      rendered.set(el, entry);
      el.disabled = ctx.readOnly;
      renderWord(el, entry);
      words.appendChild(el);
      return el;
    }
    function mountWords() {
      wordFrame = null;
      if (preview) return;
      let count = 0;
      for (const id of waitingWords.keys()) {
        noteElement(id);
        if (++count === 96) break;
      }
      if (waitingWords.size) wordFrame = requestAnimationFrame(mountWords);
    }
    function renderNotes(entries, released = false) {
      const seen = new Set();
      waitingWords.clear();
      for (const entry of entries) {
        if (!entry.note || (ctx.layers && !ctx.layers.canEdit(entry.element))) continue;
        const id = entry.element.elementId, n = entry.note, b = entry.element.bounds;
        seen.add(id);
        let el = noteEls.get(id);
        // 跨预取边界时仅挂载新进入的项。常规渲染仍负责撤销拖拽中的临时样式。
        if (preview && el && rendered.get(el) === entry) continue;
        if (el && !!n.handwriting !== (el.dataset.note === 'word')) {
          el.remove(); noteEls.delete(id); el = null;
        }
        if (!el && n.handwriting) {
          waitingWords.set(id, entry);
          if (ctx.view.z >= 1 && !released) noteElement(id);
          continue;
        }
        if (!el) { el = build(id); noteEls.set(id, el); layer.appendChild(el); }
        const previous = rendered.get(el);
        rendered.set(el, entry);
        if (n.handwriting) {
          if (el.disabled !== ctx.readOnly) el.disabled = ctx.readOnly;
          if (!previous || previous.element.version !== entry.element.version) renderWord(el, entry);
          continue;
        }
        const styleKey = n.style === 'textbox' || NOTE_STYLES.some(s => s.key === n.style) ? n.style : 'clip';
        el.className = `mkc-note mkc-note-${styleKey}${n.lined ? ' mkc-note-is-lined' : ''}${n.collapsed ? ' collapsed' : ''}`;
        const tex = styleKey === 'textbox' ? '' : paperTexture(n.color);
        el.style.cssText = `left:${b.minX}px;top:${b.minY}px;width:${n.w}px;height:${n.collapsed ? NOTE_HEAD : n.h}px;--mkc-note:${noteColor(n.color)}${tex ? `;--mkc-paper:url("${tex}")` : ''}`;
        const ornBack = el.querySelector('.mkc-note-orn-back'), ornFront = el.querySelector('.mkc-note-orn-front');
        if (ornBack && ornFront && el.dataset.orn !== styleKey) {
          el.dataset.orn = styleKey;
          if (styleKey === 'clip' || styleKey === 'folder') {
            ornBack.innerHTML = BRASS_CLIP_BACK;
            ornFront.innerHTML = brassClipFront(id);
          } else if (styleKey === 'washi') {
            ornBack.innerHTML = '';
            ornFront.innerHTML = '<div class="mkc-washi-strip"></div>';
          } else if (styleKey === 'pin') {
            ornBack.innerHTML = '';
            ornFront.innerHTML = '<div class="mkc-brass-pin"></div>';
          } else {
            ornBack.innerHTML = '';
            ornFront.innerHTML = '';
          }
        }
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
      // 捏合时只移动已有的透明点击层，不增删文字节点。松手按最终视口补齐。
      for (const [id, el] of noteEls) {
        if (seen.has(id) || (preview && words !== layer && el.dataset.note === 'word')) continue;
        el.remove(); noteEls.delete(id);
      }
      if (waitingWords.size && wordFrame === null && !preview) mountWords();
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
      el.innerHTML = `<div class="mkc-note-stack mkc-note-stack-2" aria-hidden="true"></div><div class="mkc-note-stack mkc-note-stack-1" aria-hidden="true"></div><div class="mkc-note-orn-back" aria-hidden="true"></div><div class="mkc-note-sheet"><div class="mkc-note-head"><button data-note="fold" aria-label="收起或展开"><svg viewBox="0 0 12 12"><path d="M3 4.5l3 3 3-3"/></svg></button><span class="mkc-note-peek"></span><button data-note="mode" aria-label="手写或打字">${TEXT_ICON}</button><button data-note="menu" aria-label="样式">⋯</button></div>
        <textarea placeholder="写点什么…" spellcheck="false"></textarea><span class="mkc-note-resize"></span></div><div class="mkc-note-orn-front" aria-hidden="true"></div>`;
      return el;
    }
    function editableNote(id) {
      const entry = cache.get(id);
      return entry && (!ctx.layers || ctx.layers.canEdit(entry.element)) ? entry : null;
    }
    // 抬笔后才判断补笔。只接受重心在单字内部的笔画，贴边续写、跨字和整词都不覆盖旧字。
    function rewriteTarget(raw) {
      if (!noteEls.size && !waitingWords.size) return;
      let x0 = raw[0], y0 = raw[1], x1 = x0, y1 = y0;
      for (let i = 6; i < raw.length; i += 6) {
        x0 = Math.min(x0, raw[i]); x1 = Math.max(x1, raw[i]);
        y0 = Math.min(y0, raw[i + 1]); y1 = Math.max(y1, raw[i + 1]);
      }
      const x = (x0 + x1) / 2, y = (y0 + y1) / 2;
      const ids = waitingWords.size ? [...noteEls.keys(), ...waitingWords.keys()] : noteEls.keys();
      for (const id of ids) {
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
      // 美化后的手写字不再由套索点击弹出候选改字框，避免遮挡与误触。
      if (b.dataset.note === 'word') return;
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
    // 颜色、样式、横线、删除。最近一次选的款式用于下一张新便利贴。
    let lastLook = { color: 'orange', style: 'clip', lined: false, ...ctx.readJson(NOTE_KEY, {}) };
    if (!ARTISAN_STYLES.some(s => s.key === lastLook.style)) lastLook.style = 'clip';
    function renderStagePreview(colorKey, styleKey, lined) {
      const tex = paperTexture(colorKey), bg = tex ? `background-image:url("${tex}")` : `background:${noteColor(colorKey)}`;
      const showBack = styleKey === 'clip' || styleKey === 'pin';
      const orn = styleKey === 'clip'
        ? '<svg class="mkc-stage-clip" viewBox="0 0 46 96" fill="none"><path d="M12 22 L12 16 C12 7.5 18.5 3 24 3 C29.5 3 35 7.5 35 16 L35 72 C35 81.5 28.5 87 22 87 C15.5 87 10 81.5 10 72 L10 38" stroke="#c3a164" stroke-width="5.5" stroke-linecap="round"/></svg>'
        : styleKey === 'washi' ? '<div class="mkc-stage-washi"></div>'
        : styleKey === 'pin' ? '<div class="mkc-stage-pin"></div>' : '';
      return `<div class="mkc-note-stage"><div class="mkc-stage-card mkc-stage-${styleKey}${lined ? ' is-lined' : ''}">
        ${showBack ? `<div class="mkc-stage-back" style="${bg}"></div>` : ''}
        <div class="mkc-stage-front" style="${bg}"><span>灵感便笺</span><i>手写或打字记录</i></div>
        ${orn}
      </div></div>`;
    }
    function renderArtisanBody({ color, style, lined, isCreate }) {
      const p = notePalette(color);
      const colorAttr = isCreate ? 'data-pick-color' : 'data-color-key';
      const styleAttr = isCreate ? 'data-pick-style' : 'data-style-key';
      const linedAttr = isCreate ? 'data-pick-lined' : 'data-lined-key';
      return `${renderStagePreview(color, style, lined)}
        <div class="mkc-note-sec">
          <div class="mkc-note-label"><span>手作纸色</span><b>${p.name}</b></div>
          <div class="mkc-note-colors">${NOTE_COLORS.map(c => {
            const t = paperTexture(c.key);
            return `<button type="button" class="${c.key === p.key ? 'on' : ''}" ${colorAttr}="${c.key}" title="${c.name}" style="background-color:${c.value}${t ? `;background-image:url('${t}')` : ''}"></button>`;
          }).join('')}</div>
        </div>
        <div class="mkc-note-sec">
          <div class="mkc-note-label"><span>纸品装订</span></div>
          <div class="mkc-note-styles">${ARTISAN_STYLES.map(st => `<button type="button" class="${st.key === style ? 'on' : ''}" ${styleAttr}="${st.key}"><span class="mkc-style-ico">${st.icon}</span><span class="mkc-style-txt"><strong>${st.name}</strong><small>${st.desc}</small></span></button>`).join('')}</div>
        </div>
        <div class="mkc-note-line-row">
          <span>纸面格线</span>
          <div class="mkc-note-line-seg">
            <button type="button" class="${!lined ? 'on' : ''}" ${linedAttr}="0">素面纤维</button>
            <button type="button" class="${lined ? 'on' : ''}" ${linedAttr}="1">细横线</button>
          </div>
        </div>`;
    }
    const menu = document.createElement('div');
    menu.className = 'mkc-pop mkc-note-pop';
    root.appendChild(menu);
    function select(id) {
      const el = noteElement(id);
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
      } else menu.innerHTML = `<div class="mkc-note-pop-hd"><h3 class="mkc-pop-title">手作便利贴</h3></div>
        ${renderArtisanBody({ color: n.color, style: ARTISAN_STYLES.some(s => s.key === n.style) ? n.style : 'clip', lined: !!n.lined, isCreate: false })}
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
      menu.style.left = `${x}px`;
      menu.style.top = `${cardRect.top - r.top}px`;
      if (ctx.clampPop) ctx.clampPop(menu);
      else menu.style.top = `${Math.min(ctx.height - menu.offsetHeight - 12, Math.max(12, cardRect.top - r.top))}px`;
    }
    let lastAnchorBtn = null;
    function renderCreatePicker() {
      const curColor = lastLook.color || 'orange';
      const curStyle = ARTISAN_STYLES.some(s => s.key === lastLook.style) ? lastLook.style : 'clip';
      const curLined = !!lastLook.lined;
      lastLook = { color: curColor, style: curStyle, lined: curLined };
      menu.innerHTML = `<div class="mkc-note-pop-hd"><h3 class="mkc-pop-title">手作便利贴</h3><span class="mkc-note-pop-sub">纤维纸肌理 · 真实装订</span></div>
        ${renderArtisanBody({ color: curColor, style: curStyle, lined: curLined, isCreate: true })}
        <button type="button" class="mkc-note-create-cta" data-pick-confirm>＋ 贴一张到画布</button>`;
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
      menu.style.left = `${b.right - r.left + 12}px`;
      menu.style.top = `${b.top - r.top}px`;
      if (ctx.clampPop) ctx.clampPop(menu);
      else {
        menu.style.left = `${Math.min(ctx.width - menu.offsetWidth - 12, Math.max(12, b.right - r.left + 12))}px`;
        menu.style.top = `${Math.min(ctx.height - menu.offsetHeight - 12, Math.max(12, b.top - r.top))}px`;
      }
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
        if (b.dataset.pickLined != null) { lastLook.lined = b.dataset.pickLined === '1'; ctx.writeJson(NOTE_KEY, lastLook); renderCreatePicker(); return; }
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
      if (b.dataset.linedKey != null) next.lined = b.dataset.linedKey === '1';
      lastLook = { color: next.color, style: next.style, lined: !!next.lined };
      ctx.writeJson(NOTE_KEY, lastLook);
      writeNote(entry, next, { immediate: true });
      openMenu(entry.element.elementId, noteEls.get(entry.element.elementId).querySelector('[data-note="menu"]'));
    });

    return {
      canvas: inkCanvas,
      create, openCreatePicker, createText, render, select, noteElement, wordBounds, rewriteTarget, moveGesture, paintInk, addInk, invertInk, flushErase, endErase,
      /** 把还在等合并的便利贴修改立即排进写入队列（切换画布、关闭前）。 */
      forget, pendingIds: () => pending.keys(),
      get pendingCount() { return pending.size; },
      flush() { for (const id of pending.keys()) save(id); },
      destroy() {
        disposed = true;
        if (wordFrame !== null) cancelAnimationFrame(wordFrame);
        waitingWords.clear();
        inkFrame = null;
        inkCache.clear();
        for (const edit of pending.values()) clearTimeout(edit.timer);
        pending.clear();
      },
    };
  }

  Object.assign(NS, { NOTE_KIND, NOTE_HEAD, MAX_WORD_STROKES, NOTE_COLORS, NOTE_STYLES, noteColor, readNote, isWordText, isSymbolText, isNumericText, makeWordEntry, wordLayout, displayWordLayout, wordBounds, loadWordFont,
    partitionWord, eraseWord, appendNoteInk, noteInkBytes: fromB64, noteInkBase64: toB64, mountNotes });
})(typeof window !== 'undefined' ? window : globalThis);
