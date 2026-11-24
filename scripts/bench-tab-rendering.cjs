const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { createTabFixture } = require('./tab-rendering-fixture.cjs');

const webRoot = process.argv[2] ? path.resolve(process.argv[2]) : path.join(__dirname, '../web');
const h = createTabFixture({ webRoot });
const start = performance.now();
h.view.renderNoteTabs();
const initialMs = performance.now() - start, activeCounts = h.counts();
h.resetCounts();
h.view.renderOpenTabsStrip();
const hiddenStripCounts = h.counts();
h.shell.state.editor.editingMarkdownDocumentId = null;
h.view.renderNoteTabs();
const list = h.document.querySelector('.workspace-open-tabs-list');
list.scrollLeft = 245;
const repeated = performance.now();
h.view.renderOpenTabsStrip();
const repeatedStripMs = performance.now() - repeated;
console.log(JSON.stringify({ webRoot, documents: 10000, tabs: 100, activeCounts, hiddenStripCounts,
  initialMs, repeatedStripMs, retainedStrip: h.document.querySelector('.workspace-open-tabs-list') === list,
  retainedScroll: h.document.querySelector('.workspace-open-tabs-list').scrollLeft === 245 }));
