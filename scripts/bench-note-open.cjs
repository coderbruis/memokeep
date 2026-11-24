// Actual inline-row and marker computation over synthetic data; excludes editor layout/IPC.
// node core/scripts/bench-note-open.cjs --baseline-dir /tmp/memokeep-interactions-before/core/web
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { notebooks, cardMarks, webRoot } = require('./fixtures/note-open.cjs');
const option = process.argv.indexOf('--baseline-dir');
const baseline = option >= 0 ? process.argv[option + 1] : null;
if (option >= 0 && (!baseline || baseline.startsWith('-'))) throw Error('--baseline-dir needs the baseline web directory');
const median = runs => Number(runs.sort((a, b) => a - b)[Math.floor(runs.length / 2)].toFixed(3));

function inlineSample(count, web) {
  const data = { items: Array.from({ length: count }, (_, i) => ({ id: `item-${i}`, documentId: `other-${i}`, itemType: 'inline-card', sourceLocation: { line: 1 } })), cards: [] };
  const note = { id: 'target', content: '富文本段落\n'.repeat(199) + '末段', metadata: { editorMode: 'note' } };
  const api = notebooks(data, { web }), runs = [];
  for (let i = 0; i < 4; i++) { const at = performance.now(); api.initialInlineTagRows(note); if (i) runs.push(performance.now() - at); }
  let itemReads = 0;
  for (const item of data.items) Object.defineProperty(item, 'documentId', { get() { itemReads++; return 'other'; } });
  const rows = api.initialInlineTagRows(note);
  return { medianMs: median(runs), noteLines: rows.length, itemReads };
}
function markerSample(count, web) {
  const data = { items: Array.from({ length: count }, (_, i) => ({ id: `item-${i}`, documentId: `other-${i}` })),
    cards: Array.from({ length: count }, (_, i) => ({ id: `card-${i}`, knowledgeItemId: `item-${i}`, answer: '属于其他笔记的合成卡片答案' })) };
  const runs = [];
  for (let i = 0; i < 4; i++) {
    const h = cardMarks(data, { web }), at = performance.now();
    h.flush(); if (i) runs.push(performance.now() - at); h.api.dispose();
  }
  let itemReads = 0;
  data.items.forEach((item, i) => Object.defineProperty(item, 'id', { get() { itemReads++; return `item-${i}`; } }));
  const h = cardMarks(data, { web }); h.flush();
  const result = { medianMs: median(runs), itemReads, sourceIndexesBuilt: h.sourceIndexesBuilt, inferredCards: h.saved.length };
  h.api.dispose(); return result;
}
const results = [];
for (const count of [1000, 10000]) {
  const row = { itemsAndCards: count };
  for (const [name, sample] of [['inlineRows', inlineSample], ['cardMarks', markerSample]]) {
    row[name] = { ...(baseline ? { baseline: sample(count, path.resolve(baseline)) } : {}), current: sample(count, webRoot) };
  }
  results.push(row);
}
function reconcileSample(count, web) {
  const rows = Array.from({ length: count }, (_, i) => ({ raw: `正文段落 ${i}`, itemId: `row-${i}`, tags: [] }));
  const content = rows.map(row => row.raw).join('\n'), api = notebooks({}, { web }), runs = [];
  for (let i = 0; i < 4; i++) { const at = performance.now(); api.reconcileInlineTagRows(rows, content); if (i) runs.push(performance.now() - at); }
  let rowVisits = 0;
  const observed = new Proxy(rows, { get(target, key, receiver) {
    if (typeof key === 'string' && key[0] >= '0' && key[0] <= '9') rowVisits++;
    return Reflect.get(target, key, receiver);
  } });
  const result = api.reconcileInlineTagRows(observed, content);
  return { medianMs: median(runs), rowVisits, resultRows: result.length };
}
const reconciliation = [200, 1000, 5000].map(lines => ({ lines,
  ...(baseline ? { baseline: reconcileSample(lines, path.resolve(baseline)) } : {}), current: reconcileSample(lines, webRoot) }));
console.log(JSON.stringify({ benchmark: 'note-open-initialization', scope: 'Actual JS inline-row and marker computation; synthetic rich-note text and unrelated cards; excludes Quill/layout, native storage and GUI timings.', baseline, results, reconciliation }, null, 2));
