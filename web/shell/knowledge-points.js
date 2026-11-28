// 要点和复习的联动（design/prototype/gist-review-optin-20261109.md）。
// 要点默认只用来速览；用户在要点上点「加入复习」后，才变成知识点卡片，和其他卡片一起复习。
(function expose(root) {
  function createKnowledgePointFeatures({ state, config, actions, env }) {
    const points = () => root.MemoKeepKnowledgePoints;
    const data = () => state.persistence.data;
    // 笔记里每次刷新要点都会逐个查状态：按卡片数组建一次索引，数组换了（每次保存都会换）或长度变了就重建。
    let pointIndex = { cards: null, length: -1, byKey: new Map() };
    const indexPoints = cards => {
      const byKey = new Map();
      for (const card of cards) if (card.cardType === 'point' && card.pointKey && !byKey.has(card.pointKey)) byKey.set(card.pointKey, card);
      pointIndex = { cards, length: cards.length, byKey };
    };
    const cardOf = key => {
      const cards = data()?.cards || [];
      if (pointIndex.cards !== cards || pointIndex.length !== cards.length) indexPoints(cards);
      let hit = pointIndex.byKey.get(key);
      // 命中的卡片被原地改过（不再是这个要点）：重建一次索引再查。
      if (hit && (hit.cardType !== 'point' || hit.pointKey !== key)) { indexPoints(cards); hit = pointIndex.byKey.get(key); }
      return hit || null;
    };
    let recordIndex = { records: null, length: -1, byCard: new Map() };
    const recordsOf = cardId => {
      const records = data()?.reviewRecords || [];
      if (recordIndex.records !== records || recordIndex.length !== records.length) {
        const byCard = new Map();
        for (const record of records) { const list = byCard.get(record.cardId); if (list) list.push(record); else byCard.set(record.cardId, [record]); }
        recordIndex = { records, length: records.length, byCard };
      }
      return recordIndex.byCard.get(cardId) || [];
    };
    const changed = () => { env.window.dispatchEvent(new env.window.CustomEvent('memokeep-points-changed')); actions.renderToday?.(); };
    let pending = null;

    // 没有变化时不写数据；同时只跑一次。
    async function syncKnowledgePoints() {
      if (!points() || !data()?.documents || !data().cards) return false;
      if (pending) return pending;
      if (!points().planSync(data()).changed) return false;
      pending = env.application.persistence.transact(next => { points().applySync(next, { createCard: actions.createCard }); })
        .then(() => { env.window.dispatchEvent(new env.window.CustomEvent('memokeep-points-changed')); return true; }, () => false)
        .finally(() => { pending = null; });
      return pending;
    }

    // 笔记里正在编辑的内容先保存，知识点才能读到最新的要点。
    async function saveOpenNote(documentId) {
      const form = config.$('#inlineMarkdownNoteForm');
      if (form?.dataset.documentId !== documentId || !state.editor.activeNoteEditorHasChanges?.()) return;
      await state.editor.saveActiveNoteEditor?.();
    }

    function pointStatus(key) {
      const card = cardOf(key);
      const status = points()?.stateOf(card) || 'off';
      if (!card) return { status };
      const records = recordsOf(card.id);
      const last = records.reduce((a, b) => !a || new Date(b.reviewedAt) >= new Date(a.reviewedAt) ? b : a, null);
      return { status, card, reviews: Number(card.reviewCount) || 0, lastRating: last?.rating || null,
        // 新加入、还没复习的显示「今天」，而不是卡片列表里的「待开始」。
        due: status === 'on' ? (Number(card.dueAt) <= config.now() ? '今天' : actions.cardDueLabel(card, actions.cardStage(card))) : '' };
    }

    async function addPointToReview(documentId, key) {
      await saveOpenNote(documentId);
      let card = null;
      await env.application.persistence.transact(next => { card = points().optIn(next, documentId, key, { createCard: actions.createCard }); });
      changed();
      return card;
    }
    async function undoAddPoint(key) { await env.application.persistence.transact(next => points().optOut(next, key)); changed(); }
    async function setPointPaused(key, paused) {
      await env.application.persistence.transact(next => {
        const card = next.cards.find(item => item.cardType === 'point' && item.pointKey === key);
        if (card) Object.assign(card, { status: paused ? 'paused' : 'active', updatedAt: new Date(config.now()).toISOString() });
        if (card && !paused) delete card.pointOrphan;
      });
      changed();
    }
    // 一篇笔记的要点全部加入 / 暂停。
    async function setDocumentPoints(documentId, add) {
      await saveOpenNote(documentId);
      let count = 0;
      await env.application.persistence.transact(next => {
        const document = next.documents.find(item => item.id === documentId);
        for (const point of document ? points().pointsOfDocument(document) : []) {
          const card = next.cards.find(item => item.cardType === 'point' && item.pointKey === point.key);
          if (add) { if (points().stateOf(card) !== 'on') { points().optIn(next, documentId, point.key, { createCard: actions.createCard }); count++; } }
          else if (points().stateOf(card) === 'on') { card.status = 'paused'; count++; }
        }
      });
      changed();
      return count;
    }

    // 现在复习：只复习这一个（没到期就提前），单独一轮，不打断今天的复习。
    async function reviewPointNow(key) {
      const card = cardOf(key);
      if (!card) return;
      if (Number(card.dueAt) > config.now()) await env.application.persistence.transact(next => { const target = next.cards.find(item => item.id === card.id); if (target) target.dueAt = config.now(); });
      await env.application.operations.review.startReview(false, [card.id], { key: `point:${card.id}` });
    }
    function openPointInCards(key) {
      const card = cardOf(key);
      const runtime = env.application.cards.runtime;
      runtime.cardScope = { type: 'all', id: '' }; runtime.activeCardFilter = 'all'; runtime.activeCardKind = 'point'; runtime.activeCardLibraryFilter = 'all'; runtime.selectedCardTags.clear();
      const search = config.$('#cardSearch'); if (search) search.value = card?.question || '';
      actions.showView('cards');
      env.application.views.cards.render();
    }
    // 卡片列表 / 复习里的知识点：打开笔记并定位到它的标题，光标放在标题末尾。
    // 编辑器加载完后会在下一帧恢复标签页原来的滚动位置（新标签页回到顶部），上方图片也是异步加载、会把正文往下推，
    // 所以要等编辑器就绪、滚动恢复之后再定位，并在排版稳定前持续对准；用户自己滚动或操作后就不再干预。
    const nextFrame = () => new Promise(resolve => (env.window.requestAnimationFrame || (callback => env.setTimeout(callback, 16)))(resolve));
    async function openPointNote(card) {
      if (!card?.pointDocumentId) return false;
      if (await actions.openWorkspaceNote(card.pointDocumentId) === false) return false;
      const title = points().headingOf(card).replace(/\s+/g, ' ').trim();
      const findHeading = () => {
        const form = env.document.querySelector('#inlineMarkdownNoteForm');
        if (state.editor.editingMarkdownDocumentId !== card.pointDocumentId || !form || form.getAttribute('aria-busy') === 'true') return null;
        return [...env.document.querySelectorAll('#noteRichEditor .ql-editor > :is(h1, h2, h3, h4, h5, h6)')]
          .find(node => node.textContent.replace(/\s+/g, ' ').trim() === title) || null;
      };
      let heading = null;
      for (let attempt = 0; attempt < 200 && !heading; attempt++) {
        heading = findHeading();
        if (!heading) await new Promise(resolve => env.setTimeout(resolve, 50));
      }
      if (!heading) { actions.showToast?.('没有在笔记里找到这条要点的标题'); return false; }
      await nextFrame(); await nextFrame();
      if (!heading.isConnected) heading = findHeading() || heading;
      placeCaretAt(heading);
      pinHeading(heading);
      heading.animate?.([{ backgroundColor: 'color-mix(in srgb, var(--blue) 14%, transparent)' }, { backgroundColor: 'transparent' }], { duration: 1600 });
      return true;
    }
    function placeCaretAt(heading) {
      const Quill = env.window.Quill, quill = Quill?.find?.(env.document.querySelector('#noteRichEditor'));
      const blot = quill && Quill.find(heading);
      if (!blot || !quill.isEnabled?.()) return;
      try { quill.setSelection(quill.getIndex(blot) + Math.max(0, blot.length() - 1), 0, 'silent'); } catch { /* 选区只是辅助，定位不受影响 */ }
    }
    function pinHeading(heading) {
      const scroller = env.document.querySelector('#librariesView');
      const align = () => {
        if (!heading.isConnected) return stop();
        if (scroller) {
          const offset = heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
          scroller.scrollTop += offset - Math.max(0, (scroller.clientHeight - heading.offsetHeight) / 3);
        } else heading.scrollIntoView({ block: 'center' });
      };
      const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
      const observer = env.window.ResizeObserver ? new env.window.ResizeObserver(() => align()) : null;
      const timer = env.setTimeout(() => stop(), 3000);
      function stop() {
        observer?.disconnect(); env.clearTimeout?.(timer);
        for (const name of events) scroller?.removeEventListener(name, stop, true);
      }
      for (const name of events) scroller?.addEventListener(name, stop, { capture: true, passive: true });
      observer?.observe(heading.closest('.ql-editor') || heading);
      align();
    }
    async function setAutoAddGists(enabled) {
      await env.application.persistence.transact(next => { next.settings.autoAddGists = Boolean(enabled); });
      await syncKnowledgePoints();
      changed();
    }
    return { syncKnowledgePoints, pointStatus, addPointToReview, undoAddPoint, setPointPaused, setDocumentPoints, reviewPointNow, openPointInCards, openPointNote, setAutoAddGists };
  }
  Object.assign(root.MemoKeepShell ||= {}, { createKnowledgePointFeatures });
})(globalThis);
