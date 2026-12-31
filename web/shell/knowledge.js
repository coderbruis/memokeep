(function expose(root) {
  function createKnowledge({ state, config, actions, env }) {
    let locateHighlightTimer = null, sidebarTreeOwner = null, sidebarTreeKey = null;

    function currentSidebarNote() {
      if (config.isNoteWindow || !state.persistence.applicationDataReady || state.editor.editingCardNotebookId
        || config.$('#librariesView')?.classList.contains('hidden')) return null;
      const document = state.persistence.data.documents.find(item => item.id === state.editor.editingMarkdownDocumentId);
      return document && state.persistence.data.knowledgeBases.some(library => library.id === document.knowledgeBaseId) ? document : null;
    }

    function syncLocateCurrentNoteButton() {
      const button = config.$('#locateCurrentNoteButton'); if (!button) return;
      const document = currentSidebarNote();
      button.disabled = !document || Boolean(state.knowledge.renamingTreeItem);
      button.title = state.knowledge.renamingTreeItem ? '请先完成重命名'
        : document ? `定位到：${env.MemoKeepDirectoryTree.label(state.persistence.data.knowledgeBases, document.knowledgeBaseId)} / ${document.title}`
          : '打开已保存的知识库笔记后可定位';
    }

    function locateCurrentNote() {
      const document = currentSidebarNote();
      if (!document || state.knowledge.renamingTreeItem) { syncLocateCurrentNoteButton(); return false; }
      const libraries = state.persistence.data.knowledgeBases;
      env.MemoKeepDirectoryTree.ancestors(libraries, document.knowledgeBaseId).forEach(library => state.knowledge.collapsedLibraryIds.delete(library.id));
      // A locate request opens just this path, including before the initial tree render.
      state.knowledge.startCollapsedApplied = true;
      state.knowledge.knowledgeTreeCollapsed = false;
      state.knowledge.selectedLibraryId = document.knowledgeBaseId;
      env.selectedNoteTagId = null;
      const locatedTab = env.openNoteTabs?.find(item => item.id === document.id);
      if (locatedTab) locatedTab.sourceNoteTagId = null;
      actions.saveCollapsedLibraryIds();
      env.localStorage.setItem('memokeep-knowledge-tree-collapsed', 'false');
      if (state.shell.sidebarCollapsed) {
        state.shell.sidebarCollapsed = false;
        env.localStorage.setItem(config.SIDEBAR_COLLAPSED_KEY, 'false');
        actions.applySidebarCollapsedState();
      }
      actions.renderSidebarKnowledgeTree();
      const target = Array.from(config.$('#knowledgeTree').querySelectorAll('[data-tree-document]'))
        .find(button => button.dataset.treeDocument === document.id);
      const nav = config.$('.shell > header > nav');
      if (!target || !nav) return false;
      const bounds = target.getBoundingClientRect(), viewport = nav.getBoundingClientRect();
      nav.scrollTo({ top: Math.max(0, nav.scrollTop + bounds.top - viewport.top - (nav.clientHeight - bounds.height) / 2), behavior: 'instant' });
      target.classList.add('is-locate-target');
      env.clearTimeout(locateHighlightTimer);
      locateHighlightTimer = env.setTimeout(() => target.classList.remove('is-locate-target'), 1800);
      return true;
    }

    function loadCollapsedLibraryIds() {
      try {
        const storedIds = JSON.parse(env.localStorage.getItem(config.COLLAPSED_LIBRARIES_KEY) || '[]');
        return Array.isArray(storedIds) ? storedIds : [];
      } catch {
        return [];
      }
    }

    function saveCollapsedLibraryIds() {
      env.localStorage.setItem(config.COLLAPSED_LIBRARIES_KEY, JSON.stringify([...state.knowledge.collapsedLibraryIds]));
    }

    // 打开知识库时目录都先收起（笔记不默认展开）；只展开当前打开的那篇笔记所在的目录。
    function collapseAllDirectories() {
      const libraries = state.persistence.data?.knowledgeBases || [];
      const collapsed = new Set(libraries.map(library => library.id));
      const active = actions.documentById?.(state.editor.editingMarkdownDocumentId);
      if (active?.knowledgeBaseId) {
        collapsed.delete(active.knowledgeBaseId);
        env.MemoKeepDirectoryTree.ancestors(libraries, active.knowledgeBaseId).forEach(parent => collapsed.delete(parent.id));
      }
      state.knowledge.collapsedLibraryIds = collapsed;
      saveCollapsedLibraryIds();
    }

    function cardLibraryLabel(card) { return env.application.state.knowledge.libraryById(card.knowledgeBaseId)?.name || '未分类'; }

    // 侧栏笔记树用 Remix 图标（sidebar-icons.css）；txt、csv 等仍用带后缀字样的图标，好区分类型。
    const treeFileIcon = document => { const files = (env.window || globalThis).MemoKeepNoteFiles; return !files || files.of(document)?.id === 'md'
      ? '<svg class="note-file-icon tree-kind-icon ri-icon" aria-hidden="true"><use href="#ri-doc"></use></svg>'
      : env.noteFileIcon(document, "tree-kind-icon"); };
    function renderSidebarKnowledgeTree() {
      env.renderSidebarNoteTags();
      const group = config.$('.knowledge-nav-group');
      group?.classList.toggle('collapsed', state.knowledge.knowledgeTreeCollapsed);
      const tree = config.$('#knowledgeTree'); if (!tree) return;
      // 应用打开后第一次画目录：先全部收起。
      if (!state.knowledge.startCollapsedApplied && state.persistence.applicationDataReady) { state.knowledge.startCollapsedApplied = true; collapseAllDirectories(); }
      env.updateSidebarDirectoryToggle();
      if (state.knowledge.knowledgeTreeCollapsed) { tree.replaceChildren(); sidebarTreeKey = null; actions.syncSidebarSelection(); return; }
      const drafts = (env.openNoteTabs || []).map(tab => tab.draftDocument).filter(doc => doc?.knowledgeBaseId && !state.persistence.data.documents.some(saved => saved.id === doc.id));
      // Body/history edits and selection changes do not change the directory's DOM.
      const treeKey = JSON.stringify([state.persistence.data.knowledgeBases,
        state.persistence.data.documents.map(doc => [doc.id, doc.knowledgeBaseId, doc.title, doc.sourceType, doc.sourceFileName, doc.metadata?.fileType, doc.metadata?.editorMode]),
        [...state.knowledge.collapsedLibraryIds].sort(), state.knowledge.renamingTreeItem || null, state.knowledge.creatingFolder || null, drafts.map(doc => doc.id)]);
      if (sidebarTreeOwner === tree && sidebarTreeKey === treeKey) { actions.syncSidebarSelection(); return; }
      const documentsByLibrary = new Map();
      // 刚新建、还没保存的笔记也排在所在目录最前面，灰字显示，标题跟着编辑器同步。
      for (const doc of drafts) {
        if (!documentsByLibrary.has(doc.knowledgeBaseId)) documentsByLibrary.set(doc.knowledgeBaseId, []);
        documentsByLibrary.get(doc.knowledgeBaseId).push(doc);
      }
      for (const doc of state.persistence.data.documents) {
        if (!documentsByLibrary.has(doc.knowledgeBaseId)) documentsByLibrary.set(doc.knowledgeBaseId, []);
        documentsByLibrary.get(doc.knowledgeBaseId).push(doc);
      }
      const creating = state.knowledge.creatingFolder;
      const rows = env.MemoKeepDirectoryTree.entries(state.persistence.data.knowledgeBases).map(({ item: library, depth, parents }) => {
        if (parents.some(parent => state.knowledge.collapsedLibraryIds.has(parent.id))) return '';
        const isCollapsed = state.knowledge.collapsedLibraryIds.has(library.id);
        const documents = isCollapsed ? [] : documentsByLibrary.get(library.id) || [];
        const isRenamingLibrary = state.knowledge.renamingTreeItem?.type === 'library'
        && state.knowledge.renamingTreeItem.id === library.id;

        const documentRows = documents.map(document => {
          const isRenamingDocument = state.knowledge.renamingTreeItem?.type === 'document'
          && state.knowledge.renamingTreeItem.id === document.id;
          const documentLabel = isRenamingDocument
          ? `<span class="tree-rename-field">${treeFileIcon(document)}<input class="tree-rename-input" data-tree-rename-type="document" data-tree-rename-id="${document.id}" maxlength="100" spellcheck="false" autocomplete="off" value="${actions.escapeHtml(document.title)}" aria-label="重命名笔记"></span>`
          : `<button class="tree-document${drafts.includes(document) ? ' is-draft' : ''}" data-tree-document="${document.id}">${treeFileIcon(document)}<span class="tree-label-text">${actions.escapeHtml(document.title)}</span></button>`;

          return `
        <div class="tree-document-row">
          ${documentLabel}
          <button class="tree-more" data-tree-menu-button="document" data-tree-menu-id="${document.id}" aria-haspopup="menu" aria-expanded="false" aria-label="${actions.escapeHtml(document.title)}的更多操作">•••</button>
          <div class="tree-item-menu" data-document-menu popover="auto" role="menu" aria-label="笔记操作"></div>
        </div>`;
        }).join('');

        const libraryLabel = isRenamingLibrary
        ? `<input class="tree-rename-input" data-tree-rename-type="library" data-tree-rename-id="${library.id}" maxlength="50" spellcheck="false" autocomplete="off" value="${actions.escapeHtml(library.name)}" aria-label="重命名知识库">`
        : `<button class="tree-library" data-tree-library="${library.id}" aria-expanded="${!isCollapsed}"><span class="tree-label-text">${actions.escapeHtml(library.name)}</span></button>`;

        return `
      <div class="tree-library-group ${parents.some(parent => state.knowledge.collapsedLibraryIds.has(parent.id)) ? 'hidden' : ''}" data-tree-library-group="${library.id}" style="--tree-depth:${depth - 1}">
        <div class="tree-library-row">
          <button class="tree-library-toggle ${isCollapsed ? 'collapsed' : ''}" data-tree-toggle-library="${library.id}" aria-expanded="${!isCollapsed}" aria-label="${isCollapsed ? '展开' : '收起'}${actions.escapeHtml(library.name)}中的笔记">⌄</button>
          ${libraryLabel}
          ${isRenamingLibrary ? '' : `<span class="tree-quick-add"><button type="button" data-tree-quick="folder" data-tree-target-id="${library.id}" ${depth >= env.MemoKeepDirectoryTree.MAX_DEPTH ? 'disabled title="最多 5 层，已达上限"' : `title="在「${actions.escapeHtml(library.name)}」里新建目录"`} aria-label="在${actions.escapeHtml(library.name)}里新建目录"><svg aria-hidden="true"><use href="#icon-folder-plus"></use></svg></button><button type="button" data-tree-quick="note" data-tree-target-id="${library.id}" title="在「${actions.escapeHtml(library.name)}」里新建笔记" aria-label="在${actions.escapeHtml(library.name)}里新建笔记"><svg aria-hidden="true"><use href="#icon-file-plus-2"></use></svg></button></span>`}
          <button class="tree-more" data-tree-menu-button="library" data-tree-menu-id="${library.id}" aria-haspopup="menu" aria-expanded="false" aria-label="${actions.escapeHtml(library.name)}的更多操作">•••</button>
          <div class="tree-item-menu" popover="auto" role="menu" aria-label="知识库操作">
            <button role="menuitem" data-tree-action="overview" data-tree-target-type="library" data-tree-target-id="${library.id}"><svg aria-hidden="true"><use href="#icon-book-open"></use></svg><span>查看目录概览</span></button>
            <div class="tree-menu-separator" role="separator"></div>
            <button data-tree-action="rename" data-tree-target-type="library" data-tree-target-id="${library.id}"><svg aria-hidden="true"><use href="#icon-pencil"></use></svg><span>重命名</span></button>
            <button role="menuitem" data-tree-action="copy" data-tree-target-type="library" data-tree-target-id="${library.id}"><svg aria-hidden="true"><use href="#icon-folder"></use></svg><span>复制知识库</span></button>
            <button role="menuitem" data-tree-action="export" data-tree-target-type="library" data-tree-target-id="${library.id}"><svg aria-hidden="true"><use href="#icon-file-text"></use></svg><span>导出笔记</span><small class="tree-menu-hint">含子目录</small></button>
            <div class="tree-menu-separator" role="separator"></div>
            <button class="danger" data-tree-action="delete" data-tree-target-type="library" data-tree-target-id="${library.id}"><svg aria-hidden="true"><use href="#icon-trash"></use></svg><span>删除目录</span></button>
          </div>
        </div>
        <div class="tree-document-list ${isCollapsed ? 'hidden' : ''}">${documentRows}</div>
      </div>${creating?.parentId === library.id ? inlineFolderRow(depth) : ''}`;
      }).join('');
      tree.innerHTML = (creating && !creating.parentId ? inlineFolderRow(0) : '') + (rows || (creating ? '' : '<p class="knowledge-tree-empty">还没有知识库</p>'));
      sidebarTreeOwner = tree; sidebarTreeKey = treeKey;
      actions.syncSidebarSelection();

      if (creating) {
        const input = tree.querySelector('.tree-create-input');
        if (input && env.document.activeElement !== input) { input.value = creating.draft; input.focus({ preventScroll: true }); if (creating.selectAll) { input.select(); creating.selectAll = false; } input.scrollIntoView?.({ block: 'nearest' }); }
      }

      if (state.knowledge.renamingTreeItem) {
        env.queueMicrotask(() => {
          const input = tree.querySelector('.tree-rename-input');
          input?.focus();
          input?.select();
        });
      }
    }

    function renderLibraries() {
      env.disposeNoteDirectory();
      const newNoteButton = config.$('#newNoteBtn');
      config.$('.knowledge-page-actions').append(newNoteButton);
      config.$('#librariesView').classList.toggle('note-directory-view', Boolean(env.selectedNoteTagId || env.application.state.knowledge.libraryById(state.knowledge.selectedLibraryId)) && !state.editor.editingMarkdownDocumentId && !config.isNoteWindow);
      actions.syncSidebarSelection();
      env.application.views.tabs.renderNoteTabs();
      config.$('#librariesView').classList.toggle('editing-note', Boolean(state.editor.editingMarkdownDocumentId));
      config.$('#librariesView').classList.toggle('editing-card-note', Boolean(state.editor.editingMarkdownDocumentId)
      && actions.documentById(state.editor.editingMarkdownDocumentId)?.metadata?.editorMode !== 'note'
      && !env.MemoKeepNoteFiles.isText(actions.documentById(state.editor.editingMarkdownDocumentId)));
      if (config.isNoteWindow && !state.editor.editingMarkdownDocumentId) {
        config.$('#libraryContent').innerHTML = '<div class="empty-state note-window-empty" role="status"><h2>没有打开的笔记</h2></div>';
        return;
      }
      if (!state.editor.editingMarkdownDocumentId && env.selectedNoteTagId) { env.renderNoteTagDirectory(newNoteButton); return; }
      const library = env.application.state.knowledge.libraryById(state.knowledge.selectedLibraryId);
      newNoteButton.disabled = !library;
      newNoteButton.title = library ? `在“${library.name}”中新建笔记` : '请先创建知识库';
      if (state.editor.editingCardNotebookId && state.editor.editingMarkdownDocumentId) {
        const document = actions.documentById(state.editor.editingMarkdownDocumentId);
        if (document) {
          config.$('#libraryContent').innerHTML = actions.renderInlineMarkdownEditor(library, document);
          actions.bindInlineMarkdownEditor(document);
          return;
        }
      }
      if (!library) {
        // 已经有知识库、只是没选中（例如选中的刚被删掉）时，不要说「暂无知识库」
        const hasLibraries = Boolean(state.persistence?.data?.knowledgeBases?.length);
        config.$('#libraryContent').innerHTML = hasLibraries
          ? '<div class="empty-state"><span>⌁</span><h2>从左侧选择一个知识库</h2><button class="primary" id="emptyCreateBtn">新建知识库</button></div>'
          : '<div class="empty-state"><span>⌁</span><h2>暂无知识库</h2><button class="primary" id="emptyCreateBtn">新建知识库</button></div>';
        config.$('#emptyCreateBtn').onclick = actions.openLibraryDialog;
        return;
      }
      if (state.editor.editingMarkdownDocumentId) {
        const document = state.editor.editingMarkdownDocumentId === 'new' ? null : actions.documentById(state.editor.editingMarkdownDocumentId);
        config.$('#libraryContent').innerHTML = actions.renderInlineMarkdownEditor(library, document);
        actions.bindInlineMarkdownEditor(document);
        return;
      }
      // 目录页列出这个目录和所有子目录里的笔记；只放子目录、自己没有笔记的上级目录也能看到内容。
      const subtree = env.MemoKeepDirectoryTree.subtreeIds(state.persistence.data.knowledgeBases, library.id);
      const docs = state.persistence.data.documents.filter(doc => subtree.has(doc.knowledgeBaseId));
      const items = state.persistence.data.items.filter(item => item.knowledgeBaseId === library.id);
      const isStructured = library.type === 'vocabulary' || library.type === 'sentences';
      const structuredItems = isStructured && items.length
      ? `<section class="structured-content-section"><h3>结构化内容</h3>${actions.renderItemTable(items)}</section>`
      : '';
      config.$('#libraryContent').innerHTML = env.renderNoteDirectory(library, docs, items, structuredItems);
      config.$('.note-directory-header-actions').prepend(newNoteButton);
      env.mountNoteDirectory(library, docs);
    }

    function startDocumentListRename(documentId) {
      const document = actions.documentById(documentId);
      const row = config.$(`[data-document-row="${documentId}"]`);
      const heading = row?.querySelector('.document-summary h3');
      if (!document || !heading) return;
      const input = env.window.document.createElement('input');
      input.className = 'document-rename-input';
      input.value = document.title;
      input.maxLength = 100;
      input.spellcheck = false;
      input.autocomplete = 'off';
      input.setAttribute('aria-label', '重命名笔记');
      heading.replaceWith(input);
      row.classList.add('is-renaming');
      let settled = false;
      const finish = async (saveRename, fromBlur = false) => {
        if (settled) return;
        const nextName = input.value.trim();
        if (saveRename && !nextName) {
          if (fromBlur) {
            settled = true;
            actions.renderLibraries();
            return;
          }
          actions.showToast('笔记名称不能为空', true);
          input.focus();
          return;
        }
        settled = true;
        if (!saveRename || nextName === document.title) {
          actions.renderLibraries();
          return;
        }
        input.dataset.treeRenameType = 'document';
        input.dataset.treeRenameId = documentId;
        await actions.commitTreeRename(input);
      };
      const footer = row.classList.contains('note-directory-card') ? row.querySelector('.note-directory-card-footer') : null;
      if (footer) {
        footer.innerHTML = '<div class="document-rename-actions"><button type="button" class="document-rename-cancel">取消</button><button type="button" class="document-rename-save">保存</button></div>';
        footer.querySelector('.document-rename-cancel').onmousedown = event => { event.preventDefault(); event.stopPropagation(); finish(false); };
        footer.querySelector('.document-rename-save').onmousedown = event => { event.preventDefault(); event.stopPropagation(); finish(true); };
      }
      input.onkeydown = event => {
        if (event.key === 'Enter') { event.preventDefault(); finish(true); }
        if (event.key === 'Escape') { event.preventDefault(); finish(false); }
      };
      input.onblur = () => finish(true, true);
      input.focus();
      input.select();
    }

    function renderItemTable(items) {
      return `<div class="table-actions"><button class="primary small" id="addSelectedItemsBtn">将选中内容加入记忆</button><span class="hint">可批量选择单词或语句</span></div><table class="item-table"><thead><tr><th><input id="selectAllItems" type="checkbox"></th><th>原文 / 单词</th><th>释义 / 译文</th><th>例句</th><th>状态</th></tr></thead><tbody>${items.map(item => { const added = state.persistence.data.cards.some(card => card.knowledgeItemId === item.id); return `<tr><td><input class="item-check" type="checkbox" value="${item.id}" ${added ? 'disabled' : ''}></td><td>${actions.escapeHtml(item.frontText)}</td><td>${actions.escapeHtml(item.backText)}</td><td>${actions.escapeHtml(item.example || '—')}</td><td><span class="tag">${added ? '已加入' : '未加入'}</span></td></tr>`; }).join('')}</tbody></table>${items.length ? '' : '<div class="empty">当前知识库还没有结构化内容。</div>'}`;
    }

    // 侧栏里直接起名新建目录（design/prototype/new-folder-a-20261208.html 方案 A）：
    // 树里冒出一行输入框，名字先填好「未命名目录」并全选；回车或点别处建好，Esc 或名字为空取消；
    // 手动输入重名时输入框描红并浮出提示。建好后留在原地，新目录轻闪一下。
    const INLINE_FOLDER_NAME = '未命名目录';
    function inlineFolderRow(depth) {
      const error = state.knowledge.creatingFolder?.error || '';
      return `
      <div class="tree-library-group tree-create-group" style="--tree-depth:${depth}">
        <div class="tree-library-row tree-create-row">
          <span class="tree-create-spacer" aria-hidden="true"></span>
          <span class="tree-create-field${error ? ' is-invalid' : ''}"><input class="tree-create-input" maxlength="50" spellcheck="false" autocomplete="off" aria-label="新目录名称"${error ? ' aria-invalid="true" aria-describedby="treeCreateError"' : ''}>${error ? `<span class="tree-create-error" id="treeCreateError" role="alert">${actions.escapeHtml(error)}</span>` : ''}</span>
        </div>
      </div>`;
    }

    function siblingLibraryNames(parentId) {
      return new Set(state.persistence.data.knowledgeBases.filter(item => (item.parentId || null) === (parentId || null)).map(item => env.application.domain.comparableName(item.name)));
    }

    function canCreateInline() {
      return !config.isNoteWindow && env.window.innerWidth > 680 && Boolean(config.$('#knowledgeTree'));
    }

    function startInlineFolder(parentId = null) {
      if (typeof parentId !== 'string') parentId = null;
      const error = env.MemoKeepDirectoryTree.creationError(state.persistence.data.knowledgeBases, parentId);
      if (error) { actions.showToast(error, true); return; }
      const taken = siblingLibraryNames(parentId), comparable = env.application.domain.comparableName;
      let draft = INLINE_FOLDER_NAME, suffix = 2;
      while (taken.has(comparable(draft))) draft = `${INLINE_FOLDER_NAME} ${suffix++}`;
      state.knowledge.creatingFolder = { parentId, draft, error: '', selectAll: true };
      // 目录行要看得见：展开侧栏、切到「笔记」分组、展开知识库和上级目录。
      if (state.shell.sidebarCollapsed) {
        state.shell.sidebarCollapsed = false;
        env.localStorage.setItem(config.SIDEBAR_COLLAPSED_KEY, 'false');
        actions.applySidebarCollapsedState();
      }
      env.window.MemoKeepWorkspaceRail?.showPane('notes');
      state.knowledge.knowledgeTreeCollapsed = false;
      env.localStorage.setItem('memokeep-knowledge-tree-collapsed', 'false');
      if (parentId) [...env.MemoKeepDirectoryTree.ancestors(state.persistence.data.knowledgeBases, parentId), { id: parentId }].forEach(parent => state.knowledge.collapsedLibraryIds.delete(parent.id));
      actions.saveCollapsedLibraryIds();
      actions.renderSidebarKnowledgeTree();
    }

    function cancelInlineFolder() {
      if (!state.knowledge.creatingFolder) return;
      state.knowledge.creatingFolder = null;
      actions.renderSidebarKnowledgeTree();
    }

    async function commitInlineFolder(input) {
      const creating = state.knowledge.creatingFolder;
      if (!creating || creating.saving) return;
      const name = input.value.trim().slice(0, 50);
      if (!name) { cancelInlineFolder(); return; }
      if (siblingLibraryNames(creating.parentId).has(env.application.domain.comparableName(name))) {
        creating.draft = input.value; creating.error = '已有同名目录';
        actions.renderSidebarKnowledgeTree();
        return;
      }
      creating.saving = true;
      const library = createLibraryRecord(name, creating.parentId);
      state.knowledge.creatingFolder = null;
      actions.renderSidebarKnowledgeTree();
      const row = [...config.$$('#knowledgeTree [data-tree-library]')].find(button => button.dataset.treeLibrary === library.id)?.closest('.tree-library-row');
      row?.classList.add('is-just-created');
      env.setTimeout(() => row?.classList.remove('is-just-created'), 1200);
      actions.renderAll();
      await env.application.persistence.save();
    }

    function handleInlineFolderKeydown(event) {
      const input = event.target.closest('.tree-create-input');
      if (!input) return false;
      if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); void commitInlineFolder(input); }
      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelInlineFolder(); }
      return true;
    }

    function handleInlineFolderInput(event) {
      const input = event.target.closest('.tree-create-input'), creating = state.knowledge.creatingFolder;
      if (!input || !creating) return;
      creating.draft = input.value;
      if (!creating.error) return;
      creating.error = '';
      const field = input.closest('.tree-create-field');
      field.classList.remove('is-invalid'); field.querySelector('.tree-create-error')?.remove();
      input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby');
    }

    // 点到别处：名字有效就建好；正提示重名时按取消处理，不留下一个红框。
    function handleInlineFolderBlur(event) {
      const input = event.target.closest('.tree-create-input');
      if (!input) return;
      env.setTimeout(() => {
        const creating = state.knowledge.creatingFolder;
        if (!creating || creating.saving || !input.isConnected || env.document.activeElement === input) return;
        if (creating.error) cancelInlineFolder(); else void commitInlineFolder(input);
      }, 0);
    }

    // 删除确认（方案 2 · 右侧锚定轻气泡，design/prototype/tree-delete-redesign-3-20261211.html）：
    // 气泡锚定在侧栏右外侧指向当前行，不遮挡下方菜单项；回车确认，Esc 或点别处取消。
    let deletePopover = null;
    let deletePopoverTarget = null;
    let deletePopoverOnConfirm = null;

    function clearDeleteTarget() {
      if (deletePopoverTarget) {
        deletePopoverTarget.classList.remove('is-delete-target');
        deletePopoverTarget = null;
      }
      deletePopoverOnConfirm = null;
    }

    function ensureDeletePopover() {
      if (deletePopover && deletePopover.isConnected) return deletePopover;
      deletePopover = env.document.createElement('div');
      deletePopover.id = 'treeDeletePopover';
      deletePopover.className = 'tree-delete-popover';
      deletePopover.setAttribute('popover', 'auto');
      deletePopover.setAttribute('role', 'dialog');
      deletePopover.setAttribute('aria-modal', 'false');
      deletePopover.innerHTML = `<h4 class="tree-delete-popover-title"></h4><p class="tree-delete-popover-desc"></p><div class="tree-delete-popover-actions"><button type="button" data-tree-delete-pop="cancel">取消</button><button type="button" class="danger" data-tree-delete-pop="confirm">删除</button></div>`;
      deletePopover.addEventListener('toggle', event => {
        if (event.newState === 'closed') clearDeleteTarget();
      });
      deletePopover.addEventListener('click', async event => {
        const action = event.target.closest('[data-tree-delete-pop]')?.dataset.treeDeletePop;
        if (!action) return;
        const onConfirm = deletePopoverOnConfirm;
        if (deletePopover.matches(':popover-open')) deletePopover.hidePopover();
        if (action === 'confirm' && onConfirm) await onConfirm();
      });
      env.document.body.append(deletePopover);
      return deletePopover;
    }

    function openTreeDeletePopover({ anchor, title, description, confirmLabel = '删除', onConfirm }) {
      const pop = ensureDeletePopover();
      if (pop.matches(':popover-open')) pop.hidePopover();
      clearDeleteTarget();
      pop.querySelector('.tree-delete-popover-title').textContent = title || '确认删除？';
      pop.querySelector('.tree-delete-popover-desc').textContent = description || '';
      const confirmBtn = pop.querySelector('[data-tree-delete-pop="confirm"]');
      confirmBtn.textContent = confirmLabel;
      deletePopoverOnConfirm = onConfirm;
      if (anchor) {
        deletePopoverTarget = anchor;
        anchor.classList.add('is-delete-target');
      }
      pop.showPopover();
      const popWidth = pop.offsetWidth || 244;
      const popHeight = pop.offsetHeight || 116;
      const vw = env.window.innerWidth, vh = env.window.innerHeight;
      if (anchor?.getBoundingClientRect) {
        const rect = anchor.getBoundingClientRect();
        const sidebar = anchor.closest('.shell > header');
        let left, side = 'right';
        if (sidebar) {
          left = sidebar.getBoundingClientRect().right + 10;
          if (left + popWidth > vw - 12) { left = Math.max(12, vw - popWidth - 12); }
        } else if (rect.right + 10 + popWidth <= vw - 12) {
          left = rect.right + 10;
          side = 'right';
        } else {
          left = Math.max(12, rect.left - popWidth - 10);
          side = 'left';
        }
        const rawTop = rect.top + rect.height / 2 - 22;
        const top = Math.max(12, Math.min(vh - popHeight - 12, rawTop));
        const arrowTop = Math.max(14, Math.min(popHeight - 14, rect.top + rect.height / 2 - top));
        pop.dataset.side = side;
        pop.style.left = `${Math.round(left)}px`;
        pop.style.top = `${Math.round(top)}px`;
        pop.style.setProperty('--arrow-top', `${Math.round(arrowTop)}px`);
      } else {
        pop.dataset.side = 'right';
        pop.style.left = `${Math.round((vw - popWidth) / 2)}px`;
        pop.style.top = `${Math.round((vh - popHeight) / 3)}px`;
      }
      confirmBtn.focus({ preventScroll: true });
    }

    function deleteImpact(type, id) {
      const data = state.persistence.data;
      if (type === 'document') {
        const linked = new Set(data.items.filter(item => item.documentId === id).map(item => item.id));
        const hasCards = data.cards.some(card => linked.has(card.knowledgeItemId) || card.source?.documentId === id);
        return hasCards ? '移入回收站，关联卡片与复习记录保留' : '移入回收站，可随时恢复';
      }
      const notes = data.documents.filter(doc => doc.knowledgeBaseId === id).length;
      const children = data.knowledgeBases.filter(item => item.parentId === id).length;
      return [notes ? `${notes} 篇笔记移入回收站` : '', children ? `${children} 个子目录移到上一级` : ''].filter(Boolean).join('，') || '空目录，可直接删除';
    }

    function requestTreeDelete(type, id) {
      const tree = config.$('#knowledgeTree');
      const anchor = type === 'library'
        ? tree?.querySelector(`[data-tree-library="${id}"]`)?.closest('.tree-library-row')
        : tree?.querySelector(`[data-tree-document="${id}"]`)?.closest('.tree-document-row');
      const name = type === 'library'
        ? (env.application.state.knowledge.libraryById(id)?.name || '未命名目录')
        : (actions.documentById(id)?.title || '未命名笔记');
      openTreeDeletePopover({
        anchor,
        title: `删除${type === 'library' ? '目录' : '笔记'}「${name}」？`,
        description: deleteImpact(type, id),
        onConfirm: async () => {
          if (type === 'library') {
            if (!env.application.state.knowledge.libraryById(id)) { actions.renderSidebarKnowledgeTree(); return; }
            state.knowledge.collapsedLibraryIds.delete(id);
            actions.saveCollapsedLibraryIds();
            await actions.deleteLibrary(id);
            actions.showToast('目录已删除');
            return;
          }
          if (!actions.documentById(id)) { actions.renderSidebarKnowledgeTree(); return; }
          await actions.deleteDocument(id, { keepCards: true });
        }
      });
    }

    function createLibraryRecord(name, parentId) {
      const timestamp = new Date().toISOString();
      const library = { id: config.uid(), name, parentId: parentId || null, description: '', type: 'general', language: '', createdAt: timestamp, updatedAt: timestamp };
      state.persistence.data.knowledgeBases.push(library);
      env.MemoKeepDirectoryTree.ancestors(state.persistence.data.knowledgeBases, library.id).forEach(parent => state.knowledge.collapsedLibraryIds.delete(parent.id));
      actions.saveCollapsedLibraryIds();
      state.knowledge.knowledgeTreeCollapsed = false;
      env.localStorage.setItem('memokeep-knowledge-tree-collapsed', 'false');
      return library;
    }

    // 目录行上的「新建笔记」：不弹起名框，直接在这个目录里建一篇并打开，光标停在标题上。
    async function createNoteInLibrary(libraryId, { tagId = null } = {}) {
      if (!await env.application.editor.session.leaveActiveNoteEditor()) return;
      const library = env.application.state.knowledge.libraryById(libraryId);
      if (!library) { actions.showToast('所属目录已不存在', true); return; }
      env.selectedNoteTagId = tagId || null;
      state.knowledge.selectedLibraryId = library.id;
      state.knowledge.collapsedLibraryIds.delete(library.id);
      actions.saveCollapsedLibraryIds();
      const created = await env.createNoteTab({ kind: 'knowledge', libraryId: library.id, tagId });
      if (created) quickDraftId = created.id;
      actions.renderSidebarKnowledgeTree();
    }

    // 从目录行新建、还一个字没写就切走的笔记，直接去掉，不留空笔记和空标签页。
    let quickDraftId = null;
    function dropAbandonedQuickDraft() {
      if (!quickDraftId || state.editor.editingMarkdownDocumentId === quickDraftId) return;
      const id = quickDraftId; quickDraftId = null;
      const tab = (env.openNoteTabs || []).find(item => item.id === id);
      const draft = tab?.draftDocument;
      if (!draft || tab.dirty || state.persistence.data.documents.some(doc => doc.id === id)) return;
      const visible = text => String(text || '').replace(/<(?!img|video|audio|iframe|table)[^>]*>/gi, '').replace(/&nbsp;|\u200b/g, '').trim();
      if (visible(draft.content) || visible(draft.metadata?.noteContent)) return;
      env.setTimeout(async () => { if (await env.closeNoteTab(id)) actions.renderSidebarKnowledgeTree(); }, 0);
    }

    // 标签栏的「+」：不弹起名框，直接在当前目录建一篇并打开（当前笔记所在目录 → 选中的目录 → 第一个目录）。
    // 正在看某个标签时，新笔记带上这个标签；卡片笔记本里仍按原来的方式新建卡片笔记。
    async function quickNewNote(destination = null, anchor = null) {
      const cards = destination ? destination.kind === 'cards' : Boolean(state.editor.editingCardNotebookId || env.noteDraftTab?.()?.draftNotebook);
      if (cards || config.isNoteWindow || env.window.innerWidth <= 680) return env.requestNewNoteFile(destination, anchor);
      const knowledge = env.application.state.knowledge;
      const library = knowledge.libraryById(destination?.libraryId) || knowledge.libraryById(state.editor.activeNoteEditorLibraryId)
        || knowledge.libraryById(state.knowledge.selectedLibraryId) || state.persistence.data.knowledgeBases[0];
      if (!library) {
        if (!await env.application.editor.session.leaveActiveNoteEditor()) return;
        actions.showToast('笔记要放在目录里，先给目录起个名字');
        startInlineFolder(null);
        return;
      }
      const tagId = destination ? destination.tagId : env.selectedNoteTagId;
      await createNoteInLibrary(library.id, { tagId: tagId || null });
    }

    // 新笔记还没保存时，树里那一行的名字跟着标题输入框变。
    function syncDraftTreeTitle(event) {
      const input = event.target;
      if (input?.id !== 'inlineMarkdownNoteTitle') return;
      const row = [...config.$$('#knowledgeTree .tree-document.is-draft')].find(button => button.dataset.treeDocument === state.editor.editingMarkdownDocumentId);
      const label = row?.querySelector('.tree-label-text');
      if (label) label.textContent = input.value.trim() || '未命名笔记';
    }

    function openLibraryDialog(parentId = null) {
      if (typeof parentId !== 'string') parentId = null; // Also used directly as a click handler.
      if (canCreateInline()) { startInlineFolder(parentId); return; }
      const error = env.MemoKeepDirectoryTree.creationError(state.persistence.data.knowledgeBases, parentId);
      if (error) { actions.showToast(error, true); return; }
      config.$('#libraryForm').reset();
      config.$('#libraryParentId').value = parentId || '';
      config.$('#libraryParentHint').textContent = `上级目录：${env.MemoKeepDirectoryTree.label(state.persistence.data.knowledgeBases, parentId) || '知识库根目录'} · 第 ${env.MemoKeepDirectoryTree.ancestors(state.persistence.data.knowledgeBases, parentId).length + 1} / 5 层`;
      config.$('#libraryDialog').showModal();
      config.$('#libraryName').focus();
    }

    function openDocument(id) {
      const doc = actions.documentById(id); if (!doc) return; state.knowledge.activeDocumentId = id;
      config.$('#documentSource').textContent = env.application.state.knowledge.libraryById(doc.knowledgeBaseId)?.name || '知识文档'; config.$('#documentTitle').textContent = doc.title;
      config.$('#documentPreview').innerHTML = actions.renderMarkdown(doc.content); config.$('#documentDialog').showModal();
    }

    function addSelectedItems() {
      const ids = config.$$('.item-check:checked').map(input => input.value);
      if (!ids.length) { actions.showToast('请先选择要加入记忆的内容', true); return; }
      const createdAt = new Date().toISOString();
      ids.forEach(id => { const item = env.application.state.knowledge.itemById(id); if (!item || state.persistence.data.cards.some(card => card.knowledgeItemId === id)) return; state.persistence.data.cards.push(actions.createCard({ question: item.frontText, answer: item.backText, knowledgeBaseId: item.knowledgeBaseId, knowledgeItemId: id, tags: item.tags, createdAt })); });
      env.application.persistence.save().then(() => { actions.renderAll(); actions.showToast(`已将 ${ids.length} 条内容加入记忆计划`); });
    }

    async function handleCreateLibrary(event) {
      event.preventDefault();
      const requestedName = config.$('#libraryName').value.trim();
      if (!requestedName) return;
      const parentId = config.$('#libraryParentId').value || null;
      const error = env.MemoKeepDirectoryTree.creationError(state.persistence.data.knowledgeBases, parentId);
      if (error) { actions.showToast(error, true); return; }
      const name = actions.availableLibraryName(requestedName, null, parentId);
      const library = createLibraryRecord(name, parentId);
      env.selectedNoteTagId = null;
      state.knowledge.selectedLibraryId = library.id;
      config.$('#libraryDialog').close();
      actions.renderAll();
      actions.showToast(name === requestedName ? '目录已创建' : `名称重复，已创建为“${name}”`);
      await env.application.persistence.save();
      actions.renderAll();
    }

    function renderTreeDocumentMenu(id) {
      return `
            <button data-tree-action="rename" data-tree-target-type="document" data-tree-target-id="${env.noteDirectoryAttribute(id)}"><svg aria-hidden="true"><use href="#icon-pencil"></use></svg><span>重命名</span></button>
            <button role="menuitem" data-tree-action="move" data-tree-target-type="document" data-tree-target-id="${env.noteDirectoryAttribute(id)}"><svg aria-hidden="true"><use href="#icon-folder"></use></svg><span>移动到…</span></button>
            <button role="menuitem" data-tree-action="export" data-tree-target-type="document" data-tree-target-id="${env.noteDirectoryAttribute(id)}"><svg aria-hidden="true"><use href="#icon-file-text"></use></svg><span>导出笔记</span></button>
            ${actions.editionDocumentMenuItems?.(id) || ''}
            <div class="tree-menu-separator" role="separator"></div>
            <button class="danger" data-tree-action="delete" data-tree-target-type="document" data-tree-target-id="${env.noteDirectoryAttribute(id)}"><svg aria-hidden="true"><use href="#icon-trash"></use></svg><span>删除笔记</span></button>
          `;
    }

    function closeTreeItemMenus() {
      config.$$('.tree-item-menu').forEach(menu => { menu.hidePopover(); if (menu.hasAttribute('data-document-menu')) menu.replaceChildren(); });
      config.$$('.tree-more').forEach(button => { button.classList.remove('menu-open'); button.setAttribute('aria-expanded', 'false'); });
    }

    function openTreeItemMenu(button, point = null) {
      const menu = button.parentElement.querySelector('.tree-item-menu');
      const wasOpen = menu.matches(':popover-open') || state.knowledge.treeMenuPointerDown?.button === button && state.knowledge.treeMenuPointerDown.open;
      state.knowledge.treeMenuPointerDown = null;
      actions.closeTreeItemMenus();
      if (wasOpen && !point) return;
      menu.onbeforetoggle = event => {
        const opening = event.newState === 'open';
        button.classList.toggle('menu-open', opening);
        button.setAttribute('aria-expanded', String(opening));
      };
      if (button.dataset.treeMenuButton === 'document') menu.innerHTML = actions.renderTreeDocumentMenu(button.dataset.treeMenuId);
      menu.querySelectorAll('button').forEach(item => item.setAttribute('role', 'menuitem'));
      menu.showPopover();
      const rect = button.getBoundingClientRect();
      menu.style.left = `${Math.max(8, Math.min(point?.x ?? rect.right - menu.offsetWidth, env.window.innerWidth - menu.offsetWidth - 8))}px`;
      menu.style.top = `${Math.max(8, Math.min(point?.y ?? rect.bottom + 5, env.window.innerHeight - menu.offsetHeight - 8))}px`;
      menu.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
    }

    function startTreeRename(type, id) {
      state.knowledge.renamingTreeItem = { type, id };
      actions.closeTreeItemMenus();
      actions.renderSidebarKnowledgeTree();
    }

    async function commitTreeRename(input) {
      const type = input.dataset.treeRenameType;
      const id = input.dataset.treeRenameId;
      const nextName = input.value.trim();
      if (!nextName) {
        actions.showToast(type === 'library' ? '知识库名称不能为空' : '笔记名称不能为空', true);
        input.focus();
        return;
      }

      const timestamp = new Date().toISOString();
      if (type === 'library') {
        const library = env.application.state.knowledge.libraryById(id);
        if (!library) return;
        if (library.name === nextName) {
          actions.cancelTreeRename();
          return;
        }
        library.name = nextName;
        library.updatedAt = timestamp;
      } else {
        const document = actions.documentById(id);
        if (!document) return;
        if (document.title === nextName) {
          actions.cancelTreeRename();
          return;
        }
        document.title = nextName;
        document.updatedAt = timestamp;

        const documentItemIds = new Set();
        state.persistence.data.items.forEach(item => {
          if (item.documentId !== id || item.itemType !== 'inline-card') return;
          item.tags = [nextName];
          item.updatedAt = timestamp;
          documentItemIds.add(item.id);
        });
        state.persistence.data.cards.forEach(card => {
          if (!documentItemIds.has(card.knowledgeItemId)) return;
          card.tags = [nextName];
          card.updatedAt = timestamp;
        });

        if (state.editor.editingMarkdownDocumentId === id && config.$('#inlineMarkdownNoteTitle')) {
          config.$('#inlineMarkdownNoteTitle').value = nextName;
          config.$('#inlineMarkdownNoteTitle').dispatchEvent(new env.Event('input'));
        }
      }

      state.knowledge.renamingTreeItem = null;
      await env.application.persistence.save();
      actions.renderSidebarKnowledgeTree();
      env.application.views.tabs.renderNoteTabs();
      if (!state.editor.editingMarkdownDocumentId) actions.renderLibraries();
      actions.showToast(type === 'library' ? '知识库已重命名' : '笔记已重命名');
    }

    function cancelTreeRename() {
      const pendingRename = state.knowledge.renamingTreeItem;
      if (!pendingRename) return;
      state.knowledge.renamingTreeItem = null;

      const input = config.$('#knowledgeTree .tree-rename-input');
      const item = pendingRename.type === 'library'
      ? env.application.state.knowledge.libraryById(pendingRename.id)
      : actions.documentById(pendingRename.id);
      if (!input || !item) {
        actions.renderSidebarKnowledgeTree();
        return;
      }

      const label = pendingRename.type === 'library' ? item.name : item.title;
      const button = env.window.document.createElement('button');
      button.className = pendingRename.type === 'library' ? 'tree-library' : 'tree-document';
      button.dataset[pendingRename.type === 'library' ? 'treeLibrary' : 'treeDocument'] = pendingRename.id;
      button.title = label;
      button.textContent = label;
      input.replaceWith(button);
      actions.syncSidebarSelection();
    }

    async function handleTreeItemAction(actionButton) {
      if (actionButton.disabled) return;
      const action = actionButton.dataset.treeAction;
      const type = actionButton.dataset.treeTargetType;
      const id = actionButton.dataset.treeTargetId;
      actions.closeTreeItemMenus();

      if (action === 'overview' && type === 'library') {
        if (!await env.application.editor.session.leaveActiveNoteEditor()) return;
        env.selectedNoteTagId = null;
        state.knowledge.selectedLibraryId = id;
        actions.showView('libraries');
        actions.renderSidebarKnowledgeTree();
        env.application.views.cardEditor.fillLibrarySelects();
        return;
      }

      if (action === 'new-folder' && type === 'library') {
        if (!await env.application.editor.session.leaveActiveNoteEditor()) return;
        actions.openLibraryDialog(id);
        return;
      }

      if(action==='move' && type==='document'){actions.openMoveKnowledgeDocument(id);return;}
      if(action==='copy' && type==='library'){try{await actions.copyKnowledgeLibrary(id);}catch(error){actions.showToast('复制失败：'+error.message,true);}return;}

      if (action === 'export') {
        if (!config.desktop?.exportNotes) { actions.showToast('请在桌面应用中导出笔记', true); return; }
        if (env.noteTabActionPending || state.persistence.dataSavePending) return;
        try {
          if (state.editor.activeNoteEditorHasChanges?.() && !await state.editor.saveActiveNoteEditor({ quiet: true })) return;
          const result = await config.desktop.exportNotes({ type, id });
          if (result) actions.showToast(`已导出 ${result.count} 篇笔记：${result.path}`);
        } catch (error) { actions.showToast(`导出失败：${error.message || '请重试'}`, true); }
        return;
      }

      if (action === 'open-window' && type === 'document') {
        await actions.openNoteInNewWindow('knowledge', id);
        return;
      }

      if (action === 'new-note' && type === 'library') {
        // 菜单关闭后焦点会回到页面，弹窗要贴着这一行目录出现，不能以整个页面为锚点。
        const row = actionButton.closest('.tree-item-menu')?.parentElement || null;
        actions.closeTreeItemMenus();
        env.requestNewNoteFile({ kind: 'knowledge', libraryId: id }, row);
        return;
      }

      if (action === 'rename') {
        actions.startTreeRename(type, id);
        return;
      }

      if (type === 'library' ? env.application.state.knowledge.libraryById(id) : actions.documentById(id)) requestTreeDelete(type, id);
    }

    function toggleSidebarLibrary(libraryId) {
      if (state.knowledge.collapsedLibraryIds.has(libraryId)) state.knowledge.collapsedLibraryIds.delete(libraryId);
      else state.knowledge.collapsedLibraryIds.add(libraryId);
      actions.saveCollapsedLibraryIds();
    }

    async function handleKnowledgeTreeClick(event) {
      if (event.target.closest('.tree-rename-input, .tree-create-row')) return;

      const quick = event.target.closest('[data-tree-quick]');
      if (quick) {
        if (quick.disabled) return;
        if (quick.dataset.treeQuick === 'note') { await createNoteInLibrary(quick.dataset.treeTargetId); return; }
        if (!await env.application.editor.session.leaveActiveNoteEditor()) return;
        startInlineFolder(quick.dataset.treeTargetId);
        return;
      }

      const actionButton = event.target.closest('[data-tree-action]');
      if (actionButton) {
        await actions.handleTreeItemAction(actionButton);
        return;
      }

      const menuButton = event.target.closest('[data-tree-menu-button]');
      if (menuButton) {
        actions.openTreeItemMenu(menuButton);
        return;
      }

      const toggleButton = event.target.closest('[data-tree-toggle-library]');
      if (toggleButton) {
        const libraryId = toggleButton.dataset.treeToggleLibrary;
        actions.toggleSidebarLibrary(libraryId);
        actions.renderSidebarKnowledgeTree();
        return;
      }

      actions.closeTreeItemMenus();
      const documentButton = event.target.closest('[data-tree-document]');
      if (documentButton) {
        const documentId = documentButton.dataset.treeDocument;
        const document = actions.documentById(documentId);
        if (document) {
          if (await actions.openMarkdownNoteEditor(document)) {
            env.selectedNoteTagId = null;
            const tab = env.openNoteTabs?.find(item => item.id === document.id);
            if (tab) tab.sourceNoteTagId = null;
            actions.syncSidebarSelection();
          }
        }
        return;
      }

      const libraryButton = event.target.closest('[data-tree-library]');
      if (!libraryButton) return;

      const libraryId = libraryButton.dataset.treeLibrary;
      // 方案 A：点击左侧目录只展开/收起，不主动抢占右侧画布或生成「知识库」标签；
      // 若当前已经在目录概览页，则顺带切换概览内容；其他页面按需通过顶层「知识库」或目录菜单「查看目录概览」打开。
      actions.toggleSidebarLibrary(libraryId);
      state.knowledge.selectedLibraryId = libraryId;
      const inDirectoryOverview = !config.$('#librariesView')?.classList.contains('hidden') && !state.editor.editingMarkdownDocumentId && !env.selectedNoteTagId;
      if (inDirectoryOverview) {
        actions.renderLibraries();
      }
      actions.renderSidebarKnowledgeTree();
      env.application.views.cardEditor.fillLibrarySelects();
    }

    function handleKnowledgeTreeKeydown(event) {
      if (handleInlineFolderKeydown(event)) return;
      const input = event.target.closest('.tree-rename-input');
      if (!input) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        actions.commitTreeRename(input);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        actions.cancelTreeRename();
      }
    }

    async function moveKnowledgeDocument(documentId, libraryId) {
      if (state.knowledge.knowledgeOperationPending || state.persistence.dataSavePending || env.noteTabActionPending) return;
      state.knowledge.knowledgeOperationPending = true;
      try {
        if (state.editor.activeNoteEditorHasChanges?.() && !await state.editor.saveActiveNoteEditor({ quiet:true })) return;
        await env.application.operations.knowledge.moveDocument(documentId, libraryId, {
          beforeSave: () => {
            state.knowledge.selectedLibraryId = libraryId;
            env.MemoKeepDirectoryTree.ancestors(env.application.state.knowledge.libraries, libraryId).forEach(item => state.knowledge.collapsedLibraryIds.delete(item.id));
            actions.saveCollapsedLibraryIds();
          },
          afterSave: ({ document, library }) => {
            if (state.editor.editingMarkdownDocumentId === documentId && config.$('#inlineMarkdownNoteTitle')) config.$('#inlineMarkdownNoteTitle').value = document.title;
            actions.renderAll(Boolean(state.editor.editingMarkdownDocumentId));
            actions.showToast('笔记已移动到“' + library.name + '”');
          },
          onRollback: () => actions.renderAll(Boolean(state.editor.editingMarkdownDocumentId))
        });
      } finally { state.knowledge.knowledgeOperationPending = false; }
    }

    function openMoveKnowledgeDocument(documentId) {
      const document=state.persistence.data.documents.find(doc=>doc.id===documentId);
      if(!document)return;
      const entries=env.MemoKeepDirectoryTree.entries(state.persistence.data.knowledgeBases).filter(({item})=>item.id!==document.knowledgeBaseId);
      if(!entries.length){actions.showToast('请先创建其他知识库目录');return;}
      const dialog=env.window.document.createElement('dialog');
      dialog.innerHTML=`<form class="knowledge-move-form"><h2>移动笔记</h2><p class="hint">${actions.escapeHtml(document.title)}</p><label>目标目录<select name="destination">${entries.map(({item})=>`<option value="${actions.escapeHtml(item.id)}">${actions.escapeHtml(env.MemoKeepDirectoryTree.label(state.persistence.data.knowledgeBases,item.id))}</option>`).join('')}</select></label><p class="hint">同名笔记将自动追加编号。</p><p class="move-error" role="alert"></p><div class="dialog-actions"><button type="button" class="secondary">取消</button><button type="submit" class="primary">移动</button></div></form>`;
      env.window.document.body.append(dialog);
      dialog.addEventListener('close',()=>dialog.remove());
      dialog.querySelector('.secondary').onclick=()=>dialog.close();
      dialog.querySelector('form').onsubmit=async event=>{event.preventDefault();const submit=dialog.querySelector('[type=submit]');submit.disabled=true;try{await actions.moveKnowledgeDocument(documentId,dialog.querySelector('select').value);dialog.close();}catch(error){dialog.querySelector('.move-error').textContent='移动失败：'+error.message;}finally{submit.disabled=false;}};
      dialog.showModal();
    }

    async function copyKnowledgeLibrary(libraryId) {
      if(state.knowledge.knowledgeOperationPending || state.persistence.dataSavePending || env.noteTabActionPending)return;
      state.knowledge.knowledgeOperationPending=true;
      try {
        if(state.editor.activeNoteEditorHasChanges?.() && !await state.editor.saveActiveNoteEditor({quiet:true}))return;
        const root=env.application.state.knowledge.libraryById(libraryId);if(!root)return;
        const libraries=env.MemoKeepDirectoryTree.entries(state.persistence.data.knowledgeBases).filter(({item})=>env.MemoKeepDirectoryTree.ancestors(state.persistence.data.knowledgeBases,item.id).some(parent=>parent.id===libraryId)).map(({item})=>item);
        const libraryIds=new Set(libraries.map(item=>item.id));
        const documents=state.persistence.data.documents.filter(doc=>libraryIds.has(doc.knowledgeBaseId));
        const docIds=new Set(documents.map(doc=>doc.id));
        const items=state.persistence.data.items.filter(item=>libraryIds.has(item.knowledgeBaseId)||docIds.has(item.documentId));
        const itemIds=new Set(items.map(item=>item.id));
        const cards=state.persistence.data.cards.filter(card=>itemIds.has(card.knowledgeItemId));
        const ids=new Map([...libraries,...documents,...items,...cards].map(item=>[item.id,config.uid()]));
        const timestamp=new Date().toISOString();
        const remap=value=>{
          if(typeof value==='string'){for(const [oldId,newId] of ids)value=value.split(oldId).join(newId);return value;}
          if(Array.isArray(value))return value.map(remap);
          if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,remap(item)]));
          return value;
        };
        const clones=libraries.map(item=>({...remap(item),createdAt:timestamp,updatedAt:timestamp}));
        const clonedRoot=clones.find(item=>item.id===ids.get(libraryId));
        clonedRoot.name=actions.availableLibraryName(root.name,null,root.parentId||null);
        await env.application.persistence.transact(data => {
        data.knowledgeBases.push(...clones);
        data.documents.push(...documents.map(item=>({...remap(item),createdAt:timestamp,updatedAt:timestamp})));
        data.items.push(...items.map(item=>({...remap(item),createdAt:timestamp,updatedAt:timestamp})));
        data.cards.push(...cards.map(item=>({...remap(item),createdAt:timestamp,updatedAt:timestamp})));
        });actions.renderAll(Boolean(state.editor.editingMarkdownDocumentId));actions.showToast('已复制为“'+clonedRoot.name+'”');
      } catch(error) {actions.renderAll(Boolean(state.editor.editingMarkdownDocumentId));throw error;} finally {state.knowledge.knowledgeOperationPending=false;}
    }

    async function deleteDocument(documentId, { keepCards = false } = {}) {
      const document = actions.documentById(documentId); if (!document) return;
      await env.application.persistence.transact(data => {
        const current = data.documents.find(doc => doc.id === documentId); if(!current) return false;
        const items = data.items.filter(item => item.documentId === documentId), itemIds = new Set(items.map(item => item.id));
        const cards = data.cards.filter(card => itemIds.has(card.knowledgeItemId));
        if(keepCards) {
          for(const item of items) if(!item.source) actions.captureCardSource?.(data,item,{quote:item.backText||item.frontText});
          data.sourceChanges ||= [];
          for(const card of cards){const item=items.find(item=>item.id===card.knowledgeItemId),source=card.source||item?.source;if(!source)continue;card.source ||= env.structuredClone(source);
            const existing=data.sourceChanges.find(row=>row.cardId===card.id&&['pending','orphan'].includes(row.status));
            const change={cardId:card.id,itemId:item.id,documentId,source:env.structuredClone(source),oldText:source.blockText||source.quote,newText:'',oldAnswer:card.answer,newAnswer:card.answer,status:'orphan',updatedAt:config.now()};
            if(existing)Object.assign(existing,change);else data.sourceChanges.push({id:config.uid(),createdAt:config.now(),...change});
          }
        }
        data.trash.unshift({id:config.uid(),deletedAt:new Date().toISOString(),libraryName:env.application.state.knowledge.libraryById(current.knowledgeBaseId)?.name||'未分类',document:env.structuredClone(current),items:keepCards?[]:env.structuredClone(items),cards:keepCards?[]:env.structuredClone(cards),keptCardIds:keepCards?cards.map(card=>card.id):[]});
        data.documents=data.documents.filter(doc=>doc.id!==documentId);
        if(!keepCards){data.items=data.items.filter(item=>item.documentId!==documentId);data.cards=data.cards.filter(card=>!itemIds.has(card.knowledgeItemId));}
      });
      if(state.editor.editingMarkdownDocumentId===documentId)env.application.editor.session.resetActiveNoteEditor();
      actions.renderAll();actions.showToast(keepCards?'笔记已移入回收站，卡片和引用快照已保留':'笔记及关联卡片已移入回收站');
    }

    async function deleteLibrary(libraryId) {
      if (state.editor.activeNoteEditorLibraryId === libraryId) env.application.editor.session.resetActiveNoteEditor();
      const library = env.application.state.knowledge.libraryById(libraryId);
      const documents = state.persistence.data.documents.filter(document => document.knowledgeBaseId === libraryId);
      documents.forEach(document => {
        const items = state.persistence.data.items.filter(item => item.documentId === document.id);
        const documentItemIds = new Set(items.map(item => item.id));
        const cards = state.persistence.data.cards.filter(card => documentItemIds.has(card.knowledgeItemId));
        state.persistence.data.trash.unshift({ id: config.uid(), deletedAt: new Date().toISOString(), libraryName: library?.name || '未分类', document: env.structuredClone(document), items: env.structuredClone(items), cards: env.structuredClone(cards) });
      });
      const itemIds = new Set(
      state.persistence.data.items.filter(item => item.knowledgeBaseId === libraryId).map(item => item.id)
      );
      state.persistence.data.knowledgeBases = state.persistence.data.knowledgeBases.filter(library => library.id !== libraryId);
      state.persistence.data.knowledgeBases.forEach(child => { if (child.parentId === libraryId) child.parentId = library?.parentId || null; });
      state.persistence.data.documents = state.persistence.data.documents.filter(document => document.knowledgeBaseId !== libraryId);
      state.persistence.data.items = state.persistence.data.items.filter(item => item.knowledgeBaseId !== libraryId);
      state.persistence.data.cards = state.persistence.data.cards.filter(card => (
      card.knowledgeBaseId !== libraryId && !itemIds.has(card.knowledgeItemId)
      ));
      state.knowledge.selectedLibraryId = state.persistence.data.knowledgeBases[0]?.id || null;
      await env.application.persistence.save();
      actions.renderAll();
      actions.showToast(documents.length ? `知识库已删除，${documents.length} 篇笔记已移入回收站` : '知识库已删除');
    }

    async function handleLibraryContentClick(event) {
      if (env.handleNoteDirectoryClick(event)) return;
      if (event.target.id === 'addSelectedItemsBtn') actions.addSelectedItems();
      if (event.target.id === 'selectAllItems') {
        config.$$('.item-check:not(:disabled)').forEach(input => {
          input.checked = event.target.checked;
        });
      }

      const renameDocumentId = event.target.closest('[data-rename-document]')?.dataset.renameDocument;
      if (renameDocumentId) {
        event.stopPropagation();
        actions.startDocumentListRename(renameDocumentId);
        return;
      }

      const deleteDocTrigger = event.target.closest('[data-delete-document]');
      const documentId = deleteDocTrigger?.dataset.deleteDocument;
      if (documentId) {
        event.stopPropagation();
        const document = actions.documentById(documentId);
        if (!document) return;
        // 更多菜单已关闭，菜单项的坐标为零。用仍在页面上的笔记卡片定位。
        const row = config.$$('#libraryContent [data-document-row]').find(item => item.dataset.documentRow === documentId);
        openTreeDeletePopover({
          anchor: row,
          title: `删除笔记「${document.title || '未命名笔记'}」？`,
          description: deleteImpact('document', documentId),
          onConfirm: () => actions.deleteDocument(documentId, { keepCards: true })
        });
        return;
      }

      const documentRow = event.target.closest('[data-open-document-row]');
      const openDocumentId = documentRow?.dataset.openDocumentRow;
      if (openDocumentId) actions.openMarkdownNoteEditor(actions.documentById(openDocumentId), '', documentRow);

      const deleteLibTrigger = event.target.closest('[data-delete-library]');
      const libraryId = deleteLibTrigger?.dataset.deleteLibrary;
      if (libraryId) {
        const library = env.application.state.knowledge.libraryById(libraryId);
        if (!library) return;
        openTreeDeletePopover({
          anchor: config.$('#libraryContent [data-note-directory-menu="library"]'),
          title: `删除目录「${library.name || '未命名目录'}」？`,
          description: deleteImpact('library', libraryId),
          onConfirm: async () => {
            await actions.deleteLibrary(libraryId);
            actions.showToast('目录已删除');
          }
        });
      }
    }

    function handleLibraryContentKeydown(event) {
      if (!['Enter', ' '].includes(event.key) || event.target.closest('.document-actions, input, button, select')) return;
      const documentRow = event.target.closest('[data-open-document-row]');
      if (!documentRow) return;
      event.preventDefault();
      actions.openMarkdownNoteEditor(actions.documentById(documentRow.dataset.openDocumentRow), '', documentRow);
    }

    function bindKnowledgeEvents() {
      const locate = config.$('#locateCurrentNoteButton');
      if (locate) {
        locate.addEventListener('mousedown', event => { if (event.button === 0) event.preventDefault(); });
        locate.onclick = actions.locateCurrentNote;
      }
      env.bindNoteTagEvents();
      env.bindLibrarySettings();
      // 侧栏「知识库」右侧悬停出现的「+」（design/prototype/sidebar-trailing-icons-20261111.md 方案 B）。
      config.$('#newLibraryBtn').onclick = async () => { if (await env.application.editor.session.leaveActiveNoteEditor()) actions.openLibraryDialog(); };
      // 「知识库」右边的「新建笔记」：建在当前选中的目录里；还没有目录时先起一个目录名。
      const rootNote = config.$('#newRootNoteBtn');
      if (rootNote) rootNote.onclick = async () => {
        const library = env.application.state.knowledge.libraryById(state.knowledge.selectedLibraryId) || state.persistence.data.knowledgeBases[0];
        if (library) { await createNoteInLibrary(library.id); return; }
        if (!await env.application.editor.session.leaveActiveNoteEditor()) return;
        actions.showToast('笔记要放在目录里，先给目录起个名字');
        startInlineFolder(null);
      };
      config.$('#newNoteBtn').onclick = event => void quickNewNote({ kind: 'knowledge', libraryId: env.application.state.knowledge.libraryById(state.knowledge.selectedLibraryId)?.id || state.persistence.data.knowledgeBases[0]?.id, tagId: env.selectedNoteTagId && !['all', 'untagged'].includes(env.selectedNoteTagId) ? env.selectedNoteTagId : null }, event.currentTarget);
      config.$('#libraryForm').onsubmit = actions.handleCreateLibrary;
      config.$('#newNoteNameForm').onsubmit = actions.handleNewNoteNameSubmit;
      config.$('#markdownImportInput').onchange = async event => {
        const files = [...event.target.files];
        const libraryId = event.target.dataset.libraryId;
        event.target.value = '';
        await actions.importMarkdownFiles(files, libraryId);
      };
      config.$('#knowledgeTree').onclick = actions.handleKnowledgeTreeClick;
      config.$('#knowledgeTree').onpointerdown = event => {
        const button = event.target.closest('[data-tree-menu-button]');
        // Native light-dismiss runs before click, so remember the pointerdown state.
        state.knowledge.treeMenuPointerDown = button && event.button === 0
        ? { button, open: button.parentElement.querySelector('.tree-item-menu').matches(':popover-open') } : null;
      };
      config.$('#knowledgeTree').oncontextmenu = event => {
        if (!state.persistence.applicationDataReady || event.target.closest('input, .tree-item-menu')) return;
        const button = event.target.closest('.tree-library-row, .tree-document-row')?.querySelector('[data-tree-menu-button]');
        if (!button) return;
        env.openSidebarContextMenu(event, () => actions.openTreeItemMenu(button, { x: event.clientX, y: event.clientY }));
      };
      env.window.addEventListener('resize', actions.closeTreeItemMenus);
      config.$('.shell > header > nav').addEventListener('scroll', actions.closeTreeItemMenus, { passive: true });
      config.$('#knowledgeTree').onkeydown = actions.handleKnowledgeTreeKeydown;
      config.$('#knowledgeTree').addEventListener('input', handleInlineFolderInput);
      env.window.document.addEventListener('input', syncDraftTreeTitle);
      config.$('#knowledgeTree').addEventListener('focusout', handleInlineFolderBlur);
      config.$('#knowledgeTree').onfocusout = event => {
        const input = event.target.closest('.tree-rename-input');
        if (!input) return;
        const renameRow = input.closest('.tree-library-row, .tree-document-row');
        if (renameRow?.contains(event.relatedTarget)) return;
        actions.cancelTreeRename();
      };
      config.$('#knowledgeTree').onpointerout = event => {
        const renameRow = event.target.closest('.tree-library-row, .tree-document-row');
        if (!renameRow?.querySelector('.tree-rename-input')) return;
        if (renameRow.contains(event.relatedTarget)) return;
        actions.cancelTreeRename();
      };
      env.window.document.addEventListener('pointerdown', event => {
        if (!state.knowledge.renamingTreeItem) return;
        const renameRow = config.$('#knowledgeTree .tree-rename-input')
        ?.closest('.tree-library-row, .tree-document-row');
        if (renameRow?.contains(event.target)) return;
        actions.cancelTreeRename();
      }, true);
      env.window.document.addEventListener('click', event => {
        if (!event.target.closest('.tree-item-menu, .tree-more')) actions.closeTreeItemMenus();
      });
      config.$('#libraryContent').onclick = actions.handleLibraryContentClick;
      config.$('#libraryContent').onkeydown = actions.handleLibraryContentKeydown;
      config.$('#createFromSelectionBtn').onclick = actions.handleCreateCardFromSelection;
    }
    return { quickNewNote, dropAbandonedQuickDraft, startInlineFolder, cancelInlineFolder, createNoteInLibrary, locateCurrentNote, syncLocateCurrentNoteButton, loadCollapsedLibraryIds, saveCollapsedLibraryIds, collapseAllDirectories, cardLibraryLabel, renderSidebarKnowledgeTree, renderLibraries, startDocumentListRename, renderItemTable, openLibraryDialog, openDocument, addSelectedItems, handleCreateLibrary, renderTreeDocumentMenu, closeTreeItemMenus, openTreeItemMenu, openTreeDeletePopover, startTreeRename, commitTreeRename, cancelTreeRename, handleTreeItemAction, toggleSidebarLibrary, handleKnowledgeTreeClick, handleKnowledgeTreeKeydown, moveKnowledgeDocument, openMoveKnowledgeDocument, copyKnowledgeLibrary, deleteDocument, deleteLibrary, handleLibraryContentClick, handleLibraryContentKeydown, bindKnowledgeEvents };
  }
  Object.assign(root.MemoKeepShell ||= {}, { createKnowledge });
})(globalThis);
