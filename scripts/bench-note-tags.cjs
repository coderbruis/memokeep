// Actual tag actions and sidebar HTML generation with synthetic data; no DOM or real workspace.
// node core/scripts/bench-note-tags.cjs --baseline-ref <core-git-ref>
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const domino = require('@mixmark-io/domino');
const { noteTagFixture } = require('./fixtures/note-tags.cjs');
const core = path.resolve(__dirname, '..');
const current = fs.readFileSync(path.join(core, 'web/note-tags.js'), 'utf8');
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

function fixture(source, notes, tags, document) {
  return noteTagFixture({
    noteTags: Array.from({ length: tags }, (_, index) => ({ id: `tag-${index}`, name: `Tag ${index}` })),
    documents: Array.from({ length: notes }, (_, index) => ({ id: `note-${index}`, title: `Note ${index}`, tagIds: ['tag-1'] }))
  }, source, document);
}

(async () => {
  const index = process.argv.indexOf('--baseline-ref'), ref = index < 0 ? null : process.argv[index + 1];
  if (index >= 0 && !ref) throw new Error('--baseline-ref requires a core Git revision');
  const sources = ref ? [['before', execFileSync('git', ['show', `${ref}:web/note-tags.js`], { cwd: core, encoding: 'utf8' })], ['after', current]] : [['current', current]];
  const results = [];
  for (const notes of [1000, 10000]) {
    const tags = 1000, row = { notes, tags, samples: 5 }, html = [];
    const fixtures = sources.map(([name, source]) => {
      const action = fixture(source, notes, tags), sidebar = fixture(source, notes, tags);
      const document = domino.createWindow('<button id="noteTagsNav"></button><div id="noteTagTree"></div>').document;
      const dom = fixture(source, notes, tags, document);
      action.context.renderSidebarNoteTags = () => {};
      sidebar.run('noteTagTreeExpanded = true');
      dom.run('noteTagTreeExpanded = true; renderSidebarNoteTags()');
      return { name, action, sidebar, dom, actionMs: [], sidebarMs: [], domMs: [] };
    });
    for (let run = 0; run < 6; run++) for (const entry of fixtures) {
      let started = performance.now();
      await entry.action.context.openNoteTagDirectory('tag-0', { toggleExpanded: true });
      const actionMs = performance.now() - started;
      started = performance.now(); entry.sidebar.context.renderSidebarNoteTags();
      const sidebarMs = performance.now() - started;
      const nodes = Array.from(entry.dom.tree.children);
      started = performance.now(); entry.dom.context.renderSidebarNoteTags();
      const domMs = performance.now() - started;
      entry.preservedRoots = nodes.filter((node, index) => entry.dom.tree.children[index] === node).length;
      if (run) { entry.actionMs.push(actionMs); entry.sidebarMs.push(sidebarMs); entry.domMs.push(domMs); }
    }
    for (const entry of fixtures) {
      row[entry.name] = { openTagMedianMs: +median(entry.actionMs).toFixed(3), sidebarHtmlMedianMs: +median(entry.sidebarMs).toFixed(3),
        unchangedSidebarDomMedianMs: +median(entry.domMs).toFixed(3), preservedRoots: entry.preservedRoots };
      html.push(entry.sidebar.tree.innerHTML);
    }
    if (html.length === 2) assert.equal(html[0], html[1]);
    if (fixtures.length === 2) assert.equal(fixtures[0].dom.tree.innerHTML, fixtures[1].dom.tree.innerHTML);
    results.push(row);
  }
  console.log(JSON.stringify({ benchmark: 'note-tag-interactions', baselineRef: ref,
    scope: 'Actual tag open action (unassigned tag) and sidebar HTML generation without DOM; unchangedSidebarDom includes Domino parsing. Excludes browser layout, IPC and SQLite.', results }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
