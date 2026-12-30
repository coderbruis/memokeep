// 只取当前节点及其直接子节点，折叠不改变制卡内容。卡片独立保存文字和笔迹快照。
(function (global) {
  'use strict';
  const NS = (global.MemoKeepCanvas = global.MemoKeepCanvas || {});

  function mindMapCardDrafts({ element, map }, target, info) {
    const children = map.nodes.filter(node => node.parent === target.id);
    const labels = new Map(map.nodes.map((node, index) => [node.id, node.title.trim() || '手写节点 ' + (index + 1)]));
    const title = node => labels.get(node.id);
    const draft = (node, question, answer, snapshotNodes) => ({
      question, answer, snapshotNodes,
      canvasSource: {
        canvasId: info.canvasId, title: info.title || '未命名画布', generation: info.generation || 1,
        mindMapId: element.elementId, nodeId: node.id,
        bounds: { minX: node.x, minY: node.y, maxX: node.x + node.w, maxY: node.y + node.h },
      },
    });
    const detail = (node, question) => draft(node, question, node.sub || '',
      node.ink?.length || !node.sub ? [node] : []);
    if (!children.length) return [detail(target, `关于「${title(target)}」，核心结论是什么？`)];
    const summary = children.map((node, i) =>
      `${i + 1}. ${title(node)}${node.sub ? '（' + node.sub + '）' : ''}`).join('\n');
    return [
      draft(target, `${title(target)} 包含哪些核心要点？`, summary, [target, ...children].filter(node => node.ink?.length)),
      ...children.map(node => detail(node, `解释「${title(node)}」的作用是什么？`)),
    ];
  }

  // 在独立画面中按列表顺序排放答案，避免截到相邻节点、连线或其他图层。
  async function snapshot(nodes, ink) {
    let height = 0;
    const rows = nodes.map(node => {
      const copy = { ...node, parent: null, x: 0, y: height };
      height += copy.h + 12;
      return copy;
    });
    const mindMap = await NS.prepareMindMap({ v: 1, layout: 'right', nodes: rows }, ink);
    const bounds = NS.mindMapModel.bounds(mindMap.map);
    const { blob } = await NS.toPng({ bounds, layers: [{ mindMap }] }, { margin: 12, maxSide: 1600, maxPixels: 1.4e6 });
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('读取脑图快照失败，请重试'));
      reader.readAsDataURL(blob);
    });
  }

  function mountMindMapCards(ctx, { cards, info, flush, onSaved }) {
    const dialog = document.createElement('dialog');
    dialog.className = 'mkc-mm-cards';
    dialog.setAttribute('aria-label', '从脑图分支生成 FSRS 记忆卡');
    dialog.innerHTML = `
      <div class="mkc-mm-cards-head">
        <h3>🗂 从脑图分支生成 FSRS 记忆卡</h3>
        <button type="button" data-mm-card="close" aria-label="关闭制卡预览">✕</button>
      </div>
      <div class="mkc-mm-cards-body"></div>
      <div class="mkc-mm-cards-foot">
        <span role="status"></span>
        <button type="button" data-mm-card="confirm">一键入库</button>
      </div>`;
    ctx.root.append(dialog);
    const body = dialog.querySelector('.mkc-mm-cards-body');
    const status = dialog.querySelector('[role=status]');
    const dismiss = dialog.querySelector('[data-mm-card=close]');
    const confirm = dialog.querySelector('[data-mm-card=confirm]');
    let drafts, saving = false;
    // 拖动节点时每帧都会刷新工具栏，复用画布卡片面板按画布和代次筛出的数量。
    const count = () => ctx.cards?.nodeCount || 0;

    function open(entry, target) {
      if (saving || dialog.open) return;
      if (!cards?.saveBatch) return ctx.toast('当前环境不支持制卡');
      drafts = mindMapCardDrafts(entry, target, info);
      body.replaceChildren();
      drafts.forEach(({ question, answer }, i) => {
        const item = document.createElement('div');
        const heading = document.createElement('b');
        const text = document.createElement('p');
        item.className = 'mkc-mm-card-item';
        heading.textContent = `卡片 ${i + 1} · ${question}`;
        text.textContent = answer || '（包含画布手写快照）';
        item.append(heading, text);
        body.append(item);
      });
      const notice = cards.storageNotice?.();
      status.textContent = '保存后自动进入复习队列，支持一键跳回原节点' + (notice ? '\n' + notice : '');
      dialog.dataset.count = drafts.length;
      dialog.showModal();
      body.scrollTop = 0;
    }

    async function save() {
      if (saving || !dialog.open) return;
      saving = confirm.disabled = dismiss.disabled = true;
      status.textContent = '正在保存…';
      try {
        const result = await flush();
        if (ctx.disposed) return;
        if (!result?.success) throw new Error('画布尚未保存，请先完成保存再制卡');
        const topic = cards.topics(info)[0]?.value || '';
        const inputs = [];
        for (const { snapshotNodes, ...input } of drafts) {
          if (snapshotNodes.length) input.dataUrl = await snapshot(snapshotNodes, ctx.ink);
          if (ctx.disposed) return;
          inputs.push({ ...input, topic });
        }
        const saved = await cards.saveBatch(inputs);
        if (ctx.disposed) return;
        dialog.close();
        ctx.cards?.refresh();
        onSaved?.();
        ctx.toast(`✓ 已将 ${saved.length} 张脑图卡片加入 FSRS 复习队列` + (saved[0]?.localOnly ? ' · 仅本机' : ''));
      } catch (error) {
        status.textContent = error.message || '保存失败，请重试';
      } finally {
        saving = confirm.disabled = dismiss.disabled = false;
      }
    }
    dismiss.addEventListener('click', () => dialog.close());
    confirm.addEventListener('click', save);
    dialog.addEventListener('cancel', e => { if (saving) e.preventDefault(); });
    dialog.addEventListener('close', () => { if (!dialog.open) { drafts = null; body.replaceChildren(); } });
    dialog.addEventListener('keydown', e => e.stopPropagation());
    dialog.addEventListener('keyup', e => e.stopPropagation());
    return { open, count, get active() { return dialog.open; }, destroy() { dialog.remove(); } };
  }
  Object.assign(NS, { mindMapCardDrafts, mountMindMapCards });
})(typeof window !== 'undefined' ? window : globalThis);
