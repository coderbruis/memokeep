// 「新建画布 / 更换纸张」对话框：左边实时预览，右边名称、纸张类型、背景颜色、辅助线颜色与间距。
// 颜色「＋」打开更多颜色：常用色板、取色器或 #RRGGBB，可加入「我的色盘」（本机保存，右键或长按删除）。
// 「设为以后新建的默认纸张」也只存在本机。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});
  const doc = global.document;
  const DEFAULT_KEY = 'memokeep-canvas-default-paper';
  const PALETTE_KEY = 'memokeep-canvas-palette';

  const readJson = key => { try { return JSON.parse(global.localStorage?.getItem(key) || 'null'); } catch { return null; } };
  const writeJson = (key, value) => { try { global.localStorage?.setItem(key, JSON.stringify(value)); } catch {} };

  /** 本机记住的默认纸张；没有或无效时用 DEFAULT_PAPER。 */
  function defaultPaper() {
    try { return NS.normalizePaper(readJson(DEFAULT_KEY)); } catch { return { ...NS.DEFAULT_PAPER }; }
  }
  function palette() {
    const saved = readJson(PALETTE_KEY) || {};
    const clean = list => (Array.isArray(list) ? list.filter(c => /^#[0-9A-F]{6}$/.test(c)).slice(0, 24) : []);
    return { background: clean(saved.background), guide: clean(saved.guide) };
  }

  const esc = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const applyCss = (el, paper, scale) => Object.assign(el.style, NS.paperCss(paper, scale));

  /**
   * 打开对话框。mode 为 'create'（新建：名称 + 纸张 + 设为默认）或 'edit'（更换纸张）。
   * 返回 Promise：确定时为 { title, paper, makeDefault }，取消为 null。
   */
  function openPaperDialog({ mode = 'create', title = '', placeholder = '', folder = '', paper } = {}) {
    const state = { ...(paper ? NS.paperOf({ paper }) : defaultPaper()) };
    const mine = palette();
    const creating = mode === 'create';
    const overlay = doc.createElement('div');
    overlay.className = 'mk-paper-overlay';
    overlay.innerHTML = `
      <div class="mk-paper-dialog" role="dialog" aria-modal="true" aria-labelledby="mkPaperTitle">
        <div class="mk-paper-left">
          <div class="mk-paper-preview"></div>
          <span class="mk-paper-cap">无限画布，纸张会随画布一直延伸</span>
        </div>
        <form class="mk-paper-right">
          <h2 id="mkPaperTitle">${creating ? '新建画布' : '更换纸张'}</h2>
          ${creating ? `<label class="mk-paper-field"><span>名称</span><input class="mk-paper-name" maxlength="80" value="${esc(title)}" placeholder="${esc(placeholder)}"></label>
          <label class="mk-paper-field"><span>目录（可选）</span><input class="mk-paper-name mk-paper-folder" value="${esc(folder)}" placeholder="例如 学习/Kafka"></label>` : ''}
          <div class="mk-paper-field"><span>纸张类型</span><div class="mk-paper-kinds" role="radiogroup" aria-label="纸张类型"></div></div>
          <div class="mk-paper-field"><span>背景颜色</span><div class="mk-paper-colors" data-key="background"></div></div>
          <div class="mk-paper-field" data-guide><span>辅助线颜色</span><div class="mk-paper-colors" data-key="guide"></div></div>
          <div class="mk-paper-field" data-guide><span>辅助线间距</span>
            <div class="mk-paper-slider"><input type="range" min="${NS.PAPER_SPACING_MIN}" max="48" step="4" aria-label="辅助线间距"><b></b></div></div>
          <label class="mk-paper-check"><input type="checkbox" class="mk-paper-default"${creating ? ' checked' : ''}> 设为以后新建的默认纸张</label>
          <div class="mk-paper-foot">
            <button type="button" class="mk-paper-cancel">取消</button>
            <button type="submit" class="mk-paper-ok">${creating ? '新建' : '应用'}</button>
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
    function render() {
      applyCss($('.mk-paper-preview'), state, 0.85);
      $('.mk-paper-kinds').innerHTML = NS.PAPER_KINDS.map(k => `<button type="button" role="radio" data-kind="${k}" class="${state.kind === k ? 'on' : ''}" aria-checked="${state.kind === k}">${NS.PAPER_KIND_LABELS[k]}</button>`).join('');
      overlay.querySelectorAll('.mk-paper-colors').forEach(box => { box.innerHTML = swatches(box.dataset.key); });
      overlay.querySelectorAll('[data-guide]').forEach(el => { el.hidden = state.kind === 'blank'; });
      const range = $('.mk-paper-slider input');
      range.max = String(Math.max(48, state.spacing));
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
      const finish = value => {
        doc.removeEventListener('keydown', onKey, true);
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
        if (button.dataset.kind) state.kind = button.dataset.kind;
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
        if (t.type === 'range') { state.spacing = Number(t.value); render(); }
        else if (t.type === 'color') { const c = t.value.toUpperCase(); picker.querySelector('input[type=text]').value = c; state[pickerKey] = c; render(); }
        else if (t.type === 'text' && t.closest('.mk-paper-custom') && /^#[0-9a-fA-F]{6}$/.test(t.value)) {
          state[pickerKey] = t.value.toUpperCase(); picker.querySelector('input[type=color]').value = t.value.toLowerCase(); render();
        }
      });
      $('.mk-paper-right').addEventListener('submit', event => {
        event.preventDefault();
        const path = $('.mk-paper-folder');
        let organization;
        if (path?.value.trim()) {
          try { organization = NS.normalizeOrganization({ folder: path.value }); }
          catch (error) {
            path.setCustomValidity(error.message);
            path.oninput = () => path.setCustomValidity('');
            path.reportValidity();
            return;
          }
        }
        const makeDefault = $('.mk-paper-default').checked;
        const clean = NS.normalizePaper(state);
        if (makeDefault) writeJson(DEFAULT_KEY, clean);
        finish({ organization, title: creating ? ($('.mk-paper-name').value.trim() || placeholder) : null, paper: clean, makeDefault });
      });
      doc.addEventListener('keydown', onKey, true);
      doc.body.append(overlay);
      render();
      (creating ? $('.mk-paper-name') : $('.mk-paper-ok')).focus();
    });
  }

  Object.assign(NS, { openPaperDialog, defaultCanvasPaper: defaultPaper });
})(typeof window !== 'undefined' ? window : globalThis);
