// 工具栏（普通脚本，挂在 window.MemoKeepCanvas.mountToolbar）：笔盒、颜色和粗细、笔与橡皮擦的设置弹窗、拖动吸附到四边。
//
// 工具设置（当前工具、每种笔的参数、颜色、橡皮擦）归这里管，存在本机 localStorage；
// 编辑器写字时向这里要笔的样式（strokeStyle），不直接读这些设置。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});
  const { PEN_TYPES, COLORS, penStyle, rgba, paintStroke, polygonPath } = NS;
  const laser = { key: 'laser', name: '激光笔', tool: NS.TOOL.FINELINER, fixed: true,
    def: { size: 4, trail: false, sens: 0, stab: 0, flat: 0, angle: 0 } };
  const brushes = [...PEN_TYPES, NS.HIGHLIGHTER_TYPE, laser];
  const toolOf = t => ['highlighter', 'laser'].includes(t.key) ? t.key : 'pen';
  const DOCK_KEY = 'memokeep.canvas.dock', PENS_KEY = 'memokeep.canvas.pens';
  const MAX_CASE_PENS = 5;
  const DEFAULT_PEN_CASES = [
    { id: 'daily',  icon: '📓', name: '日常笔记笔盒', sysDefault: true,  pens: ['fountain', 'calligraphy', 'highlighter'] },
    { id: 'wrong',  icon: '📝', name: '错题集笔盒',   sysDefault: false, pens: ['calligraphy', 'fineliner', 'highlighter', 'underline'] },
    { id: 'course', icon: '🎓', name: '课程学习笔盒', sysDefault: false, pens: ['fountain', 'dynamic', 'highlighter', 'laser'] },
    { id: 'sketch', icon: '🎨', name: '手账绘画笔盒', sysDefault: false, pens: ['calligraphy', 'pencil', 'brush', 'marker'] },
  ];
  function getPenCases() {
    let saved = null;
    try { saved = JSON.parse(global.localStorage?.getItem(PENS_KEY) || 'null'); } catch {}
    const list = Array.isArray(saved?.penCases) && saved.penCases.length ? saved.penCases : DEFAULT_PEN_CASES;
    return list.map(cs => ({
      id: String(cs.id || 'daily'),
      icon: String(cs.icon || '✨'),
      name: String(cs.name || '自定义笔盒').slice(0, 16),
      sysDefault: cs.id === 'daily' || cs.sysDefault === true,
      pens: Array.isArray(cs.pens) && cs.pens.length ? cs.pens.slice(0, MAX_CASE_PENS) : ['fountain', 'calligraphy', 'highlighter'],
    }));
  }
  function setActivePenCase(caseId) {
    if (!caseId) return;
    try {
      const saved = JSON.parse(global.localStorage?.getItem(PENS_KEY) || '{}') || {};
      const cases = getPenCases();
      const target = cases.find(c => c.id === caseId);
      if (!target) return;
      saved.activePenCase = target.id;
      if (target.pens.length && (!saved.current || !target.pens.includes(saved.current))) {
        saved.current = target.pens[0];
      }
      global.localStorage?.setItem(PENS_KEY, JSON.stringify(saved));
    } catch {}
  }

  const ICON = {
    pen: '<path d="M4 20l4-1 10-10-3-3L5 16l-1 4z"/><path d="M13 7l3 3"/>',
    highlighter: '<path d="M9 15l-3 3v2h4l3-3"/><path d="M9 15l7-10 3 3-7 9z"/><path d="M4 21h16" opacity=".4"/>',
    eraser: '<path d="M16 4l5 5-10 10H6l-3-3z"/><path d="M9 11l5 5M11 19h9"/>',
    lasso: '<ellipse cx="12" cy="9" rx="8" ry="5" stroke-dasharray="3 2.4"/><path d="M8 13.5c-1 2 0 4 2 5"/>',
    tape: '<path d="M2 6h20l-2 3 2 3-2 3 2 3H2l2-3-2-3 2-3zM12 6 7 18m10-12-5 12"/>',
    mindmap: '<circle cx="5" cy="12" r="2.5"/><circle cx="19" cy="6" r="2.5"/><circle cx="19" cy="18" r="2.5"/><path d="M7.5 12h4c2 0 2-6 5-6M11.5 12c2 0 2 6 5 6"/>',
    text: '<path d="M5 6V5h14v1M12 5v14M9 19h6"/>',
    image: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M20 16l-5-5-8 8"/>',
    shape: '<rect x="3.5" y="12" width="8" height="8" rx="1.5"/><circle cx="16.5" cy="7.5" r="4"/>',
    ruler: '<g transform="rotate(-45 12 12)"><rect x="2" y="8" width="20" height="8" rx="1.5"/><path d="M6 8v3m4-3v2m4-2v3m4-3v2"/></g>',
    card: '<rect x="4" y="6" width="13" height="14" rx="2"/><path d="M8 3h10a2 2 0 0 1 2 2v12"/>',
    undo: '<path d="M9 14 4.5 9.5 9 5"/><path d="M4.5 9.5h10a5 5 0 1 1 0 10h-2.5"/>',
    redo: '<path d="M15 14l4.5-4.5L15 5"/><path d="M19.5 9.5h-10a5 5 0 1 0 0 10H12"/>',
    finger: '<path d="M18 11.5V6.5a1.5 1.5 0 0 0-3 0V11"/><path d="M15 10.5V5a1.5 1.5 0 0 0-3 0v6"/><path d="M12 10.5V6.5a1.5 1.5 0 0 0-3 0v7.5"/><path d="M9 13.5 7.4 11.8a1.5 1.5 0 0 0-2.2 2l3.4 4.6A4.5 4.5 0 0 0 12.2 20h2.3a4.5 4.5 0 0 0 4.5-4.5v-4a1.5 1.5 0 0 0-1-1.4"/>',
    note: '<path d="M5 4h14v11l-5 5H5z"/><path d="M14 20v-5h5"/><path d="M8.5 9h7M8.5 12.5h4"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  };
  const svg = (d, extra = '') => `<svg class="mkc-ico" viewBox="0 0 24 24" ${extra}>${d}</svg>`;
  const GRIP = '<svg viewBox="0 0 10 16" width="10" height="16" fill="currentColor"><circle cx="2.5" cy="3" r="1.4"/><circle cx="7.5" cy="3" r="1.4"/><circle cx="2.5" cy="8" r="1.4"/><circle cx="7.5" cy="8" r="1.4"/><circle cx="2.5" cy="13" r="1.4"/><circle cx="7.5" cy="13" r="1.4"/></svg>';
  const SIZE_STEPS = [0.6, 1, 1.6];

  // 拟物立体笔盒：每支笔默认笔尖朝上（竖排工具栏时旋转 90° 朝右），笔身带圆柱明暗渐变与金属/橡胶质感，色环与笔尖跟随 --mkc-pen。
  const PEN = 'var(--mkc-pen)';
  // 每种笔自己的笔身颜色，一眼能认出是哪支；色环和笔尖仍跟随当前颜色。
  const PEN_BODY = { underline: '#0D9488', laser: '#454D61', fountain: '#1E2A44', dynamic: '#0EA5E9', ballpoint: '#2563EB', fineliner: '#272B33', pencil: '#FACC15', brush: '#B88B58', calligraphy: '#272C36', marker: '#CBD5E1', crayon: '#F1EEE6', highlighter: '#FDE047', eraser: '#E2E8F0' };
  const shade = (hex, k) => {
    const n = parseInt(hex.slice(1), 16), f = c => Math.round(k < 0 ? c * (1 + k) : c + (255 - c) * k);
    return `#${[n >> 16, (n >> 8) & 255, n & 255].map(c => f(c).toString(16).padStart(2, '0')).join('')}`;
  };
  const penDefs = (key, id) => {
    const c = PEN_BODY[key] || '#F3F5F8';
    const bodyStops = key === 'calligraphy'
      ? '<stop class="mkc-b0" offset="0%" stop-color="#181c24"/><stop class="mkc-b1" offset="32%" stop-color="#4b5563"/><stop class="mkc-b2" offset="72%" stop-color="#272c36"/><stop class="mkc-b3" offset="100%" stop-color="#0f1218"/>'
      : `<stop class="mkc-b0" offset="0%" stop-color="${shade(c, -0.24)}"/><stop class="mkc-b1" offset="32%" stop-color="${shade(c, 0.36)}"/><stop class="mkc-b2" offset="72%" stop-color="${c}"/><stop class="mkc-b3" offset="100%" stop-color="${shade(c, -0.32)}"/>`;
    return `<defs>
    <linearGradient id="mkc-body-${id}" x1="0" y1="0" x2="1" y2="0">${bodyStops}</linearGradient>
    <linearGradient id="mkc-gold-${id}" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#8c671e"/><stop offset="35%" stop-color="#f7df94"/><stop offset="68%" stop-color="#d4a744"/><stop offset="100%" stop-color="#785616"/>
    </linearGradient>
    <linearGradient id="mkc-champ-${id}" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#b59457"/><stop offset="34%" stop-color="#fbf0cc"/><stop offset="68%" stop-color="#e3c57c"/><stop offset="100%" stop-color="#9c7b3e"/>
    </linearGradient>
    <linearGradient id="mkc-darkgrip-${id}" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#1e293b"/><stop offset="35%" stop-color="#475569"/><stop offset="72%" stop-color="#334155"/><stop offset="100%" stop-color="#0f172a"/>
    </linearGradient>
    <linearGradient id="mkc-metal-${id}" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#64748b"/><stop offset="36%" stop-color="#f1f5f9"/><stop offset="66%" stop-color="#cbd5e1"/><stop offset="100%" stop-color="#475569"/>
    </linearGradient>
    <linearGradient id="mkc-rubber-${id}" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#f9a8d4"/><stop offset="35%" stop-color="#f472b6"/><stop offset="100%" stop-color="#be185d"/>
    </linearGradient>
  </defs>`;
  };
  function penArt(key, id = key) {
    const b = `url(#mkc-body-${id})`, g = `url(#mkc-gold-${id})`, ch = `url(#mkc-champ-${id})`, dg = `url(#mkc-darkgrip-${id})`, m = `url(#mkc-metal-${id})`, r = `url(#mkc-rubber-${id})`;
    // 两支钢笔共用握位和双金环，靠笔尖轮廓和漆色区分。
    const fountainBody = `<rect x="4" y="32" width="18" height="32" rx="2" fill="${b}"/>
        <rect x="4" y="42" width="18" height="3" fill="${g}"/>
        <rect x="4" y="34" width="18" height="4.5" fill="${g}"/>
        <path d="M5 32 L8 23 L18 23 L21 32 Z" fill="${b}"/>`;
    const arts = {
      fountain: `${fountainBody}
        <path d="M8 23 L12.2 4 L13.8 4 L18 23 Z" fill="${m}"/>
        <line x1="13" y1="4" x2="13" y2="16" stroke="#1f2937" stroke-width="1"/>
        <circle cx="13" cy="17" r="1.5" fill="#1f2937"/>
        <circle cx="13" cy="3.5" r="1.4" fill="${PEN}"/>`,
      // 艺术钢笔（方案 2）：曜石哑光黑杆 + 纤细香槟金双环 + 精工流金斜切宽尖，斜切锋口显示当前墨色。
      calligraphy: `<rect x="4.5" y="31" width="17" height="33" rx="2" fill="${b}"/>
        <rect x="4.5" y="34" width="17" height="2.2" fill="${ch}"/>
        <rect x="4.5" y="38.2" width="17" height="1.4" fill="${ch}" opacity=".72"/>
        <path d="M5.2 31 L8.2 22 L17.8 22 L20.8 31 Z" fill="${dg}"/>
        <rect x="8.2" y="21" width="9.6" height="1.5" rx=".5" fill="${ch}"/>
        <path d="M8.7 21 L8.4 14.5 C8.8 10.4 9.9 7.0 10.7 4.2 L15.5 5.9 C16.3 8.5 17.3 11.2 17.6 14.5 L17.3 21 Z" fill="${ch}" stroke="#8d6e35" stroke-width=".45" stroke-linejoin="round"/>
        <path d="M10.6 19.5 L10.9 14.5 L13 7.5 L15.1 14.5 L15.4 19.5" fill="none" stroke="rgba(255,255,255,.55)" stroke-width=".75"/>
        <line x1="13" y1="5.1" x2="13" y2="14.0" stroke="#473517" stroke-width=".95" stroke-linecap="round"/>
        <circle cx="13" cy="15.0" r="1.3" fill="#473517"/>
        <path d="M10.5 4.1 L15.7 5.9" stroke="${PEN}" stroke-width="2.2" stroke-linecap="round"/>`,
      // 灵动笔：湖蓝流线金属漆杆 + 银色双环 + 灵动笔锋尖
      dynamic: `<rect x="4.5" y="31" width="17" height="33" rx="2" fill="${b}"/>
        <rect x="4.5" y="34" width="17" height="3.5" fill="${m}"/>
        <rect x="4.5" y="40" width="17" height="2" fill="#e0f2fe"/>
        <path d="M5.5 31 L9 21 L17 21 L20.5 31 Z" fill="#0369a1"/>
        <path d="M9 21 L12.4 4 L13.6 4 L17 21 Z" fill="${m}"/>
        <circle cx="13" cy="3.5" r="1.5" fill="${PEN}"/>`,
      // 圆珠笔：蓝色护套握胶（带防滑纹）+ 金属细锥 + 钢珠尖
      ballpoint: `<rect x="5" y="28" width="16" height="36" rx="2" fill="${b}"/>
        <line x1="5" y1="35" x2="21" y2="35" stroke="rgba(255,255,255,0.35)" stroke-width="1.2"/>
        <line x1="5" y1="39" x2="21" y2="39" stroke="rgba(255,255,255,0.35)" stroke-width="1.2"/>
        <rect x="5" y="45" width="16" height="4" fill="${PEN}" stroke="#fff" stroke-opacity=".45" stroke-width=".6"/>
        <path d="M5.5 28 L11 10 L15 10 L20.5 28 Z" fill="${m}"/>
        <rect x="11.6" y="5" width="2.8" height="5" rx="1" fill="#64748b"/>
        <circle cx="13" cy="4" r="1.7" fill="${PEN}"/>`,
      // 针管笔：哑光工程黑灰杆 + 银环 + 阶梯金属细针管
      fineliner: `<rect x="5.5" y="30" width="15" height="34" rx="2" fill="${b}"/>
        <rect x="5.5" y="37" width="15" height="3.5" fill="#94a3b8"/>
        <rect x="5.5" y="43" width="15" height="2.5" fill="${PEN}"/>
        <path d="M6.5 30 L9.5 19 L16.5 19 L19.5 30 Z" fill="#475569"/>
        <rect x="10.2" y="13" width="5.6" height="6" fill="${m}"/>
        <rect x="12" y="4" width="2" height="9" fill="#334155"/>
        <circle cx="13" cy="3.5" r="1.1" fill="${PEN}"/>`,
      // 铅笔：经典暖黄六角木纹杆 + 削木锥 + 石墨铅芯
      pencil: `<rect x="4.5" y="28" width="17" height="36" rx="2" fill="${b}"/>
        <line x1="10" y1="28" x2="10" y2="124" stroke="rgba(161,98,7,0.35)" stroke-width="1"/>
        <line x1="16" y1="28" x2="16" y2="124" stroke="rgba(161,98,7,0.35)" stroke-width="1"/>
        <path d="M4.5 28 L13 4 L21.5 28 Q17 25 13 28 Q9 25 4.5 28 Z" fill="#f3d5b5"/>
        <path d="M10.2 12 L13 4 L15.8 12 Z" fill="${PEN}"/>`,
      // 毛笔：温润竹节木杆 + 墨黑笔箍 + 饱满水滴软毛锋
      brush: `<rect x="5" y="30" width="16" height="34" rx="2" fill="${b}"/>
        <rect x="4.5" y="46" width="17" height="3" rx="1" fill="#6b4423"/>
        <rect x="5" y="25" width="16" height="6" fill="#1e293b"/>
        <path d="M7 25 C5.5 16 9.5 8 13 2.5 C16.5 8 20.5 16 19 25 Z" fill="${PEN}"/>`,
      // 马克笔：粗壮方扁银灰工业杆 + 宽色环 + 斜切粗纤维头
      marker: `<rect x="3" y="28" width="20" height="36" rx="2" fill="${b}"/>
        <rect x="3" y="34" width="20" height="7" fill="${PEN}"/>
        <path d="M4.5 28 L7.5 17 L18.5 17 L21.5 28 Z" fill="#334155"/>
        <path d="M8 17 L9.5 5.5 L17.5 8.5 L18 17 Z" fill="${PEN}"/>`,
      // 蜡笔：饱满彩色蜡身 + 双黑环波浪纸套 + 圆润蜡锥头
      crayon: `<rect x="4" y="26" width="18" height="38" rx="2" fill="${PEN}" opacity=".88"/>
        <rect x="4" y="32" width="18" height="28" fill="rgba(255,255,255,0.28)"/>
        <rect x="4" y="35" width="18" height="2.8" fill="#1b1f27"/>
        <rect x="4" y="54" width="18" height="2.8" fill="#1b1f27"/>
        <path d="M7 45 Q10 41 13 45 T19 45" fill="none" stroke="#1b1f27" stroke-width="1.8" stroke-linecap="round"/>
        <path d="M5 26 L10.5 7 Q13 4.5 15.5 7 L21 26 Z" fill="${PEN}"/>`,
      underline: `<rect x="4" y="25" width="18" height="39" rx="2" fill="${b}"/>
        <path d="M5 25L10 10H16L21 25" fill="${r}"/><path d="M10 11V5H16V11Z" fill="${PEN}"/>
        <path d="M6 36q3 -6 7 0t7 0" stroke="white" stroke-width="2" fill="none"/>`,
      laser: `<rect x="5" y="16" width="16" height="48" rx="2" fill="${b}"/>
        <path d="M7 16V11H19V16Z" fill="${r}"/><circle cx="13" cy="6" r="4" fill="${PEN}"/>
        <circle cx="13" cy="27" r="4" stroke="#fff" fill="${PEN}"/>`,
      // 荧光笔：加粗亮黄厚杆 + 白色反光环 + 斜切荧光头
      highlighter: `<rect x="3" y="28" width="20" height="36" rx="2" fill="${b}"/>
        <rect x="3" y="34" width="20" height="5.5" fill="#fff" opacity=".55"/>
        <path d="M4.5 28 L7.5 17 L18.5 17 L21.5 28 Z" fill="#fef9c3"/>
        <path d="M8 17 L9.5 5.5 L17.5 8.5 L18 17 Z" fill="${PEN}" stroke="${PEN}" stroke-width=".8"/>`,
      // 橡皮擦：经典粉蓝双色纸套橡皮块
      eraser: `<rect x="4" y="28" width="18" height="36" rx="2" fill="${b}"/>
        <rect x="4" y="22" width="18" height="8" fill="#3b82f6"/>
        <path d="M4 22 V10 A5 5 0 0 1 9 5 H17 A5 5 0 0 1 22 10 V22 Z" fill="${r}"/>
        <rect x="7" y="8" width="3.5" height="11" rx="1.7" fill="rgba(255,255,255,0.35)"/>`,
    };
    // 笔杆（第一个带 rx="2" 的矩形）向尾部加长 60，竖排笔套里尾巴藏进工具栏左边；横排时按 slice 裁掉尾部，样子不变。
    const art = (arts[key] || arts.fountain).replace(/height="(\d+)" rx="2"/, (_, h) => `height="${+h + 60}" rx="2"`);
    return `<svg class="mkc-pen-art" viewBox="0 0 26 124" preserveAspectRatio="xMidYMin slice" aria-hidden="true">${penDefs(key, id)}${art}</svg>`;
  }

  function penButton(t, id = t.key) {
    const name = t.name + (id === t.key ? '' : ' · 副本');
    const art = penArt(t.key, id);
    return `<button type="button" class="mkc-tool mkc-pen" data-tool="${toolOf(t)}" data-type="${t.key}" data-slot="${id}" title="${name}（再点一次调整参数）" aria-label="${name}">${art}</button>`;
  }

  // 推荐参数：每种笔几组调好的组合，点一下整组套用。size 为粗细，sens 为压力灵敏度，stab 为稳定性，ink 为浓度。
  const PRESETS = {
    underline: [['波浪线', ['重点'], {}], ['双直线', ['标题'], { pattern: 5 }], ['锯齿线', ['纠错'], { pattern: 4 }]],
    laser: [['光点', ['指示'], {}], ['拖尾', ['演示'], { trail: true }]],
    highlighter: [['标记', ['正文'], {}], ['重点', ['直线'], { size: 18, ink: 0.5, straight: true }], ['点线', ['标注'], { size: 6, ink: 0.65, pattern: 1 }]],
    fountain: [['细字', ['批注'], { size: 1.6, sharpness: 0.25, sens: 0.35, stab: 0.35, ink: 1 }], ['工整', ['楷书'], { size: 2.4, sharpness: 0.5, sens: 0.55, stab: 0.4, ink: 1 }], ['行书', ['笔锋'], { size: 3.4, sharpness: 0.9, sens: 0.85, stab: 0.3, ink: 0.95 }]],
    dynamic: [['灵动', ['日常'], { size: 2.8, sens: 0.82, stab: 0.24, speed: 0.65, ink: 1 }], ['飘逸', ['连笔'], { size: 3.4, sharpness: 0.85, sens: 0.92, stab: 0.2, speed: 0.9, ink: 0.96 }], ['细锋', ['笔记'], { size: 2.0, sharpness: 0.27, sens: 0.72, stab: 0.28, speed: 0.4, ink: 1 }]],
    ballpoint: [['0.35', ['细字'], { size: 1.6, sens: 0.1, stab: 0.4, ink: 1 }], ['0.5', ['标准'], { size: 2.0, sens: 0.15, stab: 0.35, ink: 1 }], ['淡墨', ['草稿'], { size: 2.0, sens: 0.15, stab: 0.3, ink: 0.7 }]],
    fineliner: [['0.3', ['工整'], { size: 1.0, sens: 0, stab: 0.3, ink: 1 }], ['0.5', ['日常'], { size: 1.6, sens: 0, stab: 0.3, ink: 1 }], ['0.8', ['标题'], { size: 2.6, sens: 0, stab: 0.35, ink: 1 }]],
    pencil: [['素描', ['草稿'], { size: 1.6, sens: 0.8, stab: 0.05, ink: 0.75 }], ['标准', ['日常'], { size: 2.2, sens: 0.6, stab: 0.2, ink: 1 }], ['粗', ['涂色'], { size: 3.6, sens: 0.5, stab: 0.2, ink: 1 }]],
    brush: [['小楷', ['书法', '字帖'], { size: 4.5, sens: 0.85, stab: 0.45, ink: 1 }], ['标准', ['书法'], { size: 7, sens: 0.8, stab: 0.5, ink: 1 }], ['大字', ['标题'], { size: 12, sens: 0.9, stab: 0.55, ink: 0.95 }]],
    calligraphy: [
      ['日常楷书', ['横细竖粗'], {}],
      ['行书', ['连笔'], { size: 2.8, angle: 30, flat: 0.45, contrast: 0.45, sens: 0.38, speed: 0.7, stab: 0.25, streamline: 0.12 }],
      ['标题', ['横粗竖细'], { size: 5, angle: 75, flat: 0.62, contrast: 0.25, sens: 0.18, speed: 0.25, stab: 0.5 }],
    ],
    marker: [['细', ['批注'], { size: 4, sens: 0.1, stab: 0.3, ink: 1 }], ['标准', ['日常'], { size: 6, sens: 0.1, stab: 0.3, ink: 1 }], ['粗', ['标题'], { size: 10, sens: 0.1, stab: 0.35, ink: 1 }]],
    crayon: [['细', ['可爱'], { size: 3.5, sens: 0.3, stab: 0.2, ink: 1 }], ['标准', ['手账'], { size: 5, sens: 0.3, stab: 0.2, ink: 1 }], ['涂色', ['涂鸦'], { size: 9, sens: 0.3, stab: 0.15, ink: 0.85 }]],
  };
  // 设备卡片放在原有推荐之后。
  const devicePresets = {
    fountain: [['原装笔', ['压感'], { size: 1.2, sens: 0.35, sharpness: 0.58, stab: 0.25, streamline: 0.12 }],
      ['平替笔', ['等压'], { size: 1.5, sens: 0, sharpness: 0.3, stab: 0.5, streamline: 0.32 }]],
    dynamic: [['原装笔', ['压感'], { size: 1.5, sens: 0.4, sharpness: 0.6, speed: 0.45, stab: 0.125, streamline: 0.1 }],
      ['平替笔', ['无压感'], { size: 1.8, sens: 0.45, sharpness: 0.27, speed: 0.8, stab: 0.375, streamline: 0.25 }]],
    calligraphy: [['原装笔', ['压感'], { size: 4, angle: 30, contrast: 0.8, flat: 0.55, sens: 0.4, speed: 0.4 }],
      ['平替笔', ['无压感'], { size: 4, angle: 15, contrast: 0.55, flat: 0.5, sens: 0, speed: 0.65 }]],
  };
  // 从笔型默认值补全所有参数，匹配、预览、应用与重置使用同一组字段。
  function presetSettings(t, values) {
    const defaults = { ink: 1, ...(!['underline', 'laser'].includes(t.key) ? { streamline: 0 } : {}), ...t.def };
    return Object.fromEntries(Object.keys(defaults).map(k => [k, values[k] ?? defaults[k]]));
  }
  const WORD_LANGUAGES = { auto: '简体中文/English', en: 'English', zh: '简体中文' };

  /** 工具栏和工具栏弹窗的 HTML，由编辑器放进页面。 */
  const markup = () => `
      <div class="mkc-zone" data-zone="top"></div><div class="mkc-zone" data-zone="bottom"></div>
      <div class="mkc-zone" data-zone="left"></div><div class="mkc-zone" data-zone="right"></div>
      <div class="mkc-toolbar mkc-glass">
        <span class="mkc-grip" title="拖动工具栏，吸附到四边">${GRIP}</span>
        <span class="mkc-group mkc-actions">
          <button class="mkc-tool mkc-note-btn" data-act="note" title="便利贴">${svg(ICON.note)}<span class="mk-tb-lbl">便签</span></button>
          <button class="mkc-tool" data-tool="lasso" title="套索选择与截图">${svg(ICON.lasso)}<span class="mk-tb-lbl">套索</span></button>
          <button type="button" class="mkc-tool" data-tool="tape" title="胶带自测" aria-label="胶带自测">${svg(ICON.tape)}<span class="mk-tb-lbl">胶带</span></button>
          <button class="mkc-tool" data-tool="mindmap" title="手写脑图" aria-label="手写脑图">${svg(ICON.mindmap)}<span class="mk-tb-lbl">脑图</span></button>
          <button class="mkc-tool" data-tool="shape" title="图形与手绘规整">${svg(ICON.shape)}<span class="mk-tb-lbl">图形</span></button>
          <button type="button" class="mkc-tool" data-act="ruler" title="直尺" aria-label="直尺" aria-pressed="false">${svg(ICON.ruler)}<span class="mk-tb-lbl">直尺</span></button>
          <button class="mkc-tool" data-tool="text" title="插入文本框"><svg class="mkc-ico" viewBox="0 0 24 24"><path d="M5 7V4H19V7M12 4V20M8 20H16"/></svg><span class="mk-tb-lbl">文字</span></button>
          <button class="mkc-tool mkc-image-btn" data-act="image" title="图片：导入，或点选画布上的图片缩放、翻转">${svg(ICON.image)}<span class="mk-tb-lbl">图片</span></button>
        </span>
        <span class="mkc-sep"></span>
        <span class="mkc-group mkc-tray">
          ${brushes.map(t => penButton(t)).join('')}
        </span>
        <button class="mkc-tool mkc-pen mkc-eraser-btn" data-tool="eraser" title="橡皮擦（再点一次调整大小和擦除方式）" aria-label="橡皮擦">${penArt('eraser')}</button>
        <button type="button" class="mkc-tool mkc-tray-more" data-act="tray-more" title="笔盒与更多画笔" aria-label="笔盒与更多画笔"><svg class="mkc-ico" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>
        <span class="mkc-sep"></span>
        <span class="mkc-group mkc-colors"></span>
        <span class="mkc-sep mkc-sep-sizes"></span>
        <span class="mkc-group mkc-sizes"></span>
        <button class="mkc-tool mkc-cur" data-act="cur" title="颜色和粗细"><i></i><b></b></button>
      </div>
      <div class="mkc-pop mkc-cur-pop">
        <h4>预设颜色</h4><div class="mkc-cur-colors"></div>
        <div class="mkc-custom-head"><h4>自定义颜色 <em class="mkc-custom-count"></em></h4><button type="button" class="mkc-custom-edit" data-act="color-edit">编辑</button></div>
        <div class="mkc-cur-colors mkc-custom-colors"></div>
        <h4>粗细</h4><div class="mkc-cur-sizes"></div>
      </div>`;
  const popsMarkup = () => `
      <div class="mkc-pop mkc-writing-pop" role="group" aria-label="书写设置"></div>
      <div class="mkc-pop mkc-more-pens-pop" role="group" aria-label="场景笔盒与全部画笔"></div>
      <div class="mkc-drag-ghost" aria-hidden="true"></div>
      <div class="mkc-pop mkc-pen-pop">
        <div class="mkc-pop-head mkc-pop-drag" title="按住顶部可拖动并固定位置"><button data-act="pen-reset">重置</button><h3 class="mkc-pop-title">钢笔</h3><span class="mkc-pop-head-r"><button type="button" class="mkc-pin-btn" data-act="pen-pin" title="固定在画布上，边写边调参数">固定</button><button data-act="pen-adv">高级</button></span></div>
        <div class="mkc-preview-wrap">
          <canvas class="mkc-preview"></canvas>
          <div class="mkc-preview-modes">
            <button type="button" data-pmode="山水" class="on">山水</button>
            <button type="button" data-pmode="日月">日月</button>
            <button type="button" data-pmode="line">曲线</button>
          </div>
        </div>
        <div class="mkc-rec-head"><span>自定义优先 · 全部参数</span><span class="mkc-rec-head-r"><button type="button" class="mkc-rec-save" data-act="preset-add">＋ 另存为</button><button data-act="rec-fold" title="收起或展开">⌃</button></span></div>
        <div class="mkc-presets"></div>
        <button type="button" class="mkc-presets-more" data-act="presets-more" hidden></button>
        <div class="mkc-zoom-rec" hidden><span>推荐书写缩放</span><button type="button" data-act="preset-zoom"></button></div>
        <div class="mkc-preset-naming" hidden>
          <input type="text" class="mkc-preset-input" placeholder="输入配置名称，如：笔记 2.0" maxlength="20">
          <button type="button" class="mkc-preset-ok" data-act="preset-save">保存</button>
          <button type="button" class="mkc-preset-cancel" data-act="preset-cancel">取消</button>
        </div>
        <div class="mkc-sliders">
          <label class="mkc-row" data-row="stab"><span>稳定性<em data-v="stab"></em></span><input type="range" data-s="stab" min="0" max="1" step="0.125"></label>
          <label class="mkc-row" data-row="streamline" hidden><span>流线<em data-v="streamline"></em></span><input type="range" data-s="streamline" min="0" max="1" step="0.01"></label>
          <label class="mkc-row" data-row="contrast" hidden><span>笔画反差<em data-v="contrast"></em></span><input type="range" data-s="contrast" min="0" max="1" step="0.01"></label>
          <label class="mkc-switch-row" data-row="laser" hidden>激光拖尾<input type="checkbox" class="mkc-switch" data-s="trail"></label>
          <label class="mkc-row" data-row="sharpness" hidden><span>笔头尖度<em data-v="sharpness"></em></span><input type="range" data-s="sharpness" min="0" max="1" step="0.01"></label>
          <div class="mkc-row" data-row="highlight" hidden>
            <div class="mkc-seg mkc-pattern" role="group" aria-label="线型">
              <button data-pattern="0">实线</button><button data-pattern="1">点线</button><button data-pattern="2">虚线</button>
              <button data-pattern="3" hidden>波浪</button><button data-pattern="4" hidden>锯齿</button><button data-pattern="5" hidden>双线</button>
            </div>
            <label class="mkc-switch-row" data-row="straight">直线绘制<input type="checkbox" class="mkc-switch" data-s="straight"></label>
            <label class="mkc-switch-row" data-row="horizontal" hidden>水平绘制<input type="checkbox" class="mkc-switch" data-s="horizontal"></label>
          </div>
          <label class="mkc-row" data-row="waveHeight" hidden><span><span class="mkc-wave-label">波高</span><em data-v="waveHeight"></em></span><input type="range" data-s="waveHeight" min="0.5" max="16" step="0.5"></label>
          <label class="mkc-row" data-row="waveWidth" hidden><span>波宽<em data-v="waveWidth"></em></span><input type="range" data-s="waveWidth" min="1" max="32" step="0.5"></label>
          <label class="mkc-row" data-row="speed" hidden><span>速度响应<em data-v="speed"></em></span><input type="range" data-s="speed" min="0" max="1" step="0.01"></label>
          <label class="mkc-row" data-row="sens"><span>压力灵敏度<em data-v="sens"></em></span><input type="range" data-s="sens" min="0" max="1" step="0.01"></label>
          <div class="mkc-row"><span>粗细<span class="mkc-step"><button data-step="-0.1" aria-label="变细"><svg viewBox="0 0 16 16"><path d="M4 8h8"/></svg></button><em data-v="size"></em><button data-step="0.1" aria-label="变粗"><svg viewBox="0 0 16 16"><path d="M4 8h8M8 4v8"/></svg></button></span></span><input type="range" data-s="sizePos" min="0" max="1" step="0.001"></div>
          <label class="mkc-row" data-row="ink"><span>浓度<em data-v="ink"></em></span><input type="range" data-s="ink" min="0.2" max="1" step="0.01"></label>
          <label class="mkc-row" data-row="adv"><span>笔尖扁平度<em data-v="flat"></em></span><input type="range" data-s="flat" min="0" max="1" step="0.01"></label>
          <label class="mkc-row" data-row="angle"><span>笔尖角度<em data-v="angle"></em></span><input type="range" data-s="angle" min="0" max="180" step="1"></label>
        </div>
        <div class="mkc-pop-colors">
          <span>预设颜色</span><div class="mkc-pop-swatches"></div>
          <div class="mkc-custom-head"><span>自定义颜色 <em class="mkc-custom-count"></em></span><button type="button" class="mkc-custom-edit" data-act="color-edit">编辑</button></div>
          <div class="mkc-pop-swatches mkc-pop-custom"></div>
        </div>
        <div class="mkc-slot-actions">
          <button type="button" data-act="pen-copy">＋ 复制到笔盒</button>
          <button type="button" data-act="pen-remove" hidden>移除副本</button>
        </div>
      </div>
      <div class="mkc-pop mkc-eraser-pop">
        <div class="mkc-pop-head"><button data-act="eraser-reset">重置</button><h3 class="mkc-pop-title">橡皮擦</h3><span></span></div>
        <div class="mkc-er-modes">
          <button type="button" class="mkc-er-mode" data-mode="stroke">
            <span class="mkc-er-ico"><svg viewBox="0 0 28 28"><path d="M7 7c5 0 9 14 14 14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg></span>
            <span>笔画</span>
          </button>
          <button type="button" class="mkc-er-mode" data-mode="partial">
            <span class="mkc-er-ico"><svg viewBox="0 0 28 28"><path d="M6 17c2-6 5-6 6 0s4 6 6-3c1-3 3-3 4 2" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
            <span>精确</span>
          </button>
          <button type="button" class="mkc-er-mode" data-mode="lasso">
            <span class="mkc-er-ico"><svg viewBox="0 0 28 28"><circle cx="14" cy="14" r="7.5" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="3 2.5"/></svg></span>
            <span>圈选</span>
          </button>
        </div>
        <div class="mkc-sliders mkc-er-size-wrap">
          <div class="mkc-row"><span>粗细<span class="mkc-step"><button type="button" data-estep="-2" aria-label="变细"><svg viewBox="0 0 16 16"><path d="M4 8h8"/></svg></button><em data-v="esize"></em><button type="button" data-estep="2" aria-label="变粗"><svg viewBox="0 0 16 16"><path d="M4 8h8M8 4v8"/></svg></button></span></span><input type="range" data-s="esize" min="4" max="60" step="1"></div>
        </div>
        <div class="mkc-er-toggles">
          <label class="mkc-switch-row" data-row="pressure"><span>压感橡皮</span><input type="checkbox" class="mkc-switch" data-s="pressure"></label>
          <label class="mkc-switch-row"><span>同时擦除胶带</span><input type="checkbox" class="mkc-switch" data-s="eraseTape"></label>
          <label class="mkc-switch-row"><span>自动取消选择</span><input type="checkbox" class="mkc-switch" data-s="autoDeselect"></label>
          <label class="mkc-switch-row"><span>仅擦除荧光笔笔迹</span><input type="checkbox" class="mkc-switch" data-s="hlOnly"></label>
        </div>
        <button type="button" class="mkc-er-clear" data-act="eraser-clear"><span>清除本层当前页笔迹（保留跨页笔迹）</span><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="M10 12l4 4m0-4l-4 4"/></svg></button>
      </div>`;

  /** ctx 即编辑器的 shared（见 canvas-editor.js 的「模块共用」）。 */
  function mountToolbar(ctx) {
    const { root } = ctx;
    const $ = sel => root.querySelector(sel);
    const $$ = sel => Array.from(root.querySelectorAll(sel));
    const toolbar = $('.mkc-toolbar');
    let tool = 'pen', prevTool = 'pen';
    const savedPens = ctx.readJson(PENS_KEY, {});
    const canRecognize = typeof ctx.recognizeHandwriting === 'function';
    const savedNatural = savedPens.natural || {};
    const natural = {
      auto: savedNatural.auto === true, autoShape: savedNatural.autoShape === true, strength: 50,
      preserveInk: savedNatural.preserveInk === true,
      font: typeof savedNatural.font === 'string' && savedNatural.font || 'wenkai-lite',
      dynamicBold: savedNatural.dynamicBold !== false, uniform: savedNatural.uniform !== false,
      snapPaper: savedNatural.snapPaper !== false,
      preserveSymbols: savedNatural.preserveSymbols !== false,
      fixedSize: Number.isInteger(savedNatural.fixedSize) && savedNatural.fixedSize >= 0 && savedNatural.fixedSize <= 64 ? savedNatural.fixedSize : 0,
      letterSpacing: Number.isInteger(savedNatural.letterSpacing) && savedNatural.letterSpacing >= -2 && savedNatural.letterSpacing <= 8 ? savedNatural.letterSpacing : 0,
      lineHeight: Number.isFinite(savedNatural.lineHeight) && savedNatural.lineHeight >= 1.1 && savedNatural.lineHeight <= 2.0 ? +Number(savedNatural.lineHeight).toFixed(1) : 1.4,
      language: Object.keys(WORD_LANGUAGES).includes(savedNatural.language) ? savedNatural.language : 'auto',
      snap: Number.isInteger(savedNatural.snap) && savedNatural.snap >= 0 && savedNatural.snap <= 100 ? savedNatural.snap : 80,
    };
    const savedStrength = savedNatural.strength;
    if (Number.isInteger(savedStrength) && savedStrength >= 1 && savedStrength <= 100) natural.strength = savedStrength;
    // 原笔位仍使用笔型名，副本只保存自己的参数和来源笔型。旧版全局颜色仅作首次回填。
    const legacyColor = Number.isInteger(savedPens.color) && savedPens.color > 0 ? savedPens.color >>> 0 : COLORS[0];
    const highlightYellow = (NS.HIGHLIGHTER.color | 255) >>> 0;
    const slots = new Map(brushes.map(t => [t.key, t]));
    for (const [id, key] of Object.entries(savedPens.copies || {})) {
      const t = brushes.find(item => item.key === key);
      if (t && /^pen_[a-z0-9-]+$/.test(id)) slots.set(id, t);
    }
    const customPresets = (savedPens.customPresets && typeof savedPens.customPresets === 'object') ? savedPens.customPresets : {};
    const oldCalligraphy = { size: 6, sens: 0.3, flat: 0.85, angle: 40, stab: 0.4 };
    const pens = Object.fromEntries(Array.from(slots, ([id, t]) => {
      const saved = savedPens[id] || {};
      const base = t.key === 'highlighter' ? highlightYellow : t === laser ? COLORS[8] : legacyColor;
      // 旧版连没用过的笔也会写入默认值。只升级原笔位的出厂参数，保留颜色、副本和已调参数。
      const untouched = id === 'calligraphy' && !savedPens.customFirst
        && (saved.preset == null || (saved.preset === 1 && !customPresets[id]?.length))
        && Object.entries(oldCalligraphy).every(([k, v]) => saved[k] === v)
        && !saved.contrast && !saved.streamline && (saved.ink ?? 1) === 1;
      // 旧版自定义卡在推荐卡后，位置还随设备卡数量变化。首次打开按实际参数重新匹配。
      const rematch = !savedPens.customFirst && customPresets[id]?.length && saved.preset >= 0;
      const preset = untouched || rematch ? undefined : saved.preset;
      const settings = presetSettings(t, untouched ? {} : saved);
      // 已选过行书、标题或设备卡的旧笔位，按原卡补全新增的速度参数。
      if (t.key === 'calligraphy' && saved.speed == null && preset >= 0) {
        const index = preset - (customPresets[id]?.length || 0);
        const card = [...PRESETS.calligraphy, ...devicePresets.calligraphy][index];
        settings.speed = card?.[2].speed ?? settings.speed;
      }
      return [id, { ...settings, preset, color: saved.color ?? base }];
    }));
    const MAX_CUSTOM_COLORS = 6;
    const customColors = Array.isArray(savedPens.customColors)
      ? savedPens.customColors.map(c => Number(c) >>> 0).filter((c, i, a) => c > 0 && !COLORS.includes(c) && a.indexOf(c) === i).slice(0, MAX_CUSTOM_COLORS)
      : [];
    let editingColors = false;
    let penKey = slots.has(savedPens.current) ? savedPens.current : 'fountain';
    const type = () => slots.get(penKey);
    const isHighlight = () => type().key === 'highlighter';
    let lastPen = isHighlight() || type() === laser ? 'fountain' : penKey;
    let lastHighlight = isHighlight() ? penKey : 'highlighter';
    tool = toolOf(type());
    let color = pens[penKey].color;
    const eraserDefaults = { mode: 'stroke', size: 24, hlOnly: false, autoDeselect: false, pressure: false, eraseTape: false };
    const eraser = { ...eraserDefaults, ...savedPens.eraser };
    if (!['stroke', 'partial', 'lasso'].includes(eraser.mode)) eraser.mode = 'stroke';
    if (!Number.isFinite(eraser.size) || eraser.size < 4 || eraser.size > 60) eraser.size = 24;
    if (eraser.hlOnly) eraser.eraseTape = false;
    let dock = ctx.readJson(DOCK_KEY, 'top');
    let advanced = false, recFold = savedPens.recFold === true, namingPreset = false, autoSavedFlag = false;
    const normalizeCase = cs => {
      if (!cs || typeof cs !== 'object' || !cs.id) return null;
      const validPens = Array.isArray(cs.pens)
        ? cs.pens.filter((id, i, a) => slots.has(id) && a.indexOf(id) === i).slice(0, MAX_CASE_PENS)
        : [];
      if (!validPens.length) validPens.push(...Array.from(slots.keys()).slice(0, 3));
      return { id: String(cs.id), icon: String(cs.icon || '✨'), name: String(cs.name || '自定义笔盒').slice(0, 16), pens: validPens };
    };
    const savedCases = Array.isArray(savedPens.penCases) ? savedPens.penCases.map(normalizeCase).filter(Boolean) : [];
    let penCases = savedCases.length ? savedCases : DEFAULT_PEN_CASES.map(normalizeCase).filter(Boolean);
    let activeCaseId = penCases.some(c => c.id === savedPens.activePenCase) ? savedPens.activePenCase : penCases[0].id;
    const currentCase = () => penCases.find(c => c.id === activeCaseId) || penCases[0];
    let moreTab = 'cases', creatingCase = false;
    // 已有的副本笔槽确保在当前笔盒中可见，不丢失用户复制的笔。
    for (const id of slots.keys()) {
      if (id !== slots.get(id).key && !currentCase().pens.includes(id) && currentCase().pens.length < MAX_CASE_PENS) {
        currentCase().pens.push(id);
      }
    }
    const savePens = () => {
      pens[penKey].color = color;
      const copies = Object.fromEntries(Array.from(slots, ([id, t]) => [id, t.key]).filter(([id, key]) => id !== key));
      ctx.writeJson(PENS_KEY, {
        ...pens, copies, penCases, activePenCase: activeCaseId, customPresets, customColors, deviceCards: true, customFirst: true, eraser, current: penKey, color, recFold,
        // 不支持识别的宿主只更新开关和强度，保留已有的字体、语言等偏好。
        natural: canRecognize ? natural : { ...savedNatural, auto: natural.auto, autoShape: natural.autoShape, strength: natural.strength },
      });
    };
    // 浓度乘在颜色的透明度上（颜色本身带透明度，存储格式不变）。
    const inked = () => { const c = color >>> 0, a = Math.round((c & 255) * Math.min(1, Math.max(0.2, pens[penKey].ink ?? 1))); return ((c & ~255) | a) >>> 0; };

    const hexOf = c => '#' + ((c >>> 8) & 0xffffff).toString(16).padStart(6, '0');
    const parseHexColor = hex => {
      const m = String(hex || '').trim().match(/^#?([0-9a-fA-F]{6})$/);
      return m ? ((parseInt(m[1], 16) << 8) | 0xff) >>> 0 : null;
    };
    const baseSwatches = attr => COLORS.map(c => isHighlight() && c === 0xd97706ff ? highlightYellow : c).map(c =>
      `<button type="button" class="mkc-swatch" data-${attr}="${c}" style="--mkc-sw:${rgba(c)}"><i style="background:${rgba(c)}"></i></button>`
    ).join('');
    const customSwatches = attr => customColors.map(c =>
      `<button type="button" class="mkc-swatch mkc-swatch-user" data-${attr}="${c}" style="--mkc-sw:${rgba(c)}"><i style="background:${rgba(c)}"></i><span class="mkc-swatch-del" data-del-color="${c}" aria-label="删除颜色">×</span></button>`
    ).join('') + (customColors.length < MAX_CUSTOM_COLORS
      ? `<label class="mkc-swatch mkc-swatch-custom" title="添加自定义颜色"><input type="color" class="mkc-color-picker" value="${hexOf(color)}" aria-label="自定义颜色"><i>+</i></label>`
      : '');
    const sizes = SIZE_STEPS.map((_, i) => `<button class="mkc-size"><i style="height:${2 + i * 2}px"></i></button>`).join('');
    function rebuildSwatches() {
      if (!customColors.length) editingColors = false;
      $('.mkc-colors').innerHTML = baseSwatches('color');
      $('.mkc-cur-colors').innerHTML = baseSwatches('color');
      $('.mkc-custom-colors').innerHTML = customSwatches('color');
      $('.mkc-pop-swatches').innerHTML = baseSwatches('pop-color');
      $('.mkc-pop-custom').innerHTML = customSwatches('pop-color');
      for (const el of $$('.mkc-custom-count')) el.textContent = `(${customColors.length}/${MAX_CUSTOM_COLORS})`;
      for (const btn of $$('.mkc-custom-edit')) {
        btn.hidden = !customColors.length;
        btn.textContent = editingColors ? '完成' : '编辑';
      }
      for (const pop of [$('.mkc-cur-pop'), $('.mkc-pen-pop')]) pop?.classList.toggle('mkc-color-editing', editingColors);
      renderSwatches();
    }
    $('.mkc-sizes').innerHTML = $('.mkc-cur-sizes').innerHTML = sizes;
    function renderTray() {
      const c = currentCase();
      const visibleIds = Array.from(slots.keys()).filter(id => c.pens.includes(id) || id === penKey);
      $('.mkc-tray').innerHTML = visibleIds.map(id => penButton(slots.get(id), id)).join('');
      const moreBtn = $('.mkc-tray-more');
      if (moreBtn) {
        moreBtn.hidden = slots.size <= 1;
        moreBtn.classList.toggle('on', !!$('.mkc-more-pens-pop')?.classList.contains('on'));
      }
      $$('.mkc-tray [data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === tool && b.dataset.slot === penKey));
      renderSwatches();
    }
    function renderMorePens() {
      const pop = $('.mkc-more-pens-pop');
      if (!pop) return;
      const c = currentCase();
      const inIds = c.pens.filter(id => slots.has(id));
      const availIds = Array.from(slots.keys()).filter(id => !inIds.includes(id));
      const penCard = (id, inCase) => {
        const t = slots.get(id);
        const active = id === penKey && (tool === 'pen' || tool === 'highlighter' || tool === 'laser');
        const col = rgba(id === penKey ? color : pens[id].color);
        const disabled = inCase ? inIds.length <= 1 : inIds.length >= MAX_CASE_PENS;
        return `<div class="mkc-mp-card${inCase ? '' : ' avail'}${active ? ' on' : ''}" data-mp-drag="${id}" data-in-case="${inCase ? '1' : '0'}" style="--mkc-pen:${col}">
          <div class="mkc-mp-top">
            <span class="mkc-mp-art" data-type="${t.key}">${penArt(t.key, 'mp-' + id)}</span>
            <button type="button" class="mkc-mp-act ${inCase ? 'rem' : 'add'}" data-mp-toggle="${id}" ${disabled ? 'disabled' : ''} title="${inCase ? '移出笔盒' : '加入笔盒'}">${inCase ? '−' : '+'}</button>
          </div>
          <div class="mkc-mp-name"><b>${escHtml(t.name)}</b><small>${pens[id].size}pt</small></div>
        </div>`;
      };
      const shortName = escHtml(c.name.replace(/笔盒$/, ''));
      if (moreTab === 'cases') {
        const cardsHtml = penCases.map(cs => {
          const on = cs.id === activeCaseId;
          const isCustom = cs.id.startsWith('case_');
          const valid = cs.pens.filter(id => slots.has(id));
          return `<div class="mkc-case-card${on ? ' on' : ''}" data-case-pick="${escHtml(cs.id)}">
            <div class="mkc-cc-top">
              <span class="mkc-cc-title"><span>${escHtml(cs.icon)}</span><span>${escHtml(cs.name)}</span></span>
              <span class="mkc-cc-top-r">
                <span class="mkc-cc-badge">${on ? '使用中' : `${valid.length} 支`}</span>
                <button type="button" class="mkc-cc-edit" data-case-edit="${escHtml(cs.id)}">编辑</button>
                ${isCustom ? `<button type="button" class="mkc-cc-del" data-case-del="${escHtml(cs.id)}" title="删除笔盒">✕</button>` : ''}
              </span>
            </div>
            <div class="mkc-cc-preview">
              ${valid.map(id => {
                const t = slots.get(id), col = rgba(id === penKey ? color : pens[id].color);
                return `<span class="mkc-cc-mini mkc-mp-art" data-type="${t.key}" style="--mkc-pen:${col}">${penArt(t.key, 'cc-' + cs.id + '-' + id)}</span>`;
              }).join('')}
            </div>
            <div class="mkc-cc-names">${valid.map(id => escHtml(slots.get(id).name)).join(' · ')}</div>
          </div>`;
        }).join('');
        pop.innerHTML = `
          <div class="mkc-mp-seg">
            <button type="button" class="on" data-mp-tab="cases">我的笔盒 (${penCases.length})</button>
            <button type="button" data-mp-tab="pens">编辑 · ${shortName} (${inIds.length}/${MAX_CASE_PENS})</button>
          </div>
          <div class="mkc-mp-scroll">
            <div class="mkc-case-list">${cardsHtml}</div>
            ${creatingCase
              ? `<div class="mkc-new-case"><input class="mkc-new-case-inp" placeholder="输入笔盒名，如：英语精读笔盒" maxlength="16"><button type="button" data-case-act="confirm-new">创建并编辑</button></div>`
              : `<button type="button" class="mkc-add-case-cta" data-case-act="start-new">＋ 新建自定义笔盒</button>`}
          </div>`;
      } else {
        pop.innerHTML = `
          <div class="mkc-mp-seg">
            <button type="button" data-mp-tab="cases">我的笔盒 (${penCases.length})</button>
            <button type="button" class="on" data-mp-tab="pens">编辑 · ${shortName} (${inIds.length}/${MAX_CASE_PENS})</button>
          </div>
          <div class="mkc-edit-banner">
            <div class="mkc-edit-name-wrap">
              <span>${escHtml(c.icon)}</span>
              <input class="mkc-case-name-inp" value="${escHtml(c.name)}" placeholder="输入笔盒名称" maxlength="16" aria-label="笔盒名称">
            </div>
            <button type="button" data-mp-tab="cases">完成</button>
          </div>
          <div class="mkc-mp-scroll">
            <div class="mkc-drop-zone" data-drop-zone="add">
              <div class="mkc-dz-hd"><span>已装入笔盒 (${inIds.length}/${MAX_CASE_PENS})</span><span class="mkc-dz-hint">长按拖到底部移除</span></div>
              <div class="mkc-mp-grid">${inIds.map(id => penCard(id, true)).join('')}</div>
            </div>
            ${availIds.length ? `<div class="mkc-avail-zone" data-drop-zone="avail">
              <div class="mkc-dz-hd"><span>更多画笔</span><span class="mkc-dz-hint">长按拖入上方添加</span></div>
              <div class="mkc-mp-grid">${availIds.map(id => penCard(id, false)).join('')}</div>
            </div>` : ''}
          </div>
          <div class="mkc-trash-zone" data-drop-zone="trash">🗑️ 拖到此处移出笔盒</div>`;
      }
      clampPop(pop);
    }
    function addPenToCase(id) {
      const c = currentCase();
      if (!slots.has(id) || c.pens.includes(id)) return;
      if (c.pens.length >= MAX_CASE_PENS) { ctx.toast?.(`每个笔盒最多装 ${MAX_CASE_PENS} 支笔`); return; }
      c.pens.push(id);
      savePens();
      renderTray();
      renderMorePens();
      layoutToolbar();
      ctx.toast?.(`已将「${slots.get(id).name}」加入${c.name}`);
    }
    function removePenFromCase(id) {
      const c = currentCase();
      if (!c.pens.includes(id)) return;
      if (c.pens.length <= 1) { ctx.toast?.('笔盒里至少保留 1 支笔'); return; }
      c.pens = c.pens.filter(x => x !== id);
      if (penKey === id) selectTool(toolOf(slots.get(c.pens[0])), c.pens[0]);
      savePens();
      renderTray();
      renderMorePens();
      layoutToolbar();
      ctx.toast?.(`已将「${slots.get(id).name}」移出${c.name}`);
    }
    renderTray();
    rebuildSwatches();
    function removeCustomColor(target) {
      const idx = customColors.indexOf(target >>> 0);
      if (idx < 0) return;
      customColors.splice(idx, 1);
      if (color === (target >>> 0)) color = COLORS[0];
      rebuildSwatches();
      savePens();
      syncPenPop();
    }
    function applyCustomHex(hex, saveToPalette = true) {
      const c = parseHexColor(hex);
      if (!c) return;
      color = c;
      if (saveToPalette && !COLORS.includes(c) && !customColors.includes(c) && customColors.length < MAX_CUSTOM_COLORS) {
        customColors.push(c);
        rebuildSwatches();
      } else {
        renderSwatches();
      }
      savePens();
      syncPenPop();
    }
    function renderSwatches() {
      for (const button of $$('.mkc-tray [data-slot]')) {
        const id = button.dataset.slot;
        button.style.setProperty('--mkc-pen', rgba(id === penKey ? color : pens[id].color));
        button.title = `${slots.get(id).name} · ${pens[id].size} pt · ${hexOf(id === penKey ? color : pens[id].color)}`;
      }
      toolbar.style.setProperty('--mkc-pen', rgba(color));
      root.style.setProperty('--mkc-pen', rgba(color));
      for (const b of $$('.mkc-swatch[data-color], .mkc-swatch[data-pop-color]')) b.classList.toggle('on', Number(b.dataset.color || b.dataset.popColor) === color);
      for (const inp of $$('.mkc-color-picker')) inp.value = hexOf(color);
      renderSizes();
    }
    function renderSizes() {
      const base = type().def.size;
      for (const group of [$('.mkc-sizes'), $('.mkc-cur-sizes')]) {
        SIZE_STEPS.forEach((m, i) => {
          const b = group.children[i], size = +(base * m).toFixed(1);
          if (Number(b.dataset.size) !== size) b.dataset.size = size;
          b.classList.toggle('on', Math.abs(pens[penKey].size - size) < 0.05);
        });
      }
      $('.mkc-cur b').textContent = String(pens[penKey].size);
    }
    function selectTool(name, slot) {
      // 切到图形和脑图后使用上次的普通笔，避免继承荧光笔的颜色和线型。
      if (['shape', 'mindmap', 'lasso'].includes(name) && (isHighlight() || type() === laser)) slot = lastPen;
      if (slot || name === 'pen' || name === 'highlighter') {
        const next = slot || (name === 'pen' ? lastPen : lastHighlight);
        if (penKey !== next) {
          penKey = next;
          if (isHighlight()) lastHighlight = next; else if (type() !== laser) lastPen = next;
          color = pens[next].color;
          namingPreset = autoSavedFlag = editingColors = false;
          savePens();
          rebuildSwatches();
        }
      }
      if (name === 'eraser' && tool !== 'eraser') prevTool = tool;
      tool = name;
      $$('[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === name && (!b.dataset.slot || b.dataset.slot === penKey)));
      ctx.onToolChange();
    }
    let penPinned = false, penPopPos = ctx.readJson('memokeep.canvas.penPopPos', null);
    /** 收起所有弹窗；返回刚才有没有弹窗开着。已固定的笔设置面板在写字时不自动关闭。 */
    function closePops(force = false) {
      const open = $$('.mkc-pop.on').filter(p => force || !p.classList.contains('mkc-pop-pinned'));
      if (open.includes(writingPop)) ctx.writingBtn.setAttribute('aria-expanded', 'false');
      open.forEach(p => p.classList.remove('on'));
      $('.mkc-tray-more')?.classList.remove('on');
      $$('.mkc-note-selected').forEach(n => n.classList.remove('mkc-note-selected'));
      return open.length > 0;
    }
    function popTopInset(x, pw) {
      const bar = ctx.slotted ? ctx.writingBtn?.closest('.mk-canvas-bar') : $('.mkc-corner-right');
      if (!bar) return 12;
      const bounds = bar.getBoundingClientRect(), area = root.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return 12;
      const barL = bounds.left - area.left;
      const barR = bounds.right - area.left;
      const barB = bounds.bottom - area.top;
      if (x + pw + 8 > barL && x - 8 < barR) return Math.max(12, Math.ceil(barB + 10));
      return 12;
    }
    function clampPop(pop) {
      if (!pop || !pop.classList.contains('on')) return;
      const pw = pop.offsetWidth;
      const curL = parseFloat(pop.style.left) || 12;
      const curT = parseFloat(pop.style.top) || 12;
      const x = Math.min(Math.max(12, ctx.width - pw - 12), Math.max(12, curL));
      const minTop = popTopInset(x, pw);
      pop.style.maxHeight = `${Math.max(220, ctx.height - minTop - 12)}px`;
      const ph = pop.offsetHeight;
      pop.style.left = `${x}px`;
      pop.style.top = `${Math.min(Math.max(minTop, ctx.height - ph - 12), Math.max(minTop, curT))}px`;
    }
    ctx.clampPop = clampPop;
    function openPop(pop, button) {
      ctx.outline?.close();
      closePops(pop.classList.contains('mkc-pen-pop'));
      pop.classList.add('on');
      if (pop.classList.contains('mkc-pen-pop') && penPopPos && Number.isFinite(penPopPos.x) && Number.isFinite(penPopPos.y)) {
        pop.style.left = `${penPopPos.x}px`;
        pop.style.top = `${penPopPos.y}px`;
        clampPop(pop);
        return;
      }
      const r = root.getBoundingClientRect(), b = button.getBoundingClientRect();
      const bx = b.left - r.left, by = b.top - r.top, pw = pop.offsetWidth, ph = pop.offsetHeight;
      let x, y;
      if (dock === 'top') { x = bx + b.width / 2 - 44; y = by + b.height + 14; }
      else if (dock === 'bottom') { x = bx + b.width / 2 - 44; y = by - 14 - ph; }
      else if (dock === 'left') { x = bx + b.width + 14; y = by - 40; }
      else { x = bx - 14 - pw; y = by - 40; }
      pop.style.left = `${x}px`;
      pop.style.top = `${y}px`;
      clampPop(pop);
    }
    // 粗细按对数刻度。艺术钢笔保留旧书法笔的 24pt 上限，兼容已有的粗笔预设。
    const sizeRange = () => [0.5, type().key === 'calligraphy' ? 24 : Math.max(6, type().def.size * 4)];
    const sizeToPos = v => { const [a, b] = sizeRange(); return Math.log(Math.min(b, Math.max(a, v)) / a) / Math.log(b / a); };
    const posToSize = t => { const [a, b] = sizeRange(); return +(a * Math.pow(b / a, t)).toFixed(1); };
    const customOf = () => Array.isArray(customPresets[penKey]) ? customPresets[penKey] : [];
    const presetsOf = () => [
      ...customOf().map(c => ({ id: c.id, name: c.name, tag: '自定义', custom: true, p: presetSettings(type(), c) })),
      ...[...PRESETS[type().key], ...(devicePresets[type().key] || [])].map(([name, tags, p]) => ({ name, tag: tags.join(' · '), custom: false, zoom: devicePresets[type().key] ? 3 : null, p: presetSettings(type(), p) })),
    ];
    let showAllPresets = false, previewMode = '山水';
    function matchPreset(presets) {
      const s = pens[penKey];
      const matches = item => item && Object.entries(item.p).every(([k, v]) => s[k] === v);
      return matches(presets[s.preset]) ? s.preset : presets.findIndex(matches);
    }
    const escHtml = s => String(s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
    // 书写设置始终跟随顶栏的加号，不随笔盒的停靠方向移动。
    const writingPop = $('.mkc-writing-pop');
    function positionWriting() {
      const r = root.getBoundingClientRect(), b = ctx.writingBtn.getBoundingClientRect();
      writingPop.style.setProperty('--mkc-writing-right', (r.right - b.right - 6) + 'px');
      writingPop.style.setProperty('--mkc-writing-top', Math.max(12, b.bottom - r.top + 12) + 'px');
    }
    const handwriting = mountHandwriting();
    function mountHandwriting() {
      const pop = writingPop;
      const model = canRecognize && ctx.store?.inkModel;
      let warmupTimer;
      function warmup() {
        if (!model?.warmup) return;
        clearTimeout(warmupTimer);
        if (!natural.auto || natural.preserveInk || ctx.readOnly) return;
        // 给开页后立即落笔留出时间。已经书写时改走正常识别，不并发加载多套模型。
        warmupTimer = setTimeout(() => {
          if (natural.auto && !natural.preserveInk && !ctx.readOnly && ctx.idle()) model.warmup(natural.language);
        }, 400);
      }
      warmup();
      const models = [];
      if (model?.chinese) models.push({ language: 'zh', name: '中文手写', act: 'ink-model-zh', api: model.chinese });
      if (model) models.push({ language: 'en', name: '英文连笔', act: 'ink-model', api: model });
      const scale = '<div class="mkc-levels" aria-hidden="true"><span>弱</span><span>标准</span><span>强</span></div>';
      const row = (key, title) => `<label class="mkc-switch-row"><span>${title}</span><input type="checkbox" class="mkc-switch" data-natural="${key}"></label>`;
      const link = (act, title) => `<button type="button" class="mkc-setting-link" data-act="${act}">${title}<span></span></button>`;
      const sparklePen = svg('<path d="M6 21l1-4 10-13a2.3 2.3 0 0 1 3.6 2.8l-10 13L6 21Zm8.5-13.5 3.6 2.8M7 2v6M4 5h6M3.5 10v3M2 11.5h3"/>');
      const sparkleShape = svg('<rect x="3.5" y="11.5" width="8.5" height="8.5" rx="1.8"/><circle cx="16.5" cy="7.5" r="4"/><path d="M18.5 15v5M16 17.5h5"/>');
      pop.innerHTML = `
        <div class="mkc-writing-menu">
          ${link('pen-natural', sparklePen + '实时字迹美化')}
          <label class="mkc-switch-row mkc-writing-shape-row">
            <span class="mkc-writing-row-label">${sparkleShape}实时图形美化</span>
            <input type="checkbox" class="mkc-switch" data-writing-shape>
          </label>
          <label class="mkc-switch-row mkc-writing-shape-row">
            <span class="mkc-writing-row-label">显示菜单名称</span>
            <input type="checkbox" class="mkc-switch" data-writing-labels>
          </label>
          <label class="mkc-switch-row mkc-writing-shape-row">
            <span class="mkc-writing-row-label">画布显示番茄钟</span>
            <input type="checkbox" class="mkc-switch" data-writing-pomo>
          </label>
          <label class="mkc-switch-row mkc-writing-shape-row">
            <span class="mkc-writing-row-label">画布显示屏幕宠物</span>
            <input type="checkbox" class="mkc-switch" data-writing-pet>
          </label>
        </div>
        <div class="mkc-natural-pages" hidden>
          <div class="mkc-natural-head">
            <button type="button" data-act="natural-back" aria-label="返回上一级">${svg('<path d="M16 3l-9 9 9 9"/>')}</button>
            <h3></h3>
            <span class="mkc-natural-head-r"><input type="checkbox" class="mkc-switch mkc-hw-head-sw" data-natural="auto" aria-label="实时字迹美化"></span>
          </div>
          <div data-pen-page="实时字迹美化">
            ${canRecognize ? `
              <div class="mkc-seg mkc-hw-mode-seg" role="group" aria-label="美化方式">
                <button type="button" data-beautify="font">转手写字体</button>
                <button type="button" data-beautify="ink">保留手写</button>
              </div>
              <div data-word-options class="mkc-hw-s1">
                <div class="mkc-hw-preview" data-hw-preview-box>
                  <div class="mkc-hw-preview-text" data-hw-preview>春风入画，字迹整齐清晰\nMemoKeep 实时排版预览</div>
                  <span class="mkc-hw-preview-badge" data-hw-badge></span>
                </div>
                <div class="mkc-hw-quick2">
                  <button type="button" class="mkc-hw-chip" data-act="word-fonts"><small>书写字体</small><b><span></span><i>›</i></b></button>
                  <button type="button" class="mkc-hw-chip" data-act="word-language"><small>书写语言</small><b><span></span><i>›</i></b></button>
                </div>
                ${models.length ? `<div class="mkc-hw-models">${models.map(m => `<button type="button" class="mkc-hw-model-pill" data-act="${m.act}" disabled>${m.name}模型<span aria-live="polite">检查中…</span></button>`).join('')}</div>` : ''}
                <div class="mkc-hw-card">
                  <div class="mkc-hw-slider">
                    <div class="mkc-hw-slider-top">
                      <span>字号大小</span>
                      <span class="mkc-hw-step">
                        <button type="button" data-hw-step="fixedSize" data-d="-2" aria-label="减小字号">−</button>
                        <em data-v="fixedSize">自动</em>
                        <button type="button" data-hw-step="fixedSize" data-d="2" aria-label="增大字号">+</button>
                      </span>
                    </div>
                    <input type="range" data-natural="fixedSize" min="0" max="48" step="2">
                  </div>
                  <div class="mkc-hw-slider">
                    <div class="mkc-hw-slider-top">
                      <span>字间距</span>
                      <span class="mkc-hw-step">
                        <button type="button" data-hw-step="letterSpacing" data-d="-1" aria-label="减小字间距">−</button>
                        <em data-v="letterSpacing">标准</em>
                        <button type="button" data-hw-step="letterSpacing" data-d="1" aria-label="增大字间距">+</button>
                      </span>
                    </div>
                    <input type="range" data-natural="letterSpacing" min="-2" max="8" step="1">
                  </div>
                  <div class="mkc-hw-slider">
                    <div class="mkc-hw-slider-top">
                      <span>行间距</span>
                      <span class="mkc-hw-step">
                        <button type="button" data-hw-step="lineHeight" data-d="-0.1" aria-label="减小行间距">−</button>
                        <em data-v="lineHeight">1.4×</em>
                        <button type="button" data-hw-step="lineHeight" data-d="0.1" aria-label="增大行间距">+</button>
                      </span>
                    </div>
                    <input type="range" data-natural="lineHeight" min="1.1" max="2.0" step="0.1">
                  </div>
                  <div class="mkc-hw-slider">
                    <div class="mkc-hw-slider-top">
                      <span>吸附强度</span>
                      <span class="mkc-hw-step">
                        <button type="button" data-hw-step="snap" data-d="-10" aria-label="减弱吸附">−</button>
                        <em data-v="snap">80%</em>
                        <button type="button" data-hw-step="snap" data-d="10" aria-label="增强吸附">+</button>
                      </span>
                    </div>
                    <input type="range" data-natural="snap" min="0" max="100" step="5">
                  </div>
                </div>
                <div class="mkc-setting-card mkc-hw-switches">
                  ${row('snapPaper', '吸附纸张横线 / 网格')}
                  ${row('uniform', '统一整行字号')}
                  ${row('dynamicBold', '动态加粗')}
                  ${row('preserveSymbols', '标点与特殊符号保留原笔迹')}
                </div>
              </div>
            ` : ''}
            <div class="mkc-setting-card" data-ink-options>
              <label class="mkc-row"><span>美化强度<em data-v="natural"></em></span><input type="range" data-natural="strength" min="1" max="100" step="1"></label>
              ${scale}
            </div>
          </div>
          ${canRecognize ? `
          <div data-pen-page="书写字体" hidden>
            <div class="mkc-font-preview">
              <div class="mkc-font-preview-hd">
                <span>当前：<b data-font-cur></b></span>
                <button type="button" data-act="import-word-font" class="mkc-font-imp">＋ 导入字体</button>
                <input type="file" accept=".ttf,.otf" data-word-import hidden>
              </div>
              <div class="mkc-font-preview-sample" data-font-sample></div>
            </div>
            <div class="mkc-word-fonts"></div>
          </div>
          <div data-pen-page="书写语言" hidden>
            <div class="mkc-setting-card">${Object.entries(WORD_LANGUAGES).map(([id, label]) =>
              `<button type="button" class="mkc-setting-choice" data-word-language="${id}">${label}</button>`).join('')}</div>
          </div>
          ` : ''}
        </div>`;
      const menu = $('.mkc-writing-menu'), entry = $('[data-act="pen-natural"]'), shapeToggle = $('[data-writing-shape]'), labelsToggle = $('[data-writing-labels]'), pomoToggle = $('[data-writing-pomo]'), petToggle = $('[data-writing-pet]'), pages = $('.mkc-natural-pages');
      const boardHost = ctx.root.closest('.mk-canvas-board') || ctx.root;
      const readShowLabels = () => ctx.readJson('memokeep.canvas.showLabels', true) !== false;
      const readShowPomo = () => ctx.readJson('memokeep.canvas.showPomodoro', true) !== false;
      const readShowPet = () => ctx.readJson('memokeep.canvas.showPet', true) !== false;
      boardHost.classList.toggle('mkc-hide-labels', !readShowLabels());
      const file = $('[data-word-import]'), importBtn = $('[data-act="import-word-font"]');
      for (const m of models) m.button = $(`[data-act="${m.act}"]`);
      const visibleModel = m => !natural.preserveInk && (natural.language === 'auto' || natural.language === m.language);
      async function updateModel(m, download) {
        if (m.loading || !visibleModel(m)) return;
        m.loading = true;
        const modelBtn = m.button;
        const label = modelBtn.querySelector('span');
        modelBtn.disabled = true;
        label.textContent = download ? '下载中…' : '检查中…';
        try {
          const ready = await (download ? m.api.download() : m.api.status());
          if (ctx.disposed) return;
          label.textContent = ready ? '已就绪' : download ? '重新下载' : '下载';
          modelBtn.disabled = !!ready;
        } catch (error) {
          if (ctx.disposed) return;
          global.MemoKeepDiagnostics?.record('ink.model', error);
          modelBtn.disabled = false;
          label.textContent = '重试下载';
          ctx.toast(m.name + '模型暂不可用，继续使用系统识别');
        } finally { m.loading = false; }
      }
      let page = '', watchingFonts = false;
      function sync() {
        $('[data-act="pen-natural"] span').textContent = natural.auto ? '已开启' : '已关闭';
        $('[data-natural="auto"]').checked = natural.auto;
        if (shapeToggle) shapeToggle.checked = natural.autoShape;
        if (labelsToggle) labelsToggle.checked = readShowLabels();
        if (pomoToggle) pomoToggle.checked = readShowPomo();
        if (petToggle) petToggle.checked = readShowPet();
        if (canRecognize) {
          $('[data-word-options]').hidden = natural.preserveInk;
          $('[data-ink-options]').hidden = !natural.preserveInk;
          for (const b of pages.querySelectorAll('[data-beautify]')) {
            const on = b.dataset.beautify === (natural.preserveInk ? 'ink' : 'font');
            b.classList.toggle('on', on);
            b.setAttribute('aria-pressed', String(on));
          }
        }
        if (!canRecognize || natural.preserveInk) {
          $('[data-natural="strength"]').value = natural.strength;
          $('[data-v="natural"]').textContent = natural.strength + '%';
          return;
        }
        if (!watchingFonts) {
          watchingFonts = true;
          NS.wordFontsReady?.then(() => {
            if (ctx.disposed) return;
            if (page === '书写字体') fonts();
            sync();
          });
        }
        for (const key of ['dynamicBold', 'uniform', 'snapPaper', 'preserveSymbols']) $(`[data-natural="${key}"]`).checked = natural[key];
        $('[data-natural="snap"]').value = natural.snap;
        $('[data-v="snap"]').textContent = natural.snap + '%';
        $('[data-natural="fixedSize"]').value = natural.fixedSize;
        $('[data-v="fixedSize"]').textContent = natural.fixedSize ? natural.fixedSize + 'px' : '自动';
        $('[data-natural="letterSpacing"]').value = natural.letterSpacing;
        $('[data-v="letterSpacing"]').textContent = natural.letterSpacing ? natural.letterSpacing + 'px' : '标准';
        const lh = Number.isFinite(natural.lineHeight) ? natural.lineHeight : 1.4;
        const lhInput = $('[data-natural="lineHeight"]');
        if (lhInput) lhInput.value = lh;
        const lhVal = $('[data-v="lineHeight"]');
        if (lhVal) lhVal.textContent = lh.toFixed(1) + '×';
        $('[data-act="word-language"] span').textContent = WORD_LANGUAGES[natural.language];
        for (const m of models) m.button.hidden = !visibleModel(m);
        const font = NS.wordFonts().find(f => f.id === natural.font) || { id: 'hand', name: '手写体' };
        $('[data-act="word-fonts"] span').textContent = font.name;
        const livePrev = $('[data-hw-preview]');
        if (livePrev) {
          const sz = natural.fixedSize || 22;
          livePrev.textContent = '春风入画，字迹整齐清晰\nMemoKeep 实时排版预览';
          livePrev.style.fontFamily = NS.wordFont(font.id);
          livePrev.style.fontSize = Math.min(34, Math.max(14, sz)) + 'px';
          livePrev.style.letterSpacing = (natural.letterSpacing || 0) + 'px';
          livePrev.style.lineHeight = String(lh);
          livePrev.style.fontWeight = natural.dynamicBold ? '600' : '400';
        }
        const liveBox = $('[data-hw-preview-box]');
        if (liveBox) liveBox.classList.toggle('is-plain', !natural.snapPaper);
        const liveBadge = $('[data-hw-badge]');
        if (liveBadge) {
          const szLabel = natural.fixedSize ? natural.fixedSize + 'px' : '自动';
          const lsLabel = natural.letterSpacing ? natural.letterSpacing + 'px' : '标准';
          liveBadge.textContent = `${szLabel} · 字距 ${lsLabel} · 行距 ${lh.toFixed(1)}×`;
        }
        const curName = $('[data-font-cur]');
        if (curName) curName.textContent = font.name;
        const curSample = $('[data-font-sample]');
        if (curSample) {
          if (font.preview) {
            curSample.innerHTML = `<img src="${escHtml(font.preview)}" alt="" draggable="false">`;
          } else {
            curSample.innerHTML = '<span class="mkc-font-sample-txt">春风入画 · Good</span>';
            curSample.firstElementChild.style.fontFamily = NS.wordFont(font.id);
          }
        }
        for (const b of pages.querySelectorAll('[data-word-font], [data-word-language]')) {
          const on = b.dataset.wordFont === font.id || b.dataset.wordLanguage === natural.language;
          b.classList.toggle('on', on);
          b.setAttribute('aria-pressed', String(on));
        }
      }
      function fonts() {
        const list = $('.mkc-word-fonts');
        list.innerHTML = NS.wordFonts().map(({ id, name, preview }) =>
          `<button type="button" class="mkc-font-card" data-word-font="${escHtml(id)}">
            <span class="mkc-font-chk" aria-hidden="true">✓</span>
            ${preview ? `<img src="${escHtml(preview)}" alt="" draggable="false">` : ''}
            <span class="mkc-font-label">${escHtml(name)}</span>
          </button>`
        ).join('');
        for (const card of list.querySelectorAll('[data-word-font]')) {
          if (!card.querySelector('img')) card.style.fontFamily = NS.wordFont(card.dataset.wordFont);
        }
      }
      function open(next) {
        page = next;
        menu.hidden = !!page;
        pages.hidden = !page;
        if (page) {
          $('.mkc-natural-head h3').textContent = page;
          const headSw = $('.mkc-hw-head-sw');
          if (headSw) headSw.hidden = page !== '实时字迹美化';
          for (const el of pages.querySelectorAll('[data-pen-page]')) el.hidden = el.dataset.penPage !== page;
          if (page === '书写字体') fonts();
          if (page === '实时字迹美化') for (const m of models) updateModel(m, false);
        }
        sync();
        pop.scrollTop = 0;
      }
      function toggle() {
        if (ctx.readOnly) return;
        const wasOpen = pop.classList.contains('on');
        closePops();
        if (wasOpen) return;
        positionWriting();
        pop.classList.add('on');
        ctx.writingBtn.setAttribute('aria-expanded', 'true');
        open('');
      }
      entry.addEventListener('click', () => open('实时字迹美化'));
      shapeToggle?.addEventListener('change', () => {
        if (ctx.readOnly) return;
        natural.autoShape = shapeToggle.checked;
        savePens();
      });
      labelsToggle?.addEventListener('change', () => {
        const show = labelsToggle.checked;
        try { global.localStorage?.setItem('memokeep.canvas.showLabels', JSON.stringify(show)); } catch {}
        boardHost.classList.toggle('mkc-hide-labels', !show);
        global.dispatchEvent?.(new CustomEvent('memokeep:canvas-labels', { detail: { show } }));
      });
      global.addEventListener?.('memokeep:canvas-labels', ev => {
        if (labelsToggle && typeof ev.detail?.show === 'boolean') labelsToggle.checked = ev.detail.show;
        if (!ctx.disposed && !drag) layoutToolbar();
      });
      pomoToggle?.addEventListener('change', () => {
        const show = pomoToggle.checked;
        try { global.localStorage?.setItem('memokeep.canvas.showPomodoro', JSON.stringify(show)); } catch {}
        global.dispatchEvent?.(new CustomEvent('memokeep:canvas-pomodoro', { detail: { show } }));
      });
      petToggle?.addEventListener('change', () => {
        const show = petToggle.checked;
        try { global.localStorage?.setItem('memokeep.canvas.showPet', JSON.stringify(show)); } catch {}
        global.dispatchEvent?.(new CustomEvent('memokeep:canvas-pet', { detail: { show } }));
      });
      pages.addEventListener('click', e => {
        const b = e.target.closest('button');
        if (!b || ctx.readOnly) return;
        const { act, wordFont, wordLanguage, hwStep } = b.dataset;
        if (hwStep) {
          const d = Number(b.dataset.d);
          if (hwStep === 'fixedSize') {
            if (d > 0) natural.fixedSize = natural.fixedSize === 0 ? 24 : Math.min(48, natural.fixedSize + d);
            else natural.fixedSize = natural.fixedSize <= 14 ? 0 : Math.max(14, natural.fixedSize + d);
          } else if (hwStep === 'letterSpacing') {
            natural.letterSpacing = Math.min(8, Math.max(-2, (natural.letterSpacing || 0) + d));
          } else if (hwStep === 'lineHeight') {
            natural.lineHeight = Math.min(2.0, Math.max(1.1, +((natural.lineHeight || 1.4) + d).toFixed(1)));
          } else if (hwStep === 'snap') {
            natural.snap = Math.min(100, Math.max(0, (natural.snap || 0) + d));
          }
          savePens();
          sync();
          return;
        }
        if (b.dataset.beautify) {
          const preserve = b.dataset.beautify === 'ink';
          if (preserve === natural.preserveInk) return;
          natural.preserveInk = preserve;
          ctx.onHandwritingChange?.();
          savePens();
          warmup();
          return open('实时字迹美化');
        }
        if (act === 'natural-back') return open(page === '实时字迹美化' ? '' : '实时字迹美化');
        if (act === 'word-fonts') return open('书写字体');
        if (act === 'word-language') return open('书写语言');
        const download = models.find(m => m.act === act);
        if (download && !download.button.disabled) return updateModel(download, true);
        if (act === 'import-word-font') return file.click();
        if (wordFont) natural.font = wordFont;
        else if (wordLanguage) natural.language = wordLanguage;
        else return;
        savePens();
        if (wordLanguage) { warmup(); open('实时字迹美化'); }
        else {
          if (natural.auto) NS.loadWordFont?.({ handwriting: { font: wordFont }, text: '中A' });
          sync();
        }
      });
      pages.addEventListener('input', e => {
        if (ctx.readOnly) return;
        const key = e.target.dataset.natural;
        if (key === 'strength') return setStrength(Number(e.target.value));
        if (key === 'snap' || key === 'fixedSize' || key === 'letterSpacing' || key === 'lineHeight') {
          let v = Number(e.target.value);
          if (key === 'fixedSize' && v > 0 && v < 14) v = v <= 6 ? 0 : 14;
          if (key === 'lineHeight') v = +Math.min(2.0, Math.max(1.1, v)).toFixed(1);
          natural[key] = v;
          sync();
        } else if (key === 'auto' || key === 'dynamicBold' || key === 'uniform' || key === 'snapPaper') {
          natural[key] = e.target.checked;
          sync();
        } else return;
        savePens();
        if (key === 'auto') warmup();
      });
      file?.addEventListener('change', async () => {
        const item = file.files?.[0];
        file.value = '';
        if (!item || ctx.readOnly || importBtn.disabled) return;
        importBtn.disabled = true;
        try {
          const font = await NS.importWordFont(item);
          if (ctx.disposed) return;
          natural.font = font.id;
          savePens(); fonts(); sync();
        } catch (error) { if (!ctx.disposed) ctx.toast(error.message || '字体导入失败'); }
        finally { importBtn.disabled = false; }
      });
      return { toggle, sync };
    }
    function setStrength(value) {
      natural.strength = value;
      savePens();
      handwriting.sync();
    }
    function syncPenPop() {
      const t = type(), s = pens[penKey], pop = $('.mkc-pen-pop');
      if (s.ink == null) s.ink = 1;
      const presets = presetsOf(), hit = matchPreset(presets);
      if (s.preset == null || s.preset >= presets.length) s.preset = hit;
      const activeItem = presets[s.preset];
      const badge = autoSavedFlag && activeItem?.custom
        ? '<small class="mkc-saved-pill">已自动保存</small>'
        : (hit < 0 ? '<small>已修改</small>' : '');
      pop.querySelector('.mkc-pop-title').innerHTML = `${t.name}${badge}`;
      const target = activeItem?.p || presetSettings(t, {});
      pop.querySelector('[data-act="pen-reset"]').disabled = Object.entries(target).every(([k, v]) => s[k] === v);
      pop.querySelector('[data-act="pen-remove"]').hidden = t.key === penKey;
      pop.querySelector('.mkc-slot-actions').hidden = !!ctx.readOnly;
      pop.querySelector('[data-row="sharpness"]').hidden = t.def.sharpness == null;
      if (t.def.sharpness != null) {
        pop.querySelector('[data-s="sharpness"]').value = s.sharpness;
        pop.querySelector('[data-v="sharpness"]').textContent = Math.round(s.sharpness * 100) + '%';
      }
      const line = t.key === 'underline', pointer = t === laser;
      const zoom = presets[hit]?.zoom;
      const zoomButton = pop.querySelector('[data-act="preset-zoom"]');
      pop.querySelector('.mkc-zoom-rec').hidden = recFold || !zoom;
      if (zoom) {
        zoomButton.disabled = Math.abs(ctx.view.z - zoom) < 0.005;
        zoomButton.textContent = (zoomButton.disabled ? '当前 ' : '调整至 ') + (zoom * 100) + '%';
      }
      pop.querySelector('[data-act="pen-adv"]').hidden = line || pointer;
      pop.querySelector('[data-row="stab"]').hidden = line || pointer;
      pop.querySelector('[data-row="ink"]').hidden = pointer;
      pop.querySelector('[data-row="laser"]').hidden = !pointer;
      pop.querySelector('[data-s="trail"]').checked = !!s.trail;
      for (const key of ['streamline', 'contrast', 'waveHeight', 'waveWidth']) {
        const show = key === 'streamline' ? advanced && s.streamline != null : key === 'contrast' ? s.contrast != null
          : line && s.pattern >= 3 && (key !== 'waveWidth' || s.pattern !== 5);
        pop.querySelector(`[data-row="${key}"]`).hidden = !show;
        if (!show) continue;
        pop.querySelector(`[data-s="${key}"]`).value = s[key];
        pop.querySelector(`[data-v="${key}"]`).textContent = key.startsWith('wave') ? s[key].toFixed(1) : Math.round(s[key] * 100) + '%';
      }
      pop.querySelector('.mkc-wave-label').textContent = s.pattern === 5 ? '双线间距' : '波高';
      pop.querySelector('[data-row="highlight"]').hidden = s.pattern == null;
      if (line && s.pattern === 5) pop.querySelector('[data-v="waveHeight"]').textContent = (2 * Math.max(s.size, s.waveHeight)).toFixed(1);
      if (s.pattern != null) {
        pop.querySelector('[data-row="straight"]').hidden = !isHighlight();
        pop.querySelector('[data-row="horizontal"]').hidden = !line;
        pop.querySelector('[data-s="horizontal"]').checked = !!s.horizontal;
        pop.querySelector('[data-s="straight"]').checked = s.straight;
        for (const button of pop.querySelectorAll('[data-pattern]')) {
          button.hidden = line ? button.dataset.pattern === '1' : Number(button.dataset.pattern) > 2;
          const active = Number(button.dataset.pattern) === s.pattern;
          button.classList.toggle('on', active);
          button.setAttribute('aria-pressed', String(active));
        }
      }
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
      const speedRow = pop.querySelector('[data-row="speed"]');
      speedRow.hidden = t.def.speed == null;
      if (!speedRow.hidden) {
        speedRow.title = t.key === 'calligraphy' ? '慢写饱满，快写纤细。无压感笔也能使用' : '慢写饱满，快写纤细。压力灵敏度为零时保持等压';
        const speed = pop.querySelector('[data-s="speed"]');
        speed.value = s.speed;
        speed.disabled = t.key === 'dynamic' && !s.sens;
        pop.querySelector('[data-v="speed"]').textContent = speed.disabled ? '等压' : `${Math.round(s.speed * 100)}%`;
      }
      pop.querySelector('[data-row="sens"]').hidden = !!t.fixed;
      pop.querySelector('[data-row="adv"]').hidden = !advanced || line || pointer;
      pop.querySelector('[data-row="angle"]').hidden = t.key !== 'calligraphy' && (!advanced || s.flat < 0.02);
      pop.querySelector('[data-act="rec-fold"]').classList.toggle('folded', recFold);
      const list = pop.querySelector('.mkc-presets');
      const moreBtn = pop.querySelector('.mkc-presets-more');
      list.hidden = recFold;
      const visiblePresets = showAllPresets ? presets : presets.slice(0, 6);
      if (moreBtn) {
        moreBtn.hidden = recFold || presets.length <= 6;
        moreBtn.textContent = showAllPresets ? '收起部分推荐 ⌃' : `展开全部 (${presets.length}) ⌄`;
      }
      const sig = `${penKey}:${presets.length}:${visiblePresets.length}:${presets.map(p => p.id || p.name).join(',')}`;
      if (list.dataset.sig !== sig) {
        list.dataset.sig = sig;
        list.innerHTML = visiblePresets.map((item, i) => `
          <div class="mkc-preset${i === hit ? ' on' : ''}" role="button" tabindex="0" data-preset="${i}"${item.custom ? ` data-custom-id="${escHtml(item.id)}"` : ''}>
            ${item.custom ? `<button type="button" class="mkc-preset-del" data-preset-del="${escHtml(item.id)}" aria-label="删除预设">×</button>` : ''}
            <canvas></canvas>
            <div class="mkc-preset-name" title="${escHtml(item.name)}">${escHtml(item.name)}</div>
            <div class="mkc-preset-meta"><i class="${item.custom ? 'is-custom' : ''}">${escHtml(item.tag)}</i><em>${Number(item.p.size).toFixed(1)}pt</em></div>
          </div>`).join('');
      } else {
        visiblePresets.forEach((item, i) => {
          const card = list.children[i];
          if (!card) return;
          card.classList.toggle('on', i === hit);
          if (item.custom && i === s.preset) card.querySelector('em').textContent = Number(item.p.size).toFixed(1) + 'pt';
        });
      }
      const namingBox = pop.querySelector('.mkc-preset-naming');
      if (namingBox) namingBox.hidden = !namingPreset || recFold;
      if (previewFrame === null) previewFrame = requestAnimationFrame(() => {
        previewFrame = null;
        if (ctx.disposed || !pop.classList.contains('on')) return;
        drawPreview();
        if (!recFold) drawPresetSamples(list);
      });
      clampPop(pop);
    }
    // 手写样字的分笔轨迹，坐标基于 40 × 40 的字格。每条轨迹独立处理压感和提笔。
    const letters = {
      山: [[[19,4],[20,7],[19,20],[19,30]], [[5,15],[6,18],[6,33],[11,32],[24,30],[33,30]], [[34,12],[35,15],[34,27],[33,34]]],
      水: [[[18,3],[20,5],[20,19],[19,34],[18,37],[13,33]], [[4,16],[14,14],[12,19],[8,26],[2,31]],
        [[33,9],[31,13],[24,18]], [[21,12],[24,19],[31,27],[38,31]]],
      日: [[[9,6],[10,12],[10,35]], [[10,8],[23,6],[30,6],[30,16],[29,35]],
        [[11,20],[18,19],[25,18]], [[10,32],[20,31],[29,31]]],
      月: [[[12,5],[12,15],[11,23],[8,31],[3,37]], [[12,6],[24,4],[31,4],[31,23],[30,36],[24,32]],
        [[12,16],[21,15],[26,14]], [[11,25],[19,24],[26,23]]],
      大: [[[5,17],[12,16],[26,14],[35,13]], [[21,4],[21,8],[19,18],[16,25],[11,31],[3,36]],
        [[20,16],[23,22],[29,29],[37,34]]],
      小: [[[19,4],[21,7],[21,24],[20,35],[15,32]], [[11,15],[10,19],[4,27]], [[28,14],[34,20],[36,25]]],
    };
    function sampleGlyphs(text, w, h) {
      const scale = Math.min((w - 10) / 84, (h - 5) / 40);
      return Array.from(text).flatMap((letter, index) => letters[letter].map(path => {
        const points = [];
        for (let j = 0; j < path.length - 1; j++) {
          const [x, y] = path[j], [dx, dy] = path[j + 1];
          const steps = Math.ceil(Math.hypot(dx - x, dy - y) / 2);
          for (let i = j ? 1 : 0; i <= steps; i++) {
            const k = i / steps, u = (j + k) / (path.length - 1);
            const pressure = 0.28 + 0.49 * Math.sin(u * Math.PI) + 0.13 * Math.cos(u * 2 * Math.PI + j);
            points.push(w / 2 + (index * 44 - 42 + x + k * (dx - x)) * scale,
              h / 2 + (y + k * (dy - y) - 20) * scale, pressure, 0, 0, points.length);
          }
        }
        return Float64Array.from(points);
      }));
    }
    let previewFrame = null;
    const previews = new WeakMap();
    // 同一个画布只请求有变化的样字。每张卡片独立判断，主预览刷新不会丢掉其他样字的回包。
    function paintPreview(c, { style, gain, stabilization }, points, text = null) {
      const w = c.clientWidth, h = c.clientHeight, dpr = ctx.dpr;
      if (!w || !h) return;
      if (type() === laser) {
        const settings = c.closest('[data-preset]');
        const p = settings ? presetsOf()[Number(settings.dataset.preset)].p : pens[penKey];
        previews.delete(c);
        c.width = w * dpr; c.height = h * dpr;
        const g = c.getContext('2d');
        g.scale(dpr, dpr);
        g.shadowBlur = 6 * dpr;
        g.shadowColor = g.fillStyle = g.strokeStyle = rgba(color);
        const x = p.trail ? w * 0.8 : w / 2;
        if (p.trail) {
          const fade = g.createLinearGradient(w * 0.2, 0, x, 0);
          fade.addColorStop(0, rgba(color, 0)); fade.addColorStop(1, rgba(color));
          g.strokeStyle = fade; g.lineWidth = p.size;
          g.beginPath(); g.moveTo(w * 0.2, h * 0.65);
          g.bezierCurveTo(w * 0.5, -h * 0.2, w * 0.55, h, x, h / 2); g.stroke();
        }
        g.beginPath(); g.arc(x, h / 2, Math.max(2, p.size), 0, Math.PI * 2); g.fill();
        return;
      }
      const key = JSON.stringify([w, h, dpr, style, gain, stabilization, text]);
      if (previews.get(c) === key) return;
      previews.set(c, key);
      const sample = text ? sampleGlyphs(text, w, h) : Float64Array.from(points(w, h));
      ctx.ink.preview({ ...style, finished: true }, sample, gain, stabilization).then(polygon => {
        if (ctx.disposed || !c.isConnected || previews.get(c) !== key) return;
        c.width = w * dpr; c.height = h * dpr;
        const g = c.getContext('2d');
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        for (const path of text ? polygon : [polygon]) paintStroke(g, polygonPath(path), style.tool, style.color);
      }, () => { if (previews.get(c) === key) previews.delete(c); });
    }
    function drawPresetSamples(list) {
      const presets = presetsOf();
      Array.from(list.children).forEach((card, i) => {
        const item = presets[i];
        const canvas = card?.querySelector('canvas');
        if (!item || !canvas) return;
        const { p } = item;
        const highlight = isHighlight() || type().key === 'underline' || type() === laser || !!p.pattern;
        const text = highlight ? null : ['山水', '日月', '大小'][i % 3];
        canvas.setAttribute('aria-label', text || type().name + '线型');
        const size = highlight ? Math.min(p.size, 24) : Math.min(p.size, 5);
        const config = penStyle(type(), { ...p, size }, ((color & ~255) | Math.round((color & 255) * p.ink)) >>> 0);
        paintPreview(canvas, config, (w, h) => [12, h / 2, 0.5, 0, 0, 0, w - 12, h / 2, 0.5, 0, 0, 90], text);
      });
    }
    function applyPreset(i) {
      const item = presetsOf()[i];
      if (!item) return;
      autoSavedFlag = false;
      Object.assign(pens[penKey], item.p, { preset: i });
      savePens(); renderSwatches(); syncPenPop();
    }
    function autoSaveCustomIfActive() {
      const s = pens[penKey];
      const item = presetsOf()[s.preset];
      if (!item?.custom) { autoSavedFlag = false; return; }
      const target = customOf().find(c => c.id === item.id);
      if (!target) return;
      Object.assign(target, presetSettings(type(), s));
      autoSavedFlag = true;
    }
    function saveCurrentCustomPreset() {
      const pop = $('.mkc-pen-pop');
      const input = pop.querySelector('.mkc-preset-input');
      const s = pens[penKey];
      const name = (input?.value || '').trim() || `${type().name} ${s.size.toFixed(1)}`;
      if (!Array.isArray(customPresets[penKey])) customPresets[penKey] = [];
      const entry = { id: `cp_${Date.now()}`, name, ...presetSettings(type(), s) };
      customPresets[penKey].unshift(entry);
      s.preset = 0;
      namingPreset = false;
      savePens(); syncPenPop();
      ctx.toast(`已保存预设「${name}」`);
    }
    // 预览区用真实的笔迹核心计算完整汉字或曲线，与实际写出来的效果完全一致。
    function drawPreview() {
      const s = pens[penKey], isLineOnly = isHighlight() || type().key === 'underline' || type() === laser || !!s.pattern;
      const modesEl = $('.mkc-pen-pop .mkc-preview-modes');
      if (modesEl) {
        modesEl.hidden = isLineOnly;
        modesEl.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.pmode === previewMode));
      }
      const text = !isLineOnly && previewMode !== 'line' ? previewMode : null;
      const scaleSize = text ? Math.min(s.size * 1.15, 7) : Math.min(s.size * 1.6, 18);
      const config = penStyle(type(), { ...s, size: scaleSize }, inked());
      paintPreview($('.mkc-preview'), config, (w, h) => {
        const pts = [];
        for (let i = 0; i <= 80; i++) {
          const t = i / 80;
          pts.push(30 + t * (w - 60), h / 2 - Math.sin(t * Math.PI * 2) * (config.style.straight ? 0 : 20), 0.25 + 0.7 * Math.sin(t * Math.PI), 0, 0, i * 8);
        }
        return pts;
      }, text);
    }
    function syncEraserPop() {
      const pop = $('.mkc-eraser-pop');
      pop.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === eraser.mode));
      const sizeWrap = pop.querySelector('.mkc-er-size-wrap');
      if (sizeWrap) sizeWrap.hidden = eraser.mode === 'lasso';
      pop.querySelector('[data-s="esize"]').value = eraser.size;
      pop.querySelector('[data-v="esize"]').textContent = `${eraser.size.toFixed(1)}`;
      pop.querySelector('[data-row="pressure"]').hidden = eraser.mode === 'lasso';
      for (const key of ['hlOnly', 'autoDeselect', 'pressure', 'eraseTape']) {
        pop.querySelector(`[data-s="${key}"]`).checked = !!eraser[key];
      }
      clampPop(pop);
    }

    function changeSlot(copy) {
      const t = type();
      let id = t.key;
      if (copy) {
        id = 'pen_' + ctx.newId();
        slots.set(id, t);
        pens[id] = { ...pens[penKey] };
        customPresets[id] = customOf().map(item => ({ ...item }));
        if (!currentCase().pens.includes(id)) currentCase().pens.push(id);
      } else {
        if (id === penKey) return;
        slots.delete(penKey);
        for (const cs of penCases) cs.pens = cs.pens.filter(x => x !== penKey);
        delete pens[penKey];
        delete customPresets[penKey];
      }
      closePops();
      renderTray();
      selectTool(toolOf(t), id);
      layoutToolbar();
      const button = $('.mkc-tray .on');
      button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (copy) {
        const pop = $('.mkc-pen-pop');
        openPop(pop, button);
        syncPenPop();
        pop.scrollTop = 0;
      }
    }

    let suppressClick = false;
    toolbar.addEventListener('click', e => {
      if (suppressClick) { suppressClick = false; return; }
      const b = e.target.closest('button');
      if (!b || (ctx.readOnly && !['tape', 'laser', 'lasso'].includes(b.dataset.tool))) return;
      if (b.dataset.color) { color = Number(b.dataset.color) >>> 0; savePens(); renderSwatches(); return; }
      if (b.dataset.size) { pens[penKey].size = Number(b.dataset.size); autoSaveCustomIfActive(); savePens(); renderSwatches(); return; }
      if (b.dataset.act === 'cur') {
        const pop = $('.mkc-cur-pop');
        if (pop.classList.contains('on')) pop.classList.remove('on'); else openPop(pop, b);
        return;
      }
      if (b.dataset.act === 'tray-more') {
        const pop = $('.mkc-more-pens-pop');
        if (pop.classList.contains('on')) {
          pop.classList.remove('on');
          b.classList.remove('on');
          return;
        }
        creatingCase = false;
        openPop(pop, b);
        b.classList.add('on');
        renderMorePens();
        return;
      }
      const name = b.dataset.tool;
      if (!name) return;
      ctx.onPick();
      // 笔盒里换一种笔：直接切过去；再点同一支才打开设置。
      if (b.dataset.slot && b.dataset.slot !== penKey) {
        closePops(); selectTool(name, b.dataset.slot);
        return;
      }
      const pops = { laser: ['.mkc-pen-pop', syncPenPop], pen: ['.mkc-pen-pop', syncPenPop], highlighter: ['.mkc-pen-pop', syncPenPop], eraser: ['.mkc-eraser-pop', syncEraserPop] };
      if (tool === name && pops[name]) {
        const pop = $(pops[name][0]);
        if (pop.classList.contains('on')) { pop.classList.remove('on'); return; }
        openPop(pop, b); pop.scrollTop = 0; pops[name][1](); clampPop(pop);
        return;
      }
      closePops();
      selectTool(name);
    });
    const morePop = $('.mkc-more-pens-pop'), dragGhost = $('.mkc-drag-ghost');
    let mpDrag = null, mpSuppressClick = false;
    const hitEl = (el, x, y) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    };
    const cleanupMpDrag = () => {
      if (!mpDrag) return;
      clearTimeout(mpDrag.timer);
      mpDrag.el?.classList.remove('dragging-src');
      dragGhost?.classList.remove('on', 'danger');
      morePop?.querySelector('[data-drop-zone="add"]')?.classList.remove('ready-add', 'hot-add');
      morePop?.querySelector('[data-drop-zone="trash"]')?.classList.remove('show', 'hot');
      mpDrag = null;
    };
    morePop?.addEventListener('pointerdown', e => {
      if (e.target.closest('button, input')) return;
      const card = e.target.closest('[data-mp-drag]');
      if (!card) return;
      const id = card.dataset.mpDrag, inCase = card.dataset.inCase === '1';
      const d = { pid: e.pointerId, id, inCase, el: card, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, active: false, timer: null };
      d.timer = setTimeout(() => {
        if (mpDrag !== d) return;
        d.active = true;
        mpSuppressClick = true;
        try { morePop.setPointerCapture(d.pid); } catch { /* 指针已释放时照常处理 */ }
        d.el.classList.add('dragging-src');
        const t = slots.get(d.id), col = rgba(d.id === penKey ? color : pens[d.id].color);
        if (dragGhost && t) {
          dragGhost.style.setProperty('--mkc-pen', col);
          dragGhost.innerHTML = `<div class="mkc-mp-top"><span class="mkc-mp-art" data-type="${t.key}">${penArt(t.key, 'ghost-' + d.id)}</span>
            <span class="mkc-ghost-tag">${d.inCase ? '拖到底部移除' : '拖到上方加入'}</span></div>
            <div class="mkc-mp-name"><b>${escHtml(t.name)}</b><small>${pens[d.id].size}pt</small></div>`;
          dragGhost.style.left = `${d.x}px`;
          dragGhost.style.top = `${d.y}px`;
          dragGhost.classList.add('on');
          dragGhost.classList.toggle('danger', d.inCase);
        }
        const addZone = morePop.querySelector('[data-drop-zone="add"]');
        const trashZone = morePop.querySelector('[data-drop-zone="trash"]');
        if (!d.inCase && addZone) {
          addZone.classList.add('ready-add');
          const h = addZone.querySelector('.mkc-dz-hint');
          if (h) h.textContent = '拖到这里松手加入';
        }
        if (d.inCase && trashZone) trashZone.classList.add('show');
      }, 200);
      mpDrag = d;
    });
    morePop?.addEventListener('pointermove', e => {
      if (!mpDrag || e.pointerId !== mpDrag.pid) return;
      mpDrag.x = e.clientX; mpDrag.y = e.clientY;
      if (!mpDrag.active) {
        if (Math.hypot(e.clientX - mpDrag.sx, e.clientY - mpDrag.sy) > 10) cleanupMpDrag();
        return;
      }
      e.preventDefault();
      if (dragGhost) { dragGhost.style.left = `${e.clientX}px`; dragGhost.style.top = `${e.clientY}px`; }
      const addZone = morePop.querySelector('[data-drop-zone="add"]');
      const trashZone = morePop.querySelector('[data-drop-zone="trash"]');
      const availZone = morePop.querySelector('[data-drop-zone="avail"]');
      if (!mpDrag.inCase) {
        const over = hitEl(addZone, e.clientX, e.clientY);
        addZone?.classList.toggle('hot-add', over);
        const h = addZone?.querySelector('.mkc-dz-hint');
        if (h) h.textContent = over ? '松手立刻加入笔盒 ✓' : '拖到这里松手加入';
      } else {
        const over = hitEl(trashZone, e.clientX, e.clientY) || hitEl(availZone, e.clientX, e.clientY);
        trashZone?.classList.toggle('hot', over);
        if (trashZone) trashZone.textContent = over ? '🗑️ 松手移出当前笔盒' : '🗑️ 拖到此处移出笔盒';
      }
    });
    const endMpDrag = e => {
      if (!mpDrag || e.pointerId !== mpDrag.pid) return;
      const d = mpDrag;
      if (d.active) {
        const addZone = morePop.querySelector('[data-drop-zone="add"]');
        const trashZone = morePop.querySelector('[data-drop-zone="trash"]');
        const availZone = morePop.querySelector('[data-drop-zone="avail"]');
        const doAdd = !d.inCase && hitEl(addZone, e.clientX, e.clientY);
        const doRem = d.inCase && (hitEl(trashZone, e.clientX, e.clientY) || hitEl(availZone, e.clientX, e.clientY));
        cleanupMpDrag();
        if (doAdd) addPenToCase(d.id);
        else if (doRem) removePenFromCase(d.id);
        setTimeout(() => { mpSuppressClick = false; }, 60);
      } else {
        cleanupMpDrag();
      }
    };
    morePop?.addEventListener('pointerup', endMpDrag);
    morePop?.addEventListener('pointercancel', cleanupMpDrag);
    morePop?.addEventListener('input', e => {
      if (!e.target.classList.contains('mkc-case-name-inp')) return;
      const val = e.target.value.trim();
      if (!val) return;
      const c = currentCase();
      c.name = val.slice(0, 16);
      savePens();
      const tabBtn = morePop.querySelector('[data-mp-tab="pens"]');
      if (tabBtn) tabBtn.textContent = `编辑 · ${c.name.replace(/笔盒$/, '')} (${c.pens.filter(id => slots.has(id)).length}/${MAX_CASE_PENS})`;
    });
    morePop?.addEventListener('keydown', e => {
      if (e.target.classList.contains('mkc-new-case-inp') && e.key === 'Enter') {
        e.preventDefault();
        morePop.querySelector('[data-case-act="confirm-new"]')?.click();
      }
    });
    morePop?.addEventListener('click', e => {
      if (mpSuppressClick) { mpSuppressClick = false; return; }
      const tab = e.target.closest('[data-mp-tab]');
      if (tab) { moreTab = tab.dataset.mpTab; creatingCase = false; renderMorePens(); return; }
      const editCase = e.target.closest('[data-case-edit]');
      if (editCase) {
        e.stopPropagation();
        activeCaseId = editCase.dataset.caseEdit;
        const c = currentCase();
        if (!c.pens.includes(penKey) && slots.has(c.pens[0])) selectTool(toolOf(slots.get(c.pens[0])), c.pens[0]);
        moreTab = 'pens'; creatingCase = false;
        savePens(); renderTray(); renderMorePens(); layoutToolbar();
        return;
      }
      const delCase = e.target.closest('[data-case-del]');
      if (delCase) {
        e.stopPropagation();
        const cid = delCase.dataset.caseDel;
        penCases = penCases.filter(x => x.id !== cid);
        if (!penCases.length) penCases = DEFAULT_PEN_CASES.map(normalizeCase).filter(Boolean);
        if (activeCaseId === cid) {
          activeCaseId = penCases[0].id;
          const first = currentCase().pens[0];
          if (slots.has(first)) selectTool(toolOf(slots.get(first)), first);
        }
        savePens(); renderTray(); renderMorePens(); layoutToolbar();
        return;
      }
      const pickCase = e.target.closest('[data-case-pick]');
      if (pickCase) {
        activeCaseId = pickCase.dataset.casePick;
        const c = currentCase();
        if (!c.pens.includes(penKey) && slots.has(c.pens[0])) selectTool(toolOf(slots.get(c.pens[0])), c.pens[0]);
        savePens(); renderTray(); renderMorePens(); layoutToolbar();
        ctx.toast?.(`已切换至「${c.name}」`);
        return;
      }
      const act = e.target.closest('[data-case-act]')?.dataset.caseAct;
      if (act === 'start-new') {
        creatingCase = true; renderMorePens();
        morePop.querySelector('.mkc-new-case-inp')?.focus();
        return;
      }
      if (act === 'confirm-new') {
        const val = (morePop.querySelector('.mkc-new-case-inp')?.value || '').trim();
        if (!val) return;
        const name = (val.endsWith('笔盒') ? val : val + '笔盒').slice(0, 16);
        const initPens = ['fountain', 'highlighter'].filter(id => slots.has(id));
        const cid = 'case_' + Date.now();
        penCases.push({ id: cid, icon: '✨', name, pens: initPens.length ? initPens : [Array.from(slots.keys())[0]] });
        activeCaseId = cid;
        moreTab = 'pens'; creatingCase = false;
        savePens(); renderTray(); renderMorePens(); layoutToolbar();
        return;
      }
      const tog = e.target.closest('[data-mp-toggle]');
      if (tog) {
        e.stopPropagation();
        const id = tog.dataset.mpToggle;
        if (currentCase().pens.includes(id)) removePenFromCase(id);
        else addPenToCase(id);
        return;
      }
      const card = e.target.closest('[data-mp-drag]');
      if (!card) return;
      const id = card.dataset.mpDrag, t = slots.get(id);
      if (!t) return;
      ctx.onPick();
      selectTool(toolOf(t), id);
      renderTray();
      renderMorePens();
      layoutToolbar();
    });
    $('.mkc-pen-pop').addEventListener('click', e => {
      const delColor = e.target.closest('[data-del-color]');
      if (delColor) { e.stopPropagation(); removeCustomColor(Number(delColor.dataset.delColor)); return; }
      const del = e.target.closest('[data-preset-del]');
      if (del) {
        e.stopPropagation();
        const id = del.dataset.presetDel;
        const s = pens[penKey], removed = presetsOf().findIndex(item => item.id === id);
        if (removed < 0) return;
        if (s.preset === removed) s.preset = -1;
        else if (s.preset > removed) s.preset--;
        autoSavedFlag = false;
        customPresets[penKey] = customOf().filter(c => c.id !== id);
        savePens(); syncPenPop();
        return;
      }
      const card = e.target.closest('[data-preset]');
      if (card) { applyPreset(Number(card.dataset.preset)); return; }
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.pmode) { previewMode = b.dataset.pmode; drawPreview(); return; }
      const act = b.dataset.act, s = pens[penKey];
      if (act === 'color-edit') { editingColors = !editingColors; rebuildSwatches(); return; }
      if (act === 'preset-zoom') {
        const presets = presetsOf(), zoom = presets[matchPreset(presets)]?.zoom;
        if (zoom && ctx.zoomWriting(zoom)) closePops();
        return;
      }
      if (act === 'pen-copy' || act === 'pen-remove') return changeSlot(act === 'pen-copy');
      if (b.dataset.pattern != null) {
        s.pattern = Number(b.dataset.pattern);
        autoSaveCustomIfActive(); savePens(); syncPenPop();
      }
      else if (b.dataset.popColor) { if (editingColors) return; color = Number(b.dataset.popColor) >>> 0; savePens(); renderSwatches(); syncPenPop(); }
      else if (b.dataset.step) { const [lo, hi] = sizeRange(); s.size = Math.min(hi, Math.max(lo, +(s.size + Number(b.dataset.step)).toFixed(1))); autoSaveCustomIfActive(); savePens(); renderSwatches(); syncPenPop(); }
      else if (act === 'pen-reset') {
        if (presetsOf()[s.preset]) return applyPreset(s.preset);
        Object.assign(s, presetSettings(type(), {}), { preset: -1 });
        savePens(); renderSwatches(); syncPenPop();
      }
      else if (act === 'pen-pin') {
        penPinned = !penPinned;
        const penPop = $('.mkc-pen-pop');
        penPop.classList.toggle('mkc-pop-pinned', penPinned);
        b.classList.toggle('on', penPinned);
        b.textContent = penPinned ? '已固定' : '固定';
        if (!penPinned) { penPopPos = null; ctx.writeJson('memokeep.canvas.penPopPos', null); }
      }
      else if (act === 'pen-adv') { advanced = !advanced; syncPenPop(); }
      else if (act === 'rec-fold') { recFold = !recFold; savePens(); syncPenPop(); }
      else if (act === 'presets-more') { showAllPresets = !showAllPresets; syncPenPop(); }
      else if (act === 'preset-add') {
        namingPreset = true;
        syncPenPop();
        const inp = $('.mkc-pen-pop .mkc-preset-input');
        if (inp) { inp.value = `${type().name} ${s.size.toFixed(1)}`; inp.focus(); inp.select(); }
      }
      else if (act === 'preset-save') saveCurrentCustomPreset();
      else if (act === 'preset-cancel') { namingPreset = false; syncPenPop(); }
    });
    $('.mkc-pen-pop .mkc-preset-input')?.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); saveCurrentCustomPreset(); }
      else if (e.key === 'Escape') { namingPreset = false; syncPenPop(); }
    });
    // 按住笔设置面板顶部标题栏可自由拖动到画布任意位置，松手后自动固定，方便边写字边调参。
    const penPopEl = $('.mkc-pen-pop'), penDragHead = penPopEl?.querySelector('.mkc-pop-drag');
    if (penPopEl && penDragHead) {
      let popDrag = null;
      penDragHead.addEventListener('pointerdown', e => {
        if (e.target.closest('button')) return;
        const curL = parseFloat(penPopEl.style.left) || 12;
        const curT = parseFloat(penPopEl.style.top) || 12;
        popDrag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: curL, oy: curT, moved: false };
        penDragHead.setPointerCapture(e.pointerId);
      });
      penDragHead.addEventListener('pointermove', e => {
        if (!popDrag || popDrag.id !== e.pointerId) return;
        const dx = e.clientX - popDrag.sx, dy = e.clientY - popDrag.sy;
        if (Math.hypot(dx, dy) > 4) popDrag.moved = true;
        if (!popDrag.moved) return;
        penPopEl.style.left = `${popDrag.ox + dx}px`;
        penPopEl.style.top = `${popDrag.oy + dy}px`;
        clampPop(penPopEl);
      });
      const endPopDrag = () => {
        if (!popDrag) return;
        if (popDrag.moved) {
          penPopPos = { x: Math.round(parseFloat(penPopEl.style.left) || 12), y: Math.round(parseFloat(penPopEl.style.top) || 12) };
          ctx.writeJson('memokeep.canvas.penPopPos', penPopPos);
          if (!penPinned) {
            penPinned = true;
            penPopEl.classList.add('mkc-pop-pinned');
            const pinBtn = penPopEl.querySelector('[data-act="pen-pin"]');
            if (pinBtn) { pinBtn.classList.add('on'); pinBtn.textContent = '已固定'; }
          }
        }
        popDrag = null;
      };
      penDragHead.addEventListener('pointerup', endPopDrag);
      penDragHead.addEventListener('pointercancel', endPopDrag);
    }
    // 推荐与自定义参数区：支持手指/笔/鼠标横向平滑拖动浏览，以及长按自定义卡片左右拖动排序。
    const presetStrip = $('.mkc-pen-pop .mkc-presets');
    if (presetStrip) {
      let pDrag = null, suppressClick = false;
      presetStrip.addEventListener('pointerdown', e => {
        if (e.target.closest('[data-preset-del]')) return;
        const card = e.target.closest('.mkc-preset[data-custom-id]');
        pDrag = { id: e.pointerId, sx: e.clientX, sl: presetStrip.scrollLeft, moved: false, card, reordering: false, timer: null };
        if (card) {
          pDrag.timer = setTimeout(() => {
            if (!pDrag || pDrag.moved) return;
            pDrag.reordering = true;
            card.classList.add('reordering');
            presetStrip.classList.add('dragging');
            try { presetStrip.setPointerCapture(pDrag.id); } catch {}
          }, 300);
        }
      });
      presetStrip.addEventListener('pointermove', e => {
        if (!pDrag || pDrag.id !== e.pointerId) return;
        const dx = e.clientX - pDrag.sx;
        if (pDrag.reordering && pDrag.card) {
          const list = customOf();
          const curId = pDrag.card.dataset.customId;
          const curIdx = list.findIndex(c => c.id === curId);
          if (curIdx < 0) return;
          const cards = Array.from(presetStrip.querySelectorAll('.mkc-preset[data-custom-id]'));
          const hitIdx = cards.findIndex(el => {
            const r = el.getBoundingClientRect();
            return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
          });
          if (hitIdx >= 0 && hitIdx !== curIdx) {
            const [moved] = list.splice(curIdx, 1);
            list.splice(hitIdx, 0, moved);
            if (pens[penKey].preset === curIdx) pens[penKey].preset = hitIdx;
            customPresets[penKey] = list;
            savePens();
            presetStrip.dataset.sig = '';
            syncPenPop();
            pDrag.card = presetStrip.querySelector(`.mkc-preset[data-custom-id="${curId}"]`);
            pDrag.card?.classList.add('reordering');
          }
          return;
        }
        if (Math.abs(dx) > 6) {
          if (!pDrag.moved) {
            pDrag.moved = true;
            clearTimeout(pDrag.timer);
            presetStrip.classList.add('dragging');
            try { presetStrip.setPointerCapture(pDrag.id); } catch {}
          }
          presetStrip.scrollLeft = pDrag.sl - dx;
        }
      });
      const endPresetDrag = () => {
        if (!pDrag) return;
        clearTimeout(pDrag.timer);
        if (pDrag.moved || pDrag.reordering) suppressClick = true;
        pDrag.card?.classList.remove('reordering');
        presetStrip.classList.remove('dragging');
        pDrag = null;
      };
      presetStrip.addEventListener('pointerup', endPresetDrag);
      presetStrip.addEventListener('pointercancel', endPresetDrag);
      presetStrip.addEventListener('click', e => {
        if (suppressClick) { suppressClick = false; e.stopPropagation(); e.preventDefault(); }
      }, true);
    }
    $('.mkc-cur-pop').addEventListener('input', e => {
      if (e.target.classList.contains('mkc-color-picker')) applyCustomHex(e.target.value, false);
    });
    $('.mkc-cur-pop').addEventListener('change', e => {
      if (e.target.classList.contains('mkc-color-picker')) applyCustomHex(e.target.value, true);
    });
    $('.mkc-pen-pop').addEventListener('change', e => {
      if (e.target.classList.contains('mkc-color-picker')) applyCustomHex(e.target.value, true);
    });
    $('.mkc-pen-pop').addEventListener('input', e => {
      if (e.target.classList.contains('mkc-color-picker')) { applyCustomHex(e.target.value, false); return; }
      const key = e.target.dataset.s;
      if (!key) return;
      if (key === 'sizePos') {
        pens[penKey].size = posToSize(Number(e.target.value));
        renderSizes();
      } else if (e.target.type === 'checkbox') pens[penKey][key] = e.target.checked;
      else pens[penKey][key] = Number(e.target.value);
      autoSaveCustomIfActive();
      savePens(); syncPenPop();
    });
    $('.mkc-cur-pop').addEventListener('click', e => {
      const delColor = e.target.closest('[data-del-color]');
      if (delColor) { e.stopPropagation(); removeCustomColor(Number(delColor.dataset.delColor)); return; }
      const b = e.target.closest('button');
      if (!b || ctx.readOnly) return;
      if (b.dataset.act === 'color-edit') { editingColors = !editingColors; rebuildSwatches(); return; }
      if (b.dataset.color) { if (editingColors) return; color = Number(b.dataset.color) >>> 0; }
      else if (b.dataset.size) { pens[penKey].size = Number(b.dataset.size); autoSaveCustomIfActive(); }
      else return;
      savePens(); renderSwatches();
    });
    $('.mkc-eraser-pop').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.pmode) { previewMode = b.dataset.pmode; drawPreview(); return; }
      if (b.dataset.mode) { eraser.mode = b.dataset.mode; syncEraserPop(); }
      else if (b.dataset.estep) { eraser.size = Math.min(60, Math.max(4, eraser.size + Number(b.dataset.estep))); syncEraserPop(); }
      else if (b.dataset.act === 'eraser-reset') { Object.assign(eraser, eraserDefaults); syncEraserPop(); }
      else if (b.dataset.act === 'eraser-clear') { closePops(); ctx.onClearPage?.(); return; }
      savePens();
    });
    $('.mkc-eraser-pop').addEventListener('input', e => {
      if (e.target.dataset.s === 'esize') eraser.size = Number(e.target.value);
      const key = e.target.dataset.s;
      if (e.target.type === 'checkbox') eraser[key] = e.target.checked;
      if (key === 'hlOnly' && eraser.hlOnly) eraser.eraseTape = false;
      if (key === 'eraseTape' && eraser.eraseTape) eraser.hlOnly = false;
      savePens(); syncEraserPop();
    });
    // ---------- 工具栏拖动与吸附 ----------
    let drag = null;
    function nearestEdge(p) {
      const d = { top: p.y / ctx.height, bottom: (ctx.height - p.y) / ctx.height, left: (p.x / ctx.width) * 1.4, right: ((ctx.width - p.x) / ctx.width) * 1.4 };
      return Object.entries(d).sort((a, b) => a[1] - b[1])[0][0];
    }
    function orientToolbar(edge) {
      const vertical = edge === 'left' || edge === 'right';
      toolbar.classList.toggle('vertical', vertical);
      // 分屏时以画布可用空间为准，放不下两支钢笔时让笔盒独占一排。
      toolbar.classList.toggle('compact', !vertical && ctx.width < 1024);
      toolbar.classList.toggle('wrapped', vertical ? ctx.height < 580 : ctx.width < 540);
    }
    function layoutToolbar(snap = false) {
      if (!ctx.width) return;
      // 只在松手吸附时播放动画，分屏调整宽度时要和顶栏同步就位。
      toolbar.style.transition = snap ? '' : 'none';
      orientToolbar(dock);
      const w = toolbar.offsetWidth, h = toolbar.offsetHeight;
      const bar = ctx.slotted ? ctx.writingBtn.closest('.mk-canvas-bar') : $('.mkc-corner-right');
      const bounds = bar?.getBoundingClientRect(), area = root.getBoundingClientRect();
      let x, y;
      if (dock === 'top' || dock === 'bottom') {
        x = (ctx.width - w) / 2;
        y = dock === 'top' ? 18 : ctx.height - 18 - h;
        if (dock === 'top') {
          // 按钮移入宿主顶栏后，按整个顶栏的实际边界避让，包含标题和安全区。
          const left = Math.max(0, Number(ctx.topLeftInset?.()) || 0) + 12;
          const right = (bounds ? bounds.left - area.left : ctx.width) - w - 12;
          if (left <= right) x = Math.min(Math.max(x, left), right);
          else if (bounds) y = Math.max(y, bounds.bottom - area.top + 12);
        } else {
          const anchors = $('.mkc-anchors');
          if (x + w + 12 > anchors.offsetLeft) y = Math.min(y, anchors.offsetTop - h - 12);
        }
      } else {
        x = dock === 'left' ? 18 : ctx.width - 18 - w;
        y = Math.max(ctx.slotted ? 14 : 76, (ctx.height - h) / 2);
        if (bounds && x + w + 12 > bounds.left - area.left) y = Math.max(y, bounds.bottom - area.top + 12);
      }
      // 右侧笔盒过长时，定位点和缩放控件往左让出一列。
      root.style.setProperty('--mkc-zoom-inset', dock === 'right' && y + h > ctx.height - 64 ? `${w + 12}px` : '0px');
      toolbar.style.left = `${Math.max(12, x)}px`;
      toolbar.style.top = `${Math.max(12, y)}px`;
      ctx.outline?.position();
      ctx.tapes?.position();
      $$('.mkc-pop.on').forEach(pop => pop === writingPop ? positionWriting() : clampPop(pop));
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
        orientToolbar(hot);
        drag.ox = grip.offsetLeft + grip.offsetWidth / 2;
        drag.oy = grip.offsetTop + grip.offsetHeight / 2;
      }
      $$('.mkc-zone').forEach(z => z.classList.toggle('hot', z.dataset.zone === hot));
      toolbar.style.left = `${p.x - drag.ox}px`;
      toolbar.style.top = `${p.y - drag.oy}px`;
    });
    function endDrag(e) {
      if (!drag || e.pointerId !== drag.id) return;
      const { moved } = drag;
      if (moved) { dock = drag.hot; ctx.writeJson(DOCK_KEY, dock); suppressClick = true; setTimeout(() => { suppressClick = false; }, 0); }
      drag = null;
      toolbar.classList.remove('dragging');
      root.classList.remove('mkc-docking');
      layoutToolbar(moved);
    }
    grip.addEventListener('pointerup', endDrag);
    grip.addEventListener('pointercancel', endDrag);

    return {
      get tool() { return tool; },
      get laser() { return tool === 'laser' ? { size: pens[penKey].size, trail: pens[penKey].trail, color: rgba(color) } : null; },
      eraser, natural, setStrength,
      /** 当前笔写一笔用的样式；input 说明这支笔有没有倾角、方位角。 */
      strokeStyle: input => penStyle(type(), pens[penKey], inked(), input),
      selectTool, closePops, toggleWriting: handwriting.toggle, layout: layoutToolbar,
      restorePrevTool: () => selectTool(prevTool || 'pen'),
      render() { renderSwatches(); selectTool(tool); },
    };
  }

  Object.assign(NS, { ICON, svg, toolbarMarkup: markup, toolbarPopsMarkup: popsMarkup, mountToolbar, getPenCases, setActivePenCase });
})(typeof window !== 'undefined' ? window : globalThis);
