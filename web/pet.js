const api = window.memoKeepDesktop;
const bubblePanel = document.querySelector('.bubble');
const petButton = document.getElementById('pet');
const bubbleText = document.getElementById('bubble');
const petActionPanel = document.getElementById('petActions');
const reviewNowButton = document.getElementById('reviewNow');
const remindLaterButton = document.getElementById('remindLater');
const closeButton = document.getElementById('close');
const SNOOZE_DURATION = 30 * 60_000;
const SNOOZE_MESSAGE_DURATION = 10_000;
let snoozedUntil = 0;
let timerOverride = false; // 番茄钟占用气泡时为 true
let snoozeMessageUntil = 0;
let snoozeMessageTimer = null;
let lastDueCount = 0;

// 桌宠通知（showPetNotice）：主窗口发来的文字和最多两个按钮，处理或撤回前一直占用气泡。
let petNotice = null, petNoticeTimer = null;
let refreshPending;
function refresh() {
  if (refreshPending) return refreshPending;
  refreshPending = refreshSummary().finally(() => { refreshPending = null; });
  return refreshPending;
}
async function refreshSummary() {
  const summary = api.readPetSummary ? await api.readPetSummary() : await api.read().then(data => ({
    dueCount: data.cards.filter(card => card.status === 'active' && card.dueAt <= Date.now()).length, cardCount: data.cards.length, growth: window.MemoKeepDomain?.engagementSummary(data, Date.now())
  }));
  const growth = summary.growth || { xp: 0, level: 1, accessory: 'scarf', restToday: false };
  petButton.setAttribute('aria-label', '小久，拖动位置，轻点复习');
  lastDueCount = summary.dueCount || 0;
  if (timerOverride || petNotice) return; // 番茄钟或通知正在用气泡
  if (growth.restToday) {
    petActionPanel.classList.add('hidden');
    bubbleText.textContent = '今日休息';
    bubblePanel.classList.remove('hidden');
  } else if (Date.now() < snoozedUntil) {
    petActionPanel.classList.add('hidden');
    if (Date.now() < snoozeMessageUntil) {
      bubbleText.textContent = '稍后提醒';
      bubblePanel.classList.remove('hidden');
    } else {
      bubblePanel.classList.add('hidden');
    }
  } else {
    bubblePanel.classList.remove('hidden');
    lastDueCount = summary.dueCount || 0;
    bubbleText.textContent = summary.dueCount ? `${summary.dueCount} 张待复习` : summary.cardCount ? '今日复习已完成' : '暂无卡片';
    petActionPanel.classList.toggle('hidden', !summary.dueCount);
  }
}

let dragState = null;
let dragFrame = null;

petButton.addEventListener('pointerdown', async event => {
  if (event.button !== 0) return;
  event.preventDefault();
  petButton.setPointerCapture(event.pointerId);
  const origin = await api.getPetPosition();
  dragState = {
    pointerId: event.pointerId,
    startScreenX: event.screenX,
    startScreenY: event.screenY,
    originX: origin.x,
    originY: origin.y,
    moved: false,
    nextX: origin.x,
    nextY: origin.y
  };
});

petButton.addEventListener('pointermove', event => {
  if (!dragState || dragState.pointerId !== event.pointerId) return;
  const deltaX = event.screenX - dragState.startScreenX;
  const deltaY = event.screenY - dragState.startScreenY;
  if (Math.hypot(deltaX, deltaY) > 4) dragState.moved = true;
  dragState.nextX = dragState.originX + deltaX;
  dragState.nextY = dragState.originY + deltaY;
  if (!dragFrame) dragFrame = requestAnimationFrame(async () => {
    dragFrame = null;
    if (dragState) await api.setPetPosition({ x: dragState.nextX, y: dragState.nextY });
  });
});

petButton.addEventListener('pointerup', event => {
  if (!dragState || dragState.pointerId !== event.pointerId) return;
  const wasMoved = dragState.moved, last = { x: dragState.nextX, y: dragState.nextY };
  dragState = null;
  // 松手时记住位置，下次打开还在这里。
  if (wasMoved) void api.setPetPosition(last, true);
  else api.startReview();
});

petButton.addEventListener('pointercancel', () => { dragState = null; });
petButton.addEventListener('contextmenu', event => {
  event.preventDefault();
  event.stopPropagation();
  dragState = null;
  api.showPetContextMenu();
});
reviewNowButton.onclick = event => { event.stopPropagation(); api.startReview(); };
remindLaterButton.onclick = event => {
  event.stopPropagation();
  const timestamp = Date.now();
  snoozedUntil = timestamp + SNOOZE_DURATION;
  snoozeMessageUntil = timestamp + SNOOZE_MESSAGE_DURATION;
  clearTimeout(snoozeMessageTimer);
  refresh();
  snoozeMessageTimer = setTimeout(refresh, SNOOZE_MESSAGE_DURATION);
};
closeButton.addEventListener('pointerdown', event => event.stopPropagation());
closeButton.addEventListener('click', async event => {
  event.preventDefault();
  event.stopPropagation();
  closeButton.disabled = true;
  try {
    await api.hidePet();
  } finally {
    closeButton.disabled = false;
  }
});
api.onDataChanged(refresh);
refresh();
setInterval(refresh, 60_000);

// 番茄钟：计时在主进程。小久在桌面上时计时挂在小久身上（design/prototype/pomodoro-pet-20261209.html 方案 A）：
// 脚边一枚计时牌（圆环 + 剩余时间 + 阶段），点开气泡里有暂停、结束；专注时小久安静（换成静止图），到点跳一下提醒。
// 这时「固定在桌面」的悬浮窗不打开（float.rs），小久收起后才回到悬浮窗。
const pomodoro = api.pomodoro, Pomo = window.MemoKeepPomodoro;
const timerBadge = document.getElementById('petTimer'), timerBadgeText = document.getElementById('petTimerText'), timerBadgePhase = document.getElementById('petTimerPhase');
const petImage = petButton.querySelector('img.reference-cat'), petImageLive = petImage?.getAttribute('src'), PET_STILL = 'assets/xiaojiu-alive-still.png';
const timerActions = document.getElementById('petTimerActions'), timerPrimary = document.getElementById('petTimerPrimary'), timerSecondary = document.getElementById('petTimerSecondary');
let timerState = null, timerEvent = null, timerEventUntil = 0, timerBubbleUntil = 0, planNames = new Map();
const timerLeft = () => timerState.running && timerState.endsAt ? Math.max(0, timerState.endsAt - Date.now()) : timerState.leftMs;
async function loadPlanNames() {
  try { const data = await api.read(); planNames = new Map((data.plans || []).map(plan => [plan.id, plan.name])); } catch {}
}
function setTimerActions(primary, secondary) {
  timerActions.classList.toggle('hidden', !primary);
  if (!primary) return;
  [[timerPrimary, primary], [timerSecondary, secondary]].forEach(([button, action]) => {
    button.hidden = !action; if (!action) return;
    button.textContent = action[0]; button.dataset.cmd = action[1];
  });
}
function renderTimer() {
  if (!timerState || !Pomo) return;
  const now = Date.now(), active = timerState.phase !== 'idle';
  const showEvent = timerEvent && now < timerEventUntil;
  const showRunning = active && now < timerBubbleUntil;
  timerBadge.classList.toggle('idle', !active);
  timerBadge.classList.toggle('hidden', showRunning || showEvent);
  timerBadge.classList.toggle('break', timerState.phase === 'break');
  timerBadge.classList.toggle('paused', active && !timerState.running);
  const focusing = timerState.phase === 'focus' && timerState.running;
  if (petImage && petImageLive) {
    const want = focusing ? PET_STILL : petImageLive;
    if (petImage.getAttribute('src') !== want) petImage.setAttribute('src', want);
  }
  petButton.classList.toggle('focusing', focusing);
  if (active) {
    const left = timerLeft();
    timerBadgeText.textContent = Pomo.clock(left);
    if (timerBadgePhase) timerBadgePhase.textContent = timerState.phase === 'break' ? (timerState.running ? '休息中' : '休息') : timerState.running ? '专注中' : '已暂停';
    timerBadge.querySelector('.fg').style.strokeDashoffset = String(62.83 * (timerState.totalMs ? left / timerState.totalMs : 0));
    timerBadge.setAttribute('aria-label', `${timerState.phase === 'break' ? '休息' : '专注'}剩余 ${Pomo.clock(left)}，轻点展开`);
  } else {
    timerBadgeText.textContent = `专注 ${timerState.settings.focus} 分钟`;
    if (timerBadgePhase) timerBadgePhase.textContent = '';
    timerBadge.querySelector('.fg').style.strokeDashoffset = '62.83';
    timerBadge.setAttribute('aria-label', `开始专注 ${timerState.settings.focus} 分钟`);
  }
  if (!showEvent && !showRunning) {
    if (timerOverride) { timerOverride = false; timerActions.classList.add('hidden'); refresh(); }
    return;
  }
  if (petNotice) return; // 通知优先，处理完再显示番茄钟
  timerOverride = true;
  petActionPanel.classList.add('hidden');
  bubblePanel.classList.remove('hidden');
  if (showEvent) {
    const session = timerEvent.session, name = session?.planId ? planNames.get(session.planId) : '';
    bubbleText.textContent = timerEvent.type === 'break-complete' ? '休息好了，继续吧' : session ? `完成一个番茄！${session.minutes} 分钟${name ? `记入「${name}」` : '已记录'}` : '专注完成';
    // 专注完成：休息，或者顺手复习几张卡片（复习也算休息）。
    if (timerEvent.type === 'focus-complete' && timerState.phase === 'break' && !timerState.running) setTimerActions([`休息 ${Math.round(timerState.totalMs / 60_000)} 分钟`, 'resume'], lastDueCount ? [`复习 ${Math.min(lastDueCount, 5)} 张`, 'review'] : ['继续专注', 'start']);
    else if (timerEvent.type === 'break-complete') setTimerActions(['开始专注', 'start'], null);
    else setTimerActions(null);
    return;
  }
  const name = timerState.planId ? planNames.get(timerState.planId) : '';
  bubbleText.textContent = `${timerState.phase === 'break' ? '休息中' : '专注中'} ${Pomo.clock(timerLeft())}${timerState.phase === 'focus' && name ? ` · ${name}` : ''}`;
  setTimerActions(timerState.running ? ['暂停', 'pause'] : [timerState.phase === 'break' ? '开始休息' : '继续', 'resume'], timerState.phase === 'focus' ? ['结束', 'stop'] : ['跳过休息', 'skip']);
}
if (pomodoro && Pomo) {
  pomodoro.onState(async ({ state, event }) => {
    const started = timerState && timerState.phase === 'idle' && state.phase !== 'idle';
    timerState = state;
    if (state.planId && !planNames.has(state.planId)) await loadPlanNames();
    if (started) timerBubbleUntil = Date.now() + 5000;
    if (event && ['focus-complete', 'break-complete'].includes(event.type)) {
      await loadPlanNames();
      timerEvent = event; timerEventUntil = Date.now() + (timerState.settings.autoBreak || event.type === 'break-complete' ? 8000 : 60_000);
      // 到点跳一下，只在阶段切换的这一刻动，专注中不打扰。
      petButton.classList.remove('notice-hop'); void petButton.offsetWidth; petButton.classList.add('notice-hop');
    }
    renderTimer();
  });
  pomodoro.get().then(async state => { timerState = state; await loadPlanNames(); renderTimer(); });
  setInterval(renderTimer, 1000);
  timerBadge.addEventListener('pointerdown', event => event.stopPropagation());
  timerBadge.addEventListener('click', event => {
    event.stopPropagation();
    if (timerState?.phase === 'idle') { void pomodoro.command('start'); return; }
    timerBubbleUntil = Date.now() + 5000; renderTimer();
  });
  timerActions.addEventListener('pointerdown', event => event.stopPropagation());
  timerActions.addEventListener('click', event => {
    const button = event.target.closest('[data-cmd]'); if (!button) return;
    event.stopPropagation();
    timerEvent = null; timerBubbleUntil = Date.now() + 5000;
    if (button.dataset.cmd === 'review') { void pomodoro.command('resume'); api.startReview(); return; }
    void pomodoro.command(button.dataset.cmd);
  });
}

// 桌宠通知：其他模块从主窗口发来的消息。按钮只把不透明的 id 传回主窗口，含义由发送方决定。
const noticeActions = document.getElementById('petNoticeActions');
const noticeButtons = [document.getElementById('petNoticePrimary'), document.getElementById('petNoticeSecondary')];
const NOTICE_PLAIN_DURATION = 30_000;
function showPetNotice(notice) {
  clearTimeout(petNoticeTimer);
  petNotice = notice;
  petActionPanel.classList.add('hidden');
  document.getElementById('petTimerActions')?.classList.add('hidden');
  bubblePanel.classList.remove('hidden');
  bubbleText.textContent = notice.text;
  const actions = Array.isArray(notice.actions) ? notice.actions.slice(0, 2) : [];
  noticeButtons.forEach((button, index) => {
    const action = actions[index];
    button.hidden = !action;
    if (action) { button.textContent = action.label; button.dataset.action = action.id; button.dataset.open = action.open ? '1' : ''; }
  });
  noticeActions.classList.toggle('hidden', !actions.length);
  petButton.classList.toggle('notice-alert', !!notice.alert);
  if (notice.alert) { petButton.classList.remove('notice-hop'); void petButton.offsetWidth; petButton.classList.add('notice-hop'); }
  // 没有按钮的通知看一会儿就收起。
  if (!actions.length) petNoticeTimer = setTimeout(() => clearPetNotice(notice.id), NOTICE_PLAIN_DURATION);
}
function clearPetNotice(id) {
  if (!petNotice || (id && petNotice.id !== id)) return;
  clearTimeout(petNoticeTimer);
  petNotice = null;
  noticeActions.classList.add('hidden');
  petButton.classList.remove('notice-alert', 'notice-hop');
  refresh();
  renderTimer();
}
petButton.addEventListener('animationend', event => { if (event.animationName === 'pet-notice-hop') petButton.classList.remove('notice-hop'); });
noticeActions.addEventListener('pointerdown', event => event.stopPropagation());
noticeActions.addEventListener('click', event => {
  const button = event.target.closest('[data-action]');
  if (!button || !petNotice) return;
  event.stopPropagation();
  const id = petNotice.id;
  clearPetNotice(id);
  void api.petNoticeAction?.(id, button.dataset.action, button.dataset.open === '1');
});
api.onPetNotice?.(event => {
  if (event?.type === 'show' && event.notice) showPetNotice(event.notice);
  else if (event?.type === 'clear') clearPetNotice(event.id);
});
