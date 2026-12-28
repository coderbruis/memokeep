// 识别词只保存字体编号。本机导入的字体不写入画布或附件，其他设备按手写体显示。
(function (global) {
  'use strict';
  const NS = global.MemoKeepCanvas = global.MemoKeepCanvas || {};
  const hand = '"Noteworthy", "Kaiti SC", "STKaiti", "Caveat", "ZCOOL KuaiLe", cursive';
  // 编号会保存到画布中。列表用「春风入画」或「Good news」的字形轮廓，避免预览时解码整套字库。
  const fontRoot = global.document?.currentScript?.src
    ? new URL('fonts/', global.document.currentScript.src).href : 'canvas/fonts/';
  const bundled = [
    ['maoken', '猫啃硬笔楷书', 'MaokenYingBiKaiShuJ'],
    ['wenkai-lite', '霞鹜文楷轻便版', 'LXGW WenKai Lite'],
    ['yshi', '写意体', 'YShi-Written'],
    ['datong', '智勇大同体', 'ZhiyongDatongFont'],
    ['yisu-huasha', '一粟画沙', 'Yisu Huasha'],
    ['yisu-louhen', '一粟漏痕', 'Yisu Louhen'],
    ['longcang', '龙藏体', 'Long Cang'],
    ['mashanzheng', '马善政楷书', 'Ma Shan Zheng'],
    ['zhimangxing', '志莽行书', 'Zhi Mang Xing'],
    ['liujianmaocao', '刘建毛草', 'Liu Jian Mao Cao'],
    ['marker', '霞鹜漫黑', 'LXGW Marker Gothic'],
    ['childfun', '游趣体', 'Child Fun Sans'],
    ['kuaile', '站酷快乐体', 'ZCOOL KuaiLe'],
    ['dancing-script', 'Dancing Script'],
    ['courgette', 'Courgette'],
    ['patrick-hand', 'Patrick Hand'],
    ['allura', 'Allura'],
    ['pacifico', 'Pacifico'],
  ];
  const fonts = new Map([
    ['hand', { name: '手写体', family: hand }],
    ...bundled.map(([id, name, face = name]) => [id, {
      name, family: '"' + face + '", "Kaiti SC", "PingFang SC", sans-serif', preview: fontRoot + id + '.svg',
    }]),
    ['serif', { name: '衬线体', family: 'Georgia, "Songti SC", "STSong", serif' }],
    ['sans', { name: '简洁体', family: '-apple-system, "PingFang SC", sans-serif' }],
    ['caveat', { name: 'Caveat', family: '"Caveat", "Bradley Hand", ' + hand }],
    ['bradley', { name: 'Bradley Hand', family: '"Bradley Hand", ' + hand }],
    ['snell', { name: 'Snell Roundhand', family: '"Snell Roundhand", ' + hand }],
  ]);
  const limit = 32 * 1024 * 1024;
  let opening, ready;
  function database() {
    if (!opening) opening = new Promise((resolve, reject) => {
      const req = global.indexedDB.open('memokeep-word-fonts', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('fonts');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { db.close(); opening = null; };
        resolve(db);
      };
    }).catch(error => { opening = null; throw error; });
    return opening;
  }

  async function access(mode, run) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('fonts', mode);
      const req = run(tx.objectStore('fonts'));
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error);
    });
  }

  async function loadFace(bytes, name, storedId) {
    if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 12 || bytes.byteLength > limit) throw new Error('字体文件大小无效');
    const header = new DataView(bytes), tables = header.getUint16(4);
    // TrueType、OpenType/CFF 或旧式 Apple TrueType。实际字形和表结构交由浏览器校验。
    if (![0x00010000, 0x4f54544f, 0x74727565].includes(header.getUint32(0)) || !tables || 12 + 16 * tables > bytes.byteLength) {
      throw new Error('请选择有效的 TTF 或 OTF 字体文件');
    }
    const hash = new Uint8Array(await global.crypto.subtle.digest('SHA-256', bytes));
    const id = 'local-' + Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
    if (storedId !== undefined && storedId !== id) throw new Error('本机字体数据已损坏');
    if (!fonts.has(id)) {
      // CSS 字体名只使用内容散列，文件名只作显示。
      const family = 'MKWord-' + id;
      let face;
      try { face = await new global.FontFace(family, bytes).load(); }
      catch { throw new Error('无法加载字体，请检查文件是否完整'); }
      if (storedId === undefined) {
        try { await access('readwrite', table => table.put({ name, bytes }, id)); }
        catch { throw new Error('字体未能保存到本机，请检查可用空间'); }
      }
      if (!fonts.has(id)) {
        global.document.fonts.add(face);
        fonts.set(id, { name, family: '"' + family + '", ' + hand });
      }
    }
    return { id, name: fonts.get(id).name };
  }

  // 只在使用识别词或打开笔设置时读本机库，逐个加载，避免一次复制全部字体。
  function ensureFonts() {
    if (!ready) ready = (async () => {
      if (!global.FontFace || !global.document?.fonts || !global.indexedDB) return;
      const keys = await access('readonly', table => table.getAllKeys());
      for (const id of keys) {
        if (typeof id !== 'string' || !/^local-[0-9a-f]{64}$/.test(id)) continue;
        try {
          const record = await access('readonly', table => table.get(id));
          if (typeof record?.name === 'string') await loadFace(record.bytes, record.name, id);
        } catch { /* 单个字体损坏不影响其他字体和原迹。 */ }
      }
    })().catch(() => { /* 无本机存储时仍可使用内置字体。 */ });
    return ready;
  }
  Object.defineProperty(NS, 'wordFontsReady', { get: ensureFonts, configurable: true });
  NS.hasWordFont = id => fonts.has(id);
  NS.wordFont = id => fonts.get(id)?.family || hand;
  NS.wordFonts = () => {
    ensureFonts();
    return Array.from(fonts, ([id, { name, preview }]) => ({ id, name, preview }));
  };
  NS.importWordFont = async file => {
    if (!file || !/\.(ttf|otf)$/i.test(file.name)) throw new Error('请选择 .ttf 或 .otf 字体文件');
    if (file.size > limit) throw new Error('请选择不超过 32 MB 的字体文件');
    if (!global.FontFace || !global.document?.fonts || !global.crypto?.subtle) throw new Error('此设备暂不支持导入字体');
    const name = file.name.slice(0, -4).trim().slice(0, 80) || '导入字体';
    await ensureFonts();
    return loadFace(await file.arrayBuffer(), name);
  };
})(typeof window !== 'undefined' ? window : globalThis);
