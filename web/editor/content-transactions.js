(function expose(root) {
  const merge = typeof module !== 'undefined' && module.exports ? require('../state-merge.js').mergeWindowData : root.mergeWindowData;
  function createNoteContentTransaction({ state, session, services, view }) {
    let lastInput;
    async function persistSnapshot(value) {
      if (!value) return;
      const input = structuredClone(value);
      const libraryId = session.libraryId, notebookId = session.notebookId;
      const draft = services.draft(session.target?.id);
      const targetId = session.target?.id;
      let target, previousRichImageIds;
      await (services.transactNote || services.transact)(data => {
        const currentDocument = [...data.documents, ...data.cardDocuments].find(doc => doc.id === targetId);
        target = currentDocument || draft?.draftDocument && structuredClone(draft.draftDocument);
        if (targetId && !target) throw new Error('笔记已删除，请复制保留当前修改。');
        // Read the committed document before mutating its copy-on-write draft.
        const previousVersion = currentDocument && services.versionFromDocument(services.documentById(targetId));
        let snapshot = input;
        // A previous save may have merged another window's edits without replacing
        // the open editor. Only changes since that editor input belong to this save.
        if (currentDocument && lastInput) {
          const latest = { ...lastInput, ...previousVersion };
          if (!notebookId) latest.tagIds = services.normalizeTagIds(currentDocument.tagIds || []);
          snapshot = merge(lastInput, input, latest);
        }
        if (snapshot.editorMode === 'card') {
          const error = services.validateQuestions(target?.id, snapshot.content, data);
          if (error) throw new Error(error);
        }
        previousRichImageIds = services.imageIdsFromContent(target?.metadata?.noteContent);
        const parsedCards = snapshot.editorMode === 'card' ? services.parseCards(snapshot.content) : [];
        const timestamp = new Date().toISOString();
        if (currentDocument) {
          if (!services.snapshotsMatch(previousVersion, snapshot, false)) {
            const existingVersions = Array.isArray(target.metadata?.versions) ? target.metadata.versions : [];
            target.metadata = {
              ...(target.metadata || {}),
              versions: [previousVersion, ...existingVersions.filter(version => !services.snapshotsMatch(version, previousVersion, false))]
                .slice(0, services.versionLimit)
            };
          }
          Object.assign(target, {
            title: snapshot.title,
            content: snapshot.content,
            sourceType: 'manual-markdown',
            updatedAt: timestamp
          });
        } else {
          target = {
            id: draft?.id || services.uid(),
            knowledgeBaseId: libraryId,
            title: snapshot.title,
            sourceType: 'manual-markdown',
            sourceFileName: null,
            content: snapshot.content,
            metadata: {},
            createdAt: timestamp,
            updatedAt: timestamp
          };
          if (draft?.draftNotebook) {
            data.cardDocuments.push(target);
            data.cardNotebooks.push({ ...draft.draftNotebook, name: snapshot.title });
          } else data.documents.push(target);
        }

        if (!notebookId) target.tagIds = services.normalizeTagIds(snapshot.tagIds);
        target.metadata = {
          ...(target.metadata || {}),
          size: new TextEncoder().encode(`${snapshot.content}${snapshot.noteContent}`).length,
          inlineCardCount: parsedCards.length,
          editorMode: snapshot.editorMode,
          noteContent: snapshot.noteContent,
          noteContentInitialized: snapshot.noteContentInitialized,
          inlineTagRows: structuredClone(snapshot.inlineTagRows || [])
        };
        const ownNotebook = data.cardDocuments.some(doc => doc.id === target.id)
          ? data.cardNotebooks.find(note => note.sourceDocumentId === target.id) : null;
        if (ownNotebook) ownNotebook.name = snapshot.title;
        services.syncInlineCards(target, parsedCards, data);
        services.syncCardSources?.(data, target);
      });
      session.target = target;
      if (draft) { delete draft.draftDocument; delete draft.draftNotebook; delete draft.draftBaseline; draft.dirty = false; }
      session.target = services.documentById(session.target.id) || session.target;
      lastInput = input;
      session.richContent = input.noteContent;
      const richImagesToClean = [...previousRichImageIds, ...session.imageIds];
      session.imageIds.clear();
      if (richImagesToClean.length) {
        try {
          await services.deleteImages(richImagesToClean);
        } catch (error) {
          if (services.isCurrent()) view.notify(`笔记已保存，但图片清理失败：${error.message}`, true);
        }
      }

      if (services.isCurrent()) {
        const tab = session.tabs.find(tab => tab.id === session.activeId);
        if (tab) tab.id = session.target.id;
        session.activeId = session.target.id;
        view.setDocumentId(session.target.id);
        session.savedSnapshot = { ...input };
        view.refreshSaveState();
        view.renderVersionMenu();
        if (session.target.title !== input.title || session.target.content !== input.content ||
            session.target.metadata?.noteContent !== input.noteContent) view.onMergedChange?.();
      }
      view.renderSidebar();
      view.renderCards();
    }
    return { persist: persistSnapshot };
  }
  const api = { createNoteContentTransaction };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else Object.assign(root.MemoKeepEditor ||= {}, api);
})(globalThis);
