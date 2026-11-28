const test = require('node:test');
const assert = require('node:assert/strict');
const history = require('../web/domain/review-history.js');
const { selectCardList } = require('../web/domain/card-list.js');

const DAY = 86_400_000;
const record = (cardId, rating, day, extra = {}) => ({ id: `${cardId}-${day}`, cardId, rating, reviewedAt: day * DAY, ...extra });

test('counts every scored review per card, oldest first, with rating totals and the average gap', () => {
  const records = [record('a', 'good', 5), record('a', 'again', 1), record('b', 'easy', 2), record('a', 'hard', 3),
    // 不是评分的条目（稍后再看 / 损坏数据）不计入。
    { cardId: 'a', rating: 'later', reviewedAt: 4 * DAY }, { cardId: 'a', rating: 'good' }, { rating: 'good', reviewedAt: 1 }];
  const a = history.summarize(history.groupByCard(records).get('a'));
  assert.equal(a.count, 3);
  assert.equal(a.lapses, 1);
  assert.deepEqual(a.counts, { again: 1, hard: 1, good: 1, easy: 0 });
  assert.deepEqual(a.entries.map(entry => entry.rating), ['again', 'hard', 'good']);
  assert.equal(a.first.reviewedAt, DAY);
  assert.equal(a.last.reviewedAt, 5 * DAY);
  assert.equal(a.averageGapDays, 2);
  assert.equal(history.summarize(history.groupByCard(records).get('b')).averageGapDays, null);
  const none = history.summarize(undefined);
  assert.equal(none.count, 0);
  assert.equal(none.last, null);
});

test('the index follows new or edited record arrays and drops an undone review', () => {
  const index = history.createIndex();
  let records = [record('a', 'again', 1), record('a', 'good', 2)];
  assert.equal(index.of(records, 'a').count, 2);
  // 保存后换了新数组：新的一次复习计入。
  records = [...records, record('a', 'good', 3)];
  assert.equal(index.of(records, 'a').count, 3);
  // 撤销评分会删掉那条记录（同一个数组里原地删也能发现）。
  records.pop();
  assert.equal(index.of(records, 'a').count, 2);
  assert.equal(index.of(records, 'missing').count, 0);
});

test('card list sorts by review count or lapses, then the other figure, then latest edit', () => {
  const cards = [
    { id: 'few', updatedAt: '2026-01-05' }, { id: 'many', updatedAt: '2026-01-01' }, { id: 'forgot', updatedAt: '2026-01-02' },
    { id: 'tie', updatedAt: '2026-01-04' }, { id: 'new', updatedAt: '2026-01-09' }];
  const stats = { few: [1, 0], many: [6, 1], forgot: [3, 3], tie: [3, 1], new: [0, 0] };
  const historyOf = card => ({ count: stats[card.id][0], lapses: stats[card.id][1] });
  const ids = sort => selectCardList({ cards, query: '', stage: 'all', libraryId: 'all', sort, stageOf: () => 'due',
    sourceLabel: () => '', matchesTags: () => true, historyOf }).map(card => card.id);
  assert.deepEqual(ids('reviews'), ['many', 'forgot', 'tie', 'few', 'new']);
  assert.deepEqual(ids('lapses'), ['forgot', 'many', 'tie', 'few', 'new']);
  // 没有统计来源时退回按时间排序，不报错。
  assert.deepEqual(selectCardList({ cards, query: '', stage: 'all', libraryId: 'all', sort: 'reviews', stageOf: () => 'due',
    sourceLabel: () => '', matchesTags: () => true }).map(card => card.id), ['new', 'few', 'tie', 'forgot', 'many']);
});
