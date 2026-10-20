// 来源、主题与题型彼此独立。画布问答卡沿用普通卡片的图片引用与复习记录。
(function expose(root) {
  'use strict';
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
  const replaceSnapshot = (card, id) => String(card?.answer || '').replace(snapshot, (match, oldId) => match.replace(oldId, id));
  const api = { sourceLookup, sourceOf: (card, data) => sourceLookup(data)(card), topicFields, topicOptions,
    snapshotId, snapshotText, replaceSnapshot, snapshotAnswer: id => '![画布快照](memokeep-image://' + id + ')' };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MemoKeepCanvasCards = api;
})(globalThis);
