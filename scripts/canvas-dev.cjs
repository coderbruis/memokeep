// 画布调试服务器：把 web/ 发布到局域网，iPad 用 Safari 打开 /canvas/playground.html 调试书写。
// 只用于开发：只读静态文件，不提供任何写入接口；用完按 Ctrl+C 关闭。
// 用法：npm run canvas:dev [-- --port 4180]
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..', 'web');
const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};

function createServer() {
  return http.createServer((req, res) => {
    const pathname = decodeURIComponent((req.url || '/').split('?')[0]);
    if (pathname === '/') { res.writeHead(302, { Location: '/canvas/playground.html' }).end(); return; }
    const file = path.resolve(root, pathname.replace(/^\/+/, ''));
    if (!file.startsWith(root + path.sep)) { res.writeHead(403).end('Forbidden'); return; }
    fs.readFile(file, (error, data) => {
      if (error) { res.writeHead(404).end('Not found'); return; }
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(data);
    });
  });
}

function lanAddresses() {
  return Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a.address);
}

if (require.main === module) {
  const flag = process.argv.indexOf('--port');
  const port = flag > 0 ? Number(process.argv[flag + 1]) : 4180;
  createServer().listen(port, '0.0.0.0', () => {
    console.log('画布调试页（Ctrl+C 关闭）：');
    console.log(`  本机    http://127.0.0.1:${port}/canvas/playground.html`);
    for (const ip of lanAddresses()) console.log(`  局域网  http://${ip}:${port}/canvas/playground.html`);
    console.log('iPad 与 Mac 连同一个 Wi-Fi，用 Safari 打开局域网地址。');
  });
}

module.exports = { createServer };
