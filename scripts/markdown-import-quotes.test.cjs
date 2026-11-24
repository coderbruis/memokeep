const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const domino = require('@mixmark-io/domino');

const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

// 导入 Markdown 用的转换（web/shell/content.js）和知识点识别（web/domain/knowledge-points.js）放在一起测：
// 外部工具按「标题 + [!要点]」写的笔记，导入后不用打开编辑就能识别出要点。
function convert(markdown) {
  const window = domino.createWindow('<!doctype html><html><body></body></html>', 'http://localhost/');
  const context = vm.createContext({ window, document: window.document, globalThis: {} });
  context.globalThis = context;
  vm.runInContext(source('web/shell/content.js'), context);
  const env = { window, document: window.document };
  const actions = { escapeHtml: value => { const div = window.document.createElement('div'); div.textContent = String(value); return div.innerHTML; } };
  Object.assign(actions, context.MemoKeepShell.createContent({ state: {}, config: {}, actions, env }));
  return actions.markdownToRichHtml(markdown);
}
const points = require('../web/domain/knowledge-points.js');

test('each quoted Markdown line becomes its own blockquote, like the editor saves it', () => {
  assert.equal(convert('> 第一行\n> **第二行**\n>\n> 第三行'),
    '<blockquote>第一行</blockquote><blockquote><strong>第二行</strong></blockquote><blockquote><br></blockquote><blockquote>第三行</blockquote>');
});

test('an imported note with heading + [!要点] is recognized without opening the editor', () => {
  const html = convert('# Agent 架构\n\n## 一、基本概念\n\n### 什么是 AI Agent？\n\n> [!要点]\n> 题目：AI Agent 由哪几部分组成？\n> 一句话：大模型 + 规划 + 记忆 + 工具\n> - 大模型负责决策\n> - 工具调用操作外部系统\n\n补充说明。');
  const found = points.pointsOfDocument({ id: 'n1', metadata: { editorMode: 'note', noteContentInitialized: true, noteContent: html } });
  assert.equal(found.length, 1);
  assert.equal(found[0].heading, '什么是 AI Agent？');
  assert.equal(found[0].question, 'AI Agent 由哪几部分组成？');
  assert.deepEqual(found[0].lines, ['一句话：大模型 + 规划 + 记忆 + 工具', '- 大模型负责决策', '- 工具调用操作外部系统']);
});
