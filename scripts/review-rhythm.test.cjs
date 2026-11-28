const test = require('node:test');
const assert = require('node:assert/strict');
const rhythm = require('../web/domain/review-rhythm.js');

test('hard marks follow ratings and missed points', () => {
  const card = { id: 'a' };
  assert.equal(rhythm.isHard(card), false);
  rhythm.afterRating(card, 'hard', 0, 100);
  assert.deepEqual(card.hardMark, { at: 100, source: 'review' });
  rhythm.afterRating(card, 'good', 1, 200);
  assert.equal(card.hardMark.at, 200, 'missing a point keeps the card hard');
  rhythm.afterRating(card, 'easy', 0, 300);
  assert.equal(rhythm.isHard(card), false);
  assert.equal(Object.hasOwn(card, 'hardMark'), false);
  rhythm.markHard(card, 'unknown', 400);
  assert.equal(card.hardMark.source, 'review');
  rhythm.markHard(card, 'bedtime', 500);
  assert.equal(card.hardMark.source, 'bedtime');
  assert.equal(rhythm.isHard({ hardMark: null }), false);
});

test('hard cards go first and interleave rotates groups', () => {
  const cards = [
    { id: 'a1', knowledgeBaseId: 'A' }, { id: 'a2', knowledgeBaseId: 'A' }, { id: 'a3', knowledgeBaseId: 'A' },
    { id: 'b1', knowledgeBaseId: 'B' }, { id: 'b2', knowledgeBaseId: 'B', hardMark: { at: 1, source: 'review' } },
    { id: 'c1', knowledgeBaseId: 'C' }
  ];
  assert.deepEqual(rhythm.hardFirst(cards).map(card => card.id), ['b2', 'a1', 'a2', 'a3', 'b1', 'c1']);
  assert.deepEqual(rhythm.interleave(cards).map(card => card.id), ['b2', 'a1', 'b1', 'c1', 'a2', 'a3']);
  assert.deepEqual(rhythm.interleave([]), []);
});

test('bedtime picks active cards rated today in order', () => {
  const at = new Date(2026, 10, 24, 22, 0).getTime();
  const today = hour => new Date(2026, 10, 24, hour).toISOString();
  const data = {
    cards: [{ id: 'a', status: 'active' }, { id: 'b', status: 'active' }, { id: 'c', status: 'paused' }, { id: 'd', status: 'active' }],
    reviewRecords: [
      { cardId: 'b', reviewedAt: today(9) }, { cardId: 'a', reviewedAt: today(10) }, { cardId: 'b', reviewedAt: today(11) },
      { cardId: 'c', reviewedAt: today(12) }, { cardId: 'd', reviewedAt: new Date(2026, 10, 23, 20).toISOString() }
    ]
  };
  assert.deepEqual(rhythm.bedtimeIds(data, at), ['b', 'a']);
});

test('segments: due after the chosen minutes, long rest every fourth', () => {
  assert.equal(rhythm.segmentMinutes({}), 35);
  assert.equal(rhythm.segmentMinutes({ reviewSegmentMinutes: 0 }), 0);
  assert.equal(rhythm.segmentMinutes({ reviewSegmentMinutes: 99 }), 35);
  assert.equal(rhythm.segmentState(10 * 60_000, 25, 0).due, false);
  const due = rhythm.segmentState(25 * 60_000, 25, 0);
  assert.deepEqual([due.due, due.restMinutes, due.long], [true, 5, false]);
  assert.equal(rhythm.segmentState(30 * 60_000, 25, 3).restMinutes, 20);
  assert.equal(rhythm.segmentState(99 * 60_000, 0, 0).due, false);
  const at = new Date(2026, 10, 24, 22).getTime();
  assert.equal(rhythm.studiedTodayMs({ reviewSessions: { a: { day: '2026-11-24', elapsedMs: 60_000 }, b: { day: '2026-11-23', elapsedMs: 99 }, c: { day: '2026-11-24', elapsedMs: 30_000 } } }, at), 90_000);
});

test('rating transaction marks and clears hard cards; snapshot keeps the mark for undo', async () => {
  global.MemoKeepReviewRhythm = rhythm;
  try {
    const { createReviewTransactions } = require('../web/application/review-transactions.js');
    const ReviewSession = require('../web/review-session.js');
    const data = { cards: [{ id: 'a', dueAt: 0, status: 'active' }], reviewRecords: [], streak: { count: 0, lastDay: null }, settings: {} };
    const scheduler = { review: card => ({ card: { dueAt: 1 }, log: { cardId: card.id, rating: 'x', reviewedAt: 'now' } }) };
    const transactions = createReviewTransactions({ transact: async fn => fn(data), scheduler, model: ReviewSession, now: () => 1000, todayKey: () => '2026-11-24' });
    await transactions.rate({ cardId: 'a', rating: 'again', shownAt: 0, results: [], checkpoint: () => {} });
    assert.equal(data.cards[0].hardMark.source, 'review');
    assert.deepEqual(ReviewSession.snapshot(data.cards[0]).hardMark, { at: 1000, source: 'review' });
    await transactions.rate({ cardId: 'a', rating: 'good', shownAt: 0, results: [], checkpoint: () => {} });
    assert.equal(rhythm.isHard(data.cards[0]), false);
  } finally { delete global.MemoKeepReviewRhythm; }
});

test('review session can keep a pre-ordered queue', () => {
  const ReviewSession = require('../web/review-session.js');
  const data = { cards: [{ id: 'early', status: 'active', dueAt: 1 }, { id: 'hard', status: 'active', dueAt: 5 }], reviewSessions: {} };
  const ordered = [data.cards[1], data.cards[0]];
  assert.equal(ReviewSession.open(data, 'k', ordered).currentId, 'early');
  assert.equal(ReviewSession.open(data, 'k', ordered, undefined, Date.now(), { ordered: true }).currentId, 'hard');
});
