// 选区快照是卡片自己的图片附件，随卡片备份、回收，不依赖原画布的资源寿命。
(function expose(root) {
  function createDesktopCanvasCards(application, { actions, config }, domain) {
    const { state, persistence } = application;
    const { desktop } = config;

    function describe(card) {
      const source = card.canvasSource;
      const info = root.MemoKeepCanvas?.cardCanvasInfo?.(source.canvasId);
      const missing = info === null || (info?.generation != null && source.generation != null && info.generation !== source.generation);
      const title = (!missing && info?.title) || source.title || '未命名画布';
      return { missing, title, label: `画布 · ${title}${missing ? '（已删除）' : ''}` };
    }

    async function snapshot(card) {
      const id = domain.snapshotId(card);
      if (!id) return null;
      return (await desktop?.readNoteImage?.(id))?.dataUrl || null;
    }

    function offerComparison(card, host, compare) {
      if (!root.MemoKeepCanvas?.cardChanged) return;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary';
      button.textContent = '选区有改动 · 对比快照';
      button.addEventListener('click', compare);
      // 容器可能已翻到下一题，异步检查只替换本次渲染留下的占位。
      const slot = document.createComment('canvas');
      host.append(slot);
      root.MemoKeepCanvas.cardChanged(card.canvasSource).then(changed => {
        if (changed && slot.isConnected) slot.replaceWith(button);
      }).catch(() => {}); // 原图暂不可用时仍可正常看答案和评分。
    }

    async function save({ question, dataUrl, canvasSource, topic, cardId }) {
      if (!desktop?.saveNoteImage) throw new Error('当前环境不支持保存快照，请使用桌面客户端');
      if (!cardId && !question?.trim()) throw new Error('请填写卡片标题');
      if (!canvasSource?.canvasId || !dataUrl?.startsWith('data:image/png;base64,')) throw new Error('选区快照无效，请重新圈选');
      const bytes = Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(',') + 1)), char => char.charCodeAt(0));
      const image = await desktop.saveNoteImage({ bytes, name: '画布快照.png', mimeType: 'image/png' });
      let oldId, savedId;
      try {
        await persistence.transact(data => {
          if (cardId) {
            const card = data.cards.find(item => item.id === cardId);
            if (card?.canvasSource?.canvasId !== canvasSource.canvasId ||
                (card.canvasSource.generation != null && card.canvasSource.generation !== canvasSource.generation)) {
              throw new Error('卡片已删除或来源已改变');
            }
            oldId = domain.snapshotId(card);
            if (!oldId) throw new Error('原快照已移除，请重新制卡');
            // 保留用户补充的答案、图片宽度和学习记录。
            card.answer = domain.replaceSnapshot(card, image.id);
            card.canvasSource = canvasSource;
            card.updatedAt = new Date(config.now()).toISOString();
            savedId = card.id;
          } else {
            const fields = domain.topicFields(topic, data);
            const card = actions.createCard({ ...fields, question: question.trim(), answer: domain.snapshotAnswer(image.id) });
            data.cards.unshift({ ...card, cardType: 'qa', canvasSource });
            savedId = card.id;
          }
        });
      } catch (error) {
        await actions.deleteUnreferencedNoteImageFiles([image.id]).catch(() => {});
        throw error;
      }
      if (oldId) await actions.deleteUnreferencedNoteImageFiles([oldId]).catch(() => {});
      actions.renderAll();
      return state.cards.byId(savedId);
    }

    async function open(card) {
      const current = state.cards.byId(card.id);
      if (!current) throw new Error('卡片已不存在');
      actions.showView('cards');
      application.views.cardDetail.openCardDetail(current);
    }
    return { list: () => state.cards.all, topics: info => domain.topicOptions(state.read(), info), save, snapshot, open, describe, offerComparison };
  }
  const api = { createDesktopCanvasCards };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root.MemoKeepApplication ||= {}, api);
})(globalThis);
