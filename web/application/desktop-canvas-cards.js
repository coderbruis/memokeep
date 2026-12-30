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
      return { missing, title, label: `画布 · ${title}${missing ? '（已删除）' : ''}`,
        locateLabel: source.tapes ? '回到原题' : source.nodeId ? '定位原节点' : '定位原图' };
    }

    async function snapshot(card) {
      const id = domain.snapshotId(card);
      if (!id) return null;
      return (await desktop?.readNoteImage?.(id))?.dataUrl || null;
    }

    function offerComparison(card, host, compare) {
      if (card.canvasSource.nodeId || card.canvasSource.tapes || !root.MemoKeepCanvas?.cardChanged) return;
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

    async function saveImage(dataUrl) {
      if (!desktop?.saveNoteImage) throw new Error('当前环境不支持保存快照，请使用桌面客户端');
      const bytes = Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(',') + 1)), char => char.charCodeAt(0));
      const image = await desktop.saveNoteImage({ bytes, name: '画布快照.png', mimeType: 'image/png' });
      if (!image?.id) throw new Error('快照文件保存失败，请重试');
      return image.id;
    }

    async function saveBatch(inputs) {
      domain.validateBatch(inputs);
      if (inputs[0].cardId) domain.assertReplaceable(state.cards.byId(inputs[0].cardId));
      const imageIds = [], savedIds = [];
      let oldId;
      try {
        for (const { dataUrl } of inputs) imageIds.push(dataUrl ? await saveImage(dataUrl) : null);
        await persistence.transact(data => {
          const { canvasSource, cardId } = inputs[0];
          if (cardId) {
            const card = data.cards.find(item => item.id === cardId);
            if (card?.canvasSource?.canvasId !== canvasSource.canvasId ||
                (card.canvasSource.generation != null && card.canvasSource.generation !== canvasSource.generation)) {
              throw new Error('卡片已删除或来源已改变');
            }
            oldId = domain.snapshotId(card);
            if (!oldId) throw new Error('原快照已移除，请重新制卡');
            // 保留用户补充的答案、图片宽度和学习记录。
            card.answer = domain.replaceSnapshot(card, imageIds[0]);
            card.canvasSource = canvasSource;
            card.updatedAt = new Date(config.now()).toISOString();
            savedIds.push(card.id);
          } else {
            const rows = inputs.map((input, index) => {
              const card = actions.createCard(domain.cardFields(input, imageIds[index], data));
              savedIds.push(card.id);
              return { ...card, ...domain.snapshotFields(input.canvasSource, imageIds[index]) };
            });
            data.cards.unshift(...rows);
          }
        });
      } catch (error) {
        const staged = imageIds.filter(Boolean);
        if (staged.length) await actions.deleteUnreferencedNoteImageFiles(staged).catch(() => {});
        throw error;
      }
      if (oldId) await actions.deleteUnreferencedNoteImageFiles([oldId]).catch(() => {});
      actions.renderAll();
      return savedIds.map(id => state.cards.byId(id));
    }

    async function open(card) {
      const current = state.cards.byId(card.id);
      if (!current) throw new Error('卡片已不存在');
      actions.showView('cards');
      application.views.cardDetail.openCardDetail(current);
    }
    return { list: () => state.cards.all, topics: info => domain.topicOptions(state.read(), info),
      save: async input => (await saveBatch([input]))[0], saveBatch, snapshot, open, describe, offerComparison };
  }
  const api = { createDesktopCanvasCards };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root.MemoKeepApplication ||= {}, api);
})(globalThis);
