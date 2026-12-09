(function expose(root) {
  const PERMISSIONS = {
    mic: ['mic', '麦克风', '录下你说的话'],
    speech: ['mic', '语音识别', '把语音转成文字，只在本机识别'],
    store: ['disk', '在本机保存文件', '录音和文字存在这台电脑的数据目录里'],
    screen: ['screen', '屏幕录制', '截图时读取屏幕画面'],
    folder: ['out', '写入你选的文件夹', '只写你指定的那个目录']
  };
  const ICONS = {
    chart: '<path d="M5 20v-5M12 20V5M19 20v-9"/>',
    crop: '<path d="M6 2v16h16M2 6h16v16"/>',
    flow: '<rect x="3" y="3" width="7" height="6" rx="1.5"/><rect x="14" y="15" width="7" height="6" rx="1.5"/><path d="M6.5 9v5a4 4 0 0 0 4 4H14"/>',
    wand: '<path d="m4 20 11-11M14 4v3M12.5 5.5h3M19 9v3M17.5 10.5h3M18 3v2"/>',
    out: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM12 16v-6M9.5 12.5 12 10l2.5 2.5"/>',
    wins: '<rect x="3" y="7" width="13" height="13" rx="2"/><path d="M8 7V6a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-3"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5"/>',
    flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
    talk: '<path d="M4 5h16v10H9l-5 4V5Z"/><path d="M8 9h8M8 12h5"/>',
    'book-open': '<path d="M3 4h6a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H3ZM21 4h-6a3 3 0 0 0-3 3v13a2 2 0 0 1 2-2h7Z"/>',
    pr: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7M18 15.5V9a3 3 0 0 0-3-3h-4M13 4l-2 2 2 2"/>',
    disk: '<path d="M22 12H2M5.5 5 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-7a2 2 0 0 0-1.8-1H7.3a2 2 0 0 0-1.8 1Z"/>',
    screen: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    back: '<path d="m15 6-6 6 6 6"/>',
    next: '<path d="m9 6 6 6-6 6"/>',
    close: '<path d="m6 6 12 12M6 18 18 6"/>',
    trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>',
    puzzle: '<path d="M9 4h4v2.5a1.75 1.75 0 1 0 3.5 0V4H20v5h-2.2a1.75 1.75 0 1 0 0 3.5H20V20h-5v-2.2a1.75 1.75 0 1 0-3.5 0V20H4v-6h2.2a1.75 1.75 0 1 0 0-3.5H4V4h5"/>'
  };
  const HUES = ['blue', 'green', 'amber', 'violet', 'teal', 'rose'];
  const SLIDE_MS = 6000;
  const icon = name => `<svg class="plugin-icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ICONS.puzzle}</svg>`;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));

  function create({ container, manifests, groups = [], getSettings, onSetState, onOpen, showToast, escapeHtml = escape }) {
    const document = container.ownerDocument;
    const window = document.defaultView;
    const model = root.MemoKeepPluginState;
    const view = { tab: 'market', query: '', detail: null, slide: 0, shot: 0, zoom: null };
    const busy = new Set(), changing = new Set();
    let destroyed = false, toastTimer, dialogResolve = null;
    const byId = id => manifests.find(manifest => manifest.id === id);
    const stateOf = manifest => model.stateOf(getSettings(), manifest);
    const e = value => escapeHtml(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    const permissions = manifest => manifest.permissions || [];
    const installed = () => manifests.filter(manifest => stateOf(manifest) !== 'none');
    const usageOf = manifest => manifest.nav ? '侧栏「插件」' : manifest.usage || manifest.adds?.[0] || '在应用内使用';
    const kindOf = manifest => manifest.nav ? '独立页面' : '增强功能';
    const hueOf = manifest => HUES.includes(manifest.hue) ? manifest.hue : 'blue';
    const shotsOf = manifest => manifest.shots?.length ? manifest.shots : manifest.preview ? [{ src: manifest.preview, caption: '' }] : [];
    const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    // 「最近新上架」：按更新日期取最新的三个。
    const recent = [...manifests].sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || ''))).slice(0, 3);

    container.innerHTML = `<div class="plugins-head"><h1>插件</h1>
      <div class="plugins-tabs" role="tablist" aria-label="插件">
        <button type="button" id="pluginsMarketTab" role="tab" aria-controls="pluginsMarket" data-plugin-tab="market">发现</button>
        <button type="button" id="pluginsInstalledTab" role="tab" aria-controls="pluginsInstalled" data-plugin-tab="mine">已安装 <em id="pluginsInstalledCount"></em></button>
      </div>
      <label class="plugins-search">${icon('search')}<input id="pluginsSearch" type="search" placeholder="找插件" aria-label="找插件" autocomplete="off"></label>
    </div><div class="plugins-body">
      <div id="pluginsMarket" role="tabpanel" aria-labelledby="pluginsMarketTab"></div>
      <div id="pluginsInstalled" role="tabpanel" aria-labelledby="pluginsInstalledTab" hidden></div>
    </div>
    <div class="plugins-scrim" data-plugin-close></div>
    <aside id="pluginsDetail" class="plugins-drawer" role="dialog" aria-modal="true" aria-labelledby="pluginsDetailTitle"></aside>
    <div class="plugins-lightbox" role="dialog" aria-modal="true" aria-label="效果图大图" hidden></div>
    <div class="plugins-action-toast" role="status" hidden><span></span><button type="button">打开</button></div>`;
    const $ = selector => container.querySelector(selector);
    const dialog = document.createElement('dialog');
    dialog.id = 'pluginsConfirmDialog';
    dialog.className = 'app-confirm-dialog plugins-confirm-dialog';
    dialog.setAttribute('aria-labelledby', 'pluginsConfirmTitle');
    dialog.setAttribute('aria-describedby', 'pluginsConfirmMessage');
    document.body.append(dialog);

    function newTag(manifest) {
      return manifest.isNew && !(getSettings()?.pluginsSeen || []).includes(manifest.id) ? '<span class="plugin-new">新</span>' : '';
    }

    function tile(manifest, size = '') {
      return `<span class="plugin-picture ${size}" data-hue="${hueOf(manifest)}">${icon(manifest.icon)}</span>`;
    }

    function installButton(manifest, { primary = true, label = '安装' } = {}) {
      if (busy.has(manifest.id)) return '<button type="button" class="plugin-button done" disabled>正在安装…</button>';
      if (stateOf(manifest) === 'none') return `<button type="button" class="plugin-button ${primary ? 'primary' : 'soft'}" data-plugin-install="${e(manifest.id)}">${e(label)}</button>`;
      return `<span class="plugin-button done">${stateOf(manifest) === 'on' ? '已安装' : '已停用'}</span>`;
    }

    // 列表行右侧：没装就「安装」，装了能打开就「打开」，停用了就「启用」。
    function rowAction(manifest) {
      const state = stateOf(manifest);
      if (busy.has(manifest.id) || state === 'none') return installButton(manifest, { primary: false });
      if (state === 'off') return `<button type="button" class="plugin-button ghost" data-plugin-toggle="${e(manifest.id)}" ${changing.has(manifest.id) ? 'disabled' : ''}>启用</button>`;
      return manifest.nav ? `<button type="button" class="plugin-button soft" data-plugin-open="${e(manifest.id)}">打开</button>` : '<span class="plugin-button done">已安装</span>';
    }

    function switchButton(manifest) {
      return `<button type="button" class="plugin-switch" role="switch" aria-checked="${stateOf(manifest) === 'on'}" aria-label="启用${e(manifest.name)}" data-plugin-toggle="${e(manifest.id)}" ${changing.has(manifest.id) ? 'disabled' : ''}></button>`;
    }

    function removeButton(manifest) {
      return `<button type="button" class="plugin-button ghost danger" data-plugin-remove="${e(manifest.id)}" ${changing.has(manifest.id) ? 'disabled' : ''}>卸载</button>`;
    }

    function permissionList(manifest) {
      return permissions(manifest).map(key => {
        const permission = PERMISSIONS[key];
        if (!permission) return '';
        return `<div class="plugin-permission">${icon(permission[0])}<span><b>${permission[1]}</b><small>${permission[2]}</small></span></div>`;
      }).join('');
    }

    function row(manifest) {
      const off = stateOf(manifest) === 'off';
      return `<article class="plugin-row" data-plugin-detail="${e(manifest.id)}" tabindex="0" role="button" aria-label="${e(manifest.name)}，查看详情">${tile(manifest)}
        <span class="plugin-row-copy"><b>${e(manifest.name)}${newTag(manifest)}</b><small>${off ? '<span class="plugin-row-off">已停用 · </span>' : ''}${e(manifest.brief)}</small></span>${rowAction(manifest)}</article>`;
    }

    // ---- 最近新上架轮播 ----
    function dateLabel(value) {
      const match = /^\d{4}-(\d{2})-(\d{2})/.exec(value || '');
      return match ? `${Number(match[1])} 月 ${Number(match[2])} 日` : '';
    }

    function carouselHtml() {
      if (!recent.length) return '';
      view.slide = Math.min(view.slide, recent.length - 1);
      const many = recent.length > 1;
      return `<section class="plugins-carousel" data-hue="${hueOf(recent[view.slide])}" aria-roledescription="轮播" aria-label="最近新上架" style="--plugin-slide-ms:${SLIDE_MS}ms">
        <div class="plugins-carousel-track" style="transform:translateX(-${view.slide * 100}%)">${recent.map((manifest, index) => {
          const current = index === view.slide;
          const needs = permissions(manifest).map(key => PERMISSIONS[key]?.[1]).filter(Boolean);
          return `<div class="plugins-slide${current ? ' is-current' : ''}" data-hue="${hueOf(manifest)}" role="group" aria-roledescription="幻灯片" aria-label="${index + 1} / ${recent.length}：${e(manifest.name)}"${current ? '' : ' aria-hidden="true" inert'}>
            <div class="plugins-slide-copy"><div class="plugins-slide-kicker">最近新上架<span>${dateLabel(manifest.updated)}</span></div>
              <h2>${e(manifest.pitch || manifest.name).replace(/\n/g, '<br>')}</h2><p>${e(manifest.brief)}</p>
              <div class="plugins-slide-actions">${stateOf(manifest) === 'none' || busy.has(manifest.id) ? installButton(manifest, { label: `安装${manifest.name}` }) : rowAction(manifest)}
                <button type="button" class="plugin-button ghost" data-plugin-detail="${e(manifest.id)}">看看效果</button>
                <span>${needs.length ? `会用到${needs.join('、')}` : '不需要额外权限'}</span></div></div>
            <div class="plugins-slide-badge" aria-hidden="true"><span class="plugins-slide-icon">${icon(manifest.icon)}</span><span class="plugins-slide-chip">${e(manifest.name)} · ${e(manifest.version)}</span></div></div>`;
        }).join('')}</div>
        ${many ? `<div class="plugins-carousel-nav"><div class="plugins-carousel-pips">${recent.map((manifest, index) => `<button type="button" class="${index < view.slide ? 'is-done' : index === view.slide ? 'is-running' : ''}" data-plugin-slide="${index}" aria-label="第 ${index + 1} 个：${e(manifest.name)}" aria-current="${index === view.slide}"></button>`).join('')}</div>
          <div class="plugins-carousel-names" aria-hidden="true">${recent.map((manifest, index) => `<button type="button" tabindex="-1" data-plugin-slide="${index}" aria-current="${index === view.slide}">${e(manifest.name)}</button>`).join('')}</div>
          <div class="plugins-carousel-arrows"><button type="button" data-plugin-slide-step="-1" aria-label="上一个">${icon('back')}</button><button type="button" data-plugin-slide-step="1" aria-label="下一个">${icon('next')}</button></div></div>` : ''}
      </section>`;
    }

    const slider = { timer: 0, left: SLIDE_MS, started: 0, paused: false };
    const carouselNode = () => $('.plugins-carousel');
    const carouselVisible = () => container.isConnected && container.offsetParent !== null && !document.hidden && !$('#pluginsMarket').hidden && !view.query;
    const holdCarousel = () => { const node = carouselNode(); return Boolean(view.detail || node?.matches(':hover') || node?.contains(document.activeElement)); };

    function scheduleSlide(ms = SLIDE_MS) {
      window.clearTimeout(slider.timer);
      slider.left = ms;
      slider.started = Date.now();
      slider.paused = false;
      if (recent.length < 2 || reducedMotion() || destroyed) return;
      if (holdCarousel()) { pauseCarousel(); return; }
      carouselNode()?.classList.remove('is-paused');
      slider.timer = window.setTimeout(() => {
        if (!carouselVisible()) { scheduleSlide(); return; }
        goSlide(view.slide + 1);
      }, ms);
    }
    function pauseCarousel() {
      carouselNode()?.classList.add('is-paused');
      if (slider.paused) return;
      slider.paused = true;
      window.clearTimeout(slider.timer);
      slider.left = Math.max(300, slider.left - (Date.now() - slider.started));
    }
    function resumeCarousel() {
      if (!slider.paused || holdCarousel()) return;
      scheduleSlide(slider.left);
    }
    function goSlide(index) {
      if (!recent.length) return;
      view.slide = (index + recent.length) % recent.length;
      const node = carouselNode();
      if (!node) return;
      const focused = node.contains(document.activeElement);
      node.outerHTML = carouselHtml();
      if (focused) carouselNode().querySelector('.plugins-carousel-pips [aria-current="true"]')?.focus();
      slider.paused = false;
      scheduleSlide();
    }

    // ---- 市场 / 已安装 ----
    function renderMarket() {
      if (view.query) {
        const shown = model.filter(manifests, { category: '全部', query: view.query });
        $('#pluginsMarket').innerHTML = shown.length ? `<div class="plugins-rows">${shown.map(row).join('')}</div>` : `<div class="plugins-empty">没有找到「${e(view.query)}」相关的插件</div>`;
        return;
      }
      const shelves = [];
      for (const manifest of manifests) {
        const name = manifest.group || manifest.category || '其他';
        let shelf = shelves.find(item => item.name === name);
        if (!shelf) shelves.push(shelf = { name, note: groups.find(group => group.name === name)?.note || '', items: [] });
        shelf.items.push(manifest);
      }
      const order = name => { const index = groups.findIndex(group => group.name === name); return index < 0 ? groups.length : index; };
      shelves.sort((a, b) => order(a.name) - order(b.name));
      $('#pluginsMarket').innerHTML = carouselHtml() + shelves.map(shelf => `<section class="plugins-shelf"><div class="plugins-shelf-head"><h2>${e(shelf.name)}</h2>${shelf.note ? `<span>${e(shelf.note)}</span>` : ''}</div>
        <div class="plugins-rows">${shelf.items.map(row).join('')}</div></section>`).join('');
    }

    function installedCard(manifest) {
      const off = stateOf(manifest) === 'off';
      return `<article class="plugin-market-card plugin-installed-card${off ? ' off' : ''}" data-plugin-id="${e(manifest.id)}" data-plugin-detail="${e(manifest.id)}" tabindex="0" role="button" aria-label="${e(manifest.name)}，查看详情">
        <div class="plugin-card-top">${tile(manifest)}<span><b>${e(manifest.name)}${newTag(manifest)}</b><small>${off ? '已停用，入口已收起，数据都还在' : `${e(kindOf(manifest))} · ${e(usageOf(manifest))}`}</small></span>
        <span class="plugin-card-actions">${manifest.nav && !off ? `<button type="button" class="plugin-button soft plugin-card-open" data-plugin-open="${e(manifest.id)}">打开</button>` : ''}${switchButton(manifest)}</span></div></article>`;
    }

    function installedSection(plugins, { kind, title, description }) {
      if (!plugins.length) return '';
      return `<section class="plugins-installed-section" data-plugin-kind="${kind}"><h2>${title}</h2><p class="plugins-section-description">${description}</p><div class="plugins-grid">${plugins.map(installedCard).join('')}</div></section>`;
    }

    function renderInstalled() {
      const mine = model.filter(installed(), { query: view.query });
      $('#pluginsInstalled').innerHTML = installedSection(mine.filter(manifest => manifest.nav), {
        kind: 'page', title: '独立页面', description: '启用后，入口统一出现在左侧「插件」分组。'
      }) + installedSection(mine.filter(manifest => !manifest.nav), {
        kind: 'enhancement', title: '增强功能', description: '在原来的位置使用，不额外占用侧栏。'
      }) || `<div class="plugins-empty">${view.query ? `已安装的插件里没有「${e(view.query)}」` : '还没有安装插件，去市场看看'}${!view.query ? '<button type="button" class="plugin-button" data-plugin-go-market>去找插件</button>' : ''}</div>`;
    }

    // ---- 详情抽屉 ----
    function renderDetail(manifest) {
      const state = stateOf(manifest);
      const shots = shotsOf(manifest);
      const actions = state === 'none' || busy.has(manifest.id) ? installButton(manifest)
        : `${manifest.nav && state === 'on' ? `<button type="button" class="plugin-button soft" data-plugin-open="${e(manifest.id)}">打开</button>` : ''}${switchButton(manifest)}`;
      const drawer = $('#pluginsDetail');
      const previous = { body: drawer.querySelector('.plugins-drawer-body')?.scrollTop || 0, gallery: drawer.querySelector('.plugin-gallery-track')?.scrollLeft || 0, id: drawer.dataset.pluginId };
      drawer.dataset.pluginId = manifest.id;
      drawer.innerHTML = `<div class="plugins-drawer-head">${tile(manifest, 'large')}<div class="plugins-drawer-title"><h2 id="pluginsDetailTitle">${e(manifest.name)}${newTag(manifest)}</h2><small>MemoKeep 官方 · ${e(manifest.category)} · ${kindOf(manifest)}</small></div>
          <div class="plugin-detail-actions">${actions}<button type="button" class="plugin-button ghost icon" data-plugin-close aria-label="关闭">${icon('close')}</button></div></div>
        <div class="plugins-drawer-body"><p class="plugin-detail-brief">${e(manifest.brief)}</p>
          ${shots.length ? `<div class="plugin-gallery" aria-roledescription="轮播" aria-label="${e(manifest.name)}效果图">
            <div class="plugin-gallery-track" tabindex="0" aria-label="效果图，可左右滑动">${shots.map((shot, index) => `<figure class="plugin-gallery-slide"><button type="button" class="plugin-gallery-shot" data-plugin-zoom="${index}" aria-label="放大查看${shot.caption ? `：${e(shot.caption)}` : ''}"><img src="${e(shot.src)}" alt="${e(shot.caption || `${manifest.name}效果图`)}" loading="lazy" draggable="false"></button>${shot.caption ? `<figcaption>${e(shot.caption)}</figcaption>` : ''}</figure>`).join('')}</div>
            ${shots.length > 1 ? `<button type="button" class="plugin-gallery-arrow prev" data-plugin-shot-step="-1" aria-label="上一张">${icon('back')}</button><button type="button" class="plugin-gallery-arrow next" data-plugin-shot-step="1" aria-label="下一张">${icon('next')}</button>
            <div class="plugin-gallery-foot"><div class="plugin-gallery-dots">${shots.map((_, index) => `<button type="button" data-plugin-shot="${index}" aria-label="第 ${index + 1} 张"></button>`).join('')}</div><span class="plugin-gallery-count"></span></div>` : ''}</div>` : ''}
          <div class="plugin-detail-facts"><div><b>${e(manifest.version)}</b><span>版本</span></div><div><b>${e(String(manifest.updated || '').slice(5).replace('-', '/'))}</b><span>更新</span></div><div><b>官方</b><span>作者</span></div><div><b>不联网</b><span>隐私</span></div></div>
          <h3>介绍</h3><p>${e(manifest.long)}</p>
          <h3>装了以后</h3><ul>${(manifest.adds || []).map(item => `<li>${e(item)}</li>`).join('')}</ul>
          <h3>会用到</h3>${permissions(manifest).length ? permissionList(manifest) : '<p>不需要额外权限，只用到应用里已有的数据。</p>'}
          ${state === 'none' ? '' : `<h3>不想用了</h3><p class="plugin-detail-remove">关掉开关，入口就收起来，数据留着；卸载时可以选要不要连数据一起删。${removeButton(manifest)}</p>`}
        </div>`;
      bindGallery();
      if (previous.id === manifest.id) {
        drawer.querySelector('.plugins-drawer-body').scrollTop = previous.body;
        const track = drawer.querySelector('.plugin-gallery-track');
        if (track) track.scrollLeft = previous.gallery;
      }
    }

    function bindGallery() {
      const drawer = $('#pluginsDetail');
      const body = drawer.querySelector('.plugins-drawer-body');
      body.addEventListener('scroll', () => drawer.querySelector('.plugins-drawer-head')?.classList.toggle('is-stuck', body.scrollTop > 4), { passive: true });
      const track = drawer.querySelector('.plugin-gallery-track');
      if (!track) return;
      const sync = () => {
        const slides = track.children;
        const step = slides[0].offsetWidth + 12;
        view.shot = Math.max(0, Math.min(slides.length - 1, Math.round(track.scrollLeft / step)));
        drawer.querySelectorAll('[data-plugin-shot]').forEach((dot, index) => dot.setAttribute('aria-current', String(index === view.shot)));
        const count = drawer.querySelector('.plugin-gallery-count');
        if (count) count.textContent = `${view.shot + 1} / ${slides.length}`;
        const prev = drawer.querySelector('.plugin-gallery-arrow.prev'), next = drawer.querySelector('.plugin-gallery-arrow.next');
        if (prev) prev.disabled = track.scrollLeft < 4;
        if (next) next.disabled = track.scrollLeft > track.scrollWidth - track.clientWidth - 4;
      };
      track.addEventListener('scroll', () => window.requestAnimationFrame(sync), { passive: true });
      track.addEventListener('pointerdown', event => {
        if (event.pointerType === 'mouse' && event.button === 0) drag = { track, x: event.clientX, left: track.scrollLeft, moved: false };
      });
      track.addEventListener('click', event => { if (track.dataset.dragged) { event.preventDefault(); event.stopPropagation(); } }, true);
      sync();
    }

    // 鼠标拖拽横向滑动效果图；触控板本身就能横向滑。
    let drag = null;
    const onPointerMove = event => {
      if (!drag) return;
      const dx = event.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) > 4) { drag.moved = true; drag.track.classList.add('is-dragging'); }
      if (drag.moved) drag.track.scrollLeft = drag.left - dx;
    };
    const onPointerUp = () => {
      if (!drag) return;
      const { track, moved } = drag;
      drag = null;
      if (!moved) return;
      track.classList.remove('is-dragging');
      track.dataset.dragged = '1';
      window.setTimeout(() => { delete track.dataset.dragged; });
      goShot(Math.round(track.scrollLeft / (track.children[0].offsetWidth + 12)));
    };

    function goShot(index) {
      const track = $('.plugin-gallery-track');
      if (!track) return;
      const target = track.children[Math.max(0, Math.min(track.children.length - 1, index))];
      track.scrollTo({ left: target.offsetLeft - track.firstElementChild.offsetLeft, behavior: reducedMotion() ? 'auto' : 'smooth' });
    }

    function renderLightbox() {
      const manifest = byId(view.detail);
      const shots = manifest ? shotsOf(manifest) : [];
      const box = $('.plugins-lightbox');
      if (view.zoom == null || !shots[view.zoom]) { view.zoom = null; box.hidden = true; box.replaceChildren(); return; }
      const shot = shots[view.zoom];
      box.innerHTML = `<img src="${e(shot.src)}" alt="${e(shot.caption || `${manifest.name}效果图`)}" draggable="false">
        <div class="plugins-lightbox-caption">${e(shot.caption || '')}${shots.length > 1 ? `　${view.zoom + 1} / ${shots.length}` : ''}</div>
        <button type="button" class="plugins-lightbox-button close" data-plugin-zoom-close aria-label="关闭大图">${icon('close')}</button>
        ${shots.length > 1 ? `<button type="button" class="plugins-lightbox-button prev" data-plugin-zoom-step="-1" aria-label="上一张" ${view.zoom === 0 ? 'disabled' : ''}>${icon('back')}</button>
        <button type="button" class="plugins-lightbox-button next" data-plugin-zoom-step="1" aria-label="下一张" ${view.zoom === shots.length - 1 ? 'disabled' : ''}>${icon('next')}</button>` : ''}`;
      box.hidden = false;
      box.querySelector('[data-plugin-zoom-close]').focus();
    }

    function stepZoom(delta) {
      const shots = shotsOf(byId(view.detail));
      view.zoom = Math.max(0, Math.min(shots.length - 1, view.zoom + delta));
      renderLightbox();
      goShot(view.zoom);
    }

    function closeZoom() {
      const index = view.zoom;
      view.zoom = null;
      renderLightbox();
      $(`[data-plugin-zoom="${index}"]`)?.focus({ preventScroll: true });
    }

    function syncDrawer() {
      const detail = byId(view.detail);
      const open = Boolean(detail);
      container.classList.toggle('has-plugin-detail', open);
      $('#pluginsDetail').classList.toggle('is-open', open);
      $('.plugins-scrim').classList.toggle('is-open', open);
      $('#pluginsDetail').toggleAttribute('inert', !open);
      for (const node of [$('.plugins-head'), $('.plugins-body')]) node.toggleAttribute('inert', open);
      if (detail) renderDetail(detail);
    }

    function render({ tab } = {}) {
      if (destroyed) return;
      if (tab === 'market' || tab === 'mine') {
        view.tab = tab;
        view.detail = null;
        view.zoom = null;
        view.query = '';
        $('#pluginsSearch').value = '';
      }
      $('#pluginsInstalledCount').textContent = installed().length;
      container.querySelectorAll('[data-plugin-tab]').forEach(button => {
        button.setAttribute('aria-selected', String(button.dataset.pluginTab === view.tab));
        button.tabIndex = button.dataset.pluginTab === view.tab ? 0 : -1;
      });
      $('#pluginsMarket').hidden = view.tab !== 'market';
      $('#pluginsInstalled').hidden = view.tab !== 'mine';
      renderMarket();
      renderInstalled();
      syncDrawer();
      renderLightbox();
      scheduleSlide();
    }

    function toast(message, manifest) {
      window.clearTimeout(toastTimer);
      const element = $('.plugins-action-toast');
      element.hidden = true;
      if (!manifest?.nav) { showToast?.(message); return; }
      element.querySelector('span').textContent = message;
      element.querySelector('button').onclick = () => { element.hidden = true; onOpen?.(manifest); };
      element.hidden = false;
      toastTimer = window.setTimeout(() => { element.hidden = true; }, 5000);
    }

    function finishDialog(result) {
      const resolve = dialogResolve;
      dialogResolve = null;
      if (dialog.open) dialog.close();
      resolve?.(result);
    }

    function confirm({ manifest, install }) {
      if (dialogResolve) finishDialog(null);
      const title = install ? `安装「${manifest.name}」` : `卸载「${manifest.name}」？`;
      const message = install ? '它会用到下面这些，装好后第一次使用时系统还会再问一次。' : '入口会消失。以后还可以从市场再装回来。';
      dialog.innerHTML = `<div class="app-confirm-card">
        <button type="button" class="app-confirm-close" data-plugin-dialog-cancel aria-label="关闭">${icon('close')}</button>
        <div class="app-confirm-icon ${install ? 'plugin-install-icon' : 'danger'}">${icon(install ? manifest.icon : 'trash')}</div>
        <div class="app-confirm-copy"><h2 id="pluginsConfirmTitle">${e(title)}</h2><p id="pluginsConfirmMessage">${message}</p></div>
        ${install ? `<div class="plugin-dialog-permissions">${permissionList(manifest)}</div>` : manifest.ownsData ? '<label class="plugin-wipe-label"><input id="pluginsDeleteData" type="checkbox">同时删除它的数据</label>' : ''}
        <div class="app-confirm-actions"><button type="button" class="plugin-button" data-plugin-dialog-cancel>取消</button><button type="button" id="pluginsConfirmSubmit" class="plugin-button ${install ? 'primary' : 'danger'}">${install ? '允许并安装' : '卸载'}</button></div>
      </div>`;
      dialog.querySelectorAll('[data-plugin-dialog-cancel]').forEach(button => { button.onclick = () => finishDialog(null); });
      return new Promise(resolve => {
        dialogResolve = resolve;
        dialog.querySelector('#pluginsConfirmSubmit').onclick = () => finishDialog({ deleteData: Boolean(dialog.querySelector('#pluginsDeleteData')?.checked) });
        dialog.showModal();
        dialog.querySelector('.app-confirm-actions [data-plugin-dialog-cancel]').focus();
      });
    }

    async function install(manifest) {
      if (busy.has(manifest.id) || changing.has(manifest.id) || stateOf(manifest) !== 'none') return;
      if (permissions(manifest).length && !await confirm({ manifest, install: true })) return;
      busy.add(manifest.id);
      changing.add(manifest.id);
      render();
      const started = Date.now();
      try {
        await onSetState(manifest.id, 'on', { deleteData: false });
        await new Promise(resolve => window.setTimeout(resolve, Math.max(0, 400 - (Date.now() - started))));
        toast(`「${manifest.name}」装好了${manifest.nav ? '，入口在左边侧栏' : ''}`, manifest);
      } catch (error) { showToast?.(error.message || '安装失败，请再试一次', true); }
      finally { busy.delete(manifest.id); changing.delete(manifest.id); render(); }
    }

    async function toggle(manifest) {
      if (changing.has(manifest.id)) return;
      const next = stateOf(manifest) === 'on' ? 'off' : 'on';
      changing.add(manifest.id);
      render();
      try {
        await onSetState(manifest.id, next, { deleteData: false });
        toast(next === 'on' ? `「${manifest.name}」已启用` : `「${manifest.name}」已停用，数据都还在`);
      } catch (error) { showToast?.(error.message || '保存失败，请再试一次', true); }
      finally { changing.delete(manifest.id); render(); }
    }

    async function remove(manifest) {
      if (changing.has(manifest.id)) return;
      const result = await confirm({ manifest, install: false });
      if (!result) return;
      changing.add(manifest.id);
      render();
      try {
        await onSetState(manifest.id, 'none', result);
        toast(`「${manifest.name}」已卸载${manifest.ownsData ? result.deleteData ? '，数据也删掉了' : '，数据还留着' : ''}`);
      } catch (error) { showToast?.(error.message || '卸载失败，请再试一次', true); }
      finally { changing.delete(manifest.id); render(); }
    }

    function openDetail(id) {
      if (!byId(id)) return;
      view.detail = id;
      view.shot = 0;
      view.zoom = null;
      $('#pluginsDetail').replaceChildren();
      render();
      pauseCarousel();
      $('#pluginsDetail [data-plugin-close]')?.focus({ preventScroll: true });
    }

    function closeDetail() {
      const id = view.detail;
      view.detail = null;
      view.zoom = null;
      render();
      container.querySelector(`.plugins-body [data-plugin-detail="${window.CSS.escape(id || '')}"][tabindex]`)?.focus({ preventScroll: true });
    }

    function onClick(event) {
      const target = event.target.closest('[data-plugin-install], [data-plugin-toggle], [data-plugin-remove], [data-plugin-open], [data-plugin-detail], [data-plugin-close], [data-plugin-tab], [data-plugin-go-market], [data-plugin-slide], [data-plugin-slide-step], [data-plugin-shot], [data-plugin-shot-step], [data-plugin-zoom], [data-plugin-zoom-step], [data-plugin-zoom-close]');
      if (!target) {
        if (event.target === $('.plugins-lightbox')) closeZoom();
        return;
      }
      if (!container.contains(target) || target.disabled) return;
      const data = target.dataset;
      if (data.pluginInstall) { void install(byId(data.pluginInstall)); return; }
      if (data.pluginToggle) { void toggle(byId(data.pluginToggle)); return; }
      if (data.pluginRemove) { void remove(byId(data.pluginRemove)); return; }
      if (data.pluginOpen) { onOpen?.(byId(data.pluginOpen)); return; }
      if (data.pluginDetail) { openDetail(data.pluginDetail); return; }
      if ('pluginClose' in data) { closeDetail(); return; }
      if (data.pluginSlide) { goSlide(Number(data.pluginSlide)); return; }
      if (data.pluginSlideStep) { goSlide(view.slide + Number(data.pluginSlideStep)); return; }
      if (data.pluginShot) { goShot(Number(data.pluginShot)); return; }
      if (data.pluginShotStep) { goShot(view.shot + Number(data.pluginShotStep)); return; }
      if (data.pluginZoom) { view.zoom = Number(data.pluginZoom); renderLightbox(); return; }
      if (data.pluginZoomStep) { stepZoom(Number(data.pluginZoomStep)); return; }
      if ('pluginZoomClose' in data) { closeZoom(); return; }
      if (data.pluginTab) view.tab = data.pluginTab;
      if ('pluginGoMarket' in data) view.tab = 'market';
      render();
      $('.plugins-body').scrollTop = 0;
    }

    function onKeydown(event) {
      if (event.key === 'Escape' && (view.zoom != null || view.detail)) {
        event.preventDefault();
        event.stopPropagation();
        if (view.zoom != null) closeZoom(); else closeDetail();
        return;
      }
      if (view.zoom != null && ['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); stepZoom(event.key === 'ArrowRight' ? 1 : -1); return; }
      if (event.target.closest('.plugin-gallery-track') && ['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); goShot(view.shot + (event.key === 'ArrowRight' ? 1 : -1)); return; }
      if (event.target.closest('.plugins-carousel') && ['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); goSlide(view.slide + (event.key === 'ArrowRight' ? 1 : -1)); return; }
      const card = event.target.closest('[data-plugin-detail][tabindex]');
      if (card === event.target && ['Enter', ' '].includes(event.key)) { event.preventDefault(); openDetail(card.dataset.pluginDetail); return; }
      const tab = event.target.closest('[data-plugin-tab]');
      if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const tabs = [...container.querySelectorAll('[data-plugin-tab]')];
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (tabs.indexOf(tab) + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
      tabs[index].click();
      tabs[index].focus();
    }

    function onInput(event) {
      if (event.target.id !== 'pluginsSearch') return;
      view.query = event.target.value.trim();
      render();
      $('.plugins-body').scrollTop = 0;
    }

    // 鼠标移上去或键盘焦点在轮播里时暂停自动切换。
    const inCarousel = node => Boolean(node?.closest?.('.plugins-carousel'));
    const onPointerOver = event => { if (inCarousel(event.target) && !inCarousel(event.relatedTarget)) pauseCarousel(); };
    const onPointerOut = event => { if (inCarousel(event.target) && !inCarousel(event.relatedTarget)) window.setTimeout(resumeCarousel); };
    const onFocusIn = event => { if (inCarousel(event.target)) pauseCarousel(); };
    const onFocusOut = event => { if (inCarousel(event.target) && !inCarousel(event.relatedTarget)) window.setTimeout(resumeCarousel); };

    dialog.oncancel = event => { event.preventDefault(); finishDialog(null); };
    let backdrop = false;
    const outside = event => { const rect = dialog.getBoundingClientRect(); return event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom); };
    dialog.onpointerdown = event => { backdrop = outside(event); };
    dialog.onclick = event => { if (backdrop && outside(event)) finishDialog(null); backdrop = false; };
    container.addEventListener('click', onClick);
    container.addEventListener('keydown', onKeydown);
    container.addEventListener('input', onInput);
    container.addEventListener('pointerover', onPointerOver);
    container.addEventListener('pointerout', onPointerOut);
    container.addEventListener('focusin', onFocusIn);
    container.addEventListener('focusout', onFocusOut);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    render();
    return { render, openDetail, destroy() {
      destroyed = true;
      window.clearTimeout(toastTimer);
      window.clearTimeout(slider.timer);
      finishDialog(null);
      dialog.remove();
      container.removeEventListener('click', onClick);
      container.removeEventListener('keydown', onKeydown);
      container.removeEventListener('input', onInput);
      container.removeEventListener('pointerover', onPointerOver);
      container.removeEventListener('pointerout', onPointerOut);
      container.removeEventListener('focusin', onFocusIn);
      container.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      container.replaceChildren();
      container.classList.remove('has-plugin-detail');
    } };
  }
  root.MemoKeepPluginsView = { create };
})(globalThis);
