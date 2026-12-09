(function expose(root) {
  function createEditorOutline({ state, config, actions, env, session, features }) {
    const setOutlinePreview = visible => {
      env.clearTimeout(session.outlineCloseTimer);
      if (session.outlinePinned) return;
      session.richWorkspace.classList.toggle('is-outline-preview', Boolean(visible));
    };

    const scheduleOutlineClose = () => {
      env.clearTimeout(session.outlineCloseTimer);
      if (session.outlinePinned) return;
      session.outlineCloseTimer = env.setTimeout(() => features.setOutlinePreview(false), 140);
    };

    const positionOutlineHoverTarget = () => {
      session.outlinePositionFrame = null;
      // 长笔记分帧载入期间高度每帧都在变，载入完成后会重新定位。
      if (session.richEditor?.root.dataset.memokeepLoading !== undefined) return;
      if (!session.noteScrollViewport || !session.richWorkspace.isConnected || !session.outlineHoverTarget.isConnected) return;
      const workspaceRect = session.richWorkspace.getBoundingClientRect();
      const viewportRect = session.noteScrollViewport.getBoundingClientRect();
      // 固定的大纲是 sticky：正文还没滚到位时它停在更靠下的原位，WebKit 的 sticky 参照也和 Chrome 不完全一样。
      // 列表高度按面板实际所在的位置算（先量，下面才写样式），否则面板底部会超出可见区域，最后几项滚不到。
      const pinnedPanelTop = session.outlinePinned ? session.outlinePanel.getBoundingClientRect().top : null;
      const scrollRange = session.noteScrollViewport.scrollHeight - session.noteScrollViewport.clientHeight;
      session.backToTopButton.hidden = session.editorMode !== 'note' || scrollRange <= 0 || session.noteScrollViewport.scrollTop <= scrollRange * 0.5;
      session.backToTopButton.style.right = `${Math.max(18, env.window.innerWidth - viewportRect.right + 24)}px`;
      session.backToTopButton.style.bottom = `${Math.max(78, env.window.innerHeight - viewportRect.bottom + 24)}px`;
      const toolbarRect = session.richToolbar.getBoundingClientRect();
      // Reading hides the formatting toolbar, but the sticky tab bar remains visible.
      const tabsRect = session.noteScrollViewport.querySelector('.note-tabs-bar')?.getBoundingClientRect();
      const preferredViewportTop = Math.max(viewportRect.top, toolbarRect.bottom, tabsRect?.bottom || 0) + 18;
      const minTop = 18;
      const maxTop = Math.max(minTop, workspaceRect.height - session.outlineHoverTarget.offsetHeight - 18);
      const nextTop = Math.max(minTop, Math.min(maxTop, preferredViewportTop - workspaceRect.top));
      const roundedTop = Math.round(nextTop);
      // 可见区域的底边：滚动区域和窗口取较小的那个。
      const visibleBottom = Math.min(viewportRect.bottom, env.window.innerHeight || viewportRect.bottom) - 18;
      const panelTop = pinnedPanelTop === null ? preferredViewportTop : Math.max(pinnedPanelTop, preferredViewportTop);
      const outlineListHeight = Math.max(120, visibleBottom - panelTop - 48);
      session.outlineHoverTarget.style.top = `${roundedTop}px`;
      if (!session.outlinePinned) session.outlinePanel.style.setProperty('--note-outline-content-top', `${roundedTop}px`);
      session.outlinePanel.style.setProperty('--note-outline-sticky-top', `${Math.round(preferredViewportTop - viewportRect.top)}px`);
      session.outlinePanel.style.setProperty('--note-outline-list-height', `${Math.round(outlineListHeight)}px`);
    };

    const scheduleOutlineHoverTargetPosition = () => {
      if (session.outlinePositionFrame !== null) return;
      session.outlinePositionFrame = env.window.requestAnimationFrame(features.positionOutlineHoverTarget);
    };

    const setOutlinePinned = pinned => {
      session.outlinePinned = Boolean(pinned);
      env.clearTimeout(session.outlineCloseTimer);
      session.richWorkspace.classList.toggle('is-outline-pinned', session.outlinePinned);
      session.richWorkspace.classList.toggle('is-outline-preview', !session.outlinePinned);
      session.outlinePin.classList.toggle('active', session.outlinePinned);
      session.outlinePin.setAttribute('aria-pressed', String(session.outlinePinned));
      session.outlinePin.setAttribute('aria-label', session.outlinePinned ? '取消固定大纲' : '固定大纲');
      session.outlinePin.title = session.outlinePinned ? '取消固定大纲' : '固定大纲';
      env.localStorage.setItem(config.NOTE_OUTLINE_PINNED_KEY, String(session.outlinePinned));
      features.positionOutlineHoverTarget();
    };

    // 大纲高亮「当前章节」（design/prototype/outline-follow-20261126.html，A 版）：
    // 正文滚动时，最后一个越过阅读线（可见区域上方 1/4）的标题就是当前章节；光标移动时按光标所在的标题。
    // 当前项浅底蓝字，所属的上级标题字色加深（.trail）；当前项快移出大纲可见范围时，大纲跟着滚。
    const outlineHeadings = () => session.outlineRendered?.nodes
      || [...session.richEditor.root.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter(heading => heading.textContent.trim());

    const revealOutlineRow = row => {
      const list = session.outlineList;
      // 鼠标在大纲上时不动它，免得和用户自己滚大纲抢。
      if (!list.clientHeight || session.outlinePanel?.matches(':hover')) return;
      const listRect = list.getBoundingClientRect(), rowRect = row.getBoundingClientRect();
      if (rowRect.top >= listRect.top + 24 && rowRect.bottom <= listRect.bottom - 24) return;
      list.scrollTo({ top: list.scrollTop + (rowRect.top + rowRect.height / 2) - (listRect.top + listRect.height / 2), behavior: 'smooth' });
    };

    const paintActiveOutline = (activeIndex, { force = false, reveal = true } = {}) => {
      if (!force && activeIndex === session.outlineActiveIndex) return;
      session.outlineActiveIndex = activeIndex;
      const headings = outlineHeadings(), levels = headings.map(heading => Number(heading.tagName.slice(1)));
      const buttons = [...session.outlineList.querySelectorAll('[data-outline-index]')];
      // 大纲里收起的子标题不显示：高亮显示出来的那个上级。
      let shown = -1;
      if (activeIndex >= 0) for (const button of buttons) { const index = Number(button.dataset.outlineIndex); if (index <= activeIndex) shown = index; }
      const trail = new Set();
      for (let index = shown - 1, level = levels[shown]; shown >= 0 && index >= 0 && level > 1; index--) {
        if (levels[index] < level) { trail.add(index); level = levels[index]; }
      }
      let activeRow = null;
      for (const button of buttons) {
        const index = Number(button.dataset.outlineIndex), row = button.parentElement;
        row.classList.toggle('active', index === shown);
        row.classList.toggle('trail', trail.has(index));
        if (index === shown) { activeRow = row; button.setAttribute('aria-current', 'location'); } else button.removeAttribute('aria-current');
      }
      if (reveal && activeRow) revealOutlineRow(activeRow);
    };

    const updateActiveOutlineItem = () => {
      if (!session.richEditor) return;
      // 用 Quill 记下的选区，不调 getSelection()：后者会读浏览器选区，强制整页样式重算（长笔记里每次几十毫秒）。
      const range = session.richEditor.selection?.savedRange || session.richEditor.getSelection();
      // 组字中 WebKit 会报一次「选区到了开头」，不跟着跳，免得大纲高亮闪一下。
      if (!range || session.outlineJumpIndex != null || session.richEditor.composition?.isComposing) return;
      let activeIndex = -1;
      outlineHeadings().forEach((heading, index) => {
        const blot = env.window.Quill.find(heading);
        if (blot && session.richEditor.getIndex(blot) <= range.index) activeIndex = index;
      });
      paintActiveOutline(activeIndex);
    };

    // 阅读线：工具栏（和标签栏）下沿到可见区域底部之间，上方 1/4 处。
    const outlineReadingLine = () => {
      const viewport = session.noteScrollViewport.getBoundingClientRect();
      const tabs = session.noteScrollViewport.querySelector('.note-tabs-bar')?.getBoundingClientRect();
      const top = Math.max(viewport.top, session.richToolbar?.getBoundingClientRect().bottom || 0, tabs?.bottom || 0);
      return top + (viewport.bottom - top) * 0.25;
    };

    const updateOutlineFromScroll = () => {
      session.outlineScrollFrame = null;
      // 点了大纲、正在平滑滚过去：保持点中的那一项，不让中间经过的标题一个个闪过去。
      if (!session.richEditor || !session.noteScrollViewport || session.editorMode !== 'note' || session.outlineJumpIndex != null) return;
      const headings = outlineHeadings();
      if (!headings.length) return;
      const viewport = session.noteScrollViewport, line = outlineReadingLine();
      const atBottom = viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 2;
      let active = -1, first = -1, last = -1;
      headings.forEach((heading, index) => {
        const rect = heading.getBoundingClientRect();
        if (!rect.height) return; // 折叠、速览里隐藏的标题
        if (first < 0) first = index;
        last = index;
        if (rect.top <= line) active = index;
      });
      // 滚到底：最后几个标题够不着阅读线，按最后一个算；还没滚到第一个标题时选第一个。
      paintActiveOutline(atBottom ? last : active >= 0 ? active : first);
    };

    const scheduleOutlineFromScroll = () => {
      if (session.outlineScrollFrame != null) return;
      session.outlineScrollFrame = env.window.requestAnimationFrame(features.updateOutlineFromScroll);
    };

    // 点大纲跳到标题：标题停在阅读线上方一点（停在屏幕中间的话，再滚一下高亮就退回上一个标题）。
    const jumpToOutlineHeading = index => {
      const heading = outlineHeadings()[index], viewport = session.noteScrollViewport;
      if (!heading) return false;
      session.outlineJumpIndex = index;
      paintActiveOutline(index, { reveal: false });
      const release = () => {
        env.clearTimeout(session.outlineJumpTimer);
        session.outlineJumpTimer = env.setTimeout(() => {
          session.outlineJumpIndex = null;
          viewport?.removeEventListener('scroll', release);
        }, 160);
      };
      if (viewport) {
        viewport.addEventListener('scroll', release, { passive: true });
        const target = viewport.scrollTop + heading.getBoundingClientRect().top - (outlineReadingLine() - 8);
        viewport.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
      } else heading.scrollIntoView({ behavior: 'smooth', block: 'start' });
      release();
      return true;
    };

    // 大纲标题栏的「全部收起 / 全部展开」：有收起的就全部展开，否则把有子标题的都收起。
    const outlineParents = headings => headings.filter((heading, index) => Number(headings[index + 1]?.tagName.slice(1)) > Number(heading.tagName.slice(1)));
    const syncOutlineFold = headings => {
      const fold = session.outlineFold;
      if (!fold) return;
      const parents = outlineParents(headings);
      fold.hidden = !parents.length;
      const anyCollapsed = parents.some(heading => session.collapsedOutlineHeadings.has(heading));
      const label = anyCollapsed ? '全部展开' : '全部收起';
      fold.setAttribute('aria-label', label); fold.title = label;
      fold.setAttribute('aria-expanded', String(!anyCollapsed));
      fold.innerHTML = anyCollapsed
        ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/></svg>'
        : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 20 5-5 5 5"/><path d="m7 4 5 5 5-5"/></svg>';
    };
    const toggleAllOutline = () => {
      if (!session.richEditor) return;
      const headings = [...session.richEditor.root.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter(heading => heading.textContent.trim());
      const parents = outlineParents(headings);
      if (parents.some(heading => session.collapsedOutlineHeadings.has(heading))) parents.forEach(heading => session.collapsedOutlineHeadings.delete(heading));
      else parents.forEach(heading => session.collapsedOutlineHeadings.add(heading));
      session.outlineList.scrollTop = 0;
      features.renderNoteOutline();
    };

    const renderNoteOutline = () => {
      if (!session.richEditor) return;
      const headings = [...session.richEditor.root.querySelectorAll('h1, h2, h3, h4, h5, h6')]
      .filter(heading => heading.textContent.trim());
      // 标题、层级和折叠状态都没变（打字、回车通常如此）：只更新高亮，不重建大纲。
      // 每次重建会让大纲的几十个条目重新排版，连带整页重排（长笔记里一次回车几十毫秒）。
      const signature = headings.map(heading => `${heading.tagName}\u0001${heading.textContent.trim()}\u0001${session.collapsedOutlineHeadings.has(heading) ? 1 : 0}`).join('\u0002');
      const previous = session.outlineRendered;
      if (previous && previous.signature === signature && previous.nodes.length === headings.length && previous.nodes.every((node, index) => node === headings[index]) && session.outlineList.isConnected) {
        // 打字时走这里：结构没变就什么都不做，高亮由光标（selection-change）和滚动各自更新。
        return;
      }
      session.outlineRendered = { signature, nodes: headings };
      syncOutlineFold(headings);
      session.outlineList.replaceChildren();
      if (!headings.length) {
        const empty = env.window.document.createElement('p');
        empty.className = 'note-outline-empty';
        empty.textContent = '添加标题后，将自动生成目录';
        session.outlineList.append(empty);
        return;
      }
      let hiddenBelowLevel = null;
      headings.forEach((heading, index) => {
        const level = Number(heading.tagName.slice(1));
        if (hiddenBelowLevel !== null && level > hiddenBelowLevel) return;
        hiddenBelowLevel = null;
        const hasChildren = Number(headings[index + 1]?.tagName.slice(1)) > level;
        const collapsed = hasChildren && session.collapsedOutlineHeadings.has(heading);
        if (collapsed) hiddenBelowLevel = level;
        const row = env.window.document.createElement('div');
        row.className = `note-outline-item level-${level}`;
        if (hasChildren) {
          const toggle = env.window.document.createElement('button');
          toggle.type = 'button';
          toggle.className = 'note-outline-toggle';
          toggle.setAttribute('aria-expanded', String(!collapsed));
          toggle.setAttribute('aria-label', `${collapsed ? '展开' : '收起'}「${heading.textContent.trim()}」的子标题`);
          toggle.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>';
          toggle.onclick = () => {
            if (collapsed) session.collapsedOutlineHeadings.delete(heading);
            else session.collapsedOutlineHeadings.add(heading);
            const scrollTop = session.outlineList.scrollTop;
            features.renderNoteOutline();
            session.outlineList.scrollTop = scrollTop;
            session.outlineList.querySelector(`[data-outline-index="${index}"]`)?.previousElementSibling?.focus({ preventScroll: true });
          };
          row.append(toggle);
        } else {
          const spacer = env.window.document.createElement('span');
          spacer.className = 'note-outline-spacer';
          row.append(spacer);
        }
        const button = env.window.document.createElement('button');
        button.type = 'button';
        button.className = 'note-outline-link';
        button.dataset.outlineIndex = String(index);
        button.textContent = heading.textContent.trim();
        button.title = heading.textContent.trim();
        row.append(button);
        session.outlineList.append(row);
      });
      // 重建后按原来的当前项重画一次（不滚大纲），再按滚动位置校正。
      if (session.outlineActiveIndex != null) paintActiveOutline(session.outlineActiveIndex, { force: true, reveal: false });
      features.scheduleOutlineFromScroll();
    };
    return { setOutlinePreview, scheduleOutlineClose, positionOutlineHoverTarget, scheduleOutlineHoverTargetPosition, setOutlinePinned, updateActiveOutlineItem,
      updateOutlineFromScroll, scheduleOutlineFromScroll, jumpToOutlineHeading, renderNoteOutline, toggleAllOutline };
  }
  Object.assign(root.MemoKeepShell ||= {}, { createEditorOutline });
})(globalThis);
