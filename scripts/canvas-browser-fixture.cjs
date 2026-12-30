// 本机 Playwright，使用真实的画布编辑器、笔迹 Worker 和内存存储。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const root = path.resolve(__dirname, '../web');
const scripts = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  .split('\n').filter(line => line.includes('src="canvas/')).join('\n');

module.exports = function canvasBrowserTest(name, run, viewport = { width: 1180, height: 820 }) {
  for (const engine of [webkit, chromium]) {
    test(engine.name() + ' ' + name, { timeout: 30000 }, async t => {
      const browser = await engine.launch({ executablePath: process.env[engine.name().toUpperCase() + '_BIN'] });
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport, deviceScaleFactor: 2, hasTouch: true });
      const errors = [];
      page.on('pageerror', error => errors.push(error.stack || error.message));
      page.setDefaultTimeout(4500);
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== 'https://canvas.test') return route.abort();
        if (url.protocol === 'blob:') return route.continue();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html;charset=utf-8',
          body: '<!doctype html><meta charset="utf-8"><style>body{margin:0}#board{width:100vw;height:100vh}</style>' +
            '<link rel="stylesheet" href="canvas/canvas.css"><div id="board"></div>' +
            '<script>window.MemoKeepCanvasNoAutoAttach=true</script>' + scripts });
        const file = path.resolve(root, '.' + url.pathname);
        if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return route.abort();
        return route.fulfill({ path: file, contentType: file.endsWith('.js') ? 'application/javascript;charset=utf-8' : undefined });
      });
      await page.goto('https://canvas.test/');
      await page.evaluate(run);
      assert.deepEqual(errors, []);
    });
  }
};
