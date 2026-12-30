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
  // 只在整行笔迹都没有穿过的空白处断词。按落笔顺序切，后补的点、横和跨段长笔不会被拆散。
  function wordGroups(source, samples, box, language, chineseInk) {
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
      if (boundaries.length >= MAX_WORDS) {
        if (strongOnly) return [];
        continue;
      }
      const groups = [];
      let from = 0, start = 0;
      for (const cut of [...boundaries, { end: source.length, sampleEnd: samples?.length }]) {
        const part = source.slice(from, cut.end), b = inkBox(part);
        const han = language === 'zh' || (language === 'auto' && chineseInk && likelyHan(part.length, b));
        const minAspect = han ? .35 : strongOnly ? .8 : 1.1;
        if (b.h < box.h * .32 || b.w < b.h * minAspect || b.w > b.h * 30 ||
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
    const g = canvas.getContext('2d');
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
    return { png: canvas.toDataURL('image/png').split(',')[1], bold };
  }
  // 统一行基线与纸张横线/网格吸附。恢复时使用每一笔原来的世界坐标，不受排版影响。
  function align(ctx, box, settings, previous) {
    const fixedH = Number(settings.fixedSize) > 0 ? Number(settings.fixedSize) : 0;
    let distance = Infinity, target;
    for (const { note, element } of previous ? [previous] : ctx.cache.values()) {
      if (!note?.handwriting || note.h < box.h * .5 || note.h > box.h * 2.0 || (ctx.layers && !ctx.layers.canEdit(element))) continue;
      const b = element.bounds, dx = box.x - b.maxX, dy = (box.y + box.h) - b.maxY;
      const refH = note.size || note.h;
      const sameLine = dx >= -refH * .5 && dx < refH * 4 && Math.abs(dy) < refH * .65;
      const nextLine = settings.uniform && Math.abs(box.x - b.minX) < refH * 1.5 && dy > refH * .8 && dy < refH * 2.4;
      if (!sameLine && !nextLine) continue;
      const d = sameLine ? Math.abs(dx) : Math.abs(dy);
      if (d >= distance) continue;
      distance = d;
      target = { h: refH, y: sameLine ? b.maxY : b.maxY + refH * 1.45 };
    }
    const snapRatio = (Number.isFinite(settings.snap) ? settings.snap : 80) / 100;
    if (target) {
      const h = fixedH || (settings.uniform ? target.h : box.h);
      const y = box.y + box.h + (target.y - box.y - box.h) * snapRatio;
      box.y = y - h;
      box.h = h;
      return;
    }
    const paper = ctx.paper;
    const step = paper?.spacing > 8 ? paper.spacing : 0;
    if (settings.snapPaper !== false && step && paper?.kind && paper.kind !== 'blank') {
      const baseline = Math.round((box.y + box.h) / step) * step;
      const h = fixedH || (settings.uniform ? Math.max(18, Math.min(step * .82, box.h)) : box.h);
      const y = box.y + box.h + (baseline - box.y - box.h) * snapRatio;
      box.y = y - h;
      box.h = h;
    } else if (fixedH) {
      const bottom = box.y + box.h;
      box.h = fixedH;
      box.y = bottom - fixedH;
    }
  }
  async function readWord(ctx, { source, samples, box }, png, language, valid) {
    let result;
    const chinese = ctx.chineseInk === true && (language === 'zh' || language === 'auto');
    if (ctx.recognizeInk && samples !== null && (language === 'en' || language === 'auto' || chinese)) {
      try {
        const timed = samples !== undefined;
        const strokes = timed ? timedStrokes(samples) :
          await ctx.ink.recognitionStrokes(source.map(e => e.payload), MAX_POINTS);
        if (strokes?.length === (timed ? samples.length : source.length) && valid()) {
          const input = { strokes, timed, language, png };
          if (chinese && language === 'auto' && likelyHan(strokes.length, box)) input.preferHan = true;
          result = await ctx.recognizeInk(input);
        }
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
        throw error;
      }
    }
    const text = result?.text;
    if (result?.multipleWords || (typeof text === 'string' && /\s/.test(text.trim()))) {
      global.MemoKeepDiagnostics?.record('ink.multiword');
      return;
    }
    // 宿主明确判定后不重复识图。只有支持中文轨迹的宿主能直接返回可信汉字。
    if (accepted !== undefined) {
      if (accepted !== true || typeof text !== 'string') return;
      if (language !== 'zh' && ENGLISH.test(text)) return text;
      if (chinese && HAN.test(text)) return text;
      return;
    }
    if (!Number.isFinite(result?.confidence) || result.confidence < .72 || result.confidence > 1 ||
        typeof text !== 'string' || (language === 'en' && !/^[A-Za-z]/.test(text)) ||
        (language === 'zh' && !/^\p{Script=Han}/u.test(text))) return;
    return text;
  }
  async function recognize(ctx, source, settings, valid, samples) {
    if (!source.length || source.length > MAX_STROKES ||
        source.reduce((n, e) => n + e.payload.length, 0) > 128 * 1024) return;
    const entries = source.map(e => entryFor(ctx, e));
    if (entries.some((r, i) => !r?.path || r.element.version !== source[i].version ||
        r.tool === NS.TOOL.HIGHLIGHTER || r.color !== entries[0].color)) return;
    const box = inkBox(source), { w, h } = box;
    if (!(w > 0 && h > 0 && w / h >= .35 && w / h <= 30) ||
        separated(source, 'minY', 'maxY', h * .24)) return;
    const language = settings.language;
    const autoHan = language === 'auto' && ctx.chineseInk === true && likelyHan(samples?.length ?? source.length, box);
    // 按中文间距分组，避免把左右偏旁拆成两个字。识别时仍保留用户选择的自动语言。
    const groups = wordGroups(source, samples, box, autoHan ? 'zh' : language, ctx.chineseInk === true);
    if (!groups.length) return;
    // 与识别并行准备选中的字库，避免打开画布时解码大字体与第一笔争用渲染线程。
    NS.loadWordFont?.({ handwriting: { font: settings.font }, text: '中A' });
    // 自动模式首次加载中文轨迹和系统识图可能超过 4 秒。只给疑似中文的整批留出加载时间，
    // 续写、擦除和切换语言照常使旧结果失效，英文仍沿用原来的截止时间。
    const timeoutMs = autoHan ? TIMEOUT * 2 : TIMEOUT;
    const deadline = Date.now() + timeoutMs;
    const current = () => Date.now() < deadline && valid() &&
      source.every(e => entryFor(ctx, e)?.element.version === e.version);
    let timeout;
    const stop = new Promise(resolve => {
      timeout = setTimeout(() => {
        if (valid()) global.MemoKeepDiagnostics?.record('ink.timeout');
        resolve();
      }, timeoutMs);
    });
    try {
      const removed = [], added = [];
      let previous;
      for (const group of groups) {
        if (!current()) return;
        const { source: part, box: b, offset } = group;
        const { png, bold } = raster(entries.slice(offset, offset + part.length), b, settings.dynamicBold);
        const text = await Promise.race([stop, readWord(ctx, group, png, language, current)]);
        if (!current()) return;
        if (!text || (groups.length > 1 && ctx.chineseInk !== true && !ENGLISH.test(text))) continue;
        // 轨迹和识图可能只读出行中的一个字。不能用该字覆盖整行或横线。
        if (HAN.test(text) && b.w > b.h * 1.9 * [...text].length) continue;
        align(ctx, b, settings, previous);
        const entry = NS.makeWordEntry(part, b, {
          text, bold: settings.dynamicBold === true && bold, color: entries[0].color, font: settings.font,
          size: Number(settings.fixedSize) > 0 ? Number(settings.fixedSize) : b.h,
          spacing: Number(settings.letterSpacing) || 0,
        });
        if (!entry) continue;
        previous = entry;
        removed.push(...part);
        added.push(entry.element);
      }
      // 每个词独立保留原迹，只替换通过校验的词，整批共用一次写入和撤销。
      if (added.length) return { removed, added, current };
    } finally { clearTimeout(timeout); }
  }

  NS.handwritingQueue = function (ctx, settings, commit) {
    let waiting = [], timer, running, dueAt = 0, disposed = false, overflow = false;
    let samples = [], points = 0;
    const manual = new Set();
    const enabled = () => !disposed && !ctx.disposed && !ctx.readOnly && settings.auto;
    function schedule() {
      clearTimeout(timer);
      // 只有新笔改变截止时间。写入和上一轮识别占用的时间都算在停笔间隔内。
      if (!running) timer = setTimeout(run, Math.max(0, dueAt - performance.now()));
    }
    function clear() {
      clearTimeout(timer);
      waiting = [];
      samples = [];
      points = 0;
      overflow = false;
    }
    // 识别不占用写入队列。识别期间又落笔时，等下一次停笔后连同新笔画一起处理。
    async function run(flushing = false) {
      if (running) return running;
      if (!enabled() || overflow) return clear();
      if (!waiting.length) return;
      // 退出时原笔已经保存。若正在交互，放弃本次自动识别，避免把它当成未保存的编辑。
      if (ctx.inkBusy) {
        if (flushing) return clear();
        timer = setTimeout(run, BUSY_RETRY);
        return;
      }
      const batch = waiting, language = settings.language;
      const valid = () => enabled() && !overflow && waiting === batch && !ctx.inkBusy && settings.language === language;
      running = (async () => {
        try {
          const result = await recognize(ctx, batch, settings, valid, samples);
          if (result?.current()) await commit(result.removed, result.added, result.current);
        } catch {
          if (valid()) ctx.toast('暂时无法识别，已保留原迹');
        } finally {
          running = null;
          if (waiting === batch && (flushing || !enabled() || settings.language !== language || valid())) clear();
          else if (waiting.length && !disposed) schedule();
        }
      })();
      return running;
    }
    return {
      add(step, raw, start, liftedAt = performance.now()) {
        if (!enabled() || !step.added.length) return;
        // 写得慢时给下一笔多留一点时间，避免提前拆开偏旁和补笔。
        const last = samples?.at(-1);
        const gap = last && start - last.start - last.raw.at(-1);
        dueAt = liftedAt + (gap >= 300 ? SLOW_PAUSE : PAUSE);
        if (waiting.length + step.added.length > MAX_STROKES) overflow = true;
        if (!overflow) waiting = waiting.concat(step.added);
        // 只在等待停笔时保留引用，不把采样放进历史项。超限时整词回退，不截断轨迹。
        if (ctx.recognizeInk && samples) {
          if (overflow || !raw?.length || raw.length % 6 || !Number.isFinite(start) ||
              points + raw.length / 6 > MAX_POINTS) samples = null;
          else {
            samples.push({ raw, start, count: step.added.length });
            points += raw.length / 6;
          }
        }
        schedule();
      },
      exclude(source) {
        if (waiting.some(e => source.some(s => s.elementId === e.elementId))) clear();
        for (const job of manual) {
          if (job.source.some(e => source.some(s => s.elementId === e.elementId))) manual.delete(job);
        }
      },
      convert(source) {
        source = source.slice().sort(NS.byLayer);
        const job = { source, language: settings.language };
        manual.add(job);
        const valid = () => manual.has(job) && !ctx.disposed && !ctx.readOnly && job.language === settings.language;
        job.done = recognize(ctx, source, { ...settings }, valid).then(result => {
          if (result?.current()) return commit(result.removed, result.added, result.current);
          if (valid()) ctx.toast('请圈选清晰的词，已保留原迹');
        }, () => { if (valid()) ctx.toast('暂时无法识别，已保留原迹'); }).finally(() => manual.delete(job));
        return job.done;
      },
      get pending() { return waiting.length > 0 || manual.size > 0; },
      cancelPending() { clear(); manual.clear(); },
      async flush() {
        clearTimeout(timer);
        if (manual.size) await Promise.all(Array.from(manual, job => job.done));
        if (running) await running;
        if (waiting.length || overflow) await run(true);
      },
      dispose() { disposed = true; clear(); manual.clear(); },
    };
  };
})(typeof window !== 'undefined' ? window : globalThis);
