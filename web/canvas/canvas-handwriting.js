// 停笔后把一个词的已提交轮廓送给本机识别。只保存字体标识和可还原的原笔，不保存识别图片。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const PAUSE = 900, MAX_STROKES = 64;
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
  // 仅吸附相邻的识别词。恢复时使用每一笔原来的世界坐标，不受排版影响。
  function align(ctx, box, settings) {
    let distance = Infinity, target;
    for (const { note, element } of ctx.cache.values()) {
      if (!note?.handwriting || note.h < box.h * .6 || note.h > box.h * 1.6) continue;
      const b = element.bounds, dx = box.x - b.maxX, dy = box.y - b.minY;
      const sameLine = dx >= 0 && dx < note.h * 3 && Math.abs(dy) < note.h * .55;
      const nextLine = settings.uniform && Math.abs(box.x - b.minX) < note.h && dy > note.h && dy < note.h * 2.1;
      if (!sameLine && !nextLine) continue;
      const d = sameLine ? dx : dy;
      if (d >= distance) continue;
      distance = d;
      target = { h: note.h, y: sameLine ? b.maxY : b.maxY + note.h * 1.5 };
    }
    if (!target) return;
    const h = settings.uniform ? target.h : box.h;
    const y = box.y + box.h + (target.y - box.y - box.h) * settings.snap / 100;
    box.y = y - h;
    box.h = h;
  }
  async function recognize(ctx, source, settings) {
    if (!source.length || source.length > MAX_STROKES ||
        source.reduce((n, e) => n + e.payload.length, 0) > 128 * 1024) return;
    const entries = source.map(e => entryFor(ctx, e));
    if (entries.some((r, i) => !r?.path || r.element.version !== source[i].version ||
        r.tool === NS.TOOL.HIGHLIGHTER || r.color !== entries[0].color)) return;
    const x = Math.min(...source.map(e => e.bounds.minX)), y = Math.min(...source.map(e => e.bounds.minY));
    const w = Math.max(...source.map(e => e.bounds.maxX)) - x, h = Math.max(...source.map(e => e.bounds.maxY)) - y;
    if (!(w > 0 && h > 0 && w / h >= .35 && w / h <= 30) ||
        separated(source, 'minX', 'maxX', h * .65) || separated(source, 'minY', 'maxY', h * .24)) return;
    const box = { x, y, w, h };
    const { png, bold } = raster(entries, box, settings.dynamicBold);
    const language = settings.language;
    let timeout;
    try {
      const result = await Promise.race([ctx.recognizeHandwriting({ png, language }),
        new Promise(resolve => { timeout = setTimeout(resolve, 4000); })]);
      const text = result?.text;
      if (!Number.isFinite(result?.confidence) || result.confidence < .9 || result.confidence > 1 ||
          typeof text !== 'string' || (language === 'en' && !/^[A-Za-z]/.test(text)) ||
          (language === 'zh' && !/^\p{Script=Han}/u.test(text))) return;
      align(ctx, box, settings);
      const note = { v: 1, style: 'textbox', text, w: box.w, h: box.h, size: box.h, bold,
        foreground: '#' + (entries[0].color >>> 8).toString(16).padStart(6, '0'),
        handwriting: { font: settings.font, strokes: source.map(e => ({ b: NS.noteInkBase64(e.payload), z: e.z, bounds: e.bounds })) } };
      const element = { kind: NS.NOTE_KIND, z: source[0].z, payload: new TextEncoder().encode(JSON.stringify(note)),
        bounds: { minX: box.x, minY: box.y, maxX: box.x + box.w, maxY: box.y + box.h } };
      // 共用读取端的整词、语言字符和原迹格式校验，旧格式回退成普通文本框时禁止替换。
      if (NS.readNote(element)?.handwriting) return element;
    } finally { clearTimeout(timeout); }
  }

  NS.handwritingQueue = function (ctx, settings, commit) {
    let waiting = [], timer, running, disposed = false, overflow = false;
    const manual = new Set();
    const enabled = () => !disposed && !ctx.disposed && !ctx.readOnly && settings.auto;
    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(run, PAUSE);
    }
    function clear() {
      clearTimeout(timer);
      waiting = [];
      overflow = false;
    }
    // Vision 不占用写入队列。识别期间又落笔时，等下一次停笔后连同新笔画一起处理。
    async function run(flushing = false) {
      if (running) return running;
      if (!enabled() || overflow) return clear();
      if (!waiting.length) return;
      // 退出时原笔已经保存。若正在交互，放弃本次自动识别，避免把它当成未保存的编辑。
      if (ctx.inkBusy) return flushing ? clear() : schedule();
      const batch = waiting, language = settings.language;
      const valid = () => enabled() && !overflow && waiting === batch && !ctx.inkBusy && settings.language === language;
      running = (async () => {
        try {
          const word = await recognize(ctx, batch, settings);
          if (word && valid()) await commit(batch, word, valid);
        } catch {
          if (valid()) ctx.toast('暂时无法识别，已保留原迹');
        } finally {
          running = null;
          if (waiting === batch && (flushing || !enabled() || valid())) clear();
          else if (waiting.length && !disposed) schedule();
        }
      })();
      return running;
    }
    return {
      add(step) {
        if (!enabled() || !step.added.length) return;
        if (waiting.length + step.added.length > MAX_STROKES) overflow = true;
        if (!overflow) waiting = waiting.concat(step.added);
        schedule();
      },
      exclude(source) {
        if (waiting.some(e => source.some(s => s.elementId === e.elementId))) clear();
        for (const job of manual) {
          if (job.source.some(e => source.some(s => s.elementId === e.elementId))) manual.delete(job);
        }
      },
      convert(source) {
        const job = { source };
        manual.add(job);
        const valid = () => manual.has(job) && !ctx.disposed && !ctx.readOnly;
        job.done = recognize(ctx, source, { ...settings }).then(word => {
          if (word && valid()) return commit(source, word, valid);
          if (valid()) ctx.toast('请圈选一个清晰的词，已保留原迹');
        }, () => { if (valid()) ctx.toast('暂时无法识别，已保留原迹'); }).finally(() => manual.delete(job));
        return job.done;
      },
      get pending() { return waiting.length > 0 || manual.size > 0; },
      async flush() {
        clearTimeout(timer);
        if (manual.size) await Promise.all(Array.from(manual, job => job.done));
        if (running) await running;
        if (waiting.length) await run(true);
      },
      dispose() { disposed = true; clear(); manual.clear(); },
    };
  };
})(typeof window !== 'undefined' ? window : globalThis);
