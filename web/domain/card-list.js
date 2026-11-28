(function expose(root) {
  function selectCardList({ cards, query, stage, libraryId, sort, stageOf, sourceLabel, matchesTags, kind = 'all', extra = null, historyOf = null }) {
    const matching = cards.filter(card => {
      // 「知识点」是来源筛选，不是复习阶段。
      const inScope = (stage === 'all' || (stage === 'point' ? card.cardType === 'point' : stageOf(card) === stage))
        && (libraryId === 'all' || card.knowledgeBaseId === libraryId) && matchesTags(card)
        // 类型：知识点（来自笔记要点）/ 普通卡片。
        && (kind === 'all' || (kind === 'point') === (card.cardType === 'point'));
      if (!inScope) return false;
      if (query !== '') {
        const searchable = `${card.question} ${card.answer} ${sourceLabel(card)} ${(card.tags || []).join(' ')}`.toLowerCase();
        if (!searchable.includes(query)) return false;
      }
      return !extra || extra(card);
    });
    // 复习次数最多 / 忘记次数最多（design/prototype/review-count-20261126.html）：次数相同按另一项，再按最新修改。
    if ((sort === 'reviews' || sort === 'lapses') && historyOf) {
      const stats = new Map(matching.map(card => [card.id, historyOf(card)]));
      const updated = card => Date.parse(card.updatedAt) || 0;
      const [primary, secondary] = sort === 'reviews' ? ['count', 'lapses'] : ['lapses', 'count'];
      return matching.sort((a, b) => {
        const x = stats.get(a.id), y = stats.get(b.id);
        return (y[primary] - x[primary]) || (y[secondary] - x[secondary]) || (updated(b) - updated(a));
      });
    }
    const time = card => sort === 'due' ? Number(card.dueAt) : Date.parse(sort === 'created' ? card.createdAt : card.updatedAt) || 0;
    return matching.sort((a, b) => sort === 'due' ? time(a) - time(b) : time(b) - time(a));
  }
  const api = { selectCardList };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root.MemoKeepDomain ||= {}, api);
})(globalThis);
