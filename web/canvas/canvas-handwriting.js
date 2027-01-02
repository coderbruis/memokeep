// 停笔后逐词在本机识别。只保存字体标识和可还原的原笔，不保存采样时间或识别图片。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const PAUSE = 480, SLOW_PAUSE = 620, BUSY_RETRY = 60;
  // 识别请求与 iOS 轨迹解码、可还原的原迹格式保持一致，超限不截断。
  const TIMEOUT = 4000, MAX_WORDS = 12, MAX_STROKES = NS.MAX_WORD_STROKES, MAX_POINTS = 16384;
  const ENGLISH = /^[A-Za-z]+(?:['’-][A-Za-z]+)*$/;
  const HAN = /^\p{Script=Han}{1,32}$/u;
  const entryFor = (ctx, e) => ctx.cache.get(e.elementId) || ctx.overview?.get(e.elementId, e.version);
  // 识别器可能只读到其中一个词，不能连同远处的点或另一行批量替换。
  function separated(source, min, max, gap) {
    let end = -Infinity;
    for (const b of source.map(e => e.bounds).sort((a, b) => a[min] - b[min])) {
      if (end !== -Infinity && b[min] - end > gap) return true;
      end = Math.max(end, b[max]);
    }
    return false;
  }
  function inkBox(source) {
    const x = Math.min(...source.map(e => e.bounds.minX)), y = Math.min(...source.map(e => e.bounds.minY));
    return { x, y, w: Math.max(...source.map(e => e.bounds.maxX)) - x,
      h: Math.max(...source.map(e => e.bounds.maxY)) - y };
  }
  // 停笔后复用笔迹框判断方块字和密集字串，不再遍历每个采样点。
  function likelyHan(count, box) {
    const aspect = box.w / box.h;
    return count >= 2 && (aspect < 1.25 || count >= aspect * 4);
  }
  // 「二」「三」的横画之间本来就有留白。只放行对齐、横向重叠的短组，识别后再核对字数和笔画。
  function stackedBars(source, box) {
    if (source.length < 2 || source.length > 3 || box.w < box.h * .8 || box.w > box.h * 5) return;
    const center = box.x + box.w / 2;
    if (source.every(({ bounds: b }) => b.minX < center && center < b.maxX &&
        b.maxX - b.minX >= box.w * .35 && b.maxY - b.minY <= box.h * .32)) {
      if (box.w > box.h * 3) return source.length === 2 ? '=' : undefined;
      return source.length === 2 ? '二' : '三';
    }
  }
  // 问号、叹号、冒号等有独立的下点。放行后仍需识别器确认标点，不能用一个字覆盖两行。
  function dottedMark(source, box) {
    if (source.length !== 2 || box.w > box.h) return false;
    const [a, b] = source.map(e => e.bounds).sort((a, b) => a.minY - b.minY);
    return b.maxY - b.minY < box.h * .3 && b.maxX - b.minX < box.h * .3 &&
      Math.abs(a.minX + a.maxX - b.minX - b.maxX) < box.h * .55;
  }
  // 长度检查之外再核对独立的整字区域。例如「第2章」的三个区域不能只用「第章」覆盖。
  // 只在明显偏宽时检查，窄偏旁、补点和穿过分界的连笔不单独计数。
  function coversInk(text, source, box) {
    if (!/[\p{Script=Han}0-9]/u.test(text)) return true;
    const length = [...text].length;
    if (box.w > box.h * 1.9 * length) return false;
    if (box.w < box.h * 1.25 * length) return true;
    const columns = [];
    let end = -Infinity;
    for (const e of source.slice().sort((a, b) => a.bounds.minX - b.bounds.minX)) {
      if (e.bounds.minX - end > box.h * .08) columns.push([]);
      columns.at(-1).push(e);
      end = Math.max(end, e.bounds.maxX);
    }
    return columns.map(inkBox).filter(b => b.w >= box.h * .4 && b.h >= box.h * .5).length <= length;
  }
  // 只在整行笔迹都没有穿过的空白处断词。按落笔顺序切，后补的点、横和跨段长笔不会被拆散。
  function wordGroups(source, samples, box, language, chineseInk, limit = MAX_WORDS) {
    const single = () => separated(source, 'minX', 'maxX', box.h * .65) ? [] :
      [{ source, samples, box, offset: 0 }];
    if (source.length < 2 || (language === 'zh' && !chineseInk)) return single();
    const right = [];
    let left = -Infinity;
    for (let i = source.length - 1; i >= 0; i--) {
      right[i] = Math.min(source[i].bounds.minX, right[i + 1] ?? Infinity);
    }
    const cuts = [];
    let end = 0;
    for (let i = 0; end < source.length; i++) {
      const sample = samples?.[i], next = samples?.[i + 1];
      const limit = end + (sample?.count ?? 1);
      while (end < limit) left = Math.max(left, source[end++].bounds.maxX);
      if (end === source.length || source[end - 1].z === source[end].z) continue;
      const gap = (right[end] - left) / box.h;
      if (gap > 2.4) return [];
      // 中文优先保留连续笔画的上下文，仅按原先会整批拒绝的明显空白分段。
      if (language === 'zh' && gap <= .65) continue;
      // 明显词距不要求停顿。小词距需同时有抬笔间隔，套索不推算时间。
      const pause = next ? next.start - sample.start - sample.raw.at(-1) : 0;
      if (gap >= (pause >= 180 ? .16 : .22)) cuts.push({ end, sampleEnd: i + 1, gap });
    }
    if (!cuts.length) return single();
    // 弱间隔切出单个字母时，只用明显空格重分，避免连累同一行的其他词。
    for (const strongOnly of [false, true]) {
      const boundaries = strongOnly ? cuts.filter(c => c.gap >= .4) : cuts;
      if (!boundaries.length) break;
      if (boundaries.length >= limit) {
        if (strongOnly) return [];
        continue;
      }
      const groups = [];
      let from = 0, start = 0;
      for (const cut of [...boundaries, { end: source.length, sampleEnd: samples?.length }]) {
        const part = source.slice(from, cut.end), b = inkBox(part);
        const han = language === 'zh' || (language === 'auto' && chineseInk && likelyHan(part.length, b));
        const minAspect = han ? .35 : strongOnly ? .8 : 1.1;
        // 间隔明显的数字列可能只有一笔宽，不能因为其中一个窄字而放弃整行。
        const narrow = part.length <= 2 && b.h >= box.h * .65 && (han || (strongOnly && chineseInk));
        if (b.h < box.h * .32 || (!narrow && b.w < b.h * minAspect) || b.w > b.h * 30 ||
            Math.abs(b.y + b.h / 2 - box.y - box.h / 2) > box.h * .28) break;
        groups.push({ source: part, samples: samples && samples.slice(start, cut.sampleEnd), box: b, offset: from });
        from = cut.end;
        start = cut.sampleEnd;
      }
      if (from === source.length) return groups;
    }
    return single();
  }
  // 每次落笔对应一组采样。即使提交时切分了长笔，也只传一次原始轨迹。
  function timedStrokes(samples) {
    const origin = samples[0].start, strokes = [];
    let previous = 0;
    for (const { raw, start } of samples) {
      const xyt = [];
      for (let i = 0; i < raw.length; i += 6) {
        const x = raw[i], y = raw[i + 1], t = start - origin + raw[i + 5];
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(t) || t < previous) return null;
        xyt.push(x, y, t);
        previous = t;
      }
      strokes.push(xyt);
    }
    return strokes;
  }
  function raster(entries, box, dynamicBold) {
    const scale = Math.min(160 / box.h, 1440 / box.w), pad = 32;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(box.w * scale) + 2 * pad;
    canvas.height = Math.ceil(box.h * scale) + 2 * pad;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.setTransform(scale, 0, 0, scale, pad - box.x * scale, pad - box.y * scale);
    g.fillStyle = '#000';
    for (const entry of entries) g.fill(entry.path);
    let bold = false;
    // 在等比缩小的词框内测量墨量，压感、粗细和书写大小都会影响字重。
    if (dynamicBold) {
      const pixels = g.getImageData(pad, pad, canvas.width - 2 * pad, canvas.height - 2 * pad).data;
      let ink = 0;
      for (let i = 0; i < pixels.length; i += 4) ink += 255 - pixels[i];
      bold = ink > pixels.length / 4 * 255 * .17;
    }
    const png = canvas.toDataURL('image/png').split(',')[1];
    canvas.width = canvas.height = 0; // WebKit 上及时释放识别用的临时位图。
    return { png, bold };
  }
  // 只沿完整的抬笔边界切开。后补笔、左右偏旁和穿过分界的连笔不强行分字。
  function columns(source, samples, height, minGap = .045, wholeCells = false) {
    const right = [], parts = [];
    for (let i = source.length - 1; i >= 0; i--) right[i] = Math.min(source[i].bounds.minX, right[i + 1] ?? Infinity);
    let left = -Infinity, from = 0, start = 0, end = 0;
    for (let i = 0; end < source.length; i++) {
      const limit = end + (samples?.[i]?.count || 1);
      while (end < limit) left = Math.max(left, source[end++].bounds.maxX);
      if (end < source.length && (right[end] - left < height * minGap || source[end].z === source[end - 1].z)) continue;
      // 负间距下「人」的撇和捺也会各自形成一列。整字复核时先合并窄笔，至少留两笔给下一字。
      if (wholeCells && end < source.length && (end - from < 2 || source.length - end < 2)) continue;
      const strokes = source.slice(from, end), box = inkBox(strokes);
      if (wholeCells && end < source.length && (box.w < height * .48 || box.h < height * .55)) continue;
      parts.push({ source: strokes, samples: samples && samples.slice(start, i + 1), box, offset: from, end, sampleEnd: i + 1 });
      from = end; start = i + 1;
    }
    return parts;
  }
  function characters(group, result) {
    const letters = [...result.text], whole = [{ ...group, ...result }];
    if (letters.length < 2 || !/\p{Script=Han}/u.test(result.text)) return whole;
    let parts = columns(group.source, group.samples, group.box.h);
    // 相邻重字即使边框轻微相叠，也可在两组完整笔画之间分开。跨界连笔仍整词保留。
    if (parts.length !== letters.length && letters.some((c, i) => i && c === letters[i - 1])) {
      parts = compactCells(group);
    }
    if (parts.length !== letters.length) return whole;
    const spans = [];
    for (let i = 0; i < letters.length; i++) {
      const { box: b, source } = parts[i], letter = letters[i];
      if (/^[，。！？、,.!?]$/.test(letter) && spans.length) {
        spans.at(-1).end = i + 1;
        continue;
      }
      if (b.h < group.box.h * .5 || b.w < group.box.h * .2) return whole;
      if (/\p{Script=Han}/u.test(letter) && (source.length < 2 || b.w < group.box.h * .32)) return whole;
      if (/[a-z]/i.test(letter) && /[a-z]/i.test(letters[i - 1] || '')) spans.at(-1).end++;
      else spans.push({ start: i, end: i + 1 });
    }
    const glyphs = [];
    for (const { start, end } of spans) {
      const text = letters.slice(start, end).join('');
      if (!NS.isWordText(text)) return whole;
      const span = parts.slice(start, end), source = span.flatMap(p => p.source);
      const candidates = result.candidates.filter(word => [...word].length === letters.length)
        .map(word => [...word].slice(start, end).join('')).filter(v => v !== text && NS.isWordText(v));
      glyphs.push({ text, candidates, source, samples: group.samples && span.flatMap(p => p.samples), box: inkBox(source) });
    }
    return glyphs;
  }
  // 两列均接近整字高且左列只有一根窄竖。与「氵」的多个短笔区分，不根据编号顺序猜下一位。
  function leadingOnePair({ source, samples, box }) {
    const count = samples?.length ?? source.length;
    if (count < 2 || count > 3) return false;
    // 笔锋可能轻微接触。右侧可含补写的底横，左侧必须是一次独立落笔。
    const parts = columns(source, samples, box.h, -.04);
    if (parts.length !== 2 || parts[0].sampleEnd !== 1) return false;
    const [left, right] = parts.map(p => p.box);
    return left.w <= box.h * .28 && left.h >= box.h * .7 && right.x > left.x + .06 * box.h &&
      right.h >= box.h * .65 && right.w <= box.h * .9;
  }
  // 若独立运算符被识别器漏掉，不把整道算式当数字串。与中文的「十」「二」按上下文区分。
  function missingOperator(group, text) {
    if (!/\d/.test(text) || /\p{Script=Han}/u.test(text) || group.source.length < 4) return false;
    const parts = columns(group.source, group.samples, group.box.h);
    const operators = text.normalize('NFKC').match(/[+=]/g) || [];
    return parts.slice(1, -1).some(({ source, box }) => {
      if (source.length !== 2 || box.w < group.box.h * .25) return false;
      const [a, b] = source.map(e => e.bounds);
      const flat = r => r.maxY - r.minY < .25 * (r.maxX - r.minX);
      const cross = (r, v) => flat(r) && v.maxX - v.minX < .25 * (v.maxY - v.minY) &&
        r.minX < v.minX && r.maxX > v.maxX && v.minY < r.minY && v.maxY > r.maxY;
      if (cross(a, b) || cross(b, a)) return operators.shift() !== '+';
      return flat(a) && flat(b) && box.h < group.box.h * .65 && operators.shift() !== '=';
    });
  }
  // 紧写时相邻笔画的外接框可能相交。只在笔顺连续且两边都像完整汉字时允许轻微重叠。
  function fullCell(part, height) {
    const { w, h } = part.box;
    return part.source.length >= 2 && w >= height * .48 && w <= height * 1.55 && h >= height * .55;
  }
  // 仅在有连续整字节奏时放宽间距。按抬笔切，既不截断长笔，也不在回头补笔处切。
  function flowCells(source, samples, h) {
    if (source.length < 3) return [];
    for (const dense of [false, true]) {
      const cells = columns(source, samples, h, -.4, dense);
      if (cells.length < 3) continue;
      const consistent = cells.every((cell, i) => {
        const { box: b } = cell;
        if (dense ? !fullCell(cell, h) : b.w < .55 * h || b.w > 1.4 * h || b.h < .65 * h) return false;
        if (!i) return true;
        const prev = cells[i - 1], a = prev.box;
        const advance = b.x - a.x + (b.w - a.w) / 2;
        if (advance < .52 * h || advance > 1.65 * h || Math.abs(b.y - a.y + (b.h - a.h) / 2) > .32 * h) return false;
        const overlap = a.x + a.w - b.x;
        if (overlap <= 0) return true;
        // 相交的单笔需有抬笔停顿或明显移笔，密写多笔还要求大部分字宽各自独立。
        const last = prev.samples?.at(-1), next = cell.samples?.[0];
        const pause = next && last ? next.start - last.start - last.raw.at(-1) : 0;
        const jump = next && last ? Math.hypot(next.raw[0] - last.raw.at(-6), next.raw[1] - last.raw.at(-5)) : 0;
        const duration = last?.raw.at(-1) || 0;
        const distinct = pause >= Math.max(25, Math.min(80, duration * .35)) || jump >= .45 * h;
        if (cell.source.length === 1 || prev.source.length === 1) {
          if (!distinct || (overlap > .12 * h && (pause < 15 || jump < .55 * h))) return false;
        }
        return overlap <= (distinct ? .45 : .35) * Math.min(a.w, b.w);
      });
      if (consistent) return cells;
    }
    return [];
  }
  // 保留末字供续写；负间距只允许两侧都有完整字框、没有跨界长笔的切口。
  function windowCut(source, samples, language) {
    if (source.length < 7) return;
    const box = inkBox(source), h = box.h;
    if (language === 'en') return source.length >= 28 && prefix(source, samples, language);
    if (source.length < 36 && box.w < 4.6 * h) return;
    for (const gap of [.045, -.24, null]) {
      const parts = gap === null ? flowCells(source, samples, h) : columns(source, samples, h, gap, gap < 0);
      if (parts.length < 2 || (source.length < 40 && parts.length < 7)) continue;
      let best, score = -Infinity;
      for (let i = 0; i < Math.min(6, parts.length - 1); i++) {
        const a = parts[i], b = parts[i + 1];
        const space = (b.box.x - a.box.x - a.box.w) / h;
        if (space > 2.4 || (i < 2 && source.length < 52)) continue;
        if (a.box.w < h * .5 || a.box.h < h * .55 || b.box.h < h * .45) continue;
        if (gap !== null && space < .045 && (!fullCell(a, h) || !fullCell(b, h))) continue;
        const last = samples?.[a.sampleEnd - 1], next = samples?.[a.sampleEnd];
        const pause = next && last ? next.start - last.start - last.raw.at(-1) : 0;
        const tail = parts.length - i - 1;
        const value = Math.min(1, space) + Math.min(.6, Math.max(0, pause) / 500) - .32 * Math.abs(tail - 1);
        if (value > score) { best = a; score = value; }
      }
      if (best) return best;
    }
    return source.length >= 48 && prefix(source, samples, language);
  }
  function prefix(source, samples, language) {
    if (source.length < 12) return;
    const box = inkBox(source);
    if (box.w < box.h * 1.55) return;
    const dense = source.length >= 28 && language !== 'en';
    const parts = columns(source, samples, box.h, dense ? -.16 : .045);
    for (let i = parts.length - 2; i >= 0; i--) {
      const a = parts[i], b = parts[i + 1], gap = b.box.x - a.box.x - a.box.w;
      if (gap > box.h * 2.4 || b.box.h < box.h * .45) continue;
      // 保留短语上下文，避免刚写完一个字就送识别。末字始终留下等待补笔。
      if (a.end < 12 && parts.length < 4 && source.length < 48) continue;
      if (gap < .045 * box.h && (!fullCell(a, box.h) || !fullCell(b, box.h))) continue;
      if (source.length < 48 && (a.end < 6 || b.source.length < 2 || b.box.w < box.h * .36)) continue;
      if (language === 'en' ? gap < .4 * box.h : a.box.w < box.h * .48 || a.box.h < box.h * .55) continue;
      if (a.box.w < .7 * box.h && gap < .12 * box.h && source.length < 48) continue;
      return a;
    }
  }
  // 长句套索没有停笔计时。一次规划所有切口，任一处无法安全分段就保留整行。
  function longGroups(source, box, language, flow) {
    const cells = flow.length ? flow : columns(source, undefined, box.h, language === 'en' ? .045 : -.24, language !== 'en');
    const groups = [];
    let offset = 0, start = 0;
    while (offset < source.length) {
      let end = source.length;
      // 单笔字可能先超过 32 字或 30 倍行高的限制；同样只在已确认的整字间切开。
      if (end - offset > MAX_STROKES || (flow.length && cells.length - start > 24)) {
        const cut = cells.findLastIndex((a, i) => {
          if (a.end <= offset || a.end > offset + MAX_STROKES || !cells[i + 1]) return false;
          if (flow.length) return i - start < 24;
          const b = cells[i + 1];
          const gap = b.box.x - a.box.x - a.box.w;
          return gap >= box.h * .4 || (language !== 'en' && fullCell(a, box.h) && fullCell(b, box.h));
        });
        if (cut < 0) return [];
        end = cells[cut].end;
        start = cut + 1;
      }
      const part = source.slice(offset, end);
      const words = wordGroups(part, undefined, inkBox(part), language, true, MAX_STROKES);
      if (!words.length) return [];
      for (const g of words) groups.push({ ...g, offset: g.offset + offset });
      offset = end;
    }
    return groups;
  }
  // 只在整行足够宽、两边都有完整抬笔时放宽字距。四笔的「人人」也需复核，
  // 但不能把一个字的左右偏旁当作两字。后补笔或同一长笔跨过分界时 columns 不切。
  function compactCells(group, extended = false) {
    const { source, samples, box } = group;
    if (group.retry || source.length < (extended ? 3 : 4) || box.w < box.h * 1.45) return [];
    for (const gap of [.045, -.24]) {
      const cells = columns(source, samples, box.h, gap, true);
      if (cells.length < 2 || !cells.every(c => fullCell(c, box.h))) continue;
      if (source.length < 6 && cells.some(c => c.box.w < box.h * .6 || c.box.h < box.h * .7)) continue;
      return cells;
    }
    return extended ? flowCells(source, samples, box.h) : [];
  }
  // 整组失败时先尝试短语，再缩到单字。单笔连写只有在多个方形字框明确分离时才逐字复核。
  function retryGroups(group, cells, extended) {
    if (group.retry) return [];
    const { samples, offset } = group;
    if (cells.length < 2) return [];
    if (!extended || cells.length <= 4 || group.phrase) {
      return cells.map((c, i) => ({ ...c, offset: offset + c.offset, retry: true,
        left: i ? cells[i - 1].box.x + cells[i - 1].box.w : group.left,
        right: cells[i + 1]?.box.x ?? group.right }));
    }
    const phrases = [];
    for (let i = 0; i < cells.length; i += 4) {
      const span = cells.slice(i, i + 4);
      const strokes = span.flatMap(c => c.source);
      phrases.push({ source: strokes, samples: samples && span.flatMap(c => c.samples),
        box: inkBox(strokes), offset: offset + span[0].offset, phrase: true, retry: span.length === 1,
        left: i ? cells[i - 1].box.x + cells[i - 1].box.w : group.left, right: cells[i + 4]?.box.x,
        cells: span.map(c => ({ ...c, offset: c.offset - span[0].offset })) });
    }
    return phrases;
  }
  async function readInk(ctx, group, language, valid, line, png, digitPair) {
    const { source, samples, box } = group;
    const timed = samples !== undefined;
    const strokes = timed ? timedStrokes(samples) :
      await ctx.ink.recognitionStrokes(source.map(e => e.payload), MAX_POINTS);
    if (strokes?.length !== (timed ? samples.length : source.length) || !valid()) return;
    const input = { strokes, timed, language };
    if (ctx.inkContext) Object.assign(input, line.context(box, group.previous));
    if (ctx.chineseInk && language === 'auto') {
      const numericRow = /\d$/.test(input.preContext || '') && strokes.length <= 2 && box.w < 1.5 * box.h;
      if (!group.groups && (digitPair || (strokes.length === 1 && box.w < .35 * box.h) || numericRow)) input.preferDigits = true;
      else if (likelyHan(strokes.length, box) || stackedBars(source, box)) input.preferHan = true;
    }
    if (group.groups) {
      if (language === 'auto' && group.groups.some(g => likelyHan(g.source.length, g.box))) input.preferHan = true;
      return ctx.recognizeInk({ ...input, line: true });
    }
    const result = await ctx.recognizeInk({ ...input, png, ...(group.hint ? { hint: group.hint } : {}) });
    if (!valid()) return;
    if (!result?.rankings) return result;
    const resolved = line.resolve(result.rankings, input.preContext, group.hint,
      text => characters(group, { text, candidates: [] }), box, digitPair);
    if (resolved.accepted && resolved.text === result.rankings.vision) resolved.confirmedByVision = true;
    return resolved;
  }

  // 连写字串本来就整段识别。若有明显词距，再用整行轨迹为各段提供候选依据。
  async function lineHints(ctx, row, groups, language, valid, line) {
    try {
      const result = await readInk(ctx, { ...row, groups }, language, valid, line);
      if (!valid() || !result?.text) return;
      let hints = result.text.split(/ +/);
      if (hints.length === 1 && HAN.test(result.text)) {
        const letters = [...result.text];
        hints = [];
        for (const g of groups) {
          const cells = g.text || fullCell(g, row.box.h) ? [g] : compactCells(g, true);
          if (!cells.length || letters.length < cells.length) return;
          hints.push(letters.splice(0, cells.length).join(''));
        }
        if (letters.length) return;
      }
      if (hints.length !== groups.length || hints.some((t, i) => !NS.isWordText(t) ||
          !coversInk(t, groups[i].source, groups[i].box) || missingOperator(groups[i], t))) return;
      return hints;
    } catch (error) {
      global.MemoKeepDiagnostics?.record('ink.trajectory', error);
    }
  }

  async function readWord(ctx, group, png, language, valid, line) {
    const { source, samples } = group;
    const digitPair = leadingOnePair(group);
    let result;
    const chinese = ctx.chineseInk === true && (language === 'zh' || language === 'auto');
    if (ctx.recognizeInk && samples !== null && (language === 'en' || language === 'auto' || chinese)) {
      try {
        result = await readInk(ctx, group, language, valid, line, png, digitPair);
      } catch (error) {
        global.MemoKeepDiagnostics?.record('ink.trajectory', error);
      }
      if (!valid()) return;
    }
    const accepted = result?.accepted;
    if (result == null) {
      try { result = await ctx.recognizeHandwriting({ png, language }); }
      catch (error) {
        global.MemoKeepDiagnostics?.record('ink.vision', error);
        if (ctx.inkContext) return;
        throw error;
      }
    }
    const text = result?.text;
    if (result?.multipleWords || (typeof text === 'string' && /\s/.test(text.trim()))) {
      global.MemoKeepDiagnostics?.record('ink.multiword');
      return;
    }
    // 宿主明确判定后不重复识图。只有支持中文轨迹的宿主能直接返回可信汉字。
    if (!NS.isWordText(text)) return;
    const hasHan = /\p{Script=Han}/u.test(text);
    if (digitPair && [...text].length === 1 && !NS.isSymbolText(text)) return;
    if (group.box.w < .35 * group.box.h && !NS.isSymbolText(text) && !/^1{1,2}$/.test(text)) return;
    if ((language === 'en' && hasHan) || (language === 'zh' && /[a-z]/i.test(text))) return;
    const extended = !HAN.test(text) && !ENGLISH.test(text);
    if (extended && source.length === 1 && !/^\d+$/.test(text) && !NS.isSymbolText(text) &&
        !(hasHan && accepted === true && result.confirmedByVision)) return;
    if (accepted !== undefined) {
      if (accepted !== true || (hasHan && !chinese)) return;
    } else if (!Number.isFinite(result?.confidence) || result.confidence < (extended ? .9 : .72) || result.confidence > 1) return;
    const candidates = Array.isArray(result.candidates) ? result.candidates.slice(0, 6)
      .filter(v => v !== text && NS.isWordText(v) && !(language === 'zh' && /[a-z]/i.test(v)) &&
        !(language === 'en' && /\p{Script=Han}/u.test(v))) : [];
    return { text, candidates };
  }
  // 仅在原字上起笔，横穿字框中部并至少往返两次，才视作涂抹。
  function scratch(raw, { bounds: b }) {
    if (!raw || raw.length < 30 || raw.at(-1) > 1100) return false;
    const w = b.maxX - b.minX, h = b.maxY - b.minY;
    let side = 0, turns = 0, min = Infinity, max = -Infinity;
    for (let i = 0; i < raw.length; i += 6) {
      const x = (raw[i] - b.minX) / w, y = (raw[i + 1] - b.minY) / h;
      if (x < -.28 || x > 1.28 || y < -.18 || y > 1.18) return false;
      min = Math.min(min, y); max = Math.max(max, y);
      const next = x < .22 ? -1 : x > .78 ? 1 : 0;
      if (next && side && next !== side) turns++;
      if (next) side = next;
    }
    return turns >= 4 && min < .55 && max > .45 && max - min > .16;
  }
  // 明显的长箭头、大型闭合图形和多次折返的涂鸦不交给文字模型猜测。
  function drawing(samples, box, extended) {
    if (samples?.length !== 1) return false;
    const raw = samples[0].raw;
    if (raw.length < 30) return false;
    const w = box.w, h = box.h;
    let length = 0;
    for (let i = 6; i < raw.length; i += 6) length += Math.hypot(raw[i] - raw[i - 6], raw[i + 1] - raw[i - 5]);
    if (length > Math.hypot(w, h) * 8) return true;
    if (w > 3 * h && w > 60 && length > w * 1.25 && length < w * 2.6 &&
        Math.abs(raw[0] - raw.at(-6)) > w * .6) {
      // 箭头的折返集中在端部。一笔连写在行中不同位置反复上下运笔，保留整笔送轨迹复核。
      let side = 0, turns = 0, lastX = -Infinity;
      for (let i = 0; extended && i < raw.length; i += 6) {
        const x = (raw[i] - box.x) / w, y = (raw[i + 1] - box.y) / h;
        if (x < .12 || x > .88) continue;
        const next = y < .32 ? -1 : y > .68 ? 1 : 0;
        if (!next || side === next || x - lastX < .08) continue;
        if (side) turns++;
        side = next;
        lastX = x;
      }
      return turns < 3;
    }
    return Math.min(w, h) > 54 && Math.hypot(raw[0] - raw.at(-6), raw[1] - raw.at(-5)) < .1 * Math.max(w, h)
      && !!NS.recognizeAutoShape?.(raw);
  }
  // 原生请求可能迟迟不返回。让作废的任务立即交还队列，迟到的结果仍须通过版本校验。
  function recognitionTask() {
    let wake;
    const stop = new Promise(resolve => { wake = resolve; });
    return { stop, cancelled: false, cancel() { this.cancelled = true; wake(); } };
  }
  async function recognize(ctx, source, settings, valid, task, samples, rewrite, overlap) {
    if (!source.length || source.length > 4 * MAX_STROKES) return;
    const box = inkBox(source), { w, h } = box;
    const flow = samples === undefined && ctx.inkContext && settings.language !== 'en' && source.length > 24
      ? flowCells(source, undefined, h) : [];
    const long = source.length > MAX_STROKES || flow.length > 32 || (flow.length && w > 30 * h);
    if (long && (!ctx.inkContext || samples !== undefined)) return;
    if (source.reduce((n, e) => n + e.payload.length, 0) > (long ? 4 : 1) * 128 * 1024) return;
    const entries = source.map(e => entryFor(ctx, e));
    if (entries.some((r, i) => !r?.path || r.element.version !== source[i].version ||
        r.tool === NS.TOOL.HIGHLIGHTER || r.color !== entries[0].color)) return;
    const language = settings.language;
    if (!(w > 0 && h > 0 && w / h <= (long ? 120 : 30))) return;
    if (drawing(samples, box, ctx.inkContext && ctx.chineseInk && language !== 'en')) return;
    const rows = separated(source, 'minY', 'maxY', h * .24);
    const bars = rows && stackedBars(source, box);
    const dotted = rows && !bars && dottedMark(source, box);
    if (rows && !bars && !dotted) return;
    const autoHan = language === 'auto' && ctx.chineseInk === true && (bars || likelyHan(samples?.length ?? source.length, box));
    // 按中文间距分组，避免把左右偏旁拆成两个字。识别时仍保留用户选择的自动语言。
    const script = autoHan ? 'zh' : language;
    const groups = long ? longGroups(source, box, script, flow) : wordGroups(source, samples, box, script, ctx.chineseInk === true,
      ctx.inkContext ? MAX_STROKES : MAX_WORDS);
    if (!groups.length || (long && (separated(source, 'minX', 'maxX', h * 2.4) ||
        groups.some(g => g.source.reduce((n, e) => n + e.payload.length, 0) > 128 * 1024)))) return;
    // 与识别并行准备选中的字库，避免打开画布时解码大字体与第一笔争用渲染线程。
    NS.loadWordFont?.({ handwriting: { font: settings.font }, text: '中A' });
    // 中文首次加载有额外预算；长行按长度和分组数增加时间，整个批次仍有截止时间。
    const extra = ctx.inkContext ? Math.min(16000, 500 * Math.max(0, Math.ceil(w / h) - 4, groups.length - 1)) : 0;
    const timeoutMs = (autoHan ? TIMEOUT * 2 : TIMEOUT) + extra;
    const deadline = Date.now() + timeoutMs;
    const unchanged = () => valid() && source.every(e => entryFor(ctx, e)?.element.version === e.version);
    const current = () => Date.now() < deadline && unchanged();
    async function waitForPen() {
      while (ctx.inkBusy && current()) await new Promise(resolve => setTimeout(resolve, BUSY_RETRY));
    }
    let timeout;
    const stop = Promise.race([task.stop, new Promise(resolve => {
      timeout = setTimeout(() => {
        if (valid()) global.MemoKeepDiagnostics?.record('ink.timeout');
        resolve();
      }, timeoutMs);
    })]);
    try {
      const removed = [], added = [], observations = [], line = NS.writingLine(ctx, settings);
      // 上一窗口末字只参与复核，不能重复提交。字数、原文或空间关系不符就放弃该线索。
      const join = overlap && groups.length === 1 && samples && overlap.samples &&
        overlap.source.length + source.length <= MAX_STROKES &&
        Math.abs(overlap.box.y - box.y) < h * .45 && Math.abs(box.x - overlap.box.x - overlap.box.w) < h &&
        line.context(box, overlap.text).preContext.endsWith(overlap.text);
      if (join) groups[0].previous = overlap.text;
      if (!long && groups.length <= MAX_WORDS && (join || groups.length > 1) && ctx.inkContext && samples !== null && !rewrite) {
        const combined = join ? overlap.source.concat(source) : source;
        const row = join ? { source: combined, samples: overlap.samples.concat(samples), box: inkBox(combined) } : { source, samples, box };
        let timer;
        try {
          const hints = await Promise.race([stop, lineHints(ctx, row, join ? [overlap, ...groups] : groups, language, current, line),
            new Promise(resolve => { timer = setTimeout(resolve, 800); })]);
          if (hints && (!join || hints[0] === overlap.text)) groups.forEach((g, i) => { g.hint = hints[i + (join ? 1 : 0)]; });
        } finally { clearTimeout(timer); }
      }
      const pending = groups.slice();
      let retries = 0, lastGlyph;
      const partial = ctx.inkContext && !rewrite;
      while (pending.length) {
        const group = pending.shift();
        // 已分段的长行与套索可以保留进度，但不要在下一笔期间同步读像素、编码 PNG。
        if (ctx.inkBusy) await waitForPen();
        if (!current()) break;
        const { source: part, box: b, offset } = group;
        // 汉字优先逐字读压力，避免邻字墨量影响本字；套索和英文整词沿用墨量判断。
        const dynamic = settings.dynamicBold !== false;
        const { png, bold } = raster(entries.slice(offset, offset + part.length), b, dynamic && (!group.samples || language === 'en'));
        // 单个慢请求不能抢占后续窗口的全部时间，超时后旧请求也不能再派发识图。
        let active = true, timer, result;
        const live = () => active && current();
        try {
          const tasks = [stop, readWord(ctx, group, png, language, live, line)];
          if (ctx.inkContext && (pending.length || group.phrase || group.retry || extra >= 1500)) {
            const slice = group.retry ? 1200 : group.phrase ? 2000 : autoHan ? TIMEOUT * 2 : TIMEOUT;
            tasks.push(new Promise(resolve => { timer = setTimeout(resolve, slice); }));
          }
          result = await Promise.race(tasks);
        } finally { active = false; clearTimeout(timer); }
        if (!current()) break;
        const text = result?.text;
        if (text && missingOperator(group, text)) continue;
        if (dotted && !/^[!?;:！？；：]$/.test(text)) continue;
        // 不能只按整词宽高比放行。「人人」被读成「人」时，两个字的总宽度也可能不足 1.9 倍字高。
        const checkCells = !bars && language !== 'en' && (!text || /\p{Script=Han}/u.test(text));
        const cells = checkCells ? group.cells || compactCells(group, ctx.inkContext) : [];
        const missing = text && cells.length > [...text].length && b.w >= b.h * cells.length * .72;
        const matchesBars = text === bars || (bars && bars !== '三' && /^[=＝]$/.test(text));
        if (missing || !text || (bars ? !matchesBars : !coversInk(text, part, b))) {
          if (checkCells && !rewrite) {
            const next = retryGroups(group, cells, ctx.inkContext);
            if (retries + next.length <= (ctx.inkContext ? source.length * 2 : MAX_WORDS)) {
              retries += next.length;
              pending.unshift(...next);
            }
          }
          continue;
        }
        if (group.retry && !/^[\p{Script=Han}0-9]$/u.test(text)) continue;
        if (groups.length > 1 && ctx.chineseInk !== true && /\p{Script=Han}/u.test(text)) continue;
        const made = [];
        for (const glyph of characters(group, result)) {
          if (settings.preserveSymbols !== false && NS.isSymbolText(glyph.text)) continue;
          const placement = rewrite ? { box: glyph.box } : line.place(glyph.box, glyph.text);
          if (!placement) continue;
          const { box, gap } = placement;
          // 局部失败时邻字仍是原笔，给可能拒识的左右字留出原来的位置。
          if (ctx.inkContext && (group.retry || group.phrase)) {
            const edge = Math.min(box.x + box.w, (group.right ?? Infinity) - .03 * box.h);
            box.x = Math.max(box.x, (group.left ?? -Infinity) + .03 * box.h);
            box.w = edge - box.x;
            if (box.w < glyph.box.w * .4) continue;
          }
          const { style, lean } = NS.penTraits(glyph.box, glyph.samples, glyph.source, line.tilt, bold, dynamic, placement.previousSlant);
          if ((settings.uniform || settings.fixedSize) && /\p{Script=Han}/u.test(glyph.text)) style.lockHeight = true;
          const entry = NS.makeWordEntry(glyph.source, box, {
            text: glyph.text, candidates: glyph.candidates, style, bold: dynamic && (bold || style.outline >= 1.4),
            color: entries[0].color, font: settings.font, size: placement.size || box.h, spacing: Number(settings.letterSpacing) || 0,
          });
          if (!entry) return;
          line.append(entry);
          lastGlyph = glyph;
          // 单笔草字按整词保存，只有字数与整字边界吻合时才借末字做下一窗口的提示。
          if (glyph.source === part && cells.length > 1 && HAN.test(glyph.text) && cells.length === [...glyph.text].length) {
            lastGlyph = { ...cells.at(-1), text: [...glyph.text].at(-1) };
          }
          made.push(entry.element);
          removed.push(...glyph.source);
          if (!NS.isSymbolText(glyph.text)) observations.push({ height: glyph.box.h, tilt: lean, gap });
        }
        added.push(...made);
      }
      // 每个词独立保留原迹，只替换通过校验的词，整批共用一次写入和撤销。
      // 套索识别也只在本轮截止时间内等待抬笔，不能无限阻塞保存或离开画布。
      if (added.length && samples === undefined && ctx.inkBusy) await waitForPen();
      if (added.length) return { removed, added, current: partial ? unchanged : current, observations,
        overlap: lastGlyph?.source.at(-1) === source.at(-1) && /^\p{Script=Han}$/u.test(lastGlyph.text) ? lastGlyph : undefined };
    } finally { clearTimeout(timeout); }
  }

  // 已转换的单字只在字框内部接纳小范围补笔。还原原笔中心线再识别，不伪造历史笔画时间。
  function isAddition(entry, box) {
    const b = entry.element.bounds, h = entry.note.h;
    return entry.note.handwriting.strokes.length > 0 && /^\p{Script=Han}$/u.test(entry.note.text) && box.x >= b.minX - .06 * h &&
      box.x + box.w <= b.maxX + .06 * h && box.y >= b.minY - .06 * h && box.y + box.h <= b.maxY + .06 * h &&
      box.y + box.h / 2 < b.maxY - .1 * h && Math.max(box.w, box.h) <= .85 * h &&
      Math.min(box.w, box.h) < .32 * h;
  }
  async function addToWord(ctx, entry, batch, settings, valid) {
    const { note, element } = entry, ink = note.handwriting;
    if (ink.strokes.length + batch.length > MAX_STROKES || !ctx.ink?.render) return;
    const saved = ink.strokes.map(s => ({ bounds: s.bounds, z: s.z, payload: NS.noteInkBytes(s.b) }));
    const source = saved.concat(batch), box = inkBox(source);
    if (source.reduce((n, e) => n + e.payload.length, 0) > 128 * 1024 ||
        Math.abs(box.x - element.bounds.minX) > .45 * note.h || box.h > 1.6 * note.h) return;
    const rendered = await ctx.ink.render(source.map(e => e.payload));
    if (!valid() || rendered.length !== source.length || rendered.some(r => !r || r.color !== rendered[0].color ||
        r.tool === NS.TOOL.HIGHLIGHTER)) return;
    const { png } = raster(rendered.map(r => ({ path: NS.polygonPath(r.polygon) })), box, false);
    const result = await readWord(ctx, { source, box }, png, settings.language, valid, NS.writingLine(ctx, settings));
    if (!valid() || !/^\p{Script=Han}$/u.test(result?.text || '') || result.text === note.text) return;
    const candidates = [note.text, ...result.candidates.filter(t => t !== note.text)].slice(0, 5);
    const strokes = ink.strokes.concat(batch.map(e => ({ b: NS.noteInkBase64(e.payload), z: e.z, bounds: e.bounds })));
    const next = { ...note, text: result.text, handwriting: { ...ink, strokes, candidates } };
    delete next.handwriting.layout;
    return { ...element, payload: new TextEncoder().encode(JSON.stringify(next)) };
  }

  // 在未提交的窗口内回头补笔。只替换命中字所在任务，前后两段保留原始时间和顺序。
  function patchWindow(job, incoming, added, raw, start) {
    if (job.target || job.language === 'en') return;
    const box = job.box ??= inkBox(job.source), h = box.h, x = incoming.x + incoming.w / 2;
    if (x < box.x || x > box.x + box.w - h * .1 || incoming.y < box.y - h * .22 ||
        incoming.y + incoming.h > box.y + h * 1.22 || incoming.w > 1.1 * h) return;
    const cells = compactCells({ ...job, box }, true);
    if (!cells.length && fullCell({ source:job.source, box }, h)) cells.push({ ...job, box });
    const hits = cells.filter(c => x >= c.box.x && x <= c.box.x + c.box.w &&
      incoming.x >= c.box.x - h * .12 && incoming.x + incoming.w <= c.box.x + c.box.w + h * .12);
    if (hits.length !== 1 || hits[0].source.length + added.length > MAX_STROKES) return;
    const index = cells.indexOf(hits[0]), pieces = [];
    for (const span of [cells.slice(0, index), hits, cells.slice(index + 1)]) {
      if (!span.length) continue;
      const source = span.flatMap(c => c.source);
      let samples = job.samples && span.flatMap(c => c.samples);
      if (span === hits) {
        source.push(...added);
        if (samples && raw?.length && !(raw.length % 6) && Number.isFinite(start) &&
            samples.reduce((sum, s) => sum + s.raw.length, raw.length) <= MAX_POINTS * 6) {
          samples.push({ raw, start, count: added.length });
        } else samples = null;
      }
      pieces.push({ source, samples, language: job.language });
    }
    return pieces;
  }

  NS.handwritingQueue = function (ctx, settings, commit) {
    let waiting = [], timer, running, flight, dueAt = 0, disposed = false, overflow = false;
    let samples = [], points = 0, target, lastLift, overlap;
    const ready = [], intervals = [];
    function pause(start, unfinished) {
      const gap = start - lastLift;
      if (gap >= 0 && gap <= 800) {
        intervals.push(gap);
        if (intervals.length > 12) intervals.shift();
      }
      const typical = intervals.slice().sort((a, b) => a - b)[Math.floor(intervals.length / 2)];
      const delay = intervals.length < 4 ? PAUSE : Math.min(800, Math.max(250, 220 + typical * 1.45));
      return gap >= 300 || unfinished ? Math.max(SLOW_PAUSE, delay) : delay;
    }
    function seal(cut) {
      if (ready.length >= (ctx.inkContext ? 40 : 16)) return; // 识别远落后于输入时保留原笔，不无限积压采样。
      ready.push({ source: waiting.slice(0, cut.end), samples: samples && samples.slice(0, cut.sampleEnd),
        language: settings.language, target });
      waiting = waiting.slice(cut.end);
      samples = samples && samples.slice(cut.sampleEnd);
      points = samples?.reduce((n, s) => n + s.raw.length / 6, 0) || 0;
      target = undefined;
    }
    const manual = new Set();
    const enabled = () => !disposed && !ctx.disposed && !ctx.readOnly && settings.auto;
    function interrupt() {
      // 只中断仍可能追加笔画的尾词。已经独立的前缀只有被补笔、擦除或取消时才作废。
      if (flight && (!flight.job || ready[0] !== flight.job)) flight.cancel();
    }
    function schedule() {
      clearTimeout(timer);
      // 只有新笔改变截止时间。写入和上一轮识别占用的时间都算在停笔间隔内。
      if (!running) timer = setTimeout(run, ready.length ? 0 : Math.max(0, dueAt - performance.now()));
    }
    function clear() {
      clearTimeout(timer);
      ready.length = 0;
      interrupt();
      overlap = undefined;
      resetTail();
    }
    function resetTail() {
      target = undefined;
      waiting = [];
      samples = [];
      points = 0;
      overflow = false;
    }
    // 识别不占用写入队列。识别期间又落笔时，等下一次停笔后连同新笔画一起处理。
    async function run(flushing = false) {
      if (running) return running;
      if (!enabled()) return clear();
      const job = ready[0];
      if (!job && overflow) return clear();
      if (!job && !waiting.length) return;
      if (ctx.inkBusy) {
        if (flushing) return clear();
        timer = setTimeout(run, BUSY_RETRY);
        return;
      }
      const batch = job?.source || waiting, language = job?.language || settings.language;
      const rewrite = job ? job.target : target;
      // 已分离的前缀可以在写下一字时完成计算，提交仍须等空闲并校验原始版本。
      const task = flight = recognitionTask();
      task.job = job;
      let committed = false;
      const sameBatch = () => !task.cancelled && enabled() && (job ? ready[0] === job : !overflow && waiting === batch && !ctx.inkBusy) &&
        settings.language === language;
      const valid = () => sameBatch() && !ctx.inkBusy;
      running = (async () => {
        try {
          if (!valid()) return;
          if (rewrite && batch.length === 1 && scratch((job ? job.samples : samples)?.[0]?.raw, rewrite.element)) {
            committed = await commit([...batch, rewrite.element], [], valid, rewrite.element);
            return;
          }
          if (rewrite) {
            const b = rewrite.element.bounds, box = inkBox(batch), h = rewrite.note.h;
            if (ctx.inkContext && settings.language !== 'en' && isAddition(rewrite, box)) {
              const old = rewrite.element;
              let active = true, timer;
              const live = () => active && valid() && entryFor(ctx, old)?.element.version === old.version;
              try {
                const added = await Promise.race([task.stop, addToWord(ctx, rewrite, batch, settings, live),
                  new Promise(resolve => { timer = setTimeout(resolve, TIMEOUT); })]);
                if (added && live()) committed = await commit([...batch, old], [added], live, old);
              } finally { active = false; clearTimeout(timer); }
              return;
            }
            // 越过字框的标注、下划线和小点仍然作为画布笔迹保存。
            if (box.h < .28 * h || box.x < b.minX - .35 * h || box.y < b.minY - .35 * h ||
                box.x + box.w > b.maxX + .35 * h || box.y + box.h > b.maxY + .35 * h) return;
          }
          const result = job?.result || await recognize(ctx, batch, settings, sameBatch, task, job ? job.samples : samples, rewrite, overlap);
          if (!result?.current()) return;
          if (job) job.result = result;
          const canCommit = () => valid() && result.current();
          if (!canCommit()) return;
          if (rewrite) {
            if (result.removed.length !== batch.length || result.added.length !== 1) return;
            const replacement = NS.readNote(result.added[0]);
            if ([...rewrite.note.text].length === 1 && [...replacement.text].length !== 1) return;
            const old = rewrite.element;
            const note = { ...replacement, w: rewrite.note.w, h: rewrite.note.h, size: rewrite.note.size };
            const added = { ...result.added[0], z: old.z, bounds: old.bounds, payload: new TextEncoder().encode(JSON.stringify(note)) };
            committed = await commit([...batch, old], [added], canCommit, old);
            if (committed) NS.rememberChoice(ctx, rewrite, note.text);
          } else {
            committed = await commit(result.removed, result.added, canCommit);
            if (committed) {
              NS.learnWriting(ctx, result.observations);
              overlap = job && ctx.inkContext ? result.overlap : undefined;
            }
          }
        } catch {
          if (valid()) ctx.toast('暂时无法识别，已保留原迹');
        } finally {
          // 写入回执可能晚于下一次落笔，已经提交的原笔不能再拼进下一词。
          const complete = committed || !enabled() || settings.language !== language;
          if (job && ready[0] === job && (complete || !ctx.inkBusy || flushing)) ready.shift();
          if (!job && waiting === batch && (complete || (!task.cancelled && (flushing || valid())))) resetTail();
          if (!ready.length && !waiting.length) overlap = undefined;
        }
      })();
      try { await running; }
      finally {
        flight = running = null;
        if (!flushing && (waiting.length || ready.length) && !disposed) schedule();
      }
    }
    function cancelPending() {
      clear();
      for (const job of manual) job.cancel();
      manual.clear();
    }
    return {
      interrupt,
      add(step, raw, start, liftedAt = performance.now(), word) {
        if (!enabled() || !step.added.length) return;
        interrupt();
        // 换行或离开已超限的笔团时，下一组独立识别。
        const previous = waiting.length && inkBox(waiting), incoming = inkBox(step.added);
        const newLine = previous && waiting.length >= 4 && previous.w >= previous.h &&
          incoming.y > previous.y + previous.h * 1.08 && incoming.x < previous.x + previous.w * .65;
        const fresh = overflow && previous && incoming.x > previous.x + previous.w + previous.h * .08;
        if (waiting.length && (target?.element.elementId !== word?.element.elementId || newLine || fresh)) {
          if (!overflow) seal({ end: waiting.length, sampleEnd: samples?.length });
          resetTail();
        }
        target = word;
        if (ctx.inkContext && !word && !overflow && ready.length < 38) {
          // 替换任务对象使在途旧结果失效；不能让旧回包覆盖补过的字。
          for (let i = ready.length - 1; i >= 0; i--) {
            const pieces = patchWindow(ready[i], incoming, step.added, raw, start);
            if (!pieces) continue;
            ready.splice(i, 1, ...pieces);
            interrupt();
            schedule();
            return;
          }
          if (waiting.length && previous && incoming.x + incoming.w / 2 < previous.x + previous.w - .95 * previous.h) {
            const pieces = patchWindow({ source: waiting, samples, language: settings.language }, incoming, step.added, raw, start);
            if (pieces?.length > 1) {
              ready.push(...pieces);
              resetTail();
              schedule();
              return;
            }
          }
        }
        // 旧宿主没有局部复核能力，重叠时保留原笔。
        if (!ctx.inkContext) for (const job of ready.slice()) {
          const box = inkBox(job.source);
          if (step.added.some(({ bounds: b }) => (b.minX + b.maxX) / 2 < box.x + box.w - .16 * box.h &&
              b.maxX > box.x && b.minY < box.y + box.h && b.maxY > box.y)) ready.splice(ready.indexOf(job), 1);
        }
        if (flight?.job && flight.job !== ready[0]) interrupt();
        if (waiting.length + step.added.length > MAX_STROKES) overflow = true;
        if (!overflow) waiting = waiting.concat(step.added);
        // 单横或窄偏旁很可能还没写完，给下一笔留出与慢写相同的时间。
        const partial = settings.language !== 'en' && waiting.length <= 3 && !overflow && inkBox(waiting);
        const unfinished = partial && (partial.w < partial.h * .6 || partial.h < partial.w * .3);
        dueAt = liftedAt + pause(start, unfinished);
        lastLift = raw?.length && Number.isFinite(start) ? start + raw.at(-1) : undefined;
        // 只在等待停笔时保留引用，不把采样放进历史项。超限时整词回退，不截断轨迹。
        if (samples) {
          if (overflow || !raw?.length || raw.length % 6 || !Number.isFinite(start) ||
              points + raw.length / 6 > MAX_POINTS) samples = null;
          else {
            samples.push({ raw, start, count: step.added.length });
            points += raw.length / 6;
          }
        }
        // 支持前文的宿主保留更长的连续字串，接近原生上限前仍只沿完整抬笔切段。
        if (!target && !overflow) {
          const cut = (ctx.inkContext ? windowCut : prefix)(waiting, samples, settings.language);
          if (cut) seal(cut);
        }
        schedule();
      },
      exclude(source) {
        const overlaps = batch => batch.some(e => source.some(s => s.elementId === e.elementId));
        if (overlaps(waiting)) { interrupt(); resetTail(); }
        for (const job of ready.slice()) if (overlaps(job.source)) ready.splice(ready.indexOf(job), 1);
        if (flight?.job && flight.job !== ready[0]) interrupt();
        for (const job of manual) {
          if (overlaps(job.source)) { job.cancel(); manual.delete(job); }
        }
      },
      convert(source) {
        source = source.slice().sort(NS.byLayer);
        const job = { ...recognitionTask(), source, language: settings.language };
        manual.add(job);
        const valid = () => manual.has(job) && !ctx.disposed && !ctx.readOnly && job.language === settings.language;
        job.done = recognize(ctx, source, { ...settings }, valid, job).then(result => {
          const canCommit = () => !ctx.inkBusy && result?.current();
          if (canCommit()) return commit(result.removed, result.added, canCommit);
          if (valid()) ctx.toast('请圈选清晰的词，已保留原迹');
        }, () => { if (valid()) ctx.toast('暂时无法识别，已保留原迹'); }).finally(() => manual.delete(job));
        return job.done;
      },
      get pending() { return ready.length > 0 || waiting.length > 0 || manual.size > 0; },
      cancelPending,
      async flush() {
        clearTimeout(timer);
        if (manual.size) await Promise.all(Array.from(manual, job => job.done));
        if (running) await running;
        clearTimeout(timer);
        while (ready.length) await run(true);
        if (waiting.length || overflow) await run(true);
        // 保存末尾也可能收到新笔，不能让它等到下一次 add 才安排识别。
        if ((waiting.length || ready.length) && !disposed) schedule();
      },
      dispose() { disposed = true; cancelPending(); },
    };
  };
})(typeof window !== 'undefined' ? window : globalThis);
