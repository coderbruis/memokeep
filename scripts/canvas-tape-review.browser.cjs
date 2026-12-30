// 使用真实桌面页面和隔离的内存附件、工作区，检查题图在布局变化后仍能遮住答案。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { webkit, chromium } = require('playwright');
const { recordFixture } = require('./fixtures/record-save.cjs');
const root = path.resolve(__dirname, '..');

for (const engine of [webkit, chromium]) {
  test(engine.name() + ' 桌面胶带卡保存、预览、放大、编辑、复习与评分', { timeout: 45000 }, async t => {
    const browser = await engine.launch({ executablePath: process.env[engine.name().toUpperCase() + '_BIN'] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 810 } });
    page.setDefaultTimeout(6500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const h = recordFixture({ count: 0 });
    Object.assign(h.remote(), { version: 2, cardOrganizationVersion: 1, knowledgeBases: [], cardNotebooks: [], items: [], sourceChanges: [] });
    await page.route('**/*', route => {
      const url = new URL(route.request().url()), file = path.resolve(root, '.' + url.pathname);
      if (url.origin !== 'https://study.test' || !file.startsWith(root + path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({ path: file, contentType: file.endsWith('.js') ? 'application/javascript;charset=utf-8' : undefined });
    });
    await page.exposeFunction('bridge', (method, ...args) => h.desktop[method](...args));
    await page.addInitScript(() => {
      const images = sessionStorage;
      window.memoKeepDesktop = {
        platform: 'darwin', onDataChanged: () => () => {},
        readChanges: (...args) => window.bridge('readChanges', ...args),
        writeChanges: (...args) => window.bridge('writeChanges', ...args), read: () => window.bridge('read'),
        async saveNoteImage({ bytes }) {
          const id = crypto.randomUUID();
          images.setItem(id, 'data:image/png;base64,' + btoa(String.fromCharCode(...bytes)));
          return { id };
        },
        async readNoteImage(id) { return { dataUrl: images.getItem(id) }; },
      };
      if (location.pathname.endsWith('/review.html')) {
        Object.assign(window.memoKeepDesktop, {
          onReviewReload() {}, write: async data => data,
          async read() {
            const data = await window.bridge('read');
            data.cards[0].dueAt = Date.now() - 1;
            return data;
          },
        });
      }
    });
    await page.goto('https://study.test/web/index.html');
    await page.waitForFunction(() => applicationShell.state.persistence.applicationDataReady);
    const id = await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 1000; canvas.height = 480;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#f00'; ctx.fillRect(100, 96, 300, 48); ctx.fillRect(800, 336, 100, 96);
      const tapes = [
        { id: 'a', index: 1, color: 0, x: .1, y: .2, w: .3, h: .1 },
        { id: 'b', index: 2, color: 1, x: .8, y: .7, w: .1, h: .2 },
      ];
      const card = await MemoKeepDesktopCanvasCards.save({ question: '题目', dataUrl: canvas.toDataURL(),
        canvasSource: { canvasId: 'paper', generation: 1, title: '课堂', tapes } });
      await MemoKeepDesktopCanvasCards.open(card);
      return card.id;
    });
    async function checkFront(selector) {
      const front = page.locator(selector);
      await front.locator('img').evaluate(img => img.decode());
      const ok = await front.evaluate(el => {
        const img = el.querySelector('img').getBoundingClientRect();
        const masks = [...el.querySelectorAll('.cf-tape-mask')];
        return img.width > 0 && masks.length === 2 && masks.every((mask, i) => {
          const box = mask.getBoundingClientRect();
          const [x, y, w, h] = i ? [.8, .7, .1, .2] : [.1, .2, .3, .1];
          return Math.abs(box.x - img.x - x * img.width) < 1 && Math.abs(box.y - img.y - y * img.height) < 1 &&
            Math.abs(box.width - w * img.width) < 1 && Math.abs(box.height - h * img.height) < 1 &&
            getComputedStyle(mask).backgroundColor.startsWith('rgb(');
        });
      });
      assert.ok(ok, '遮挡与题图对齐 ' + selector);
    }
    await checkFront('#cardDetailQuestion');
    await page.locator('#cardDetailQuestion figure').click();
    await checkFront('.cf-occlusion-lightbox');
    await page.locator('.cf-occlusion-lightbox button').click();
    await page.locator('#cardDetailEdit').click();
    assert.ok(await page.locator('.ce-formats').isHidden());
    await page.locator('#questionEditor').fill('修改标题');
    await page.locator('#cardPreviewTab').click();
    await checkFront('#cardPreviewQuestion');
    await page.locator('#cardSaveButton').click();
    await page.locator('#cardDialog').waitFor({ state: 'hidden' });
    assert.equal(h.remote().cards[0].question, '修改标题');
    await page.evaluate(id => application.operations.review.startReview(false, [id]), id);
    await checkFront('#reviewQuestion');
    assert.ok(await page.locator('#reviewAnswer').isHidden());
    await page.locator('#revealBtn').click();
    await page.locator('#reviewAnswer img').waitFor();
    assert.ok(await page.locator('#reviewQuestion .cf-tape').isHidden());
    assert.equal(await page.locator('#reviewAnswer img').count(), 1);
    assert.equal(await page.locator('#reviewAnswer .cf-tape-mask').count(), 0);
    await page.locator('#ratings [data-rating=good]').click();
    await page.waitForFunction(() => MemoKeepDesktopCanvasCards.list()[0].reviewCount === 1);
    assert.equal(h.remote().cards[0].canvasSource.tapes.length, 2);
    await page.goto('https://study.test/web/review.html');
    await checkFront('#reviewQuestion');
    assert.match(await page.locator('#reviewSource').textContent(), /图片遮挡 · 画布 · 课堂/);
    await page.locator('#revealAnswer').click();
    await page.locator('#reviewAnswer img').waitFor();
    assert.ok(await page.locator('#reviewQuestion .cf-tape').isHidden());
    assert.deepEqual(errors, []);
  });
}
