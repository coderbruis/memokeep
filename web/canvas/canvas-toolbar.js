// 工具栏（普通脚本，挂在 window.MemoKeepCanvas.mountToolbar）：笔盒、颜色和粗细、笔与橡皮擦的设置弹窗、拖动吸附到四边。
//
// 工具设置（当前工具、每种笔的参数、颜色、橡皮擦）归这里管，存在本机 localStorage；
// 编辑器写字时向这里要笔的样式（strokeStyle），不直接读这些设置。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});
  const { PEN_TYPES, COLORS, penStyle, rgba, paintStroke, polygonPath } = NS;
  const DOCK_KEY = 'memokeep.canvas.dock', PENS_KEY = 'memokeep.canvas.pens';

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
  // 每种笔自己的笔身颜色，一眼能认出是哪支；色环和笔尖仍跟随当前颜色。
  const PEN_BODY = { fountain: '#1E2A44', ballpoint: '#2B5FBF', fineliner: '#2A2D34', pencil: '#F2C230', brush: '#6B4528', calligraphy: '#7A1F2B', marker: '#E4E7EC', crayon: '#F1EEE6', highlighter: '#FFE14D', eraser: '#3A6FD8' };
  const shade = (hex, k) => {
    const n = parseInt(hex.slice(1), 16), f = c => Math.round(k < 0 ? c * (1 + k) : c + (255 - c) * k);
    return `#${[n >> 16, (n >> 8) & 255, n & 255].map(c => f(c).toString(16).padStart(2, '0')).join('')}`;
  };
  const penDefs = id => { const c = PEN_BODY[id] || '#F3F5F8'; return `<defs>
    <linearGradient id="mkc-body-${id}" x1="0" y1="0" x2="1" y2="0">
      <stop class="mkc-b0" offset="0%" stop-color="${shade(c, -0.22)}"/><stop class="mkc-b1" offset="30%" stop-color="${shade(c, 0.35)}"/><stop class="mkc-b2" offset="72%" stop-color="${c}"/><stop class="mkc-b3" offset="100%" stop-color="${shade(c, -0.3)}"/>
    </linearGradient>
    <linearGradient id="mkc-metal-${id}" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#8b929c"/><stop offset="36%" stop-color="#e8ecf2"/><stop offset="66%" stop-color="#9ca3af"/><stop offset="100%" stop-color="#4b5563"/>
    </linearGradient>
    <linearGradient id="mkc-rubber-${id}" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#f8b4ae"/><stop offset="35%" stop-color="#f28b82"/><stop offset="100%" stop-color="#c95b54"/>
    </linearGradient>
  </defs>`; };
  function penArt(key) {
    const b = `url(#mkc-body-${key})`, m = `url(#mkc-metal-${key})`, r = `url(#mkc-rubber-${key})`;
    const arts = {
      fountain: `<rect x="6" y="30" width="14" height="34" rx="2" fill="${b}"/>
        <rect x="6" y="40" width="14" height="2" fill="#C9A24A"/>
        <rect x="6" y="33" width="14" height="4" fill="${PEN}" stroke="#fff" stroke-opacity=".5" stroke-width=".6"/>
        <path d="M7 30 L9 22 L17 22 L19 30 Z" fill="#d1d5db"/>
        <path d="M9 22 L13 4 L17 22 Z" fill="${m}"/>
        <line x1="13" y1="4" x2="13" y2="14" stroke="#1f2937" stroke-width="1"/>
        <circle cx="13" cy="15" r="1.4" fill="#1f2937"/>`,
      ballpoint: `<rect x="6.5" y="28" width="13" height="36" rx="2" fill="${b}"/>
        <rect x="6.5" y="34" width="13" height="3.5" fill="${PEN}" stroke="#fff" stroke-opacity=".55" stroke-width=".6"/>
        <path d="M6.5 28 L11.5 9 L14.5 9 L19.5 28 Z" fill="${b}"/>
        <path d="M10.8 12 L13 4 L15.2 12 Z" fill="${PEN}"/>`,
      fineliner: `<rect x="6.5" y="28" width="13" height="36" rx="2" fill="${b}"/>
        <rect x="6.5" y="33" width="13" height="2.4" fill="${PEN}" stroke="#fff" stroke-opacity=".55" stroke-width=".6"/>
        <rect x="6.5" y="38" width="13" height="2.4" fill="${PEN}" stroke="#fff" stroke-opacity=".55" stroke-width=".6"/>
        <path d="M7 28 L10.5 14 L15.5 14 L19 28 Z" fill="${b}"/>
        <path d="M10.8 14 L13 4 L15.2 14 Z" fill="${PEN}"/>`,
      pencil: `<rect x="6.5" y="28" width="13" height="36" rx="2" fill="${b}"/>
        <rect x="6.5" y="32" width="13" height="3" fill="${PEN}" opacity=".85" stroke="#fff" stroke-opacity=".55" stroke-width=".6"/>
        <path d="M6.5 28 L13 4 L19.5 28 Z" fill="#ebd0a7" stroke="#c8a878" stroke-width="0.6"/>
        <path d="M11 11.5 L13 4 L15 11.5 Z" fill="${PEN}"/>`,
      brush: `<rect x="6" y="28" width="14" height="36" rx="2" fill="${b}"/>
        <rect x="6" y="33" width="14" height="4" fill="${PEN}" stroke="#fff" stroke-opacity=".55" stroke-width=".6"/>
        <rect x="8" y="22" width="10" height="6" fill="${m}"/>
        <path d="M8.5 22 C8 14 11 8 13 3 C15 8 18 14 17.5 22 Z" fill="${PEN}"/>`,
      calligraphy: `<rect x="6" y="30" width="14" height="34" rx="2" fill="${b}"/>
        <rect x="6" y="40" width="14" height="2" fill="#C9A24A"/>
        <rect x="6" y="34" width="14" height="3.5" fill="${PEN}" stroke="#fff" stroke-opacity=".5" stroke-width=".6"/>
        <path d="M7 30 L8.5 21 L17.5 21 L19 30 Z" fill="#9ca3af"/>
        <path d="M8.5 21 L11.2 5 L14.8 5 L17.5 21 Z" fill="${m}"/>
        <line x1="13" y1="5" x2="13" y2="15" stroke="#1f2937" stroke-width="1"/>`,
      marker: `<rect x="5.5" y="26" width="15" height="38" rx="2" fill="${b}"/>
        <rect x="5.5" y="31" width="15" height="5" fill="${PEN}" stroke="#fff" stroke-opacity=".55" stroke-width=".6"/>
        <path d="M6.5 26 L9 14 L17 14 L19.5 26 Z" fill="${b}"/>
        <path d="M9.5 14 L10.8 6 L15.8 7.8 L16.5 14 Z" fill="${PEN}"/>`,
      crayon: `<rect x="6" y="26" width="14" height="38" rx="2" fill="${b}"/>
        <path d="M7.5 34 Q10 31.5 13 34 T18.5 34" fill="none" stroke="#fff" stroke-opacity=".7" stroke-width="3"/><path d="M7.5 34 Q10 31.5 13 34 T18.5 34" fill="none" stroke="${PEN}" stroke-width="1.8"/>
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
    // 笔杆（第一个带 rx="2" 的矩形）向尾部加长 60，竖排笔套里尾巴藏进工具栏左边；横排时按 slice 裁掉尾部，样子不变。
    const art = (arts[key] || arts.fountain).replace(/height="(\d+)" rx="2"/, (_, h) => `height="${+h + 60}" rx="2"`);
    return `<svg class="mkc-pen-art" viewBox="0 0 26 124" preserveAspectRatio="xMidYMin slice" aria-hidden="true">${penDefs(key)}${art}</svg>`;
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

  /** 工具栏和工具栏弹窗的 HTML，由编辑器放进页面。 */
  const markup = () => `
      <div class="mkc-zone" data-zone="top"></div><div class="mkc-zone" data-zone="bottom"></div>
      <div class="mkc-zone" data-zone="left"></div><div class="mkc-zone" data-zone="right"></div>
      <div class="mkc-toolbar mkc-glass">
        <span class="mkc-grip" title="拖动工具栏，吸附到四边">${GRIP}</span>
        <button class="mkc-tool mkc-note-btn" data-act="note" title="便利贴">${svg(ICON.note)}</button>
        <button class="mkc-tool" data-soon title="套索（后续版本）">${svg(ICON.lasso)}</button>
        <button class="mkc-tool mkc-image-btn" data-act="image" title="图片：导入，或点选画布上的图片缩放、翻转">${svg(ICON.image)}</button>
        <span class="mkc-sep"></span>
        <span class="mkc-group mkc-tray">
          ${PEN_TYPES.map(t => `<button class="mkc-tool mkc-pen" data-tool="pen" data-type="${t.key}" title="${t.name}（再点一次调整粗细等）" aria-label="${t.name}">${penArt(t.key)}</button>`).join('')}
          <button class="mkc-tool mkc-pen" data-tool="highlighter" title="荧光笔" aria-label="荧光笔">${penArt('highlighter')}</button>
          <button class="mkc-tool mkc-pen" data-tool="eraser" title="橡皮擦（再点一次调整大小和擦除方式）" aria-label="橡皮擦">${penArt('eraser')}</button>
        </span>
        <span class="mkc-sep"></span>
        <span class="mkc-group mkc-colors"></span>
        <span class="mkc-sep mkc-sep-sizes"></span>
        <span class="mkc-group mkc-sizes"></span>
        <button class="mkc-tool mkc-cur" data-act="cur" title="颜色和粗细"><i></i><b></b></button>
      </div>
      <div class="mkc-pop mkc-cur-pop">
        <h4>颜色</h4><div class="mkc-cur-colors"></div>
        <h4>粗细</h4><div class="mkc-cur-sizes"></div>
      </div>`;
  const popsMarkup = () => `
      <div class="mkc-pop mkc-pen-pop">
        <div class="mkc-pop-head"><button data-act="pen-reset">重置</button><h3 class="mkc-pop-title">钢笔</h3><button data-act="pen-adv">高级</button></div>
        <canvas class="mkc-preview"></canvas>
        <div class="mkc-rec-head"><span>推荐参数</span><button data-act="rec-fold" title="收起或展开">⌃</button></div>
        <div class="mkc-presets"></div>
        <div class="mkc-sliders">
          <label class="mkc-row"><span>稳定性<em data-v="stab"></em></span><input type="range" data-s="stab" min="0" max="1" step="0.125"></label>
          <label class="mkc-row" data-row="sens"><span>压力灵敏度<em data-v="sens"></em></span><input type="range" data-s="sens" min="0" max="1" step="0.01"></label>
          <div class="mkc-row"><span>粗细<span class="mkc-step"><button data-step="-0.1" aria-label="变细"><svg viewBox="0 0 16 16"><path d="M4 8h8"/></svg></button><em data-v="size"></em><button data-step="0.1" aria-label="变粗"><svg viewBox="0 0 16 16"><path d="M4 8h8M8 4v8"/></svg></button></span></span><input type="range" data-s="sizePos" min="0" max="1" step="0.001"></div>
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
      </div>`;

  /** ctx 即编辑器的 shared（见 canvas-editor.js 的「模块共用」）。 */
  function mountToolbar(ctx) {
    const { root } = ctx;
    const $ = sel => root.querySelector(sel);
    const $$ = sel => Array.from(root.querySelectorAll(sel));
    const toolbar = $('.mkc-toolbar');
    let tool = 'pen';
    const savedPens = ctx.readJson(PENS_KEY, {});
    const pens = Object.fromEntries(PEN_TYPES.map(t => [t.key, { ...t.def, ...(savedPens[t.key] || {}) }]));
    let penKey = PEN_TYPES.some(t => t.key === savedPens.current) ? savedPens.current : 'fountain';
    let color = COLORS.includes(savedPens.color) ? savedPens.color : COLORS[0];
    const eraser = { mode: 'partial', size: 16, hlOnly: false };
    let dock = ctx.readJson(DOCK_KEY, 'top');
    let advanced = false, recFold = savedPens.recFold === true;
    const type = () => PEN_TYPES.find(t => t.key === penKey);
    const savePens = () => ctx.writeJson(PENS_KEY, { ...pens, current: penKey, color, recFold });
    // 浓度乘在颜色的透明度上（颜色本身带透明度，存储格式不变）。
    const inked = () => { const c = color >>> 0, a = Math.round((c & 255) * Math.min(1, Math.max(0.2, pens[penKey].ink ?? 1))); return ((c & ~255) | a) >>> 0; };

    function renderSwatches() {
      toolbar.style.setProperty('--mkc-pen', rgba(color));
      root.style.setProperty('--mkc-pen', rgba(color));
      const swatches = COLORS.map(c => `<button class="mkc-swatch${c === color ? ' on' : ''}" data-color="${c}" style="--mkc-sw:${rgba(c)}"><i style="background:${rgba(c)}"></i></button>`).join('');
      const base = type().def.size;
      const sizes = SIZE_STEPS.map((m, i) => {
        const v = +(base * m).toFixed(1);
        return `<button class="mkc-size${Math.abs(pens[penKey].size - v) < 0.05 ? ' on' : ''}" data-size="${v}"><i style="height:${2 + i * 2}px"></i></button>`;
      }).join('');
      $('.mkc-colors').innerHTML = swatches;
      $('.mkc-sizes').innerHTML = sizes;
      $('.mkc-cur-colors').innerHTML = swatches;
      $('.mkc-cur-sizes').innerHTML = sizes;
      $('.mkc-cur b').textContent = String(pens[penKey].size);
    }
    function selectTool(name) {
      tool = name;
      $$('[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === name && (!b.dataset.type || b.dataset.type === penKey)));
      ctx.onToolChange();
    }
    /** 收起所有弹窗；返回刚才有没有弹窗开着。 */
    function closePops() {
      const open = $$('.mkc-pop.on');
      open.forEach(p => p.classList.remove('on'));
      $$('.mkc-note-selected').forEach(n => n.classList.remove('mkc-note-selected'));
      return open.length > 0;
    }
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
      pop.style.left = `${Math.min(ctx.width - pw - 12, Math.max(12, x))}px`;
      pop.style.top = `${Math.min(ctx.height - ph - 12, Math.max(12, y))}px`;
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
      pop.querySelector('.mkc-pop-swatches').innerHTML = COLORS.map(c => `<button class="mkc-swatch${c === color ? ' on' : ''}" data-pop-color="${c}" style="--mkc-sw:${rgba(c)}"><i style="background:${rgba(c)}"></i></button>`).join('');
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
        ctx.ink.preview(style, Float64Array.from(pts), gain, stabilization).then(polygon => {
          if (seq !== sampleSeq) return;
          c.width = w * ctx.dpr; c.height = h * ctx.dpr;
          const g = c.getContext('2d');
          g.setTransform(ctx.dpr, 0, 0, ctx.dpr, 0, 0);
          paintStroke(g, polygonPath(polygon), style.tool, style.color);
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
      ctx.ink.preview(style, Float64Array.from(pts), gain, stabilization).then(polygon => {
        if (seq !== previewSeq) return;
        c.width = w * ctx.dpr; c.height = h * ctx.dpr;
        const g = c.getContext('2d');
        g.setTransform(ctx.dpr, 0, 0, ctx.dpr, 0, 0);
        paintStroke(g, polygonPath(polygon), style.tool, style.color);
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
      if (!b || ctx.readOnly) return;
      if (b.dataset.color) { color = Number(b.dataset.color) >>> 0; savePens(); renderSwatches(); return; }
      if (b.dataset.size) { pens[penKey].size = Number(b.dataset.size); savePens(); renderSwatches(); return; }
      if (b.dataset.act === 'cur') {
        const pop = $('.mkc-cur-pop');
        if (pop.classList.contains('on')) pop.classList.remove('on'); else openPop(pop, b);
        return;
      }
      const name = b.dataset.tool;
      if (!name) return;
      ctx.onPick();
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
    $('.mkc-cur-pop').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b || ctx.readOnly) return;
      if (b.dataset.color) color = Number(b.dataset.color) >>> 0;
      else if (b.dataset.size) pens[penKey].size = Number(b.dataset.size);
      else return;
      savePens(); renderSwatches();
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
    // ---------- 工具栏拖动与吸附 ----------
    let drag = null;
    function nearestEdge(p) {
      const d = { top: p.y / ctx.height, bottom: (ctx.height - p.y) / ctx.height, left: (p.x / ctx.width) * 1.4, right: ((ctx.width - p.x) / ctx.width) * 1.4 };
      return Object.entries(d).sort((a, b) => a[1] - b[1])[0][0];
    }
    function layoutToolbar() {
      if (!ctx.width) return;
      toolbar.classList.toggle('vertical', dock === 'left' || dock === 'right');
      const w = toolbar.offsetWidth, h = toolbar.offsetHeight;
      let x, y;
      if (dock === 'top' || dock === 'bottom') {
        x = (ctx.width - w) / 2;
        y = dock === 'top' ? 18 : ctx.height - 18 - h;
        if (dock === 'top' && !ctx.slotted) {
          // 右上角留给撤销/重做，左上角留给宿主页面的按钮（返回、标题等，options.topLeftInset 给出宽度）。
          const left = Math.max(0, Number(ctx.topLeftInset?.()) || 0) + 12, right = ctx.width - w - (ctx.slotted ? 12 : $('.mkc-corner-right').offsetWidth + 36);
          if (left <= right) x = Math.min(Math.max(x, left), right);
          else { x = Math.max(12, Math.min(x, right)); y = 18 + 44 + 12; }
        }
      } else {
        x = dock === 'left' ? 18 : ctx.width - 18 - w;
        y = Math.max(ctx.slotted ? 14 : 76, (ctx.height - h) / 2);
      }
      toolbar.style.left = `${Math.max(12, x)}px`;
      toolbar.style.top = `${Math.max(12, y)}px`;
    }
    const grip = $('.mkc-grip');
    grip.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation();
      try { grip.setPointerCapture(e.pointerId); } catch { /* 指针已失效时照样拖动 */ }
      closePops();
      const p = ctx.local(e);
      drag = { id: e.pointerId, ox: p.x - toolbar.offsetLeft, oy: p.y - toolbar.offsetTop, moved: false, hot: dock };
      toolbar.classList.add('dragging');
    });
    grip.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.id) return;
      const p = ctx.local(e);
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
      if (drag.moved) { dock = drag.hot; ctx.writeJson(DOCK_KEY, dock); suppressClick = true; setTimeout(() => { suppressClick = false; }, 0); }
      drag = null;
      toolbar.classList.remove('dragging');
      root.classList.remove('mkc-docking');
      layoutToolbar();
    }
    grip.addEventListener('pointerup', endDrag);
    grip.addEventListener('pointercancel', endDrag);

    return {
      get tool() { return tool; },
      eraser,
      /** 当前笔写一笔用的样式；input 说明这支笔有没有倾角、方位角。 */
      strokeStyle: input => penStyle(type(), pens[penKey], inked(), input),
      selectTool, closePops, layout: layoutToolbar,
      render() { renderSwatches(); selectTool(tool); },
    };
  }

  Object.assign(NS, { ICON, svg, toolbarMarkup: markup, toolbarPopsMarkup: popsMarkup, mountToolbar });
})(typeof window !== 'undefined' ? window : globalThis);
