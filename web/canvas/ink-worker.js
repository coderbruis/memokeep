// 整笔预览、提交、回放与擦除在 Worker 运行。短笔直接复用同一个 WASM 入口。
import { loadInkCore } from './ink-core.js';

const ready = loadInkCore();

self.onmessage = async event => {
  const { id, request } = event.data || {};
  let reply;
  try {
    const handle = await ready;
    reply = handle(request);
  } catch (error) {
    reply = { result: { error: String(error?.message || error) }, transfer: [] };
  }
  if (id != null) self.postMessage({ id, ...reply.result }, reply.transfer);
};
