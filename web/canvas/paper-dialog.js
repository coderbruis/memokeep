// 「新建画布 / 更换纸张」对话框（方案 2：顶部模板画廊 + 扩展方向选择 + 紧凑纸张微调）。
// 颜色「＋」打开更多颜色：常用色板、取色器或 #RRGGBB，可加入「我的色盘」（本机保存，右键或长按删除）。
// 「设为以后新建的默认纸张」也只存在本机（同时记住默认扩展方向）。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});
  const doc = global.document;
  const DEFAULT_KEY = 'memokeep-canvas-default-paper';
  const DEFAULT_EXPAND_KEY = 'memokeep-canvas-default-expand';
  const DEFAULT_PEN_CASE_KEY = 'memokeep-canvas-default-pencase';
  const PALETTE_KEY = 'memokeep-canvas-palette';
  const QUICK_KEY = 'memokeep-canvas-quick-presets';

  const EXPAND_OPTIONS = [
    {
      id: 'both',
      label: '自由扩展',
      sub: '上下左右四向',
      icon: '<svg width="24" height="22" viewBox="0 0 26 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="7" width="10" height="10" rx="2"/><path d="M13 2v3m0 14v3M2 12h3m16 0h3M11.5 3.5L13 2l1.5 1.5M11.5 20.5L13 22l1.5-1.5M3.5 10.5L2 12l1.5 1.5M22.5 10.5L24 12l-1.5 1.5"/></svg>',
    },
    {
      id: 'vertical',
      label: '仅上下扩展',
      sub: '纵向连续翻页',
      icon: '<svg width="24" height="22" viewBox="0 0 26 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="7" width="12" height="10" rx="2"/><path d="M13 2v3m0 14v3M11 3.8L13 2l2 1.8M11 20.2L13 22l2-1.8"/></svg>',
    },
    {
      id: 'horizontal',
      label: '仅左右扩展',
      sub: '横向长卷白板',
      icon: '<svg width="24" height="22" viewBox="0 0 26 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="6" width="10" height="12" rx="2"/><path d="M2 12h3m16 0h3M3.8 10L2 12l1.8 2M22.2 10L24 12l-1.8 2"/></svg>',
    },
  ];

  const readJson = key => { try { return JSON.parse(global.localStorage?.getItem(key) || 'null'); } catch { return null; } };
  const writeJson = (key, value) => { try { global.localStorage?.setItem(key, JSON.stringify(value)); } catch {} };

  /** 本机记住的默认纸张；没有或无效时用 DEFAULT_PAPER。 */
  function defaultPaper() {
    try { return NS.normalizePaper(readJson(DEFAULT_KEY)); } catch { return { ...NS.DEFAULT_PAPER }; }
  }
  function defaultExpand() {
    const raw = readJson(DEFAULT_EXPAND_KEY);
    return NS.normalizeExpand ? NS.normalizeExpand(raw) : (['both', 'vertical', 'horizontal'].includes(raw) ? raw : 'both');
  }
  function penCasesList() {
    if (typeof NS.getPenCases === 'function') return NS.getPenCases();
    return [{ id: 'daily', icon: '📓', name: '日常笔记笔盒', sysDefault: true, pens: ['fountain', 'calligraphy', 'highlighter'] }];
  }
  function penCaseOf(id) {
    const list = penCasesList();
    return list.find(c => c.id === id) || list[0];
  }
  function defaultPenCase() {
    const saved = readJson(DEFAULT_PEN_CASE_KEY);
    return penCaseOf(saved).id;
  }
  function palette() {
    const saved = readJson(PALETTE_KEY) || {};
    const clean = list => (Array.isArray(list) ? list.filter(c => /^#[0-9A-F]{6}$/.test(c)).slice(0, 24) : []);
    return { background: clean(saved.background), guide: clean(saved.guide) };
  }
  const DRAFT_PRESET = { id: 'qk-draft', name: '极速草稿', paper: { kind: 'dots', background: '#FFFDF8', guide: '#D9D3C4', spacing: 26 }, expand: 'both', folder: '', penCaseId: 'daily', isDefault: true };
  const SEED_QUICK_PRESETS = [
    DRAFT_PRESET,
    { id: 'qk-cornell', name: '课堂康奈尔', paper: { kind: 'dots', template: 'cornell-morandi', accent: '#8FA8B5', background: '#FFFDF8', guide: '#D9D3C4', spacing: 28 }, expand: 'vertical', folder: '', penCaseId: 'course', isDefault: false },
    { id: 'qk-board', name: '架构白板', paper: { kind: 'grid', background: '#FFFFFF', guide: '#C9CDD3', spacing: 24 }, expand: 'horizontal', folder: '', penCaseId: 'wrong', isDefault: false },
  ];
  function normalizeQuickPreset(raw, idx = 0) {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.id || `qk_${Date.now()}_${idx}`).slice(0, 40);
    const name = String(raw.name || '').trim().slice(0, 32) || '快速画布';
    let cleanPaper;
    try { cleanPaper = NS.normalizePaper(raw.paper); } catch { cleanPaper = { ...NS.DEFAULT_PAPER }; }
    const expand = NS.normalizeExpand ? NS.normalizeExpand(raw.expand) : (['both', 'vertical', 'horizontal'].includes(raw.expand) ? raw.expand : 'both');
    const folder = String(raw.folder || '').trim().slice(0, 60);
    const penCaseId = String(raw.penCaseId || 'daily').trim().slice(0, 40) || 'daily';
    return { id, name, paper: cleanPaper, expand, folder, penCaseId, isDefault: raw.isDefault === true };
  }
  function quickCanvasPresets() {
    const saved = readJson(QUICK_KEY);
    const list = Array.isArray(saved) && saved.length
      ? saved.map((item, i) => normalizeQuickPreset(item, i)).filter(Boolean).slice(0, 16)
      : SEED_QUICK_PRESETS.map((item, i) => normalizeQuickPreset(item, i));
    if (list.length && !list.some(x => x.isDefault)) list[0].isDefault = true;
    return list;
  }
  function saveQuickCanvasPresets(list) {
    const clean = (Array.isArray(list) ? list : []).map((item, i) => normalizeQuickPreset(item, i)).filter(Boolean).slice(0, 16);
    if (clean.length && !clean.some(x => x.isDefault)) clean[0].isDefault = true;
    writeJson(QUICK_KEY, clean);
    return clean;
  }
  function defaultQuickCanvasPreset() {
    const list = quickCanvasPresets();
    return list.find(x => x.isDefault) || list[0];
  }
  function quickCanvasSummary(preset) {
    const p = preset || defaultQuickCanvasPreset();
    const templates = NS.PAPER_TEMPLATES || [];
    const tplId = p.paper?.template || p.paper?.kind || 'dots';
    const tplName = templates.find(t => t.id === tplId)?.name || NS.PAPER_KIND_LABELS?.[p.paper?.kind] || '点阵纸';
    const expLabel = EXPAND_OPTIONS.find(x => x.id === p.expand)?.label || '自由扩展';
    const cs = penCaseOf(p.penCaseId);
    return `${tplName} · ${expLabel} · ${cs.icon} ${cs.name}`;
  }

  const esc = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const cssTextOf = (paper, scale) => {
    const css = NS.paperCss(paper, scale);
    return `background-color:${css.backgroundColor};background-image:${css.backgroundImage};background-size:${css.backgroundSize};background-position:${css.backgroundPosition};`;
  };

  /**
   * 打开对话框。mode 为 'create'（新建：模板画廊 + 名称/目录 + 扩展方向 + 纸张微调）或 'edit'（更换纸张）。
   * 返回 Promise：确定时为 { title, paper, expand, organization, makeDefault }，取消为 null。
   */
  function openPaperDialog({ mode = 'create', initialTab = 'custom', title = '', placeholder = '', folder = '', folders = [], onCreateFolder, paper, expand } = {}) {
    const state = { ...(paper ? NS.paperOf({ paper }) : defaultPaper()) };
    let expandMode = expand ? (NS.normalizeExpand ? NS.normalizeExpand(expand) : expand) : defaultExpand();
    let expandTouched = !!expand;
    let selectedCategory = 'all';
    let selectedFolder = String(folder || '').trim();
    let selectedPenCase = defaultPenCase();
    const folderList = [...new Set([...(Array.isArray(folders) ? folders : []), ...(selectedFolder ? [selectedFolder] : [])].filter(Boolean))];
    let addingFolder = false;
    let spacingTouched = false;
    const mine = palette();
    const creating = mode === 'create';
    let activeTab = creating && initialTab === 'quick' ? 'quick' : 'custom';
    let presets = creating ? quickCanvasPresets() : [];
    let editingPresetId = null; // null | 'NEW' | preset.id
    const recommendedSpacing = kind => NS.PAPER_RECOMMENDED_SPACING?.[kind] || (kind === 'lines' ? 32 : 28);
    const templates = NS.PAPER_TEMPLATES || NS.PAPER_KINDS.map(k => ({ id: k, name: NS.PAPER_KIND_LABELS[k], kind: k, cat: ['basic'], expand: 'both', usesAccent: false }));
    const categories = NS.PAPER_CATEGORIES || [{ id: 'all', name: '全部' }];
    const accents = NS.PAPER_ACCENTS || [];
    const activeTplId = () => state.template || state.kind;
    const activeTpl = () => templates.find(t => t.id === activeTplId()) || templates[0];
    const overlay = doc.createElement('div');
    overlay.className = 'mk-paper-overlay';
    overlay.innerHTML = `
      <div class="mk-paper-dialog" role="dialog" aria-modal="true" aria-labelledby="mkPaperTitle">
        <form class="mk-paper-form">
          <div class="mk-paper-bar">
            <button type="button" class="mk-paper-cancel">取消</button>
            ${creating ? `
              <div class="mk-paper-mode-seg" role="tablist" aria-label="新建方式">
                <button type="button" role="tab" data-mode-tab="quick">⚡ 快速画布</button>
                <button type="button" role="tab" data-mode-tab="custom">自定义模板</button>
              </div>
              <h2 id="mkPaperTitle" class="sr-only" hidden>新建画布</h2>
            ` : `<h2 id="mkPaperTitle">更换纸张</h2>`}
            <div class="mk-paper-bar-r">
              ${creating ? `<button type="button" class="mk-paper-save-qk" data-save-quick hidden>☆ 存为快速画布</button>` : ''}
              <button type="submit" class="mk-paper-ok">${creating ? '创建' : '应用'}</button>
            </div>
          </div>
          ${creating ? `
            <div class="mk-qk-edit-banner" hidden>
              <span data-qk-edit-label></span>
              <button type="button" data-qk-edit-cancel>取消编辑</button>
            </div>
            <div class="mk-qk-page" hidden>
              <div class="mk-qk-tip">
                <span>⚡ 点「立即创建」按该套参数直接开写；点「★」设为底部「＋ → 快速画布」默认直达模板。</span>
                <button type="button" class="mk-paper-save-qk" data-qk-new>＋ 新建快速画布</button>
              </div>
              <div class="mk-qk-grid"></div>
            </div>
          ` : ''}
          <div class="mk-paper-body mk-paper-split">
            <div class="mk-paper-left">
              <div class="mk-paper-stage">
                <div class="mk-paper-big-sheet" aria-hidden="true"></div>
                <div class="mk-paper-stage-meta">
                  <strong class="mk-paper-stage-name"></strong>
                  <small class="mk-paper-stage-sub"></small>
                </div>
              </div>
              ${creating ? `
                <div class="mk-paper-left-fields">
                  <label class="mk-paper-field"><span data-name-lbl>画布名称</span><input class="mk-paper-name" maxlength="80" value="${esc(title)}" placeholder="${esc(placeholder)}"></label>
                  <div class="mk-paper-field">
                    <span>所属目录</span>
                    <div class="mk-paper-folders" role="radiogroup" aria-label="所属目录"></div>
                    <div class="mk-paper-folder-add" hidden>
                      <input type="text" class="mk-paper-name mk-folder-inline-inp" maxlength="40" placeholder="输入新目录名称">
                      <button type="button" class="mk-folder-inline-ok" data-folder-confirm>添加</button>
                    </div>
                  </div>
                  <div class="mk-paper-field">
                    <span data-pencase-lbl>选择笔盒</span>
                    <div class="mk-paper-pencases" role="radiogroup" aria-label="选择笔盒"></div>
                  </div>
                </div>
              ` : ''}
            </div>
            <div class="mk-paper-right">
              ${creating ? `
                <div class="mk-paper-cats" role="tablist" aria-label="纸张模板分类"></div>
                <div class="mk-paper-gallery" role="radiogroup" aria-label="纸张模板"></div>
                <div class="mk-paper-field">
                  <span>画布扩展方向</span>
                  <div class="mk-paper-expand" role="radiogroup" aria-label="画布扩展方向"></div>
                </div>
              ` : `<p class="mk-paper-lock-note">已创建画布不支持修改纸张类型，可调整配色与线条间距。</p>`}
              <div class="mk-paper-tune">
                <div class="mk-paper-tune-row"><span class="k">背景颜色</span><div class="mk-paper-colors" data-key="background"></div></div>
                <div class="mk-paper-tune-row" data-accent><span class="k">主题边框色</span><div class="mk-paper-accents"></div></div>
                <div class="mk-paper-tune-row" data-guide><span class="k">辅助线色</span><div class="mk-paper-colors" data-key="guide"></div></div>
                <div class="mk-paper-tune-row" data-guide><span class="k">线条间距</span><div class="mk-paper-slider"><input type="range" min="16" max="56" step="2" aria-label="辅助线间距"><b></b></div></div>
              </div>
              <label class="mk-paper-check"><input type="checkbox" class="mk-paper-default"${creating ? ' checked' : ''}> ${creating ? '设为以后新建的默认纸张与扩展方向' : '设为以后新建的默认纸张'}</label>
            </div>
          </div>
        </form>
        <div class="mk-paper-picker" hidden>
          <div class="mk-paper-picker-head"><strong></strong><button type="button" data-close aria-label="关闭">✕</button></div>
          <div class="mk-paper-swatches"></div>
          <p>自定义</p>
          <div class="mk-paper-custom"><input type="color"><input type="text" maxlength="7" spellcheck="false" aria-label="颜色值"><button type="button" data-add>加入色盘</button></div>
          <p>我的色盘 <small>右键或长按删除</small></p>
          <div class="mk-paper-mine"></div>
        </div>
      </div>`;
    const $ = sel => overlay.querySelector(sel);
    const picker = $('.mk-paper-picker');
    let pickerKey = null;

    function swatches(key) {
      const base = key === 'background' ? NS.PAPER_BACKGROUNDS : NS.PAPER_GUIDES;
      const list = [...base, ...mine[key].filter(c => !base.includes(c))];
      if (!list.includes(state[key])) list.push(state[key]);
      return list.map(c => `<button type="button" class="mk-paper-dot${state[key] === c ? ' on' : ''}" data-color="${c}" style="background:${c}" title="${c}" aria-label="${c}" aria-pressed="${state[key] === c}"></button>`).join('')
        + `<button type="button" class="mk-paper-dot more" data-more="${key}" title="更多颜色" aria-label="更多颜色">＋</button>`;
    }
    function renderQuickGrid() {
      const grid = $('.mk-qk-grid');
      if (!grid) return;
      grid.innerHTML = presets.map((p, idx) => {
        const tplId = p.paper.template || p.paper.kind;
        const tplName = templates.find(t => t.id === tplId)?.name || NS.PAPER_KIND_LABELS[p.paper.kind] || '纸张';
        const expLabel = EXPAND_OPTIONS.find(x => x.id === p.expand)?.label || '自由扩展';
        const svg = NS.renderPaperSvg ? NS.renderPaperSvg(p.paper, `qk_${idx}_`) : '';
        const bgStyle = svg ? '' : cssTextOf(p.paper, 0.45);
        const cs = penCaseOf(p.penCaseId);
        return `<div class="mk-qk-card${p.isDefault ? ' is-def' : ''}">
          <div class="mk-qk-card-top">
            <span class="mk-qk-thumb" style="${bgStyle}">${svg}</span>
            <div class="mk-qk-info">
              <div class="mk-qk-title"><b>${esc(p.name)}</b>${p.isDefault ? '<em class="mk-qk-def-tag">默认直达</em>' : ''}</div>
              <div class="mk-qk-tags"><span>${esc(tplName)}</span><span>${esc(expLabel)}</span><span>${esc(cs.icon)} ${esc(cs.name)}</span>${p.folder ? `<span>📁 ${esc(p.folder)}</span>` : ''}</div>
            </div>
            ${presets.length > 1 ? `<button type="button" class="mk-qk-del" data-qk-del="${esc(p.id)}" title="删除" aria-label="删除 ${esc(p.name)}">×</button>` : ''}
          </div>
          <div class="mk-qk-acts">
            <button type="button" class="mk-qk-go" data-qk-go="${esc(p.id)}">立即创建</button>
            <button type="button" class="mk-qk-ic${p.isDefault ? ' on' : ''}" data-qk-def="${esc(p.id)}" title="设为快速画布默认直达">★</button>
            <button type="button" class="mk-qk-ic" data-qk-edit="${esc(p.id)}">编辑</button>
          </div>
        </div>`;
      }).join('') + `<button type="button" class="mk-qk-add" data-qk-new><b>＋ 新建快速画布</b><small>自定义纸张、扩展方向与目录</small></button>`;
    }
    function applyPresetToDraft(p) {
      Object.assign(state, NS.normalizePaper(p.paper));
      if (!p.paper.template) delete state.template;
      if (!p.paper.accent) delete state.accent;
      expandMode = p.expand || 'both';
      expandTouched = true;
      spacingTouched = true;
      selectedFolder = p.folder || '';
      selectedPenCase = penCaseOf(p.penCaseId).id;
      if (selectedFolder && !folderList.includes(selectedFolder)) folderList.push(selectedFolder);
      const nameInp = $('.mk-paper-name');
      if (nameInp) nameInp.value = p.name || '';
    }
    function render() {
      if (creating) {
        overlay.querySelectorAll('[data-mode-tab]').forEach(btn => {
          const on = btn.dataset.modeTab === activeTab;
          btn.classList.toggle('on', on);
          btn.setAttribute('aria-selected', String(on));
        });
        const qkPage = $('.mk-qk-page');
        const splitBody = $('.mk-paper-body.mk-paper-split');
        if (qkPage) qkPage.hidden = activeTab !== 'quick';
        if (splitBody) splitBody.hidden = activeTab !== 'custom';
        const saveQkBtn = $('[data-save-quick]');
        if (saveQkBtn) saveQkBtn.hidden = activeTab !== 'custom' || !!editingPresetId;
        const okBtn = $('.mk-paper-ok');
        if (okBtn) {
          okBtn.hidden = activeTab === 'quick';
          okBtn.textContent = editingPresetId ? '保存模板' : '创建';
        }
        const banner = $('.mk-qk-edit-banner');
        if (banner) {
          banner.hidden = !editingPresetId;
          const lbl = $('[data-qk-edit-label]');
          if (lbl && editingPresetId) {
            const cur = presets.find(x => x.id === editingPresetId);
            lbl.textContent = editingPresetId === 'NEW' ? '✨ 正在创建新的快速画布模板，配置好后点「保存模板」' : `✏️ 正在编辑快速画布「${cur?.name || ''}」`;
          }
        }
        const nameLbl = $('[data-name-lbl]');
        if (nameLbl) nameLbl.textContent = editingPresetId ? '快速画布名称' : '画布名称';
        const pcLbl = $('[data-pencase-lbl]');
        if (pcLbl) pcLbl.textContent = editingPresetId ? '绑定笔盒（快速创建时自动加载）' : '选择笔盒';
        if (activeTab === 'quick') { renderQuickGrid(); return; }
      }
      const showV = !creating || expandMode === 'both' || expandMode === 'vertical';
      const showH = !creating || expandMode === 'both' || expandMode === 'horizontal';
      const curId = activeTplId();
      const curTpl = activeTpl();
      const bigSheet = $('.mk-paper-big-sheet');
      if (bigSheet) {
        const bigSvg = NS.renderPaperSvg ? NS.renderPaperSvg(state, 'big_') : '';
        const bigDots = creating
          ? `<i class="mk-tpl-dot mk-tpl-dot-n${showV ? ' show' : ''}"></i><i class="mk-tpl-dot mk-tpl-dot-s${showV ? ' show' : ''}"></i><i class="mk-tpl-dot mk-tpl-dot-w${showH ? ' show' : ''}"></i><i class="mk-tpl-dot mk-tpl-dot-e${showH ? ' show' : ''}"></i>`
          : '';
        bigSheet.innerHTML = bigSvg + bigDots;
        if (!bigSvg) bigSheet.setAttribute('style', cssTextOf(state, 0.85));
        else bigSheet.removeAttribute('style');
        const expandMeta = EXPAND_OPTIONS.find(m => m.id === expandMode);
        $('.mk-paper-stage-name').textContent = curTpl?.name || NS.PAPER_KIND_LABELS[state.kind] || '纸张';
        $('.mk-paper-stage-sub').textContent = creating && expandMeta
          ? `${curTpl?.sub ? curTpl.sub + ' · ' : ''}${expandMeta.label}（${expandMeta.sub}）`
          : (curTpl?.sub || `${state.spacing} pt`);
      }
      const catsEl = $('.mk-paper-cats');
      if (catsEl) {
        catsEl.innerHTML = categories.map(c =>
          `<button type="button" role="tab" data-cat="${c.id}" class="mk-paper-cat${selectedCategory === c.id ? ' on' : ''}" aria-selected="${selectedCategory === c.id}">${c.name}</button>`
        ).join('');
      }
      const galleryEl = $('.mk-paper-gallery');
      if (galleryEl) {
        const list = selectedCategory === 'all' ? templates : templates.filter(t => t.cat?.includes(selectedCategory));
        galleryEl.innerHTML = list.map((t, idx) => {
          const isOn = curId === t.id;
          const previewPaper = { ...state, kind: t.kind, template: NS.PAPER_KINDS.includes(t.id) ? undefined : t.id };
          const svg = NS.renderPaperSvg ? NS.renderPaperSvg(previewPaper, `dl_${idx}_`) : '';
          const previewStyle = svg ? '' : cssTextOf(previewPaper, 0.56);
          const dots = creating
            ? `<i class="mk-tpl-dot mk-tpl-dot-n${showV ? ' show' : ''}"></i><i class="mk-tpl-dot mk-tpl-dot-s${showV ? ' show' : ''}"></i><i class="mk-tpl-dot mk-tpl-dot-w${showH ? ' show' : ''}"></i><i class="mk-tpl-dot mk-tpl-dot-e${showH ? ' show' : ''}"></i>`
            : '';
          const badge = t.badge ? `<em class="mk-tpl-badge">${esc(t.badge)}</em>` : '';
          return `<button type="button" role="radio" data-tpl="${t.id}" class="mk-paper-tpl${isOn ? ' on' : ''}" aria-checked="${isOn}">
            <span class="mk-paper-tpl-sheet" style="${previewStyle}">${svg}${badge}${dots}</span>
            <span class="mk-paper-tpl-name">${esc(t.name)}</span>
            ${t.sub ? `<span class="mk-paper-tpl-sub">${esc(t.sub)}</span>` : ''}
          </button>`;
        }).join('');
      }
      const foldersEl = $('.mk-paper-folders');
      if (foldersEl) {
        foldersEl.innerHTML =
          `<button type="button" role="radio" data-folder="" class="mk-folder-pill${selectedFolder === '' ? ' on' : ''}" aria-checked="${selectedFolder === ''}">无目录</button>`
          + folderList.map(f => `<button type="button" role="radio" data-folder="${esc(f)}" class="mk-folder-pill${selectedFolder === f ? ' on' : ''}" aria-checked="${selectedFolder === f}">${esc(f)}</button>`).join('')
          + `<button type="button" class="mk-folder-pill new" data-folder-new>＋ 新建目录</button>`;
        const addRow = $('.mk-paper-folder-add');
        if (addRow) addRow.hidden = !addingFolder;
      }
      const penCasesEl = $('.mk-paper-pencases');
      if (penCasesEl) {
        const list = penCasesList();
        if (!list.some(c => c.id === selectedPenCase)) selectedPenCase = list[0].id;
        penCasesEl.innerHTML = list.map(cs => {
          const on = selectedPenCase === cs.id;
          return `<button type="button" role="radio" data-pencase="${esc(cs.id)}" class="mk-pencase-pill${on ? ' on' : ''}" aria-checked="${on}">
            <span>${esc(cs.icon)} ${esc(cs.name)}</span>
            ${cs.sysDefault ? '<small>默认</small>' : `<small>${cs.pens.length}支</small>`}
          </button>`;
        }).join('');
      }
      const expandEl = $('.mk-paper-expand');
      if (expandEl) {
        expandEl.innerHTML = EXPAND_OPTIONS.map(m =>
          `<button type="button" role="radio" data-expand="${m.id}" class="mk-expand-btn${expandMode === m.id ? ' on' : ''}" aria-checked="${expandMode === m.id}"><span class="mk-expand-ico">${m.icon}</span><b>${m.label}</b><small>${m.sub}</small></button>`
        ).join('');
      }
      overlay.querySelectorAll('.mk-paper-colors').forEach(box => { box.innerHTML = swatches(box.dataset.key); });
      const accentRow = $('[data-accent]');
      if (accentRow) {
        accentRow.hidden = !curTpl?.usesAccent;
        const curAccent = state.accent || accents[0]?.hex;
        const accBox = $('.mk-paper-accents');
        if (accBox) {
          accBox.innerHTML = accents.map(a =>
            `<button type="button" class="mk-paper-dot${curAccent === a.hex ? ' on' : ''}" data-accent-hex="${a.hex}" style="background:${a.hex}" title="${esc(a.name)}" aria-label="${esc(a.name)}" aria-pressed="${curAccent === a.hex}"></button>`
          ).join('');
        }
      }
      overlay.querySelectorAll('[data-guide]').forEach(el => { el.hidden = state.kind === 'blank' && !state.template; });
      const range = $('.mk-paper-slider input');
      range.min = String(Math.min(16, state.spacing));
      range.max = String(Math.max(56, state.spacing));
      range.value = String(state.spacing);
      $('.mk-paper-slider b').textContent = `${state.spacing} pt`;
      if (!picker.hidden) renderPicker();
    }
    function renderPicker() {
      const key = pickerKey, more = key === 'background' ? NS.PAPER_MORE_BACKGROUNDS : NS.PAPER_MORE_GUIDES;
      picker.querySelector('strong').textContent = key === 'background' ? '背景颜色' : '辅助线颜色';
      picker.querySelector('.mk-paper-swatches').innerHTML = more.map(c => `<button type="button" data-pick="${c}" class="${state[key] === c ? 'on' : ''}" style="background:${c}" title="${c}" aria-label="${c}"></button>`).join('');
      picker.querySelector('.mk-paper-mine').innerHTML = mine[key].length
        ? mine[key].map(c => `<button type="button" data-pick="${c}" data-mine="${c}" class="${state[key] === c ? 'on' : ''}" style="background:${c}" title="${c}（右键删除）" aria-label="${c}"></button>`).join('')
        : '<small>还没有自定义颜色</small>';
    }
    function openPicker(key, anchor) {
      pickerKey = key;
      const color = state[key];
      picker.querySelector('input[type=color]').value = color.toLowerCase();
      picker.querySelector('input[type=text]').value = color;
      picker.hidden = false;
      renderPicker();
      const box = $('.mk-paper-dialog').getBoundingClientRect(), a = anchor.getBoundingClientRect();
      picker.style.left = `${Math.max(12, Math.min(a.left - box.left - 12, box.width - picker.offsetWidth - 12))}px`;
      picker.style.top = `${Math.max(12, Math.min(a.bottom - box.top + 8, box.height - picker.offsetHeight - 12))}px`;
    }
    function removeMine(color) {
      mine[pickerKey] = mine[pickerKey].filter(c => c !== color);
      writeJson(PALETTE_KEY, mine);
      render();
    }

    return new Promise(resolve => {
      let pressTimer = 0;
      const syncViewport = () => {
        const vv = global.visualViewport;
        if (!vv) return;
        const keyboardOpen = global.innerHeight - vv.height > 120;
        overlay.style.height = `${vv.height}px`;
        overlay.style.top = `${vv.offsetTop}px`;
        overlay.classList.toggle('mk-kbd-open', keyboardOpen);
      };
      const finish = value => {
        doc.removeEventListener('keydown', onKey, true);
        global.visualViewport?.removeEventListener('resize', syncViewport);
        global.visualViewport?.removeEventListener('scroll', syncViewport);
        overlay.remove();
        resolve(value);
      };
      const onKey = event => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        if (!picker.hidden) picker.hidden = true; else finish(null);
      };
      overlay.addEventListener('click', event => {
        const t = event.target;
        if (t === overlay) return finish(null);
        const button = t.closest('button');
        if (!t.closest('.mk-paper-picker') && !t.closest('[data-more]')) picker.hidden = true;
        if (!button) return;
        if (button.classList.contains('mk-paper-cancel')) return finish(null);
        if (button.dataset.modeTab) {
          if (!creating) return;
          editingPresetId = null;
          activeTab = button.dataset.modeTab;
          render();
          return;
        }
        if (button.hasAttribute('data-qk-edit-cancel')) {
          editingPresetId = null;
          activeTab = 'quick';
          render();
          return;
        }
        if (button.hasAttribute('data-qk-new')) {
          editingPresetId = 'NEW';
          activeTab = 'custom';
          const nameInp = $('.mk-paper-name');
          if (nameInp) nameInp.value = `快速模板 ${presets.length + 1}`;
          render();
          return;
        }
        if (button.dataset.qkEdit) {
          const target = presets.find(x => x.id === button.dataset.qkEdit);
          if (!target) return;
          editingPresetId = target.id;
          activeTab = 'custom';
          applyPresetToDraft(target);
          render();
          return;
        }
        if (button.dataset.qkDef) {
          presets.forEach(x => { x.isDefault = x.id === button.dataset.qkDef; });
          presets = saveQuickCanvasPresets(presets);
          render();
          return;
        }
        if (button.dataset.qkDel) {
          if (presets.length <= 1) return;
          presets = saveQuickCanvasPresets(presets.filter(x => x.id !== button.dataset.qkDel));
          render();
          return;
        }
        if (button.dataset.qkGo) {
          const p = presets.find(x => x.id === button.dataset.qkGo);
          if (!p) return;
          const useFolder = String(folder || '').trim() || p.folder || '';
          let organization;
          if (useFolder) { try { organization = NS.normalizeOrganization({ folder: useFolder }); } catch {} }
          return finish({
            organization,
            title: placeholder || p.name,
            paper: NS.normalizePaper(p.paper),
            expand: p.expand || 'both',
            penCaseId: penCaseOf(p.penCaseId).id,
            makeDefault: false,
          });
        }
        if (button.hasAttribute('data-save-quick')) {
          const clean = NS.normalizePaper(state);
          const rawName = ($('.mk-paper-name')?.value || '').trim();
          const tplName = activeTpl()?.name || NS.PAPER_KIND_LABELS[clean.kind] || '快速画布';
          const newEntry = {
            id: `qk_${Date.now()}`,
            name: rawName || tplName,
            paper: clean,
            expand: expandMode,
            folder: selectedFolder,
            penCaseId: selectedPenCase,
            isDefault: false,
          };
          presets = saveQuickCanvasPresets([newEntry, ...presets]);
          editingPresetId = null;
          activeTab = 'quick';
          render();
          return;
        }
        if (button.dataset.cat) { if (!creating) return; selectedCategory = button.dataset.cat; }
        else if (button.dataset.tpl) {
          if (!creating) return;
          const tpl = templates.find(item => item.id === button.dataset.tpl);
          if (!tpl) return;
          state.kind = tpl.kind;
          if (NS.PAPER_KINDS.includes(tpl.id)) delete state.template;
          else state.template = tpl.id;
          if (tpl.usesAccent && !state.accent && accents[0]) state.accent = accents[0].hex;
          if (!spacingTouched && state.kind !== 'blank') state.spacing = recommendedSpacing(state.kind);
          if (creating && !expandTouched && tpl.expand) expandMode = tpl.expand;
        }
        else if (button.dataset.accentHex) { state.accent = button.dataset.accentHex; }
        else if (button.dataset.pencase) { selectedPenCase = button.dataset.pencase; }
        else if (button.dataset.folder !== undefined) { selectedFolder = button.dataset.folder; addingFolder = false; }
        else if (button.hasAttribute('data-folder-new')) {
          addingFolder = !addingFolder;
          render();
          if (addingFolder) $('.mk-folder-inline-inp')?.focus();
          return;
        }
        else if (button.hasAttribute('data-folder-confirm')) {
          const inp = $('.mk-folder-inline-inp');
          let clean;
          try {
            clean = NS.normalizeOrganization({ folder: inp.value }).folder;
            if (!clean) throw new Error('请输入目录名称');
            onCreateFolder?.(clean);
          } catch (error) {
            inp.setCustomValidity(error.message);
            inp.reportValidity();
            inp.setCustomValidity('');
            return;
          }
          if (!folderList.includes(clean)) folderList.push(clean);
          selectedFolder = clean;
          addingFolder = false;
          if (inp) inp.value = '';
        }
        else if (button.dataset.expand) { expandMode = button.dataset.expand; expandTouched = true; }
        else if (button.dataset.color) state[button.closest('[data-key]').dataset.key] = button.dataset.color;
        else if (button.dataset.more) return openPicker(button.dataset.more, button);
        else if (button.dataset.pick) state[pickerKey] = button.dataset.pick;
        else if (button.hasAttribute('data-close')) { picker.hidden = true; return; }
        else if (button.hasAttribute('data-add')) {
          const color = picker.querySelector('input[type=text]').value.trim().toUpperCase();
          if (!/^#[0-9A-F]{6}$/.test(color)) { picker.querySelector('input[type=text]').focus(); return; }
          if (!mine[pickerKey].includes(color)) mine[pickerKey] = [...mine[pickerKey], color].slice(-24);
          writeJson(PALETTE_KEY, mine);
          state[pickerKey] = color;
        } else return;
        render();
      });
      overlay.addEventListener('contextmenu', event => {
        const own = event.target.closest('[data-mine]');
        if (!own) return;
        event.preventDefault();
        removeMine(own.dataset.mine);
      });
      // 触屏长按删除自定义颜色。
      overlay.addEventListener('pointerdown', event => {
        const own = event.target.closest('[data-mine]');
        if (!own || event.pointerType === 'mouse') return;
        pressTimer = setTimeout(() => removeMine(own.dataset.mine), 600);
      });
      overlay.addEventListener('pointerup', () => clearTimeout(pressTimer));
      overlay.addEventListener('pointercancel', () => clearTimeout(pressTimer));
      overlay.addEventListener('input', event => {
        const t = event.target;
        if (t.type === 'range') { spacingTouched = true; state.spacing = Number(t.value); render(); }
        else if (t.type === 'color') { const c = t.value.toUpperCase(); picker.querySelector('input[type=text]').value = c; state[pickerKey] = c; render(); }
        else if (t.type === 'text' && t.closest('.mk-paper-custom') && /^#[0-9a-fA-F]{6}$/.test(t.value)) {
          state[pickerKey] = t.value.toUpperCase(); picker.querySelector('input[type=color]').value = t.value.toLowerCase(); render();
        }
      });
      $('.mk-paper-form').addEventListener('submit', event => {
        event.preventDefault();
        const clean = NS.normalizePaper(state);
        if (creating && editingPresetId) {
          const rawName = ($('.mk-paper-name')?.value || '').trim() || activeTpl()?.name || '快速画布';
          if (editingPresetId === 'NEW') {
            presets = saveQuickCanvasPresets([{
              id: `qk_${Date.now()}`,
              name: rawName,
              paper: clean,
              expand: expandMode,
              folder: selectedFolder,
              penCaseId: selectedPenCase,
              isDefault: false,
            }, ...presets]);
          } else {
            presets = saveQuickCanvasPresets(presets.map(x => x.id === editingPresetId
              ? { ...x, name: rawName, paper: clean, expand: expandMode, folder: selectedFolder, penCaseId: selectedPenCase }
              : x));
          }
          editingPresetId = null;
          activeTab = 'quick';
          render();
          return;
        }
        let organization;
        if (creating && selectedFolder) {
          try { organization = NS.normalizeOrganization({ folder: selectedFolder }); } catch {}
        }
        const makeDefault = $('.mk-paper-default').checked;
        if (makeDefault) {
          writeJson(DEFAULT_KEY, clean);
          if (creating) {
            writeJson(DEFAULT_EXPAND_KEY, expandMode);
            writeJson(DEFAULT_PEN_CASE_KEY, selectedPenCase);
          }
        }
        finish({
          organization,
          title: creating ? ($('.mk-paper-name').value.trim() || placeholder) : null,
          paper: clean,
          expand: creating ? expandMode : undefined,
          penCaseId: creating ? selectedPenCase : undefined,
          makeDefault,
        });
      });
      doc.addEventListener('keydown', onKey, true);
      global.visualViewport?.addEventListener('resize', syncViewport);
      global.visualViewport?.addEventListener('scroll', syncViewport);
      doc.body.append(overlay);
      syncViewport();
      render();
      if (creating && global.matchMedia?.('(pointer: fine)')?.matches) $('.mk-paper-name')?.focus();
    });
  }

  Object.assign(NS, {
    openPaperDialog,
    defaultCanvasPaper: defaultPaper,
    defaultCanvasExpand: defaultExpand,
    draftCanvasPreset: () => normalizeQuickPreset(DRAFT_PRESET),
    quickCanvasPresets,
    defaultQuickCanvasPreset,
    quickCanvasSummary,
  });
})(typeof window !== 'undefined' ? window : globalThis);
