// 桌面和移动共用。目录由画布路径派生，检索只在列表发起。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});
  function normalizeOrganization({ folder = '', tags = [], favorite = false } = {}) {
    const parts = folder.split('/').map(x => x.trim()).filter(Boolean);
    if (parts.length > 8 || parts.some(x => [...x].length > 40 || /^\.{1,2}$|\p{Cc}/u.test(x))) {
      throw new Error('目录最多 8 层，每层 1–40 字，不能使用 . 或 ..');
    }
    const unique = new Map();
    for (const raw of Array.isArray(tags) ? tags : tags.split(/[,，]/)) {
      const tag = raw.trim();
      if (tag && !unique.has(tag.toLowerCase())) unique.set(tag.toLowerCase(), tag);
    }
    const labels = [...unique.values()];
    if (labels.length > 20 || labels.some(t => [...t].length > 32 || /\p{Cc}/u.test(t))) {
      throw new Error('最多 20 个标签，每个标签不超过 32 字');
    }
    return { folder: parts.join('/'), tags: labels, favorite: !!favorite };
  }
  function organizationOf(info) {
    try { return normalizeOrganization(info.layout?.organization); }
    catch { return normalizeOrganization(); }
  }
  function matchesScope(org, { folder, tag, favorite }) {
    return (!favorite || org.favorite) && (!tag || org.tags.some(t => t.toLowerCase() === tag))
      && (!folder || (folder === '/' ? !org.folder : org.folder === folder || org.folder.startsWith(folder + '/')));
  }
  function node(type, text, cls) {
    const el = global.document.createElement(type);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    return el;
  }
  function button(text, click) {
    const el = node('button', text);
    el.type = 'button';
    el.onclick = click;
    return el;
  }
  function edit(root, info, org, folders, tags, save) {
    const dialog = node('dialog', '', 'mk-library-dialog');
    dialog.innerHTML = `<form><strong></strong>
      <label>画布目录<input name="folder" placeholder="例如 学习/Kafka，留空移出目录" list="mk-folders"></label>
      <datalist id="mk-folders"></datalist>
      <label>标签<input name="tags" placeholder="用逗号分隔"></label>
      <div class="mk-library-tags"></div>
      <label><input type="checkbox" name="favorite"> 收藏画布</label>
      <output role="alert"></output>
      <footer><button type="button">取消</button><button type="submit">保存</button></footer></form>`;
    const form = dialog.firstChild, fields = form.elements;
    form.querySelector('strong').textContent = '整理 · ' + info.title;
    fields.folder.value = org.folder;
    fields.tags.value = org.tags.join('，');
    fields.favorite.checked = org.favorite;
    for (const path of folders) form.querySelector('datalist').append(new Option(path, path));
    for (const [key, tag] of tags) {
      form.querySelector('.mk-library-tags').append(button('#' + tag, () => {
        const values = fields.tags.value.split(/[,，]/).map(t => t.trim()).filter(Boolean);
        const rest = values.filter(t => t.toLowerCase() !== key);
        fields.tags.value = (rest.length === values.length ? [...rest, tag] : rest).join('，');
      }));
    }
    form.querySelector('footer button').onclick = () => dialog.close();
    dialog.onclose = () => dialog.remove();
    form.onsubmit = async event => {
      event.preventDefault();
      const submit = form.querySelector('[type=submit]');
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        await save(normalizeOrganization({ folder: fields.folder.value, tags: fields.tags.value, favorite: fields.favorite.checked }));
        dialog.close();
      } catch (error) { form.querySelector('output').textContent = error.message; }
      finally { submit.disabled = false; }
    };
    root.append(dialog);
    dialog.showModal();
  }

  function mountCanvasLibrary(root, { store, canvases, state, onOpen, toast, extraFolders = [] }) {
    const slot = root.querySelector('[data-canvas-library]');
    const bar = node('div', '', 'mk-library-bar');
    const results = node('div', '', 'mk-library-results');
    slot.replaceChildren(bar, results);
    const input = node('input');
    input.type = 'search';
    input.id = 'mk-library-query';
    input.className = 'mk-canvas-search';
    input.placeholder = '搜索画布、标签、文本框、便利贴、定位点';
    input.setAttribute('aria-label', input.placeholder);
    input.value = state.query || '';
    const folders = new Set(), tags = new Map();
    const byId = new Map(canvases.map(c => [c.canvasId, c]));
    const rows = [];
    for (const card of root.querySelectorAll('[data-library-card]')) {
      const info = byId.get(card.dataset.libraryCard);
      if (!info) continue;
      const row = { info, card, org: organizationOf(info) };
      rows.push(row);
      const actions = node('div', '', 'mk-library-actions');
      actions.onclick = e => e.stopPropagation();
      card.append(actions);
      const star = button('', async () => {
        try { await save({ ...row.org, favorite: !row.org.favorite }); }
        catch (error) { toast(error.message, true); }
      });
      const organize = button('整理', () => edit(root, info, row.org, folders, tags, save));
      actions.append(star, organize);
      async function save(next) {
        if (star.disabled) return;
        star.disabled = organize.disabled = true;
        try {
          info.layout = await store.organize(info.canvasId, next);
          row.org = organizationOf(info);
          if (bar.isConnected) refresh();
        } finally { star.disabled = organize.disabled = false; }
      }
      row.decorate = () => {
        const { folder, tags: labels, favorite } = row.org;
        const parts = folder.split('/');
        if (folder) parts.forEach((_, i) => folders.add(parts.slice(0, i + 1).join('/')));
        labels.forEach(t => tags.set(t.toLowerCase(), t));
        star.textContent = favorite ? '★' : '☆';
        star.setAttribute('aria-pressed', String(favorite));
        star.title = favorite ? '取消收藏' : '收藏';
        star.setAttribute('aria-label', star.title);
        organize.textContent = [folder, ...labels.map(t => '#' + t)].filter(Boolean).join('  ') || '整理';
        organize.title = '整理目录和标签 · ' + organize.textContent;
      };
    }
    let activePop = null;
    const closePop = () => {
      if (!activePop) return;
      activePop.cleanup();
      activePop = null;
    };
    function filter(key, label, options) {
      const items = [['', label], ...options];
      const currentVal = state[key] || '';
      const valid = items.some(([v]) => v === currentVal);
      if (!valid) state[key] = '';
      const currentLabel = items.find(([v]) => v === (state[key] || ''))?.[1] || label;
      const btn = node('button', '', 'mk-lib-select');
      btn.type = 'button';
      btn.setAttribute('aria-label', label);
      btn.setAttribute('aria-haspopup', 'listbox');
      btn.setAttribute('aria-expanded', 'false');
      btn.innerHTML = `<span>${currentLabel}</span><svg class="mk-lib-caret" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5L6 7.5L9 4.5"/></svg>`;
      btn.onclick = (e) => {
        e.stopPropagation();
        if (activePop && activePop.btn === btn) { closePop(); return; }
        closePop();
        const pop = node('div', '', 'mk-lib-pop');
        pop.setAttribute('role', 'listbox');
        pop.setAttribute('aria-label', label);
        for (const [value, name] of items) {
          const opt = node('button', '', 'mk-lib-opt');
          opt.type = 'button';
          opt.setAttribute('role', 'option');
          const on = (state[key] || '') === value;
          opt.setAttribute('aria-selected', String(on));
          if (on) opt.classList.add('on');
          opt.innerHTML = `<span class="mk-lib-tick">${on ? '✓' : ''}</span><span>${name}</span>`;
          opt.onclick = (ev) => {
            ev.stopPropagation();
            state[key] = value;
            closePop();
            btn.querySelector('span').textContent = name;
            search();
          };
          pop.append(opt);
        }
        document.body.append(pop);
        const rect = btn.getBoundingClientRect();
        const popW = Math.max(168, pop.offsetWidth);
        const left = Math.max(12, Math.min(rect.left, global.innerWidth - popW - 12));
        const top = Math.min(rect.bottom + 6, global.innerHeight - pop.offsetHeight - 12);
        pop.style.left = `${left}px`;
        pop.style.top = `${Math.max(12, top)}px`;
        pop.style.minWidth = `${popW}px`;
        btn.setAttribute('aria-expanded', 'true');
        const onDocDown = (ev) => {
          if (!pop.contains(ev.target) && ev.target !== btn && !btn.contains(ev.target)) closePop();
        };
        const onKey = (ev) => { if (ev.key === 'Escape') closePop(); };
        document.addEventListener('pointerdown', onDocDown, true);
        document.addEventListener('keydown', onKey, true);
        activePop = {
          btn,
          cleanup() {
            document.removeEventListener('pointerdown', onDocDown, true);
            document.removeEventListener('keydown', onKey, true);
            btn.setAttribute('aria-expanded', 'false');
            pop.remove();
          },
        };
      };
      return btn;
    }
    const favorites = button('★ 收藏', () => { state.favorite = !state.favorite; search(); });
    const clear = button('重置', () => {
      closePop();
      Object.assign(state, { folder: '', tag: '', favorite: false, query: '' });
      input.value = '';
      refresh();
    });
    function refresh() {
      closePop();
      folders.clear(); tags.clear();
      for (const f of extraFolders) if (f) folders.add(f);
      rows.forEach(row => row.decorate());
      const paths = [...folders].sort().map(path => [path, path]);
      bar.replaceChildren(input, filter('folder', '全部目录', [['/', '未归类'], ...paths]),
        filter('tag', '全部标签', tags), favorites, clear);
      search();
    }
    let timer, generation = 0;
    function search() {
      clearTimeout(timer);
      const request = ++generation;
      const valid = () => request === generation && bar.isConnected;
      const query = input.value.trim().toLowerCase();
      state.query = input.value;
      favorites.setAttribute('aria-pressed', String(!!state.favorite));
      clear.disabled = !(input.value || state.favorite || state.folder || state.tag);
      results.replaceChildren();
      const ids = new Set();
      let count = 0;
      function hit(info, target, type, text) {
        count++;
        const result = button('', () => onOpen(info.canvasId, target));
        result.append(node('b', info.title + ' · ' + type), node('span', text));
        results.append(result);
      }
      for (const { info, org, card } of rows) {
        card.hidden = true;
        if (!matchesScope(org, state)) continue;
        ids.add(info.canvasId);
        card.hidden = !!query && ![info.title, org.folder, ...org.tags].some(t => t.toLowerCase().includes(query));
        if (!card.hidden) count++;
        if (query) for (const a of info.layout?.anchors || []) {
          if (a.name.toLowerCase().includes(query)) hit(info, { anchorId: a.id }, '定位点', a.name);
        }
      }
      const status = node('small');
      status.setAttribute('role', 'status');
      results.append(status);
      const done = () => { status.textContent = count || !rows.length ? '' : '没有符合条件的画布或内容'; };
      if (!query || !ids.size) return done();
      async function page(after) {
        if (!valid()) return;
        status.textContent = '正在搜索正文…';
        try {
          const hits = await store.searchNotes(query, after, [...ids]);
          if (!valid()) return;
          status.remove();
          for (const item of hits.slice(0, 50)) {
            if (ids.has(item.canvasId)) hit(byId.get(item.canvasId), item, item.kind === 'textbox' ? '文本框' : '便利贴', item.snippet);
          }
          results.append(status);
          done();
          if (hits.length > 50) status.append(button('更多正文结果', () => page(hits[49].cursor)));
        } catch (error) {
          if (valid()) status.textContent = '正文搜索失败：' + error.message;
        }
      }
      timer = setTimeout(() => page(0), 180);
    }
    input.oninput = search;
    refresh();
  }
  Object.assign(NS, { normalizeOrganization, organizationOf, matchesScope, mountCanvasLibrary });
})(typeof window !== 'undefined' ? window : globalThis);
