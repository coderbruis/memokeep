const { test } = require('node:test');
const assert = require('node:assert/strict');
const domino = require('@mixmark-io/domino');
const { focusPointSection } = require('../web/views/review.js');

const image = 'memokeep-image://7fd92bdb-d60f-4823-9a62-381a3667c4dc';
function section(html, heading) {
  const document = domino.createDocument(`<article>${html}</article>`);
  const container = document.querySelector('article');
  // Domino 的 HTMLCollection / classList 不可迭代，补上浏览器行为。
  for (const list of [container.children, container.classList]) Object.getPrototypeOf(list)[Symbol.iterator] ||= function* () { for (let i = 0; i < this.length; i++) yield this.item ? this.item(i) : this[i]; };
  focusPointSection(container, heading);
  return container;
}

test('an image on a heading-formatted line stays inside the point section', () => {
  const container = section(`<h3>上一节</h3><p>无关</p><h3>为什么要用状态图来编排 Agent?</h3><blockquote>[!要点]</blockquote><blockquote>一句话</blockquote>`
    + `<p>如下图所示：</p><h3><img src="${image}" alt="图"></h3><p>拿一个具体问题走一遍</p><ol><li>START → agent</li></ol>`
    + `<h3>长任务中如何实现中断与恢复？</h3><p>下一节</p>`, '为什么要用状态图来编排 Agent?');
  const text = container.textContent;
  assert.ok(container.querySelector('img'), 'the image is kept');
  assert.match(text, /拿一个具体问题走一遍/);
  assert.match(text, /START → agent/);
  assert.doesNotMatch(text, /上一节|无关|长任务|下一节/);
  assert.equal(container.querySelector('.rv-gist-head').textContent, '要点');
});

test('a deeper titled heading stays in the section and a same-level titled heading ends it', () => {
  const container = section('<h2>A</h2><p>a</p><h3>A.1</h3><p>a1</p><h2> </h2><p>still a</p><h2>B</h2><p>b</p>', 'A');
  assert.match(container.textContent, /a1/);
  assert.match(container.textContent, /still a/);
  assert.doesNotMatch(container.textContent, /\bb\b|B/);
});
