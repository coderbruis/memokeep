// Actual JS save coordinator, synthetic short records and in-memory storage; no workspace or IPC.
// node core/scripts/bench-bulk-record-save.cjs --baseline-ref <core-git-ref>
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const assert = require('node:assert/strict');
const patches = require('../web/state-merge.js');
const current = require('../web/persistence/save-coordinator.js').createSaveCoordinator;
const core = path.resolve(__dirname, '..');
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

function baseline(ref) {
  const source = execFileSync('git', ['show', `${ref}:web/persistence/save-coordinator.js`], { cwd: core, encoding: 'utf8' });
  const module = { exports: {} };
  new Function('module', source)(module);
  return module.exports.createSaveCoordinator;
}

async function sample(createSaveCoordinator, count, changed) {
  const data = { documents: Array.from({ length: count }, (_, index) => ({ id: `note-${index}`, title: `title-${index}`, content: 'synthetic' })) };
  const state = { ready: true, data, baseline: structuredClone(data), token: 1 };
  let writes = 0;
  const saving = createSaveCoordinator({ state, patches, normalize: structuredClone, onError() {},
    storage: { supportsPatches: true, async writeChanges(patch) { writes++; return { patch, token: 2 }; } } });
  const started = performance.now();
  await saving.transactNote(draft => { for (let index = 0; index < changed; index++) draft.documents[index].title = `changed-${index}`; });
  const elapsedMs = performance.now() - started;
  assert.equal(writes, 1);
  assert.equal(state.data.documents.length, count);
  assert.equal(state.data.documents[changed - 1].title, `changed-${changed - 1}`);
  assert.deepEqual(state.data, state.baseline);
  return elapsedMs;
}

(async () => {
  const index = process.argv.indexOf('--baseline-ref'), ref = index < 0 ? null : process.argv[index + 1];
  if (index >= 0 && !ref) throw new Error('--baseline-ref requires a core Git revision');
  const implementations = ref ? [['before', baseline(ref)], ['after', current]] : [['current', current]];
  const results = [];
  for (const notes of [1000, 10000]) for (const changed of [1, notes]) {
    const result = { notes, changed, samples: 5 };
    for (const [name, create] of implementations) {
      await sample(create, notes, changed);
      const values = [];
      for (let run = 0; run < 5; run++) values.push(await sample(create, notes, changed));
      result[`${name}MedianMs`] = +median(values).toFixed(3);
    }
    results.push(result);
  }
  console.log(JSON.stringify({ benchmark: 'bulk-record-coordinator', baselineRef: ref,
    scope: 'Actual save coordinator and state merge; synthetic short records; excludes IPC, SQLite, DOM and fixture creation.', results }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
