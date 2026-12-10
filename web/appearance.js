/* Device appearance preference, shared by all windows on this origin. */
(() => {
  const themes = [['blue','冷白蓝','#ffffff','#f5f6f8','#20232b','#626b79','#e3e6ec','#3659d9','#edf1ff','#f4f5f8'],['neutral','素白','#fcfcfb','#f2f2f0','#353a40','#676d73','#e0e2e3','#59636b','#e5e7e7','#ededeb'],['rose','浅玫瑰','#fffafb','#f7eef1','#45363d','#78636e','#ebdce2','#985574','#f4e3eb','#fcf4f7'],['dark','深石墨','#181b22','#12151b','#eef0f5','#aeb6c4','#353b48','#a8bcff','#2b3553','#222731'],['nord','北境蓝','#2e3440','#272d37','#eceff4','#b9c6d6','#465163','#98bed8','#40526a','#353e4c'],['forest','深松绿','#252e2b','#1e2724','#e4ede7','#b1c3b8','#41564b','#9bc8ae','#354e41','#2c3832'],['mist','雾白','#ffffff','#f5f6f7','#343a40','#666d75','#e2e5e8','#343a40','#eceef0','#f0f1f3']];
  // 界面风格（design/prototype/ui-styles-c-20261209.html）：每套自带浅色、深色两组配色，选了风格后不再用上面的主题配色。
  // 顺序：canvas sidebar ink muted line blue selected hover；第三个起是深色。
  const styles = [
    ['mint','薄荷汽水',['#ffffff','#f1f5f8','#1c2733','#5d6a79','#e3e9ef','#178087','#e3f3f3','#eef3f6'],['#16212b','#111a22','#e7eef3','#9eadbb','#26333f','#62d0d3','#1d3640','#1c2832'],['#edf1f6','#74cdcf','#d6f25e']],
    ['azure','极光蓝',['#ffffff','#f3f5fb','#1a1f36','#5b6380','#e5e8f2','#3452f0','#e9edff','#eef1fb'],['#161a2e','#11142a','#e9ecfa','#a2a8c6','#282d4a','#8196ff','#252c55','#1d2240'],['#edf0f9','#3a5cff','#7b5cff']],
    ['ink','墨白',['#ffffff','#f6f6f7','#121316','#6a6c74','#ebebee','#2f5bea','#f0f0f2','#f2f2f4'],['#1c1c20','#161619','#eeeef0','#a3a4ad','#2c2c32','#7d9cff','#2a2a30','#25252a'],['#e5e5e8','#17181c','#eea56c']],
    ['deep','深海',['#ffffff','#f2f5f9','#0f1b2d','#56637a','#e2e7ef','#0d6fd6','#e4f0fc','#eef2f7'],['#111c2a','#0d1622','#e6eef8','#9aabc0','#22324a','#5aa9ff','#16304f','#172537'],['#e6ecf3','#10243b','#3ee0c5']],
    ['lilac','雾紫',['#ffffff','#f7f4fb','#241f33','#665f7c','#ece7f3','#6c43e0','#eee6ff','#f4f0fa'],['#1c1828','#16131f','#efeaf8','#ada5c2','#2f2942','#b49bff','#2e2650','#251f35'],['#f6f2f8','#e3d4ff','#ffe4c9']],
  ];
  const key = 'memokeep-appearance-v1';
  const system = matchMedia('(prefers-color-scheme: dark)');
  const dark = id => ['dark','nord','forest'].includes(id);
  const defaults = () => ({mode:'system',light:'blue',dark:'dark',style:'classic'});
  function read() {
    try { const value=JSON.parse(localStorage.getItem(key)); return {
      mode:['system','light','dark'].includes(value?.mode)?value.mode:'system',
      light:themes.some(t=>t[0]===value?.light&&!dark(t[0]))?value.light:'blue',
      dark:themes.some(t=>t[0]===value?.dark&&dark(t[0]))?value.dark:'dark',
      style:styles.some(t=>t[0]===value?.style)?value.style:'classic'
    }; } catch { return defaults(); }
  }
  let preference=read();
  function apply(save=false) {
    const isDark=preference.mode==='system'?system.matches:preference.mode==='dark';
    const style=styles.find(t=>t[0]===preference.style);
    const id=style?style[0]+(isDark?'-dark':''):preference[isDark?'dark':'light'];
    const colors=style?style[isDark?3:2]:themes.find(t=>t[0]===id).slice(2,10);
    const html=document.documentElement;
    html.dataset.theme=id; html.dataset.appearance=isDark?'dark':'light';
    if(style) html.setAttribute('data-ui-style',style[0]); else html.removeAttribute('data-ui-style');
    html.style.colorScheme=isDark?'dark':'light';
    ['canvas','sidebar','ink','muted','line','blue','selected','hover'].forEach((k,i)=>html.style.setProperty('--'+k,colors[i]));
    html.style.setProperty('--blue-soft',colors[6]);
    html.style.setProperty('--mk-ink',colors[2]); html.style.setProperty('--mk-muted',colors[3]);
    let saved=true;
    // 经典风格不写 style 字段，旧版本读到的仍是原来的格式。
    if(save) try { const {style:_,...rest}=preference; localStorage.setItem(key,JSON.stringify(style?{...rest,style:style[0]}:rest)); } catch { saved=false; }
    document.querySelectorAll('[data-appearance-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.appearanceMode===preference.mode)));
    // 浅色、深色各有一个选中项；当前正在用的那一组标出来。
    document.querySelectorAll('[data-appearance-theme]').forEach(b=>{const group=dark(b.dataset.appearanceTheme)?'dark':'light';const selected=preference[group]===b.dataset.appearanceTheme;b.setAttribute('aria-checked',String(selected));b.classList.toggle('is-in-use',b.dataset.appearanceTheme===id);b.tabIndex=selected?0:-1;});
    document.querySelectorAll('[data-appearance-group]').forEach(g=>g.classList.toggle('is-current',g.dataset.appearanceGroup===(isDark?'dark':'light')));
    document.querySelectorAll('[data-appearance-style]').forEach(b=>{const on=b.dataset.appearanceStyle===(style?style[0]:'classic');b.setAttribute('aria-checked',String(on));b.tabIndex=on?0:-1;});
    document.querySelectorAll('[data-appearance-palette]').forEach(el=>el.hidden=Boolean(style));
    const note=document.getElementById('appearanceStyleNote'); if(note) note.hidden=!style;
    const status=document.getElementById('appearanceStatus');
    const name=style?style[1]+(isDark?' · 深色':' · 浅色'):themes.find(t=>t[0]===id)[1];
    if(status) status.textContent=saved?'当前主题：'+name+(preference.mode==='system'?' · 跟随系统':''):'已应用主题，但无法保存设置';
  }
  apply(); // Before first paint, including detached note windows.
  system.addEventListener('change',()=>{if(preference.mode==='system')apply();});
  window.addEventListener('storage',e=>{if(e.key===key||e.key===null){preference=read();apply();}});
  document.addEventListener('DOMContentLoaded',()=>{
    const grid=document.getElementById('appearanceThemes');
    if(!grid)return;
    // 界面风格：小样画出底色、侧栏面板、内容区和主卡片的配色。
    const styleGrid=document.getElementById('appearanceStyles');
    if(styleGrid){
      const sample=(id,name,wall,dock,stage,hero,pop)=>`<button type="button" class="appearance-style" role="radio" data-appearance-style="${id}" aria-label="${name}"><span class="appearance-style-sample" data-sample="${id}" aria-hidden="true" style="--s-wall:${wall};--s-dock:${dock};--s-stage:${stage};--s-hero:${hero};--s-pop:${pop}"><i class="d"></i><i class="s"><b></b><em></em><em></em></i></span><span>${name}</span><span class="appearance-check" aria-hidden="true">✓</span></button>`;
      styleGrid.innerHTML=sample('classic','经典','#e8e8ea','#f3f3f5','#ffffff','#3659d9','#edf1ff')+styles.map(t=>sample(t[0],t[1],t[4][0],t[0]==='deep'?t[4][1]:t[2][1],'#ffffff',t[4][1],t[4][2])).join('');
      const pick=id=>{preference.style=id;apply(true);};
      styleGrid.addEventListener('click',e=>{const b=e.target.closest('[data-appearance-style]');if(b)pick(b.dataset.appearanceStyle);});
      styleGrid.addEventListener('keydown',e=>{
        if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
        e.preventDefault(); const buttons=[...styleGrid.querySelectorAll('button')],index=buttons.indexOf(document.activeElement),count=buttons.length;
        const next=e.key==='Home'?0:e.key==='End'?count-1:(index+(['ArrowLeft','ArrowUp'].includes(e.key)?count-1:1))%count;
        buttons[next].focus();pick(buttons[next].dataset.appearanceStyle);
      });
    }
    const option=t=>`<button type="button" class="appearance-theme" role="radio" data-appearance-theme="${t[0]}" aria-label="${t[1]}"><span class="appearance-swatches" aria-hidden="true">${[t[3],t[2],t[8],t[7]].map(c=>`<i style="background:${c}"></i>`).join('')}</span><span>${t[1]}</span><span class="appearance-check" aria-hidden="true">✓</span></button>`;
    grid.removeAttribute('role'); grid.removeAttribute('aria-label');
    grid.innerHTML=[['light','浅色时用'],['dark','深色时用']].map(([group,label])=>`<div class="appearance-group" data-appearance-group="${group}"><h4 id="appearanceGroup-${group}">${label}<small>正在使用</small></h4><div class="appearance-group-options" role="radiogroup" aria-labelledby="appearanceGroup-${group}">${themes.filter(t=>dark(t[0])===(group==='dark')).map(option).join('')}</div></div>`).join('');
    const choose=id=>{const mode=dark(id)?'dark':'light';preference.mode=mode;preference[mode]=id;preference.style='classic';apply(true);};
    grid.addEventListener('click',e=>{const b=e.target.closest('[data-appearance-theme]');if(b)choose(b.dataset.appearanceTheme);});
    grid.addEventListener('keydown',e=>{
      if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
      e.preventDefault(); const buttons=[...(document.activeElement?.closest?.('[role=radiogroup]')||grid).querySelectorAll('button')],index=buttons.indexOf(document.activeElement);
      const count=buttons.length;
      const next=e.key==='Home'?0:e.key==='End'?count-1:(index+(['ArrowLeft','ArrowUp'].includes(e.key)?count-1:1))%count;
      buttons[next].focus();choose(buttons[next].dataset.appearanceTheme);
    });
    document.querySelectorAll('[data-appearance-mode]').forEach(b=>b.addEventListener('click',()=>{preference.mode=b.dataset.appearanceMode;apply(true);}));
    document.getElementById('appearanceReset')?.addEventListener('click',()=>{preference=defaults();apply(true);});
    // 设置页分区：一个分区显示几块小节。旧的分区名（外观、语音作答、数据同步…）仍可点，切到所在分区并滚到那一块。
    const groups={general:['general-title','appearance','editor','reminders'],review:['learning','voice'],data:['data','sync']};
    const groupOf=name=>Object.keys(groups).find(key=>key===name||groups[key].includes(name))||name;
    const navigation=document.querySelector('.settings-navigation');
    let relaying=false;
    navigation?.addEventListener('click',event=>{
      const button=event.target.closest('[data-settings-panel]');
      if(!button||relaying)return;
      const name=button.dataset.settingsPanel,group=groupOf(name),members=groups[group]||[group];
      navigation.querySelectorAll('[data-settings-panel]').forEach(tab=>tab.setAttribute('aria-pressed',String(!tab.hidden&&groupOf(tab.dataset.settingsPanel)===group)));
      document.querySelectorAll('.settings-content > section').forEach(panel=>panel.hidden=!members.includes(panel.dataset.settingsSection));
      if(name!==group){document.querySelector(`.settings-content > [data-settings-section="${name}"]`)?.scrollIntoView?.({block:'start'});return;}
      // 点分区时，让各小节自己的刷新逻辑也跑一次（它们监听的是旧的分区按钮）。
      relaying=true;
      try{members.forEach(member=>{const alias=navigation.querySelector(`[data-settings-panel="${member}"]`);if(alias&&alias!==button)alias.click();});}
      finally{relaying=false;}
      document.querySelector('.settings-content')?.scrollTo?.(0,0);
    });
    apply();
  });
})();
