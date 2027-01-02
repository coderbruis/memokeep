// 只在本机学习版面参数和用户明确确认的单字纠错。画布只保存这次排版所需的参数。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  function median(values) {
    const sorted = values.sort((a, b) => a - b), mid = sorted.length >> 1;
    return sorted.length ? (sorted[mid] + sorted[(sorted.length - 1) >> 1]) / 2 : 0;
  }
  const key = ctx => 'memokeep.canvas.writing.' + ctx.canvasId;
  function profile(ctx) {
    const saved = ctx.readJson?.(key(ctx), {});
    const value = (name, min, max) => Number.isFinite(saved?.[name]) ? clamp(saved[name], min, max) : 0;
    return { height: value('height', 0, 500), tilt: value('tilt', -1, 1), gap: value('gap', 0, .6),
      count: value('count', 0, 1000), fixes: Array.isArray(saved?.fixes) ? saved.fixes.slice(0, 64) : [] };
  }
  function learnWriting(ctx, observations) {
    if (!ctx.writeJson || !observations.length) return;
    const p = profile(ctx);
    for (const { height, tilt, gap } of observations) {
      if (!(height > 0 && height < 500) || (p.height && Math.abs(height / p.height - 1) > .45)) continue;
      const rate = 1 / Math.min(20, ++p.count);
      p.height += (height - p.height) * rate;
      p.tilt += (tilt - p.tilt) * rate;
      if (gap > 0 && gap < .6) p.gap = p.gap ? p.gap * .85 + gap * .15 : gap;
    }
    ctx.writeJson(key(ctx), p);
  }
  // 同行沿用水平基线。以原笔中心判行，避免高低笔画被吸到相邻横线。
  function writingLine(ctx, settings) {
    const p = profile(ctx), paper = ctx.paper;
    const step = settings.snapPaper !== false && !paper?.template && ['lines', 'grid'].includes(paper?.kind)
      && paper.spacing >= 8 ? paper.spacing : 0;
    const ratio = clamp((Number.isFinite(settings.snap) ? settings.snap : 80) / 100, 0, 1);
    const words = [];
    function append({ note, element }) {
      if (!note?.handwriting || (element.elementId && ctx.layers && !ctx.layers.canEdit(element))) return;
      const b = element.bounds;
      words.push({ note, element, x: b.minX, y: b.maxY, end: b.maxX, h: note.size || note.h,
        text: note.text, symbol: NS.isSymbolText(note.text) });
    }
    for (const entry of ctx.cache.values()) append(entry);
    // 与画布原笔使用相同单位。只从当前插入点向左收集连续的同行文字。
    function context(box, previous) {
      const { x, y, w, h } = box;
      // 仅对刚提交的同一窗口末字容许更紧的字距，回头插字仍使用原边界。
      const margin = t => previous && t.text.endsWith(previous) ? .4 * h : .2 * h;
      const row = words.filter(t => t.end <= x + margin(t) && t.x < x - .25 * h &&
        t.h > .55 * h && t.h < 2 * h && Math.abs(t.y - t.h / 2 - y - h / 2) < .5 * Math.max(h, t.h))
        .sort((a, b) => b.end - a.end);
      let edge = x, before = '';
      const heights = [];
      for (const t of row) {
        if (edge - t.end > 1.6 * h) break;
        if (t.end > edge + (before ? .2 * h : margin(t))) continue;
        const space = /[a-z]$/i.test(t.text) && (/^[a-z]/i.test(before) || (!before && edge - t.end > .2 * h));
        before = t.text + (space ? ' ' : '') + before;
        if (!t.symbol) heights.push(t.h);
        edge = t.x;
        if ([...before].length >= 20) break;
      }
      const ref = median(heights) || (p.count >= 5 && p.height < 1.5 * h ? p.height : h);
      return { preContext: [...before].slice(-20).join(''), writingArea: { width: w, height: Math.max(h, ref) } };
    }
    function place(box, text) {
      const bottom = box.y + box.h, h = box.h;
      const center = box.y + h / 2;
      // 独立标点借用邻字的字号与行基线，避免句号、逗号、冒号在行间忽高忽低。
      if (NS.isSymbolText(text)) {
        const adjacent = words.filter(w => !w.symbol && w.end >= box.x - 1.6 * w.h &&
          w.x <= box.x + box.w + 1.6 * w.h && center >= w.y - 1.1 * w.h && center <= w.y + .2 * w.h);
        const size = settings.fixedSize || median(adjacent.map(w => w.h)) || h;
        const base = adjacent.length ? median(adjacent.map(w => w.y)) : null;
        return { box: base !== null ? { x: box.x, y: base - size, w: Math.max(box.w, size * .42), h: size } : { ...box }, size };
      }
      const near = words.filter(w => !w.symbol && w.end > box.x - h * 12 && w.x < box.x + box.w + h * 12);
      const similar = w => w.h > h * .68 && w.h < h * 1.85;
      const aligned = w => Math.abs(w.y - w.h / 2 - center) <= Math.max(h, w.h) * .55;
      let row = near.filter(w => similar(w) && aligned(w));
      let previousSize = 0;
      if (settings.uniform && !row.length) {
        // 停笔后首字可能偏大或偏小。按位置找紧邻的正文，再用中位数排除大标题。
        const adjacent = near.filter(w => Math.max(box.x - w.end, w.x - box.x - box.w) <= 2 * Math.max(h, w.h));
        const bodyHeight = group => {
          const size = median(group.map(w => w.h));
          return h >= .5 * size && h <= 1.8 * size ? size : 0;
        };
        const ruling = step && ratio ? Math.round(bottom / step) : null;
        const neighbors = adjacent.filter(w => ruling === null ? aligned(w) :
          Math.abs(w.y - w.h / 2 - center) < step / 2 && (aligned(w) || Math.round(w.y / step) === ruling));
        if (bodyHeight(neighbors)) row = neighbors;
        // 换行缩进时只借上一行的字号，不能沿用上一行基线。
        else if (ruling !== null) previousSize = bodyHeight(adjacent.filter(w => Math.round(w.y / step) === ruling - 1));
      }
      row.sort((a, b) => a.x - b.x);
      const left = row.filter(w => w.x < box.x).at(-1);
      const right = row.find(w => w.x >= box.x);
      const above = !row.length && near.filter(w => similar(w) && Math.abs(w.x - box.x) < .65 * h &&
        bottom - w.y > h * .8 && bottom - w.y < h * 2.4)
        .sort((a, b) => b.y - a.y)[0];
      const normal = p.count >= 5 && Math.abs(h - p.height) < .22 * h;
      const ref = median(row.map(w => w.h)) || above?.h || previousSize || (normal ? .75 * h + .25 * p.height : h);
      const size = settings.fixedSize || (settings.uniform ? ref : h);
      let baseline = bottom, x = box.x;
      if (row.length) {
        baseline = median(row.map(w => w.y));
      } else if (above && settings.uniform) {
        const lineMul = Number.isFinite(settings.lineHeight) && settings.lineHeight >= 1.1 && settings.lineHeight <= 2.0 ? settings.lineHeight : 1.4;
        const prior = words.filter(w => !w.symbol && Math.abs(w.x - above.x) < h * .55 &&
          above.y - w.y > h * .9 && above.y - w.y < h * 2.3);
        const autoLead = median(prior.map(w => above.y - w.y)) || ref * 1.45;
        baseline = above.y + (Math.abs(lineMul - 1.4) > 0.01 ? size * lineMul : autoLead);
        if (Math.abs(above.x - x) < h * .35) x = above.x;
      }
      const gap = left && (box.x - left.end) / h;
      if (step && !row.length) baseline = Math.round(bottom / step) * step;
      if (step && paper.kind === 'grid' && box.w < step * 1.15 && [...text].length === 1) {
        x = (Math.floor((box.x + box.w / 2) / step) + .5) * step - box.w / 2;
      }
      const pad = Math.max(.055 * size, size * clamp(p.gap || .11, .06, .18) + (settings.letterSpacing || 0));
      const edge = left ? Math.max(left.end, ctx.wordBounds?.(left)?.maxX ?? left.end) : -Infinity;
      if (settings.uniform && left && gap < .55 && paper?.kind !== 'grid') {
        const latin = /[a-z]$/i.test(left.text) && /^[a-z]/i.test(text);
        x = edge + (latin ? Math.max(size * .28, pad) : pad);
      }
      // 保留左右安全间隔，不把当前位置的误差逐字累积到下一笔的书写区域。
      let min = edge + size * .055;
      const single = /^\p{Script=Han}$/u.test(text);
      // 窄竖的墨迹宽度远小于数字的印刷宽度。以原笔中心为准给数字留出空间，仍受左右邻字限制。
      const numeric = NS.isNumericText(text);
      const em = numeric ? [...text].reduce((sum, ch) => sum + (ch === '1' ? .36 : /\d/.test(ch) ? .54 : .32), 0) : 0;
      const natural = Math.max(box.w, size * (single ? .85 : em));
      const start = numeric ? box.x - (natural - box.w) / 2 : box.x;
      let max = Math.min(start + natural, right ? right.x - size * .055 : Infinity);
      // 点号不参与基线计算，但扩宽窄数字时不能盖住它。
      if (numeric) for (const mark of words) {
        if (!mark.symbol || mark.y < box.y || mark.element.bounds.minY > bottom) continue;
        if (mark.end <= box.x) min = Math.max(min, mark.end);
        if (mark.x >= box.x + box.w) max = Math.min(max, mark.x);
      }
      x = Math.max(min, start + clamp(x - box.x, -.2 * h, .12 * box.w) * ratio);
      const width = Math.min(natural, max - x);
      if (width < box.w * .45) return null;
      const y = row.length && (settings.uniform || (step && ratio)) ? baseline : bottom + (baseline - bottom) * ratio;
      const previousSlant = left && gap < 1 && left.text === text ? left.note.handwriting.style?.slant : undefined;
      return { gap, previousSlant, box: { x, y: y - size, h: size, w: width } };
    }
    function resolve(ranks, before, hint, split, box, digitPair) {
      // 回头补字时右侧可能已有美化文字，只参考紧邻的同一行。
      const end = box.x + box.w;
      const right = words.filter(t => t.x >= end - box.h * .16 && t.x < end + 6 * box.h &&
        Math.abs(t.y - box.y - box.h) < box.h * .42 && Math.abs(t.h - box.h) < box.h * .5)
        .sort((a, b) => a.x - b.x);
      let edge = end, after = '';
      for (const t of right) {
        if (t.x - edge > box.h || after.length >= 4) break;
        after += t.text;
        edge = t.end;
      }
      return resolveInk(ranks, before, hint, p.fixes, split, after, digitPair);
    }
    return { append, place, context, tilt: p.tilt, resolve };
  }
  // 采样只在识别期间使用。以纵向笔画估计倾斜，用墨迹重心、速度和压力控制变化幅度。
  function penTraits(box, samples, source, tilt, bold, dynamicBold, previousSlant) {
    let pressure = 0, points = 0, length = 0, elapsed = 0, center = 0, axis = 0;
    const angles = [];
    for (const { raw } of samples || []) {
      for (let i = 0; i < raw.length; i += 6) {
        pressure += Number.isFinite(raw[i + 2]) ? clamp(raw[i + 2], 0, 1) : .5;
        center += raw[i]; points++;
        axis += ((raw[i] - box.x) / box.w - .5) * (.5 - (raw[i + 1] - box.y) / box.h);
        if (i) length += Math.hypot(raw[i] - raw[i - 6], raw[i + 1] - raw[i - 5]);
      }
      elapsed += raw.at(-1);
      const dy = raw.at(-5) - raw[1], dx = raw.at(-6) - raw[0];
      if (Math.abs(dy) > .4 * box.h && Math.abs(dx) < .5 * Math.abs(dy)) angles.push(-dx / dy);
    }
    const lean = angles.length ? median(angles) : tilt;
    const mass = points ? clamp((center / points - box.x) / box.w - .5, -.3, .3) : 0;
    // 同样的字形按原笔位置稳定选变体，不依赖绘制次数、撤销后的新 ID 或随机数。
    const seed = Math.sin(box.x * 1.71 + box.y * .53 + source.length);
    const angle = 0;
    const stretch = clamp(1 + (box.w / box.h - 1) * .025 + seed * .012 + (lean + mass) * .01, .97, 1.03);
    // 仅横向错切，字底与行高不动。重复字笔势相近时留一点差异，避免依赖字体的备选字形。
    let slant = clamp(.17 * lean + (points ? axis / points * .35 : 0) + seed * .018, -.06, .06);
    if (Number.isFinite(previousSlant) && Math.abs(slant - previousSlant) < .028) {
      slant = previousSlant > 0 ? previousSlant - .038 : previousSlant + .038;
    }
    const speed = elapsed > 0 ? clamp(.16 - .4 * length / elapsed, -.1, .1) : 0;
    const force = points ? clamp(pressure / points + speed, 0, 1) : bold ? .85 : .25;
    const weight = dynamicBold ? Math.round(clamp((bold ? 600 : 400) + (force - .5) * 220, 330, 700)) : 400;
    // 静态中文字体没有连续字重轴，用 100px 字号下的轮廓宽度保留轻重变化。
    const outline = dynamicBold ? Math.round(clamp((force - .16) * 2.8, 0, 2.2) * 100) / 100 : 0;
    return { lean, style: { angle, stretch, size: 1, slant, outline, weight,
      variant: seed > .3 ? 1 : seed < -.3 ? 2 : 0 } };
  }

  // 只用同一行近邻参与排序，不自动改写模型确认过的文本。
  function neighbors(ctx, entry) {
    const b = entry.element.bounds, h = entry.note.h, row = [];
    for (const other of ctx.cache.values()) {
      if (!other.note?.handwriting || other.element.elementId === entry.element.elementId ||
          (ctx.layers && !ctx.layers.canEdit(other.element))) continue;
      const t = other.element.bounds;
      // 纠错提交会生成新 ID。原位置的新文本不能成为自己的右邻字。
      if (t.minX === b.minX && t.maxX === b.maxX && t.minY === b.minY && t.maxY === b.maxY) continue;
      if (Math.abs(t.maxY - b.maxY) < h * .5 && t.maxX > b.minX - 5 * h && t.minX < b.maxX + 5 * h) row.push(other);
    }
    row.sort((a, b) => a.element.bounds.minX - b.element.bounds.minX);
    const text = list => list.map(w => w.note.text).join('');
    return [text(row.filter(w => w.element.bounds.minX < b.minX)).slice(-4),
      text(row.filter(w => w.element.bounds.minX >= b.minX)).slice(0, 4)];
  }
  const phrases = '人工智能 机器学习 深度学习 数据结构 操作系统 计算机 数学 物理 化学 生物 英语 历史 地理 语文 复习 预习 知识点 重点 难点 考试 考点 笔记 作业 计划 时间 今天 明天 昨天 问题 答案 分析 方法 过程 结论 结果 概念 定义 函数 方程 概率 公式 证明 练习 总结'.split(' ');
  // 按笔顺量化各笔的宽、高和中心位置。首横和次横长短互换时，整体平均值不足以区分「未」「末」。
  // 新记录长度为 1 + 4 × 笔数，旧的六项汇总只供菜单提示，不参与自动纠正。
  function shape(strokes) {
    const boxes = strokes.map(s => s.bounds);
    const x = Math.min(...boxes.map(b => b.minX)), y = Math.min(...boxes.map(b => b.minY));
    const w = Math.max(...boxes.map(b => b.maxX)) - x, h = Math.max(...boxes.map(b => b.maxY)) - y;
    if (!(w > 0 && h > 0)) return null;
    const signature = [Math.round(6 * w / h)];
    for (const b of boxes) {
      signature.push(Math.round(12 * (b.maxX - b.minX) / w), Math.round(12 * (b.maxY - b.minY) / h),
        Math.round(6 * (b.minX + b.maxX - 2 * x) / w), Math.round(6 * (b.minY + b.maxY - 2 * y) / h));
    }
    return signature;
  }
  function similar(a, b) {
    if (!a || !Array.isArray(b) || a.length !== b.length) return false;
    let error = 0;
    for (let i = 0; i < a.length; i++) {
      const diff = Math.abs(a[i] - b[i]);
      if (diff > 1 || !Number.isInteger(b[i])) return false;
      // 即使只差一档，也不把两笔的长短次序颠倒当成同一写法。
      if (i > 4 && (i % 4 === 1 || i % 4 === 2) && (a[i] - a[i - 4]) * (b[i] - b[i - 4]) < 0) return false;
      error += diff;
    }
    return error <= a.length / 3;
  }
  function singleChange(original, candidate) {
    if (!/^\p{Script=Han}+$/u.test(original + candidate)) return -1;
    const old = [...original], next = [...candidate], i = old.findIndex((c, i) => c !== next[i]);
    return old.length === next.length && i >= 0 && old.slice(i + 1).join('') === next.slice(i + 1).join('') ? i : -1;
  }
  function learned(fixes, before, original, candidate, split, after) {
    if (!fixes.length) return false;
    const i = singleChange(original, candidate);
    if (i < 0) return false;
    const old = [...original], next = [...candidate];
    const left = old[i - 1] || [...before].at(-1) || '', right = old[i + 1] || [...after][0] || '';
    const matches = fixes.filter(f => f?.count >= 2 && f.from === old[i] && f.to === next[i] &&
      f.left === left && f.right === right);
    if (!matches.length) return false;
    const glyphs = split(original);
    const signature = shape(glyphs.length === old.length ? glyphs[i].source : glyphs[0].source);
    return matches.some(f => similar(signature, f.shape));
  }
  // 原轨迹与抽点轨迹可能同时认错。只比较两次都排第二、等长且仅差一个汉字的候选。
  function secondChoice(original, review, before, after, hint) {
    const [first, next] = original;
    if (!next || next !== review[1] || !NS.isWordText(next)) return;
    const i = singleChange(first, next);
    if (i < 0) return;
    if (hint) return hint === next ? next : undefined;
    // 词组必须覆盖实际差异位置，旁边恰好有一个常用词不算依据。
    const offset = before.length + [...first].slice(0, i).join('').length;
    const matches = text => {
      // 同行已出现的完整术语可作依据，不把动态词表写入存储。
      if ([...text].length >= 4 && (before.includes(text) || after.includes(text))) return true;
      return phrases.some(word => {
        if (word.length < 4) return false;
        const start = (before + text + after).indexOf(word, Math.max(0, offset - word.length + 1));
        return start >= 0 && start <= offset;
      });
    };
    if (matches(next) && !matches(first)) return next;
  }
  // 两次轨迹的名次不可当作独立概率。仅在两榜前列交集内比较，冲突没有旁证时保留原笔。
  function resolveInk({ original, review, vision, alternatives = [] }, before, hint, fixes, split, after, digitPair) {
    const reject = { accepted: false };
    if (!NS.isWordText(original?.[0]) || !NS.isWordText(review?.[0])) return reject;
    const pool = [...new Set([...original, ...review, ...alternatives])].filter(NS.isWordText);
    const common = pool.filter(t => {
      const limit = t === vision || t === hint ? 5 : 3;
      return original.slice(0, limit).includes(t) && review.slice(0, limit).includes(t);
    });
    const first = original[0], second = review[0];
    const unique = list => list.length === 1 ? list[0] : undefined;
    let text;
    // 两列独立且左窄右高时，优先核对两榜共同支持的两位数。识图冲突或数字有歧义则保留原迹。
    if (digitPair && common.some(t => /^1\d$/.test(t))) {
      const digits = common.filter(t => /^\d{2}$/.test(t));
      const confirmed = vision || hint;
      text = confirmed ? digits.find(t => t === confirmed) : first === second && digits.includes(first) ? first : unique(digits);
    } else if (vision) {
      if (common.includes(vision) && (vision === first || vision === second || vision === hint ||
          (first === second && vision === secondChoice(original, review, before, after, vision)))) text = vision;
    } else if (hint && common.includes(hint) && (hint === first || hint === second)) {
      text = hint;
    } else {
      text = unique(common.filter(t => learned(fixes, before, first, t, split, after)));
      if (!text && first === second) {
        const next = secondChoice(original, review, before, after, hint);
        text = next && !learned(fixes, before, next, first, split, after) ? next : first;
      }
      if (!text && !/\d/.test(first + second)) {
        const close = common.filter(t => t === first || t === second);
        // 候选必须来自两榜。仅比较覆盖当前字的完整词组，不能凭词表补字或改写数字。
        text = unique(close.filter(t => phrases.some(word => {
          if (word.length < 3) return false;
          const start = (before + t + after).indexOf(word, Math.max(0, before.length - word.length + 1));
          return start >= 0 && start < before.length + t.length;
        })));
        if (!text && close.length === 1 && original.indexOf(close[0]) + review.indexOf(close[0]) === 1) text = close[0];
      }
    }
    if (!text) return reject;
    const candidates = [...new Set([first, second, ...common, ...pool])].filter(t => t !== text).slice(0, 5);
    return { accepted: true, text, candidates };
  }

  function wordChoices(ctx, entry) {
    const { text, handwriting } = entry.note, [before, after] = neighbors(ctx, entry);
    const options = new Map();
    const add = (value, score) => {
      if (value !== text && NS.isWordText(value)) options.set(value, Math.max(options.get(value) || 0, score));
    };
    const candidates = Array.isArray(handwriting.candidates) ? handwriting.candidates.slice(0, 5) : [];
    candidates.forEach((v, i) => add(v, 10 - i));
    const context = before + text + after;
    for (const fix of profile(ctx).fixes) {
      if (!fix || !Number.isInteger(fix.count) || !NS.isWordText(fix.from) || !NS.isWordText(fix.to)) continue;
      for (let i = text.indexOf(fix.from); i !== -1; i = text.indexOf(fix.from, i + 1)) {
        const left = before + text.slice(0, i), right = text.slice(i + fix.from.length) + after;
        const match = left.endsWith(fix.left) && right.startsWith(fix.right);
        const value = text.slice(0, i) + fix.to + text.slice(i + fix.from.length);
        add(value, 15 + fix.count + (match ? 25 : 0));
      }
    }
    for (const word of /\p{Script=Han}/u.test(text) ? phrases : []) {
      for (let i = before.length; i < before.length + text.length; i++) {
        for (let j = 0; j < word.length; j++) {
          if (i < j || i - j + word.length > context.length) continue;
          if (context[i] === word[j] || !/\p{Script=Han}/u.test(context[i])) continue;
          const value = context.slice(0, i) + word[j] + context.slice(i + 1);
          if (value.slice(i - j, i - j + word.length) !== word) continue;
          const suggestion = value.slice(before.length, before.length + text.length);
          if (word.length >= 3 || options.has(suggestion)) add(suggestion, 10 + word.length * 4);
        }
      }
    }
    // 当前画布中已出现的搭配优先，可用于人名、术语和英文，不把笔记正文写入学习记录。
    if (options.size) {
      const words = [...ctx.cache.values()].filter(other => other.element.elementId !== entry.element.elementId &&
        other.note?.handwriting && (!ctx.layers || ctx.layers.canEdit(other.element)));
      for (const [value, score] of options) {
        const pairs = [before && before.slice(-1) + value, after && value + after.slice(0, 1)].filter(Boolean);
        const hits = words.filter(other => pairs.some(pair => other.note.text.includes(pair))).length;
        if (hits) options.set(value, score + Math.min(18, hits * 8));
      }
    }
    return [...options].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([value]) => value);
  }
  function rememberChoice(ctx, entry, to) {
    const old = [...entry.note.text], next = [...to];
    if (!ctx.writeJson || old.length !== next.length) return;
    const index = old.findIndex((c, i) => c !== next[i]);
    if (index < 0 || old.slice(index + 1).join('') !== next.slice(index + 1).join('')) return;
    const from = old[index];
    to = next[index];
    if (!NS.isWordText(from) || !NS.isWordText(to)) return;
    const [before, after] = neighbors(ctx, entry);
    const left = old[index - 1] || [...before].at(-1) || '', right = old[index + 1] || [...after][0] || '';
    const p = profile(ctx);
    const signature = shape(entry.note.handwriting.strokes);
    const match = f => f && f.left === left && f.right === right && similar(signature, f.shape);
    const previous = p.fixes.find(f => match(f) && f.from === from && f.to === to);
    // 改回原字或改选其他候选时，撤销同字形、同上下文的旧偏好。
    p.fixes = [{ from, to, left, right, shape: previous?.shape || signature, count: Math.min(20, (Number(previous?.count) || 0) + 1) },
      ...p.fixes.filter(f => !match(f) || (f.from !== from && !(f.from === to && f.to === from)))].slice(0, 64);
    ctx.writeJson(key(ctx), p);
  }
  Object.assign(NS, { writingLine, penTraits, learnWriting, wordChoices, rememberChoice });
})(typeof window !== 'undefined' ? window : globalThis);
