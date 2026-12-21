// node scripts/benchmark-ink.cjs [旧版 web 目录] [对比图.svg]
// 同一批点调用 Worker 的实际处理器和 WASM。计时不含消息排队、显示刷新和数据库。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

async function engine(web) {
  const dir = path.resolve(web, 'vendor/memokeep-ink');
  const wasm = await import(path.join(dir, 'memokeep_ink_wasm.js'));
  wasm.initSync({ module: fs.readFileSync(path.join(dir, 'memokeep_ink_wasm_bg.wasm')) });
  const { createInkCore } = await import(path.resolve(web, 'canvas/ink-core.js'));
  const handle = createInkCore(wasm);
  const ctx = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.resolve(web, 'canvas/tools.js'), 'utf8'), ctx);
  const { PEN_TYPES, penStyle } = ctx.MemoKeepCanvas;
  const config = key => {
    const t = PEN_TYPES.find(p => p.key === key);
    return { ...penStyle(t, t.def, 0x122448ff), minDistance: 0.5 };
  };
  function run(req) {
    const { result } = handle(req);
    if (result.error) throw new Error(result.error);
    return result;
  }
  function stored(key, points) {
    const { strokes } = run({ op: 'commit', ...config(key), points });
    const decoded = wasm.decodeStroke(strokes[0].bytes);
    try { return { points: decoded.points, polygon: wasm.outlineBytes(strokes[0].bytes) }; }
    finally { decoded.free(); }
  }
  return { config, run, stored };
}

function line(count) {
  const pts = [];
  for (let i = 0; i < count; i++) {
    const sign = i % 2 ? 1 : -1;
    pts.push(i * 1.25, 0.36 * sign + 0.16 * Math.sin(i * 1.7), 0.5 + 0.05 * sign, 0, 0, i * 5);
  }
  return Float64Array.from(pts);
}
function quality(engine) {
  const raw = line(256), { points } = engine.stored('fountain', raw);
  if (points.length !== raw.length) throw new Error('样本点数变化，需重新配准');
  const rms = (offset, target) => {
    let sum = 0;
    for (let i = 5; i < 251; i++) sum += (points[i * 6 + offset] - target(i)) ** 2;
    return +(Math.sqrt(sum / 246)).toFixed(4);
  };
  return { yRms: rms(1, () => 0), xRms: rms(0, i => i * 1.25), pressureRms: rms(2, () => 0.5) };
}
function time(engines, key, op, n) {
  const points = line(n);
  const runs = engines.map(e => {
    const req = { op, ...e.config(key), points };
    return () => e.run(req);
  });
  const samples = runs.map(() => []);
  for (let i = 0; i < 25; i++) {
    for (let j = 0; j < runs.length; j++) {
      const index = (i + j) % runs.length, run = runs[index];
      const start = performance.now();
      for (let k = 0; k < 30; k++) run();
      if (i >= 4) samples[index].push((performance.now() - start) / 30);
    }
  }
  return samples.map(list => +list.sort((a, b) => a - b)[10].toFixed(4));
}

// 手绘中心线，按二次曲线生成带有微小扰动的固定输入。抬笔后取真实的存储轮廓。
function glyph() {
  return [
    [[40, 8], [51, 11, 57, 22, 10]],
    [[27, 33], [38, 32, 53, 28, 14], [53, 55, 52, 83, 26], [52, 94, 39, 81, 8]],
    [[10, 49], [22, 48, 35, 45, 14], [27, 68, 5, 82, 20]],
    [[83, 30], [76, 42, 57, 51, 12]],
    [[54, 40], [72, 76, 96, 80, 24]],
  ].map(([start, ...segments]) => {
    let [x, y] = start;
    const pts = [x, y, 0.44, 0, 0, 0];
    for (const [cx, cy, u, v, count] of segments) {
      for (let i = 1; i <= count; i++) {
        const t = i / count, a = 1 - t, k = pts.length / 6;
        const q = (from, mid, end) => a * a * from + 2 * a * t * mid + t * t * end;
        pts.push(q(x, cx, u) + 0.32 * Math.sin(2.4 * k), q(y, cy, v) + 0.35 * Math.cos(2.8 * k),
          0.48 + 0.14 * Math.sin(t * Math.PI) + 0.045 * Math.sin(2.5 * k), 0, 0, k * 6);
      }
      x = u; y = v;
    }
    return Float64Array.from(pts);
  });
}
function chart(engines, file) {
  const svg = ['<svg xmlns="http://www.w3.org/2000/svg" width="1120" height="522" viewBox="0 0 1120 522">',
    '<rect width="1120" height="522" fill="#faf9f4"/><g font-family="PingFang SC, sans-serif" fill="#17304c">',
    '<text x="44" y="50" font-size="26" font-weight="600">同一组采样 · 落盘后笔迹</text>'];
  for (const [i, text] of ['钢笔', '灵动笔', '连笔与停顿 · 灵动笔', '两点快划 · 钢笔'].entries()) {
    svg.push(`<text x="${[196,408,677,955][i]}" y="95" text-anchor="middle" font-size="19">${text}</text>`);
  }
  engines.forEach((e, row) => {
    const top = 116 + row * 194;
    svg.push(`<text x="28" y="${top + 90}" font-size="18">${row ? '优化后' : '优化前'}</text>`);
    const paint = (key, pts, x, y, scale) => {
      const { polygon } = e.stored(key, pts);
      svg.push(`<polygon transform="translate(${x} ${y}) scale(${scale})" points="${Array.from(polygon, n => +n.toFixed(2)).join(' ')}"/>`);
    };
    for (const [i, key] of ['fountain', 'dynamic'].entries()) {
      const x = 114 + i * 212;
      svg.push(`<path fill="none" stroke="#dcded8" stroke-dasharray="4 4" d="M${x} ${top}h164v164h-164z m82 0v164 m-82 -82h164"/>`);
      for (const pts of glyph()) paint(key, pts, x, top, 1.64);
    }
    const wave = [];
    for (let i = 0; i <= 105; i++) {
      const x = i * 1.2;
      wave.push(x, 16 * Math.sin(x / 9) + 0.5 * Math.sin(i * 2.5), 0.5 + 0.055 * Math.cos(2.7 * i), 0, 0, i < 53 ? i * 9 : 477 + (i - 53) * 1.5);
    }
    paint('dynamic', Float64Array.from(wave), 538, top + 83, 2.16);
    paint('fountain', Float64Array.from([0, 0, 0.5, 0, 0, 0, 50, 0, 0.5, 0, 0, 12]), 851, top + 83, 4.2);
  });
  fs.writeFileSync(file, svg.join('\n') + '\n</g></svg>\n');
}

(async () => {
  const roots = [path.join(__dirname, '../web')];
  if (process.argv[2]) roots.unshift(process.argv[2]);
  const engines = await Promise.all(roots.map(engine));
  console.log('按旧版、当前版排列，仅传当前版时为单列', engines.map(quality));
  for (const key of ['fountain', 'dynamic']) for (const n of [512, 2048]) for (const op of ['preview', 'commit']) {
    console.log(key, n, op, 'ms', time(engines, key, op, n));
  }
  if (process.argv[3] && engines.length === 2) chart(engines, process.argv[3]);
})().catch(error => { console.error(error); process.exitCode = 1; });
