const LARGE_PREVIEW_CHARS = 160_000;

function waitNextPaint() {
  if (typeof window.requestAnimationFrame !== 'function') return Promise.resolve();
  return new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)));
}

function formatPreviewFileSize(chars) {
  const bytes = typeof chars === 'number' ? chars : 0;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function splitMarkdownChunks(text, targetSize = 140_000) {
  const lines = text.split(/\r\n?|\n/);
  const chunks = [];
  let buffer = [];
  let size = 0;
  let fence = null;
  for (const line of lines) {
    const trimmed = line.trimStart();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1][0];
      else if (trimmed[0] === fence && trimmed.slice(fenceMatch[1].length).trim() === '') fence = null;
    }
    buffer.push(line);
    size += line.length + 1;
    if (!fence && size >= targetSize && trimmed === '') {
      chunks.push(buffer.join('\n'));
      buffer = [];
      size = 0;
    }
  }
  if (buffer.length) chunks.push(buffer.join('\n'));
  return chunks;
}

function droppedNoteHtml(fileName, content) {
  if (/\.txt$/i.test(fileName)) {
    return content.split(/\r\n?|\n/).map(line => `<p>${applicationShell.actions.escapeHtml(line) || '<br>'}</p>`).join('');
  }
  return applicationShell.actions.sanitizeRichNoteContent(applicationShell.actions.markdownToRichHtml(content));
}

async function renderDroppedNoteHtmlAsync(fileName, content, { onProgress, isCancelled } = {}) {
  if (!content) return '';
  if (content.length <= LARGE_PREVIEW_CHARS || /\.txt$/i.test(fileName)) {
    return droppedNoteHtml(fileName, content);
  }
  const chunks = splitMarkdownChunks(content);
  if (chunks.length <= 1) return droppedNoteHtml(fileName, content);
  const parts = [];
  for (let i = 0; i < chunks.length; i++) {
    if (isCancelled?.()) return null;
    parts.push(droppedNoteHtml(fileName, chunks[i]));
    onProgress?.(Math.round(((i + 1) / chunks.length) * 100));
    if (i + 1 < chunks.length) await new Promise(resolve => window.setTimeout(resolve, 0));
  }
  return parts.join('');
}

async function saveDroppedNote(source, requestedTitle, libraryId) {
  if (!applicationShell.state.persistence.applicationDataReady) throw new Error('数据仍在加载，请稍后重试');
  const name = requestedTitle.trim();
  if (!name) throw new Error('请填写笔记名称');
  if (!application.state.knowledge.libraryById(libraryId)) throw new Error('请选择有效的知识库');
  if (!await application.editor.session.leaveActiveNoteEditor()) throw new Error('当前笔记尚未保存，请先完成保存');
  if (!application.state.knowledge.libraryById(libraryId)) throw new Error('目标知识库已不存在，请重新选择');
  const timestamp = new Date().toISOString();
  const id = source.openedId || applicationShell.config.uid();
  const content = source.content;
  const noteContent = source.renderedFor === content && typeof source.renderedHtml === 'string'
    ? source.renderedHtml
    : await renderDroppedNoteHtmlAsync(source.fileName, content);
  await application.persistence.transact(candidate => {
    if (!candidate.knowledgeBases.some(library => library.id === libraryId)) throw new Error('目标知识库目录已不存在，请重新选择');
    const index = candidate.documents.findIndex(document => document.id === id);
    const previous = candidate.documents[index];
    const note = {
      ...(previous || {}), id, knowledgeBaseId: libraryId,
      title: applicationShell.actions.availableDocumentTitle(name, libraryId, previous?.id),
      sourceType: 'manual-markdown', sourceFileName: source.fileName, content,
      metadata: { ...(previous?.metadata || {}), size: new TextEncoder().encode(content + noteContent).length,
        inlineCardCount: 0, editorMode: 'note', noteContent, noteContentInitialized: true },
      createdAt: previous?.createdAt || timestamp, updatedAt: timestamp
    };
    // A queue acknowledgement may fail after this business transaction commits.
    // Retrying the same event updates its stable note instead of appending a duplicate.
    if (index < 0) candidate.documents.push(note);
    else candidate.documents[index] = note;
  });
  return applicationShell.actions.documentById(id);
}

async function saveDroppedNoteToOriginalDirectory(source, requestedTitle) {
  if (!source.fileToken || !window.memoKeepDesktop?.saveFileToDirectory) throw new Error('此文件没有系统目录授权，请改存到 MemoKeep 知识库');
  let fileName = source.fileName;
  if (requestedTitle !== undefined) {
    const base = requestedTitle.trim().replace(/[\\/:*?"<>|]/g, '_');
    if (!base) throw new Error('请填写文件名称');
    const extension = source.fileName.match(/\.(md|markdown|txt)$/i)?.[0] || '.md';
    fileName = `${base}${extension}`;
  }
  return window.memoKeepDesktop.saveFileToDirectory({ token: source.fileToken, fileName, content: source.content });
}

function bindFileDropPreview() {
  const dialog = applicationShell.config.$('#filePreviewDialog'), form = applicationShell.config.$('#filePreviewForm');
  const title = applicationShell.config.$('#filePreviewName'), library = applicationShell.config.$('#filePreviewLibrary');
  const libraryChips = applicationShell.config.$('#filePreviewLibraryChips');
  const fileExt = applicationShell.config.$('#filePreviewExt');
  const inlineLibRow = applicationShell.config.$('#filePreviewInlineLibRow');
  const inlineLibName = applicationShell.config.$('#filePreviewInlineLibName');
  const inlineLibCreate = applicationShell.config.$('#filePreviewInlineLibCreate');
  const saveAsDialog = applicationShell.config.$('#filePreviewSaveAsDialog'), saveAsForm = applicationShell.config.$('#filePreviewSaveAsForm');
  const saveAsName = applicationShell.config.$('#filePreviewSaveAsName'), saveAsStatus = applicationShell.config.$('#filePreviewSaveAsStatus');
  const saveAsSubmit = applicationShell.config.$('#filePreviewSaveAsSubmit');
  const saveAsCancels = [applicationShell.config.$('#filePreviewCancelSaveAs'), applicationShell.config.$('#filePreviewDismissSaveAs')];
  const content = applicationShell.config.$('#filePreviewContent'), status = applicationShell.config.$('#filePreviewStatus');
  const editor = applicationShell.config.$('#filePreviewEditor'), editButton = applicationShell.config.$('#filePreviewEdit');
  const outlineList = applicationShell.config.$('#filePreviewOutlineList');
  const outlinePanel = applicationShell.config.$('#filePreviewOutline'), outlinePin = applicationShell.config.$('#filePreviewOutlinePin');
  const outlineIcon = outlinePanel.querySelector('.file-preview-outline-icon');
  let outlineTooltip = null, outlineTooltipTarget = null;
  const hideOutlineTooltip = () => {
    outlineTooltip?.remove();
    outlineTooltipTarget?.removeAttribute('aria-describedby');
    outlineTooltip = outlineTooltipTarget = null;
  };
  const showOutlineTooltip = (target, anchor = target) => {
    hideOutlineTooltip();
    outlineTooltipTarget = target;
    outlineTooltip = document.createElement('div');
    outlineTooltip.id = 'filePreviewOutlineTooltip';
    outlineTooltip.className = 'note-toolbar-tooltip';
    outlineTooltip.setAttribute('role', 'tooltip');
    outlineTooltip.textContent = target.getAttribute('aria-label');
    document.body.appendChild(outlineTooltip);
    target.setAttribute('aria-describedby', outlineTooltip.id);
    const rect = anchor.getBoundingClientRect(), tip = outlineTooltip.getBoundingClientRect();
    outlineTooltip.style.left = `${Math.max(8, Math.min(window.innerWidth - tip.width - 8, rect.left + (rect.width - tip.width) / 2))}px`;
    outlineTooltip.style.top = `${Math.max(8, Math.min(window.innerHeight - tip.height - 8, rect.bottom + 8))}px`;
  };
  [outlineIcon, outlinePin].forEach(target => {
    target.addEventListener('pointerenter', () => showOutlineTooltip(target));
    target.addEventListener('pointerleave', hideOutlineTooltip);
  });
  outlinePin.addEventListener('focus', () => showOutlineTooltip(outlinePin));
  outlinePin.addEventListener('blur', hideOutlineTooltip);
  outlinePanel.addEventListener('focus', () => showOutlineTooltip(outlinePanel, outlineIcon));
  outlinePanel.addEventListener('blur', hideOutlineTooltip);
  outlinePanel.addEventListener('transitionend', () => {
    if (outlineTooltipTarget) showOutlineTooltip(outlineTooltipTarget, outlineTooltipTarget === outlinePanel ? outlineIcon : outlineTooltipTarget);
  });
  window.addEventListener('resize', hideOutlineTooltip);
  window.addEventListener('blur', hideOutlineTooltip);
  document.addEventListener('scroll', hideOutlineTooltip, true);
  document.addEventListener('pointerdown', hideOutlineTooltip);
  document.addEventListener('keydown', event => { if (event.key === 'Escape') hideOutlineTooltip(); });
  let outlinePinned = false;
  outlinePin.onclick = () => {
    outlinePinned = !outlinePinned;
    outlinePanel.classList.toggle('pinned', outlinePinned);
    outlinePin.querySelector('use').setAttribute('href', outlinePinned ? '#icon-pin-off' : '#icon-pin');
    outlinePin.setAttribute('aria-pressed', String(outlinePinned));
    outlinePin.setAttribute('aria-label', outlinePinned ? '取消固定大纲' : '固定大纲');
    if (outlinePin.matches(':hover, :focus-visible')) showOutlineTooltip(outlinePin);
  };
  const updateOutline = () => { outlineList.replaceChildren(); content.querySelectorAll('h1,h2,h3,h4').forEach((heading, index) => { const link = document.createElement('button'); link.type = 'button'; link.textContent = heading.textContent.trim() || '未命名标题'; link.className = `level-${heading.tagName.slice(1)}`; link.onclick = () => heading.scrollIntoView({ behavior: 'smooth', block: 'start' }); outlineList.append(link); }); outlineList.parentElement.classList.toggle('hidden', !outlineList.children.length); };
  const submit = applicationShell.config.$('#filePreviewSave'), skip = applicationShell.config.$('#filePreviewSkip');
  const openSave = applicationShell.config.$('#filePreviewOpenSave'), saveOriginal = applicationShell.config.$('#filePreviewSaveOriginal'), saveLibrary = applicationShell.config.$('#filePreviewSaveLibrary'), saveMenu = applicationShell.config.$('#filePreviewSaveMenu'), view = applicationShell.config.$('#filePreviewView');
  const saveAs = applicationShell.config.$('#filePreviewSaveAs');
  const saveStatus = applicationShell.config.$('#filePreviewSaveStatus');
  const overlay = applicationShell.config.$('#fileDropOverlay');
  let queue = [], source = null, busy = false, depth = 0, generation = 0;
  const nativeIds = new Set();
  let nativeDropWait = null;
  const clearNativeDropWait = () => {
    if (nativeDropWait) window.clearTimeout(nativeDropWait.timer);
    nativeDropWait = null;
  };
  const receivedNativeFiles = files => {
    if (!nativeDropWait) return;
    for (const file of files) nativeDropWait.names.delete(file.name);
    if (!nativeDropWait.names.size) clearNativeDropWait();
  };
  const showPreviewLoading = (heading, detail = '') => {
    content.classList.remove('file-preview-plain');
    content.innerHTML = `<div class="file-preview-loading" role="status" aria-live="polite"><span class="file-preview-spinner" aria-hidden="true"></span><strong class="file-preview-loading-title">${applicationShell.actions.escapeHtml(heading)}</strong>${detail ? `<span class="file-preview-loading-detail">${applicationShell.actions.escapeHtml(detail)}</span>` : ''}</div>`;
  };
  const updatePreviewLoading = (heading, detail = '') => {
    const titleEl = content.querySelector('.file-preview-loading-title');
    const detailEl = content.querySelector('.file-preview-loading-detail');
    if (titleEl) titleEl.textContent = heading;
    if (detailEl && detail) detailEl.textContent = detail;
  };
  const waitForNativeFiles = files => {
    const received = new Set(queue.filter(file => file.nativeFile).map(file => file.name));
    if (source?.fileToken) received.add(source.fileName);
    const names = new Set(files.map(file => file.name).filter(name => !received.has(name)));
    if (!names.size) return;
    clearNativeDropWait();
    const showingWaitScreen = !dropReceiver && !source && !document.querySelector('dialog[open]');
    nativeDropWait = { names, showingWaitScreen, timer: window.setTimeout(() => {
      const wasWaiting = nativeDropWait?.showingWaitScreen;
      nativeDropWait = null;
      if (wasWaiting && !source && !view.classList.contains('hidden')) applicationShell.actions.showView('libraries');
      applicationShell.actions.showToast('系统未能接收拖入文件，请重新拖入后再试。当前内容已保留。', true);
    }, 20000) };
    if (showingWaitScreen) {
      const first = [...names][0] || '文件';
      applicationShell.config.$('#filePreviewSource').textContent = `${first}${names.size > 1 ? ` 等 ${names.size} 个文件` : ''}`;
      status.textContent = '正在读取文件…';
      showPreviewLoading('正在读取文件…', first);
      skip.textContent = '关闭';
      applicationShell.actions.showView('filePreview');
    } else {
      applicationShell.actions.showToast('正在等待系统读取拖入文件…');
    }
  };
  let editing = false;
  const setEditing = async value => {
    hideOutlineTooltip();
    editing = value;
    if (value) { editor.value = source?.content || ''; content.classList.add('hidden'); editor.classList.remove('hidden'); editButton.textContent = '完成编辑'; editor.focus(); }
    else {
      editor.classList.add('hidden');
      content.classList.remove('hidden');
      editButton.textContent = '编辑';
      if (source) {
        const nextContent = editor.value;
        const changed = nextContent !== source.content;
        source.content = nextContent;
        if (changed || source.renderedFor !== nextContent) {
          const token = generation;
          if (nextContent.length > LARGE_PREVIEW_CHARS) {
            setBusy(true);
            status.textContent = '正在更新预览…';
            showPreviewLoading('正在更新预览…', `${source.fileName} · ${formatPreviewFileSize(nextContent.length)}`);
            await waitNextPaint();
          }
          const html = await renderDroppedNoteHtmlAsync(source.fileName, nextContent, {
            isCancelled: () => token !== generation,
            onProgress: pct => updatePreviewLoading(`正在更新预览… ${pct}%`)
          });
          if (token !== generation || html === null) return;
          source.renderedHtml = html;
          source.renderedFor = nextContent;
          content.innerHTML = html || '（空文档）';
          updateOutline();
          status.textContent = '尚未保存';
          setBusy(false);
        }
        if (!/\.txt$/i.test(source.fileName)) void renderPreviewDiagrams(content);
      }
    }
  };
  // 文件预览没有标签：切到别的标签只是把它隐藏，当前文件并没有关闭。之后再拖入时
  // 先显示新文件，隐藏的文件（连同未保存的修改）和它后面的队列排在新文件之后。
  const takeHiddenPreview = () => {
    if (!source || !view.classList.contains('hidden')) return [];
    if (editing) {
      source.content = editor.value;
      editing = false;
      editor.classList.add('hidden');
      content.classList.remove('hidden');
      editButton.textContent = '编辑';
    }
    const hidden = source;
    source = null;
    ++generation;
    const pending = [{ name: hidden.fileName, text: async () => hidden.content,
      ...(hidden.openedId ? { nativeFile: { id: hidden.openedId, token: hidden.fileToken } } : {}) }, ...queue];
    queue = [];
    return pending;
  };
  const isSavePopoverOpen = () => !dialog.classList.contains('hidden');
  const closeSavePopover = () => {
    dialog.classList.add('hidden');
    if (inlineLibRow) inlineLibRow.hidden = true;
    openSave.setAttribute('aria-expanded', 'false');
  };
  const renderLibraryChips = entries => {
    if (!libraryChips) return;
    const activeId = library.value;
    libraryChips.innerHTML = entries.map(({ item }) => {
      const id = applicationShell.actions.escapeHtml(item.id);
      const label = applicationShell.actions.escapeHtml(MemoKeepDirectoryTree.label(applicationShell.state.persistence.data.knowledgeBases, item.id));
      const active = item.id === activeId;
      return `<button type="button" class="file-preview-lib-chip${active ? ' active' : ''}" data-preview-lib="${id}" role="radio" aria-checked="${active}" title="${label}"><svg aria-hidden="true"><use href="#icon-folder"></use></svg><span>${label}</span></button>`;
    }).join('') || '<span class="file-preview-lib-empty">暂无知识库，点击右上角「+ 新建」</span>';
  };
  const refreshLibraries = () => {
    const selected = library.value || applicationShell.state.knowledge.selectedLibraryId;
    const entries = MemoKeepDirectoryTree.entries(applicationShell.state.persistence.data.knowledgeBases);
    library.innerHTML = '<option value="">请选择知识库</option>' + entries.map(({ item }) =>
      `<option value="${applicationShell.actions.escapeHtml(item.id)}">${applicationShell.actions.escapeHtml(MemoKeepDirectoryTree.label(applicationShell.state.persistence.data.knowledgeBases, item.id))}</option>`).join('');
    library.value = application.state.knowledge.libraryById(selected) ? selected : (applicationShell.state.persistence.data.knowledgeBases[0]?.id || '');
    renderLibraryChips(entries);
    submit.disabled = busy || !source || !applicationShell.state.persistence.data.knowledgeBases.length;
    saveStatus.textContent = applicationShell.state.persistence.data.knowledgeBases.length ? '' : '暂无知识库，请先点击「+ 新建」创建。';
  };
  if (libraryChips) {
    libraryChips.onclick = event => {
      if (busy) return;
      const chip = event.target.closest('[data-preview-lib]');
      if (!chip) return;
      library.value = chip.dataset.previewLib;
      libraryChips.querySelectorAll('[data-preview-lib]').forEach(btn => {
        const on = btn === chip;
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-checked', String(on));
      });
    };
  }
  const createInlineLibrary = async () => {
    if (busy || !inlineLibName) return;
    const raw = inlineLibName.value.trim().slice(0, 50);
    if (!raw) { inlineLibName.focus(); return; }
    const existing = applicationShell.state.persistence.data.knowledgeBases.find(
      item => !item.parentId && item.name.trim().toLocaleLowerCase() === raw.toLocaleLowerCase()
    );
    if (existing) {
      library.value = existing.id;
      inlineLibName.value = '';
      inlineLibRow.hidden = true;
      refreshLibraries();
      applicationShell.actions.showToast(`已选中已有目录「${existing.name}」`);
      return;
    }
    const id = applicationShell.config.uid();
    const now = new Date().toISOString();
    await application.persistence.transact(candidate => {
      candidate.knowledgeBases.push({
        id, name: raw, parentId: null, type: 'general', description: '', createdAt: now, updatedAt: now
      });
    });
    applicationShell.state.knowledge.selectedLibraryId = id;
    library.value = id;
    inlineLibName.value = '';
    inlineLibRow.hidden = true;
    applicationShell.actions.renderSidebarKnowledgeTree?.();
    refreshLibraries();
    applicationShell.actions.showToast(`已新建目录「${raw}」`);
  };
  if (inlineLibCreate) inlineLibCreate.onclick = () => { void createInlineLibrary(); };
  if (inlineLibName) {
    inlineLibName.onkeydown = event => {
      if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); void createInlineLibrary(); }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); inlineLibRow.hidden = true; title.focus(); }
    };
  }
  const setBusy = value => {
    busy = value;
    title.disabled = library.disabled = skip.disabled = applicationShell.config.$('#filePreviewNewLibrary').disabled = value;
    submit.disabled = value || !source || !applicationShell.state.persistence.data.knowledgeBases.length;
    editButton.disabled = value || !source;
    openSave.disabled = value || !source;
    saveOriginal.disabled = saveAs.disabled = saveAsSubmit.disabled = value || !source?.fileToken; saveLibrary.disabled = value || !source;
    saveAsName.disabled = value;
    saveAsCancels.forEach(button => { button.disabled = value; });
    applicationShell.config.$('#filePreviewCancel').disabled = applicationShell.config.$('#filePreviewCancelSave').disabled = value;
    dialog.setAttribute('aria-busy', String(value));
    saveAsDialog.setAttribute('aria-busy', String(value));
  };
  const next = async () => {
    if (source?.openedId) {
      try {
        await window.memoKeepDesktop.acknowledgeOpenedNoteFile(source.openedId);
        if (source.fileToken) await window.memoKeepDesktop.releaseOpenedNoteFile(source.fileToken);
        nativeIds.delete(source.openedId);
      } catch (error) {
        status.textContent = `无法关闭文件：${error.message}。内容已保留，可重试。`;
        return;
      }
    }
    source = null;
    setEditing(false);
    if (!queue.length) {
      if (!view.classList.contains('hidden')) applicationShell.actions.showView('libraries');
      // 关闭期间可能有新拖入的文件送达（当时它被排进了正在关闭的预览之后），再取一次系统队列。
      void applicationShell.actions.openExternalNoteFiles?.();
      return;
    }
    const file = queue.shift(), token = ++generation;
    title.value = file.name.replace(/\.(md|markdown|txt)$/i, '').slice(0, 100) || '未命名笔记';
    applicationShell.config.$('#filePreviewSource').textContent = `${file.name}${queue.length ? ` · 后续还有 ${queue.length} 个文件` : ''}`;
    status.textContent = '正在读取文件…';
    showPreviewLoading('正在加载预览…', file.name);
    skip.textContent = queue.length ? '跳过此文件' : '关闭';
    setBusy(true);
    applicationShell.actions.showView('filePreview');
    await waitNextPaint();
    if (token !== generation) return;
    try {
      const text = (await file.text()).replace(/^\uFEFF/, '');
      if (token !== generation) return;
      const isLarge = text.length > LARGE_PREVIEW_CHARS;
      if (isLarge) {
        status.textContent = `正在解析大文件（${formatPreviewFileSize(text.length)}）…`;
        updatePreviewLoading('正在解析文档…', `${file.name} · ${formatPreviewFileSize(text.length)}`);
        await waitNextPaint();
        if (token !== generation) return;
      }
      source = { fileName: file.name, content: text, ...(file.nativeFile ? {
        openedId: file.nativeFile.id, fileToken: file.nativeFile.token,
      } : {}) };
      content.classList.toggle('file-preview-plain', /\.txt$/i.test(file.name));
      const html = await renderDroppedNoteHtmlAsync(file.name, text, {
        isCancelled: () => token !== generation,
        onProgress: pct => updatePreviewLoading(`正在渲染预览… ${pct}%`)
      });
      if (token !== generation || html === null) return;
      source.renderedHtml = html;
      source.renderedFor = text;
      content.innerHTML = html;
      updateOutline();
      if (!text) content.textContent = '（空文档）';
      if (!/\.txt$/i.test(file.name)) void renderPreviewDiagrams(content);
      content.scrollTop = 0;
      status.textContent = '尚未保存';
    } catch (error) {
      status.textContent = `读取失败：${error.message}。可以跳过此文件。`;
    } finally {
      if (token === generation) { setBusy(false); openSave.focus(); }
    }
  };
  saveAsDialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  const hideSaveMenu = () => { saveMenu.classList.add('hidden'); if (!isSavePopoverOpen()) openSave.setAttribute('aria-expanded', 'false'); };
  const openLibrarySaveDialog = () => {
    if (busy || !source) return;
    hideSaveMenu();
    saveStatus.textContent = '';
    if (fileExt) fileExt.textContent = source.fileName.match(/\.(md|markdown|txt)$/i)?.[0] || '.md';
    if (inlineLibRow) inlineLibRow.hidden = true;
    refreshLibraries();
    dialog.classList.remove('hidden');
    openSave.setAttribute('aria-expanded', 'true');
    title.focus();
    title.select();
  };
  saveLibrary.onclick = openLibrarySaveDialog;
  openSave.onclick = () => {
    if (busy || !source) return;
    if (isSavePopoverOpen()) { closeSavePopover(); return; }
    if (!source.fileToken) { openLibrarySaveDialog(); return; }
    saveMenu.classList.toggle('hidden');
    openSave.setAttribute('aria-expanded', String(!saveMenu.classList.contains('hidden')));
  };
  const fileSaveStatus = message => {
    status.textContent = message;
    if (saveAsDialog.open) saveAsStatus.textContent = message;
  };
  const saveToOriginalDirectory = async requestedTitle => {
    hideSaveMenu();
    if (busy || !source) return;
    if (editing) await setEditing(false);
    setBusy(true); fileSaveStatus('正在保存到原文件目录…');
    let fileSaved = false;
    try {
      const saved = await saveDroppedNoteToOriginalDirectory(source, requestedTitle);
      if (saved?.saved === false) { fileSaveStatus('已取消覆盖，预览内容已保留'); return; }
      fileSaved = true;
      if (saved?.warning || saved?.receiptPending) {
        fileSaveStatus('文件已保存，回执待补记');
        saveAsDialog.close();
        applicationShell.actions.showToast('文件已保存，回执待补记');
        return;
      }
      if (source.openedId) await window.memoKeepDesktop.acknowledgeOpenedNoteFile(source.openedId);
      fileSaveStatus('已保存到原文件目录');
      saveAsDialog.close();
      applicationShell.actions.showToast('文件已保存到原文件目录');
    } catch (error) {
      fileSaveStatus(fileSaved ? '文件已保存，回执待补记' : `保存失败：${error.message}`);
      if (fileSaved) saveAsDialog.close();
      if (fileSaved) applicationShell.actions.showToast('文件已保存，回执待补记');
    } finally { setBusy(false); }
  };
  saveOriginal.onclick = () => saveToOriginalDirectory();
  saveAs.onclick = () => {
    if (busy || !source?.fileToken) return;
    hideSaveMenu();
    saveAsName.value = source.fileName.replace(/\.(md|markdown|txt)$/i, '');
    const extension = source.fileName.match(/\.(md|markdown|txt)$/i)?.[0] || '.md';
    applicationShell.config.$('#filePreviewSaveAsHint').textContent = `保存到原文件所在目录，扩展名保持为 ${extension}。同名文件需确认后才会覆盖。`;
    saveAsStatus.textContent = '';
    saveAsDialog.showModal();
    saveAsName.focus();
    saveAsName.select();
  };
  saveAsForm.onsubmit = async event => { event.preventDefault(); if (!busy) await saveToOriginalDirectory(saveAsName.value); };
  saveAsCancels.forEach(button => { button.onclick = () => { if (!busy) saveAsDialog.close(); }; });
  document.addEventListener('click', event => {
    if (!event.target.closest('.file-preview-save-wrap')) {
      saveMenu.classList.add('hidden');
      if (!busy && isSavePopoverOpen()) closeSavePopover();
      else openSave.setAttribute('aria-expanded', 'false');
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !busy && isSavePopoverOpen()) { event.preventDefault(); closeSavePopover(); openSave.focus(); }
  });
  applicationShell.config.$('#filePreviewCancelSave').onclick = () => { if (!busy) closeSavePopover(); };
  editButton.onclick = () => { if (!busy && source) void setEditing(!editing); };
  skip.onclick = () => { if (!busy) { closeSavePopover(); void next(); } };
  applicationShell.config.$('#filePreviewCancel').onclick = () => { if (!busy) closeSavePopover(); };
  applicationShell.config.$('#filePreviewNewLibrary').onclick = () => {
    if (busy || !inlineLibRow) return;
    inlineLibRow.hidden = !inlineLibRow.hidden;
    if (!inlineLibRow.hidden) { inlineLibName.value = ''; inlineLibName.focus(); }
  };
  applicationShell.config.$('#libraryDialog').addEventListener('close', () => {
    if (!isSavePopoverOpen()) return;
    library.value = applicationShell.state.knowledge.selectedLibraryId || '';
    saveStatus.textContent = '';
    refreshLibraries();
  });
  // Keep preview links from navigating the application away from unsaved content.
  content.addEventListener('click', event => { if (event.target.closest('a')) event.preventDefault(); });
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || !source) return;
    if (editing) await setEditing(false);
    setBusy(true);
    saveStatus.textContent = '正在保存…';
    try {
      const note = await saveDroppedNote(source, title.value, library.value);
      applicationShell.state.knowledge.selectedLibraryId = note.knowledgeBaseId;
      applicationShell.state.knowledge.knowledgeTreeCollapsed = false;
      applicationShell.state.knowledge.collapsedLibraryIds.delete(note.knowledgeBaseId);
      applicationShell.actions.saveCollapsedLibraryIds();
      closeSavePopover();
      applicationShell.actions.openMarkdownNoteEditor(note);
      applicationShell.actions.showToast(`已保存“${note.title}”`);
      setBusy(false);
      await next();
    } catch (error) {
      saveStatus.textContent = `保存失败：${error.message}。预览内容已保留，可重试。`;
      setBusy(false);
    }
  };
  // 弹窗可以临时接管拖入的文件（如插件的「导入 Markdown」）：接管期间不显示全局预览遮罩、不打开文件预览，
  // 文件交给 receiver.accept([{ name, text }])，拖动状态交给 receiver.drag(active)。
  // macOS 桌面版只认系统队列送来的文件（DOM 的 drop 只用来等待），送达后直接确认出队，不会再变成预览。
  let dropReceiver = null;
  applicationShell.actions.setFileDropReceiver = receiver => {
    dropReceiver = receiver || null;
    return () => { if (dropReceiver === receiver) dropReceiver = null; };
  };
  const showDrag = active => {
    if (dropReceiver) { overlay.hidden = true; dropReceiver.drag?.(active); return; }
    overlay.hidden = !active;
  };
  // 页面内开始的拖动（标签排序、编辑器内拖动）一定先触发本页的 dragstart；外部拖入的文件不会。
  let pageDrag = false;
  document.addEventListener('dragstart', () => { pageDrag = true; }, true);
  // 放下后标签会重新渲染，被拖的节点可能已移除收不到 dragend，所以放下时也复位。
  const endPageDrag = () => { pageDrag = false; };
  document.addEventListener('dragend', endPageDrag, true);
  window.addEventListener('drop', endPageDrag);
  const isFiles = event => !pageDrag && [...(event.dataTransfer?.types || [])].includes('Files');
  const clearDrag = () => { depth = 0; overlay.hidden = true; dropReceiver?.drag?.(false); };
  window.memoKeepDesktop?.onNativeFileDrag?.(active => { showDrag(active); if (!active) depth = 0; });
  // 最近一次拖入的文件名（来自系统拖放事件或桌面 DOM drop），用来识别「再次拖入同一个文件」。
  let recentDrop = null;
  const noteDrop = names => { recentDrop = { names: new Set(names), at: Date.now() }; };
  window.memoKeepDesktop?.onNativeFileDrop?.(names => {
    if (Array.isArray(names)) noteDrop(names.filter(name => typeof name === 'string').slice(0, 100));
  });
  window.memoKeepDesktop?.onNativeFileError?.(message => {
    const wasWaiting = nativeDropWait?.showingWaitScreen;
    clearNativeDropWait();
    clearDrag();
    if (!source && (busy || wasWaiting)) {
      if (busy) setBusy(false);
      if (!view.classList.contains('hidden')) applicationShell.actions.showView('libraries');
    }
    const reason = typeof message === 'string' ? message.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 240) : '';
    applicationShell.actions.showToast(reason || '系统无法接收拖入文件，请重试。当前内容已保留。', true);
  });
  applicationShell.actions.enqueueNativeFilePreviews = async files => {
    receivedNativeFiles(files);
    const fresh = files.filter(file => file.id && !nativeIds.has(file.id));
    const dropped = recentDrop && Date.now() - recentDrop.at < 10000 ? recentDrop.names : null;
    if (fresh.length) recentDrop = null;
    if (!fresh.length) {
      // 预览被隐藏时文件仍在队列里，再拖入同一个文件会被系统去重，只会再送来原记录：
      // 这时把它的预览显示回来。窗口获得焦点等其他原因重新取队列时不弹出。
      const known = id => id === source?.openedId || queue.some(item => item.nativeFile?.id === id);
      if (dropped && view.classList.contains('hidden') && !busy && !document.querySelector('dialog[open]')
          && files.some(file => dropped.has(file.name) && known(file.id))) {
        recentDrop = null;
        if (await application.editor.session.leaveActiveNoteEditor()) applicationShell.actions.showView('filePreview');
      }
      return true;
    }
    if (dropReceiver) {
      const receiver = dropReceiver;
      for (const file of fresh) nativeIds.add(file.id);
      try { receiver.accept(fresh.map(file => ({ name: file.name, text: async () => file.content }))); }
      finally {
        for (const file of fresh) {
          await window.memoKeepDesktop?.acknowledgeOpenedNoteFile?.(file.id);
          if (file.token) await window.memoKeepDesktop?.releaseOpenedNoteFile?.(file.token);
        }
      }
      return true;
    }
    if (!applicationShell.state.persistence.applicationDataReady || busy || document.querySelector('dialog[open]')) return false;
    if (!await application.editor.session.leaveActiveNoteEditor()) return false;
    const hidden = takeHiddenPreview();
    for (const file of fresh) {
      nativeIds.add(file.id);
      queue.push({ name: file.name, text: async () => file.content, nativeFile: file });
    }
    queue.push(...hidden);
    if (!source) await next();
    else {
      applicationShell.actions.showView('filePreview');
      status.textContent = `已加入 ${fresh.length} 个文件，保存或跳过当前文件后继续预览。`;
    }
    return true;
  };
  document.addEventListener('dragenter', event => {
    if (!isFiles(event)) return;
    event.preventDefault(); depth++;
    showDrag(true);
  }, true);
  document.addEventListener('dragover', event => {
    if (!isFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
  }, true);
  document.addEventListener('dragleave', event => {
    if (!isFiles(event)) return;
    if (--depth <= 0) clearDrag();
  }, true);
  window.addEventListener('blur', clearDrag);
  document.addEventListener('drop', async event => {
    if (!isFiles(event)) return;
    const files = [...event.dataTransfer.files];
    clearDrag();
    // Prevent browser navigation, while preserving existing image editor drops.
    event.preventDefault();
    const supported = files.filter(file => /\.(md|markdown|txt)$/i.test(file.name));
    if (!supported.length) return;
    event.stopImmediatePropagation();
    if (dropReceiver) {
      if (window.memoKeepDesktop?.nativeDocumentDrop === true) waitForNativeFiles(supported);
      else dropReceiver.accept(supported);
      return;
    }
    if (!applicationShell.state.persistence.applicationDataReady || busy) { applicationShell.actions.showToast('正在处理，请稍后再拖入文件', true); return; }
    if (document.querySelector('dialog[open]')) {
      applicationShell.actions.showToast('请先关闭当前弹窗，再拖入文档', true); return;
    }
    if (supported.length !== files.length) applicationShell.actions.showToast('已忽略不支持的文件，仅预览 Markdown 和 TXT 文档');
    if (window.memoKeepDesktop?.nativeDocumentDrop === true) {
      noteDrop(supported.map(file => file.name));
      // Only the OS-delivered queue grants the desktop permission to save a file.
      // A DOM File must not occupy that preview first or add a second copy later.
      waitForNativeFiles(supported);
      return;
    }
    if (view.classList.contains('hidden')) {
      setBusy(true);
      try { if (!await application.editor.session.leaveActiveNoteEditor()) return; }
      catch (error) { applicationShell.actions.showToast(`无法打开预览：${error.message}`, true); return; }
      finally { setBusy(false); }
      // 新拖入的文件先预览；之前被切走而隐藏的预览排在后面。
      queue = [...supported, ...takeHiddenPreview()];
      void next();
      return;
    }
    queue.push(...supported);
    status.textContent = `已加入 ${supported.length} 个文件，保存或跳过当前文件后继续预览。`;
  }, true);
}
