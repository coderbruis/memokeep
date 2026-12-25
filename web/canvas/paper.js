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
    return { kind: paper.kind, background: paper.background.toUpperCase(), guide: paper.guide.toUpperCase(), spacing };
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

  /**
   * 在 ctx 上画纸张，view 为 { x, y, z }（世界 → 屏幕：屏幕 = 世界 × z + x）。
   * 屏幕上的辅助线间隔太小（< 6 px）时不画辅助线，只画底色。
   */
  function drawPaper(ctx, paper, view, width, height) {
    ctx.fillStyle = paper.background;
    ctx.fillRect(0, 0, width, height);
    if (paper.kind === 'blank') return;
    const gap = paper.spacing * view.z;
    // 缩得很小时底纹逐渐变淡而不是突然消失，缩放过程中和松手后看起来一致。
    if (gap < 3) return;
    const fade = Math.min(1, Math.max(0.3, (gap - 3) / 6));
    ctx.save();
    ctx.globalAlpha *= fade;
    try { drawGuides(ctx, paper, view, width, height, gap); } finally { ctx.restore(); }
  }
  function drawGuides(ctx, paper, view, width, height, gap) {
    const ox = ((view.x % gap) + gap) % gap, oy = ((view.y % gap) + gap) % gap;
    if (paper.kind === 'dots') {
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
    for (let y = oy; y < height; y += gap) { const py = Math.floor(y) + 0.5; ctx.moveTo(0, py); ctx.lineTo(width, py); }
    if (paper.kind === 'grid') for (let x = ox; x < width; x += gap) { const px = Math.floor(x) + 0.5; ctx.moveTo(px, 0); ctx.lineTo(px, height); }
    ctx.stroke();
    ctx.restore();
  }

  /** CSS 背景（列表封面、对话框预览用）；scale 为预览相对实际大小的比例。 */
  function paperCss(paper, scale = 1) {
    const g = Math.max(3, paper.spacing * scale), c = paper.guide;
    let image = 'none', size = `${g}px ${g}px`;
    if (paper.kind === 'grid') { image = `linear-gradient(${c} 1px, transparent 1px), linear-gradient(90deg, ${c} 1px, transparent 1px)`; size = `${size}, ${size}`; }
    if (paper.kind === 'lines') image = `linear-gradient(transparent ${g - 1}px, ${c} ${g - 1}px)`;
    if (paper.kind === 'dots') image = `radial-gradient(circle, ${c} ${Math.max(0.8, g / 18)}px, transparent ${Math.max(1.1, g / 14)}px)`;
    return { backgroundColor: paper.background, backgroundImage: image, backgroundSize: size, backgroundPosition: `${g / 2}px ${g / 2}px` };
  }

  Object.assign(NS, {
    PAPER_KINDS: KINDS, PAPER_KIND_LABELS: KIND_LABELS, PAPER_SPACING_MIN: SPACING_MIN, PAPER_SPACING_MAX: SPACING_MAX, PAPER_RECOMMENDED_SPACING: RECOMMENDED_SPACING,
    DEFAULT_PAPER, PAPER_BACKGROUNDS: BACKGROUNDS, PAPER_GUIDES: GUIDES, PAPER_MORE_BACKGROUNDS: MORE_BACKGROUNDS, PAPER_MORE_GUIDES: MORE_GUIDES,
    normalizePaper, paperOf, isDarkPaper: isDark, drawPaper, paperCss,
  });
})(typeof window !== 'undefined' ? window : globalThis);
