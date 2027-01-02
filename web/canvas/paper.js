// 画布纸张：类型（空白/线条/网格/点状）、背景色、辅助线颜色与间距。
// 规则与 crates/memokeep-storage/src/canvas.rs 的 CanvasPaper 一致：颜色 #RRGGBB，间距 8–96 pt。
// 没有纸张设置的旧画布按 DEFAULT_PAPER（米白点状）显示。编辑器、缩略图和导出都用这里画背景。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});

  const KINDS = ['blank', 'lines', 'grid', 'dots'];
  const KIND_LABELS = { blank: '空白', lines: '线条', grid: '网格', dots: '点状' };
  const SPACING_MIN = 8, SPACING_MAX = 96;
  const RECOMMENDED_SPACING = Object.freeze({ blank: 28, lines: 32, grid: 28, dots: 28 });
  const DEFAULT_PAPER = Object.freeze({ kind: 'dots', background: '#FFFDF8', guide: '#D9D3C4', spacing: 28 });
  const PAPER_ACCENTS = Object.freeze([
    { id: 'slate', name: '莫兰迪雾蓝', hex: '#8FA8B5', soft: '#E8F0F3', line: '#7E99A7' },
    { id: 'sage', name: '鼠尾草绿', hex: '#94A693', soft: '#EBF0E9', line: '#7D927C' },
    { id: 'oat', name: '燕麦奶咖', hex: '#B59E88', soft: '#F4EDE4', line: '#9E856E' },
    { id: 'sky', name: '日系晴空蓝', hex: '#7CA3D1', soft: '#EAF2FC', line: '#6A92C2' },
    { id: 'rose', name: '烟粉豆沙', hex: '#C2959B', soft: '#F9ECEE', line: '#AD7D84' },
  ]);
  const PAPER_CATEGORIES = Object.freeze([
    { id: 'all', name: '全部' },
    { id: 'featured', name: '精选' },
    { id: 'basic', name: '基础' },
    { id: 'study', name: '学习' },
    { id: 'planner', name: '计划' },
    { id: 'journal', name: '纸感' },
    { id: 'pro', name: '专业' },
  ]);
  const PAPER_TEMPLATES = Object.freeze([
    { id: 'dots', name: '点阵纸', sub: '无限画布', kind: 'dots', cat: ['basic', 'featured'], expand: 'both', usesAccent: false },
    { id: 'lines', name: '标准横线', sub: '日常笔记', kind: 'lines', cat: ['basic'], expand: 'both', usesAccent: false },
    { id: 'grid', name: '方格纸', sub: '理科排版', kind: 'grid', cat: ['basic'], expand: 'both', usesAccent: false },
    { id: 'blank', name: '纯白空白', sub: '自由速写', kind: 'blank', cat: ['basic'], expand: 'both', usesAccent: false },
    { id: 'cornell-morandi', name: '莫兰迪康奈尔', sub: '拼色边框', kind: 'dots', cat: ['featured', 'study'], expand: 'vertical', usesAccent: true, badge: '推荐' },
    { id: 'campus-ruled', name: 'Campus 点横线', sub: '日系经典', kind: 'lines', cat: ['featured', 'study', 'basic'], expand: 'vertical', usesAccent: true, badge: '热门' },
    { id: 'watercolor-paper', name: '水彩棉纸', sub: '治愈手账', kind: 'dots', cat: ['featured', 'journal'], expand: 'both', usesAccent: true, badge: '纸感' },
    { id: 'cornell-classic', name: '极简康奈尔', sub: '学习复盘', kind: 'lines', cat: ['study'], expand: 'vertical', usesAccent: false },
    { id: 'two-col', name: '双栏对照', sub: '词汇问答', kind: 'lines', cat: ['study'], expand: 'vertical', usesAccent: true },
    { id: 'english-4line', name: '英文四线三格', sub: '英语练字', kind: 'lines', cat: ['study'], expand: 'both', usesAccent: false },
    { id: 'tianzige', name: '田字格', sub: '汉字练字', kind: 'grid', cat: ['study', 'journal'], expand: 'both', usesAccent: false },
    { id: 'daily-planner', name: '今日时间轴', sub: '日程效率', kind: 'lines', cat: ['featured', 'planner'], expand: 'vertical', usesAccent: true, badge: '效率' },
    { id: 'weekly-planner', name: '一周视图', sub: '周计划', kind: 'blank', cat: ['planner'], expand: 'vertical', usesAccent: true },
    { id: 'eisenhower', name: '四象限清单', sub: '优先级', kind: 'lines', cat: ['planner'], expand: 'vertical', usesAccent: true },
    { id: 'isometric', name: '等轴测网格', sub: '3D 草图', kind: 'grid', cat: ['pro'], expand: 'both', usesAccent: false },
    { id: 'music-staff', name: '五线谱', sub: '音乐乐理', kind: 'lines', cat: ['pro'], expand: 'both', usesAccent: false },
  ]);
  const CUSTOM_TEMPLATE_IDS = new Set(PAPER_TEMPLATES.map(t => t.id).filter(id => !KINDS.includes(id)));
  const accentOf = hex => PAPER_ACCENTS.find(a => a.hex === hex) || {
    hex: isHex(hex) ? hex.toUpperCase() : '#8FA8B5',
    soft: isHex(hex) ? `${hex}26` : '#E8F0F3',
    line: isHex(hex) ? hex.toUpperCase() : '#7E99A7',
  };
  /** 新建对话框里直接列出的常用色；「＋」里还有更多颜色和自定义色盘。 */
  const BACKGROUNDS = ['#FFFFFF', '#FFFDF8', '#FFFBEA', '#1F2125'];
  const GUIDES = ['#C9CDD3', '#D9D3C4', '#B9D3F5', '#D9534F'];
  const MORE_BACKGROUNDS = ['#FFFFFF', '#FAFAF7', '#FFFDF8', '#FFFBEA', '#FFF4E8', '#FDEFF2', '#F0F7EE', '#EAF4FB',
    '#EEF0FA', '#F2F2F2', '#E8E4DA', '#D6E4D8', '#2B2D31', '#1F2125', '#1B2433', '#2A2320'];
  const MORE_GUIDES = ['#C9CDD3', '#DADDE2', '#9AA1AB', '#D9D3C4', '#B9D3F5', '#8FB4E8', '#D9534F', '#F2B8B5',
    '#A8D5BA', '#6FB58A', '#F4D58D', '#E0B26B', '#C9B6E4', '#8E7CC3', '#5B5F66', '#3B3F46'];

  const isHex = c => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c);
  const fail = message => Object.assign(new Error(`纸张设置无效：${message}`), { code: 'INVALID_DATA' });

  /** 校验并规整（颜色转大写）；无效时抛 INVALID_DATA，与 Rust 版一致。 */
  function normalizePaper(paper) {
    if (!paper || !KINDS.includes(paper.kind)) throw fail('未知的纸张类型');
    if (!isHex(paper.background) || !isHex(paper.guide)) throw fail('颜色应为 #RRGGBB');
    const spacing = Number(paper.spacing);
    if (!Number.isInteger(spacing) || spacing < SPACING_MIN || spacing > SPACING_MAX) throw fail(`辅助线间距应在 ${SPACING_MIN}–${SPACING_MAX} 之间`);
    const out = { kind: paper.kind, background: paper.background.toUpperCase(), guide: paper.guide.toUpperCase(), spacing };
    if (typeof paper.template === 'string' && CUSTOM_TEMPLATE_IDS.has(paper.template)) out.template = paper.template;
    if (isHex(paper.accent)) out.accent = paper.accent.toUpperCase();
    return out;
  }
  /** 显示用：没有或读不懂时回到默认纸张。 */
  function paperOf(info) {
    try { return info?.paper ? normalizePaper(info.paper) : { ...DEFAULT_PAPER }; } catch { return { ...DEFAULT_PAPER }; }
  }
  /** 背景是否偏暗（用来决定界面上的描边、空白处提示等的颜色）。 */
  function isDark(hex) {
    const n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    return 0.299 * r + 0.587 * g + 0.114 * b < 110;
  }

  let patternCache = { key: '', tile: null };
  function getDotTile(guide, gap) {
    const size = Math.max(8, Math.round(gap));
    const key = `dots|${guide}|${size}`;
    if (patternCache.key === key && patternCache.tile) return { tile: patternCache.tile, g: size };
    if (typeof document === 'undefined') return null;
    const tile = document.createElement('canvas');
    tile.width = size;
    tile.height = size;
    const tctx = tile.getContext('2d');
    if (!tctx) return null;
    const d = Math.max(1, Math.min(2.2, gap / 14));
    tctx.fillStyle = guide;
    tctx.fillRect(0, 0, d, d);
    patternCache = { key, tile };
    return { tile, g: size };
  }

  // 干墨和露出区域共用同一条世界网格，按干墨的像素基准取整。
  // 直接用行列号定位，避免从不同的起点累加浮点间距后落在像素两侧。
  function paperLines(origin, gap, min, max, draw) {
    const end = Math.ceil((max - origin) / gap);
    for (let i = Math.ceil((min - origin) / gap); i < end; i++) draw(Math.floor(origin + i * gap) + .5);
  }
  const guideAlpha = gap => gap < 3 ? 0 : Math.min(1, Math.max(0.3, (gap - 3) / 6));

  /**
   * 在 ctx 上画纸张，view 为 { x, y, z }（世界 → 屏幕：屏幕 = 世界 × z + x）。
   * 屏幕上的辅助线间隔太小（< 3 px）时不画辅助线，只画底色。
   */
  function drawPaper(ctx, paper, view, width, height) {
    ctx.fillStyle = paper.background;
    ctx.fillRect(0, 0, width, height);
    if (paper.template) {
      drawTemplate(ctx, paper, view, width, height);
      return;
    }
    if (paper.kind === 'blank') return;
    const gap = paper.spacing * view.z;
    // 缩得很小时底纹逐渐变淡而不是突然消失，缩放过程中和松手后看起来一致。
    const fade = guideAlpha(gap);
    if (!fade) return;
    ctx.save();
    ctx.globalAlpha *= fade;
    try { drawGuides(ctx, paper, view, width, height, gap); } finally { ctx.restore(); }
  }
  function drawTemplate(ctx, paper, view, width, height) {
    const tpl = paper.template;
    const dark = isDark(paper.background);
    const acc = accentOf(paper.accent);
    const frameColor = dark ? '#384654' : acc.hex;
    const softFill = dark ? 'rgba(255,255,255,0.06)' : acc.soft;
    const lineAccent = dark ? '#64798C' : acc.line;
    const inkMuted = dark ? 'rgba(255,255,255,0.45)' : 'rgba(30,41,59,0.42)';
    const gap = paper.spacing * view.z;
    const fade = guideAlpha(gap);
    const PW = NS.PAGE_W || 768, PH = NS.PAGE_H || 1024;

    // 1) 无缝平铺模板（四向无限画布无缝延展）
    if (tpl === 'watercolor-paper') {
      if (fade) {
        ctx.save();
        ctx.globalAlpha *= fade * 0.8;
        drawGuides(ctx, { ...paper, kind: 'dots' }, view, width, height, gap);
        ctx.restore();
      }
      // 柔和纸纹颗粒与书脊色带（按页绘制左侧装订边）
      ctx.save();
      ctx.translate(view.x, view.y);
      ctx.scale(view.z, view.z);
      const minC = Math.floor((-view.x / view.z) / PW), maxC = Math.floor(((width - view.x) / view.z) / PW);
      const minR = Math.floor((-view.y / view.z) / PH), maxR = Math.floor(((height - view.y) / view.z) / PH);
      for (let c = minC; c <= maxC; c++) {
        for (let r = minR; r <= maxR; r++) {
          const x = c * PW, y = r * PH;
          ctx.fillStyle = frameColor;
          ctx.globalAlpha = 0.72;
          ctx.fillRect(x, y, 42, PH);
          ctx.globalAlpha = 1;
          ctx.strokeStyle = 'rgba(0,0,0,0.1)';
          ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.moveTo(x + 42, y); ctx.lineTo(x + 42, y + PH); ctx.stroke();
          ctx.fillStyle = inkMuted;
          ctx.font = 'italic 18px Georgia, serif';
          ctx.fillText('Watercolor Journal', x + 64, y + 48);
        }
      }
      ctx.restore();
      return;
    }
    if (tpl === 'isometric') {
      if (!fade) return;
      ctx.save();
      ctx.globalAlpha *= fade * 0.85;
      ctx.strokeStyle = paper.guide;
      ctx.lineWidth = 1;
      const s = Math.max(12, gap * 1.15);
      const dx = s * Math.sqrt(3) / 2;
      const ox = ((view.x % dx) + dx) % dx;
      ctx.beginPath();
      for (let x = ox; x < width + dx; x += dx) { ctx.moveTo(x, 0); ctx.lineTo(x, height); }
      const slope = 1 / Math.sqrt(3);
      const stepY = s;
      const startY = ((view.y % stepY) + stepY) % stepY - height - width * slope;
      const endY = height + width * slope + stepY;
      for (let y = startY; y < endY; y += stepY) {
        ctx.moveTo(0, y); ctx.lineTo(width, y + width * slope);
        ctx.moveTo(0, y + width * slope); ctx.lineTo(width, y);
      }
      ctx.stroke();
      ctx.restore();
      return;
    }
    if (tpl === 'english-4line' || tpl === 'tianzige' || tpl === 'music-staff') {
      if (!fade) return;
      ctx.save();
      ctx.globalAlpha *= fade;
      ctx.translate(view.x, view.y);
      ctx.scale(view.z, view.z);
      const wx0 = -view.x / view.z, wx1 = (width - view.x) / view.z;
      const wy0 = -view.y / view.z, wy1 = (height - view.y) / view.z;
      if (tpl === 'english-4line') {
        const sub = Math.max(10, paper.spacing * 0.55);
        const band = sub * 3 + Math.max(18, paper.spacing * 0.85);
        const r0 = Math.floor(wy0 / band), r1 = Math.ceil(wy1 / band);
        for (let r = r0; r <= r1; r++) {
          const y = r * band + 20;
          ctx.strokeStyle = paper.guide; ctx.lineWidth = 1; ctx.setLineDash([]);
          ctx.beginPath(); ctx.moveTo(wx0, y); ctx.lineTo(wx1, y); ctx.moveTo(wx0, y + sub * 3); ctx.lineTo(wx1, y + sub * 3); ctx.stroke();
          ctx.setLineDash([6, 5]);
          ctx.beginPath(); ctx.moveTo(wx0, y + sub); ctx.lineTo(wx1, y + sub); ctx.stroke();
          ctx.setLineDash([]);
          ctx.strokeStyle = dark ? '#B86B6B' : '#D97777';
          ctx.beginPath(); ctx.moveTo(wx0, y + sub * 2); ctx.lineTo(wx1, y + sub * 2); ctx.stroke();
        }
      } else if (tpl === 'tianzige') {
        const cell = Math.max(36, paper.spacing * 2);
        const rowH = cell + 14;
        const c0 = Math.floor(wx0 / cell), c1 = Math.ceil(wx1 / cell);
        const r0 = Math.floor(wy0 / rowH), r1 = Math.ceil(wy1 / rowH);
        ctx.strokeStyle = paper.guide;
        for (let r = r0; r <= r1; r++) {
          const y = r * rowH + 10;
          for (let c = c0; c <= c1; c++) {
            const x = c * cell;
            ctx.lineWidth = 1.1; ctx.setLineDash([]);
            ctx.strokeRect(x, y, cell, cell);
            ctx.lineWidth = 0.8; ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(x + cell / 2, y); ctx.lineTo(x + cell / 2, y + cell);
            ctx.moveTo(x, y + cell / 2); ctx.lineTo(x + cell, y + cell / 2);
            ctx.stroke();
          }
        }
      } else if (tpl === 'music-staff') {
        const lg = Math.max(8, paper.spacing * 0.36);
        const group = lg * 4 + Math.max(44, paper.spacing * 1.9);
        const r0 = Math.floor(wy0 / group), r1 = Math.ceil(wy1 / group);
        ctx.strokeStyle = paper.guide; ctx.lineWidth = 1.1;
        for (let r = r0; r <= r1; r++) {
          const y = r * group + 28;
          ctx.beginPath();
          for (let i = 0; i < 5; i++) { ctx.moveTo(wx0, y + i * lg); ctx.lineTo(wx1, y + i * lg); }
          ctx.stroke();
        }
      }
      ctx.restore();
      return;
    }

    // 2) 结构化分页模板（按 768×1024 页面瓦片逐页绘制，支持纵向无限续页或四向并排扩展）
    ctx.save();
    ctx.translate(view.x, view.y);
    ctx.scale(view.z, view.z);
    const minC = Math.floor((-view.x / view.z) / PW), maxC = Math.floor(((width - view.x) / view.z) / PW);
    const minR = Math.floor((-view.y / view.z) / PH), maxR = Math.floor(((height - view.y) / view.z) / PH);
    for (let c = minC; c <= maxC; c++) {
      for (let r = minR; r <= maxR; r++) {
        ctx.save();
        ctx.translate(c * PW, r * PH);
        drawStructuredPage(ctx, tpl, PW, PH, paper, { frameColor, softFill, lineAccent, inkMuted, dark });
        ctx.restore();
      }
    }
    ctx.restore();
  }
  function drawStructuredPage(ctx, tpl, W, H, paper, theme) {
    const { frameColor, softFill, lineAccent, inkMuted } = theme;
    const sp = paper.spacing;
    if (tpl === 'cornell-morandi') {
      const pad = 34, ix = pad, iy = pad, iw = W - pad * 2, ih = H - pad * 2;
      const headH = 128, sumH = 128, cueW = Math.round(iw * 0.27);
      ctx.fillStyle = frameColor;
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = paper.background;
      ctx.fillRect(ix, iy, iw, ih);
      ctx.fillStyle = softFill;
      ctx.fillRect(ix + 18, iy + 68, iw * 0.52, 42);
      ctx.fillStyle = inkMuted;
      ctx.font = '600 16px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText('TITLE / TOPIC', ix + 24, iy + 46);
      const rx = ix + iw * 0.62;
      ctx.fillStyle = frameColor;
      ctx.fillRect(rx, iy + 24, 12, 12);
      ctx.fillRect(rx, iy + 68, 12, 12);
      ctx.fillStyle = inkMuted;
      ctx.font = '600 15px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText('Keywords', rx + 20, iy + 36);
      ctx.fillText('DATE     /     /', rx + 20, iy + 80);
      ctx.strokeStyle = paper.guide; ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(rx, iy + 52); ctx.lineTo(ix + iw - 20, iy + 52);
      ctx.moveTo(rx, iy + 96); ctx.lineTo(ix + iw - 20, iy + 96);
      ctx.stroke();
      const bodyTop = iy + headH, bodyBot = iy + ih - sumH;
      ctx.strokeStyle = lineAccent; ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(ix + 16, bodyTop); ctx.lineTo(ix + iw - 16, bodyTop);
      ctx.moveTo(ix + cueW, bodyTop); ctx.lineTo(ix + cueW, bodyBot);
      ctx.moveTo(ix + 16, bodyBot); ctx.lineTo(ix + iw - 16, bodyBot);
      ctx.stroke();
      ctx.fillStyle = softFill;
      ctx.fillRect(ix + 16, bodyTop + 18, cueW - 28, 44);
      ctx.fillStyle = paper.guide;
      for (let x = ix + cueW + sp; x < ix + iw - 16; x += sp) {
        for (let y = bodyTop + sp; y < bodyBot - 12; y += sp) {
          ctx.fillRect(x - 1.2, y - 1.2, 2.4, 2.4);
        }
      }
      ctx.fillStyle = inkMuted;
      ctx.font = '600 14px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText('SUMMARY', ix + 20, bodyBot + 26);
      ctx.strokeStyle = paper.guide; ctx.lineWidth = 1;
      ctx.beginPath();
      for (let y = bodyBot + 52; y < iy + ih - 12; y += Math.max(24, sp)) {
        ctx.moveTo(ix + 20, y); ctx.lineTo(ix + iw - 20, y);
      }
      ctx.stroke();
    } else if (tpl === 'campus-ruled') {
      const spine = 38;
      ctx.fillStyle = frameColor; ctx.globalAlpha = 0.88;
      ctx.fillRect(0, 0, spine, H);
      ctx.globalAlpha = 1;
      ctx.fillStyle = lineAccent;
      ctx.font = '700 28px Georgia, serif';
      ctx.fillText('Campus', spine + 32, 62);
      ctx.fillStyle = inkMuted;
      ctx.font = '500 14px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText('NO. _______   DATE    /    /', W - 220, 56);
      ctx.strokeStyle = lineAccent; ctx.lineWidth = 2.2;
      ctx.beginPath(); ctx.moveTo(spine + 28, 86); ctx.lineTo(W - 28, 86); ctx.stroke();
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(spine + 28, 92); ctx.lineTo(W - 28, 92); ctx.stroke();
      ctx.strokeStyle = paper.guide; ctx.lineWidth = 1;
      ctx.beginPath();
      for (let y = 92 + sp; y < H - 32; y += sp) {
        ctx.moveTo(spine + 28, y); ctx.lineTo(W - 28, y);
      }
      ctx.stroke();
      ctx.fillStyle = lineAccent; ctx.globalAlpha = 0.65;
      for (let y = 92 + sp; y < H - 32; y += sp) {
        for (let x = spine + 56; x < W - 36; x += sp * 1.2) {
          ctx.beginPath(); ctx.arc(x, y, 1.8, 0, Math.PI * 2); ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    } else if (tpl === 'cornell-classic') {
      const headY = 120, sumY = H - 140, cueX = Math.round(W * 0.28);
      ctx.strokeStyle = paper.guide; ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(32, headY); ctx.lineTo(W - 32, headY);
      ctx.moveTo(cueX, headY); ctx.lineTo(cueX, sumY);
      ctx.moveTo(32, sumY); ctx.lineTo(W - 32, sumY);
      ctx.stroke();
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let y = headY + sp; y < sumY - 10; y += sp) { ctx.moveTo(cueX + 16, y); ctx.lineTo(W - 32, y); }
      for (let y = sumY + sp; y < H - 24; y += sp) { ctx.moveTo(32, y); ctx.lineTo(W - 32, y); }
      ctx.stroke();
    } else if (tpl === 'two-col') {
      const mid = W / 2;
      ctx.fillStyle = softFill;
      ctx.fillRect(32, 32, W - 64, 52);
      ctx.strokeStyle = lineAccent; ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.moveTo(mid, 100); ctx.lineTo(mid, H - 36); ctx.stroke();
      ctx.strokeStyle = paper.guide; ctx.lineWidth = 1;
      ctx.beginPath();
      for (let y = 112 + sp; y < H - 32; y += sp) {
        ctx.moveTo(36, y); ctx.lineTo(mid - 18, y);
        ctx.moveTo(mid + 18, y); ctx.lineTo(W - 36, y);
      }
      ctx.stroke();
    } else if (tpl === 'daily-planner') {
      const mid = Math.round(W * 0.52);
      ctx.fillStyle = softFill;
      ctx.fillRect(32, 32, W - 64, 68);
      ctx.fillStyle = lineAccent;
      ctx.font = '700 22px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText("TODAY'S PLAN", 52, 74);
      ctx.fillStyle = inkMuted;
      ctx.font = '500 15px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText('DATE   ____ / __ / __', W - 210, 72);
      ctx.strokeStyle = paper.guide; ctx.lineWidth = 1;
      for (let h = 8, y = 140; h <= 22 && y < H - 36; h++, y += 54) {
        ctx.fillStyle = inkMuted; ctx.font = '500 13px -apple-system, sans-serif';
        ctx.fillText(`${String(h).padStart(2, '0')}:00`, 36, y + 4);
        ctx.beginPath(); ctx.moveTo(86, y); ctx.lineTo(mid - 20, y); ctx.stroke();
      }
      ctx.fillStyle = lineAccent; ctx.font = '700 15px -apple-system, sans-serif';
      ctx.fillText('TOP PRIORITIES', mid + 14, 136);
      for (let i = 0; i < 6; i++) {
        const y = 174 + i * 50;
        ctx.strokeStyle = lineAccent; ctx.lineWidth = 1.5;
        ctx.strokeRect(mid + 14, y - 14, 16, 16);
        ctx.strokeStyle = paper.guide; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(mid + 42, y); ctx.lineTo(W - 36, y); ctx.stroke();
      }
      ctx.fillStyle = softFill; ctx.fillRect(mid + 14, 490, W - mid - 50, H - 526);
      ctx.strokeStyle = paper.guide; ctx.strokeRect(mid + 14, 490, W - mid - 50, H - 526);
      ctx.fillStyle = inkMuted; ctx.font = '600 14px -apple-system, sans-serif';
      ctx.fillText('NOTES & REFLECTION', mid + 28, 520);
    } else if (tpl === 'weekly-planner') {
      const days = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN', 'GOALS'];
      ctx.fillStyle = lineAccent; ctx.font = '700 22px -apple-system, sans-serif';
      ctx.fillText('WEEKLY OVERVIEW', 36, 64);
      const cw = (W - 92) / 2, ch = (H - 148) / 4;
      days.forEach((d, i) => {
        const x = 36 + (i % 2) * (cw + 20), y = 88 + Math.floor(i / 2) * (ch + 16);
        if (i === 7) { ctx.fillStyle = softFill; ctx.fillRect(x, y, cw, ch); }
        ctx.strokeStyle = paper.guide; ctx.lineWidth = 1.4;
        ctx.strokeRect(x, y, cw, ch);
        ctx.fillStyle = lineAccent; ctx.font = '700 15px -apple-system, sans-serif';
        ctx.fillText(d, x + 16, y + 28);
        ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x + 12, y + 40); ctx.lineTo(x + cw - 12, y + 40); ctx.stroke();
      });
    } else if (tpl === 'eisenhower') {
      const quads = ['重要 · 紧急', '重要 · 不紧急', '不重要 · 紧急', '不重要 · 不紧急'];
      ctx.fillStyle = lineAccent; ctx.font = '700 22px -apple-system, sans-serif';
      ctx.fillText('PRIORITY MATRIX', 36, 64);
      const cw = (W - 92) / 2, ch = (H - 132) / 2;
      quads.forEach((q, i) => {
        const x = 36 + (i % 2) * (cw + 20), y = 88 + Math.floor(i / 2) * (ch + 20);
        if (i === 0) { ctx.fillStyle = softFill; ctx.fillRect(x, y, cw, ch); }
        ctx.strokeStyle = paper.guide; ctx.lineWidth = 1.6; ctx.strokeRect(x, y, cw, ch);
        ctx.fillStyle = lineAccent; ctx.font = '700 16px -apple-system, sans-serif';
        ctx.fillText(q, x + 18, y + 34);
        for (let k = 0; k < 7; k++) {
          const ly = y + 76 + k * 48;
          if (ly > y + ch - 20) break;
          ctx.strokeStyle = lineAccent; ctx.lineWidth = 1.4;
          ctx.beginPath(); ctx.arc(x + 26, ly - 5, 6, 0, Math.PI * 2); ctx.stroke();
          ctx.strokeStyle = paper.guide; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(x + 42, ly); ctx.lineTo(x + cw - 18, ly); ctx.stroke();
        }
      });
    }
  }
  function drawGuides(ctx, paper, view, width, height, gap) {
    if (paper.kind === 'dots') {
      const ox = ((view.x % gap) + gap) % gap, oy = ((view.y % gap) + gap) % gap;
      const cached = getDotTile(paper.guide, gap);
      if (cached && typeof ctx.createPattern === 'function') {
        const pat = ctx.createPattern(cached.tile, 'repeat');
        if (pat) {
          const ratio = gap / cached.g;
          ctx.save();
          ctx.translate(ox, oy);
          ctx.scale(ratio, ratio);
          ctx.fillStyle = pat;
          ctx.fillRect(-ox / ratio, -oy / ratio, (width + gap) / ratio, (height + gap) / ratio);
          ctx.restore();
          return;
        }
      }
      ctx.fillStyle = paper.guide;
      const d = Math.max(1, Math.min(2.2, gap / 14));
      for (let x = ox; x < width; x += gap) for (let y = oy; y < height; y += gap) ctx.fillRect(x - d / 2, y - d / 2, d, d);
      return;
    }
    // 线条与网格：单次 beginPath + stroke，严格按精确浮点 gap 绘制，零相位漂移且极快。
    ctx.save();
    ctx.strokeStyle = paper.guide;
    ctx.lineWidth = 1;
    ctx.beginPath();
    paperLines(view.y, gap, 0, height, y => { ctx.moveTo(0, y); ctx.lineTo(width, y); });
    if (paper.kind === 'grid') paperLines(view.x, gap, 0, width, x => { ctx.moveTo(x, 0); ctx.lineTo(x, height); });
    ctx.stroke();
    ctx.restore();
  }

  // 线条不能烘进低分辨率缩略图再放大。按干墨的基准视口排一次线，
  // 连同四周半屏一起缓存；平移时随干墨同幅变换，无需逐帧重画整板。
  function createPaperPreview(svg, paper, pages, bounds) {
    if (paper.template || (paper.kind !== 'lines' && paper.kind !== 'grid')) return null;
    const area = (bounds.maxX - bounds.minX) * (bounds.maxY - bounds.minY);
    const rectangle = area === pages.size * NS.PAGE_W * NS.PAGE_H;
    const ruledRect = rectangle && paper.kind === 'lines';
    let last, clip;
    return function move(cover) {
      const { base, dx, dy, ds, width, height } = cover;
      const w = width / ds, h = height / ds;
      // 横线沿水平方向完全相同。连续纸面覆盖整个宽度时只移动纵向，
      // 不随横移反复扩展、栅格化路径。露出纸边、缺页和网格仍按真实位置裁剪。
      const fixedX = ruledRect && ds === 1 &&
        base.x + bounds.minX * base.z + dx <= 0 && base.x + bounds.maxX * base.z + dx >= width;
      const x = fixedX ? 0 : -dx / ds, y = -dy / ds;
      if (!last || last.base !== base || last.fixedX !== fixedX || x < last.left || y < last.top || x + w > last.right || y + h > last.bottom) {
        const left = fixedX ? 0 : Math.floor(x - w / 2), top = Math.floor(y - h / 2);
        const right = fixedX ? width : Math.ceil(x + w * 1.5), bottom = Math.ceil(y + h * 1.5);
        draw(base, left, top, right, bottom, fixedX);
        last = { base, left, top, right, bottom, fixedX };
      }
      // 纸纹和干墨始终用 CSS 变换。大幅缩小时限制 SVG 栅格大小并预留四周各 1/4 屏，
      // 只有越界才更换 viewBox。折返时保留到接近原比例，避免反复切换。
      if (ds < .7 || (clip?.base === base && ds < .9)) {
        if (!clip || clip.base !== base || x < clip.x || y < clip.y ||
            x + w > clip.x + clip.w || y + h > clip.y + clip.h || clip.w > w * 2.5) {
          clip = { base, x: x - w / 4, y: y - h / 4, w: w * 1.5, h: h * 1.5 };
          svg.style.overflow = 'hidden';
          svg.setAttribute('viewBox', `${clip.x} ${clip.y} ${clip.w} ${clip.h}`);
        }
        svg.style.transform = `translate3d(${dx + clip.x * ds}px, ${dy + clip.y * ds}px, 0) scale(${ds * clip.w / width})`;
      } else {
        if (svg.style.overflow === 'hidden') {
          clip = null;
          svg.removeAttribute('viewBox');
          svg.style.overflow = '';
        }
        svg.style.transform = `translate3d(${fixedX ? 0 : dx}px, ${dy}px, 0) scale(${ds})`;
      }
      svg.style.visibility = 'visible';
    };

    function draw(base, left, top, right, bottom, fixedX) {
      const gap = paper.spacing * base.z, alpha = guideAlpha(gap);
      const sheets = [], lines = [];
      function sheetPath(x1, x2, y1, y2) {
        if (x1 >= x2 || y1 >= y2) return;
        sheets.push(`M${x1} ${y1}H${x2}V${y2}H${x1}Z`);
        if (!alpha) return;
        paperLines(base.y, gap, y1, y2, v => lines.push(`M${x1} ${v}H${x2}`));
        if (paper.kind === 'grid') paperLines(base.x, gap, x1, x2, v => lines.push(`M${v} ${y1}V${y2}`));
      }
      // 连续矩形只裁剪一次，避免在相邻页边界重复取整。
      if (rectangle) {
        sheetPath(fixedX ? left : Math.max(left, base.x + bounds.minX * base.z),
          fixedX ? right : Math.min(right, base.x + bounds.maxX * base.z),
          Math.max(top, base.y + bounds.minY * base.z), Math.min(bottom, base.y + bounds.maxY * base.z));
      } else {
        for (const page of pages.values()) {
          const r = pages.rect(page);
          sheetPath(Math.max(left, base.x + r.x * base.z), Math.min(right, base.x + (r.x + r.w) * base.z),
            Math.max(top, base.y + r.y * base.z), Math.min(bottom, base.y + (r.y + r.h) * base.z));
        }
      }
      const [sheet, grid] = svg.children;
      sheet.setAttribute('d', sheets.join(''));
      sheet.setAttribute('fill', paper.background);
      grid.setAttribute('d', lines.join(''));
      grid.setAttribute('stroke', paper.guide);
      grid.setAttribute('stroke-opacity', alpha);
    }
  }

  /** 矢量预览 SVG（对话框卡片与缩略图共用）。 */
  function renderPaperSvg(paper, idPrefix = 'p_') {
    const W = 120, H = 160;
    const tpl = paper.template || paper.kind;
    const dark = isDark(paper.background);
    const acc = accentOf(paper.accent);
    const frame = dark ? '#384654' : acc.hex;
    const soft = dark ? 'rgba(255,255,255,0.08)' : acc.soft;
    const lineA = dark ? '#64798C' : acc.line;
    const step = Math.max(7, Math.min(18, (paper.spacing || 28) * 0.42));
    const g = paper.guide;
    let body = `<rect width="${W}" height="${H}" fill="${paper.background}"/>`;
    if (tpl === 'dots') {
      body += `<defs><pattern id="${idPrefix}d" width="${step}" height="${step}" patternUnits="userSpaceOnUse"><circle cx="${step / 2}" cy="${step / 2}" r="0.95" fill="${g}"/></pattern></defs><rect width="${W}" height="${H}" fill="url(#${idPrefix}d)"/>`;
    } else if (tpl === 'lines') {
      for (let y = step * 1.3; y < H - 4; y += step) body += `<line x1="0" y1="${y}" x2="${W}" y2="${y}" stroke="${g}" stroke-width="0.7"/>`;
    } else if (tpl === 'grid') {
      body += `<defs><pattern id="${idPrefix}g" width="${step}" height="${step}" patternUnits="userSpaceOnUse"><path d="M${step} 0L0 0 0 ${step}" fill="none" stroke="${g}" stroke-width="0.65"/></pattern></defs><rect width="${W}" height="${H}" fill="url(#${idPrefix}g)"/>`;
    } else if (tpl === 'cornell-morandi') {
      body = `<rect width="${W}" height="${H}" fill="${frame}"/><rect x="7" y="7" width="${W - 14}" height="${H - 14}" rx="1.5" fill="${paper.background}"/>
        <rect x="11" y="18" width="52" height="9" rx="1" fill="${soft}"/><rect x="70" y="11" width="3.5" height="3.5" fill="${frame}"/><rect x="70" y="19" width="3.5" height="3.5" fill="${frame}"/>
        <line x1="10" y1="31" x2="${W - 10}" y2="31" stroke="${lineA}" stroke-width="0.9"/><line x1="36" y1="31" x2="36" y2="${H - 27}" stroke="${lineA}" stroke-width="0.8"/>
        <line x1="10" y1="${H - 27}" x2="${W - 10}" y2="${H - 27}" stroke="${lineA}" stroke-width="0.9"/><rect x="11" y="35" width="21" height="10" rx="1" fill="${soft}"/>
        <defs><pattern id="${idPrefix}cm" width="${step * 0.8}" height="${step * 0.8}" patternUnits="userSpaceOnUse"><circle cx="${step * 0.4}" cy="${step * 0.4}" r="0.7" fill="${g}"/></pattern></defs>
        <rect x="38" y="33" width="${W - 49}" height="${H - 62}" fill="url(#${idPrefix}cm)"/>`;
    } else if (tpl === 'campus-ruled') {
      body += `<rect x="0" y="0" width="9" height="${H}" fill="${frame}" opacity="0.88"/><line x1="15" y1="20" x2="${W - 8}" y2="20" stroke="${lineA}" stroke-width="1"/>`;
      for (let y = 20 + step; y < H - 8; y += step) {
        body += `<line x1="15" y1="${y}" x2="${W - 8}" y2="${y}" stroke="${g}" stroke-width="0.65"/>`;
        for (let x = 24; x < W - 10; x += step * 1.2) body += `<circle cx="${x}" cy="${y}" r="0.75" fill="${lineA}" opacity="0.6"/>`;
      }
    } else if (tpl === 'watercolor-paper') {
      body += `<rect x="0" y="0" width="10" height="${H}" fill="${frame}" opacity="0.8"/>
        <defs><pattern id="${idPrefix}w" width="${step}" height="${step}" patternUnits="userSpaceOnUse"><circle cx="${step / 2}" cy="${step / 2}" r="0.7" fill="${g}" opacity="0.7"/></pattern></defs>
        <rect x="14" y="10" width="${W - 20}" height="${H - 20}" fill="url(#${idPrefix}w)"/>`;
    } else if (tpl === 'cornell-classic') {
      body += `<line x1="8" y1="24" x2="${W - 8}" y2="24" stroke="${g}" stroke-width="1"/><line x1="34" y1="24" x2="34" y2="${H - 24}" stroke="${g}" stroke-width="0.9"/><line x1="8" y1="${H - 24}" x2="${W - 8}" y2="${H - 24}" stroke="${g}" stroke-width="1"/>`;
      for (let y = 24 + step; y < H - 26; y += step) body += `<line x1="38" y1="${y}" x2="${W - 8}" y2="${y}" stroke="${g}" stroke-width="0.55"/>`;
    } else if (tpl === 'two-col') {
      body += `<rect x="8" y="8" width="${W - 16}" height="10" rx="2" fill="${soft}"/><line x1="${W / 2}" y1="22" x2="${W / 2}" y2="${H - 8}" stroke="${lineA}" stroke-width="0.9"/>`;
      for (let y = 26 + step; y < H - 8; y += step) body += `<line x1="9" y1="${y}" x2="${W / 2 - 4}" y2="${y}" stroke="${g}" stroke-width="0.6"/><line x1="${W / 2 + 4}" y1="${y}" x2="${W - 9}" y2="${y}" stroke="${g}" stroke-width="0.6"/>`;
    } else if (tpl === 'english-4line') {
      const sub = step * 0.42;
      for (let y = 14; y < H - 16; y += sub * 4.6) {
        body += `<line x1="8" y1="${y}" x2="${W - 8}" y2="${y}" stroke="${g}" stroke-width="0.6"/><line x1="8" y1="${y + sub}" x2="${W - 8}" y2="${y + sub}" stroke="${g}" stroke-width="0.5" stroke-dasharray="2 1.5"/>
          <line x1="8" y1="${y + sub * 2}" x2="${W - 8}" y2="${y + sub * 2}" stroke="#d97777" stroke-width="0.65" opacity="0.75"/><line x1="8" y1="${y + sub * 3}" x2="${W - 8}" y2="${y + sub * 3}" stroke="${g}" stroke-width="0.6"/>`;
      }
    } else if (tpl === 'tianzige') {
      const cell = Math.max(14, step * 1.45), cols = Math.floor((W - 14) / cell), rows = Math.floor((H - 16) / (cell + 4));
      const ox = (W - cols * cell) / 2;
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const x = ox + c * cell, y = 10 + r * (cell + 4);
        body += `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="none" stroke="${g}" stroke-width="0.65"/><line x1="${x + cell / 2}" y1="${y}" x2="${x + cell / 2}" y2="${y + cell}" stroke="${g}" stroke-width="0.45" stroke-dasharray="1.5 1.5"/><line x1="${x}" y1="${y + cell / 2}" x2="${x + cell}" y2="${y + cell / 2}" stroke="${g}" stroke-width="0.45" stroke-dasharray="1.5 1.5"/>`;
      }
    } else if (tpl === 'daily-planner') {
      body += `<rect x="8" y="8" width="${W - 16}" height="14" rx="3" fill="${soft}"/>`;
      for (let y = 30; y < H - 8; y += 10) body += `<line x1="16" y1="${y}" x2="60" y2="${y}" stroke="${g}" stroke-width="0.6"/>`;
      for (let i = 0; i < 5; i++) body += `<rect x="66" y="${28 + i * 10}" width="4" height="4" rx="1" fill="none" stroke="${lineA}" stroke-width="0.65"/><line x1="73" y1="${31 + i * 10}" x2="${W - 8}" y2="${31 + i * 10}" stroke="${g}" stroke-width="0.6"/>`;
      body += `<rect x="66" y="84" width="${W - 74}" height="${H - 92}" rx="4" fill="${soft}" stroke="${g}" stroke-width="0.6"/>`;
    } else if (tpl === 'weekly-planner') {
      const cw = (W - 22) / 2, ch = (H - 36) / 4;
      for (let i = 0; i < 8; i++) {
        const x = 8 + (i % 2) * (cw + 6), y = 16 + Math.floor(i / 2) * (ch + 4);
        body += `<rect x="${x}" y="${y}" width="${cw}" height="${ch}" rx="3" fill="${i === 7 ? soft : 'none'}" stroke="${g}" stroke-width="0.7"/>`;
      }
    } else if (tpl === 'eisenhower') {
      const cw = (W - 22) / 2, ch = (H - 30) / 2;
      for (let i = 0; i < 4; i++) {
        const x = 8 + (i % 2) * (cw + 6), y = 16 + Math.floor(i / 2) * (ch + 6);
        body += `<rect x="${x}" y="${y}" width="${cw}" height="${ch}" rx="4" fill="${i === 0 ? soft : 'none'}" stroke="${g}" stroke-width="0.75"/>`;
      }
    } else if (tpl === 'isometric') {
      const s = step * 1.2, h = s * Math.sqrt(3) / 2;
      body += `<defs><pattern id="${idPrefix}i" width="${s}" height="${h * 2}" patternUnits="userSpaceOnUse"><path d="M0 0L${s} ${h * 2}M${s} 0L0 ${h * 2}M0 ${h}L${s} ${h}" fill="none" stroke="${g}" stroke-width="0.55"/></pattern></defs><rect width="${W}" height="${H}" fill="url(#${idPrefix}i)"/>`;
    } else if (tpl === 'music-staff') {
      for (let y = 16; y < H - 16; y += step * 2.1) {
        for (let i = 0; i < 5; i++) body += `<line x1="8" y1="${y + i * 2.8}" x2="${W - 8}" y2="${y + i * 2.8}" stroke="${g}" stroke-width="0.55"/>`;
      }
    }
    return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${body}</svg>`;
  }

  /** CSS 背景（列表封面、对话框预览用）；scale 为预览相对实际大小的比例。 */
  function paperCss(paper, scale = 1) {
    if (paper.template) {
      const svg = renderPaperSvg(paper, 'bg_');
      return {
        backgroundColor: paper.background,
        backgroundImage: `url("data:image/svg+xml,${encodeURIComponent(svg)}")`,
        backgroundSize: '100% 100%',
        backgroundPosition: '0 0',
      };
    }
    const g = Math.max(3, paper.spacing * scale), c = paper.guide;
    let image = 'none', size = `${g}px ${g}px`;
    if (paper.kind === 'grid') { image = `linear-gradient(${c} 1px, transparent 1px), linear-gradient(90deg, ${c} 1px, transparent 1px)`; size = `${size}, ${size}`; }
    if (paper.kind === 'lines') image = `linear-gradient(transparent ${g - 1}px, ${c} ${g - 1}px)`;
    if (paper.kind === 'dots') image = `radial-gradient(circle, ${c} ${Math.max(0.8, g / 18)}px, transparent ${Math.max(1.1, g / 14)}px)`;
    return { backgroundColor: paper.background, backgroundImage: image, backgroundSize: size, backgroundPosition: `${g / 2}px ${g / 2}px` };
  }

  Object.assign(NS, {
    PAPER_KINDS: KINDS, PAPER_KIND_LABELS: KIND_LABELS, PAPER_SPACING_MIN: SPACING_MIN, PAPER_SPACING_MAX: SPACING_MAX, PAPER_RECOMMENDED_SPACING: RECOMMENDED_SPACING,
    PAPER_TEMPLATES, PAPER_CATEGORIES, PAPER_ACCENTS,
    DEFAULT_PAPER, PAPER_BACKGROUNDS: BACKGROUNDS, PAPER_GUIDES: GUIDES, PAPER_MORE_BACKGROUNDS: MORE_BACKGROUNDS, PAPER_MORE_GUIDES: MORE_GUIDES,
    normalizePaper, paperOf, isDarkPaper: isDark, drawPaper, paperCss, renderPaperSvg, createPaperPreview,
  });
})(typeof window !== 'undefined' ? window : globalThis);
