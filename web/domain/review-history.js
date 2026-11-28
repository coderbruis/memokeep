// 复习次数统计（design/prototype/review-count-20261126.html，B 版）。
// 口径：正式复习的评分次数 = 复习记录里这张卡的条数，含「忘记」；练习轮不写复习记录，所以不计入；撤销评分会删掉记录，次数随之减少。
(function expose(root) {
  const RATINGS = ['again', 'hard', 'good', 'easy'];
  const RATING_LABEL = { again: '忘记', hard: '有点难', good: '记住', easy: '很简单' };
  const EMPTY = Object.freeze({ count: 0, lapses: 0, counts: Object.freeze({ again: 0, hard: 0, good: 0, easy: 0 }), entries: Object.freeze([]), first: null, last: null, averageGapDays: null });
  const DAY = 86_400_000;

  // 按卡片分组，每组按复习时间从早到晚。
  function groupByCard(records = []) {
    const byCard = new Map();
    for (const record of records) {
      if (!record?.cardId || !RATINGS.includes(record.rating)) continue;
      const at = Number(record.reviewedAt);
      if (!Number.isFinite(at)) continue;
      let list = byCard.get(record.cardId);
      if (!list) byCard.set(record.cardId, list = []);
      list.push({ rating: record.rating, reviewedAt: at });
    }
    for (const list of byCard.values()) list.sort((a, b) => a.reviewedAt - b.reviewedAt);
    return byCard;
  }

  function summarize(entries = []) {
    if (!entries.length) return EMPTY;
    const counts = { again: 0, hard: 0, good: 0, easy: 0 };
    for (const entry of entries) counts[entry.rating] += 1;
    const first = entries[0], last = entries[entries.length - 1];
    return { count: entries.length, lapses: counts.again, counts, entries, first, last,
      averageGapDays: entries.length > 1 ? (last.reviewedAt - first.reviewedAt) / (entries.length - 1) / DAY : null };
  }

  // 记录数组换了（每次保存都会换）或长度变了才重建索引；列表每页只按需汇总。
  function createIndex() {
    let source = null, length = -1, byCard = new Map(), cache = new Map();
    const refresh = records => {
      if (records === source && records?.length === length) return;
      source = records; length = records?.length ?? -1; byCard = groupByCard(records || []); cache = new Map();
    };
    return {
      of(records, cardId) {
        refresh(records);
        if (!cache.has(cardId)) cache.set(cardId, summarize(byCard.get(cardId)));
        return cache.get(cardId);
      }
    };
  }

  const api = { RATINGS, RATING_LABEL, groupByCard, summarize, createIndex };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MemoKeepReviewHistory = api;
})(globalThis);
