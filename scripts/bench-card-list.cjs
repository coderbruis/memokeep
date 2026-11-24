// Actual card selector/source resolver over synthetic data; excludes DOM and native storage.
// Current: node core/scripts/bench-card-list.cjs
// Compare with a revision: node core/scripts/bench-card-list.cjs --baseline-ref HEAD
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { createApplicationState } = require('../web/state/application-state.js');

const core = path.resolve(__dirname, '..');
const refIndex = process.argv.indexOf('--baseline-ref');
const baselineRef = refIndex < 0 ? null : process.argv[refIndex + 1];
if (refIndex >= 0 && (!baselineRef || baselineRef.startsWith('-'))) throw Error('--baseline-ref needs a Git revision');
function load(ref) {
  const context = vm.createContext({});
  for (const file of ['web/domain/card-list.js', 'web/shell/selectors.js']) {
    const source = ref ? execFileSync('git', ['show', `${ref}:${file}`], { cwd: core, encoding: 'utf8' }) : fs.readFileSync(path.join(core, file), 'utf8');
    vm.runInContext(source, context);
  }
  return { select: context.MemoKeepDomain.selectCardList, selectors: context.MemoKeepShell.createSelectors };
}
function syntheticData(count) {
  return { knowledgeBases: [{ id: 'library', name: '合成基准资料' }],
    documents: Array.from({ length: count }, (_, i) => ({ id: `doc-${i}`, title: `笔记 ${i}` })),
    items: Array.from({ length: count }, (_, i) => ({ id: `item-${i}`, documentId: `doc-${i}` })),
    cards: Array.from({ length: count }, (_, i) => ({ id: `card-${i}`, question: `问题 ${i}`, answer: '合成基准正文。'.repeat(80),
      knowledgeItemId: `item-${i}`, knowledgeBaseId: 'library', tags: [], dueAt: i })) };
}
function sample(api, data, query) {
  const state = createApplicationState({ read: () => data, replace() {} });
  const actions = {};
  const selectors = api.selectors({ state: {}, config: {}, actions, env: { application: { state }, noteDraftTab: () => null } });
  Object.assign(actions, selectors);
  const runs = [];
  let sourceCalls = 0, sourceIndexesBuilt = 0, resultCount;
  for (let run = 0; run < 4; run++) {
    const start = performance.now();
    const indexed = query && selectors.createSourceLabelLookup ? selectors.createSourceLabelLookup() : null;
    let calls = 0;
    const result = api.select({ cards: data.cards, query, stage: 'all', libraryId: 'all', sort: 'due',
      stageOf: () => 'due', matchesTags: () => true,
      sourceLabel: card => { calls++; return (indexed || selectors.sourceLabel)(card); } });
    if (run > 0) runs.push(performance.now() - start);
    sourceCalls = calls; sourceIndexesBuilt = Number(Boolean(indexed)); resultCount = result.length;
  }
  runs.sort((a, b) => a - b);
  return { medianMs: Number(runs[1].toFixed(3)), sourceCalls, sourceIndexesBuilt, resultCount };
}
const current = load(null), baseline = baselineRef && load(baselineRef);
const results = [];
for (const count of [1000, 10000]) {
  const data = syntheticData(count);
  for (const query of ['', '笔记 999', '未匹配']) {
    results.push({ cards: count, query, ...(baseline ? { baseline: sample(baseline, data, query) } : {}), current: sample(current, data, query) });
  }
}
console.log(JSON.stringify({ benchmark: 'card-list-selection', scope: 'Synthetic cards/notes/items; actual JS selectors, including query-local index construction; excludes DOM, startup and database latency.', baselineRef, results }, null, 2));
