const { test } = require('node:test');
const assert = require('node:assert/strict');
const domino = require('@mixmark-io/domino');
const { noteGistCardContent } = require('../web/note-gist.js');
const { pointsFromHtml } = require('../web/domain/knowledge-points.js');

// The preview must show what the review card will show: same question rule, same lines, bold kept.
const html = `<h2>2.2 Rebalance</h2><blockquote>[!要点]</blockquote><blockquote>题目：kafka的Rebalance是什么？</blockquote>`
  + `<blockquote>Rebalance 是 <strong>消费者组成员</strong><strong>变化时</strong>的过程。</blockquote><blockquote><br></blockquote>`
  + `<blockquote>  1.消费者扩缩容  </blockquote><p>详细内容</p>`;
const blocks = markup => Array.from(domino.createDocument(`<div id="root">${markup}</div>`).querySelector("#root").children);
const plain = content => content.lines.map(parts => parts.map(part => part.bold ? `**${part.text}**` : part.text).join(''));

test('the preview uses the written question and the gist lines with bold text', () => {
  const nodes = blocks(html);
  const content = noteGistCardContent(nodes, nodes[0], { marker: 1, from: 2, to: 5, question: 2, title: 'kafka的Rebalance是什么？' });
  assert.equal(content.question, 'kafka的Rebalance是什么？');
  assert.equal(content.heading, '2.2 Rebalance');
  assert.deepEqual(plain(content), ['Rebalance 是 **消费者组成员变化时**的过程。', '1.消费者扩缩容']);
  const [point] = pointsFromHtml(html);
  assert.deepEqual([content.question, plain(content)], [point.question, point.lines], 'matches the synced review card');
});

test('without a written question the heading is the question', () => {
  const markup = '<h3>Partition</h3><blockquote>[!要点]</blockquote><blockquote>有序、<b>不可变</b></blockquote>';
  const nodes = blocks(markup);
  const content = noteGistCardContent(nodes, nodes[0], { marker: 1, from: 2, to: 2, question: -1, title: '' });
  assert.deepEqual([content.question, content.heading, plain(content)], ['Partition', '', ['有序、**不可变**']]);
  assert.deepEqual(plain(content), pointsFromHtml(markup)[0].lines);
});
