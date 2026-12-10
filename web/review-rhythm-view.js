// 复习弹窗里的复习节奏（design/prototype/review-rhythm-20261124.html）：难题标、我的经历、本段计时、段间休息、睡前回顾的外观。
// 规则在 domain/review-rhythm.js；这里只负责界面，节点按需建在 #reviewDialog 里。
(function expose(root) {
  const TIPS = ['站起来走走', '喝口水', '看看远处', '别刷手机'];
  const STALE_MS = 10 * 60_000;

  function create({ $, document, state, now = () => Date.now(), transact = null, pomodoroRunning = () => false, showToast = () => {} }) {
    const rhythm = () => root.MemoKeepReviewRhythm;
    let segment = { startedAt: 0, lastSeen: 0, index: 0 }, restTimer = null, currentId = null, editing = false;

    const settings = () => state.read().settings || {};
    function el(tag, className, text) { const node = document.createElement(tag); if (className) node.className = className; if (text != null) node.textContent = text; return node; }
    function icon(name) { return `<svg aria-hidden="true"><use href="#icon-${name}"></use></svg>`; }

    function nodes() {
      const dialog = $('#reviewDialog');
      if (!dialog) return null;
      let hard = dialog.querySelector('#reviewHardMark');
      if (!hard) { hard = el('span', 'rv-hard', '难题'); hard.id = 'reviewHardMark'; hard.hidden = true; hard.title = '上次没答好，这一轮排在前面'; dialog.querySelector('.rv-from')?.append(hard); }
      let clock = dialog.querySelector('#reviewSegment');
      if (!clock) { clock = el('span', 'rv-segment'); clock.id = 'reviewSegment'; clock.hidden = true; dialog.querySelector('.rv-title')?.append(clock); }
      let note = dialog.querySelector('#reviewRecallNote');
      if (!note) { note = el('div', 'rv-recall-note'); note.id = 'reviewRecallNote'; ($('#answerArea') || dialog).append(note); note.addEventListener('click', onNoteClick); }
      let rest = dialog.querySelector('#reviewRest');
      if (!rest) { rest = el('div', 'rv-rest'); rest.id = 'reviewRest'; rest.hidden = true; (dialog.querySelector('.review-box') || dialog).append(rest); }
      return { dialog, hard, clock, note, rest };
    }

    // ---------- 我的经历 ----------
    function cardById(id) { return state.read().cards.find(card => card.id === id) || null; }
    // 没写过经历时，入口是工具行里的「记经历」小按钮（design/prototype/review-card-simplify-20261128.html，A 版）。
    function addChip() {
      const row = $('#answerArea')?.querySelector('.rv-more');
      if (!row) return null;
      let chip = row.querySelector('#reviewRecallNoteAdd');
      if (!chip) {
        chip = el('button', 'review-source-button rv-chip hidden'); chip.type = 'button'; chip.id = 'reviewRecallNoteAdd';
        chip.title = '写一句我的经历'; chip.innerHTML = `${icon('pencil')}<span>记经历</span>`;
        chip.addEventListener('click', event => { event.stopPropagation(); editing = true; renderNote(); });
        row.append(chip);
      }
      return chip;
    }
    function renderNote() {
      const host = nodes()?.note, card = cardById(currentId), chip = addChip();
      if (!host) return;
      const text = String(card?.recallNote || '').trim();
      const empty = Boolean(card) && !text && !editing;
      chip?.classList.toggle('hidden', !empty);
      host.hidden = !card || (empty && Boolean(chip));
      if (!card) return;
      host.innerHTML = '';
      const head = el('div', 'rv-recall-note-head');
      head.innerHTML = `${icon('pencil')}<span>我的经历</span>`;
      if (editing) {
        const area = el('textarea'); area.value = text; area.rows = 3; area.maxLength = 1000;
        area.placeholder = '项目里哪里用到了这一点？或者写一个例句、联想'; area.setAttribute('aria-label', '我的经历');
        const actions = el('div', 'rv-recall-note-actions');
        actions.innerHTML = '<button type="button" class="rv-text-btn" data-recall-note="cancel">取消</button><button type="button" class="rv-chip" data-recall-note="save">保存到这张卡</button>';
        host.append(head, area, actions);
        area.addEventListener('keydown', event => { event.stopPropagation(); if (event.key === 'Escape') { editing = false; renderNote(); } if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) save(area.value); });
        area.focus();
        return;
      }
      if (text) {
        const body = el('p', 'rv-recall-note-text', text);
        const edit = el('button', 'rv-text-btn', '修改'); edit.type = 'button'; edit.dataset.recallNote = 'edit';
        head.append(edit); host.append(head, body);
      } else {
        const add = el('button', 'rv-recall-note-add'); add.type = 'button'; add.dataset.recallNote = 'edit';
        add.innerHTML = `${icon('pencil')}<span>写一句我的经历</span>`;
        host.append(add);
      }
    }
    async function save(value) {
      const id = currentId, text = String(value || '').trim();
      if (!transact) { editing = false; renderNote(); return; }
      try {
        await transact(data => {
          const card = data.cards.find(item => item.id === id);
          if (!card) return;
          if (text) card.recallNote = text; else delete card.recallNote;
          card.updatedAt = new Date(now()).toISOString();
        });
        editing = false;
        if (id === currentId) renderNote();
      } catch (error) { showToast(`没有保存成功${error?.message ? `：${error.message}` : ''}`, true); }
    }
    function onNoteClick(event) {
      const action = event.target.closest('[data-recall-note]')?.dataset.recallNote;
      if (!action) return;
      event.stopPropagation();
      if (action === 'edit') { editing = true; renderNote(); }
      else if (action === 'cancel') { editing = false; renderNote(); }
      else if (action === 'save') save(nodes()?.note.querySelector('textarea')?.value);
    }

    // ---------- 本段计时与段间休息 ----------
    // 复习中的段间休息已经交给番茄钟（设置里不再有「每段时长」，design/prototype/settings-simplify-20261209.html），这里不再计时。
    const minutes = () => 0;
    function touchSegment(at = now()) {
      if (!segment.startedAt || at - segment.lastSeen > STALE_MS) segment = { startedAt: at, lastSeen: at, index: segment.startedAt && at - segment.lastSeen <= STALE_MS ? segment.index : 0 };
      segment.lastSeen = at;
    }
    function segmentInfo(at = now()) { return rhythm()?.segmentState(at - segment.startedAt, minutes(), segment.index) || { due: false, leftMs: Infinity }; }
    function paintClock(mode) {
      const clock = nodes()?.clock;
      if (!clock) return;
      const info = segmentInfo();
      const show = mode === 'review' && minutes() > 0 && !pomodoroRunning();
      clock.hidden = !show;
      if (show) { clock.innerHTML = `${icon('clock')}<span>${info.due ? '该休息了' : `${Math.max(1, Math.ceil(info.leftMs / 60_000))} 分钟`}</span>`; clock.title = info.due ? '本段已到时间' : '本段还剩的时间'; }
    }
    function restDue() {
      if (!rhythm() || !minutes() || pomodoroRunning()) return false;
      return segmentInfo().due;
    }
    function hideRest() {
      if (restTimer) root.clearInterval(restTimer);
      restTimer = null;
      const rest = nodes()?.rest;
      if (rest) { rest.hidden = true; rest.innerHTML = ''; }
      nodes()?.dialog.classList.remove('is-resting');
    }
    // 显示休息面板；「继续」后开新的一段再回到复习。
    function showRest({ onContinue, onStop }) {
      const parts = nodes();
      if (!parts) { onContinue?.(); return; }
      const info = segmentInfo(), total = info.restMinutes * 60_000, endsAt = now() + total;
      const studied = Math.round((rhythm()?.studiedTodayMs(state.read(), now()) || 0) / 60_000);
      const target = rhythm()?.DAILY_TARGET_MINUTES || 150;
      parts.rest.innerHTML = `<div class="rv-rest-box">
          <p class="rv-rest-sub">这一段学完了${info.long ? ' · 长休息一下' : ''}</p>
          <div class="rv-rest-clock" data-rest-clock>${clock(total)}</div>
          <div class="rv-rest-tips">${TIPS.map(tip => `<span>${tip}</span>`).join('')}</div>
          <p class="rv-rest-today">今天已复习 ${studied} 分钟${studied >= target ? ' · 今天学得够多了，可以收工' : ''}</p>
          <div class="rv-rest-actions"><button type="button" class="secondary" data-rest="stop">今天先到这</button><button type="button" class="primary" data-rest="continue">休息好了，继续</button></div>
        </div>`;
      parts.rest.hidden = false;
      parts.dialog.classList.add('is-resting');
      const paint = () => { const left = Math.max(0, endsAt - now()); const node = parts.rest.querySelector('[data-rest-clock]'); if (node) node.textContent = clock(left); };
      restTimer = root.setInterval(paint, 1000);
      parts.rest.onclick = event => {
        const action = event.target.closest('[data-rest]')?.dataset.rest;
        if (!action) return;
        hideRest();
        if (action === 'continue') { segment = { startedAt: now(), lastSeen: now(), index: segment.index + 1 }; onContinue?.(); }
        else onStop?.();
      };
      parts.rest.querySelector('[data-rest="continue"]')?.focus({ preventScroll: true });
    }
    function clock(ms) { const seconds = Math.max(0, Math.round(ms / 1000)); return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`; }

    // ---------- 睡前回顾：两个评分按钮 ----------
    const BEDTIME_LABELS = { again: '没想起', good: '记得' };
    function paintRatings(bedtime) {
      for (const button of $('#ratings')?.querySelectorAll('[data-rating]') || []) {
        const label = button.querySelector('b');
        if (!label) continue;
        if (!button.dataset.label) button.dataset.label = label.textContent;
        label.textContent = bedtime && BEDTIME_LABELS[button.dataset.rating] ? BEDTIME_LABELS[button.dataset.rating] : button.dataset.label;
        button.hidden = bedtime && !BEDTIME_LABELS[button.dataset.rating];
      }
    }

    // 每张卡显示时调用。mode：review 正常复习 / practice 再练 / bedtime 睡前回顾。
    function onCard(card, { mode = 'review' } = {}) {
      const parts = nodes();
      if (!parts || !card) return;
      if (currentId !== card.id) editing = false;
      currentId = card.id;
      parts.dialog.classList.toggle('is-bedtime', mode === 'bedtime');
      parts.hard.hidden = mode === 'bedtime' || !rhythm()?.isHard(card);
      paintRatings(mode === 'bedtime');
      if (mode === 'review') touchSegment();
      paintClock(mode);
      renderNote();
    }
    function reset() { hideRest(); editing = false; currentId = null; const parts = nodes(); if (parts) { parts.dialog.classList.remove('is-bedtime'); paintRatings(false); } }

    return { onCard, restDue, showRest, hideRest, reset, segmentInfo };
  }
  root.MemoKeepReviewRhythmView = { create };
})(globalThis);
