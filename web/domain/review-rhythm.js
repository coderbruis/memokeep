// 复习节奏（design/prototype/review-rhythm-20261124.html）：难题标记、混合章节、睡前回顾、段间休息。
// card.hardMark = { at, source }：最近一次没答好（source：review 评分 / bedtime 睡前回顾 / mock 模拟面试 / dictation 拼写听写）。
// 下次答好（评「记得 / 简单」且没漏要点）时清掉；带标记的卡在下一轮排在前面。
(function expose(root) {
  const SOURCES = new Set(['review', 'bedtime', 'mock', 'dictation']);
  const SEGMENT_CHOICES = [0, 25, 35, 45];
  const DEFAULT_SEGMENT = 35, SHORT_REST = 5, LONG_REST = 20, LONG_EVERY = 4, DAILY_TARGET_MINUTES = 150;

  const isHard = card => Boolean(card?.hardMark && Number.isFinite(Number(card.hardMark.at)));
  function markHard(card, source = 'review', at = Date.now()) {
    if (!card) return false;
    card.hardMark = { at: Number(at), source: SOURCES.has(source) ? source : 'review' };
    return true;
  }
  function clearHard(card) {
    if (!card || !Object.hasOwn(card, 'hardMark')) return false;
    delete card.hardMark;
    return true;
  }
  // 评分后的难题标记：忘了 / 模糊或漏了要点 → 标上；记得 / 简单且没漏 → 清掉。
  function afterRating(card, rating, missed = 0, at = Date.now()) {
    if (rating === 'again' || rating === 'hard' || missed > 0) return markHard(card, 'review', at);
    if (rating === 'good' || rating === 'easy') return clearHard(card);
    return false;
  }

  // 难题在前，其余保持原来的相对顺序。
  function hardFirst(cards) {
    const list = [...(cards || [])];
    return [...list.filter(isHard), ...list.filter(card => !isHard(card))];
  }

  // 混合章节：按分组（知识库 / 笔记）轮流取，组内保持原顺序；难题先轮一遍。
  function interleave(cards, groupOf = card => card.knowledgeBaseId || card.cardNotebookId || '') {
    const round = list => {
      const groups = new Map();
      for (const card of list) {
        const key = String(groupOf(card) ?? '');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(card);
      }
      const queues = [...groups.values()], out = [];
      while (queues.some(queue => queue.length)) for (const queue of queues) if (queue.length) out.push(queue.shift());
      return out;
    };
    const list = [...(cards || [])];
    return [...round(list.filter(isHard)), ...round(list.filter(card => !isHard(card)))];
  }

  const dayOf = at => new Date(at).toLocaleDateString('en-CA');
  // 睡前回顾：今天评过分的卡（按第一次评分的先后），不含已删除或暂停的卡。
  function bedtimeIds(data, at = Date.now()) {
    const today = dayOf(at), active = new Set((data?.cards || []).filter(card => card.status === 'active').map(card => card.id));
    const seen = new Set(), ids = [];
    const records = [...(data?.reviewRecords || [])].sort((a, b) => new Date(a.reviewedAt) - new Date(b.reviewedAt));
    for (const record of records) {
      if (!record?.cardId || seen.has(record.cardId) || !active.has(record.cardId)) continue;
      if (dayOf(new Date(record.reviewedAt).getTime()) !== today) continue;
      seen.add(record.cardId); ids.push(record.cardId);
    }
    return ids;
  }

  function segmentMinutes(settings = {}) {
    const value = Number(settings.reviewSegmentMinutes);
    return SEGMENT_CHOICES.includes(value) ? value : DEFAULT_SEGMENT;
  }
  // 段间休息：本段用时到了就休息；每 4 段长休息一次。index 是已经完成的段数（从 0 开始）。
  function segmentState(elapsedMs, minutes, index = 0) {
    if (!minutes) return { due: false, leftMs: Infinity, restMinutes: 0, long: false };
    const total = minutes * 60_000, long = (index + 1) % LONG_EVERY === 0;
    return { due: elapsedMs >= total, leftMs: Math.max(0, total - elapsedMs), restMinutes: long ? LONG_REST : SHORT_REST, long };
  }
  // 今天复习用掉的时间（各轮复习记下的用时之和）。
  function studiedTodayMs(data, at = Date.now()) {
    const today = dayOf(at);
    return Object.values(data?.reviewSessions || {}).filter(session => session?.day === today)
      .reduce((sum, session) => sum + Math.max(0, Number(session.elapsedMs) || 0), 0);
  }

  const api = { SOURCES, SEGMENT_CHOICES, DEFAULT_SEGMENT, DAILY_TARGET_MINUTES, isHard, markHard, clearHard, afterRating, hardFirst, interleave, bedtimeIds, segmentMinutes, segmentState, studiedTodayMs };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MemoKeepReviewRhythm = api;
})(globalThis);
