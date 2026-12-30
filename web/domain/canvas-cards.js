// 来源、主题与题型彼此独立。画布问答卡沿用普通卡片的图片引用与复习记录。
(function expose(root) {
  'use strict';
  const formats = typeof module !== 'undefined' && module.exports ? require('./card-formats.js') : root.MemoKeepCardFormats;
  function sourceLookup(data = {}) {
    const items = new Set((data.items || []).filter(row => row.documentId).map(row => row.id));
    const books = new Set((data.cardNotebooks || []).filter(row => row.sourceDocumentId).map(row => row.id));
    return card => {
      if (card.canvasSource?.canvasId) return 'canvas';
      if (card.sourceAnchor?.documentId || card.pointDocumentId || card.sourceDocumentId || card.documentId ||
          card.source?.noteId || card.source?.documentId || card.inlineSource ||
          items.has(card.knowledgeItemId || card.itemId) || books.has(card.cardNotebookId)) return 'note';
      return 'manual';
    };
  }
  function topicFields(value, data) {
    if (value == null || value === '') return {};
    const cardFolderId = typeof value === 'string' && value.startsWith('folder:') && value.slice(7);
    if (!cardFolderId || !data.cardFolders?.some(row => row.id === cardFolderId)) {
      throw new Error('所选主题已删除或不可用，请重新选择');
    }
    return { cardFolderId };
  }
  // 只推荐现有卡片目录。同一画布上次选的主题优先，再按画布所在目录匹配。
  function topicOptions(data, info) {
    const alias = key => {
      const name = data.settings?.cardTopicNames?.[key];
      return typeof name === 'string' ? name.trim() : '';
    };
    const options = [{ value: '', label: alias('unfiled') || '未分类' }];
    const folder = info.layout?.organization?.folder || '';
    let match = '';
    const index = new Map((data.cardFolders || []).map(row => [row.id, row]));
    for (const row of index.values()) {
      const path = [];
      for (let item = row; item && path.length < 20; item = index.get(item.parentId)) {
        path.unshift(item);
      }
      const value = 'folder:' + row.id;
      if (folder && path.map(item => item.name).join('/') === folder && !match) match = value;
      const label = path.map(item => alias('folder:' + item.id) || item.name || '未命名').join(' / ');
      options.push({ value, label });
    }
    let recent;
    for (const c of data.cards || []) {
      if (c.canvasSource?.canvasId !== info.canvasId) continue;
      if (c.cardFolderId ? !index.has(c.cardFolderId) : c.knowledgeBaseId) continue;
      if (!recent || c.createdAt > recent.createdAt) recent = c;
    }
    const last = recent?.cardFolderId ? 'folder:' + recent.cardFolderId : '';
    const at = options.findIndex(o => o.value === (recent ? last : match));
    if (at > 0) options.unshift(...options.splice(at, 1));
    return options;
  }
  const snapshot = /!\[画布快照\]\(memokeep-image:\/\/([0-9a-f-]{36})(?:#w=\d+)?\)/i;
  const snapshotId = card => String(card?.answer || '').match(snapshot)?.[1] || '';
  const snapshotText = card => String(card?.answer || '').replace(snapshot, '').trim();
  function assertReplaceable(card) {
    if (card?.canvasSource?.tapes) throw new Error('胶带卡保留制卡时的快照，无法替换');
  }
  function replaceSnapshot(card, id) {
    assertReplaceable(card);
    return String(card?.answer || '').replace(snapshot, (match, oldId) => match.replace(oldId, id));
  }
  const snapshotAnswer = id => '![画布快照](memokeep-image://' + id + ')';
  // 圈选卡必须有图片，脑图的文字答案可以独立复习。替换旧快照始终只针对一张卡。
  function validateBatch(inputs) {
    if (!inputs.length || (inputs.length > 1 && inputs.some(row => row.cardId))) throw new Error('制卡内容无效');
    for (const { cardId, canvasSource, question, answer, dataUrl } of inputs) {
      if (!cardId && !question?.trim()) throw new Error('请填写卡片标题');
      if (canvasSource?.tapes !== undefined && (cardId || canvasSource.nodeId || !formats.validTapeMasks(canvasSource.tapes))) {
        throw new Error('胶带遮挡区域无效，请重新制卡');
      }
      const textOnly = !cardId && canvasSource?.nodeId && answer?.trim() && !dataUrl;
      if (!canvasSource?.canvasId || (!textOnly && !/^data:image\/png;base64,[a-zA-Z0-9+/]+=*$/.test(dataUrl))) {
        throw new Error('画布快照无效，请重新制卡');
      }
    }
  }
  // 题图与答案复用同一张快照。只认识单矩形的旧客户端默认遮住全图。
  function snapshotFields(canvasSource, imageId) {
    if (!canvasSource.tapes) return { cardType: 'qa', canvasSource };
    return {
      cardType: 'image-occlusion',
      imageOcclusion: { reference: 'memokeep-image://' + imageId, x: 0, y: 0, w: 1, h: 1 },
      canvasSource: structuredClone(canvasSource),
    };
  }
  function cardFields({ question, answer, topic }, imageId, data) {
    return {
      ...topicFields(topic, data), question: question.trim(),
      answer: [answer?.trim(), imageId && snapshotAnswer(imageId)].filter(Boolean).join('\n\n'),
    };
  }
  const api = { sourceLookup, sourceOf: (card, data) => sourceLookup(data)(card), topicFields, topicOptions,
    snapshotId, snapshotText, assertReplaceable, replaceSnapshot, snapshotAnswer, validateBatch, snapshotFields, cardFields };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MemoKeepCanvasCards = api;
})(globalThis);
