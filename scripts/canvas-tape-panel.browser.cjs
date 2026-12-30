const canvasBrowserTest = require('./canvas-browser-fixture.cjs');

canvasBrowserTest('胶带面板避开缩放条，收起保留本轮进度，掌根不触发揭晓或制卡', () => {
  const C = window.MemoKeepCanvas, root = document.querySelector('#board');
  const check = (ok, message) => { if (!ok) throw Error(message); };
  root.className = 'mkc';
  root.innerHTML = '<div class="mkc-toolbar" style="left:16px;top:16px;width:340px;height:50px"></div>' +
    '<div class="mkc-zoom"></div>';
  const ctx = { root, width: root.clientWidth, height: root.clientHeight };
  const actions = [];
  const ui = C.mountTapePanel(ctx, (name, value) => actions.push([name, value]),
    (e, panel) => panel && e.width > 80);
  const state = {
    mode: 'test', selected: null, shape: 'line', width: 55, color: 1, canMakeCards: true, visible: true,
    items: [{ id: 'first', color: 1, linked: true }, { id: 'second', color: 2, starred: true }],
    revealed: new Set(['first', 'another-page']),
  };
  const panel = root.querySelector('.mkc-tape-panel');
  const button = (name, value) => panel.querySelector('[data-tape-action="' + name + '"]' +
    (value == null ? '' : '[data-value="' + value + '"]'));
  const bottom = () => panel.offsetTop + panel.offsetHeight;
  ui.render(state);
  check(panel.offsetHeight < 70 && button('fold').textContent.includes('1/2'), '手机默认收起并显示当前进度');
  button('fold').click();
  check(bottom() <= root.querySelector('.mkc-zoom').offsetTop, '手机面板与缩放条重叠');
  check(panel.querySelector('progress').value === 1, '进度只统计当前页');
  check(button('toggle', 'first').textContent.includes('已制卡'), '显示胶带与卡片关联');
  const palm = button('make', 'first');
  palm.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true, width: 102 }));
  palm.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  check(!actions.length, '忽略掌根合成点击');
  button('make', 'second').click();
  check(actions[0][0] === 'make' && actions[0][1] === 'second', '单条制卡传递稳定 ID');
  button('toggle', 'first').click();
  check(button('fold').getAttribute('aria-expanded') === 'false', '手机端揭晓后收起避免挡住答案');
  button('fold').click();
  check(panel.querySelector('progress').value === 1, '切换面板不修改进度');
  ui.render({ ...state, readOnly: true });
  check(button('mode', 'tape').disabled && button('star').disabled && !button('toggle').disabled, '只读仍可自测');
  ui.render({ ...state, mode: 'tape', selected: 'first' });
  button('fold').click();
  button('color', 3).click();
  button('width', 85).click();
  check(actions.at(-2)[1] === 3 && actions.at(-1)[1] === 85, '颜色和粗细应为数字');
  ui.render({ ...state, mode: 'tape', locked: true });
  check(!button('remove') && !button('color') && button('layers'), '锁定时只提供图层管理');
  const toolbar = root.querySelector('.mkc-toolbar');
  toolbar.style.top = '750px';
  ui.position();
  check(bottom() <= 750, '移动笔盒后面板重排');
  ui.render({ ...state, mode: 'write' });
  check(panel.hidden, '书写时隐藏胶带面板');
  ui.destroy();
  check(!panel.isConnected, '销毁编辑器时清理面板');
}, { width: 390, height: 844 });

canvasBrowserTest('长列表单条揭晓、标星与批量操作只更新变化项，保留滚动位置与焦点', async () => {
  const root = document.querySelector('#board');
  const check = (ok, message) => { if (!ok) throw Error(message); };
  root.className = 'mkc';
  const ctx = { root, width: root.clientWidth, height: root.clientHeight };
  const ui = window.MemoKeepCanvas.mountTapePanel(ctx, () => {});
  const items = Array.from({ length: 200 }, (_, i) => ({ id: 't' + i, color: i % 4 }));
  const revealed = new Set(['other-page']);
  const render = (selected = null, extra = {}) => ui.render({
    mode: 'test', items: items.map(t => ({ ...t })), revealed, selected, canMakeCards: true, ...extra,
  });
  render();
  const panel = root.querySelector('.mkc-tape-panel'), body = panel.querySelector('.mkc-tp-body');
  const frame = () => new Promise(requestAnimationFrame);
  const initial = body.querySelectorAll('.mkc-tp-item').length;
  check(initial > 0 && initial < items.length, '切页首帧不应一次性创建全部行');
  ctx.inkBusy = true;
  revealed.add('t199');
  render('t199');
  await frame();
  check(body.querySelectorAll('.mkc-tp-item').length === initial && body.querySelector('progress').value === 1,
    '续滑期间应暂停补行，进度仍计算整页');
  ctx.inkBusy = false;
  for (let i = 0; i < 20 && !body.querySelector('[data-value=t199]'); i++) await frame();
  check(body.querySelector('.picked [data-value=t199]')?.getAttribute('aria-pressed') === 'true', '后续行未应用最新状态');
  revealed.delete('t199');
  render();
  const rows = Array.from(body.querySelectorAll('.mkc-tp-item'));
  const btn = (parent, name) => parent.querySelector('[data-tape-action="' + name + '"]');
  const toggle = btn(rows[21], 'toggle'), star = btn(rows[21], 'star');
  const make = btn(panel.querySelector('.mkc-tp-foot'), 'make');
  const all = btn(body, 'all'), hide = btn(body, 'hide'), meter = body.querySelector('progress');
  body.scrollTop = 750;
  toggle.focus({ preventScroll: true });
  const scroll = body.scrollTop;
  check(scroll > 0 && hide.disabled && !all.disabled, '初始状态应可滚动且只统计本页');
  const observer = new MutationObserver(() => {});
  observer.observe(panel, { subtree: true, attributes: true, childList: true, characterData: true });
  // 长列表内容更新不能通过重读和回写布局来恢复滚动位置。
  Object.defineProperty(body, 'scrollTop', { configurable: true,
    get() { throw Error('局部刷新不应读取滚动位置'); },
    set() { throw Error('局部刷新不应写入滚动位置'); },
  });
  render();
  check(!observer.takeRecords().length, '相同状态不应写入 DOM');
  revealed.add('t21');
  render('t21');
  check(meter.value === 1 && body.querySelector('small').textContent === '1 / 200 已揭晓' &&
    !hide.disabled && !all.disabled && rows[21].classList.contains('picked') &&
    toggle.getAttribute('aria-pressed') === 'true' && toggle.title === '盖回胶带 22', '单条揭晓与选中');
  check(observer.takeRecords().every(r => !rows.some((row, i) => i !== 21 && row.contains(r.target))),
    '单条揭晓不应改写其他行');
  items[21].starred = true;
  render('t21');
  check(star.getAttribute('aria-pressed') === 'true' && star.title === '取消难点 22' &&
    make.textContent === '用难点制卡 · 1', '星标同步制卡数量');
  check(observer.takeRecords().every(r => star.contains(r.target) || make.contains(r.target)), '星标不应改写其他控件');
  items[21].linked = true;
  items[22].starred = true;
  revealed.delete('t21');
  revealed.add('t22');
  render('t22');
  check(toggle.textContent.includes('待揭晓 · 已制卡') && !rows[21].classList.contains('picked') &&
    rows[22].classList.contains('picked') && make.textContent === '用难点制卡 · 2', '计数不变时仍需更新选中项和制卡关联');
  items.forEach(t => revealed.add(t.id));
  render();
  check(all.disabled && !hide.disabled && meter.value === 200 && !body.querySelector('.picked') &&
    rows.every(r => btn(r, 'toggle').getAttribute('aria-pressed') === 'true'), '全部揭晓');
  revealed.clear();
  items[21].starred = items[22].starred = false;
  render();
  delete body.scrollTop;
  observer.disconnect();
  check(!all.disabled && hide.disabled && !meter.value && make.textContent === '生成记忆卡' &&
    rows.every(r => r.isConnected && btn(r, 'toggle').getAttribute('aria-pressed') === 'false'), '全部盖回与取消星标');
  check(body.scrollTop === scroll && document.activeElement === toggle, '长列表不得跳动或丢失焦点');
  ui.collapse();
  const fold = btn(panel, 'fold');
  revealed.add('t22');
  render('t22');
  check(fold.isConnected && fold.textContent.includes('1/200') && body.hidden, '收起时仅刷新当前进度');
  fold.click();
  check(!body.hidden && body.querySelector('progress').value === 1, '重新展开时显示最新进度');
  items[21].id = 'next-page';
  render('next-page', { locked: true, canMakeCards: false });
  check(btn(body.querySelector('.picked'), 'toggle').dataset.value === 'next-page' &&
    btn(body, 'star').disabled && !btn(panel, 'make'), '切页和权限变化时替换过期的行与操作');
  render(null, { items: [] });
  await frame();
  check(!body.querySelector('.mkc-tp-item'), '切页后仍在追加上页的胶带');
  ui.destroy();
});
