// Concurrent close/export checks against one delayed layout and one failed write.
const assert = require('node:assert/strict');
require('../web/canvas/canvas-persistence.js');
const delay = () => new Promise(resolve => setTimeout(resolve, 2));
async function run() {
  let writes = 0, layouts = 0, blocked = true, revision = 0, saved = -1;
  const queue = globalThis.MemoKeepCanvas.createCanvasPersistence({
    canvasId: 'bench', stats: {}, report() {}, onError() {}, onBlocked() {}, flushNotes() {},
    active: () => false, readOnly: () => false, layout: () => ({ revision }), onLayout() {},
    store: {
      async applyOps() { writes++; if (blocked) throw new Error('busy'); await delay(); },
      async setLayout(_, value) { layouts++; await delay(); saved = value.revision; },
    },
  });
  await queue.enqueue(() => queue.write([{ op: 'delete', elementId: 'old' }]));
  blocked = false;
  const start = performance.now(), checks = [];
  for (let i = 1; i <= 50; i++) {
    revision = i;
    queue.saveLayout({ now: true });
    checks.push(queue.flush());
  }
  await Promise.all(checks);
  assert.equal((await queue.flush()).success, true);
  assert.equal(saved, revision);
  queue.dispose();
  console.log(JSON.stringify({ elapsedMs: performance.now() - start, writes, layouts, revision }));
}
run().catch(error => { console.error(error); process.exitCode = 1; });
