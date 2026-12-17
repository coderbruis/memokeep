// 无限画布编辑器（普通脚本，挂在 window.MemoKeepCanvas.mountCanvasEditor）。
//
// 分工：主线程只采集输入、画湿墨（正在写的这一笔）；轮廓、提交、渲染、擦除都交给笔迹 Worker（ink-client.js）；
// 数据经 store 读写（内存版 memory-store.js，之后换成 Tauri / iPad 的实现，接口相同）。
//
// - 干墨层：按视口向 store 取元素，Worker 算好轮廓后缓存为 Path2D，平移缩放只重画缓存。
// - 湿墨层：每个事件先画几段直线保证跟手，Worker 返回预览轮廓后换成准确形状；抬笔后等提交完成再换成干墨。
// - 所有修改（提交、擦除、撤销）排成一条队列依次执行，不会交错。
// - 笔画不可变：橡皮擦删除原笔、新增剩下的几段；撤销删除时用新 ID 复制原笔画（已删除的 ID 有墓碑，不能复活）。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});
  const { PEN_TYPES, COLORS, HIGHLIGHTER, TOOL, FLAG, penStyle, rgba, paintStroke, polygonPath, byLayer } = NS;

  const ICON = {
    pen: '<path d="M4 20l4-1 10-10-3-3L5 16l-1 4z"/><path d="M13 7l3 3"/>',
    highlighter: '<path d="M9 15l-3 3v2h4l3-3"/><path d="M9 15l7-10 3 3-7 9z"/><path d="M4 21h16" opacity=".4"/>',
    eraser: '<path d="M16 4l5 5-10 10H6l-3-3z"/><path d="M9 11l5 5M11 19h9"/>',
    lasso: '<ellipse cx="12" cy="9" rx="8" ry="5" stroke-dasharray="3 2.4"/><path d="M8 13.5c-1 2 0 4 2 5"/>',
    text: '<path d="M5 6V5h14v1M12 5v14M9 19h6"/>',
    image: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M20 16l-5-5-8 8"/>',
    shape: '<rect x="3.5" y="12" width="8" height="8" rx="1.5"/><circle cx="16.5" cy="7.5" r="4"/>',
    card: '<rect x="4" y="6" width="13" height="14" rx="2"/><path d="M8 3h10a2 2 0 0 1 2 2v12"/>',
    undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
    redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>',
    finger: '<path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V11"/><path d="M12 10.5V9a1.5 1.5 0 0 1 3 0v2"/><path d="M15 10.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-.5a6 6 0 0 1-5-2.7L4 15a1.5 1.5 0 0 1 2.4-1.8L9 15.5"/>',
    note: '<path d="M5 4h14v11l-5 5H5z"/><path d="M14 20v-5h5"/><path d="M8.5 9h7M8.5 12.5h4"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  };
  const svg = (d, extra = '') => `<svg class="mkc-ico" viewBox="0 0 24 24" ${extra}>${d}</svg>`;
  const GRIP = '<svg viewBox="0 0 10 16" width="10" height="16" fill="currentColor"><circle cx="2.5" cy="3" r="1.4"/><circle cx="7.5" cy="3" r="1.4"/><circle cx="2.5" cy="8" r="1.4"/><circle cx="7.5" cy="8" r="1.4"/><circle cx="2.5" cy="13" r="1.4"/><circle cx="7.5" cy="13" r="1.4"/></svg>';
  const SIZE_STEPS = [0.6, 1, 1.6];

  // 拟物立体笔盒：每支笔默认笔尖朝上（竖排工具栏时旋转 90° 朝右），笔身带圆柱明暗渐变与金属/橡胶质感，色环与笔尖跟随 --mkc-pen。
  const PEN = 'var(--mkc-pen)';
  const penDefs = id => `<defs>
    <linearGradient id="mkc-body-${id}" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#dfe3e8"/><stop offset="30%" stop-color="#ffffff"/><stop offset="72%" stop-color="#f3f5f8"/><stop offset="100%" stop-color="#c9cfd8"/>
    </linearGradient>
    <linearGradient id="mkc-metal-${id}" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#8b929c"/><stop offset="36%" stop-color="#e8ecf2"/><stop offset="66%" stop-color="#9ca3af"/><stop offset="100%" stop-color="#4b5563"/>
    </linearGradient>
    <linearGradient id="mkc-rubber-${id}" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#f8b4ae"/><stop offset="35%" stop-color="#f28b82"/><stop offset="100%" stop-color="#c95b54"/>
    </linearGradient>
  </defs>`;
  function penArt(key) {
    const b = `url(#mkc-body-${key})`, m = `url(#mkc-metal-${key})`, r = `url(#mkc-rubber-${key})`;
    const arts = {
      fountain: `<rect x="6" y="30" width="14" height="34" rx="2" fill="${b}"/>
        <rect x="6" y="33" width="14" height="4" fill="${PEN}"/>
        <path d="M7 30 L9 22 L17 22 L19 30 Z" fill="#d1d5db"/>
        <path d="M9 22 L13 4 L17 22 Z" fill="${m}"/>
        <line x1="13" y1="4" x2="13" y2="14" stroke="#1f2937" stroke-width="1"/>
        <circle cx="13" cy="15" r="1.4" fill="#1f2937"/>`,
      ballpoint: `<rect x="6.5" y="28" width="13" height="36" rx="2" fill="${b}"/>
        <rect x="6.5" y="34" width="13" height="3.5" fill="${PEN}"/>
        <path d="M6.5 28 L11.5 9 L14.5 9 L19.5 28 Z" fill="${b}"/>
        <path d="M10.8 12 L13 4 L15.2 12 Z" fill="${PEN}"/>`,
      fineliner: `<rect x="6.5" y="28" width="13" height="36" rx="2" fill="${b}"/>
        <rect x="6.5" y="33" width="13" height="2.4" fill="${PEN}"/>
        <rect x="6.5" y="38" width="13" height="2.4" fill="${PEN}"/>
        <path d="M7 28 L10.5 14 L15.5 14 L19 28 Z" fill="${b}"/>
        <path d="M10.8 14 L13 4 L15.2 14 Z" fill="${PEN}"/>`,
      pencil: `<rect x="6.5" y="28" width="13" height="36" rx="2" fill="${b}"/>
        <rect x="6.5" y="32" width="13" height="3" fill="${PEN}" opacity=".85"/>
        <path d="M6.5 28 L13 4 L19.5 28 Z" fill="#ebd0a7" stroke="#c8a878" stroke-width="0.6"/>
        <path d="M11 11.5 L13 4 L15 11.5 Z" fill="${PEN}"/>`,
      brush: `<rect x="6" y="28" width="14" height="36" rx="2" fill="${b}"/>
        <rect x="6" y="33" width="14" height="4" fill="${PEN}"/>
        <rect x="8" y="22" width="10" height="6" fill="${m}"/>
        <path d="M8.5 22 C8 14 11 8 13 3 C15 8 18 14 17.5 22 Z" fill="${PEN}"/>`,
      calligraphy: `<rect x="6" y="30" width="14" height="34" rx="2" fill="${b}"/>
        <rect x="6" y="34" width="14" height="3.5" fill="${PEN}"/>
        <path d="M7 30 L8.5 21 L17.5 21 L19 30 Z" fill="#9ca3af"/>
        <path d="M8.5 21 L11.2 5 L14.8 5 L17.5 21 Z" fill="${m}"/>
        <line x1="13" y1="5" x2="13" y2="15" stroke="#1f2937" stroke-width="1"/>`,
      marker: `<rect x="5.5" y="26" width="15" height="38" rx="2" fill="${b}"/>
        <rect x="5.5" y="31" width="15" height="5" fill="${PEN}"/>
        <path d="M6.5 26 L9 14 L17 14 L19.5 26 Z" fill="${b}"/>
        <path d="M9.5 14 L10.8 6 L15.8 7.8 L16.5 14 Z" fill="${PEN}"/>`,
      crayon: `<rect x="6" y="26" width="14" height="38" rx="2" fill="${b}"/>
        <path d="M7.5 34 Q10 31.5 13 34 T18.5 34" fill="none" stroke="${PEN}" stroke-width="1.8"/>
        <path d="M6.5 26 L10.5 10 L15.5 10 L19.5 26 Z" fill="${PEN}" opacity=".92"/>
        <path d="M10.5 10 L12 5 L14 5 L15.5 10 Z" fill="${PEN}" opacity=".75"/>`,
      highlighter: `<rect x="5.5" y="26" width="15" height="38" rx="2" fill="${b}"/>
        <rect x="5.5" y="31" width="15" height="6" fill="#eab308"/>
        <path d="M6.5 26 L8.5 14 L17.5 14 L19.5 26 Z" fill="${b}"/>
        <path d="M8.5 14 L10.5 5.5 L17.5 8.5 L17.5 14 Z" fill="#eab308"/>`,
      eraser: `<rect x="6" y="26" width="14" height="38" rx="2" fill="${b}"/>
        <rect x="6" y="22" width="14" height="4" fill="#d1d5db"/>
        <path d="M6 22 V11 A5 5 0 0 1 11 6 H15 A5 5 0 0 1 20 11 V22 Z" fill="${r}"/>`,
    };
    return `<svg class="mkc-pen-art" viewBox="0 0 26 64" preserveAspectRatio="xMidYMin meet" aria-hidden="true">${penDefs(key)}${arts[key] || arts.fountain}</svg>`;
  }

  // 推荐参数：每种笔几组调好的组合，点一下整组套用。size 为粗细，sens 为压力灵敏度，stab 为稳定性，ink 为浓度。
  const PRESETS = {
    fountain: [['细字', ['工整'], { size: 1.8, sens: 0.35, stab: 0.3, ink: 1 }], ['标准', ['日常'], { size: 2.6, sens: 0.5, stab: 0.3, ink: 1 }], ['行书', ['书法'], { size: 3.4, sens: 0.85, stab: 0.45, ink: 0.92 }]],
    ballpoint: [['细字', ['工整'], { size: 1.4, sens: 0.2, stab: 0.2, ink: 1 }], ['标准', ['日常'], { size: 2.0, sens: 0.3, stab: 0.2, ink: 1 }], ['淡墨', ['草稿'], { size: 2.0, sens: 0.3, stab: 0.25, ink: 0.7 }]],
    fineliner: [['0.3', ['工整'], { size: 1.0, sens: 0, stab: 0.3, ink: 1 }], ['0.5', ['日常'], { size: 1.6, sens: 0, stab: 0.3, ink: 1 }], ['0.8', ['标题'], { size: 2.6, sens: 0, stab: 0.35, ink: 1 }]],
    pencil: [['素描', ['草稿'], { size: 1.6, sens: 0.8, stab: 0.05, ink: 0.75 }], ['标准', ['日常'], { size: 2.2, sens: 0.6, stab: 0.2, ink: 1 }], ['粗', ['涂色'], { size: 3.6, sens: 0.5, stab: 0.2, ink: 1 }]],
    brush: [['小楷', ['书法', '字帖'], { size: 4.5, sens: 0.85, stab: 0.45, ink: 1 }], ['标准', ['书法'], { size: 7, sens: 0.8, stab: 0.5, ink: 1 }], ['大字', ['标题'], { size: 12, sens: 0.9, stab: 0.55, ink: 0.95 }]],
    calligraphy: [['细', ['英文'], { size: 4, sens: 0.25, stab: 0.4, ink: 1 }], ['标准', ['手账'], { size: 6, sens: 0.3, stab: 0.4, ink: 1 }], ['粗', ['标题'], { size: 9, sens: 0.3, stab: 0.45, ink: 1 }]],
    marker: [['细', ['批注'], { size: 4, sens: 0.1, stab: 0.3, ink: 1 }], ['标准', ['日常'], { size: 6, sens: 0.1, stab: 0.3, ink: 1 }], ['粗', ['标题'], { size: 10, sens: 0.1, stab: 0.35, ink: 1 }]],
    crayon: [['细', ['可爱'], { size: 3.5, sens: 0.3, stab: 0.2, ink: 1 }], ['标准', ['手账'], { size: 5, sens: 0.3, stab: 0.2, ink: 1 }], ['涂色', ['涂鸦'], { size: 9, sens: 0.3, stab: 0.15, ink: 0.85 }]],
  };
  const PRESET_KEYS = ['size', 'sens', 'stab', 'ink'];
  // 便利贴：颜色与样式（键名写进数据，名称和色值只影响显示）。
  const NOTE_KIND = 'note', NOTE_HEAD = 34, NOTE_MIN_W = 140, NOTE_MIN_H = 100, NOTE_KEY = 'memokeep.canvas.note';
  const NOTE_COLORS = [
    { key: 'yellow', name: '柠檬黄', value: '#FFE88A' }, { key: 'orange', name: '杏橙', value: '#FFD2A3' },
    { key: 'pink', name: '樱粉', value: '#FFC9D9' }, { key: 'purple', name: '薰衣草', value: '#DCCFFF' },
    { key: 'blue', name: '天蓝', value: '#C2E2FF' }, { key: 'green', name: '薄荷绿', value: '#C9EFC4' },
    { key: 'gray', name: '云灰', value: '#E6E3DC' },
  ];
  const NOTE_STYLES = [{ key: 'plain', name: '便签' }, { key: 'lined', name: '横线' }, { key: 'grid', name: '方格' }, { key: 'tape', name: '胶带' }, { key: 'fold', name: '折角' }];
  const noteColor = key => (NOTE_COLORS.find(c => c.key === key) || NOTE_COLORS[0]).value;
  function readNote(element) {
    try {
      const n = JSON.parse(new TextDecoder().decode(element.payload));
      const w = Math.max(NOTE_MIN_W, Number(n.w) || 220), h = Math.max(NOTE_MIN_H, Number(n.h) || 200);
      // ink：便利贴里的手写笔画，b 为笔迹二进制（base64，世界坐标），ox/oy 为写下时便利贴左上角；
      // 便利贴移动后按当前位置与 ox/oy 的差平移显示，不用改写笔画。mode：ink 用笔写 / text 用键盘打字。
      const ink = Array.isArray(n.ink) ? n.ink.filter(s => s && typeof s.b === 'string' && Number.isFinite(s.ox) && Number.isFinite(s.oy)) : [];
      return { v: 1, text: String(n.text ?? ''), color: String(n.color || 'yellow'), style: String(n.style || 'plain'), collapsed: !!n.collapsed, w, h, ink, mode: n.mode === 'text' ? 'text' : 'ink' };
    } catch { return null; }
  }
  const toB64 = bytes => { let t = ''; for (let i = 0; i < bytes.length; i += 0x8000) t += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(t); };
  const fromB64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
  // 导出和缩略图（canvas-export.js）按同一套定义画便利贴。
  Object.assign(NS, { NOTE_KIND, NOTE_HEAD, NOTE_COLORS, NOTE_STYLES, noteColor, readNote, noteInkBytes: fromB64 });
  const MIN_ZOOM = 0.2, MAX_ZOOM = 6;
  // 存储明确拒绝、重试也不会成功的错误码；其余写入错误视为暂时的，稍后重试。
  const REJECTED = new Set(['CANVAS_READ_ONLY', 'NOT_FOUND', 'PERMISSION_DENIED', 'INVALID_DATA', 'CANVAS_QUOTA']);
  const RETRY_MIN = 2000, RETRY_MAX = 30000;
  const DOCK_KEY = 'memokeep.canvas.dock', PENS_KEY = 'memokeep.canvas.pens', FINGER_KEY = 'memokeep.canvas.finger';

  // UUIDv7：时间有序，连续写入时数据库索引插入集中在末尾。
  function uuidv7() {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    let ms = Date.now();
    for (let i = 5; i >= 0; i--) { b[i] = ms % 256; ms = Math.floor(ms / 256); }
    b[6] = (b[6] & 0x0f) | 0x70;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  function readJson(key, fallback) {
    try { return JSON.parse(global.localStorage?.getItem(key) || 'null') ?? fallback; } catch { return fallback; }
  }
  function writeJson(key, value) {
    try { global.localStorage?.setItem(key, JSON.stringify(value)); } catch { /* 隐私模式等无法保存时忽略 */ }
  }

  function mountCanvasEditor(root, options) {
    const { store, ink, canvasId, deviceId = 'web', onStats = () => {}, onError = () => {} } = options;
    let readOnly = !!options.readOnly;
    root.classList.add('mkc');
    if (NS.isDarkPaper) root.classList.toggle('mkc-dark-paper', NS.isDarkPaper(NS.paperOf({ paper: options.paper }).background));
    root.innerHTML = `
      <canvas class="mkc-dry"></canvas>
      <canvas class="mkc-wet"></canvas>
      <div class="mkc-notes"><div class="mkc-notes-world"></div><canvas class="mkc-notes-ink"></canvas></div>
      <div class="mkc-zone" data-zone="top"></div><div class="mkc-zone" data-zone="bottom"></div>
      <div class="mkc-zone" data-zone="left"></div><div class="mkc-zone" data-zone="right"></div>
      <div class="mkc-toolbar mkc-glass">
        <span class="mkc-grip" title="拖动工具栏，吸附到四边">${GRIP}</span>
        <span class="mkc-group mkc-tray">
          ${PEN_TYPES.map(t => `<button class="mkc-tool mkc-pen" data-tool="pen" data-type="${t.key}" title="${t.name}（再点一次调整粗细等）" aria-label="${t.name}">${penArt(t.key)}</button>`).join('')}
          <button class="mkc-tool mkc-pen" data-tool="highlighter" title="荧光笔" aria-label="荧光笔">${penArt('highlighter')}</button>
          <button class="mkc-tool mkc-pen" data-tool="eraser" title="橡皮擦（再点一次调整大小和擦除方式）" aria-label="橡皮擦">${penArt('eraser')}</button>
        </span>
        <span class="mkc-sep"></span>
        <button class="mkc-tool mkc-note-btn" data-act="note" title="便利贴">${svg(ICON.note)}</button>
        <button class="mkc-tool" data-soon title="套索（后续版本）">${svg(ICON.lasso)}</button>
        <button class="mkc-tool" data-soon title="插入文字、图片、图形和卡片（后续版本）">${svg(ICON.shape)}</button>
        <span class="mkc-sep"></span>
        <span class="mkc-group mkc-colors"></span>
        <span class="mkc-sep"></span>
        <span class="mkc-group mkc-sizes"></span>
      </div>
      <div class="mkc-corner mkc-corner-right">
        <button class="mkc-round mkc-glass mkc-finger" data-act="finger">${svg(ICON.finger)}</button>
        <button class="mkc-round mkc-glass" data-act="undo" title="撤销">${svg(ICON.undo)}</button>
        <button class="mkc-round mkc-glass" data-act="redo" title="重做">${svg(ICON.redo)}</button>
      </div>
      <div class="mkc-toast mkc-glass"></div>
      <div class="mkc-readonly mkc-glass">${svg(ICON.lock, 'style="width:16px;height:16px"')}<span>只读：免费版可写 3 张画布，这张不在其中</span></div>
      <div class="mkc-pop mkc-pen-pop">
        <div class="mkc-pop-head"><button data-act="pen-reset">重置</button><h3 class="mkc-pop-title">钢笔</h3><button data-act="pen-adv">高级</button></div>
        <canvas class="mkc-preview"></canvas>
        <div class="mkc-rec-head"><span>推荐参数</span><button data-act="rec-fold" title="收起或展开">⌃</button></div>
        <div class="mkc-presets"></div>
        <div class="mkc-sliders">
          <label class="mkc-row"><span>稳定性<em data-v="stab"></em></span><input type="range" data-s="stab" min="0" max="1" step="0.125"></label>
          <label class="mkc-row" data-row="sens"><span>压力灵敏度<em data-v="sens"></em></span><input type="range" data-s="sens" min="0" max="1" step="0.01"></label>
          <div class="mkc-row"><span>粗细<span class="mkc-step"><button data-step="-0.1">−</button><em data-v="size"></em><button data-step="0.1">＋</button></span></span><input type="range" data-s="sizePos" min="0" max="1" step="0.001"></div>
          <label class="mkc-row"><span>浓度<em data-v="ink"></em></span><input type="range" data-s="ink" min="0.2" max="1" step="0.01"></label>
          <label class="mkc-row" data-row="adv"><span>笔尖扁平度<em data-v="flat"></em></span><input type="range" data-s="flat" min="0" max="1" step="0.01"></label>
          <label class="mkc-row" data-row="angle"><span>笔尖角度<em data-v="angle"></em></span><input type="range" data-s="angle" min="0" max="180" step="1"></label>
        </div>
        <div class="mkc-pop-colors"><span>颜色</span><div class="mkc-pop-swatches"></div></div>
      </div>
      <div class="mkc-pop mkc-eraser-pop">
        <h3 class="mkc-pop-title">橡皮擦</h3>
        <div class="mkc-seg"><button data-mode="partial">局部擦除</button><button data-mode="stroke">整笔擦除</button></div>
        <div class="mkc-sliders"><label class="mkc-row"><span>大小<em data-v="esize"></em></span><input type="range" data-s="esize" min="4" max="60" step="1"></label></div>
        <label class="mkc-check">只擦荧光笔<input type="checkbox" data-s="hlOnly"></label>
        <p class="mkc-hint"></p>
      </div>
      <div class="mkc-anchors mkc-glass">
        <button class="mkc-anchor-icon" data-act="anchor-pop" title="管理定位点（快捷键 1–9）"><svg class="mkc-ico" viewBox="0 0 24 24"><path d="M12 21s-6-5.3-6-10a6 6 0 1 1 12 0c0 4.7-6 10-6 10z"/><circle cx="12" cy="11" r="2.2"/></svg></button>
        <span class="mkc-anchor-list"></span>
        <span class="mkc-anchor-sep"></span>
        <button class="mkc-anchor-icon" data-act="anchor-add" title="将当前视角设为新定位点"><svg class="mkc-ico" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>
      </div>
      <div class="mkc-pop mkc-anchor-pop">
        <div class="mkc-anchor-head"><strong>画布定位点</strong><span>快捷键 1–9</span></div>
        <div class="mkc-anchor-manage"></div>
        <div class="mkc-anchor-head mkc-anchor-head2"><strong>图标风格</strong></div>
        <div class="mkc-anchor-styles"></div>
      </div>
      <div class="mkc-zoom mkc-glass"><button data-act="zoom-out" title="缩小">−</button><span class="mkc-zoom-text">100%</span><button data-act="zoom-in" title="放大">＋</button></div>`;

    const $ = sel => root.querySelector(sel);
    const $$ = sel => Array.from(root.querySelectorAll(sel));
    const dry = $('.mkc-dry'), wet = $('.mkc-wet'), toolbar = $('.mkc-toolbar');
    const noteInkCanvas = root.querySelector('.mkc-notes-ink'), nctx = noteInkCanvas.getContext('2d');
    const dctx = dry.getContext('2d'), wctx = wet.getContext('2d', { desynchronized: true });

    // ---------- 状态 ----------
    const view = { x: 0, y: 0, z: 1 };
    let dpr = 1, width = 0, height = 0;
    let tool = 'pen';
    const savedPens = readJson(PENS_KEY, {});
    const pens = Object.fromEntries(PEN_TYPES.map(t => [t.key, { ...t.def, ...(savedPens[t.key] || {}) }]));
    let penKey = PEN_TYPES.some(t => t.key === savedPens.current) ? savedPens.current : 'fountain';
    let color = COLORS.includes(savedPens.color) ? savedPens.color : COLORS[0];
    const eraser = { mode: 'partial', size: 16, hlOnly: false };
    let dock = readJson(DOCK_KEY, 'top');
    // 手指书写：开（默认）时手指和电容笔都能写；关时手指只平移缩放（防手掌误触）。
    // 检测到 Apple Pencil 时自动关闭，除非用户手动选过。
    const savedFinger = readJson(FINGER_KEY, null);
    let fingerDraws = savedFinger ? savedFinger.draws !== false : true;
    let fingerManual = !!savedFinger?.manual;

    const cache = new Map(); // elementId → { element, path, tool, color }
    let visible = [];        // 当前视口内的缓存条目，按层级排序
    let loaded = null;       // 已加载的世界坐标范围
    let queryTimer = 0, querySeq = 0;
    let clock = 0;
    const history = [], redoStack = [];
    let chain = Promise.resolve();
    let pendingWrites = 0;
    const stats = { strokes: 0, previewMs: 0, commitMs: 0, pointer: '', coalesced: null, predicted: null, error: '' };

    const type = () => PEN_TYPES.find(t => t.key === penKey);
    let busy = 0; // 排队中的修改数：有修改进行中时推迟视口查询，避免还没写入的本地修改被查询结果覆盖。
    const enqueue = task => {
      busy++;
      chain = chain.then(task).catch(error => {
        stats.error = String(error?.message || error);
        report();
        // 存储明确拒绝（画布变为只读、已删除等）：本地改动不可能再写入，丢掉并按存储里的内容重新加载。
        // 其他错误（如笔迹 Worker 出错）只影响这一步，保留已有内容和撤销记录。
        if (REJECTED.has(error?.code)) {
          unsaved = [];
          cache.clear(); visible = []; loaded = null; history.length = 0; redoStack.length = 0;
          scheduleQuery(); drawDry();
        }
        notify(error);
      }).finally(() => { busy--; });
      return chain;
    };
    // 同一段连续失败只提示一次，写入成功后重新计。
    let notified = false;
    const notify = error => { if (!notified) { notified = true; onError(error); } };
    const report = () => onStats({ ...stats, strokes: visible.length, zoom: view.z, saving: pendingWrites > 0 });
    const nextVersion = () => `${++clock}@${deviceId}`;
    const nextZ = () => `${Date.now().toString(36).padStart(9, '0')}${(++clock).toString(36).padStart(4, '0')}`;
    // 浓度乘在颜色的透明度上（颜色本身带透明度，存储格式不变）。
    const inked = () => { const c = color >>> 0, a = Math.round((c & 255) * Math.min(1, Math.max(0.2, pens[penKey].ink ?? 1))); return ((c & ~255) | a) >>> 0; };
    let advanced = false, recFold = readJson(PENS_KEY, {}).recFold === true;
    const savePens = () => writeJson(PENS_KEY, { ...pens, current: penKey, color, recFold });

    // ---------- 尺寸与坐标 ----------
    function resize() {
      const r = root.getBoundingClientRect();
      dpr = global.devicePixelRatio || 1;
      width = r.width; height = r.height;
      for (const c of [dry, wet, noteInkCanvas]) { c.width = Math.round(width * dpr); c.height = Math.round(height * dpr); }
      layoutToolbar();
      drawDry(); drawWet(); scheduleQuery();
    }
    const local = e => { const r = root.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const toWorld = p => ({ x: (p.x - view.x) / view.z, y: (p.y - view.y) / view.z });
    const viewRect = () => ({ minX: -view.x / view.z, minY: -view.y / view.z, maxX: (width - view.x) / view.z, maxY: (height - view.y) / view.z });
    const contains = (a, b) => a && a.minX <= b.minX && a.minY <= b.minY && a.maxX >= b.maxX && a.maxY >= b.maxY;
    const toBounds = b => ({ minX: b[0], minY: b[1], maxX: b[2], maxY: b[3] });

    // ---------- 干墨层 ----------
    // 纸张（options.paper，见 paper.js）；没有时用默认米白点状纸。
    let paper = NS.paperOf?.({ paper: options.paper }) || { kind: 'dots', background: '#FFFDF8', guide: '#D9D3C4', spacing: 24 };
    function drawPaper(ctx) {
      if (NS.drawPaper) return NS.drawPaper(ctx, paper, view, width, height);
      ctx.fillStyle = paper.background;
      ctx.fillRect(0, 0, width, height);
    }
    let dryQueued = false;
    function drawDry() {
      if (dryQueued) return;
      dryQueued = true;
      requestAnimationFrame(() => {
        dryQueued = false;
        dctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawPaper(dctx);
        dctx.setTransform(dpr * view.z, 0, 0, dpr * view.z, dpr * view.x, dpr * view.y);
        for (const entry of visible) if (entry.path) paintStroke(dctx, entry.path, entry.tool, entry.color);
        drawAnchors(dctx);
        renderNotes();
        paintNotesInk();
        $('.mkc-zoom-text').textContent = `${Math.round(view.z * 100)}%`;
        report();
      });
    }
    async function toEntries(elements) {
      // 便利贴是 DOM，不经笔迹 Worker；不认识的元素类型先跳过（原样留在存储里）。
      const strokes = elements.filter(e => e.kind === 'stroke');
      const rendered = strokes.length ? await ink.render(strokes.map(e => e.payload)) : [];
      const byId = new Map(strokes.map((e, i) => [e.elementId, rendered[i]]));
      return elements.map(element => {
        if (element.kind === NOTE_KIND) { const note = readNote(element); return note ? { element, note } : null; }
        const r = byId.get(element.elementId);
        return r ? { element, path: polygonPath(r.polygon), tool: r.tool, color: r.color } : null;
      }).filter(Boolean);
    }
    function addEntries(entries) {
      for (const entry of entries) cache.set(entry.element.elementId, entry);
      visible = visible.concat(entries).sort((a, b) => byLayer(a.element, b.element));
    }
    function removeIds(ids) {
      const set = new Set(ids);
      for (const id of set) cache.delete(id);
      visible = visible.filter(e => !set.has(e.element.elementId));
    }
    function scheduleQuery() {
      clearTimeout(queryTimer);
      queryTimer = setTimeout(loadViewport, 60);
    }
    // 视口四周各多取半屏，小范围平移不用重新查询。
    async function loadViewport() {
      if (busy || active) { scheduleQuery(); return; }
      const r = viewRect();
      if (contains(loaded, r)) return;
      const w = r.maxX - r.minX, h = r.maxY - r.minY;
      const want = { minX: r.minX - w / 2, minY: r.minY - h / 2, maxX: r.maxX + w / 2, maxY: r.maxY + h / 2 };
      const seq = ++querySeq;
      const elements = await store.queryViewport(canvasId, want);
      const fresh = await toEntries(elements.filter(e => !cache.has(e.elementId)));
      if (seq !== querySeq || busy || active) { if (seq === querySeq) scheduleQuery(); return; }
      const byId = new Map(fresh.map(e => [e.element.elementId, e]));
      // 还没写进存储的改动（等待重试）以本地为准：新增的继续显示，删除的不要从查询结果里拿回来。
      const pendingAdd = new Set(), pendingDel = new Set();
      for (const op of unsaved) {
        if (op.op === 'add') { pendingAdd.add(op.element.elementId); pendingDel.delete(op.element.elementId); }
        else if (op.op === 'delete') { pendingDel.add(op.elementId); pendingAdd.delete(op.elementId); }
      }
      const next = [];
      for (const element of elements) {
        if (pendingDel.has(element.elementId) || pendingAdd.has(element.elementId)) continue;
        const entry = cache.get(element.elementId) || byId.get(element.elementId);
        if (entry) next.push(entry);
      }
      for (const id of pendingAdd) { const entry = cache.get(id); if (entry) next.push(entry); }
      next.sort((a, b) => byLayer(a.element, b.element));
      cache.clear();
      for (const entry of next) cache.set(entry.element.elementId, entry);
      visible = next;
      loaded = want;
      drawDry();
    }

    // ---------- 湿墨层 ----------
    let active = null;      // 正在写的一笔
    const committing = [];  // 已抬笔、等待提交完成的笔画（继续显示，避免闪烁）
    let hover = null;       // 橡皮擦光标（屏幕坐标）
    const erasing = new Set(); // 擦除中、还有轨迹没落到干墨层的手势
    let wetQueued = false;
    function drawWet() {
      // 便利贴上的笔画结束（含被取消、被防误触撤销）后，湿墨层回到便利贴下面，便利贴才能再点、再写。
      if (!active && !committing.some(c => c.noteId)) wet.classList.remove('mkc-wet-top');
      if (wetQueued) return;
      wetQueued = true;
      requestAnimationFrame(() => {
        wetQueued = false;
        wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        wctx.clearRect(0, 0, width, height);
        wctx.setTransform(dpr * view.z, 0, 0, dpr * view.z, dpr * view.x, dpr * view.y);
        for (const s of committing) paintLive(s);
        if (active && !active.eraser) paintLive(active);
        // 橡皮擦：Worker 还没算完的擦除轨迹先用纸色盖住，擦除立刻可见，算完后换成真实结果。
        // 用纸（底色加辅助线）盖，辅助线不会被抹掉；「只擦荧光笔」时普通笔画不能先被盖住，不做预览。
        for (const g of erasing) if (!g.noteId && g.trail.length && eraser.mode === 'partial' && !eraser.hlOnly) {
          const r = g.r;
          wctx.save();
          wctx.beginPath();
          for (let i = 0; i < g.trail.length; i += 2) { wctx.moveTo(g.trail[i] + r, g.trail[i + 1]); wctx.arc(g.trail[i], g.trail[i + 1], r, 0, Math.PI * 2); }
          wctx.clip();
          wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          drawPaper(wctx);
          wctx.restore();
        }
        wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (tool === 'eraser' && hover && !readOnly) {
          wctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          wctx.strokeStyle = 'rgba(47,107,222,.85)'; wctx.fillStyle = 'rgba(47,107,222,.06)'; wctx.lineWidth = 1.2;
          wctx.beginPath(); wctx.arc(hover.x, hover.y, eraser.size / 2, 0, Math.PI * 2); wctx.fill(); wctx.stroke();
        }
      });
    }
    // 已有预览轮廓的部分画准确形状，之后新来的点先画成直线段，保证跟手。
    function paintLive(s) {
      if (s.path) paintStroke(wctx, s.path, s.style.tool, s.style.color);
      const pts = s.raw, from = Math.max(0, (s.shown || 0) - 1) * 6;
      wctx.save();
      wctx.strokeStyle = rgba(s.style.color);
      wctx.lineCap = wctx.lineJoin = 'round';
      wctx.lineWidth = s.style.width * 0.8;
      wctx.beginPath();
      if (pts.length >= 6) {
        wctx.moveTo(pts[from], pts[from + 1]);
        for (let i = from + 6; i + 1 < pts.length; i += 6) wctx.lineTo(pts[i], pts[i + 1]);
        for (const p of s.predicted || []) wctx.lineTo(p.x, p.y);
        if (pts.length === 6 && !s.path) wctx.lineTo(pts[0] + 0.01, pts[1]);
      }
      wctx.stroke();
      wctx.restore();
    }
    function requestPreview() {
      const s = active;
      if (!s || s.eraser || s.inflight) return;
      s.inflight = true;
      const count = s.raw.length / 6, t0 = performance.now();
      ink.preview(s.style, Float64Array.from(s.raw), s.gain, s.stabilization).then(polygon => {
        s.inflight = false;
        stats.previewMs = performance.now() - t0;
        if (s.done) return;
        s.path = polygonPath(polygon);
        s.shown = count;
        drawWet();
        if (s.raw.length / 6 > count) requestPreview();
      }, () => { s.inflight = false; });
    }

    function pointOf(e, start) {
      const w = toWorld(local(e));
      const pen = e.pointerType === 'pen';
      // altitudeAngle：0 为平躺，π/2 为垂直；格式里的倾角相反（0 为垂直）。
      const tilt = pen && Number.isFinite(e.altitudeAngle) ? Math.PI / 2 - e.altitudeAngle : 0;
      const azimuth = pen && Number.isFinite(e.azimuthAngle) ? e.azimuthAngle : 0;
      return [w.x, w.y, pen ? (e.pressure || 0.5) : 0.5, tilt, azimuth, Math.max(0, e.timeStamp - start)];
    }

    function beginStroke(e) {
      const pen = e.pointerType === 'pen';
      const input = { tilt: pen && Number.isFinite(e.altitudeAngle), azimuth: pen && Number.isFinite(e.azimuthAngle) };
      const config = tool === 'highlighter'
        ? { style: { ...HIGHLIGHTER, flags: HIGHLIGHTER.flags | (input.tilt ? FLAG.TILT : 0) | (input.azimuth ? FLAG.AZIMUTH : 0) }, gain: HIGHLIGHTER.gain, stabilization: HIGHLIGHTER.stabilization }
        : penStyle(type(), pens[penKey], inked(), input);
      active = { id: e.pointerId, start: e.timeStamp, raw: pointOf(e, e.timeStamp), shown: 0, path: null, predicted: [], ...config };
      drawWet();
    }
    function extendStroke(e) {
      const events = e.getCoalescedEvents?.() || [];
      stats.coalesced = typeof e.getCoalescedEvents === 'function';
      stats.predicted = typeof e.getPredictedEvents === 'function';
      for (const ce of events.length ? events : [e]) active.raw.push(...pointOf(ce, active.start));
      active.predicted = (e.getPredictedEvents?.() || []).map(p => toWorld(local(p)));
      drawWet();
      requestPreview();
    }
    function endStroke() {
      const s = active;
      active = null;
      s.done = true;
      s.predicted = [];
      committing.push(s);
      drawWet();
      const t0 = performance.now();
      enqueue(async () => {
        try {
          const strokes = await ink.commit(s.style, Float64Array.from(s.raw), s.gain, s.stabilization, 0.5 / view.z);
          if (s.noteId) { await addNoteInk(s.noteId, strokes); return; }
          const z = nextZ();
          const elements = strokes.map(st => ({ elementId: uuidv7(), kind: 'stroke', z, bounds: toBounds(st.bounds), payload: st.bytes, version: nextVersion() }));
          addEntries(await toEntries(elements));
          await write(elements.map(element => ({ op: 'add', element })));
          record({ added: elements, removed: [] });
          stats.commitMs = performance.now() - t0;
        } finally {
          committing.splice(committing.indexOf(s), 1);
          drawDry(); drawWet();
        }
      });
    }

    // ---------- 橡皮擦 ----------
    function beginErase(e) {
      const p = toWorld(local(e));
      active = { id: e.pointerId, eraser: true, last: p, circles: [p.x, p.y], trail: [p.x, p.y], r: eraser.size / 2 / view.z, added: new Map(), removed: new Map(), flushing: null };
      erasing.add(active);
      hover = local(e);
      flushErase();
      drawWet();
    }
    function extendErase(e) {
      const events = e.getCoalescedEvents?.() || [];
      for (const ce of events.length ? events : [e]) {
        const p = toWorld(local(ce)), a = active.last;
        // 两次事件之间按四分之一橡皮的间隔补点，快速划过也不漏擦。
        const step = Math.max(0.5, eraser.size / 4 / view.z), n = Math.max(1, Math.ceil(Math.hypot(p.x - a.x, p.y - a.y) / step));
        for (let i = 1; i <= n; i++) {
          const x = a.x + (p.x - a.x) * i / n, y = a.y + (p.y - a.y) * i / n;
          active.circles.push(x, y); active.trail.push(x, y);
        }
        active.last = p;
      }
      flushErase();
      drawWet();
    }
    // 每次把攒下的圆一次发给 Worker；上一批没回来时先攒着。
    function flushErase(g = active) {
      if (g?.noteId) { flushNoteErase(g); return; }
      if (!g?.eraser || g.flushing || !g.circles.length) return;
      const circles = Float64Array.from(g.circles);
      g.circles = [];
      const sent = circles.length;
      const settle = () => { g.trail.splice(0, sent); if (!g.trail.length && g !== active) erasing.delete(g); drawWet(); };
      const r = eraser.size / 2 / view.z;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let i = 0; i < circles.length; i += 2) {
        minX = Math.min(minX, circles[i]); maxX = Math.max(maxX, circles[i]);
        minY = Math.min(minY, circles[i + 1]); maxY = Math.max(maxY, circles[i + 1]);
      }
      const area = { minX: minX - r, minY: minY - r, maxX: maxX + r, maxY: maxY + r };
      const candidates = visible.filter(en => en.element.kind === 'stroke' && (!eraser.hlOnly || en.tool === TOOL.HIGHLIGHTER)
        && en.element.bounds.minX <= area.maxX && area.minX <= en.element.bounds.maxX && en.element.bounds.minY <= area.maxY && area.minY <= en.element.bounds.maxY);
      if (!candidates.length) { settle(); return; }
      const items = candidates.map(en => ({ id: en.element.elementId, bytes: en.element.payload }));
      const forget = id => {
        const entry = cache.get(id);
        if (g.added.has(id)) g.added.delete(id); else if (entry) g.removed.set(id, entry.element);
      };
      g.flushing = (async () => {
        if (eraser.mode === 'stroke') {
          // 等 Worker 期间这些笔画可能已被撤销等操作删掉，只处理还在的。
          const ids = (await ink.hit(items, circles, r)).filter(id => cache.has(id));
          ids.forEach(forget);
          removeIds(ids);
        } else {
          const changes = (await ink.erase(items, circles, r)).filter(c => cache.has(c.id));
          const fresh = [];
          for (const change of changes) {
            const z = cache.get(change.id)?.element.z || nextZ();
            forget(change.id);
            for (const piece of change.pieces) fresh.push({ elementId: uuidv7(), kind: 'stroke', z, bounds: toBounds(piece.bounds), payload: piece.bytes, version: nextVersion() });
          }
          removeIds(changes.map(c => c.id));
          for (const el of fresh) g.added.set(el.elementId, el);
          addEntries(await toEntries(fresh));
        }
        drawDry();
      })().catch(error => {
        // 计算失败：这一批还没改动缓存，丢掉这批圆即可，已擦掉的部分照常保存。
        stats.error = String(error?.message || error); report(); notify(error);
      }).finally(() => { g.flushing = null; settle(); flushErase(g); });
    }
    function endErase() {
      const g = active;
      active = null;
      if (g.noteId) { endNoteErase(g); return; }
      if (!g.trail.length) erasing.delete(g);
      drawWet();
      enqueue(async () => {
        while (g.flushing || g.circles.length) { flushErase(g); await g.flushing; }
        if (!g.added.size && !g.removed.size) return;
        const ops = [...g.removed.keys()].map(elementId => ({ op: 'delete', elementId, version: nextVersion() }))
          .concat([...g.added.values()].map(element => ({ op: 'add', element })));
        await write(ops);
        record({ added: [...g.added.values()], removed: [...g.removed.values()] });
      });
    }

    // ---------- 写入与撤销 ----------
    // 暂时写不进去（数据库忙、磁盘暂不可用等）的操作留在本地继续显示，稍后连同新操作一起重试。
    // 元素操作可以安全重放：重复新增被忽略，删除留墓碑。
    let unsaved = [], retryTimer = 0, retryDelay = RETRY_MIN;
    async function write(ops) {
      const batch = unsaved.concat(ops);
      if (!batch.length) return;
      pendingWrites++; report();
      try {
        await store.applyOps(canvasId, batch);
        unsaved = []; retryDelay = RETRY_MIN; notified = false; stats.error = '';
      } catch (error) {
        if (REJECTED.has(error?.code)) throw error;
        unsaved = batch;
        stats.error = String(error?.message || error);
        notify(error);
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => enqueue(() => write([])), retryDelay);
        retryDelay = Math.min(RETRY_MAX, retryDelay * 2);
      } finally { pendingWrites--; report(); }
    }
    function record(entry) {
      history.push(entry);
      if (history.length > 200) history.shift();
      redoStack.length = 0;
    }
    // 反做一步：删除 added；removed 用新 ID 复制回来（已删 ID 有墓碑）。返回可再次反做的记录。
    async function invert(entry) {
      if (entry.note) {
        // 便利贴手写的撤销：整张便利贴换回之前的内容（位置、样式保持当前的）。
        const cur = cache.get(entry.note);
        if (!cur) return entry;
        const back = { ...cur.note, ink: entry.ink };
        writeNote(cur, back, { immediate: true });
        return { note: entry.note, ink: cur.note.ink };
      }
      const copies = entry.removed.map(e => ({ ...e, elementId: uuidv7(), version: nextVersion() }));
      removeIds(entry.added.map(e => e.elementId));
      addEntries(await toEntries(copies));
      drawDry();
      await write(entry.added.map(e => ({ op: 'delete', elementId: e.elementId, version: nextVersion() })).concat(copies.map(element => ({ op: 'add', element }))));
      return { added: copies, removed: entry.added };
    }
    const undo = () => !readOnly && enqueue(async () => { const e = history.pop(); if (e) redoStack.push(await invert(e)); });
    const redo = () => !readOnly && enqueue(async () => { const e = redoStack.pop(); if (e) history.push(await invert(e)); });

    // ---------- 平移与缩放 ----------
    const touches = new Map();
    let pan = null, pinch = null;
    function zoomAt(px, py, z) {
      z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
      view.x = px - (px - view.x) * z / view.z;
      view.y = py - (py - view.y) * z / view.z;
      view.z = z;
      changedView();
    }
    function changedView() { drawDry(); drawWet(); scheduleQuery(); }
    function pinchState() {
      const [a, b] = [...touches.values()];
      return { cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
    }

    // ---------- 指针事件 ----------
    // 防误触：笔在写（以及刚抬笔的一小会儿）时，手掌、手指的触摸全部忽略；接触面积很大的触摸当作手掌；
    // 手掌先落下、笔随后落下时，撤销手掌已经开始的笔画或拖动。被忽略的触摸一直忽略到它抬起。
    // iPad Safari 报告的手指接触宽度常在 20–50px，电容笔的粗笔头也接近，手掌判定要明显大于这个范围。
    const PALM_AFTER_PEN = 600, PALM_SIZE = 80, PAN_SLOP = 10;
    const pensDown = new Set(), ignored = new Set();
    let penUpAt = -Infinity;
    const penBusy = () => pensDown.size > 0 || performance.now() - penUpAt < PALM_AFTER_PEN;
    const isPalm = e => e.pointerType === 'touch' && (Math.max(e.width || 0, e.height || 0) > PALM_SIZE || penBusy());
    function rejectTouches() {
      for (const id of touches.keys()) ignored.add(id);
      touches.clear(); pinch = null;
      if (pan && ignored.has(pan.id)) pan = null;
      if (active && ignored.has(active.id)) { if (active.eraser) endErase(); else { active = null; drawWet(); } }
    }
    // 上一笔的抬起事件丢了（Safari 偶尔会），active 会一直占着，之后所有落笔都被拒绝。
    // 笔、鼠标同时只有一个指针，新落笔时直接把旧的一笔收尾；手指只在旧指针已不在屏幕上时收尾。
    function settleStale(e) {
      if (!active || active.id === e.pointerId) return;
      if (e.pointerType === 'touch' && touches.has(active.id)) return;
      if (active.eraser) endErase(); else endStroke();
    }
    function onDown(e) {
      if (e.pointerType === 'pen') { penSeen = true; pensDown.add(e.pointerId); rejectTouches(); }
      else if (isPalm(e)) { ignored.add(e.pointerId); return; }
      if (e.pointerType !== 'touch') settleStale(e);
      closePops();
      if (e.pointerType === 'pen' && fingerDraws && !fingerManual) setFingerDraws(false, false);
      stats.pointer = e.pointerType;
      try { wet.setPointerCapture(e.pointerId); } catch { /* 指针已失效时忽略，不影响书写 */ }
      const p = local(e);
      if (e.pointerType === 'touch') {
        touches.set(e.pointerId, p);
        if (touches.size === 2) {
          // 第二根手指落下：放弃用手指写的这一笔，改成双指缩放。
          if (active && !active.eraser && touches.has(active.id)) { active = null; drawWet(); }
          pan = null; pinch = pinchState();
          return;
        }
      }
      const drawing = tool === 'pen' || tool === 'highlighter' || tool === 'eraser';
      const fingerPans = e.pointerType === 'touch' && !fingerDraws;
      if (readOnly || !drawing || fingerPans || e.button === 1 || e.button === 2 || spaceDown) {
        // 手指拖动要先移动一小段才开始，手掌轻放、抖动不会挪动画布。
        pan = { id: e.pointerId, x: p.x, y: p.y, slop: e.pointerType === 'touch' };
        return;
      }
      if (active) return;
      if (tool === 'eraser') beginErase(e); else beginStroke(e);
    }
    function onMove(e) {
      if (ignored.has(e.pointerId)) return;
      if (e.pointerType === 'touch' && Math.max(e.width || 0, e.height || 0) > PALM_SIZE) { ignored.add(e.pointerId); touches.delete(e.pointerId); if (touches.size < 2) pinch = null; if (pan?.id === e.pointerId) pan = null; if (active?.id === e.pointerId && !active.eraser) { active = null; drawWet(); } return; }
      const p = local(e);
      if (tool === 'eraser') { hover = p; drawWet(); }
      if (e.pointerType === 'touch' && touches.has(e.pointerId)) {
        touches.set(e.pointerId, p);
        if (pinch && touches.size >= 2) {
          const now = pinchState();
          view.x += now.cx - pinch.cx; view.y += now.cy - pinch.cy;
          zoomAt(now.cx, now.cy, view.z * now.d / pinch.d);
          pinch = now;
          return;
        }
      }
      if (pan && e.pointerId === pan.id) {
        if (pan.slop) { if (Math.hypot(p.x - pan.x, p.y - pan.y) < PAN_SLOP) return; pan.slop = false; }
        view.x += p.x - pan.x; view.y += p.y - pan.y; pan.x = p.x; pan.y = p.y;
        changedView();
        return;
      }
      if (!active || e.pointerId !== active.id) return;
      if (active.eraser) extendErase(e); else extendStroke(e);
    }
    function onUp(e) {
      if (pensDown.delete(e.pointerId)) penUpAt = performance.now();
      if (ignored.delete(e.pointerId)) return;
      touches.delete(e.pointerId);
      if (touches.size < 2) pinch = null;
      if (pan && e.pointerId === pan.id) { pan = null; return; }
      if (!active || e.pointerId !== active.id) return;
      if (e.type === 'pointercancel' && !active.eraser) { active = null; drawWet(); }
      else if (active.eraser) { endErase(); if (e.pointerType !== 'mouse') { hover = null; drawWet(); } } else endStroke();
      if (!active) wet.classList.remove('mkc-wet-top');
    }
    wet.addEventListener('pointerdown', onDown);
    wet.addEventListener('pointermove', onMove);
    wet.addEventListener('pointerup', onUp);
    wet.addEventListener('pointercancel', onUp);
    const strayUp = e => { if (active && e.pointerId === active.id) onUp(e); };
    global.addEventListener('pointerup', strayUp);
    global.addEventListener('pointercancel', strayUp);
    wet.addEventListener('pointerleave', () => { hover = null; drawWet(); });
    wet.addEventListener('contextmenu', e => e.preventDefault());
    // iPad Safari：长按或连续点按会触发选中文字、放大镜和双击缩放。取消触摸的默认行为（不影响指针事件），
    // 并禁止画布内开始选中文字。
    wet.addEventListener('touchstart', e => e.preventDefault(), { passive: false });
    wet.addEventListener('touchmove', e => e.preventDefault(), { passive: false });
    root.addEventListener('selectstart', e => { if (!(e.target instanceof HTMLInputElement)) e.preventDefault(); });
    wet.addEventListener('dblclick', e => e.preventDefault());
    wet.addEventListener('wheel', e => {
      e.preventDefault();
      const p = local(e);
      if (e.ctrlKey || e.metaKey) zoomAt(p.x, p.y, view.z * Math.exp(-e.deltaY * 0.01));
      else { view.x -= e.deltaX; view.y -= e.deltaY; changedView(); }
    }, { passive: false });
    // Safari 的触控板捏合手势。
    let gestureZoom = 1;
    wet.addEventListener('gesturestart', e => { e.preventDefault(); gestureZoom = view.z; });
    wet.addEventListener('gesturechange', e => { e.preventDefault(); const p = local(e); zoomAt(p.x, p.y, gestureZoom * e.scale); });

    let spaceDown = false;
    // 快捷键只在画布上生效：焦点在画布里，或没有落在任何可编辑元素上（点画布后焦点在 body）。
    function onKey(e) {
      const target = e.target;
      const onCanvas = root.contains(target) || target === global.document?.body || target === global.document?.documentElement;
      if (!onCanvas || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target?.isContentEditable) return;
      if (e.code === 'Space') spaceDown = e.type === 'keydown';
      if (e.type !== 'keydown') return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      else if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key >= '1' && e.key <= '9') {
        const anchor = anchors[Number(e.key) - 1];
        if (anchor) { e.preventDefault(); jumpToAnchor(anchor); }
      }
    }
    global.addEventListener('keydown', onKey);
    global.addEventListener('keyup', onKey);

    // ---------- 工具栏 ----------
    function renderSwatches() {
      toolbar.style.setProperty('--mkc-pen', rgba(color));
      $('.mkc-colors').innerHTML = COLORS.map(c => `<button class="mkc-swatch${c === color ? ' on' : ''}" data-color="${c}"><i style="background:${rgba(c)}"></i></button>`).join('');
      const base = type().def.size;
      $('.mkc-sizes').innerHTML = SIZE_STEPS.map((m, i) => {
        const v = +(base * m).toFixed(1);
        return `<button class="mkc-size${Math.abs(pens[penKey].size - v) < 0.05 ? ' on' : ''}" data-size="${v}"><i style="height:${2 + i * 2}px"></i></button>`;
      }).join('');
    }
    function selectTool(name) {
      tool = name;
      $$('[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === name && (!b.dataset.type || b.dataset.type === penKey)));
      hover = null;
      drawWet();
    }
    function closePops() { $$('.mkc-pop').forEach(p => p.classList.remove('on')); }
    function openPop(pop, button) {
      closePops();
      pop.classList.add('on');
      const r = root.getBoundingClientRect(), b = button.getBoundingClientRect();
      const bx = b.left - r.left, by = b.top - r.top, pw = pop.offsetWidth, ph = pop.offsetHeight;
      let x, y;
      if (dock === 'top') { x = bx + b.width / 2 - 44; y = by + b.height + 14; }
      else if (dock === 'bottom') { x = bx + b.width / 2 - 44; y = by - 14 - ph; }
      else if (dock === 'left') { x = bx + b.width + 14; y = by - 40; }
      else { x = bx - 14 - pw; y = by - 40; }
      pop.style.left = `${Math.min(width - pw - 12, Math.max(12, x))}px`;
      pop.style.top = `${Math.min(height - ph - 12, Math.max(12, y))}px`;
    }
    // 当前参数和哪组推荐参数一致；都不一致返回 -1（显示「已修改」）。
    // 粗细滑块按对数刻度：常用的细笔（1–4）占滑块大半，不会全挤在最左边。范围随笔型：0.5 到默认粗细的 4 倍。
    const sizeRange = () => [0.5, Math.max(6, type().def.size * 4)];
    const sizeToPos = v => { const [a, b] = sizeRange(); return Math.log(Math.min(b, Math.max(a, v)) / a) / Math.log(b / a); };
    const posToSize = t => { const [a, b] = sizeRange(); return +(a * Math.pow(b / a, t)).toFixed(1); };
    const presetsOf = () => PRESETS[penKey] || [];
    const matchPreset = () => presetsOf().findIndex(p => PRESET_KEYS.every(k => Math.abs((pens[penKey][k] ?? 1) - p[2][k]) < 0.005));
    function syncPenPop() {
      const t = type(), s = pens[penKey], pop = $('.mkc-pen-pop');
      if (s.ink == null) s.ink = 1;
      if (s.preset == null) s.preset = Math.max(0, matchPreset());
      const hit = matchPreset();
      pop.querySelector('.mkc-pop-title').innerHTML = `${t.name}${hit < 0 ? '<small>已修改</small>' : ''}`;
      pop.querySelector('[data-act="pen-reset"]').disabled = hit === s.preset;
      pop.querySelector('[data-act="pen-adv"]').classList.toggle('on', advanced);
      for (const key of ['sens', 'flat', 'angle', 'stab', 'ink']) pop.querySelector(`[data-s="${key}"]`).value = s[key];
      const sizeInput = pop.querySelector('[data-s="sizePos"]');
      if (global.document.activeElement !== sizeInput || !sizeInput.matches(':active')) sizeInput.value = sizeToPos(s.size);
      pop.querySelector('[data-v="size"]').textContent = s.size.toFixed(1);
      pop.querySelector('[data-v="sens"]').textContent = `${Math.round(s.sens * 100)}%`;
      pop.querySelector('[data-v="flat"]').textContent = s.flat < 0.02 ? '圆头' : `${Math.round(s.flat * 100)}%`;
      pop.querySelector('[data-v="angle"]').textContent = `${s.angle}°`;
      pop.querySelector('[data-v="stab"]').textContent = String(Math.round(s.stab * 8));
      pop.querySelector('[data-v="ink"]').textContent = `${Math.round(s.ink * 100)}%`;
      pop.querySelector('[data-row="sens"]').hidden = !!t.fixed;
      pop.querySelector('[data-row="adv"]').hidden = !advanced;
      pop.querySelector('[data-row="angle"]').hidden = !advanced || s.flat < 0.02;
      pop.querySelector('[data-act="rec-fold"]').classList.toggle('folded', recFold);
      const list = pop.querySelector('.mkc-presets');
      list.hidden = recFold;
      list.innerHTML = presetsOf().map(([name, tags], i) => `<button class="mkc-preset${i === hit ? ' on' : ''}" data-preset="${i}"><canvas></canvas><span><b>${name}</b>${tags.map(g => `<i>${g}</i>`).join('')}</span></button>`).join('');
      pop.querySelector('.mkc-pop-swatches').innerHTML = COLORS.map(c => `<button class="mkc-swatch${c === color ? ' on' : ''}" data-pop-color="${c}"><i style="background:${rgba(c)}"></i></button>`).join('');
      drawPreview();
      if (!recFold) drawPresetSamples();
    }
    // 推荐参数卡片上的样字：同一段手写轨迹，用各组参数经笔迹核心画出来。
    const SAMPLE = (() => {
      const pts = [], segs = [[0, 0.6, 0.2, 0.15], [0.22, 0.25, 0.3, 0.85], [0.36, 0.2, 0.5, 0.75], [0.55, 0.7, 0.66, 0.2], [0.7, 0.3, 0.95, 0.55]];
      let t = 0;
      for (const [x0, y0, x1, y1] of segs) for (let i = 0; i <= 14; i++) {
        const u = i / 14; pts.push([x0 + (x1 - x0) * u, y0 + (y1 - y0) * u + Math.sin(u * Math.PI) * 0.06, 0.25 + 0.7 * Math.sin(u * Math.PI), (t += 8)]);
      }
      return pts;
    })();
    let sampleSeq = 0;
    function drawPresetSamples() {
      const seq = ++sampleSeq;
      $$('.mkc-preset').forEach(btn => {
        const c = btn.querySelector('canvas'), w = c.clientWidth, h = c.clientHeight;
        if (!w) return;
        const v = presetsOf()[Number(btn.dataset.preset)][2];
        const pts = [];
        for (const [x, y, p, t] of SAMPLE) pts.push(10 + x * (w - 20), 8 + y * (h - 16), p, 0, 0, t);
        const { style, gain, stabilization } = penStyle(type(), { ...pens[penKey], ...v, size: Math.min(v.size, 10) }, color);
        style.color = ((style.color & ~255) | Math.round((style.color & 255) * v.ink)) >>> 0;
        ink.preview(style, Float64Array.from(pts), gain, stabilization).then(polygon => {
          if (seq !== sampleSeq) return;
          c.width = w * dpr; c.height = h * dpr;
          const ctx = c.getContext('2d');
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          paintStroke(ctx, polygonPath(polygon), style.tool, style.color);
        }, () => {});
      });
    }
    function applyPreset(i) {
      const p = presetsOf()[i];
      if (!p) return;
      Object.assign(pens[penKey], p[2], { preset: i });
      savePens(); renderSwatches(); syncPenPop();
    }
    // 预览曲线用真实的笔迹核心计算，与写出来的完全一样。
    let previewSeq = 0;
    function drawPreview() {
      const c = $('.mkc-preview'), w = c.clientWidth, h = c.clientHeight;
      if (!w) return;
      const seq = ++previewSeq, pts = [];
      for (let i = 0; i <= 80; i++) {
        const t = i / 80;
        pts.push(30 + t * (w - 60), h / 2 - Math.sin(t * Math.PI * 2) * 20, 0.25 + 0.7 * Math.sin(t * Math.PI), 0, 0, i * 8);
      }
      const { style, gain, stabilization } = penStyle(type(), { ...pens[penKey], size: Math.min(pens[penKey].size * 1.6, 18) }, inked());
      ink.preview(style, Float64Array.from(pts), gain, stabilization).then(polygon => {
        if (seq !== previewSeq) return;
        c.width = w * dpr; c.height = h * dpr;
        const ctx = c.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        paintStroke(ctx, polygonPath(polygon), style.tool, style.color);
      }, () => {});
    }
    function syncEraserPop() {
      const pop = $('.mkc-eraser-pop');
      pop.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === eraser.mode));
      pop.querySelector('[data-s="esize"]').value = eraser.size;
      pop.querySelector('[data-v="esize"]').textContent = `${eraser.size} pt`;
      pop.querySelector('[data-s="hlOnly"]').checked = eraser.hlOnly;
      pop.querySelector('.mkc-hint').textContent = eraser.mode === 'partial'
        ? '只擦掉橡皮经过的部分，笔画其余部分保持原样。'
        : '碰到哪一笔就删掉整笔，适合快速清掉写错的字。';
    }

    let suppressClick = false;
    toolbar.addEventListener('click', e => {
      if (suppressClick) { suppressClick = false; return; }
      const b = e.target.closest('button');
      if (!b || readOnly) return;
      if (b.dataset.color) { color = Number(b.dataset.color) >>> 0; savePens(); renderSwatches(); return; }
      if (b.dataset.size) { pens[penKey].size = Number(b.dataset.size); savePens(); renderSwatches(); return; }
      const name = b.dataset.tool;
      if (!name) return;
      // 笔盒里换一种笔：直接切过去；再点同一支才打开设置。
      if (b.dataset.type && b.dataset.type !== penKey) {
        penKey = b.dataset.type; savePens(); renderSwatches(); closePops(); selectTool('pen');
        return;
      }
      const pops = { pen: ['.mkc-pen-pop', syncPenPop], eraser: ['.mkc-eraser-pop', syncEraserPop] };
      if (tool === name && pops[name]) {
        const pop = $(pops[name][0]);
        if (pop.classList.contains('on')) { pop.classList.remove('on'); return; }
        openPop(pop, b); pops[name][1]();
        return;
      }
      closePops();
      selectTool(name);
    });
    $('.mkc-pen-pop').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      const act = b.dataset.act, s = pens[penKey];
      if (b.dataset.preset != null) applyPreset(Number(b.dataset.preset));
      else if (b.dataset.popColor) { color = Number(b.dataset.popColor) >>> 0; savePens(); renderSwatches(); syncPenPop(); }
      else if (b.dataset.step) { const [lo, hi] = sizeRange(); s.size = Math.min(hi, Math.max(lo, +(s.size + Number(b.dataset.step)).toFixed(1))); savePens(); renderSwatches(); syncPenPop(); }
      else if (act === 'pen-reset') { const p = presetsOf()[s.preset ?? 0]; if (p) applyPreset(s.preset ?? 0); else { Object.assign(s, type().def, { ink: 1 }); savePens(); renderSwatches(); syncPenPop(); } }
      else if (act === 'pen-adv') { advanced = !advanced; syncPenPop(); }
      else if (act === 'rec-fold') { recFold = !recFold; savePens(); syncPenPop(); }
    });
    $('.mkc-pen-pop').addEventListener('input', e => {
      const key = e.target.dataset.s;
      if (!key) return;
      if (key === 'sizePos') pens[penKey].size = posToSize(Number(e.target.value));
      else pens[penKey][key] = Number(e.target.value);
      savePens(); renderSwatches(); syncPenPop();
    });
    $('.mkc-eraser-pop').addEventListener('click', e => {
      const b = e.target.closest('[data-mode]');
      if (b) { eraser.mode = b.dataset.mode; syncEraserPop(); }
    });
    $('.mkc-eraser-pop').addEventListener('input', e => {
      if (e.target.dataset.s === 'esize') eraser.size = Number(e.target.value);
      if (e.target.dataset.s === 'hlOnly') eraser.hlOnly = e.target.checked;
      syncEraserPop();
    });
    root.addEventListener('click', e => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'finger') setFingerDraws(!fingerDraws, true);
      else if (act === 'note') { if (!readOnly) createNote(); }
      else if (act === 'undo') undo();
      else if (act === 'redo') redo();
      else if (act === 'zoom-in') zoomAt(width / 2, height / 2, view.z * 1.25);
      else if (act === 'zoom-out') zoomAt(width / 2, height / 2, view.z / 1.25);
    });

    // ---------- 工具栏拖动与吸附 ----------
    let drag = null;
    function nearestEdge(p) {
      const d = { top: p.y / height, bottom: (height - p.y) / height, left: (p.x / width) * 1.4, right: ((width - p.x) / width) * 1.4 };
      return Object.entries(d).sort((a, b) => a[1] - b[1])[0][0];
    }
    function layoutToolbar() {
      if (!width) return;
      toolbar.classList.toggle('vertical', dock === 'left' || dock === 'right');
      const w = toolbar.offsetWidth, h = toolbar.offsetHeight;
      let x, y;
      if (dock === 'top' || dock === 'bottom') {
        x = (width - w) / 2;
        y = dock === 'top' ? 18 : height - 18 - h;
        if (dock === 'top') {
          // 右上角留给撤销/重做，左上角留给宿主页面的按钮（返回、标题等，options.topLeftInset 给出宽度）。
          const left = Math.max(0, Number(options.topLeftInset?.()) || 0) + 12, right = width - w - ($('.mkc-corner-right').offsetWidth + 36);
          if (left <= right) x = Math.min(Math.max(x, left), right);
          else { x = Math.max(12, Math.min(x, right)); y = 18 + 44 + 12; }
        }
      } else {
        x = dock === 'left' ? 18 : width - 18 - w;
        y = Math.max(76, (height - h) / 2);
      }
      toolbar.style.left = `${Math.max(12, x)}px`;
      toolbar.style.top = `${Math.max(12, y)}px`;
    }
    const grip = $('.mkc-grip');
    grip.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation();
      grip.setPointerCapture(e.pointerId);
      closePops();
      const p = local(e);
      drag = { id: e.pointerId, ox: p.x - toolbar.offsetLeft, oy: p.y - toolbar.offsetTop, moved: false, hot: dock };
      toolbar.classList.add('dragging');
    });
    grip.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.id) return;
      const p = local(e);
      drag.moved = true;
      root.classList.add('mkc-docking');
      const hot = nearestEdge(p);
      if (hot !== drag.hot) {
        drag.hot = hot;
        // 靠近左右两侧时就切成竖排，松手前就能看到吸附后的样子。
        toolbar.classList.toggle('vertical', hot === 'left' || hot === 'right');
        drag.ox = grip.offsetLeft + grip.offsetWidth / 2;
        drag.oy = grip.offsetTop + grip.offsetHeight / 2;
      }
      $$('.mkc-zone').forEach(z => z.classList.toggle('hot', z.dataset.zone === hot));
      toolbar.style.left = `${p.x - drag.ox}px`;
      toolbar.style.top = `${p.y - drag.oy}px`;
    });
    function endDrag(e) {
      if (!drag || e.pointerId !== drag.id) return;
      if (drag.moved) { dock = drag.hot; writeJson(DOCK_KEY, dock); suppressClick = true; setTimeout(() => { suppressClick = false; }, 0); }
      drag = null;
      toolbar.classList.remove('dragging');
      root.classList.remove('mkc-docking');
      layoutToolbar();
    }
    grip.addEventListener('pointerup', endDrag);
    grip.addEventListener('pointercancel', endDrag);

    let toastTimer = 0;
    // ---------- 便利贴 ----------
    // 元素类型 note，payload 为 UTF-8 JSON：{ v, text, color, style, collapsed, w, h }；位置取包围盒左上角。
    // 便利贴画在一层 DOM 上（随视图平移缩放），始终在笔迹上面。移动、改字、改样式用 update 操作，
    // 新增和删除进撤销栈；改字等修改不进撤销栈。
    const enc = new TextEncoder();
    const noteLayer = $('.mkc-notes-world'), noteEls = new Map(), noteTimers = new Map();
    function writeNote(entry, note, { record: rec = false, immediate = false } = {}) {
      const old = entry.element;
      const h = note.collapsed ? NOTE_HEAD : note.h;
      const element = { ...old, payload: enc.encode(JSON.stringify(note)), version: nextVersion(),
        bounds: { minX: old.bounds.minX, minY: old.bounds.minY, maxX: old.bounds.minX + note.w, maxY: old.bounds.minY + h } };
      return moveNote(entry, element, note, { rec, immediate });
    }
    function moveNote(entry, element, note, { immediate }) {
      const next = { element, note };
      cache.set(element.elementId, next);
      visible = visible.map(e => e.element.elementId === element.elementId ? next : e);
      // 便利贴字迹画在单独一层上，内容变了（手写、擦除、撤销）要跟着重画，不能等下一次移动视图。
      renderNotes();
      if (note.ink.length || entry.note?.ink?.length) paintNotesInk();
      const id = element.elementId;
      clearTimeout(noteTimers.get(id));
      const save = () => { noteTimers.delete(id); const cur = cache.get(id); if (cur) enqueue(() => write([{ op: 'update', element: cur.element }])); };
      if (immediate) save(); else noteTimers.set(id, setTimeout(save, 500));
      return next;
    }
    function createNote() {
      const w = 220, h = 200;
      const c = toWorld({ x: width / 2, y: height / 2 });
      const n = visible.filter(e => e.note).length % 6;
      const minX = c.x - w / 2 + n * 18, minY = c.y - h / 2 + n * 18;
      // 用 Apple Pencil 时默认手写，否则默认打字。
      // 默认手写；要打字点标题栏上的「T」。
      const mode = 'ink';
      const note = { v: 1, text: '', color: lastNoteLook.color, style: lastNoteLook.style, collapsed: false, w, h, ink: [], mode };
      const element = { elementId: uuidv7(), kind: NOTE_KIND, z: nextZ(), bounds: { minX, minY, maxX: minX + w, maxY: minY + h }, payload: enc.encode(JSON.stringify(note)), version: nextVersion() };
      enqueue(async () => {
        addEntries([{ element, note }]);
        drawDry();
        await write([{ op: 'add', element }]);
        record({ added: [element], removed: [] });
      }).then(() => { renderNotes(); if (mode === 'text') noteEls.get(element.elementId)?.querySelector('textarea').focus(); });
    }
    function deleteNote(id) {
      clearTimeout(noteTimers.get(id)); noteTimers.delete(id);
      enqueue(async () => {
        const entry = cache.get(id);
        if (!entry) return;
        removeIds([id]);
        drawDry();
        await write([{ op: 'delete', elementId: id, version: nextVersion() }]);
        record({ added: [], removed: [entry.element] });
      });
    }
    function renderNotes() {
      noteLayer.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`;
      const seen = new Set();
      for (const entry of visible) {
        if (!entry.note) continue;
        const id = entry.element.elementId, n = entry.note, b = entry.element.bounds;
        seen.add(id);
        let el = noteEls.get(id);
        if (!el) { el = buildNote(id); noteEls.set(id, el); noteLayer.appendChild(el); }
        el.className = `mkc-note mkc-note-${NOTE_STYLES.some(s => s.key === n.style) ? n.style : 'plain'}${n.collapsed ? ' collapsed' : ''}`;
        el.style.cssText = `left:${b.minX}px;top:${b.minY}px;width:${n.w}px;height:${n.collapsed ? NOTE_HEAD : n.h}px;--mkc-note:${noteColor(n.color)}`;
        const ta = el.querySelector('textarea');
        if (document.activeElement !== ta && ta.value !== n.text) ta.value = n.text;
        ta.readOnly = readOnly;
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
    function buildNote(id) {
      const el = document.createElement('div');
      el.dataset.id = id;
      el.innerHTML = `<div class="mkc-note-head"><button data-note="fold" aria-label="收起或展开"><svg viewBox="0 0 12 12"><path d="M3 4.5l3 3 3-3"/></svg></button><span class="mkc-note-peek"></span><button data-note="mode" aria-label="手写或打字">${svg(ICON.text)}</button><button data-note="menu" aria-label="样式">⋯</button></div>
        <textarea placeholder="写点什么…" spellcheck="false"></textarea><span class="mkc-note-resize"></span>`;
      return el;
    }
    const noteEntry = el => cache.get(el.closest('.mkc-note')?.dataset.id);
    noteLayer.addEventListener('input', e => {
      const entry = noteEntry(e.target);
      if (!entry || readOnly) return;
      writeNote(entry, { ...entry.note, text: e.target.value });
    });
    noteLayer.addEventListener('click', e => {
      const b = e.target.closest('[data-note]'), entry = b && noteEntry(b);
      if (!entry || readOnly) return;
      if (b.dataset.note === 'fold') writeNote(entry, { ...entry.note, collapsed: !entry.note.collapsed }, { immediate: true });
      else if (b.dataset.note === 'mode') {
        const mode = entry.note.mode === 'ink' ? 'text' : 'ink';
        writeNote(entry, { ...entry.note, mode }, { immediate: true });
        const ta = noteEls.get(entry.element.elementId)?.querySelector('textarea');
        if (mode === 'text') ta?.focus(); else ta?.blur();
        toast(mode === 'ink' ? '用笔模式：在便利贴里直接手写' : '打字模式：点便利贴输入文字');
      }
      else if (b.dataset.note === 'menu') openNoteMenu(entry.element.elementId, b);
    });
    // 拖标题栏移动，拖右下角改大小；松手时保存。
    noteLayer.addEventListener('pointerdown', e => {
      const el = e.target.closest('.mkc-note');
      if (!el) return;
      e.stopPropagation();
      closePops();
      const resize = e.target.closest('.mkc-note-resize'), head = e.target.closest('.mkc-note-head');
      const entry = cache.get(el.dataset.id);
      if (readOnly || !entry || e.target.closest('button')) return;
      if (!resize && !head) { startNoteInk(e, entry); return; }
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch { /* 指针已失效：照样处理后续事件 */ }
      const start = { x: e.clientX, y: e.clientY }, b = { ...entry.element.bounds }, n = entry.note;
      let moved = false, last = start;
      const move = ev => {
        last = { x: ev.clientX, y: ev.clientY };
        const dx = (ev.clientX - start.x) / view.z, dy = (ev.clientY - start.y) / view.z;
        if (!moved && Math.hypot(dx * view.z, dy * view.z) < 3) return;
        moved = true;
        if (resize) { el.style.width = `${Math.max(NOTE_MIN_W, n.w + dx)}px`; if (!n.collapsed) el.style.height = `${Math.max(NOTE_MIN_H, n.h + dy)}px`; }
        else { el.style.left = `${b.minX + dx}px`; el.style.top = `${b.minY + dy}px`; }
        if (!resize && n.ink.length) { const live = cache.get(el.dataset.id); if (live) { live.element = { ...live.element, bounds: { ...b, minX: b.minX + dx, minY: b.minY + dy, maxX: b.maxX + dx, maxY: b.maxY + dy } }; drawDry(); } }
      };
      const up = ev => {
        el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
        try { el.releasePointerCapture(ev.pointerId); } catch { /* 已释放 */ }
        if (!moved) return;
        const dx = (last.x - start.x) / view.z, dy = (last.y - start.y) / view.z;
        const cur = cache.get(el.dataset.id);
        if (!cur) return;
        if (resize) writeNote(cur, { ...cur.note, w: Math.round(Math.max(NOTE_MIN_W, n.w + dx)), h: n.collapsed ? n.h : Math.round(Math.max(NOTE_MIN_H, n.h + dy)) }, { immediate: true });
        else {
          const minX = b.minX + dx, minY = b.minY + dy;
          const element = { ...cur.element, version: nextVersion(), bounds: { minX, minY, maxX: minX + (b.maxX - b.minX), maxY: minY + (b.maxY - b.minY) } };
          moveNote(cur, element, cur.note, { immediate: true });
        }
      };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    });
    // 在便利贴上滚动也平移、缩放画布（正在编辑的文字超出时除外）。
    noteLayer.addEventListener('wheel', e => {
      const ta = e.target.closest('textarea');
      if (ta && ta.scrollHeight > ta.clientHeight && !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      wet.dispatchEvent(new WheelEvent('wheel', { deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, clientX: e.clientX, clientY: e.clientY, ctrlKey: e.ctrlKey, metaKey: e.metaKey, cancelable: true }));
    }, { passive: false });
    // ---------- 便利贴手写 ----------
    // 用笔模式下，在便利贴正文里落笔就写进这张便利贴；湿墨层临时提到便利贴上面显示正在写的这一笔。
    // 笔、鼠标总能写；手指在开启「手指书写」时能写，否则手指点正文不做什么（拖标题栏移动）。
    let penSeen = false;
    function startNoteInk(e, entry) {
      const n = entry.note;
      // Apple Pencil 在任何模式下都直接手写；打字模式只影响手指和鼠标（点一下就打字）。
      if (n.collapsed || (n.mode !== 'ink' && e.pointerType !== 'pen')) return;
      if (!['pen', 'highlighter', 'eraser'].includes(tool)) return;
      // 普通电容笔在系统看来就是手指：用笔模式下便利贴正文就是书写区，手指（电容笔）也能写，
      // 不受「手指书写」开关限制；要移动便利贴拖标题栏。
      if (e.pointerType === 'touch' && isPalm(e)) return;
      settleStale(e);
      if (active) return;
      e.preventDefault();
      if (e.pointerType === 'pen') { penSeen = true; pensDown.add(e.pointerId); rejectTouches(); if (fingerDraws && !fingerManual) setFingerDraws(false, false); }
      wet.classList.add('mkc-wet-top');
      try { wet.setPointerCapture(e.pointerId); } catch { /* 指针已失效 */ }
      if (tool === 'eraser') beginErase(e); else beginStroke(e);
      active.noteId = entry.element.elementId;
    }
    // iPad Safari：笔点到便利贴上会先触发系统的「随手写」（Scribble，把手写转成文字）、文字选择或滚动，
    // 随后发 pointercancel，这一笔就丢了。笔落在正文、或用笔模式下手指落在正文时，取消触摸的默认行为。
    noteLayer.addEventListener('touchstart', e => {
      const el = e.target.closest('.mkc-note');
      if (!el || e.target.closest('.mkc-note-head, .mkc-note-resize')) return;
      const entry = cache.get(el.dataset.id);
      if (!entry || entry.note.collapsed || readOnly) return;
      const stylus = [...e.changedTouches].some(t => t.touchType === 'stylus');
      if (stylus || entry.note.mode === 'ink') e.preventDefault();
    }, { passive: false });
    // 指针捕获在 Safari 上不一定能转到湿墨层，便利贴层上收到的后续事件也交给同一套处理。
    for (const type of ['pointermove', 'pointerup', 'pointercancel']) {
      noteLayer.addEventListener(type, e => {
        if (!active?.noteId || e.pointerId !== active.id) return;
        if (type === 'pointermove') onMove(e); else onUp(e);
      });
    }
    function addNoteInk(id, strokes) {
      const cur = cache.get(id);
      if (!cur || !strokes.length) return;
      const { minX: ox, minY: oy } = cur.element.bounds;
      const before = cur.note.ink;
      writeNote(cur, { ...cur.note, ink: before.concat(strokes.map(st => ({ b: toB64(st.bytes), ox, oy }))) }, { immediate: true });
      record({ note: id, ink: before });
    }
    // 便利贴里的擦除：按笔画写下时的位置分组，把橡皮轨迹平移过去交给 Worker，结果替换回便利贴。
    function flushNoteErase(g) {
      if (g.flushing || !g.circles.length) return;
      const circles = g.circles; g.circles = [];
      g.trail.length = 0;
      const cur = cache.get(g.noteId);
      if (!cur || !cur.note.ink.length) return;
      if (!g.before) g.before = cur.note.ink;
      const r = eraser.size / 2 / view.z, { minX, minY } = cur.element.bounds;
      const strokes = cur.note.ink;
      g.flushing = (async () => {
        const next = strokes.slice();
        const groups = new Map();
        strokes.forEach((st, i) => { const k = `${st.ox},${st.oy}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); });
        const removed = new Set(), added = [];
        for (const idx of groups.values()) {
          const { ox, oy } = strokes[idx[0]], dx = minX - ox, dy = minY - oy;
          const local = Float64Array.from(circles, (v, i) => v - (i % 2 ? dy : dx));
          const items = idx.map(i => ({ id: String(i), bytes: fromB64(strokes[i].b) }));
          if (eraser.mode === 'stroke') (await ink.hit(items, local, r)).forEach(id => removed.add(Number(id)));
          else for (const ch of await ink.erase(items, local, r)) { removed.add(Number(ch.id)); for (const p of ch.pieces) added.push({ b: toB64(p.bytes), ox, oy }); }
        }
        if (!removed.size) return;
        const latest = cache.get(g.noteId);
        if (!latest || latest.note.ink !== strokes) return; // 期间被别的操作改过，放弃这一批
        writeNote(latest, { ...latest.note, ink: next.filter((_, i) => !removed.has(i)).concat(added) });
      })().catch(error => { stats.error = String(error?.message || error); report(); notify(error); })
        .finally(() => { g.flushing = null; if (g.circles.length) flushNoteErase(g); });
    }
    async function endNoteErase(g) {
      erasing.delete(g);
      drawWet();
      while (g.flushing || g.circles.length) { flushNoteErase(g); await g.flushing; }
      const cur = cache.get(g.noteId);
      if (cur && g.before && g.before !== cur.note.ink) {
        writeNote(cur, cur.note, { immediate: true });
        record({ note: g.noteId, ink: g.before });
      }
    }
    // 便利贴的手写层：按当前缩放的清晰度画到便利贴里的 canvas 上。
    const noteInkCache = new Map(); // 笔画 base64 → 渲染好的 { path, tool, color }，各便利贴共用
    // 便利贴手写画在便利贴层上面一张整屏 canvas 上，和画布笔迹同样按屏幕分辨率直接画，缩放后也清晰。
    // 每张便利贴的笔迹只画在自己范围内，并扣掉压在它上面的便利贴。
    let noteInkPending = false;
    function paintNotesInk() {
      nctx.setTransform(1, 0, 0, 1, 0, 0);
      nctx.clearRect(0, 0, noteInkCanvas.width, noteInkCanvas.height);
      const notes = visible.filter(e => e.note && !e.note.collapsed);
      const missing = [...new Set(notes.flatMap(e => e.note.ink.map(s => s.b)).filter(b => !noteInkCache.has(b)))];
      if (missing.length && !noteInkPending) {
        noteInkPending = true;
        ink.render(missing.map(fromB64)).then(rendered => {
          rendered.forEach((r, i) => noteInkCache.set(missing[i], r ? { path: polygonPath(r.polygon), tool: r.tool, color: r.color } : null));
          if (noteInkCache.size > 4000) [...noteInkCache.keys()].slice(0, 1000).forEach(k => noteInkCache.delete(k));
        }, () => {}).finally(() => { noteInkPending = false; drawDry(); });
      }
      const rectOf = e => { const b = e.element.bounds; return [b.minX, b.minY, e.note.w, e.note.collapsed ? NOTE_HEAD : e.note.h]; };
      const all = visible.filter(e => e.note);
      for (const e of notes) {
        if (!e.note.ink.length) continue;
        nctx.save();
        nctx.setTransform(dpr * view.z, 0, 0, dpr * view.z, dpr * view.x, dpr * view.y);
        const [x, y, w, h] = rectOf(e);
        nctx.beginPath(); nctx.rect(x, y, w, h); nctx.clip();
        for (const o of all.slice(all.indexOf(e) + 1)) {
          const [ox, oy, ow, oh] = rectOf(o);
          if (ox >= x + w || oy >= y + h || ox + ow <= x || oy + oh <= y) continue;
          nctx.beginPath(); nctx.rect(x - 1, y - 1, w + 2, h + 2); nctx.rect(ox, oy, ow, oh); nctx.clip('evenodd');
        }
        const dx = x, dy = y;
        for (const st of e.note.ink) {
          const p = noteInkCache.get(st.b);
          if (!p) continue;
          nctx.save(); nctx.translate(dx - st.ox, dy - st.oy);
          paintStroke(nctx, p.path, p.tool, p.color);
          nctx.restore();
        }
        nctx.restore();
      }
    }

    // 样式菜单：颜色、样式、删除。最近一次选的颜色和样式用于下一张新便利贴。
    let lastNoteLook = { color: 'yellow', style: 'plain', ...readJson(NOTE_KEY, {}) };
    const noteMenu = document.createElement('div');
    noteMenu.className = 'mkc-pop mkc-note-pop';
    root.appendChild(noteMenu);
    function openNoteMenu(id, button) {
      const entry = cache.get(id);
      if (!entry) return;
      const n = entry.note;
      noteMenu.dataset.id = id;
      noteMenu.innerHTML = `<h3 class="mkc-pop-title">便利贴</h3>
        <div class="mkc-note-colors">${NOTE_COLORS.map(c => `<button class="${c.key === n.color ? 'on' : ''}" data-color-key="${c.key}" title="${c.name}" style="background:${c.value}"></button>`).join('')}</div>
        <div class="mkc-note-styles">${NOTE_STYLES.map(st => `<button class="${st.key === n.style ? 'on' : ''}" data-style-key="${st.key}"><span class="mkc-note-swatch mkc-note-${st.key}" style="--mkc-note:${noteColor(n.color)}"></span>${st.name}</button>`).join('')}</div>
        <button class="mkc-note-delete" data-note-delete>删除便利贴</button>`;
      const r = root.getBoundingClientRect(), b = button.getBoundingClientRect();
      noteMenu.classList.add('on');
      noteMenu.style.left = `${Math.min(width - noteMenu.offsetWidth - 12, Math.max(12, b.left - r.left - noteMenu.offsetWidth / 2))}px`;
      noteMenu.style.top = `${Math.min(height - noteMenu.offsetHeight - 12, b.bottom - r.top + 8)}px`;
    }
    noteMenu.addEventListener('click', e => {
      const b = e.target.closest('button'), entry = cache.get(noteMenu.dataset.id);
      if (!b || !entry) return;
      if (b.dataset.noteDelete != null) { noteMenu.classList.remove('on'); deleteNote(entry.element.elementId); return; }
      const next = { ...entry.note };
      if (b.dataset.colorKey) next.color = b.dataset.colorKey;
      if (b.dataset.styleKey) next.style = b.dataset.styleKey;
      lastNoteLook = { color: next.color, style: next.style };
      writeJson(NOTE_KEY, lastNoteLook);
      writeNote(entry, next, { immediate: true });
      openNoteMenu(entry.element.elementId, noteEls.get(entry.element.elementId).querySelector('[data-note="menu"]'));
    });

    function toast(text) {
      const t = $('.mkc-toast');
      t.textContent = text;
      t.classList.add('on');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => t.classList.remove('on'), 1800);
    }
    function syncFinger() {
      const b = $('[data-act="finger"]');
      b.classList.toggle('on', !fingerDraws);
      b.setAttribute('aria-pressed', String(!fingerDraws));
      b.title = fingerDraws ? '手指书写：开（点一下改为只用笔写，手指只拖动）' : '只用笔写：手指只拖动和缩放（点一下改为手指也能写）';
    }
    function setFingerDraws(value, manual) {
      fingerDraws = value;
      if (manual) fingerManual = true;
      writeJson(FINGER_KEY, { draws: fingerDraws, manual: fingerManual });
      syncFinger();
      toast(fingerDraws ? '手指书写：手指和电容笔都能写，两指拖动缩放' : (manual ? '只用笔写：手指只拖动和缩放' : '检测到笔，已改为只用笔写，手指只拖动'));
    }

    function setReadOnly(value) {
      readOnly = !!value;
      root.classList.toggle('mkc-is-readonly', readOnly);
      $$('.mkc-toolbar button, [data-act="undo"], [data-act="redo"], [data-act="finger"]').forEach(b => { b.disabled = readOnly || b.hasAttribute('data-soon'); });
      if (readOnly) { active = null; closePops(); drawWet(); }
    }

    // ---------- 定位点（左下角胶囊，按画布本地保存） ----------
    const ANCHOR_KEY = `memokeep.canvas.anchors.${canvasId}`;
    const savedAnchors = readJson(ANCHOR_KEY, []);
    let anchors = Array.isArray(savedAnchors) ? savedAnchors.filter(a => a && Number.isFinite(a.wx) && Number.isFinite(a.wy) && Number.isFinite(a.z)).slice(0, 9) : [];
    let activeAnchorId = '';
    let anchorAnim = 0;
    const saveAnchors = () => writeJson(ANCHOR_KEY, anchors);
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    function currentCenter() {
      return { wx: (width / 2 - view.x) / view.z, wy: (height / 2 - view.y) / view.z, z: view.z };
    }
    // 定位点图标风格（全局偏好，默认风格 4 导航定位）
    const ANCHOR_STYLE_KEY = 'memokeep.canvas.anchorStyle';
    const ANCHOR_STYLES = [['badge', '徽章'], ['flag', '旗帜'], ['target', '靶心'], ['nav', '导航']];
    let anchorStyle = readJson(ANCHOR_STYLE_KEY, 'nav');
    if (!ANCHOR_STYLES.some(([k]) => k === anchorStyle)) anchorStyle = 'nav';
    const ANCHOR_COLOR = '#2F6BDE';
    function rrect(ctx, x, y, w, h, r) {
      ctx.beginPath();
      if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); return; }
      const [tl, tr, br, bl] = Array.isArray(r) ? r : [r, r, r, r];
      ctx.moveTo(x + tl, y); ctx.arcTo(x + w, y, x + w, y + h, tr); ctx.arcTo(x + w, y + h, x, y + h, br);
      ctx.arcTo(x, y + h, x, y, bl); ctx.arcTo(x, y, x + w, y, tl); ctx.closePath();
    }
    const UI_FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif';
    function drawAnchorIcon(ctx, sx, sy, idx, a, on) {
      const col = a.color || ANCHOR_COLOR;
      const label = on ? (a.name || '') : '';
      const num = String(idx + 1);
      ctx.save();
      if (anchorStyle === 'badge') {
        ctx.beginPath(); ctx.arc(sx, sy, on ? 10 : 7, 0, Math.PI * 2); ctx.fillStyle = col + '26'; ctx.fill();
        ctx.beginPath(); ctx.arc(sx, sy, 3.5, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
        ctx.lineWidth = 1.5; ctx.strokeStyle = '#fff'; ctx.stroke();
        const by = sy - 22, text = label ? `${num} · ${label}` : num;
        ctx.font = `600 12px ${UI_FONT}`;
        const pw = Math.max(26, ctx.measureText(text).width + 16), ph = 24;
        ctx.save(); ctx.shadowColor = 'rgba(15,23,42,0.16)'; ctx.shadowBlur = 10; ctx.shadowOffsetY = 3;
        rrect(ctx, sx - pw / 2, by - ph / 2, pw, ph, 12);
        ctx.fillStyle = on ? col : 'rgba(255,255,255,0.94)'; ctx.fill();
        ctx.lineWidth = 1.2; ctx.strokeStyle = on ? '#fff' : col + '66'; ctx.stroke(); ctx.restore();
        ctx.fillStyle = on ? '#fff' : col; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(text, sx, by + 0.5);
      } else if (anchorStyle === 'flag') {
        ctx.beginPath(); ctx.ellipse(sx, sy, 5, 2.2, 0, 0, Math.PI * 2); ctx.fillStyle = 'rgba(15,23,42,0.18)'; ctx.fill();
        ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx, sy - 34);
        ctx.strokeStyle = '#475569'; ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.stroke();
        const text = label ? `${num} ${label}` : num;
        ctx.font = `600 11px ${UI_FONT}`;
        const fw = Math.max(28, ctx.measureText(text).width + 16);
        ctx.save(); ctx.shadowColor = 'rgba(15,23,42,0.16)'; ctx.shadowBlur = 8; ctx.shadowOffsetY = 2;
        rrect(ctx, sx + 1, sy - 35, fw, 20, [3, 9, 9, 3]); ctx.fillStyle = on ? col : col + 'CC'; ctx.fill(); ctx.restore();
        ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(text, sx + 8, sy - 24.5);
      } else if (anchorStyle === 'target') {
        ctx.beginPath(); ctx.arc(sx, sy, 12, 0, Math.PI * 2); ctx.strokeStyle = col + '55'; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(sx - 16, sy); ctx.lineTo(sx - 6, sy); ctx.moveTo(sx + 6, sy); ctx.lineTo(sx + 16, sy);
        ctx.moveTo(sx, sy - 16); ctx.lineTo(sx, sy - 6); ctx.moveTo(sx, sy + 6); ctx.lineTo(sx, sy + 16);
        ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.stroke();
        ctx.beginPath(); ctx.arc(sx, sy, 3.2, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
        const bx = sx + 14, by = sy - 14, text = label ? `${num} ${label}` : num;
        ctx.font = `600 11px ${UI_FONT}`;
        const pw = Math.max(20, ctx.measureText(text).width + 12);
        rrect(ctx, bx, by - 10, pw, 20, 10); ctx.fillStyle = col; ctx.fill();
        ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(text, bx + pw / 2, by + 0.5);
      } else {
        // 风格 4：导航定位（地面光环 + 定位标 + 名称胶囊）
        ctx.beginPath(); ctx.ellipse(sx, sy, on ? 13 : 10, on ? 5.2 : 4, 0, 0, Math.PI * 2); ctx.fillStyle = col + '26'; ctx.fill();
        ctx.beginPath(); ctx.ellipse(sx, sy, 4.5, 2, 0, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
        ctx.save(); ctx.shadowColor = 'rgba(15,23,42,0.22)'; ctx.shadowBlur = 10; ctx.shadowOffsetY = 3;
        ctx.beginPath(); ctx.arc(sx, sy - 20, 12, Math.PI * 0.22, Math.PI * 0.78, true); ctx.lineTo(sx, sy - 2); ctx.closePath();
        ctx.fillStyle = col; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke(); ctx.restore();
        ctx.beginPath(); ctx.arc(sx, sy - 20, 7.5, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
        ctx.fillStyle = col; ctx.font = `700 11px ${UI_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(num, sx, sy - 19.5);
        if (label) {
          ctx.font = `500 11px ${UI_FONT}`;
          const pw = ctx.measureText(label).width + 12;
          ctx.save(); ctx.shadowColor = 'rgba(15,23,42,0.12)'; ctx.shadowBlur = 6; ctx.shadowOffsetY = 2;
          rrect(ctx, sx + 16, sy - 29, pw, 19, 9.5); ctx.fillStyle = 'rgba(255,255,255,0.94)'; ctx.fill();
          ctx.lineWidth = 1; ctx.strokeStyle = col + '44'; ctx.stroke(); ctx.restore();
          ctx.fillStyle = '#1b1f27'; ctx.textAlign = 'left'; ctx.fillText(label, sx + 22, sy - 19.5);
        }
      }
      ctx.restore();
    }
    function drawAnchors(ctx) {
      if (!anchors.length) return;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      for (let i = 0; i < anchors.length; i++) {
        const a = anchors[i];
        const sx = a.wx * view.z + view.x, sy = a.wy * view.z + view.y;
        if (sx < -60 || sx > width + 200 || sy < -60 || sy > height + 60) continue;
        drawAnchorIcon(ctx, sx, sy, i, a, a.id === activeAnchorId);
      }
      ctx.restore();
    }
    function renderAnchorStyles() {
      const box = $('.mkc-anchor-styles');
      box.innerHTML = ANCHOR_STYLES.map(([k, name]) =>
        `<button class="mkc-anchor-style${k === anchorStyle ? ' on' : ''}" data-anchor-style="${k}" title="${name}"><canvas width="88" height="88"></canvas><span>${name}</span></button>`).join('');
      const prev = anchorStyle;
      box.querySelectorAll('[data-anchor-style]').forEach(btn => {
        const c = btn.querySelector('canvas'), cx = c.getContext('2d');
        anchorStyle = btn.dataset.anchorStyle;
        cx.scale(2, 2);
        drawAnchorIcon(cx, anchorStyle === 'target' ? 18 : 22, anchorStyle === 'target' ? 26 : 36, 0, { color: ANCHOR_COLOR }, false);
      });
      anchorStyle = prev;
    }
    function renderAnchors() {
      const listEl = $('.mkc-anchor-list');
      listEl.innerHTML = anchors.map((a, i) =>
        `<button class="mkc-anchor-btn${a.id === activeAnchorId ? ' on' : ''}" data-anchor-id="${esc(a.id)}" title="${esc(a.name || `定位点 ${i + 1}`)}（快捷键 ${i + 1}）"><span>${i + 1}</span>${a.id === activeAnchorId && a.name ? `<small>${esc(a.name)}</small>` : ''}</button>`
      ).join('');
      $('.mkc-anchor-sep').hidden = !anchors.length;
      const manage = $('.mkc-anchor-manage');
      manage.innerHTML = anchors.length ? anchors.map((a, i) => `
        <div class="mkc-anchor-row" data-anchor-id="${esc(a.id)}">
          <button class="mkc-anchor-badge" data-anchor-act="jump" title="跳转到此定位点">${i + 1}</button>
          <input class="mkc-anchor-name" value="${esc(a.name || '')}" maxlength="24" placeholder="定位点 ${i + 1}" aria-label="定位点名称" />
          <button class="mkc-anchor-op" data-anchor-act="update" title="更新为当前视角">更新</button>
          <button class="mkc-anchor-op del" data-anchor-act="delete" title="删除">✕</button>
        </div>`).join('') : '<p class="mkc-anchor-empty">还没有定位点，点左下角「＋」记录当前位置</p>';
    }
    function jumpToAnchor(anchor) {
      if (!anchor) return;
      cancelAnimationFrame(anchorAnim);
      activeAnchorId = anchor.id;
      renderAnchors();
      const from = { x: view.x, y: view.y, z: view.z };
      const tz = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, anchor.z));
      const to = { x: width / 2 - anchor.wx * tz, y: height / 2 - anchor.wy * tz, z: tz };
      const t0 = performance.now(), dur = 280;
      const step = now => {
        const t = Math.min(1, (now - t0) / dur);
        const k = 1 - Math.pow(1 - t, 3);
        view.x = from.x + (to.x - from.x) * k;
        view.y = from.y + (to.y - from.y) * k;
        view.z = from.z + (to.z - from.z) * k;
        changedView();
        if (t < 1) anchorAnim = requestAnimationFrame(step); else anchorAnim = 0;
      };
      anchorAnim = requestAnimationFrame(step);
    }
    $('.mkc-anchors').addEventListener('click', e => {
      const btn = e.target.closest('[data-anchor-id]');
      if (btn) { const a = anchors.find(x => x.id === btn.dataset.anchorId); if (a) jumpToAnchor(a); return; }
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'anchor-add') {
        if (anchors.length >= 9) { toast('最多支持 9 个定位点（快捷键 1–9）'); return; }
        const c = currentCenter(), n = anchors.length + 1;
        const a = { id: uuidv7(), name: `位置 ${n}`, wx: c.wx, wy: c.wy, z: c.z };
        anchors.push(a); activeAnchorId = a.id; saveAnchors(); renderAnchors(); drawDry();
        toast(`已保存定位点 ${n}（按 ${n} 快速返回）`);
      } else if (act === 'anchor-pop') {
        const pop = $('.mkc-anchor-pop');
        const wasOpen = pop.classList.contains('on');
        closePops();
        if (!wasOpen) { renderAnchors(); renderAnchorStyles(); pop.classList.add('on'); }
      }
    });
    $('.mkc-anchor-pop').addEventListener('click', e => {
      const st = e.target.closest('[data-anchor-style]');
      if (st) { anchorStyle = st.dataset.anchorStyle; writeJson(ANCHOR_STYLE_KEY, anchorStyle); renderAnchorStyles(); drawDry(); return; }
      const row = e.target.closest('.mkc-anchor-row');
      if (!row) return;
      const a = anchors.find(x => x.id === row.dataset.anchorId);
      if (!a) return;
      const act = e.target.closest('[data-anchor-act]')?.dataset.anchorAct;
      if (act === 'jump') { jumpToAnchor(a); closePops(); }
      else if (act === 'update') { Object.assign(a, currentCenter()); saveAnchors(); renderAnchors(); drawDry(); toast(`已更新「${a.name || '定位点'}」为当前视角`); }
      else if (act === 'delete') { anchors = anchors.filter(x => x.id !== a.id); if (activeAnchorId === a.id) activeAnchorId = ''; saveAnchors(); renderAnchors(); drawDry(); }
    });
    $('.mkc-anchor-pop').addEventListener('input', e => {
      const input = e.target.closest('.mkc-anchor-name');
      if (!input) return;
      const row = input.closest('.mkc-anchor-row');
      const a = anchors.find(x => x.id === row?.dataset.anchorId);
      if (a) { a.name = input.value.trim(); saveAnchors(); renderAnchors(); }
    });

    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
    observer?.observe(root);
    global.addEventListener('resize', resize);
    renderSwatches();
    renderAnchors();
    selectTool(tool);
    syncFinger();
    setReadOnly(readOnly);
    resize();

    return {
      setReadOnly,
      /** 更换纸张后重画背景。 */
      setPaper(next) { paper = NS.paperOf({ paper: next }); root.classList.toggle('mkc-dark-paper', NS.isDarkPaper(paper.background)); drawDry(); drawWet(); },
      /** 宿主页面左上角的按钮宽度变了（例如改名）时调用，重新摆放顶部工具栏。 */
      relayout: () => layoutToolbar(),
      /** 等待所有排队中的写入完成（切换画布、关闭前调用）；有暂未写入的操作时再试一次。 */
      flush: () => {
        for (const [id, t] of noteTimers) { clearTimeout(t); noteTimers.delete(id); const cur = cache.get(id); if (cur) enqueue(() => write([{ op: 'update', element: cur.element }])); }
        if (unsaved.length) { clearTimeout(retryTimer); enqueue(() => write([])); } return chain; },
      /** 还没写进存储的操作数。 */
      get unsavedCount() { return unsaved.length; },
      destroy() {
        for (const t of noteTimers.values()) clearTimeout(t);
        observer?.disconnect();
        global.removeEventListener('resize', resize);
        global.removeEventListener('pointerup', strayUp);
        global.removeEventListener('pointercancel', strayUp);
        global.removeEventListener('keydown', onKey);
        global.removeEventListener('keyup', onKey);
        clearTimeout(queryTimer);
        clearTimeout(toastTimer);
        clearTimeout(retryTimer);
        cancelAnimationFrame(anchorAnim);
        root.innerHTML = '';
        root.classList.remove('mkc', 'mkc-is-readonly', 'mkc-dark-paper');
      },
    };
  }

  NS.mountCanvasEditor = mountCanvasEditor;
})(typeof window !== 'undefined' ? window : globalThis);
