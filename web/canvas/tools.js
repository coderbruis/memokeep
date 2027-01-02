// 画布的笔型、颜色与渲染外观（普通脚本，挂在 window.MemoKeepCanvas）。
// 形状规则（压力影响、收尖、扁笔尖）在 Rust 的 memokeep-ink；这里只定义工具编号、默认设置，
// 以及只影响观感的透明度、纸面颗粒和混合方式。工具编号与 crates/memokeep-ink/src/model.rs 一致。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});

  const TOOL = { PEN: 0, PENCIL: 1, HIGHLIGHTER: 2, BALLPOINT: 3, FINELINER: 4, BRUSH: 5, CALLIGRAPHY: 6, MARKER: 7, CRAYON: 8, ART_PEN_V1: 9, ART_PEN: 10 };
  const FLAG = { TILT: 1, AZIMUTH: 2, TIME: 4, NIB: 8, CUT_START: 16 };

  // 每种笔记住自己的设置；sens 0–1（界面百分比，0.5 为原始压力），stab 防抖 0–1，angle 为度。
  const PEN_TYPES = [
    { key: 'fountain', tool: TOOL.PEN, name: '钢笔', def: { size: 2.6, sharpness: 0.5, sens: 0.65, flat: 0.15, angle: 45, stab: 0.32 }, icon: '<path d="M12 3l4 7-4 11-4-11z"/><path d="M12 10v4"/>' },
    // 沿用书法笔的设置键。旧书法笔和初版艺术钢笔仍按各自的编号回放。
    { key: 'calligraphy', tool: TOOL.ART_PEN, name: '艺术钢笔', def: { size: 2.6, contrast: 0.35, sens: 0.24, speed: 0.45, flat: 0.4, angle: 15, stab: 0.375 }, icon: '<path d="M12 3l6 9-4 8h-4l-4-8zM12 3v8"/><path d="M12 11l2 2-2 2-2-2z"/>' },
    { key: 'dynamic', tool: TOOL.PEN, name: '灵动笔', def: { size: 2.8, sharpness: 0.6, sens: 0.82, flat: 0.12, angle: 42, stab: 0.24, speed: 0.65 }, icon: '<path d="M12 3l3.5 8-3.5 10-3.5-10z"/><circle cx="12" cy="11" r="1.5"/>' },
    { key: 'ballpoint', tool: TOOL.BALLPOINT, name: '圆珠笔', def: { size: 2.0, pattern: 0, sens: 0.15, flat: 0, angle: 45, stab: 0.35 }, icon: '<path d="M9 3h6v11l-3 7-3-7z"/>' },
    { key: 'fineliner', tool: TOOL.FINELINER, name: '针管笔', fixed: true, def: { size: 1.6, sens: 0, flat: 0, angle: 45, stab: 0.3 }, icon: '<path d="M9.5 3h5v11h-5z"/><path d="M11 14h2v5l-1 2-1-2z"/>' },
    { key: 'pencil', tool: TOOL.PENCIL, name: '铅笔', def: { size: 2.2, sens: 0.6, flat: 0, angle: 45, stab: 0.2 }, icon: '<path d="M9 3h6v12l-3 6-3-6z"/><path d="M9 15h6"/>' },
    { key: 'brush', tool: TOOL.BRUSH, name: '毛笔', def: { size: 7, sharpness: 0.8, sens: 0.8, flat: 0, angle: 45, stab: 0.5 }, icon: '<path d="M14 3c2 2 2 6-1 10l-2 2c-2 1-3 3-3 6 3 0 5-1 6-3l1-2c3-4 2-9-1-13z"/>' },
    { key: 'marker', tool: TOOL.MARKER, name: '马克笔', def: { size: 6, sens: 0.1, flat: 0.55, angle: 90, stab: 0.3 }, icon: '<path d="M8 3h8v10H8z"/><path d="M9 13h6l-1 5h-4z"/>' },
    { key: 'crayon', tool: TOOL.CRAYON, name: '蜡笔', def: { size: 5, sens: 0.3, flat: 0, angle: 45, stab: 0.2 }, icon: '<path d="M9 8h6v13H9z"/><path d="M9 8l3-5 3 5"/><path d="M9 12h6M9 17h6"/>' },
    { key: 'underline', tool: TOOL.FINELINER, name: '划线笔', fixed: true,
      def: { size: 1.5, sens: 0, flat: 0, angle: 0, stab: 0, pattern: 3, horizontal: true, waveHeight: 3, waveWidth: 6 } },
  ];

  // 参考 GoodNotes / 自由笔记扩充 12 色常用墨水色板（2 行 × 6 列），兼顾书写、批注与莫兰迪低饱和色。
  const COLORS = [
    0x1b1f27ff, 0x64748bff, 0x2f6bdeff, 0x0ea5e9ff, 0x0f766eff, 0x2e8b57ff,
    0xd97706ff, 0xea580cff, 0xd2402cff, 0xdb2777ff, 0x7c3aedff, 0x785038ff,
  ];
  // 圈选预览统一用屏幕像素，缩放画布时虚线宽度和间距保持不变。
  const LASSO_STYLE = { color: '#38aef8', width: 2.2, dash: [7, 6], cap: 'round', join: 'round' };
  const HIGHLIGHTER = { tool: TOOL.HIGHLIGHTER, width: 15, color: 0xfacc1568, flags: FLAG.NIB, nibFlatness: 0.9, nibAngle: Math.PI / 2, gain: 0, stabilization: 0.45 };

  const HIGHLIGHTER_TYPE = {
    key: 'highlighter', name: '荧光笔', tool: TOOL.HIGHLIGHTER, fixed: true,
    def: { size: HIGHLIGHTER.width, sens: 0, stab: HIGHLIGHTER.stabilization, flat: HIGHLIGHTER.nibFlatness,
      angle: 90, ink: (HIGHLIGHTER.color & 255) / 255, pattern: 0, straight: false },
  };

  // 只影响观感：alpha 乘在颜色透明度上；grain 为纸面颗粒强度；blend 为混合方式。
  const APPEARANCE = {
    [TOOL.PENCIL]: { alpha: 0.85, grain: 0.55 },
    [TOOL.HIGHLIGHTER]: { blend: 'multiply' },
    [TOOL.MARKER]: { alpha: 0.88 },
    [TOOL.CRAYON]: { alpha: 0.92, grain: 1 },
  };

  // 仅随新笔的草稿保留；各项可独立回退。灵动笔与普通钢笔共用工具编号，按笔型键区分。
  const penInput = {
    fountain: Object.freeze({ softStart: true, adaptive: true, pressure: true }),
    calligraphy: Object.freeze({ adaptive: true, pressure: true }),
  };
  /** 当前笔的设置 → 笔画属性（写进格式）、压力灵敏度与防抖（输入阶段处理）。 */
  function penStyle(type, settings, color, input = {}) {
    const flat = settings.flat >= 0.02;
    return {
      style: {
        tool: type.tool,
        ...(penInput[type.key] ? { penInput: penInput[type.key] } : {}),
        ...(type.def.speed != null ? { speed: settings.speed ?? type.def.speed } : {}),
        ...(type.def.sharpness != null ? { sharpness: settings.sharpness ?? type.def.sharpness } : {}),
        ...(settings.streamline ? { streamline: settings.streamline } : {}),
        ...(settings.contrast ? { contrast: settings.contrast } : {}),
        ...(settings.pattern != null ? { pattern: settings.pattern } : {}),
        ...(type.tool === TOOL.HIGHLIGHTER ? { straight: settings.straight } : {}),
        ...(type.key === 'underline' ? { straight: true, underline: true, horizontal: settings.horizontal,
          waveHeight: settings.waveHeight, waveWidth: settings.waveWidth } : {}),
        color: color >>> 0,
        width: settings.size,
        flags: (input.tilt ? FLAG.TILT : 0) | (input.azimuth ? FLAG.AZIMUTH : 0) | (flat ? FLAG.NIB : 0),
        nibFlatness: flat ? settings.flat : 0,
        nibAngle: flat || settings.contrast ? settings.angle * Math.PI / 180 : 0,
      },
      gain: type.fixed ? 0 : settings.sens * 2,
      stabilization: settings.stab,
    };
  }

  function rgba(color, alphaScale = 1) {
    const c = color >>> 0;
    return `rgba(${c >>> 24},${(c >>> 16) & 255},${(c >>> 8) & 255},${(((c & 255) / 255) * alphaScale).toFixed(3)})`;
  }

  // 带颗粒的填充图案（按颜色缓存）：颜色里随机挖掉一些像素，不影响下面已有的笔迹。
  const grainCache = new Map();
  function grainFill(ctx, color, strength) {
    const key = `${color}:${strength}`;
    if (!grainCache.has(key)) {
      const size = 64, c = document.createElement('canvas');
      c.width = c.height = size;
      const g = c.getContext('2d');
      g.fillStyle = rgba(color);
      g.fillRect(0, 0, size, size);
      g.globalCompositeOperation = 'destination-out';
      let seed = 7;
      const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
      for (let i = 0; i < 900; i++) {
        g.fillStyle = `rgba(0,0,0,${(0.15 + rnd() * 0.55) * strength})`;
        g.fillRect(rnd() * size, rnd() * size, 1 + (rnd() > 0.8), 1);
      }
      grainCache.set(key, c);
    }
    return ctx.createPattern(grainCache.get(key), 'repeat');
  }

  /** 按工具外观填充一笔的轮廓。 */
  function paintStroke(ctx, path, tool, color) {
    const look = APPEARANCE[tool] || {};
    ctx.save();
    if (look.blend) ctx.globalCompositeOperation = look.blend;
    ctx.globalAlpha = look.alpha ?? 1;
    ctx.fillStyle = look.grain ? grainFill(ctx, color, look.grain) : rgba(color);
    ctx.fill(path);
    ctx.restore();
  }

  function polygonPath(polygon) {
    const path = new Path2D();
    if (!polygon || polygon.length < 2) return path;
    path.moveTo(polygon[0], polygon[1]);
    for (let i = 2; i + 1 < polygon.length; i += 2) path.lineTo(polygon[i], polygon[i + 1]);
    path.closePath();
    return path;
  }

  /** 层级排序：z 从下到上，相同时按元素 ID（UUIDv7 按时间递增）。 */
  const byLayer = (a, b) => (a.z < b.z ? -1 : a.z > b.z ? 1 : a.elementId < b.elementId ? -1 : a.elementId > b.elementId ? 1 : 0);

  Object.assign(NS, { TOOL, FLAG, PEN_TYPES, COLORS, HIGHLIGHTER, HIGHLIGHTER_TYPE, LASSO_STYLE, APPEARANCE, penStyle, rgba, paintStroke, polygonPath, byLayer });
})(typeof window !== 'undefined' ? window : globalThis);
