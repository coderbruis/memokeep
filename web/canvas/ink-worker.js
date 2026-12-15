// 笔迹 Worker（模块 Worker）：加载 memokeep-ink 的 WASM，处理页面发来的请求。主线程只画湿墨，不做几何计算。
// 用法：new Worker(new URL('canvas/ink-worker.js', base), { type: 'module' })，通过 ink-client.js 调用。
import init, * as ink from '../vendor/memokeep-ink/memokeep_ink_wasm.js';
import { createInkCore } from './ink-core.js';

// 先读成字节再初始化，不依赖服务端为 .wasm 返回 application/wasm（Tauri 自定义协议也能用）。
const ready = fetch(new URL('../vendor/memokeep-ink/memokeep_ink_wasm_bg.wasm', import.meta.url))
  .then(response => {
    if (!response.ok) throw new Error(`笔迹核心加载失败：${response.status}`);
    return response.arrayBuffer();
  })
  .then(bytes => init({ module_or_path: bytes }))
  .then(() => createInkCore(ink));

self.onmessage = async event => {
  const { id, request } = event.data || {};
  let reply;
  try {
    const handle = await ready;
    reply = handle(request);
  } catch (error) {
    reply = { result: { error: String(error?.message || error) }, transfer: [] };
  }
  self.postMessage({ id, ...reply.result }, reply.transfer);
};
